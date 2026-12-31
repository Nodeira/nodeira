use super::*;

use super::tree::Row;
// Walk iteratively so deeply nested imports do not consume the call stack.
pub(super) fn rows(v: &Vault) -> Vec<(Row, usize)> {
    let mut children = std::collections::HashMap::<Option<Uuid>, Vec<Row>>::new();
    for folder in v.folders.iter().filter(|f| f.trashed != Some(true)) {
        if folder.parent.is_none()
            && folder.name == "Inbox"
            && !v.folders.iter().any(|f| f.parent == Some(folder.id))
            && !v
                .entries
                .iter()
                .any(|e| e.folder == Some(folder.id) && !organizer::quick(v, e))
        {
            continue;
        }
        children
            .entry(folder.parent)
            .or_default()
            .push(Row::Folder(folder.id));
    }
    // Match the browser and Android regardless of sync arrival order.
    let mut files: Vec<_> = v
        .entries
        .iter()
        .filter(|e| e.trashed != Some(true) && !organizer::standalone(e) && !organizer::quick(v, e))
        .collect();
    files.sort_by_cached_key(|entry| {
        let page = entry.page();
        let rank = page
            .properties
            .get("treePosition")
            .and_then(|v| v.as_i64())
            .filter(|n| n.unsigned_abs() <= 9_007_199_254_740_991);
        (rank.unwrap_or(i64::MAX), page.id)
    });
    for entry in files {
        children
            .entry(entry.folder)
            .or_default()
            .push(Row::Page(entry.page().id));
    }
    let mut stack: Vec<_> = children
        .remove(&None)
        .unwrap_or_default()
        .into_iter()
        .rev()
        .map(|r| (r, 0))
        .collect();
    let mut out = vec![];
    while let Some((row, depth)) = stack.pop() {
        out.push((row, depth));
        if let Row::Folder(id) = row
            && v.expanded.contains(&id)
            && let Some(branch) = children.remove(&Some(id))
        {
            stack.extend(branch.into_iter().rev().map(|r| (r, depth + 1)));
        }
    }
    out
}

fn line(
    ui: &mut Ui,
    title: &str,
    depth: usize,
    active: bool,
    icon: &'static str,
) -> egui::Response {
    let width = ui.available_width();
    let (rect, response) =
        ui.allocate_exact_size(egui::vec2(width, 30.), egui::Sense::click_and_drag());
    let response = response
        .on_hover_text(title)
        .on_hover_cursor(egui::CursorIcon::PointingHand);
    if active || response.hovered() {
        ui.painter()
            .rect_filled(rect, 5, if active { SELECT } else { BG });
    }
    let indent = (depth as f32 * 15.).min(width * 0.44);
    let area = egui::Rect::from_min_max(
        rect.min + egui::vec2(indent + 7., 0.),
        rect.max - egui::vec2(5., 0.),
    );
    ui.scope_builder(
        egui::UiBuilder::new()
            .max_rect(area)
            .layout(egui::Layout::left_to_right(egui::Align::Center)),
        |ui| {
            ui.spacing_mut().item_spacing.x = 5.;
            if matches!(icon, "folder" | "folder_open") {
                glyph(
                    ui,
                    if icon == "folder" {
                        "chevron_right"
                    } else {
                        "chevron_down"
                    },
                );
            } else if icon == "file" {
                ui.add_space(16.);
            }
            glyph(ui, icon);
            ui.add(
                egui::Label::new(RichText::new(title).size(14.).color(if active {
                    TEAL
                } else {
                    INK
                }))
                .truncate()
                .selectable(false)
                .sense(egui::Sense::hover()),
            );
        },
    );
    response
}

impl Desktop {
    pub(super) fn explorer(&mut self, ui: &mut Ui) {
        let mut switch = None;
        ui.horizontal(|ui| {
            if tool(
                ui,
                extensions::icon(&self.vaults[self.active].icon),
                "Edit vault name and icon",
            ) {
                self.customize = !self.customize;
                self.vault_name = self.vaults[self.active].name.clone();
            }
            egui::ComboBox::from_id_salt("vaults")
                .width(ui.available_width())
                .selected_text(
                    RichText::new(&self.vaults[self.active].name)
                        .size(16.)
                        .strong(),
                )
                .show_ui(ui, |ui| {
                    for (i, v) in self.vaults.iter().enumerate() {
                        ui.horizontal(|ui| {
                            glyph(ui, extensions::icon(&v.icon));
                            if ui.selectable_label(i == self.active, &v.name).clicked() {
                                switch = Some(i);
                                ui.close();
                            }
                        });
                    }
                    ui.separator();
                    if ui.button("+ New vault").clicked() {
                        switch = Some(self.vaults.len());
                    }
                });
        });
        if self.customize {
            ui.label("Vault name");
            let response = ui.text_edit_singleline(&mut self.vault_name);
            for row in extensions::ICONS.chunks(5) {
                ui.horizontal(|ui| {
                    for &name in row {
                        if tool(ui, name, name) {
                            self.vaults[self.active].icon = name.into()
                        }
                    }
                });
            }
            let name = self.vault_name.trim();
            let valid = !name.is_empty()
                && !self
                    .vaults
                    .iter()
                    .enumerate()
                    .any(|(i, v)| i != self.active && v.name.eq_ignore_ascii_case(name));
            if ui.add_enabled(valid, egui::Button::new("Done")).clicked()
                || (valid && response.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter)))
            {
                self.vaults[self.active].name = name.into();
                self.customize = false;
            }
            if !valid {
                ui.label("Choose a unique vault name");
            }
            ui.separator();
        }
        if let Some(i) = switch {
            if i == self.vaults.len() {
                self.ask(Prompt::Vault)
            } else {
                self.switch(i)
            }
        }
        let v = &mut self.vaults[self.active];
        let mut prompt = None;
        let mut open = None;
        let mut pending = None;
        ui.add_space(12.);
        egui::ScrollArea::vertical()
            .id_salt(("tree", self.active))
            .max_height(
                (ui.available_height() - if self.navigation.is_some() { 52. } else { 0. }).max(60.),
            )
            .show(ui, |ui| {
                if let Some(plugin) =
                    self.extensions.list.iter().find(|p| {
                        Some(&p.id) == v.extension.as_ref() && !v.disabled.contains(&p.id)
                    })
                {
                    match plugin.sidebar(ui, v) {
                        Ok(true) => self.focus = true,
                        Err(e) => self.error = Some(e.to_string()),
                        _ => {}
                    }
                    return;
                }
                if v.view == View::Trash {
                    ui.heading("Trash");
                    if v.folders.iter().any(|f| f.trashed == Some(true)) {
                        ui.label("Restore a folder to see its contents again.");
                    }
                    let mut empty = true;
                    for f in &mut v.folders {
                        if f.trashed == Some(true) {
                            empty = false;
                            ui.horizontal(|ui| {
                                if ui.small_button("Restore").clicked() {
                                    f.trashed = Some(false)
                                }
                                glyph(ui, "folder");
                                ui.label(&f.name);
                            });
                        }
                    }
                    let ids: Vec<_> = v
                        .entries
                        .iter()
                        .filter(|e| e.trashed == Some(true) && !v.hidden_folder(e.folder))
                        .map(|e| e.page().id)
                        .collect();
                    for id in ids {
                        empty = false;
                        let e = v.entries.iter_mut().find(|e| e.page().id == id).unwrap();
                        ui.horizontal(|ui| {
                            if ui.small_button("Restore").clicked() {
                                e.trashed = Some(false)
                            }
                            glyph(ui, "file");
                            ui.label(e.name());
                        });
                    }
                    if empty {
                        ui.colored_label(MUTED, "Trash is empty");
                    }
                    return;
                }
                let query = v.search.trim().to_lowercase();
                if ui.button("Quick Notes").clicked() {
                    self.organizer.view = "Quick Notes";
                }
                egui::ComboBox::from_id_salt("file-types")
                    .selected_text(self.organizer.kind.unwrap_or("All types"))
                    .show_ui(ui, |ui| {
                        ui.selectable_value(&mut self.organizer.kind, None, "All types");
                        for kind in [
                            "Note", "Canvas", "Plugin", "Image", "Pdf", "Markdown", "Other",
                        ] {
                            ui.selectable_value(&mut self.organizer.kind, Some(kind), kind);
                        }
                    });
                let files = v.view == View::Files && query.is_empty();
                if files && v.entries.iter().any(|e| !v.hidden(e) && e.pinned()) {
                    ui.label(RichText::new("PINNED").size(11.).color(MUTED));
                    for e in v.entries.iter().filter(|e| !v.hidden(e) && e.pinned()) {
                        let response = line(
                            ui,
                            e.name(),
                            0,
                            v.active == Some(e.page().id),
                            match e.file.as_ref().map(|f| f.kind) {
                                None if rich::standalone(e.page()) => "layers",
                                Some(files::Kind::Image) => "image",
                                Some(files::Kind::Markdown) => "code",
                                _ => "file",
                            },
                        );
                        let source = tree::Source::visible(v, Row::Page(e.page().id), e.folder);
                        response.dnd_set_drag_payload(source);
                        response.context_menu(|ui| tree::menu(ui, source, v, &mut pending));
                        if response.clicked() {
                            open = Some(e.page().id)
                        }
                    }
                    ui.add_space(10.);
                }
                ui.horizontal(|ui| {
                    let label = match v.view {
                        View::Pinned => "PINNED",

                        View::Files if files => "FILES",
                        _ => "RESULTS",
                    };
                    let root = ui
                        .add(
                            egui::Button::new(RichText::new(label).size(11.).color(MUTED))
                                .frame(false),
                        )
                        .on_hover_text("Select vault root or drop here to move");
                    if files {
                        tree::target(ui, &root, v, None, &mut pending);
                        if let Some(nav) = &self.navigation {
                            nav.paint(ui, None, &root);
                        }
                    }
                    if root.clicked() {
                        v.destination = None;
                    }
                    right(ui, |ui| {
                        if tool(ui, "plus", "Create page") {
                            prompt = Some(Prompt::Page)
                        }
                        if tool(ui, "layers", "New canvas") {
                            prompt = Some(Prompt::Canvas)
                        }
                        if tool(ui, "new_folder", "Create folder") {
                            prompt = Some(Prompt::Folder)
                        }
                    });
                });
                let mut items = vec![];
                if files {
                    items = rows(v);
                    items.retain(|(r, _)| match r {
                        Row::Page(id) => v.get(*id).is_some_and(|e| self.organizer.includes(e)),
                        _ => true,
                    });
                } else {
                    let matches = self.store.as_ref().and_then(|s| s.matching(&query));
                    for e in v.entries.iter().filter(|e| !v.hidden(e)) {
                        let relevant = match v.view {
                            View::Pinned => e.pinned(),
                            View::Files => true,
                            View::Trash => false,
                        };
                        if relevant
                            && !organizer::standalone(e)
                            && self.organizer.includes(e)
                            && (query.is_empty()
                                || matches.as_ref().map_or_else(
                                    || search::searchable(e).contains(&query),
                                    |ids| ids.contains(&e.page().id),
                                ))
                        {
                            items.push((Row::Page(e.page().id), 0));
                        }
                    }
                }
                if items.is_empty() {
                    ui.label(
                        RichText::new(if files {
                            "No pages yet"
                        } else {
                            "No matching pages"
                        })
                        .color(MUTED),
                    );
                }
                ui.spacing_mut().item_spacing.y = 1.;
                for (item, depth) in items {
                    match item {
                        Row::Page(id) => {
                            if let Some(e) = v.get(id) {
                                let response = line(
                                    ui,
                                    e.name(),
                                    depth,
                                    v.active == Some(id),
                                    match e.file.as_ref().map(|f| f.kind) {
                                        None if rich::standalone(e.page()) => "layers",
                                        Some(files::Kind::Image) => "image",
                                        Some(files::Kind::Markdown) => "code",
                                        _ => "file",
                                    },
                                );
                                if response.clicked() {
                                    open = Some(id)
                                }
                                let source = tree::Source::visible(v, item, e.folder);
                                response.dnd_set_drag_payload(source);
                                if let Some(nav) = &self.navigation {
                                    nav.paint(ui, Some(item), &response);
                                }

                                response.context_menu(|ui| {
                                    tree::menu(ui, source, v, &mut pending);
                                    if ui.button("Move to Trash").clicked() {
                                        v.entries
                                            .iter_mut()
                                            .find(|e| e.page().id == id)
                                            .unwrap()
                                            .trashed = Some(true);
                                        v.close_hidden();
                                        ui.close();
                                    }
                                });
                            }
                        }
                        Row::Folder(id) => {
                            let Some(f) = v.folders.iter().find(|f| f.id == id) else {
                                continue;
                            };
                            if self.rename_folder == Some(id) {
                                let edit = ui.text_edit_singleline(&mut self.folder_name);
                                if edit.lost_focus() || ui.input(|i| i.key_pressed(Key::Escape)) {
                                    if !self.folder_name.trim().is_empty()
                                        && !ui.input(|i| i.key_pressed(Key::Escape))
                                    {
                                        v.folders.iter_mut().find(|f| f.id == id).unwrap().name =
                                            self.folder_name.trim().into();
                                    }
                                    self.rename_folder = None;
                                } else {
                                    edit.request_focus();
                                }
                                continue;
                            }
                            let expanded = v.expanded.contains(&id);
                            let response = line(
                                ui,
                                &f.name,
                                depth,
                                false,
                                if expanded { "folder_open" } else { "folder" },
                            )
                            .on_hover_text("Right click for folder actions");
                            let parent = f.parent;
                            let name = f.name.clone();
                            let source = tree::Source::visible(v, item, parent);
                            response.dnd_set_drag_payload(source);
                            if let Some(nav) = &self.navigation {
                                nav.paint(ui, Some(item), &response);
                            }
                            tree::target(ui, &response, v, Some(id), &mut pending);
                            response.context_menu(|ui| {
                                tree::menu(ui, source, v, &mut pending);
                                if ui.button("Rename").clicked() {
                                    self.rename_folder = Some(id);
                                    self.folder_name = name;
                                    ui.close();
                                }
                                if ui.button("Move folder to Trash").clicked() {
                                    v.folders.iter_mut().find(|f| f.id == id).unwrap().trashed =
                                        Some(true);
                                    v.close_hidden();
                                    ui.close();
                                }
                            });
                            if response.clicked() {
                                if expanded {
                                    v.expanded.remove(&id);
                                    v.destination = parent;
                                } else {
                                    v.expanded.insert(id);
                                    v.destination = Some(id);
                                }
                            }
                        }
                    }
                }
                ui.add_space(14.);
                if files {
                    ui.add(
                        egui::Label::new(
                            RichText::new(format!("New items in {}", v.path(v.destination)))
                                .size(12.)
                                .color(MUTED),
                        )
                        .wrap(),
                    );
                    if v.destination.is_some() && ui.small_button("Use vault root").clicked() {
                        v.destination = None;
                    }
                }
            });
        if let Some(nav) = &mut self.navigation {
            tree::hint(nav, ui);
        }
        if let Some((source, to)) = pending {
            if !source.apply(v, to) {
                self.error = Some("Item or destination changed. Try again.".into());
            } else {
                self.error = None;
            }
            ui.ctx().request_repaint();
        }
        if let Some(id) = open {
            self.organizer.view = "";
            v.open(id);
            self.focus = true;
            self.error = None;
        }
        if let Some(kind) = prompt {
            self.ask(kind)
        }
    }
}

#[cfg(test)]
mod ordering_tests {
    use super::*;

    #[test]
    fn explorer_follows_synced_folders_and_page_positions() {
        let mut v = Vault::empty("Example".into());
        let a = v.add_folder(None, "A".into());
        let b = v.add_folder(None, "B".into());
        v.folders.reverse();
        v.expanded.insert(a);
        let mut add = |name: &str, rank: Option<i64>| {
            let mut page = workspace::page(name, "");
            if let Some(rank) = rank {
                page.properties.insert("treePosition".into(), rank.into());
            }
            v.add(Some(a), page).unwrap()
        };
        let last = add("Last", None);
        let second = add("Second", Some(1024));
        let first = add("First", Some(-1024));
        assert_eq!(
            rows(&v),
            vec![
                (Row::Folder(b), 0),
                (Row::Folder(a), 0),
                (Row::Page(first), 1),
                (Row::Page(second), 1),
                (Row::Page(last), 1)
            ]
        );
    }
}
