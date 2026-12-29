use super::*;
use nodeira_document::Result;

fn art(ui: &mut Ui) {
    let (r, _) =
        ui.allocate_exact_size(egui::vec2(ui.available_width(), 50.), egui::Sense::hover());
    let point = |x, y| r.min + egui::vec2(x, y);
    for (points, c) in [
        (vec![point(2., 23.), point(44., 5.), point(17., 28.)], TEAL),
        (
            vec![point(17., 28.), point(44., 5.), point(15., 39.)],
            Color32::from_rgb(31, 126, 110),
        ),
        (
            vec![point(21., 31.), point(44., 5.), point(31., 45.)],
            Color32::from_rgb(70, 193, 167),
        ),
    ] {
        ui.painter()
            .add(egui::Shape::convex_polygon(points, c, egui::Stroke::NONE));
    }
    for i in 0..15 {
        let t = i as f32 / 14.;
        let pts = (0..90)
            .map(|j| {
                let x = j as f32 / 89.;
                point(
                    r.width() * (0.34 + 0.66 * x),
                    26. + (x * 10. + t * 2.).sin() * 13. + (x * 13. - t * 2.).cos() * 8. * t,
                )
            })
            .collect();
        ui.painter().add(egui::Shape::line(
            pts,
            egui::Stroke::new(0.75, TEAL.gamma_multiply(0.22)),
        ));
    }
}

impl Desktop {
    fn tabs(&mut self, ui: &mut Ui) {
        let v = &mut self.vaults[self.active];
        let mut open = None;
        let mut close = None;
        let mut new_page = false;
        Frame::NONE
            .fill(NAV)
            .inner_margin(egui::Margin::symmetric(6, 4))
            .show(ui, |ui| {
                ui.set_width(ui.available_width());
                egui::ScrollArea::horizontal()
                    .id_salt(("tabs", self.active))
                    .show(ui, |ui| {
                        ui.horizontal(|ui| {
                            for &id in &v.tabs {
                                let Some(entry) = v.get(id) else { continue };
                                ui.push_id(id, |ui| {
                                    let active = v.active == Some(id);
                                    let tab = Frame::NONE
                                        .fill(if active { SELECT } else { NAV })
                                        .corner_radius(5)
                                        .inner_margin(4)
                                        .show(ui, |ui| {
                                            let title = entry.name();
                                            let mut short =
                                                title.chars().take(20).collect::<String>();
                                            if short != title {
                                                short.push('…')
                                            }
                                            if ui
                                                .add(
                                                    egui::Button::new(
                                                        RichText::new(short).color(if active {
                                                            TEAL
                                                        } else {
                                                            MUTED
                                                        }),
                                                    )
                                                    .frame(false),
                                                )
                                                .on_hover_text(title)
                                                .clicked()
                                            {
                                                open = Some(id);
                                            }
                                            if tool(ui, "close", "Close tab") {
                                                close = Some(id)
                                            }
                                        });
                                    if active && self.focus {
                                        tab.response.scroll_to_me(None);
                                    }
                                });
                            }
                            new_page = tool(ui, "plus", "New tab");
                        });
                    });
            });
        if let Some(id) = open {
            v.open(id);
            self.focus = true
        }
        if let Some(id) = close {
            v.close(id);
            self.focus = true
        }
        if new_page {
            self.ask(Prompt::Page)
        }
    }
    pub(super) fn paper(&mut self, ui: &mut Ui) -> Result<()> {
        self.tabs(ui);
        let v = &mut self.vaults[self.active];
        let Some(entry) = v.current() else {
            ui.vertical_centered(|ui| {
                ui.add_space(80.);
                ui.heading("Open a page or create one");
                if Button::new("+ New page").show(ui).clicked() {
                    self.ask(Prompt::Page)
                }
            });
            return Ok(());
        };
        let path = v.path(entry.folder);
        let id = entry.page().id;
        let pinned = entry.pinned();
        let file = entry.file.clone();
        let e = &entry.editor;
        let mut undo = false;
        let mut redo = false;
        let mut pin = false;
        let mut prompt = None;
        ui.add_space(8.);
        ui.horizontal(|ui| {
            ui.add_space(8.);
            let w = (ui.available_width() - 277.).max(60.);
            ui.allocate_ui(egui::vec2(w, 28.), |ui| {
                ui.add(egui::Label::new(RichText::new(path.as_str()).color(MUTED)).truncate())
                    .on_hover_text(path);
            });
            right(ui, |ui| {
                ui.add_space(6.);
                pin = tool(ui, "pin", if pinned { "Unpin page" } else { "Pin page" });
                if ui
                    .button("Links")
                    .on_hover_text("Page links and backlinks · Ctrl L")
                    .clicked()
                {
                    self.links = Some(links::Browser::new(id));
                }
                if self.store.is_some() && ui.button("History").clicked() {
                    self.history = Some(history::Browser::new(id));
                }
                redo = IconButton::new(IconId::new("redo"))
                    .label("Redo")
                    .enabled(e.can_redo())
                    .show(ui)
                    .clicked();
                undo = IconButton::new(IconId::new("undo"))
                    .label("Undo")
                    .enabled(e.can_undo())
                    .show(ui)
                    .clicked();
            });
        });
        if self.prompt.is_none()
            && self.palette.is_none()
            && self.history.is_none()
            && self.links.is_none()
            && !self.customize
            && self.rename_folder.is_none()
            && !ui.memory(|m| m.has_focus(search_id(self.active)))
        {
            ui.input_mut(|input| {
                if input.consume_key(Modifiers::COMMAND, Key::L) {
                    self.links = Some(links::Browser::new(id));
                }
                redo |= input.consume_key(Modifiers::COMMAND | Modifiers::SHIFT, Key::Z)
                    || input.consume_key(Modifiers::COMMAND, Key::Y);
                undo |= input.consume_key(Modifiers::COMMAND, Key::Z);
            });
        }
        if pin {
            v.toggle_pin()?;
        }
        let disabled = v.disabled.clone();
        let mut history = self.extensions.history(v);
        let Some(e) = v.editor() else { return Ok(()) };
        if (redo && e.redo()) || (undo && e.undo()) {
            self.focus = !ui.memory(|m| m.has_focus(egui::Id::unique(("title", id))))
        }
        egui::ScrollArea::vertical()
            .id_salt(id)
            .show(ui, |ui| {
                let pad = (ui.available_width() * 0.07).clamp(16., 58.) as i8;
                Frame::NONE
                    .inner_margin(egui::Margin::symmetric(pad, 18))
                    .show(ui, |ui| -> Result<()> {
                        ui.set_width(ui.available_width());
                        if file.is_none() && !e.page().properties.contains_key("pluginId") {
                            art(ui);
                        }
                        ui.add_space(10.);
                        let mut title = e.page().title.clone();
                        let title_id = egui::Id::unique(("title", id));
                        let mut header = egui::TextEdit::singleline(&mut title)
                            .id(title_id)
                            .font(egui::FontId::proportional(32.))
                            .text_color(INK)
                            .hint_text("Untitled")
                            .desired_width(f32::INFINITY)
                            .frame(Frame::NONE)
                            .margin(0)
                            .show(ui);
                        ui.ctx()
                            .accesskit_node_builder(title_id, |node| node.set_label("Page title"));
                        header.state.clear_undoer();
                        header.state.store(ui.ctx(), title_id);
                        if header.response.changed() {
                            e.apply([Command::SetTitle(title)], e.selection())?;
                        }
                        let title_submitted =
                            header.response.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter));
                        if title_submitted {
                            self.focus = true;
                        }
                        ui.add_space(15.);
                        if let Some(file) = &file {
                            self.focus = false;
                            if let Some(store) = &self.store
                                && let Err(err) = self.files.show(ui, &store.root, e, file)
                            {
                                self.error = Some(err)
                            }
                            return Ok(());
                        }
                        self.extensions.header(ui, e, &disabled, &mut history)?;
                        let blocked = title_submitted
                            || ui.memory(|m| m.top_modal_layer().is_some())
                            || ui.input(|i| i.pointer.any_released());
                        if blocked && self.focus && self.prompt.is_none() {
                            ui.ctx().request_repaint();
                        }
                        let mut focus = !blocked && std::mem::take(&mut self.focus);
                        if focus {
                            continuous::focus_group(ui, e);
                        }
                        let mut action = None;
                        let mut at = 0;
                        while at < e.page().blocks.len() {
                            if e.page().blocks[at].editable_text() {
                                let here = e.selection().is_none_or(|s| {
                                    e.page().blocks[at..]
                                        .iter()
                                        .take_while(|b| b.editable_text())
                                        .any(|b| b.id == s.caret.block)
                                });
                                let (count, chosen) = continuous::show(
                                    ui,
                                    e,
                                    at,
                                    focus && here,
                                    "Note body",
                                    &disabled,
                                )?;
                                action = chosen.or(action);
                                at += count;
                                focus &= !here;
                                continue;
                            }
                            let b = &e.page().blocks[at];
                            at += 1;
                            ui.add_space(16.);
                            let top = ui.cursor().top();
                            if let Some(plugin) = plugins::PLUGINS.iter().find(|p| {
                                p.kind == b.kind && b.version == 1 && !disabled.contains(p.id)
                            }) {
                                plugins::inline(ui, e.page(), plugin);
                            } else {
                                ui.label(
                                    RichText::new(format!("Unavailable block · {}", b.kind))
                                        .color(MUTED),
                                );
                            }
                            let mut row = ui.max_rect();
                            row.min.y = top;
                            row.max.y = ui.cursor().top();
                            action = block_commands::drag(ui, e, at - 1, row).or(action);
                        }
                        if let Some(command) = action {
                            match command.apply(e) {
                                Ok(()) => self.error = None,
                                Err(err) => {
                                    self.error = Some(format!("Cannot change this block · {err}"))
                                }
                            }
                            self.focus = true;
                            ui.ctx().request_repaint();
                        }
                        ui.add_space(16.);
                        if Button::new("+ Add task").show(ui).clicked() {
                            prompt = Some(Prompt::Task)
                        }
                        Ok(())
                    })
                    .inner
            })
            .inner?;
        if let Some(kind) = prompt {
            self.ask(kind)
        }
        Ok(())
    }
}
