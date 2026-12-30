//! The Linux launcher and keyboard shortcut share one Inbox action.
use super::*;

use nodeira_document::Editor;

// Keep the real editor (including its selection and undo history) outside
// the persisted vault until an edit is accepted.
pub(super) struct Draft {
    vault: Uuid,
    editor: Editor,
    previous_focus: Option<egui::Id>,
}

impl Draft {
    pub(super) fn new(
        vault: Uuid,
        previous_focus: Option<egui::Id>,
    ) -> nodeira_document::Result<Self> {
        Ok(Self {
            vault,
            previous_focus,
            editor: Editor::new(workspace::page("", ""))?,
        })
    }

    fn show(&mut self, ui: &mut Ui, vault: &Vault, focus: bool) -> nodeira_document::Result<bool> {
        ui.horizontal(|ui| {
            ui.colored_label(TEAL, "Quick capture");
            ui.label(&vault.name);
        });
        ui.add_space(8.);
        ui.heading("Inbox");
        ui.colored_label(MUTED, "Start typing to save a note. Press Esc to cancel.");
        ui.add_space(20.);
        let (_, action) = continuous::show(
            ui,
            &mut self.editor,
            0,
            focus,
            "Quick capture",
            &vault.disabled,
        )?;
        if let Some(action) = action {
            action.apply(&mut self.editor)?;
        }
        // Slash search gets first refusal on Escape.
        Ok(ui.button("Cancel").clicked()
            || ui.input_mut(|i| i.consume_key(Modifiers::NONE, Key::Escape)))
    }
}

impl Desktop {
    pub(super) fn show_draft(&mut self, ui: &mut Ui, focus: bool) {
        let Some(mut draft) = self.capture_draft.take() else {
            return;
        };
        let vault = &mut self.vaults[self.active];
        self.focus = true;
        if draft.vault != vault.id {
            ui.ctx().request_repaint();
            self.error = Some("Active vault changed. Reopen Quick capture.".into());
            return;
        }
        let result = egui::CentralPanel::default()
            .frame(Frame::NONE.fill(BG).inner_margin(32))
            .show(ui, |ui| draft.show(ui, vault, focus))
            .inner;
        if draft.editor.can_undo() {
            vault.capture(draft.editor);
            self.local_visible = false;
        } else if matches!(result, Ok(false)) {
            self.capture_draft = Some(draft);
        } else if let Some(id) = draft.previous_focus {
            self.focus = false;
            ui.memory_mut(|m| m.request_focus(id));
        }
        if self.capture_draft.is_none() {
            ui.ctx().request_repaint();
        }
        if let Err(err) = result {
            self.error = Some(err.to_string());
        }
    }
}

impl Vault {
    fn capture(&mut self, editor: Editor) {
        let id = Uuid::new_v5(&self.id, b"nodeira/inbox");
        let inbox = self
            .folders
            .iter()
            .find(|f| f.id == id || (f.parent.is_none() && f.name == "Inbox"))
            .map(|f| f.id)
            .unwrap_or_else(|| self.add_folder_with_id(id, None, "Inbox".into()));
        self.destination = (!self.hidden_folder(Some(inbox))).then_some(inbox);
        self.open_new_editor(editor);
    }
}

#[cfg(unix)]
pub(super) fn forward() -> bool {
    use std::os::unix::net::UnixDatagram;
    let profile = match sync::account::Account::load() {
        Ok(Some(account)) => account.profile(),
        Ok(None) => store::profile(),
        Err(_) => return false,
    };
    profile.ok().is_some_and(|dir| {
        UnixDatagram::unbound()
            .and_then(|socket| socket.send_to(b"capture", dir.join("capture.sock")))
            .is_ok()
    })
}

#[cfg(unix)]
pub(super) fn listen(
    dir: &std::path::Path,
    ctx: egui::Context,
) -> std::io::Result<std::sync::mpsc::Receiver<()>> {
    use std::os::unix::{
        fs::{FileTypeExt, PermissionsExt},
        net::UnixDatagram,
    };
    // Called only while holding the profile writer lock.
    let path = dir.join("capture.sock");
    if std::fs::symlink_metadata(&path).is_ok_and(|m| m.file_type().is_socket()) {
        std::fs::remove_file(&path)?;
    }
    let socket = UnixDatagram::bind(&path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    let (tx, rx) = std::sync::mpsc::sync_channel(1);
    std::thread::spawn(move || {
        let mut buf = [0u8; 8];
        while let Ok(n) = socket.recv(&mut buf) {
            if &buf[..n] == b"capture" && tx.try_send(()).is_ok() {
                ctx.send_viewport_cmd(egui::ViewportCommand::Minimized(false));
                ctx.send_viewport_cmd(egui::ViewportCommand::Focus);
                ctx.request_repaint();
            }
        }
    });
    Ok(rx)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn capture_uses_the_same_inbox_after_rename() {
        let mut v = Vault::empty("Test".into());
        v.capture(Draft::new(v.id, None).unwrap().editor);
        let id = v.destination;
        v.folders[0].name = "Quick thoughts".into();
        v.destination = None;
        v.capture(Draft::new(v.id, None).unwrap().editor);
        assert_eq!(v.folders.len(), 1);
        assert_eq!(v.entries.len(), 2);
        assert_eq!(v.current().unwrap().folder, id);
    }
}
