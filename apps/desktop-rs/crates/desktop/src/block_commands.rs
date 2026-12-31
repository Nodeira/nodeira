//! The slash query lives in egui memory, outside the document and sync feed.
use crate::{MUTED, TEAL, plugins};
use eframe::egui::{self, Event, Key, Modifiers, Ui};
use nodeira_document::{Anchor, Block, BlockStyle, Command, Editor, Error, Result, Selection};
use std::collections::BTreeSet;

#[derive(Clone, Copy)]
pub(super) enum Action {
    Style(BlockStyle),
    Rich(&'static str),
    Move(bool),
    Jump(bool),
    ParagraphAfter,
    Widget(&'static plugins::Plugin),
    Literal,
    Drop { from: usize, to: usize },
}

const STYLES: [(Key, BlockStyle, &str, &str); 10] = [
    (Key::Num0, BlockStyle::Paragraph, "Paragraph", "text p"),
    (Key::Num1, BlockStyle::Heading(1), "Heading 1", "h1 title"),
    (Key::Num2, BlockStyle::Heading(2), "Heading 2", "h2"),
    (Key::Num3, BlockStyle::Heading(3), "Heading 3", "h3"),
    (Key::Num4, BlockStyle::Heading(4), "Heading 4", "h4"),
    (Key::Num5, BlockStyle::Heading(5), "Heading 5", "h5"),
    (Key::Num6, BlockStyle::Heading(6), "Heading 6", "h6"),
    (Key::Num7, BlockStyle::Task, "Task", "check todo"),
    (Key::Num8, BlockStyle::Bullet, "Bullet list", "list"),
    (Key::Num9, BlockStyle::Code, "Code block", "code"),
];

impl Action {
    pub(super) fn apply(self, e: &mut Editor) -> Result<()> {
        if let Self::Drop { from, to } = self {
            let source = e.page().blocks.get(from).ok_or(Error::Range)?;
            if from == to {
                return Ok(());
            }
            let selection = if source.editable_text() {
                let caret = e
                    .selection()
                    .map(|s| s.caret)
                    .filter(|a| a.block == source.id)
                    .unwrap_or(Anchor {
                        block: source.id,
                        grapheme: 0,
                    });
                Some(Selection {
                    anchor: caret,
                    caret,
                })
            } else {
                // A moved widget can divide a formerly continuous selection.
                e.selection().map(|s| Selection {
                    anchor: s.caret,
                    caret: s.caret,
                })
            };
            return e.apply(
                [Command::Move {
                    id: source.id,
                    parent: None,
                    index: to,
                }],
                selection,
            );
        }
        let selection = e.selection().ok_or(Error::Range)?;
        let blocks = &e.page().blocks;
        let index = |anchor: Anchor| {
            blocks
                .iter()
                .position(|b| b.id == anchor.block)
                .ok_or(Error::Range)
        };
        let a = index(selection.anchor)?;
        let b = index(selection.caret)?;
        let first = a.min(b);
        let last = a.max(b);
        if !blocks[first..=last].iter().all(Block::editable_text) {
            return Err(Error::Protected);
        }
        let mut after = selection;
        let mut edits = vec![];
        match self {
            Self::Drop { .. } => unreachable!(),
            Self::Rich(key) => return crate::rich::apply(e, key, None),
            Self::Style(style) => {
                for block in &blocks[first..=last] {
                    edits.push(Command::Style {
                        id: block.id,
                        style,
                    });
                }
            }
            Self::Jump(down) => {
                let next = if down {
                    blocks[last + 1..].iter().find(|b| b.editable_text())
                } else {
                    blocks[..first].iter().rev().find(|b| b.editable_text())
                };
                if let Some(block) = next {
                    let caret = Anchor {
                        block: block.id,
                        grapheme: 0,
                    };
                    e.select(Some(Selection {
                        anchor: caret,
                        caret,
                    }))?;
                }
                return Ok(());
            }
            Self::Move(down) => {
                // Move the single neighbouring block around the selected group.
                let (from, to) = if down && last + 1 < blocks.len() {
                    (last + 1, first)
                } else if !down && first > 0 {
                    (first - 1, last)
                } else {
                    return Ok(());
                };
                edits.push(Command::Move {
                    id: blocks[from].id,
                    parent: None,
                    index: to,
                });
            }
            Self::ParagraphAfter => {
                let block = Block::paragraph("");
                let caret = Anchor {
                    block: block.id,
                    grapheme: 0,
                };
                after = Selection {
                    anchor: caret,
                    caret,
                };
                edits.push(Command::Insert {
                    parent: None,
                    index: last + 1,
                    block,
                });
            }
            Self::Widget(plugin) => {
                if plugin.find(e.page()).is_some() {
                    return Ok(());
                }
                edits.push(Command::Insert {
                    parent: None,
                    index: first,
                    block: plugin.block(),
                });
            }
            Self::Literal => {
                edits.push(Command::ReplaceSpan {
                    start: selection.caret,
                    end: selection.caret,
                    text: "/".into(),
                });
                after.caret.grapheme += 1;
                after.anchor = after.caret;
            }
        }
        e.apply(edits, Some(after))
    }
}

#[derive(Clone, Default)]
struct Menu {
    generation: u64,
    query: String,
    selected: usize,
    typed: bool,
}

struct Choice {
    label: &'static str,
    hint: String,
    action: Action,
}
fn choices(menu: &Menu, e: &Editor, disabled: &BTreeSet<String>) -> Vec<Choice> {
    let mut items = vec![];
    let query = menu.query.to_lowercase();
    let matches = |s: &str| {
        s.to_lowercase()
            .split_whitespace()
            .any(|word| word.starts_with(&query))
    };
    for (n, (_, style, label, aliases)) in STYLES.iter().enumerate() {
        if matches(label) || matches(aliases) {
            items.push(Choice {
                label,
                hint: format!("Ctrl Alt {n}"),
                action: Action::Style(*style),
            });
        }
    }
    for &(key, label) in crate::rich::EXTRA {
        if matches(label) || matches(key) {
            items.push(Choice {
                label,
                hint: "Format".into(),
                action: Action::Rich(key),
            });
        }
    }
    for plugin in plugins::PLUGINS {
        if !disabled.contains(plugin.id) && plugin.find(e.page()).is_none() && matches(plugin.label)
        {
            items.push(Choice {
                label: plugin.label,
                hint: "Widget".into(),
                action: Action::Widget(plugin),
            });
        }
    }
    if menu.typed && query.is_empty() {
        items.push(Choice {
            label: "Type a slash",
            hint: "/".into(),
            action: Action::Literal,
        });
    }
    items
}

pub(super) fn input(
    ui: &mut Ui,
    e: &Editor,
    widget: egui::Id,
    disabled: &BTreeSet<String>,
) -> Option<Action> {
    let id = widget.with("slash");
    let mut menu = ui
        .data_mut(|d| d.remove_temp::<Menu>(id))
        .filter(|m| m.generation == e.generation());
    let s = e.selection()?;
    let block = e.page().blocks.iter().find(|b| b.id == s.caret.block)?;
    let empty = s.anchor == s.caret && block.kind != "core.code" && block.content.is_empty();
    let starting = menu.is_none();
    if starting {
        if !ui.memory(|m| m.has_focus(widget)) {
            return None;
        }
        let action = ui.input_mut(|i| {
            for (key, style, _, _) in STYLES {
                if i.consume_key(Modifiers::COMMAND | Modifiers::ALT, key) {
                    return Some(Action::Style(style));
                }
            }
            for (key, down) in [(Key::ArrowUp, false), (Key::ArrowDown, true)] {
                if i.consume_key(Modifiers::ALT | Modifiers::SHIFT, key) {
                    return Some(Action::Move(down));
                }
                if i.consume_key(Modifiers::ALT, key) {
                    return Some(Action::Jump(down));
                }
            }
            if i.consume_key(Modifiers::COMMAND, Key::Enter) {
                return Some(Action::ParagraphAfter);
            }
            let explicit = i.consume_key(Modifiers::COMMAND, Key::Slash);
            let typed = empty
                && !explicit
                && i.events
                    .iter()
                    .find(|ev| matches!(ev, Event::Text(_) | Event::Paste(_) | Event::Ime(_)))
                    .is_some_and(|ev| matches!(ev,Event::Text(t) if t=="/"));
            if typed || explicit {
                menu = Some(Menu {
                    generation: e.generation(),
                    typed,
                    ..Default::default()
                });
            }
            None
        });
        if action.is_some() {
            return action;
        }
    }
    let mut menu = menu?;
    let mut submit = false;
    let mut cancel = false;
    let mut movement = 0isize;
    let mut preserve_text = false;
    ui.input_mut(|i| {
        let mut trigger = menu.typed && menu.query.is_empty() && starting;
        i.events.retain(|event| {
            if submit || cancel {
                return true;
            }
            match event {
                Event::Text(t) if trigger && t == "/" => {
                    trigger = false;
                }
                Event::Text(t) => {
                    menu.query.push_str(t);
                    menu.selected = 0;
                }
                Event::Key {
                    pressed: true, key, ..
                } => match key {
                    Key::ArrowDown => movement += 1,
                    Key::ArrowUp => movement -= 1,
                    Key::Backspace => {
                        cancel = menu.query.pop().is_none();
                        menu.selected = 0;
                    }
                    Key::Enter | Key::Tab => submit = true,
                    Key::Escape => cancel = true,
                    Key::ArrowLeft | Key::ArrowRight => {
                        cancel = true;
                        preserve_text = true;
                        return true;
                    }
                    _ => return true,
                },
                Event::Paste(_) | Event::Ime(_) => {
                    cancel = true;
                    preserve_text = true;
                    return true;
                }
                _ => return true,
            }
            false
        });
    });
    let items = choices(&menu, e, disabled);
    if menu.typed && (preserve_text || items.is_empty() || menu.query == "/") {
        let literal = if menu.query == "/" {
            "/".to_string()
        } else {
            format!("/{}", menu.query)
        };
        ui.input_mut(|i| {
            i.events.insert(0, Event::Text(literal));
            if submit {
                i.events.push(Event::Text("\n".into()));
            }
        });
        return None;
    }
    if cancel {
        // egui clears keyboard focus before dispatching Escape to the popup.
        ui.memory_mut(|m| m.request_focus(widget));
        return None;
    }
    if !items.is_empty() {
        menu.selected =
            (menu.selected as isize + movement).rem_euclid(items.len() as isize) as usize;
    }
    let rect = ui
        .data(|d| d.get_temp::<egui::Rect>(widget.with("caret")))
        .unwrap_or_else(|| ui.cursor());
    let response = egui::Popup::new(id, ui.ctx().clone(), rect, ui.layer_id())
        .open(true)
        .width(270.)
        .show(|ui| {
            ui.set_width(256.);
            ui.horizontal(|ui| {
                ui.colored_label(TEAL, format!("/{}", menu.query));
                if menu.query.is_empty() {
                    ui.colored_label(MUTED, "Filter block types…");
                }
            });
            ui.separator();
            if items.is_empty() {
                ui.label("No matching blocks");
            }
            egui::ScrollArea::vertical()
                .max_height(210.)
                .show(ui, |ui| {
                    for (n, item) in items.iter().enumerate() {
                        let selected = n == menu.selected;
                        let row = ui.horizontal(|ui| {
                            let button = ui.add_sized(
                                [158., 24.],
                                egui::Button::new(item.label)
                                    .selected(selected)
                                    .frame(selected),
                            );
                            if button.clicked() {
                                menu.selected = n;
                                submit = true;
                            }
                            ui.colored_label(MUTED, &item.hint);
                        });
                        if selected && movement != 0 {
                            row.response.scroll_to_me(None);
                        }
                    }
                });
            ui.separator();
            super::menu_status(
                ui.small("↑ ↓ Select      Enter Apply      Esc Cancel"),
                items
                    .get(menu.selected)
                    .map_or("No matching blocks", |i| i.label),
                menu.selected,
                items.len(),
            );
        });
    if submit && let Some(item) = items.get(menu.selected) {
        return Some(item.action);
    }
    if response.is_some_and(|r| r.response.clicked_elsewhere()) {
        return None;
    }
    ui.memory_mut(|m| m.request_focus(widget));
    ui.data_mut(|d| d.insert_temp(id, menu));
    None
}

struct Drag {
    generation: u64,
    source: usize,
}

pub(super) fn drag(ui: &mut Ui, e: &Editor, index: usize, row: egui::Rect) -> Option<Action> {
    let center = egui::pos2(row.left() - 11., row.top() + row.height().min(28.) / 2.);
    let rect = egui::Rect::from_center_size(center, egui::vec2(18., row.height().min(24.)));
    let handle = ui
        .interact(
            rect,
            ui.scope_id()
                .with(("drag-block", e.page().blocks[index].id)),
            egui::Sense::drag(),
        )
        .on_hover_text("Drag to move this block");
    handle.dnd_set_drag_payload(Drag {
        generation: e.generation(),
        source: index,
    });
    let point = ui.ctx().pointer_interact_pos()?;
    if !ui.clip_rect().contains(point) {
        return None;
    }
    let mut zone = row;
    zone.min.x -= 22.;
    if handle.dragged() || zone.contains(point) {
        for x in [-2., 2.] {
            for y in [-4., 0., 4.] {
                ui.painter().circle_filled(
                    center + egui::vec2(x, y),
                    1.2,
                    if handle.hovered() { TEAL } else { MUTED },
                );
            }
        }
    }
    let drag = egui::DragAndDrop::payload::<Drag>(ui.ctx())?;
    if drag.generation != e.generation() || !zone.contains(point) {
        return None;
    }
    let below = point.y > row.center().y;
    let boundary = index + usize::from(below);
    let to = boundary - usize::from(boundary > drag.source);
    if to == drag.source {
        return None;
    }
    let y = if below { row.bottom() } else { row.top() };
    ui.painter()
        .hline(row.x_range(), y, egui::Stroke::new(2., TEAL));
    if ui.input(|i| i.pointer.primary_released()) {
        egui::DragAndDrop::take_payload::<Drag>(ui.ctx())?;
        return Some(Action::Drop {
            from: drag.source,
            to,
        });
    }
    None
}
