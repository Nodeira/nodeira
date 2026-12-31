use super::*;

#[derive(Default)]
pub(super) struct Palette {
    query: String,
    selected: usize,
}

#[derive(Clone, Copy)]
enum Action {
    Page(Uuid),
    New(Prompt),
    Capture,
    Import,
    Markdown,
    Batch(batch::Kind),
    ExportVault,
    RestoreVault,
    History,
    Inspector,
    Explorer,
}

impl Desktop {
    pub(super) fn palette(&mut self, ui: &mut Ui) {
        if self.prompt.is_some() || self.history.is_some() || self.links.is_some() {
            return;
        }
        if ui.input_mut(|i| {
            i.consume_key(Modifiers::COMMAND | Modifiers::SHIFT, Key::P)
                || i.consume_key(Modifiers::COMMAND, Key::K)
        }) {
            self.palette = Some(Palette {
                query: ">".into(),
                selected: 0,
            });
        } else if ui.input_mut(|i| i.consume_key(Modifiers::COMMAND, Key::P)) {
            self.palette = Some(Palette::default());
        }
        let Some(palette) = &mut self.palette else {
            return;
        };
        let vault = &self.vaults[self.active];
        let mut chosen = None;
        let response = egui::Modal::new(egui::Id::unique("switcher")).show(ui.ctx(), |ui| {
            ui.set_width(490.);
            let input = ui.add(
                egui::TextEdit::singleline(&mut palette.query)
                    .hint_text("Search pages or type > for commands")
                    .desired_width(f32::INFINITY)
                    .margin(9),
            );
            let input = input.accessible_name(if palette.query.starts_with('>') {
                "Command palette"
            } else {
                "Switch page"
            });
            input.request_focus();
            if input.changed() {
                palette.selected = 0;
            }
            let query = palette.query.trim().to_lowercase();
            let mut items = vec![];
            if let Some(commands) = query.strip_prefix('>') {
                for (label, action) in [
                    ("Quick capture in Inbox", Action::Capture),
                    ("New page", Action::New(Prompt::Page)),
                    ("New canvas", Action::New(Prompt::Canvas)),
                    ("New folder", Action::New(Prompt::Folder)),
                    ("New vault", Action::New(Prompt::Vault)),
                    ("Open or resume local Markdown file", Action::Markdown),
                    ("Import file", Action::Import),
                    (
                        "Import Markdown folder",
                        Action::Batch(batch::Kind::Markdown),
                    ),
                    (
                        "Import Google Keep folder",
                        Action::Batch(batch::Kind::Keep),
                    ),
                    ("Export portable vault", Action::ExportVault),
                    ("Restore portable vault offline", Action::RestoreVault),
                    ("Toggle explorer", Action::Explorer),
                    ("Toggle inspector", Action::Inspector),
                    ("Page history", Action::History),
                ] {
                    if label.to_lowercase().contains(commands.trim())
                        && (!matches!(action, Action::History) || vault.active.is_some())
                    {
                        items.push((0, label.to_string(), action));
                    }
                }
            } else {
                let matches = self.store.as_ref().and_then(|store| store.matching(&query));
                for e in vault.entries.iter().filter(|e| !vault.hidden(e)) {
                    let title = e.name().to_lowercase();
                    let rank = if query.is_empty() {
                        if vault.tabs.contains(&e.page().id) {
                            0
                        } else {
                            1
                        }
                    } else if title.starts_with(&query) {
                        0
                    } else if title.contains(&query) {
                        1
                    } else if matches.as_ref().map_or_else(
                        || search::searchable(e).contains(&query),
                        |ids| ids.contains(&e.page().id),
                    ) {
                        2
                    } else {
                        continue;
                    };
                    items.push((
                        rank,
                        format!("{}    ·    {}", e.name(), vault.path(e.folder)),
                        Action::Page(e.page().id),
                    ));
                }
                items.sort_by_key(|row| row.0);
            }
            if items.is_empty() {
                menu_status(ui.colored_label(MUTED, "No matches"), "No matches", 0, 0);
                return;
            }
            palette.selected = palette.selected.min(items.len() - 1);
            let previous = palette.selected;
            ui.input_mut(|i| {
                if i.consume_key(Modifiers::NONE, Key::ArrowDown) {
                    palette.selected = (palette.selected + 1) % items.len();
                }
                if i.consume_key(Modifiers::NONE, Key::ArrowUp) {
                    palette.selected = (palette.selected + items.len() - 1) % items.len();
                }
                if i.key_pressed(Key::Enter) {
                    chosen = Some(items[palette.selected].2);
                }
            });
            egui::ScrollArea::vertical()
                .max_height(285.)
                .show(ui, |ui| {
                    for (i, (_, label, action)) in items.iter().enumerate() {
                        let selected = i == palette.selected;
                        let row = ui.add_sized(
                            [ui.available_width(), 27.],
                            egui::Button::selectable(selected, label.as_str()).truncate(),
                        );
                        if selected && (input.changed() || previous != palette.selected) {
                            row.scroll_to_me(None);
                        }
                        if row.clicked() {
                            chosen = Some(*action);
                        }
                    }
                });
            menu_status(
                ui.colored_label(MUTED, "↑ ↓  Select     Enter  Open     Esc  Close"),
                &items[palette.selected].1,
                palette.selected,
                items.len(),
            );
        });
        if response.should_close() || chosen.is_some() {
            self.palette = None;
            self.focus = true;
        }
        match chosen {
            Some(Action::Page(id)) => {
                let vault = &mut self.vaults[self.active];
                vault.open(id);
                vault.search.clear();
                vault.extension = None;
                vault.view = View::Files;
            }
            Some(Action::Capture) => {
                self.start_capture = true;
                ui.ctx().request_repaint();
            }
            Some(Action::New(kind)) => self.ask(kind),
            Some(Action::Markdown) => self.open_markdown(None),
            Some(Action::Import) => self.pick_file(),
            Some(Action::Batch(kind)) => {
                if let Some(dir) = rfd::FileDialog::new()
                    .set_title("Choose a source folder to preview")
                    .pick_folder()
                {
                    self.start_batch(kind, dir);
                }
            }
            Some(Action::ExportVault) => self.portable_vault(false),
            Some(Action::RestoreVault) => self.portable_vault(true),
            Some(Action::History) => {
                self.history = self.vaults[self.active].active.map(history::Browser::new)
            }
            Some(Action::Inspector) => self.vaults[self.active].inspector ^= true,
            Some(Action::Explorer) => self.explorer ^= true,
            None => {}
        }
    }
}
