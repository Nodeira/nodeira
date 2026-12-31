//! The explorer stores IDs, never row offsets, across frames and sync pulls.
use super::*;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum Row {
    Folder(Uuid),
    Page(Uuid),
}

#[derive(Clone, Copy)]
pub(super) struct Source {
    vault: Uuid,
    row: Row,
    parent: Option<Uuid>,
}

impl Row {
    pub fn source(self, v: &Vault) -> Option<Source> {
        let parent = match self {
            Self::Page(id) => v.get(id).filter(|e| !v.hidden(e))?.folder,
            Self::Folder(id) => {
                v.folders
                    .iter()
                    .find(|f| f.id == id && !v.hidden_folder(Some(id)))?
                    .parent
            }
        };
        Some(Source {
            vault: v.id,
            row: self,
            parent,
        })
    }
}

impl Source {
    pub fn visible(v: &Vault, row: Row, parent: Option<Uuid>) -> Self {
        Self {
            vault: v.id,
            row,
            parent,
        }
    }

    fn accepts(self, v: &Vault, to: Option<Uuid>) -> bool {
        if self.vault != v.id
            || self.parent == to
            || self.row.source(v).is_none_or(|s| s.parent != self.parent)
        {
            return false;
        }
        let mut cursor = to;
        for _ in 0..=v.folders.len() {
            let Some(id) = cursor else { return true };
            if self.row == Row::Folder(id) {
                return false;
            }
            let Some(f) = v
                .folders
                .iter()
                .find(|f| f.id == id && f.trashed != Some(true))
            else {
                return false;
            };
            cursor = f.parent;
        }
        false
    }

    pub fn apply(self, v: &mut Vault, to: Option<Uuid>) -> bool {
        if !self.accepts(v, to) {
            return false;
        }
        match self.row {
            Row::Folder(id) => v.folders.iter_mut().find(|f| f.id == id).unwrap().parent = to,
            Row::Page(id) => {
                v.entries
                    .iter_mut()
                    .find(|e| e.page().id == id)
                    .unwrap()
                    .folder = to;
                if v.active == Some(id) {
                    v.destination = to;
                }
            }
        }
        let mut cursor = to;
        while let Some(id) = cursor {
            v.expanded.insert(id);
            cursor = v.folders.iter().find(|f| f.id == id).and_then(|f| f.parent);
        }
        true
    }
}

pub(super) type Move = (Source, Option<Uuid>);

pub(super) fn target(
    ui: &Ui,
    response: &egui::Response,
    v: &Vault,
    to: Option<Uuid>,
    pending: &mut Option<Move>,
) {
    if let Some(source) = response.dnd_hover_payload::<Source>()
        && source.accepts(v, to)
    {
        ui.painter().rect_stroke(
            response.rect,
            4,
            egui::Stroke::new(1.5, TEAL),
            egui::StrokeKind::Inside,
        );
        if response.dnd_release_payload::<Source>().is_some() {
            *pending = Some((*source, to));
        }
    }
}

pub(super) fn menu(ui: &mut Ui, source: Source, v: &Vault, pending: &mut Option<Move>) {
    ui.menu_button("Move to", |ui| {
        egui::ScrollArea::vertical()
            .max_height(300.)
            .show(ui, |ui| {
                ui.set_width(220.);
                for to in std::iter::once(None).chain(v.folders.iter().map(|f| Some(f.id))) {
                    if source.accepts(v, to)
                        && ui
                            .button(to.map_or_else(|| "Vault root".to_string(), |_| v.path(to)))
                            .clicked()
                    {
                        *pending = Some((source, to));
                        ui.close();
                    }
                }
            });
    });
}

#[derive(Default)]
pub(super) struct Navigation {
    selected: Option<Row>,
    moving: Option<Source>,
    scroll: bool,
}
impl Navigation {
    pub fn start(v: &mut Vault) -> Self {
        v.view = View::Files;
        v.extension = None;
        v.search.clear();
        let mut cursor = v.current().and_then(|e| e.folder);
        while let Some(id) = cursor {
            v.expanded.insert(id);
            cursor = v.folders.iter().find(|f| f.id == id).and_then(|f| f.parent);
        }
        Self {
            selected: v.active.map(Row::Page),
            scroll: true,
            moving: None,
        }
    }
    pub fn paint(&self, ui: &Ui, row: Option<Row>, response: &egui::Response) {
        if self.selected == row {
            ui.painter().rect_stroke(
                response.rect,
                4,
                egui::Stroke::new(1.5, TEAL),
                egui::StrokeKind::Inside,
            );
            if self.scroll {
                response.scroll_to_me(None);
            }
        }
    }
}

impl Desktop {
    pub(super) fn tree_keys(&mut self, ui: &Ui) {
        if self.focus
            || self.prompt.is_some()
            || self.palette.is_some()
            || self.links.is_some()
            || self.history.is_some()
            || self.customize
            || self.rename_folder.is_some()
            || ui.input(|i| i.pointer.any_pressed() || i.key_pressed(Key::Tab))
        {
            self.navigation = None;
        }
        let v = &mut self.vaults[self.active];
        if self.prompt.is_none()
            && self.palette.is_none()
            && self.links.is_none()
            && self.history.is_none()
            && !self.customize
            && self.rename_folder.is_none()
            && ui.input_mut(|i| i.consume_key(Modifiers::NONE, Key::F6))
        {
            if self.navigation.take().is_some() {
                self.focus = true;
                return;
            }
            ui.memory_mut(|m| m.stop_text_input());
            self.explorer = true;
            self.focus = false;
            self.navigation = Some(Navigation::start(v));
        }
        let Some(nav) = &mut self.navigation else {
            return;
        };
        let items = super::explorer::rows(v);
        let mut visible = vec![None];
        visible.extend(items.iter().map(|(r, _)| Some(*r)));
        let Some(index) = visible.iter().position(|r| *r == nav.selected) else {
            *nav = Navigation::start(v);
            self.error = Some("Selection changed. Choose the item again.".into());
            return;
        };
        let key = ui.input_mut(|i| {
            if i.consume_key(Modifiers::COMMAND, Key::M) {
                return Some(Key::M);
            }
            [
                Key::ArrowLeft,
                Key::ArrowRight,
                Key::ArrowUp,
                Key::ArrowDown,
                Key::Home,
                Key::End,
                Key::Enter,
                Key::Escape,
                Key::F2,
            ]
            .into_iter()
            .find(|k| i.consume_key(Modifiers::NONE, *k))
        });
        let Some(key) = key else { return };
        nav.scroll = true;
        let folder = match nav.selected {
            Some(Row::Folder(id)) => Some(id),
            _ => None,
        };
        let source = nav.selected.and_then(|r| r.source(v));
        match key {
            Key::ArrowUp => nav.selected = visible[index.saturating_sub(1)],
            Key::ArrowDown => nav.selected = visible[(index + 1).min(visible.len() - 1)],
            Key::Home => nav.selected = None,
            Key::End => nav.selected = *visible.last().unwrap(),
            Key::ArrowLeft => {
                if !folder.is_some_and(|id| v.expanded.remove(&id)) {
                    nav.selected = source.and_then(|s| s.parent).map(Row::Folder);
                }
            }
            Key::ArrowRight => {
                if !folder.is_some_and(|id| v.expanded.insert(id))
                    && !matches!(nav.selected, Some(Row::Page(_)))
                    && let Some(Some(next)) = visible.get(index + 1)
                    && next.source(v).is_some_and(|s| s.parent == folder)
                {
                    nav.selected = Some(*next);
                }
            }
            Key::M if source.is_some() => nav.moving = source,
            Key::Escape if nav.moving.take().is_some() => self.error = None,
            Key::Escape => {
                self.navigation = None;
                self.focus = true;
            }
            Key::F2 if nav.moving.is_none() => {
                if let Some(id) = folder {
                    self.rename_folder = Some(id);
                    self.folder_name = v.folders.iter().find(|f| f.id == id).unwrap().name.clone();
                    self.navigation = None;
                }
            }
            Key::Enter => {
                if let Some(moving) = nav.moving {
                    if !matches!(nav.selected, Some(Row::Page(_))) && moving.apply(v, folder) {
                        nav.selected = Some(moving.row);
                        nav.moving = None;
                        self.error = None;
                    } else {
                        self.error = Some("Choose a different folder or the vault root".into());
                    }
                } else if let Some(Row::Page(id)) = nav.selected {
                    v.open(id);
                    self.navigation = None;
                    self.focus = true;
                } else {
                    v.destination = folder;
                    if let Some(id) = folder {
                        v.expanded.insert(id);
                    }
                }
            }
            _ => {}
        }
    }
}

pub(super) fn hint(nav: &mut Navigation, ui: &mut Ui) {
    nav.scroll = false;
    ui.add_space(5.);
    ui.label(
        RichText::new(if nav.moving.is_some() {
            "Select folder or Home for root · Enter to move · Esc to cancel"
        } else {
            "↑ ↓ Navigate · Enter Open · Ctrl+M Move · F6 Editor"
        })
        .size(12.)
        .color(MUTED),
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn refuse_stale_foreign_hidden_and_cyclic_moves() {
        let mut v = Vault::empty("Test".into());
        let a = v.add_folder(None, "a".into());
        let b = v.add_folder(Some(a), "b".into());
        let c = v.add_folder(None, "c".into());
        let branch = Row::Folder(a).source(&v).unwrap();
        assert!(!branch.apply(&mut v, Some(a)));
        assert!(!branch.apply(&mut v, Some(b)));
        assert!(!branch.apply(&mut v, Some(Uuid::new_v4())));
        assert!(branch.apply(&mut v, Some(c)));
        assert!(!branch.apply(&mut v, Some(b)));
        v.create_page("Note".into()).unwrap();
        let note = Row::Page(v.active.unwrap()).source(&v).unwrap();
        let mut other = Vault::empty("Other".into());
        assert!(!note.apply(&mut other, Some(b)));
        v.expanded.clear();
        assert!(note.apply(&mut v, Some(b)));
        assert_eq!(v.expanded.len(), 3);
        assert_eq!(v.destination, Some(b));
        assert!(!note.apply(&mut v, Some(a)));
        let current = note.row.source(&v).unwrap();
        v.folders[2].trashed = Some(true);
        assert!(!current.apply(&mut v, None));
        assert!(Row::Folder(b).source(&v).is_none());
    }
}
