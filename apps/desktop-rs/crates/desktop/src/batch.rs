//! One-way, reviewed folder imports. Source paths never enter the synced document.
use crate::{
    Desktop, files, markdown, portable,
    store::Store,
    workspace::{self, Vault},
};
use eframe::egui::{self, Ui};
use nodeira_document::{Block, MAX_BYTES, Page, Uuid};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::mpsc,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const KEY: &str = "nodeiraImportV1";
const MAX_ASSET: u64 = 64 << 20;

#[derive(Clone, Copy, PartialEq)]
pub(super) enum Kind {
    Markdown,
    Keep,
}
impl Kind {
    fn label(self) -> &'static str {
        match self {
            Self::Markdown => "Markdown",
            Self::Keep => "Google Keep",
        }
    }
}

pub(super) fn argument() -> Option<(Kind, PathBuf)> {
    let mut args = std::env::args_os().skip(1);
    let kind = match args.next()?.to_str()? {
        "--import-markdown" => Kind::Markdown,
        "--import-keep" => Kind::Keep,
        _ => return None,
    };
    Some((kind, args.next()?.into()))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Keep {
    #[serde(default)]
    title: String,
    #[serde(default)]
    text_content: Option<String>,
    #[serde(default)]
    list_content: Option<Vec<Item>>,
    #[serde(default)]
    labels: Vec<Label>,
    #[serde(default)]
    attachments: Vec<Media>,
    #[serde(default)]
    is_trashed: bool,
    #[serde(default)]
    is_archived: bool,
    #[serde(default)]
    is_pinned: bool,
    created_timestamp_usec: Option<i64>,
    user_edited_timestamp_usec: Option<i64>,
    color: Option<String>,
}
#[derive(Deserialize)]
struct Item {
    text: String,
    #[serde(rename = "isChecked")]
    checked: bool,
}
#[derive(Deserialize)]
struct Label {
    name: String,
}
#[derive(Deserialize)]
struct Media {
    #[serde(rename = "filePath")]
    path: String,
}

struct Asset {
    path: PathBuf,
    digest: String,
    name: String,
}
struct Note {
    selected: bool,
    source: String,
    page: Page,
    folders: Vec<String>,
    assets: Vec<Asset>,
    literals: usize,
}
struct Plan {
    vault: Uuid,
    root: String,
    notes: Vec<Note>,
    skipped: Vec<String>,
    duplicates: usize,
}
pub(super) struct Review {
    kind: Kind,
    pending: mpsc::Receiver<Result<Plan>>,
    plan: Option<Plan>,
    error: Option<String>,
}

fn scan(
    dir: &Path,
    kind: Kind,
    depth: usize,
    paths: &mut Vec<PathBuf>,
    skipped: &mut Vec<String>,
) -> Result<()> {
    if depth > 32 {
        return Err("Folder depth exceeds 32".into());
    }
    for item in fs::read_dir(dir)? {
        let item = item?;
        let ty = item.file_type()?;
        let path = item.path();
        let name = item.file_name();
        if name.to_string_lossy().starts_with('.') || ty.is_symlink() {
            skipped.push(format!("Hidden or linked · {}", name.to_string_lossy()));
            continue;
        }
        if ty.is_dir() && kind == Kind::Markdown {
            scan(&path, kind, depth + 1, paths, skipped)?;
        } else if ty.is_file() {
            let ext = path
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_ascii_lowercase();
            if matches!(
                (kind, ext.as_str()),
                (Kind::Markdown, "md" | "markdown") | (Kind::Keep, "json")
            ) {
                paths.push(path);
                if paths.len() > 10000 {
                    return Err("Select fewer than 10,001 source notes at once".into());
                }
            }
        }
    }
    Ok(())
}

fn bytes(path: &Path, limit: u64) -> Result<Vec<u8>> {
    let mut data = vec![];
    portable::open(path)?
        .take(limit + 1)
        .read_to_end(&mut data)?;
    if data.len() as u64 > limit {
        return Err("File exceeds size limit".into());
    }
    Ok(data)
}

fn keep(dir: &Path, raw: &str) -> Result<Note> {
    let k: Keep = serde_json::from_str(raw)?;
    if k.is_trashed {
        return Err("In Keep Trash".into());
    }
    if k.text_content.is_none()
        && k.list_content.is_none()
        && k.attachments.is_empty()
        && (k.title.is_empty() || k.created_timestamp_usec.is_none())
    {
        return Err("No supported Keep content".into());
    }
    if k.text_content.as_ref().map_or(0, |s| s.split('\n').count())
        + k.list_content.as_ref().map_or(0, Vec::len)
        > nodeira_document::MAX_BLOCKS
    {
        return Err("Too many Keep blocks".into());
    }
    let mut page = Page {
        title: k.title,
        blocks: vec![],
        ..Page::default()
    };
    if let Some(text) = k.text_content
        && !text.is_empty()
    {
        page.blocks
            .extend(text.replace("\r\n", "\n").split('\n').map(Block::paragraph));
    }
    for item in k.list_content.unwrap_or_default() {
        page.blocks.push(workspace::check(&item.text, item.checked));
    }
    if page.blocks.is_empty() {
        page.blocks.push(Block::paragraph(""));
    }
    page.properties.insert("pinned".into(), json!(k.is_pinned));
    page.properties.insert(
        "tags".into(),
        Value::Array(
            k.labels
                .into_iter()
                .map(|l| Value::String(l.name))
                .collect(),
        ),
    );
    page.properties.insert(
        "keep".into(),
        json!({
            "createdTimestampUsec": k.created_timestamp_usec,
            "userEditedTimestampUsec": k.user_edited_timestamp_usec,
            "color": k.color,
            "isArchived": k.is_archived
        }),
    );
    let mut folders = vec![];
    if k.is_archived {
        folders.push("Archive".to_string());
    }
    if !k.attachments.is_empty() {
        folders.push(
            page.display_title()
                .lines()
                .next()
                .unwrap_or("Untitled")
                .chars()
                .take(80)
                .collect(),
        );
    }
    let mut assets = vec![];
    for media in k.attachments {
        let name = media.path;
        if name.is_empty() || name.starts_with('.') || name.contains(['/', '\\']) {
            return Err("Unsafe attachment name".into());
        }
        let path = dir.join(&name);
        let digest = format!("{:x}", Sha256::digest(bytes(&path, MAX_ASSET)?));
        assets.push(Asset { path, digest, name });
    }
    Ok(Note {
        selected: true,
        source: String::new(),
        page,
        folders,
        assets,
        literals: 0,
    })
}

fn plan(
    kind: Kind,
    dir: &Path,
    profile: &Path,
    vault: Uuid,
    known: HashSet<String>,
) -> Result<Plan> {
    let dir = dir.canonicalize()?;
    if dir.starts_with(profile) || profile.starts_with(&dir) {
        return Err("Select a source directory separate from your profile".into());
    }
    let mut plan = Plan {
        vault,
        root: format!("{} import", kind.label()),
        notes: vec![],
        skipped: vec![],
        duplicates: 0,
    };
    let mut paths = vec![];
    scan(&dir, kind, 0, &mut paths, &mut plan.skipped)?;
    paths.sort();
    let mut budget = 0;
    for path in paths {
        let rel = path.strip_prefix(&dir)?;
        let convert = || -> Result<Note> {
            let relative = rel.to_str().ok_or("Non-UTF-8 path")?;
            let data = bytes(&path, MAX_BYTES as u64)?;
            let raw = std::str::from_utf8(&data)?.trim_start_matches('\u{feff}');
            if raw.contains('\0') {
                return Err("Binary content".into());
            }
            let mut note = match kind {
                Kind::Markdown => {
                    let parsed = markdown::parse(
                        path.file_stem()
                            .and_then(|s| s.to_str())
                            .unwrap_or("Untitled"),
                        &raw.replace("\r\n", "\n"),
                    )?;
                    Note {
                        selected: true,
                        source: String::new(),
                        page: parsed.page,
                        folders: rel
                            .parent()
                            .unwrap()
                            .iter()
                            .map(|p| p.to_string_lossy().into_owned())
                            .collect(),
                        assets: vec![],
                        literals: parsed.literals,
                    }
                }
                Kind::Keep => keep(&dir, raw)?,
            };
            note.source = relative.to_string();
            let mut hash = Sha256::new();
            hash.update(kind.label());
            hash.update(relative);
            hash.update([0]);
            hash.update(&data);
            for asset in &note.assets {
                hash.update(&asset.digest);
            }
            note.page
                .properties
                .insert(KEY.into(), json!(format!("{:x}", hash.finalize())));
            note.page.validate()?;
            Ok(note)
        };
        match convert() {
            Err(e) => plan.skipped.push(format!("{} · {e}", rel.display())),
            Ok(note)
                if note.page.properties[KEY]
                    .as_str()
                    .is_some_and(|k| known.contains(k)) =>
            {
                plan.duplicates += 1
            }
            Ok(note) => {
                budget += serde_json::to_vec(&note.page)?.len();
                if budget > 128 << 20 {
                    return Err(
                        "Select a smaller batch (128 MiB of converted pages per import)".into(),
                    );
                }
                plan.notes.push(note);
            }
        }
    }
    Ok(plan)
}

fn commit(store: &mut Store, vaults: &mut [Vault], index: usize, plan: Plan) -> Result<Uuid> {
    if plan.notes.is_empty() || vaults[index].id != plan.vault {
        return Err("Review the destination vault again".into());
    }
    let mut staged = Vault::empty(String::new());
    let root = staged.add_folder(None, plan.root);
    let mut folders = HashMap::new();
    let mut copies = vec![];
    for mut note in plan.notes {
        let mut parent = root;
        let group = if note.assets.is_empty() {
            None
        } else {
            note.folders.pop()
        };
        for name in note.folders {
            parent = *folders
                .entry((parent, name.clone()))
                .or_insert_with(|| staged.add_folder(Some(parent), name));
        }
        if let Some(group) = group {
            parent = staged.add_folder(Some(parent), group);
        }
        let mut ids = vec![];
        for asset in note.assets {
            let data = bytes(&asset.path, MAX_ASSET)?;
            if format!("{:x}", Sha256::digest(&data)) != asset.digest {
                return Err("Attachment changed. Review the folder again.".into());
            }
            let mut temp = tempfile::NamedTempFile::new_in(store.root.join("files"))?;
            temp.write_all(&data)?;
            temp.as_file().sync_all()?;
            let id = staged.add(
                Some(parent),
                Page {
                    title: asset.name.clone(),
                    ..Page::default()
                },
            )?;
            let kind = match asset
                .path
                .extension()
                .unwrap_or_default()
                .to_string_lossy()
                .to_ascii_lowercase()
                .as_str()
            {
                "jpg" | "jpeg" | "png" | "bmp" | "webp" | "gif" => files::Kind::Image,
                "pdf" => files::Kind::Pdf,
                _ => files::Kind::Other,
            };
            staged.entries.last_mut().unwrap().file = Some(files::Attachment {
                kind,
                name: asset.name,
                crlf: false,
            });
            copies.push((id, temp.into_temp_path()));
            ids.push(id);
        }
        if !ids.is_empty() {
            note.page
                .properties
                .insert("keepAttachments".into(), json!(ids));
        }
        staged.add(Some(parent), note.page)?;
    }
    let first = staged
        .entries
        .iter()
        .find(|e| e.file.is_none())
        .unwrap()
        .page()
        .id;
    let v = &mut vaults[index];
    let old = (
        v.folders.len(),
        v.entries.len(),
        v.active,
        v.destination,
        v.tabs.len(),
    );
    v.folders.append(&mut staged.folders);
    v.entries.append(&mut staged.entries);
    v.open(first);
    let mut ancestor = v.destination;
    let mut expanded = vec![];
    while let Some(id) = ancestor {
        v.expanded.insert(id);
        expanded.push(id);
        ancestor = v.folders.iter().find(|f| f.id == id).and_then(|f| f.parent);
    }
    let mut installed = vec![];
    let result = (|| -> Result<()> {
        if serde_json::to_vec(&vaults[index].header())?.len() > 6 << 20 {
            return Err("Vault layout too large. Choose a smaller batch.".into());
        }
        Store::validate(index, vaults)?;
        for (id, temp) in copies {
            let path = files::path(&store.root, id);
            temp.persist_noclobber(&path)?;
            installed.push(path);
        }
        if !installed.is_empty() {
            portable::flush(&store.root.join("files"))?;
        }
        store.save(index, vaults)
    })();
    let v = &mut vaults[index];
    if let Err(e) = result {
        v.folders.truncate(old.0);
        v.entries.truncate(old.1);
        v.active = old.2;
        v.destination = old.3;
        v.tabs.truncate(old.4);
        for id in expanded {
            v.expanded.remove(&id);
        }
        for path in installed {
            let _ = fs::remove_file(path);
        }
        return Err(e);
    }
    v.search.clear();
    v.extension = None;
    v.view = workspace::View::Files;
    Ok(first)
}

fn fingerprints(v: &Vault) -> HashSet<String> {
    v.entries
        .iter()
        .filter_map(|e| e.page().properties.get(KEY)?.as_str().map(String::from))
        .collect()
}

impl Desktop {
    pub(super) fn start_batch(&mut self, kind: Kind, dir: PathBuf) {
        let Some(store) = &self.store else { return };
        let v = &self.vaults[self.active];
        let id = v.id;
        let known = fingerprints(v);
        let profile = store.root.clone();
        let (tx, pending) = mpsc::sync_channel(1);
        std::thread::spawn(move || {
            let _ = tx.send(plan(kind, &dir, &profile, id, known));
        });
        self.batch = Some(Review {
            kind,
            pending,
            plan: None,
            error: None,
        });
    }
    pub(super) fn review_batch(&mut self, ui: &mut Ui) {
        let review = self.batch.as_mut().unwrap();
        if review.plan.is_none() && review.error.is_none() {
            match review.pending.try_recv() {
                Ok(Ok(p)) => review.plan = Some(p),
                Ok(Err(e)) => review.error = Some(e.to_string()),
                Err(mpsc::TryRecvError::Disconnected) => {
                    review.error = Some("Could not read the folder".into())
                }
                _ => ui
                    .ctx()
                    .request_repaint_after(std::time::Duration::from_millis(80)),
            }
        }
        let mut accept = false;
        let mut cancel = ui.input(|i| i.key_pressed(egui::Key::Escape));
        let margin = (((ui.available_width() - 820.) / 2.).max(24.) as i8).min(125);
        egui::CentralPanel::default()
            .frame(egui::Frame::NONE.fill(crate::BG).inner_margin(egui::Margin::symmetric(margin,28)))
            .show(ui,|ui|{
                ui.visuals_mut().override_text_color=Some(crate::INK);
                ui.visuals_mut().selection.bg_fill=crate::SELECT;
                ui.spacing_mut().button_padding=egui::vec2(14.,8.);
                ui.label(egui::RichText::new("VAULT IMPORT").color(crate::TEAL).size(12.).strong());
                ui.add_space(5.);
                ui.label(egui::RichText::new(format!("Review {} notes",review.kind.label())).size(26.));
                ui.add_space(12.);
                if let Some(e)=&review.error{
                    ui.colored_label(egui::Color32::LIGHT_RED,e);
                    cancel|=ui.button("Close").clicked();
                    return;
                }
                let Some(p)=&mut review.plan else{
                    ui.spinner();
                    ui.label("Reading source files…");
                    cancel|=ui.button("Cancel").clicked();
                    return
                };
                let selected=p.notes.iter().filter(|n|n.selected).count();
                let count=p.notes.iter().filter(|n|n.selected).map(|n|n.assets.len()).sum::<usize>();
                egui::Frame::NONE.fill(crate::NAV).corner_radius(8.).inner_margin(14).show(ui,|ui|{
                    ui.set_min_width(ui.available_width());
                    ui.add(egui::Label::new(egui::RichText::new(format!("{}   /   {}",self.vaults[self.active].name,p.root)).strong()).truncate());
                    ui.add_space(6.);
                    ui.label(format!("{selected} of {} selected     ·     Files  {count}     ·     Already imported  {}     ·     Skipped  {}",p.notes.len(),p.duplicates,p.skipped.len()));
                    ui.add_space(6.);
                    if review.kind==Kind::Keep{
                        ui.colored_label(crate::MUTED,"Keep JSON only. Reminders and sharing are omitted. Archived notes go to Archive.");
                    }else{
                        let literals=p.notes.iter().filter(|n|n.selected).map(|n|n.literals).sum::<usize>();
                        ui.colored_label(crate::MUTED,format!("Only .md and .markdown files. Literal Markdown sections  {literals}. Linked files stay external."));
                    }
                    ui.colored_label(crate::MUTED,"Changed sources create new copies. Existing notes stay intact.");
                    if self.sync.is_some(){
                        ui.colored_label(egui::Color32::LIGHT_YELLOW,"Selected notes and attachments will sync to your paired devices.");
                    }
                });
                ui.add_space(12.);
                ui.horizontal(|ui|{
                    accept=ui.add_enabled(selected>0,egui::Button::new("Import into vault").fill(crate::SELECT)).clicked();
                    cancel|=ui.button("Cancel").clicked();
                    ui.add_space(16.);
                    if ui.link("Select all").clicked(){for n in &mut p.notes{n.selected=true;}}
                    if ui.link("Clear").clicked(){for n in &mut p.notes{n.selected=false;}}
                });
                ui.add_space(10.);
                ui.separator();
                egui::ScrollArea::vertical().show(ui,|ui|{
                    for msg in &p.skipped{
                        ui.colored_label(egui::Color32::LIGHT_YELLOW,format!("Skipped · {msg}"));
                    }
                    if p.notes.is_empty(){ui.label("No new notes to import.");}
                    for n in &mut p.notes{
                        ui.add_space(6.);
                        ui.horizontal(|ui|{
                            ui.checkbox(&mut n.selected,"");
                            ui.vertical(|ui|{
                                ui.add(egui::Label::new(egui::RichText::new(n.page.display_title()).size(16.)).truncate());
                                ui.add(egui::Label::new(egui::RichText::new(&n.source).color(crate::MUTED)).truncate()).on_hover_text(&n.source);
                                for asset in &n.assets{ui.colored_label(crate::TEAL,format!("+ {}",asset.name));}
                            });
                        });
                        ui.add_space(5.);
                        ui.separator();
                    }
                });
            });
        if cancel {
            self.batch = None;
        } else if accept {
            let mut p = review.plan.take().unwrap();
            p.notes.retain(|n| n.selected);
            let store = self.store.as_mut().unwrap();
            match commit(store, &mut self.vaults, self.active, p) {
                Ok(_) => {
                    self.batch = None;
                    self.focus = true;
                    self.error = None;
                    if let Some(sync) = &mut self.sync {
                        sync.changed();
                    }
                }
                Err(e) => review.error = Some(e.to_string()),
            }
        }
        if cancel || accept {
            ui.ctx().request_repaint();
        }
    }
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    fn fixture(dir: &Path) -> Result<()> {
        fs::write(
            dir.join("packing.json"),
            serde_json::to_vec(&json!({
                "title":"Packing","isArchived":true,"isPinned":true,
                "labels":[{"name":"Travel"}],"createdTimestampUsec":1234567890123_i64,
                "listContent":[{"text":"Toothbrush","isChecked":true},{"text":"Passport","isChecked":false}],
                "attachments":[{"filePath":"note.ogg","mimetype":"audio/ogg"}]
            }))?,
        )?;
        fs::write(dir.join("note.ogg"), b"recording")?;
        Ok(())
    }

    pub(crate) fn check_browser_imports(v: &Vault, profile: &Path) -> Result<()> {
        let root = PathBuf::from(std::env::var("NODEIRA_WEB_FIXTURES")?);
        let known = fingerprints(v);
        let keep = plan(Kind::Keep, &root.join("Keep"), profile, v.id, known.clone())?;
        assert_eq!(keep.duplicates, 1);
        assert_eq!(keep.skipped.len(), 2);
        let markdown = plan(Kind::Markdown, &root.join("Markdown"), profile, v.id, known)?;
        assert_eq!(markdown.duplicates, 1);
        assert_eq!(markdown.notes.len(), 1);
        assert_eq!(markdown.notes[0].page.title, "Skip");
        let packing = v
            .entries
            .iter()
            .find(|e| e.name() == "Packing" && e.file.is_none())
            .unwrap();
        assert!(packing.pinned());
        let attachment: Uuid =
            serde_json::from_value(packing.page().properties["keepAttachments"][0].clone())?;
        assert_eq!(fs::read(files::path(profile, attachment))?, b"recording");
        Ok(())
    }

    pub(crate) fn keep_fixture(store: &mut Store) -> Result<(Uuid, Uuid)> {
        let tmp = tempfile::tempdir()?;
        fixture(tmp.path())?;
        let (_, mut all) = store.load()?.unwrap();
        let v = &all[0];
        let p = plan(Kind::Keep, tmp.path(), &store.root, v.id, fingerprints(v))?;
        let id = commit(store, &mut all, 0, p)?;
        let e = all[0].get(id).unwrap();
        assert!(e.pinned());
        assert!(all[0].path(e.folder).contains("Archive"));
        assert_eq!(
            e.page().properties["keep"]["createdTimestampUsec"],
            1234567890123_i64
        );
        Ok((
            id,
            serde_json::from_value(e.page().properties["keepAttachments"][0].clone())?,
        ))
    }

    #[test]
    fn keep_attachments_pins_lists_and_rollback() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let mut store = Store::open(tmp.path().join("profile"))?;
        let dir = tmp.path().join("keep");
        fs::create_dir(&dir)?;
        fixture(&dir)?;
        let mut vaults = vec![Vault::empty("Test".into())];
        let id = vaults[0].id;
        store.save(0, &vaults)?;
        let before = serde_json::to_value(&vaults)?;
        let review = plan(Kind::Keep, &dir, &store.root, id, HashSet::new())?;
        fs::write(dir.join("note.ogg"), b"replaced")?;
        assert!(commit(&mut store, &mut vaults, 0, review).is_err());
        assert_eq!(before, serde_json::to_value(&vaults)?);
        store.db.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON local_pages BEGIN SELECT RAISE(ABORT,'disk full'); END;")?;
        let review = plan(Kind::Keep, &dir, &store.root, id, HashSet::new())?;
        assert!(commit(&mut store, &mut vaults, 0, review).is_err());
        assert_eq!(before, serde_json::to_value(&vaults)?);
        assert_eq!(fs::read_dir(store.root.join("files"))?.count(), 0);
        store.db.execute_batch("DROP TRIGGER fail")?;
        let (note, asset) = keep_fixture(&mut store)?;
        let (_, saved) = store.load()?.unwrap();
        assert_eq!(saved[0].active, Some(note));
        assert_eq!(fs::read(files::path(&store.root, asset))?, b"recording");
        Ok(())
    }

    #[test]
    fn reject_malformed_trashed_and_unsafe_keep_files() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().join("source");
        fs::create_dir(&dir)?;
        fs::write(tmp.path().join("outside"), "private")?;
        for (i, data) in [
            r#"{"isTrashed":true,"textContent":"old"}"#,
            "{",
            "{}",
            r#"{"attachments":[{"filePath":"../outside"}]}"#,
            r#"{"attachments":[{"filePath":"missing.png"}]}"#,
            r#"{"textContent":"one\ntwo"}"#,
        ]
        .iter()
        .enumerate()
        {
            fs::write(dir.join(format!("{i}.json")), data)?;
        }
        let p = plan(
            Kind::Keep,
            &dir,
            &tmp.path().join("profile"),
            Uuid::new_v4(),
            HashSet::new(),
        )?;
        assert_eq!(p.skipped.len(), 5);
        assert_eq!(p.notes.len(), 1);
        assert_eq!(p.notes[0].page.blocks[1].text()?, "two");
        Ok(())
    }

    #[test]
    fn nested_markdown_duplicate_and_changed_sources() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let dir = tmp.path().join("source");
        fs::create_dir_all(dir.join("Code/Rust"))?;
        let path = dir.join("Code/Rust/Tasks.MD");
        fs::write(&path, "# Setup\r\n\r\n- [x] Compile\r\n")?;
        fs::write(dir.join(".hidden.md"), "private")?;
        #[cfg(unix)]
        std::os::unix::fs::symlink(&path, dir.join("alias.md"))?;
        let mut store = Store::open(tmp.path().join("profile"))?;
        let mut all = vec![Vault::empty("Test".into())];
        let v = all[0].id;
        let review = plan(Kind::Markdown, &dir, &store.root, v, HashSet::new())?;
        assert_eq!(review.notes.len(), 1);
        let id = commit(&mut store, &mut all, 0, review)?;
        let e = all[0].get(id).unwrap();
        assert_eq!(e.page().blocks[1].kind, "core.check");
        assert_eq!(
            all[0].path(e.folder),
            "Markdown import   /   Code   /   Rust"
        );
        all[0].entries[0].trashed = Some(true);
        let known = fingerprints(&all[0]);
        let repeat = plan(Kind::Markdown, &dir, &store.root, v, known.clone())?;
        assert_eq!(repeat.duplicates, 1);
        assert!(repeat.notes.is_empty());
        fs::write(&path, "new version")?;
        let changed = plan(Kind::Markdown, &dir, &store.root, v, known)?;
        let new_id = commit(&mut store, &mut all, 0, changed)?;
        assert_ne!(new_id, id);
        assert_eq!(all[0].entries.len(), 2);
        assert_eq!(all[0].get(id).unwrap().page().blocks[0].text()?, "Setup");
        Ok(())
    }
}
