//! Imported assets are managed copies. Disk names never come from the display name.
use crate::{INK, MUTED, TEAL, workspace::Vault};
use eframe::egui::{self, RichText, Ui};
use nodeira_document::{Block, Command, Editor, Page, Uuid};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::{self, Write},
    path::Path,
    process::Command as Process,
    sync::mpsc,
};

#[derive(Serialize, Deserialize, PartialEq, Clone, Copy, Debug)]
pub enum Kind {
    Pdf,
    Image,
    Markdown,
    Other,
}
#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct Attachment {
    pub kind: Kind,
    pub name: String,
    pub crlf: bool,
}
type Result<T> = std::result::Result<T, String>;
fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}
pub(super) fn path(root: &Path, id: Uuid) -> std::path::PathBuf {
    root.join("files").join(id.to_string())
}

pub fn import(root: &Path, v: &mut Vault, source: &Path) -> Result<()> {
    let name = source
        .file_name()
        .ok_or("Missing filename")?
        .to_string_lossy()
        .into_owned();
    let kind = match source
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase()
        .as_str()
    {
        "pdf" => Kind::Pdf,
        "jpg" | "jpeg" | "png" | "bmp" | "webp" | "gif" => Kind::Image,
        "md" | "markdown" => Kind::Markdown,
        _ => Kind::Other,
    };
    if !source.is_file() {
        return Err("Choose a regular file".into());
    }
    let mut page = Page {
        title: name.clone(),
        ..Page::default()
    };
    let mut crlf = false;
    if kind == Kind::Markdown {
        if source.metadata().map_err(err)?.len() > nodeira_document::MAX_BYTES as u64 {
            return Err("Markdown exceeds the document size limit".into());
        }
        let text = fs::read_to_string(source).map_err(err)?;
        crlf = text.contains("\r\n");
        page.blocks = vec![Block::paragraph(&text.replace("\r\n", "\n"))];
        page.validate().map_err(err)?;
    }
    let target = path(root, page.id);
    let mut copy = tempfile::NamedTempFile::new_in(root.join("files")).map_err(err)?;
    io::copy(&mut fs::File::open(source).map_err(err)?, &mut copy).map_err(err)?;
    copy.as_file().sync_all().map_err(err)?;
    copy.persist_noclobber(target).map_err(err)?;
    let id = v.add(v.destination, page).map_err(err)?;
    v.entries.last_mut().unwrap().file = Some(Attachment { kind, name, crlf });
    v.search.clear();
    v.view = crate::View::Files;
    v.extension = None;
    v.open(id);
    Ok(())
}
pub fn export(root: &Path, id: Uuid, file: &Attachment, body: &str, target: &Path) -> Result<()> {
    let parent = target
        .parent()
        .ok_or("Invalid destination")?
        .canonicalize()
        .map_err(err)?;
    if parent.starts_with(root.join("files"))
        || (parent == root
            && target.file_name().is_some_and(|s| {
                s == "writer.lock" || s.to_string_lossy().starts_with("workspace.sqlite3")
            }))
    {
        return Err("Choose a destination outside Nodeira managed storage".into());
    }
    let mut out = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
    if file.kind == Kind::Markdown {
        let text = if file.crlf {
            body.replace('\n', "\r\n")
        } else {
            body.to_owned()
        };
        out.write_all(text.as_bytes()).map_err(err)?;
    } else {
        io::copy(&mut fs::File::open(path(root, id)).map_err(err)?, &mut out).map_err(err)?;
    }
    out.as_file().sync_all().map_err(err)?;
    out.persist(target).map_err(err)?;
    Ok(())
}

fn decode(mut reader: image::ImageReader<impl io::BufRead + io::Seek>) -> Result<egui::ColorImage> {
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16000);
    limits.max_image_height = Some(16000);
    limits.max_alloc = Some(200_000_000);
    reader.limits(limits);
    let src = reader.decode().map_err(err)?;
    let src = if src.width().max(src.height()) > 2400 {
        src.thumbnail(2400, 2400)
    } else {
        src
    };
    let rgba = src.to_rgba8();
    Ok(egui::ColorImage::from_rgba_unmultiplied(
        [rgba.width() as usize, rgba.height() as usize],
        &rgba,
    ))
}
fn raster(path: &Path, kind: Kind, page: u32) -> Result<(egui::ColorImage, u32)> {
    if kind == Kind::Image {
        let reader = image::ImageReader::open(path)
            .map_err(err)?
            .with_guessed_format()
            .map_err(err)?;
        return Ok((decode(reader)?, 1));
    }
    let info = Process::new("pdfinfo")
        .env("LC_ALL", "C")
        .arg(path)
        .output()
        .map_err(|_| "PDF preview requires Poppler (pdfinfo, pdftoppm)")?;
    let count = String::from_utf8_lossy(&info.stdout)
        .lines()
        .find_map(|s| s.strip_prefix("Pages:")?.trim().parse::<u32>().ok())
        .ok_or("Unreadable or protected PDF")?;
    let output = Process::new("pdftoppm")
        .args([
            "-singlefile",
            "-png",
            "-scale-to",
            "1750",
            "-f",
            &page.to_string(),
        ])
        .arg(path)
        .output()
        .map_err(err)?;
    if !output.status.success() {
        return Err("PDF page could not be rendered".into());
    }
    let reader =
        image::ImageReader::with_format(io::Cursor::new(output.stdout), image::ImageFormat::Png);
    Ok((decode(reader)?, count))
}

#[derive(Default)]
pub struct Viewer {
    current: Option<Uuid>,
    preview: bool,
    number: u32,
    count: u32,
    zoom: f32,
    waiting: Option<mpsc::Receiver<Result<(egui::ColorImage, u32)>>>,
    texture: Option<egui::TextureHandle>,
    error: Option<String>,
}
pub(super) fn thumbnail(ui: &mut Ui, root: &Path, id: Uuid, bounds: egui::Rect) {
    let key = ui.scope_id().with(("thumb", root, id));
    let shared = ui.data_mut(|data| {
        data.get_temp_mut_or_default::<std::sync::Arc<std::sync::Mutex<Viewer>>>(key)
            .clone()
    });
    let Ok(mut viewer) = shared.lock() else {
        return;
    };
    if viewer.current != Some(id) {
        viewer.number = 1;
        viewer.current = Some(id);
        viewer.start(ui, root, id, Kind::Image);
    }
    viewer.poll(ui);
    if let Some(t) = &viewer.texture {
        let size = t.size_vec2();
        let dest = egui::Rect::from_center_size(
            bounds.center(),
            size * (bounds.width() / size.x).min(bounds.height() / size.y),
        );
        ui.painter_at(bounds).image(
            t.id(),
            dest,
            egui::Rect::from_min_max(egui::Pos2::ZERO, egui::pos2(1., 1.)),
            egui::Color32::WHITE,
        );
    }
}
pub(super) fn embedded(ui: &mut Ui, root: &Path, id: Uuid) {
    let key = ui.scope_id().with(("pdf", root, id));
    let shared = ui.data_mut(|data| {
        data.get_temp_mut_or_default::<std::sync::Arc<std::sync::Mutex<Viewer>>>(key)
            .clone()
    });
    let Ok(mut viewer) = shared.lock() else {
        return;
    };
    if viewer.current != Some(id) {
        viewer.number = 1;
        viewer.current = Some(id);
        viewer.start(ui, root, id, Kind::Pdf);
    }
    viewer.poll(ui);
    if let Some(t) = &viewer.texture {
        let size = t.size_vec2();
        ui.image((
            t.id(),
            size * (ui.available_width() / size.x).min(420. / size.y),
        ));
    }
}
impl Viewer {
    fn poll(&mut self, ui: &mut Ui) {
        if let Some(rx) = &self.waiting {
            match rx.try_recv() {
                Ok(Ok((image, count))) => {
                    self.texture =
                        Some(ui.ctx().load_texture("preview", image, Default::default()));
                    self.count = count;
                    self.waiting = None;
                }
                Ok(Err(msg)) => {
                    self.error = Some(msg);
                    self.waiting = None;
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    self.error = Some("Preview failed".into());
                    self.waiting = None;
                }
                Err(_) => {
                    ui.spinner();
                }
            }
        }
        if let Some(msg) = &self.error {
            ui.colored_label(egui::Color32::LIGHT_RED, msg);
        }
    }

    fn start(&mut self, ui: &Ui, root: &Path, id: Uuid, kind: Kind) {
        self.texture = None;
        self.error = None;
        let (tx, rx) = mpsc::channel();
        self.waiting = Some(rx);
        let path = path(root, id);
        let n = self.number;
        let ctx = ui.ctx().clone();
        std::thread::spawn(move || {
            let _ = tx.send(raster(&path, kind, n));
            ctx.request_repaint();
        });
    }
    pub fn show(
        &mut self,
        ui: &mut Ui,
        root: &Path,
        e: &mut Editor,
        file: &Attachment,
    ) -> Result<()> {
        let id = e.page().id;
        if self.current != Some(id) {
            *self = Self {
                current: Some(id),
                number: 1,
                count: 1,
                zoom: 1.,
                preview: true,
                ..Default::default()
            };
            if matches!(file.kind, Kind::Pdf | Kind::Image) {
                self.start(ui, root, id, file.kind);
            }
        }
        let mut text = e.page().blocks[0].text().map_err(err)?;
        ui.horizontal_wrapped(|ui| {
            if ui.button("Save as…").clicked()
                && let Some(dest) = rfd::FileDialog::new().set_file_name(&file.name).save_file()
            {
                self.error = export(root, id, file, &text, &dest).err();
            }
            if file.kind == Kind::Markdown {
                ui.selectable_value(&mut self.preview, false, "Source");
                ui.selectable_value(&mut self.preview, true, "Preview");
            } else if file.kind != Kind::Other {
                if file.kind == Kind::Pdf {
                    let old = self.number;
                    if ui
                        .add_enabled(old > 1, egui::Button::new("Previous"))
                        .clicked()
                    {
                        self.number -= 1;
                    }
                    ui.label(format!("{} / {}", self.number, self.count));
                    if ui
                        .add_enabled(old < self.count, egui::Button::new("Next"))
                        .clicked()
                    {
                        self.number += 1;
                    }
                    if old != self.number {
                        self.start(ui, root, id, file.kind);
                    }
                }
                ui.add(egui::Slider::new(&mut self.zoom, 0.25..=3.).text("Zoom"));
            }
        });
        self.poll(ui);
        ui.separator();
        match file.kind {
            Kind::Markdown if !self.preview => {
                let mut out = egui::TextEdit::multiline(&mut text)
                    .id_salt(id)
                    .code_editor()
                    .desired_width(f32::INFINITY)
                    .desired_rows(16)
                    .show(ui);
                out.state.clear_undoer();
                out.state.store(ui.ctx(), out.response.id);
                if out.response.changed() {
                    let block = &e.page().blocks[0];
                    let len = unicode_segmentation::UnicodeSegmentation::graphemes(
                        block.text().map_err(err)?.as_str(),
                        true,
                    )
                    .count();
                    e.apply(
                        [Command::Replace {
                            id: block.id,
                            range: 0..len,
                            text,
                        }],
                        None,
                    )
                    .map_err(err)?;
                }
            }
            Kind::Markdown => markdown(ui, &text),
            Kind::Other => {
                ui.label(
                    RichText::new("Attachment · Save a copy to open it in another app.")
                        .color(MUTED),
                );
            }
            _ => {
                if let Some(t) = &self.texture {
                    let size = t.size_vec2();
                    let factor = (ui.available_width() / size.x).min(1.) * self.zoom;
                    egui::ScrollArea::horizontal().show(ui, |ui| {
                        ui.image((t.id(), size * factor));
                    });
                }
            }
        }
        Ok(())
    }
}
pub(super) fn markdown(ui: &mut Ui, source: &str) {
    use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};
    let mut job = egui::text::LayoutJob::default();
    let (mut size, mut code, mut italic, mut bold, mut link) = (16., false, false, false, false);
    for event in Parser::new_ext(source, Options::ENABLE_TASKLISTS) {
        let text = match event {
            Event::Start(Tag::Heading { level, .. }) => {
                size = 30. - level as u8 as f32 * 2.;
                continue;
            }
            Event::Start(Tag::CodeBlock(_)) => {
                code = true;
                continue;
            }
            Event::Start(Tag::Emphasis) => {
                italic = true;
                continue;
            }
            Event::End(TagEnd::Emphasis) => {
                italic = false;
                continue;
            }
            Event::Start(Tag::Strong) => {
                bold = true;
                continue;
            }
            Event::End(TagEnd::Strong) => {
                bold = false;
                continue;
            }
            Event::Start(Tag::Link { .. }) => {
                link = true;
                continue;
            }
            Event::End(TagEnd::Link) => {
                link = false;
                continue;
            }
            Event::Start(Tag::Item) => "•  ".into(),
            Event::TaskListMarker(done) => {
                if done {
                    "[x] ".into()
                } else {
                    "[ ] ".into()
                }
            }
            Event::End(
                TagEnd::Heading(_) | TagEnd::Paragraph | TagEnd::Item | TagEnd::CodeBlock,
            ) => {
                if !job.is_empty() {
                    ui.label(std::mem::take(&mut job));
                    ui.add_space(5.);
                }
                size = 16.;
                code = false;
                continue;
            }
            Event::SoftBreak | Event::HardBreak => "\n".into(),
            Event::Code(s) => {
                job.append(
                    &s,
                    0.,
                    egui::TextFormat::simple(egui::FontId::monospace(15.), TEAL),
                );
                continue;
            }
            Event::Text(s) => s,
            _ => continue,
        };
        let font = if code {
            egui::FontId::monospace(15.)
        } else {
            egui::FontId::proportional(size)
        };
        let mut format = egui::TextFormat::simple(font, if link || bold { TEAL } else { INK });
        format.italics = italic;
        job.append(&text, 0., format);
    }
    if !job.is_empty() {
        ui.label(job);
    }
}

pub fn image_path(path: &Path) -> bool {
    matches!(
        path.extension()
            .unwrap_or_default()
            .to_string_lossy()
            .to_ascii_lowercase()
            .as_str(),
        "jpg" | "jpeg" | "gif" | "png" | "webp" | "bmp"
    )
}
pub fn canvas_image(root: &Path, v: &mut Vault, block: Uuid, source: &Path) -> Result<()> {
    if !image_path(source) {
        return Err("Choose an image".into());
    }
    let mut page = v.current().ok_or("No open canvas")?.page().clone();
    let canvas = page
        .blocks
        .iter_mut()
        .find(|b| b.id == block && b.kind == "nodeira.canvas")
        .ok_or("Canvas closed")?;
    let cards = canvas
        .props
        .entry("cards".to_owned())
        .or_insert_with(|| serde_json::json!([]))
        .as_array_mut()
        .ok_or("Invalid cards")?;
    let dest = v.destination;
    let folder = v
        .folders
        .iter()
        .find(|f| f.parent.is_none() && f.name == "Attachments" && f.trashed != Some(true))
        .map(|f| f.id)
        .unwrap_or_else(|| v.add_folder(None, "Attachments".into()));
    v.destination = Some(folder);
    let result = import(root, v, source);
    v.destination = dest;
    result?;
    let image = v.active.ok_or("Image import failed")?;
    v.close(image);
    v.open(page.id);
    cards.push(serde_json::json!({"id":Uuid::new_v4(),"pageId":image,"label":"","x":25+cards.len()%4*240,"y":25+cards.len()/4%4*115,"width":340,"height":240}));
    v.editor()
        .ok_or("Canvas closed")?
        .restore(page)
        .map_err(err)
}
#[cfg(test)]
mod tests {
    #[test]
    fn canvas_images_share_the_attachment_folder_and_keep_the_canvas_open() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("files")).unwrap();
        let mut v = Vault::empty("Test".into());
        v.create_canvas("Board".into()).unwrap();
        let page = v.active;
        let block = v.current().unwrap().page().blocks[0].id;
        let file = root.join("Image.PNG");
        fs::write(&file, b"image bytes").unwrap();
        for _ in 0..2 {
            canvas_image(root, &mut v, block, &file).unwrap();
            assert_eq!(v.active, page);
        }
        let folders: Vec<_> = v
            .folders
            .iter()
            .filter(|f| f.name == "Attachments")
            .collect();
        assert_eq!(folders.len(), 1);
        let cards = v.current().unwrap().page().blocks[0].props["cards"]
            .as_array()
            .unwrap();
        assert_eq!(cards.len(), 2);
        for card in cards {
            let id = serde_json::from_value(card["pageId"].clone()).unwrap();
            assert_eq!(v.get(id).unwrap().folder, Some(folders[0].id));
        }
    }

    use super::*;
    #[test]
    fn imports_round_trip_and_markdown_edits_leave_original_untouched() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("files")).unwrap();
        let mut v = Vault::empty("Test".into());
        for (name, bytes, kind) in [
            (
                "ideas.MD",
                b"# Title\r\n\r\nBody".as_slice(),
                Kind::Markdown,
            ),
            ("raw.zip", &[255u8, 0, 1], Kind::Other),
        ] {
            let source = root.join(name);
            fs::write(&source, bytes).unwrap();
            import(root, &mut v, &source).unwrap();
            let entry = v.current().unwrap();
            let file = entry.file.as_ref().unwrap();
            assert_eq!(file.kind, kind);
            let id = entry.page().id;
            let out = root.join("copy");
            let body = entry.page().blocks[0].text().unwrap();
            export(root, id, file, &body, &out).unwrap();
            assert_eq!(fs::read(&out).unwrap(), bytes);
            if kind == Kind::Markdown {
                export(root, id, file, "changed\n", &out).unwrap();
                assert_eq!(fs::read(&out).unwrap(), b"changed\r\n");
                assert_eq!(fs::read(&source).unwrap(), bytes);
            }
            assert_eq!(fs::read(path(root, id)).unwrap(), bytes);
        }
    }
    #[test]
    fn image_preview_decodes_managed_copy_without_extension() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("files")).unwrap();
        let mut v = Vault::empty("Test".into());
        let image = root.join("test.png");
        image::RgbImage::new(4, 3).save(&image).unwrap();
        import(root, &mut v, &image).unwrap();
        let copy = path(root, v.active.unwrap());
        let (preview, count) = raster(&copy, Kind::Image, 1).unwrap();
        assert_eq!(preview.size, [4, 3]);
        assert_eq!(count, 1);
        assert!(raster(&image, Kind::Pdf, 1).is_err());
    }
    #[test]
    #[ignore = "requires Poppler and NODEIRA_TEST_PDF pointing to a multi-page PDF"]
    fn pdf_second_page() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("files")).unwrap();
        let mut v = Vault::empty("Test".into());
        import(
            root,
            &mut v,
            Path::new(&std::env::var_os("NODEIRA_TEST_PDF").unwrap()),
        )
        .unwrap();
        let (img, count) = raster(&path(root, v.active.unwrap()), Kind::Pdf, 2).unwrap();
        assert!(count >= 2 && img.size[0] > 0 && img.size[1] > 0);
    }
}
