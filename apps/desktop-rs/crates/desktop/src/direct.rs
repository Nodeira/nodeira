//! One local Markdown working buffer. Neither paths nor recovery data enter vault records.
use crate::portable::flush as sync_dir;
use crate::{BG, INK, MUTED, TEAL, files};
use eframe::egui::{self, Key, Modifiers, Ui};
use nodeira_document::{MAX_BYTES, Uuid};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tempfile::NamedTempFile;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const DRAFT: &str = "markdown-draft.json";

#[derive(Serialize, Deserialize)]
struct Buffer {
    path: PathBuf,
    // Full original UTF-8 bytes, including any BOM and original newlines.
    base: String,
    text: String,
}

pub(super) struct LocalFile {
    buffer: Buffer,
    original: String,
    readonly: Option<&'static str>,
    other: Option<String>,
    warning: Option<String>,
    error: Option<String>,
    checkpoint_error: Option<String>,
    pending: bool,
    last_check: Instant,
    preview: bool,
    compare: bool,
    discard: bool,
    import: Option<crate::markdown::Import>,
    notice: Option<String>,
    id: Uuid,
}

fn location(root: &Path, path: &Path) -> Result<PathBuf> {
    let parent = path.parent().ok_or("Missing directory")?;
    let parent = if parent.as_os_str().is_empty() {
        Path::new(".")
    } else {
        parent
    };
    let parent = parent.canonicalize()?;
    // Windows canonicalization adds a verbatim prefix to ordinary drive paths.
    #[cfg(windows)]
    let root = root.canonicalize()?;
    if parent.starts_with(root) {
        return Err("Choose a file outside the Nodeira profile".into());
    }
    let path = parent.join(path.file_name().ok_or("Missing filename")?);
    if !matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .map(str::to_ascii_lowercase)
            .as_deref(),
        Some("md" | "markdown")
    ) {
        return Err("Select a .md or .markdown file".into());
    }
    path.to_str().ok_or("A UTF-8 filename is required")?;
    Ok(path)
}

fn read(root: &Path, path: &Path) -> Result<(Vec<u8>, fs::Metadata)> {
    if location(root, path)? != path || !path.symlink_metadata()?.is_file() {
        return Err("Choose a regular file, not a symlink".into());
    }
    let file = File::open(path)?;
    let meta = file.metadata()?;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1).read_to_end(&mut bytes)?;
    if bytes.len() > MAX_BYTES {
        return Err("Markdown exceeds 4 MiB".into());
    }
    Ok((bytes, meta))
}

fn normalize(raw: &str) -> String {
    raw.strip_prefix('\u{feff}')
        .unwrap_or(raw)
        .replace("\r\n", "\n")
}

fn unsupported(raw: &str) -> bool {
    let rest = raw.replace("\r\n", "");
    raw.contains('\0') || rest.contains('\r') || (raw.contains("\r\n") && rest.contains('\n'))
}

// Never drop a different revision if another writer wins the final rename race.
// Detach the temp guard before exchange so even an interrupted check retains it.
#[cfg(target_os = "linux")]
fn exchange(
    tmp: NamedTempFile,
    target: &Path,
    expected: &fs::Metadata,
    bytes: &[u8],
) -> Result<()> {
    use rustix::fs::{CWD, RenameFlags, renameat_with};
    use std::os::unix::fs::MetadataExt;
    let (_, staged) = tmp.keep()?;
    if let Err(err) = renameat_with(CWD, &staged, CWD, target, RenameFlags::EXCHANGE) {
        let _ = fs::remove_file(staged);
        return Err(
            format!("Atomic exchange unavailable · {err}. Save a new copy instead.").into(),
        );
    }
    let same = staged.symlink_metadata().is_ok_and(|m| {
        m.is_file()
            && m.dev() == expected.dev()
            && m.ino() == expected.ino()
            && m.len() == bytes.len() as u64
            && m.mode() == expected.mode()
    }) && fs::read(&staged).is_ok_and(|data| data == bytes);
    if !same {
        return Err(format!("Concurrent save · Your text is at the original path. The competing file was retained at {}", staged.display()).into());
    }
    fs::remove_file(staged)?;
    Ok(())
}

impl LocalFile {
    pub(super) fn open(root: &Path, path: &Path) -> Result<Self> {
        let path = location(root, path)?;
        let (bytes, _) = read(root, &path)?;
        let (base, readonly) = match String::from_utf8(bytes) {
            Ok(s) if unsupported(&s) => (
                s,
                Some("Read only · Mixed line endings, lone CR or binary data"),
            ),
            Ok(s) => (s, None),
            Err(e) => (
                String::from_utf8_lossy(e.as_bytes()).into_owned(),
                Some("Read only · Unsupported encoding, showing replacement characters"),
            ),
        };
        Ok(Self::new(
            Buffer {
                path,
                text: normalize(&base),
                base,
            },
            readonly,
        ))
    }

    fn new(buffer: Buffer, readonly: Option<&'static str>) -> Self {
        Self {
            original: normalize(&buffer.base),
            buffer,
            readonly,
            other: None,
            warning: None,
            error: None,
            checkpoint_error: None,
            pending: false,
            last_check: Instant::now(),
            preview: false,
            compare: false,
            discard: false,
            import: None,
            notice: None,
            id: Uuid::new_v4(),
        }
    }

    pub(super) fn recover(root: &Path) -> Result<Option<Self>> {
        let file = root.join(DRAFT);
        if !file.try_exists()? {
            return Ok(None);
        }
        let buffer: Buffer = serde_json::from_reader(File::open(file)?)?;
        if !buffer.path.is_absolute() || unsupported(&buffer.base) || buffer.base.len() > MAX_BYTES
        {
            return Err("Invalid Markdown recovery record".into());
        }
        let mut editor = Self::new(buffer, None);
        editor.check(root);
        Ok(Some(editor))
    }

    pub(super) fn can_suspend(&self) -> bool {
        !self.pending && self.import.is_none()
    }

    fn dirty(&self) -> bool {
        self.buffer.text != self.original
    }

    fn bytes(&self) -> Result<String> {
        if self.readonly.is_some() {
            return Err("Read-only source".into());
        }
        let mut text = self.buffer.text.clone();
        if text.contains(['\r', '\0']) {
            return Err("Unsupported control character in Markdown".into());
        }
        if self.buffer.base.contains("\r\n") {
            text = text.replace('\n', "\r\n");
        }
        if self.buffer.base.starts_with('\u{feff}') {
            text.insert(0, '\u{feff}');
        }
        Ok(text)
    }

    fn check(&mut self, root: &Path) {
        self.last_check = Instant::now();
        self.other = None;
        self.warning = match read(root, &self.buffer.path) {
            Ok((bytes, _)) if bytes == self.buffer.base.as_bytes() => None,
            Ok((bytes, _)) => {
                self.other = Some(String::from_utf8_lossy(&bytes).into_owned());
                Some(
                    "Another editor changed the original. Compare, reload or save a new copy."
                        .into(),
                )
            }
            Err(e) => Some(format!("Original unavailable · {e}")),
        };
        if self.other.is_none() {
            self.compare = false;
        }
    }

    fn save(&mut self, root: &Path) -> Result<()> {
        if !self.dirty() {
            return Ok(());
        }
        let text = self.bytes()?;
        if text.len() > MAX_BYTES {
            return Err("Over 4 MiB. Save a new copy or shorten the draft.".into());
        }
        let target = &self.buffer.path;
        let parent = target.parent().ok_or("Missing parent")?;
        if location(root, target)? != *target {
            return Err("Directory changed".into());
        }
        let mut tmp = NamedTempFile::new_in(parent)?;
        tmp.write_all(text.as_bytes())?;
        let (bytes, meta) = read(root, target)?;
        if bytes != self.buffer.base.as_bytes() {
            return Err("Original changed since opening".into());
        }
        if meta.permissions().readonly() {
            return Err("Original is read only".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if meta.nlink() != 1
                || meta.uid() != tmp.as_file().metadata()?.uid()
                || meta.mode() & 0o7000 != 0
            {
                return Err(
                    "For a linked, special or differently owned file, save a new copy".into(),
                );
            }
        }
        tmp.as_file().set_permissions(meta.permissions())?;
        tmp.as_file().sync_all()?;
        // Recheck after staging and flushing the replacement.
        let (now, latest) = read(root, target)?;
        if now != bytes || latest.permissions() != meta.permissions() {
            return Err("File changed during save".into());
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            if latest.ino() != meta.ino()
                || latest.dev() != meta.dev()
                || latest.nlink() != 1
                || latest.uid() != meta.uid()
            {
                return Err("File replaced during save".into());
            }
        }
        #[cfg(target_os = "linux")]
        exchange(tmp, target, &latest, &bytes)?;
        #[cfg(not(target_os = "linux"))]
        tmp.persist(target)?;
        sync_dir(parent)?;
        self.buffer.base = text;
        self.original.clone_from(&self.buffer.text);
        self.pending = true;
        self.check(root);
        Ok(())
    }

    fn copy(&self, root: &Path, dest: &Path) -> Result<()> {
        let path = location(root, dest)?;
        let parent = path.parent().ok_or("Missing parent")?;
        let mut tmp = NamedTempFile::new_in(parent)?;
        tmp.write_all(self.bytes()?.as_bytes())?;
        tmp.as_file().sync_all()?;
        tmp.persist_noclobber(&path)?;
        sync_dir(parent)
    }

    fn checkpoint(&mut self, root: &Path) -> Result<()> {
        let path = root.join(DRAFT);
        if self.dirty() {
            let mut tmp = NamedTempFile::new_in(root)?;
            serde_json::to_writer(&mut tmp, &self.buffer)?;
            tmp.as_file().sync_all()?;
            tmp.persist(path)?;
        } else if path.try_exists()? {
            fs::remove_file(path)?;
        }
        sync_dir(root)?;
        self.pending = false;
        Ok(())
    }
}

impl LocalFile {
    fn show(&mut self, ui: &mut Ui, root: &Path) -> bool {
        if self.readonly.is_none() {
            if self.last_check.elapsed() >= Duration::from_secs(1) {
                self.check(root);
            }
            ui.ctx().request_repaint_after(Duration::from_secs(1));
        }
        let mut close = ui.input_mut(|i| i.consume_key(Modifiers::COMMAND, Key::W));
        let mut save = ui.input_mut(|i| i.consume_key(Modifiers::COMMAND, Key::S));
        let mut reload = false;
        ui.spacing_mut().button_padding = egui::vec2(10., 6.);
        ui.horizontal(|ui| {
            close |= ui
                .button("‹ Vaults")
                .on_hover_text("Back to vaults · Ctrl W")
                .clicked();
            ui.add_space(6.);
            ui.colored_label(TEAL, "Local Markdown");
            ui.colored_label(MUTED, "·  Outside sync");
            if self.dirty() {
                ui.colored_label(egui::Color32::LIGHT_YELLOW, "·  Unsaved changes");
            }
        });
        ui.add_space(9.);
        let name = self
            .buffer
            .path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy();
        ui.add(
            egui::Label::new(egui::RichText::new(name).size(23.).strong().color(INK)).truncate(),
        )
        .on_hover_text(self.buffer.path.display().to_string());
        ui.add_space(8.);
        ui.horizontal_wrapped(|ui| {
            ui.selectable_value(&mut self.preview, false, "Source");
            ui.selectable_value(&mut self.preview, true, "Preview");
            save |= ui
                .add_enabled(
                    self.dirty() && self.warning.is_none(),
                    egui::Button::new("Save original"),
                )
                .clicked();
            if self.readonly.is_none()
                && ui.button("Save new copy…").clicked()
                && let Some(dest) = rfd::FileDialog::new().set_file_name("copy.md").save_file()
            {
                match self.copy(root, &dest) {
                    Ok(()) => {
                        self.error = None;
                        self.notice = Some(format!("Copy saved to {}", dest.display()));
                    }
                    Err(e) => self.error = Some(format!("Choose a new filename · {e}")),
                }
            }
            if self.readonly.is_none() && ui.button("Import as page…").clicked() {
                let name = self
                    .buffer
                    .path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("Markdown");
                match crate::markdown::parse(name, &self.buffer.text) {
                    Ok(import) => self.import = Some(import),
                    Err(e) => self.error = Some(e),
                }
            }
            if self.dirty() && ui.button("Discard…").clicked() {
                self.discard = true;
            }
        });
        ui.add_space(7.);
        if let Some(msg) = &self.notice {
            ui.colored_label(TEAL, msg);
        }
        if let Some(reason) = self.readonly {
            ui.colored_label(egui::Color32::LIGHT_YELLOW, reason);
        }
        if let Some(reason) = &self.warning {
            ui.colored_label(egui::Color32::LIGHT_YELLOW, reason);
            ui.horizontal(|ui| {
                if self.other.is_some() {
                    ui.toggle_value(&mut self.compare, "Compare");
                }
                if ui.button("Reload from disk").clicked() {
                    if self.dirty() {
                        self.discard = true;
                    } else {
                        reload = true;
                    }
                }
            });
        }
        if self.discard {
            ui.horizontal_wrapped(|ui| {
                ui.label("Discard your local edits?");
                reload |= ui.button("Discard and reload").clicked();
                if ui.button("Discard and close").clicked() {
                    self.buffer.text.clone_from(&self.original);
                    self.pending = true;
                    close = true;
                }
                if ui.button("Cancel").clicked() {
                    self.discard = false;
                }
            });
        }
        for msg in [&self.error, &self.checkpoint_error].into_iter().flatten() {
            ui.colored_label(egui::Color32::LIGHT_RED, msg);
        }
        ui.separator();
        if reload {
            match Self::open(root, &self.buffer.path) {
                Ok(next) => {
                    *self = next;
                    self.pending = true;
                }
                Err(e) => self.error = Some(e.to_string()),
            }
        }
        if self.compare
            && let Some(other) = &self.other
        {
            ui.columns(2, |cols| {
                for (i, (title, source)) in
                    [("Nodeira draft", &self.buffer.text), ("On disk", other)]
                        .into_iter()
                        .enumerate()
                {
                    cols[i].strong(title);
                    egui::ScrollArea::both()
                        .id_salt((self.id, i))
                        .show(&mut cols[i], |ui| {
                            ui.monospace(source);
                        });
                }
            });
        } else {
            let height = ui.available_height();
            egui::ScrollArea::vertical()
                .id_salt((self.id, self.preview))
                .show(ui, |ui| {
                    if self.preview {
                        files::markdown(ui, &self.buffer.text);
                    } else if self.readonly.is_some() {
                        ui.monospace(&self.buffer.text);
                    } else {
                        let response = ui.add(
                            egui::TextEdit::multiline(&mut self.buffer.text)
                                .id_salt(self.id)
                                .code_editor()
                                .desired_width(f32::INFINITY)
                                .font(egui::FontId::monospace(16.))
                                .margin(12)
                                .min_size(egui::vec2(0., (height - 28.).max(100.))),
                        );
                        let response = response.accessible_name("Local Markdown editor");
                        if response.gained_focus() {
                            self.discard = false;
                        }
                        if response.changed() {
                            self.pending = true;
                            self.notice = None;
                            self.discard = false;
                        }
                    }
                });
        }
        if save && self.import.is_none() && self.dirty() && self.warning.is_none() {
            self.error = self.save(root).err().map(|e| e.to_string());
            self.check(root);
            ui.ctx().request_repaint();
        }
        if self.pending {
            self.checkpoint_error = self
                .checkpoint(root)
                .err()
                .map(|e| format!("Draft not saved · {e}"));
            if self.pending {
                ui.ctx()
                    .send_viewport_cmd(egui::ViewportCommand::CancelClose);
                ui.ctx().request_repaint_after(Duration::from_secs(1));
                return false;
            }
        }
        close
    }
}

impl crate::Desktop {
    pub(super) fn open_markdown(&mut self, path: Option<PathBuf>) {
        if self.local.is_some() {
            self.local_visible = true;
            return;
        }
        let Some(store) = &self.store else {
            return;
        };
        if store.root.join(DRAFT).try_exists().unwrap_or(true) {
            self.error =
                Some("Preserve and inspect markdown-draft.json before opening another file".into());
            return;
        }
        if let Some(path) = path.or_else(|| {
            rfd::FileDialog::new()
                .add_filter("Markdown", &["md", "markdown"])
                .pick_file()
        }) {
            match LocalFile::open(&store.root, &path) {
                Ok(editor) => {
                    self.local = Some(editor);
                    self.local_visible = true;
                    self.error = None;
                }
                Err(e) => self.error = Some(e.to_string()),
            }
        }
    }

    pub(super) fn local_editor(&mut self, ui: &mut Ui) {
        let Some(editor) = &mut self.local else {
            self.local_visible = false;
            return;
        };
        let Some(store) = &mut self.store else {
            return;
        };
        let close = egui::CentralPanel::default()
            .frame(egui::Frame::NONE.fill(BG).inner_margin(18))
            .show(ui, |ui| editor.show(ui, &store.root))
            .inner;
        if let Some(import) = &editor.import {
            let vault = &mut self.vaults[self.active];
            let mut accept = false;
            let response = egui::Modal::new(egui::Id::unique("markdown-import")).show(ui.ctx(), |ui| {
                ui.set_width(390.);
                ui.heading("Import as a Nodeira page");
                ui.label(format!("{} · {} blocks",import.page.title, import.page.blocks.len()));
                ui.label(format!("{} unsupported sections will stay as literal Markdown in code blocks.",import.literals));
                ui.label(format!("Create an independent copy of the current text at the root of {}. The original stays untouched.",vault.name));
                if self.sync.is_some() {
                    ui.colored_label(egui::Color32::LIGHT_YELLOW,"This page will sync with your other devices.");
                }
                ui.horizontal(|ui| {
                    accept = ui.add_enabled(!editor.pending, egui::Button::new("Create page")).clicked();
                    if ui.button("Cancel").clicked() { ui.close(); }
                });
            });
            if accept {
                let page = editor.import.take().unwrap().page;
                match vault.add(None, page) {
                    Ok(id) => {
                        vault.open(id);
                        vault.view = crate::View::Files;
                        vault.search.clear();
                        vault.extension = None;
                        self.focus = true;
                        self.local_visible = false;
                        if !editor.dirty() {
                            self.local = None;
                        }
                        store.error = store
                            .save(self.active, &self.vaults)
                            .err()
                            .map(|e| e.to_string());
                        if let Some(sync) = &mut self.sync {
                            sync.changed();
                        }
                        ui.ctx().request_repaint();
                    }
                    Err(e) => editor.error = Some(e.to_string()),
                }
            } else if response.should_close() {
                editor.import = None;
            }
            return;
        }
        if close {
            if !editor.dirty() {
                self.local = None;
            }
            self.local_visible = false;
            ui.ctx().request_repaint();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn last_instant_replacement_is_retained() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let target = dir.path().join("test.md");
        fs::write(&target, "original")?;
        let meta = target.metadata()?;
        let mut staged = NamedTempFile::new_in(dir.path())?;
        staged.write_all(b"mine")?;
        let recovery = staged.path().to_owned();
        fs::write(&target, "external")?;
        let message = exchange(staged, &target, &meta, b"original")
            .unwrap_err()
            .to_string();
        assert!(message.contains(&recovery.display().to_string()));
        assert_eq!(fs::read_to_string(recovery)?, "external");
        assert_eq!(fs::read_to_string(target)?, "mine");
        Ok(())
    }

    #[test]
    fn untouched_and_updated_files_preserve_utf8_and_line_endings() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("profile");
        fs::create_dir(&root)?;
        for (initial, expected) in [
            ("", "Ω\n"),
            ("a\n", "a\nΩ\n"),
            ("\u{feff}a\r\n", "\u{feff}a\r\nΩ\r\n"),
        ] {
            let path = dir.path().join("notes.md");
            fs::write(&path, initial)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                fs::set_permissions(&path, fs::Permissions::from_mode(0o640))?;
            }
            let before = path.metadata()?.modified()?;
            let mut file = LocalFile::open(&root, &path)?;
            file.save(&root)?;
            assert_eq!(before, path.metadata()?.modified()?);
            assert_eq!(fs::read_to_string(&path)?, initial);
            file.buffer.text.push_str("Ω\n");
            file.checkpoint(&root)?;
            assert_eq!(fs::read_to_string(&path)?, initial);
            file.save(&root)?;
            file.checkpoint(&root)?;
            assert!(LocalFile::recover(&root)?.is_none());
            assert_eq!(fs::read_to_string(&path)?, expected);
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                assert_eq!(path.metadata()?.permissions().mode() & 0o777, 0o640);
            }
        }
        Ok(())
    }

    #[test]
    fn recover_conflict_save_copy_and_refuse_deleted_original() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("profile");
        fs::create_dir(&root)?;
        let path = dir.path().join("notes.md");
        fs::write(&path, "base")?;
        let mut file = LocalFile::open(&root, &path)?;
        file.buffer.text = "mine".into();
        file.checkpoint(&root)?;
        drop(file);
        let replacement = dir.path().join("replacement");
        fs::write(&replacement, "disk")?;
        fs::rename(replacement, &path)?;
        let mut file = LocalFile::recover(&root)?.unwrap();
        assert_eq!(file.other.as_deref(), Some("disk"));
        assert_eq!(file.buffer.text, "mine");
        assert!(file.save(&root).is_err());
        assert!(file.copy(&root, &path).is_err());
        assert_eq!(fs::read_to_string(&path)?, "disk");
        let copy = dir.path().join("copy.markdown");
        file.copy(&root, &copy)?;
        assert_eq!(fs::read_to_string(copy)?, "mine");
        fs::remove_file(&path)?;
        assert!(file.save(&root).is_err());
        assert!(!path.exists());
        assert!(file.dirty());
        Ok(())
    }

    #[test]
    fn unsupported_sources_and_profile_paths_cannot_be_overwritten() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let root = dir.path().join("profile");
        fs::create_dir(&root)?;
        let path = dir.path().join("test.md");
        for input in [b"a\r\nb\n".as_slice(), b"a\r", b"\xff", b"a\x00b"] {
            fs::write(&path, input)?;
            let mut doc = LocalFile::open(&root, &path)?;
            assert!(doc.readonly.is_some());
            doc.buffer.text = "attempt".into();
            assert!(doc.save(&root).is_err());
            assert_eq!(fs::read(&path)?, input);
        }
        fs::write(root.join("test.md"), "private")?;
        assert!(LocalFile::open(&root, &root.join("test.md")).is_err());
        fs::write(&path, "safe")?;
        let mut doc = LocalFile::open(&root, &path)?;
        doc.buffer.text.push('!');
        let missing = dir.path().join("missing");
        assert!(doc.checkpoint(&missing).is_err());
        assert!(doc.dirty());
        assert!(doc.copy(&root, &root.join("copy.md")).is_err());
        #[cfg(unix)]
        {
            let link = dir.path().join("link.md");
            std::os::unix::fs::symlink(&path, &link)?;
            assert!(LocalFile::open(&root, &link).is_err());
            fs::hard_link(&path, dir.path().join("other"))?;
            assert!(doc.save(&root).is_err());
            assert_eq!(fs::read_to_string(&path)?, "safe");
        }
        Ok(())
    }
}
