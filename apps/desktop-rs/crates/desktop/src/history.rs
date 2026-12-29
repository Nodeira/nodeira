//! Local and shared revision browser. Restoring changes only the document and is undoable.
use super::*;
use nodeira_document::{Block, Page};

enum Download {
    List(Vec<(i64, String)>),
    Page(Page),
}

pub(super) struct Browser {
    shared: bool,
    list: Option<Vec<(i64, String)>>,
    pending: Option<std::sync::mpsc::Receiver<Result<Download, String>>>,
    error: Option<String>,
    page: Uuid,
    selected: Option<i64>,
    preview: Option<Page>,
}

fn preview(ui: &mut Ui, blocks: &[Block]) {
    for b in blocks {
        if let Ok(text) = b.text() {
            let mark = if b.kind == "core.check" {
                if b.props.get("checked").is_some_and(|v| v == true) {
                    "[x] "
                } else {
                    "[ ] "
                }
            } else {
                ""
            };
            ui.label(format!("{mark}{text}"));
        } else {
            ui.colored_label(MUTED, &b.kind);
        }
        if !b.children.is_empty() {
            ui.indent(b.id, |ui| preview(ui, &b.children));
        }
    }
}

impl Desktop {
    pub(super) fn show_history(&mut self, ui: &mut Ui) {
        let (Some(browser), Some(store)) = (&mut self.history, &mut self.store) else {
            return;
        };
        let Some(editor) = self.vaults[self.active]
            .editor()
            .filter(|e| e.page().id == browser.page)
        else {
            self.history = None;
            return;
        };
        let mut close = false;
        let response = egui::Modal::new(egui::Id::unique("page-history")).show(ui.ctx(), |ui| {
            ui.set_width(510.);
            ui.horizontal(|ui| {
                ui.heading("Page history");
                right(ui, |ui| close = ui.button("Close").clicked());
            });
            let remote = self.sync.as_ref().and_then(sync::Sync::history);
            if let Some(client) = remote.as_ref() {
                ui.horizontal(|ui| {
                    if ui
                        .selectable_label(!browser.shared, "On this device")
                        .clicked()
                    {
                        *browser = Browser::new(browser.page);
                    }
                    if ui
                        .selectable_label(browser.shared, "Synced versions")
                        .clicked()
                    {
                        *browser = Browser::new(browser.page);
                        browser.shared = true;
                        browser.fetch(client.clone(), None);
                    }
                });
            }
            if let Some(rx) = browser.pending.as_ref() {
                use std::sync::mpsc::TryRecvError;
                match rx.try_recv() {
                    Ok(Ok(Download::List(items))) => browser.list = Some(items),
                    Ok(Ok(Download::Page(page))) => browser.preview = Some(page),
                    Ok(Err(e)) => browser.error = Some(e),
                    Err(TryRecvError::Disconnected) => {
                        browser.error = Some("History unavailable".into())
                    }
                    Err(TryRecvError::Empty) => {
                        ui.spinner();
                        ui.ctx()
                            .request_repaint_after(std::time::Duration::from_millis(100));
                        return;
                    }
                }
                browser.pending = None;
            }
            if let Some(e) = browser.error.as_ref() {
                ui.label(e);
                ui.label("Select Synced versions to retry.");
                return;
            }
            ui.colored_label(MUTED, "Up to 50 versions · UTC");
            let revisions = if browser.shared {
                browser.list.clone().unwrap_or_default()
            } else {
                match store.revisions(browser.page) {
                    Ok(items) => items,
                    Err(err) => {
                        ui.label(err.to_string());
                        return;
                    }
                }
            };
            if revisions.is_empty() {
                ui.label("No earlier versions saved yet.");
                return;
            }
            let latest = revisions[0].0;
            let selected = browser.selected.unwrap_or(revisions[0].0);
            let label = |seq: i64, date: &str| format!("{date}   ·   #{seq}");
            let active = revisions
                .iter()
                .find(|(seq, _)| *seq == selected)
                .unwrap_or(&revisions[0]);
            let mut next = active.0;
            egui::ComboBox::from_id_salt("revision")
                .width(270.)
                .selected_text(label(active.0, &active.1))
                .show_ui(ui, |ui| {
                    for (seq, date) in revisions {
                        ui.selectable_value(&mut next, seq, label(seq, &date));
                    }
                });
            if browser.selected != Some(next) {
                if browser.shared {
                    if let Some(client) = remote {
                        browser.fetch(client, Some(next));
                        ui.ctx().request_repaint();
                    }
                    return;
                }
                match store.revision(browser.page, next) {
                    Ok(page) => {
                        browser.preview = Some(page);
                        browser.selected = Some(next);
                    }
                    Err(err) => {
                        ui.label(err.to_string());
                        return;
                    }
                }
            }
            if let Some(page) = browser.preview.as_ref() {
                ui.separator();
                egui::ScrollArea::vertical()
                    .id_salt(next)
                    .max_height((ui.ctx().content_rect().height() - 220.).min(395.))
                    .show(ui, |ui| {
                        ui.label(RichText::new(page.display_title()).size(20.).strong());
                        if let Some(meta) = page.properties.get("kindMeta") {
                            ui.colored_label(MUTED, meta.to_string());
                        }
                        preview(ui, &page.blocks);
                    });
                ui.separator();
                let ready = !browser.shared
                    || self
                        .sync
                        .as_ref()
                        .is_some_and(|s| s.can_restore(editor.page(), latest));
                ui.label(if ready {
                    "Restores title, contents and properties. Keeps the current folder."
                } else {
                    "Sync changes and reopen history before restoring."
                });
                if ui
                    .add_enabled(
                        ready && page != editor.page(),
                        egui::Button::new("Restore this version"),
                    )
                    .clicked()
                {
                    match editor.restore(page.clone()) {
                        Ok(()) => {
                            store.end_group(browser.page);
                            self.focus = true;
                            close = true;
                        }
                        Err(err) => self.error = Some(err.to_string()),
                    }
                }
            }
        });
        if close || response.should_close() {
            self.history = None;
        }
    }
}
impl Browser {
    fn fetch(&mut self, client: sync::HistoryClient, rev: Option<i64>) {
        let id = self.page;
        self.preview = None;
        self.selected = rev;
        let (tx, rx) = std::sync::mpsc::channel();
        self.pending = Some(rx);
        std::thread::spawn(move || {
            let result = match rev {
                Some(seq) => client.page(id, seq).map(Download::Page),
                None => client.list(id).map(Download::List),
            };
            let _ = tx.send(result.map_err(|e| e.to_string()));
        });
    }
    pub(super) fn new(page: Uuid) -> Self {
        Self {
            page,
            shared: false,
            list: None,
            pending: None,
            error: None,
            selected: None,
            preview: None,
        }
    }
}
