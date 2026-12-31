//! One text layout gives the OS a single selection and clipboard across block boundaries.
use super::block_commands::{self, Action};
use eframe::egui::{
    self, TextBuffer,
    text::{CCursor, CCursorRange},
};
use epaint::text::CharIndex;
use nodeira_document::{
    Anchor, Block, Command, Editor, Error, Mark, Result, Selection, TextPosition,
};
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

// Record the earliest actual mutation so repeated text (including empty lines)
// cannot move a split into an identical neighbouring block.
struct Buffer {
    value: String,
    first: usize,
}
impl TextBuffer for Buffer {
    fn is_mutable(&self) -> bool {
        true
    }
    fn as_str(&self) -> &str {
        &self.value
    }
    fn type_id(&self) -> std::any::TypeId {
        std::any::TypeId::of::<Self>()
    }
    fn insert_text(&mut self, text: &str, at: CharIndex) -> usize {
        self.first = self.first.min(at.0);
        self.value
            .insert_text(&text.replace("\r\n", "\n").replace('\r', "\n"), at)
    }
    fn delete_char_range(&mut self, range: Range<CharIndex>) {
        self.first = self.first.min(range.start.0);
        self.value.delete_char_range(range)
    }
}

fn leaves(e: &Editor, from: usize) -> &[Block] {
    let b = &e.page().blocks[from..];
    let count = b.iter().take_while(|b| b.editable_text()).count();
    &b[..count]
}

fn layout(blocks: &[Block], text: &str, width: f32) -> egui::text::LayoutJob {
    let mut job = egui::text::LayoutJob::default();
    job.wrap.max_width = width;
    let plain = egui::TextFormat::simple(egui::FontId::proportional(17.), super::INK);
    for (index, b) in blocks.iter().enumerate() {
        if index > 0 {
            job.append("\n", 0., plain.clone());
        }
        let heading = b.kind == "core.heading";
        let size = if heading {
            30. - 2. * b.props["level"].as_u64().unwrap_or(2) as f32
        } else {
            17.
        };
        for (run_index, run) in b.content.iter().enumerate() {
            let marked = |name: &str| {
                run.get("marks")
                    .and_then(|m| m.as_array())
                    .is_some_and(|a| a.iter().any(|m| m == name))
            };
            let mut style = plain.clone();
            style.font_id = egui::FontId::proportional(size);
            style.line_height = Some(size + 9.);
            style.italics = marked("italic");
            if marked("bold") || heading {
                style.coords.push(b"wght", 700.);
                style.extra_letter_spacing = 0.35;
            }
            if marked("bold") || run.contains_key("link") {
                style.color = super::TEAL;
            }
            if run.contains_key("link") {
                style.underline = egui::Stroke::new(1., super::TEAL);
            }
            if b.kind == "core.code" || marked("code") {
                style.font_id = egui::FontId::monospace(15.);
                style.background = super::RAIL;
            }
            if marked("strike") {
                style.strikethrough = egui::Stroke::new(1., super::INK);
            }
            if b.props.get("decoration").is_some_and(|v| v == "quote") {
                style.italics = true;
                style.color = super::MUTED;
            }
            if b.props.get("decoration").is_some_and(|v| v == "callout") {
                style.background = super::SELECT;
            }
            if marked("highlight-yellow") {
                style.background = egui::Color32::from_rgb(103, 85, 32);
            }
            for (name, color) in [
                ("mint", super::TEAL),
                ("amber", egui::Color32::from_rgb(255, 205, 116)),
                ("rose", egui::Color32::from_rgb(255, 154, 171)),
                ("blue", egui::Color32::from_rgb(152, 196, 255)),
            ] {
                if marked(name) {
                    style.color = color;
                }
            }
            let indent = if run_index == 0 {
                super::rich::depth(b) as f32 * 22.
            } else {
                0.
            };
            job.append(run["text"].as_str().unwrap_or_default(), indent, style);
        }
    }
    // egui also asks for a galley between a keystroke and the document transaction.
    if job.text != text || job.sections.is_empty() {
        return egui::text::LayoutJob::simple(text.to_owned(), plain.font_id, plain.color, width);
    }
    job
}

fn body(blocks: &[Block]) -> Result<String> {
    Ok(blocks
        .iter()
        .map(Block::text)
        .collect::<Result<Vec<_>>>()?
        .join("\n"))
}

fn anchor(blocks: &[Block], mut offset: usize) -> Result<Anchor> {
    for b in blocks {
        let s = b.text()?;
        let len = s.chars().count();
        if offset <= len {
            let mut chars = 0;
            let grapheme = s
                .graphemes(true)
                .take_while(|g| {
                    if chars >= offset {
                        return false;
                    }
                    chars += g.chars().count();
                    true
                })
                .count();
            return Ok(Anchor {
                block: b.id,
                grapheme,
            });
        }
        offset -= len + 1;
    }
    Err(Error::Range)
}
fn cursor(blocks: &[Block], a: Anchor) -> Result<CCursor> {
    let mut offset = 0;
    for b in blocks {
        let text = b.text()?;
        if b.id == a.block {
            return Ok(CCursor::new(
                offset + TextPosition::from_grapheme(&text, a.grapheme)?.character,
            ));
        }
        offset += text.chars().count() + 1;
    }
    Err(Error::Missing(a.block))
}
fn edit(e: &mut Editor, from: usize, before: &str, buf: &Buffer) -> Result<()> {
    let after = &buf.value;
    if before == after {
        return Ok(());
    }
    let mut prefix = 0;
    let mut chars = 0;
    for (old, new) in before.graphemes(true).zip(after.graphemes(true)) {
        if old != new || chars + old.chars().count() > buf.first {
            break;
        }
        prefix += old.len();
        chars += old.chars().count();
    }
    let suffix: usize = before[prefix..]
        .graphemes(true)
        .rev()
        .zip(after[prefix..].graphemes(true).rev())
        .take_while(|(a, b)| a == b)
        .map(|(s, _)| s.len())
        .sum();
    let blocks = leaves(e, from);
    let start = anchor(blocks, chars)?;
    let end = anchor(blocks, before[..before.len() - suffix].chars().count())?;
    let text = after[prefix..after.len() - suffix].to_owned();
    e.apply([Command::ReplaceSpan { start, end, text }], None)
}

pub(super) fn format_selection(
    e: &mut Editor,
    mark: Option<Mark>,
    link: Option<String>,
) -> Result<()> {
    let Some(s) = e.selection() else {
        return Ok(());
    };
    let blocks = &e.page().blocks;
    let position = |a: Anchor| {
        blocks
            .iter()
            .position(|b| b.id == a.block)
            .map(|i| (i, a.grapheme))
            .ok_or(Error::Missing(a.block))
    };
    let a = position(s.anchor)?;
    let b = position(s.caret)?;
    let (first, last) = (a.min(b), a.max(b));
    let mut changes = vec![];
    for (i, block) in blocks.iter().enumerate().take(last.0 + 1).skip(first.0) {
        if !block.editable_text() {
            return Err(Error::Protected);
        }
        if block.kind == "core.code" {
            continue;
        }
        let start = if i == first.0 { first.1 } else { 0 };
        let end = if i == last.0 {
            last.1
        } else {
            block.text()?.graphemes(true).count()
        };
        if start < end {
            changes.push(if let Some(mark) = mark {
                Command::ToggleMark {
                    id: block.id,
                    range: start..end,
                    mark,
                }
            } else {
                Command::SetLink {
                    id: block.id,
                    range: start..end,
                    link: link.clone(),
                }
            });
        }
    }
    if !changes.is_empty() {
        e.apply(changes, Some(s))?;
    }
    Ok(())
}

fn body_id(e: &Editor, from: usize) -> egui::Id {
    let preceding = from.checked_sub(1).map(|i| e.page().blocks[i].id);
    egui::Id::unique(("body", e.page().id, preceding))
}

// Move focus before rendering any group. A previously focused group above a
// newly inserted widget must not publish its stale cursor into the editor.
pub(super) fn focus_group(ui: &mut egui::Ui, e: &Editor) {
    let Some(s) = e.selection() else { return };
    let mut start = 0;
    for (i, block) in e.page().blocks.iter().enumerate() {
        if block.id == s.caret.block {
            ui.memory_mut(|m| m.request_focus(body_id(e, start)));
            return;
        }
        if !block.editable_text() {
            start = i + 1;
        }
    }
}

pub fn show(
    ui: &mut egui::Ui,
    e: &mut Editor,
    from: usize,
    focus: bool,
    label: &str,
    disabled: &std::collections::BTreeSet<String>,
) -> Result<(usize, Option<Action>)> {
    let blocks = leaves(e, from);
    if blocks.is_empty() {
        return Ok((0, None));
    }
    let widget = body_id(e, from);
    if focus {
        ui.memory_mut(|m| m.request_focus(widget));
        let mut state = egui::TextEdit::load_state(ui.ctx(), widget).unwrap_or_default();
        let range = match e.selection() {
            Some(s) if blocks.iter().any(|b| b.id == s.caret.block) => {
                CCursorRange::two(cursor(blocks, s.anchor)?, cursor(blocks, s.caret)?)
            }
            _ => CCursorRange::one(CCursor::new(blocks[0].text()?.chars().count())),
        };
        state.cursor.set_char_range(Some(range));
        state.store(ui.ctx(), widget);
    }
    let mut action = block_commands::input(ui, e, widget, disabled);
    if ui.memory(|m| m.has_focus(widget))
        && let Some(mark) = ui.input_mut(|i| {
            [
                (egui::Key::B, Mark::Bold),
                (egui::Key::I, Mark::Italic),
                (egui::Key::E, Mark::Code),
            ]
            .into_iter()
            .find_map(|(key, mark)| i.consume_key(egui::Modifiers::COMMAND, key).then_some(mark))
        })
    {
        format_selection(e, Some(mark), None)?;
    }
    let blocks = leaves(e, from);
    let before = body(blocks)?;
    let mut buf = Buffer {
        value: before.clone(),
        first: usize::MAX,
    };
    let gutter = if blocks
        .iter()
        .any(|b| matches!(b.kind.as_str(), "core.check" | "core.bullet"))
    {
        24.
    } else {
        0.
    };
    let mut out = ui
        .horizontal_top(|ui| {
            ui.add_space(gutter);
            let mut layouter = |ui: &egui::Ui, buffer: &dyn TextBuffer, width: f32| {
                ui.painter()
                    .layout_job(layout(blocks, buffer.as_str(), width))
            };
            egui::TextEdit::multiline(&mut buf)
                .layouter(&mut layouter)
                .id(widget)
                .font(egui::FontId::proportional(17.))
                .text_color(super::INK)
                .hint_text("Start writing…")
                .frame(egui::Frame::NONE)
                .margin(0)
                .desired_rows(3)
                .desired_width(f32::INFINITY)
                .show(ui)
        })
        .inner;
    ui.ctx()
        .accesskit_node_builder(widget, |node| node.set_label(label));
    out.state.clear_undoer();
    out.state.store(ui.ctx(), widget);
    edit(e, from, &before, &buf)?;
    if buf.value != before {
        ui.ctx().request_repaint();
    }
    if let Some(range) = out.cursor_range {
        let rect = out
            .galley
            .pos_from_cursor(range.primary)
            .translate(out.galley_pos.to_vec2());
        if out.response.has_focus() && !range.is_empty() {
            let id = egui::Id::unique(("selection", e.page().id));
            ui.data_mut(|d| d.insert_temp(id, rect.left_top() - egui::vec2(20., 44.)));
        }
        if focus {
            ui.scroll_to_rect(rect, None);
        }
        ui.data_mut(|d| d.insert_temp(widget.with("caret"), rect));
        let blocks = leaves(e, from);
        let selection = Selection {
            anchor: anchor(blocks, range.secondary.index.0)?,
            caret: anchor(blocks, range.primary.index.0)?,
        };
        if e.selection() != Some(selection) {
            e.select(Some(selection))?;
        }
    }
    let mut numbering = [0usize; 7];
    let mut toggle = None;
    let mut offset = 0;
    for (index, b) in leaves(e, from).iter().enumerate() {
        let end = offset + b.text()?.chars().count();
        let first = out.galley.pos_from_cursor(CCursor::new(offset));
        let last = out.galley.pos_from_cursor(CCursor::new(end));
        let row = egui::Rect::from_min_max(
            egui::pos2(out.galley_pos.x - gutter, out.galley_pos.y + first.top()),
            egui::pos2(out.response.rect.right(), out.galley_pos.y + last.bottom()),
        );
        action = block_commands::drag(ui, e, from + index, row).or(action);
        let level = super::rich::depth(b);
        numbering[level + 1..].fill(0);
        if !b.props.contains_key("number") {
            numbering[level] = 0;
        }
        if matches!(b.kind.as_str(), "core.check" | "core.bullet") {
            let center = out.galley_pos
                + out
                    .galley
                    .pos_from_cursor(CCursor::new(offset))
                    .center()
                    .to_vec2()
                - egui::vec2(14., 0.);
            if b.kind == "core.bullet" {
                let marker = if b.props.contains_key("number") {
                    numbering[level] += 1;
                    format!("{}.", numbering[level])
                } else {
                    "•".into()
                };
                ui.painter().text(
                    center,
                    egui::Align2::CENTER_CENTER,
                    marker,
                    egui::FontId::proportional(14.),
                    super::TEAL,
                );
            } else {
                super::organizer::flag(
                    ui,
                    e,
                    from + index,
                    egui::pos2(
                        (out.galley_pos.x + last.right() + 15.)
                            .min(out.response.rect.right() - 10.),
                        out.galley_pos.y + last.center().y,
                    ),
                );
                let mut checked = b.props["checked"] == true;
                if ui
                    .place(
                        egui::Rect::from_center_size(center, egui::vec2(18., 18.)),
                        egui::Checkbox::without_text(&mut checked),
                    )
                    .changed()
                {
                    toggle = Some((b.id, checked));
                }
            }
        }
        offset = end + 1;
    }
    if let Some((id, value)) = toggle {
        super::organizer::toggle(e, id, value)?;
    }
    Ok((leaves(e, from).len(), action))
}

#[cfg(test)]
mod tests {
    use super::*;
    use egui::{Event, Key, Modifiers};
    use nodeira_document::Page;
    fn key(key: Key, modifiers: Modifiers) -> Event {
        Event::Key {
            key,
            physical_key: None,
            pressed: true,
            repeat: false,
            modifiers,
        }
    }
    fn frame(
        ctx: &egui::Context,
        e: &mut Editor,
        focus: bool,
        events: Vec<Event>,
    ) -> Vec<egui::OutputCommand> {
        let mut out = ctx.run_ui(
            egui::RawInput {
                events,
                ..Default::default()
            },
            |ui| {
                if let Some(action) = show(ui, e, 0, focus, "Note body", &Default::default())
                    .unwrap()
                    .1
                {
                    action.apply(e).unwrap();
                }
            },
        );
        out.textures_delta.clear();
        out.platform_output.commands
    }
    #[test]
    fn imported_heading_task_and_code_are_editable() {
        let ctx = egui::Context::default();
        let page = crate::markdown::parse("Sample", "# Title\n\n- [ ] Write\n\n```rs\nbody\n```")
            .unwrap()
            .page;
        let mut e = Editor::new(page.clone()).unwrap();
        assert_eq!(leaves(&e, 0).len(), 3);
        frame(&ctx, &mut e, true, vec![]);
        frame(&ctx, &mut e, false, vec![Event::Text("!".into())]);
        assert_eq!(e.page().blocks[0].text().unwrap(), "Title!");
        frame(&ctx, &mut e, false, vec![key(Key::Enter, Modifiers::NONE)]);
        assert_eq!(e.page().blocks[1].kind, "core.paragraph");
        assert!(e.undo());
        let caret = Anchor {
            block: page.blocks[2].id,
            grapheme: 2,
        };
        e.select(Some(Selection {
            anchor: caret,
            caret,
        }))
        .unwrap();
        frame(&ctx, &mut e, true, vec![]);
        frame(&ctx, &mut e, false, vec![key(Key::Enter, Modifiers::NONE)]);
        assert_eq!(e.page().blocks.len(), 3);
        assert_eq!(e.page().blocks[2].text().unwrap(), "bo\ndy\n");
        frame(&ctx, &mut e, false, vec![key(Key::A, Modifiers::COMMAND)]);
        frame(&ctx, &mut e, false, vec![key(Key::B, Modifiers::COMMAND)]);
        assert_eq!(e.page().blocks[0].content[0]["marks"][0], "bold");
        assert_eq!(e.page().blocks[1].content[0]["marks"][0], "bold");
        assert!(!e.page().blocks[2].content[0].contains_key("marks"));
        assert!(e.undo());
        assert_eq!(e.page().blocks[1], page.blocks[1]);
    }

    #[test]
    fn a_widget_does_not_hide_later_text() {
        let mut p = Page::default();
        p.blocks.push(crate::plugins::TASKS.block());
        p.blocks.push(Block::paragraph("After"));
        let mut e = Editor::new(p.clone()).unwrap();
        assert_eq!(leaves(&e, 0).len(), 1);
        assert_eq!(leaves(&e, 2).len(), 1);
        edit(
            &mut e,
            2,
            "After",
            &Buffer {
                value: "After!".into(),
                first: 5,
            },
        )
        .unwrap();
        assert_eq!(e.page().blocks[2].text().unwrap(), "After!");
        assert_eq!(e.page().blocks[..2], p.blocks[..2]);
    }

    #[test]
    fn keyboard_splits_joins_pastes_and_restores_selection() {
        let ctx = egui::Context::default();
        let mut e = Editor::new(Page::default()).unwrap();
        frame(&ctx, &mut e, true, vec![]);
        frame(&ctx, &mut e, false, vec![Event::Text("café".into())]);
        frame(&ctx, &mut e, false, vec![key(Key::Enter, Modifiers::NONE)]);
        assert_eq!(e.page().blocks.len(), 2);
        frame(
            &ctx,
            &mut e,
            false,
            vec![key(Key::Backspace, Modifiers::NONE)],
        );
        assert_eq!(e.page().blocks.len(), 1);
        frame(
            &ctx,
            &mut e,
            false,
            vec![Event::Paste("\r\n🦀\nlast".into())],
        );
        assert_eq!(e.page().blocks.len(), 3);
        let text = "café\n🦀\nlast";
        assert_eq!(body(leaves(&e, 0)).unwrap(), text);
        frame(&ctx, &mut e, false, vec![key(Key::A, Modifiers::COMMAND)]);
        let selection = e.selection().unwrap();
        assert_ne!(selection.anchor.block, selection.caret.block);
        let output = frame(&ctx, &mut e, false, vec![Event::Copy]);
        assert!(
            output
                .iter()
                .any(|c| matches!(c,egui::OutputCommand::CopyText(s) if s==text))
        );
        frame(&ctx, &mut e, false, vec![Event::Cut]);
        assert_eq!(body(leaves(&e, 0)).unwrap(), "");
        assert!(e.undo());
        frame(&ctx, &mut e, true, vec![]);
        assert_eq!(e.selection(), Some(selection));
        assert_eq!(body(leaves(&e, 0)).unwrap(), text);
        assert!(e.redo());
        assert_eq!(body(leaves(&e, 0)).unwrap(), "");
    }
    #[test]
    fn shift_left_replaces_partial_range_across_three_blocks() {
        let ctx = egui::Context::default();
        let page = Page {
            blocks: vec![
                Block::paragraph("ab"),
                crate::workspace::check("cd", true),
                Block::paragraph("ef"),
            ],
            ..Default::default()
        };
        let mut e = Editor::new(page.clone()).unwrap();
        let end = Anchor {
            block: page.blocks[2].id,
            grapheme: 1,
        };
        e.select(Some(Selection {
            anchor: end,
            caret: end,
        }))
        .unwrap();
        frame(&ctx, &mut e, true, vec![]);
        for _ in 0..6 {
            frame(
                &ctx,
                &mut e,
                false,
                vec![key(Key::ArrowLeft, Modifiers::SHIFT)],
            );
        }
        let selection = e.selection().unwrap();
        assert_eq!(
            selection.caret,
            Anchor {
                block: page.blocks[0].id,
                grapheme: 1
            }
        );
        frame(&ctx, &mut e, false, vec![Event::Paste("X\nY".into())]);
        assert_eq!(body(leaves(&e, 0)).unwrap(), "aX\nYf");
        assert!(e.undo());
        frame(&ctx, &mut e, true, vec![]);
        assert_eq!(e.page(), &page);
        assert_eq!(e.selection(), Some(selection));
        assert!(e.redo());
        frame(&ctx, &mut e, true, vec![]);
        assert_eq!(body(leaves(&e, 0)).unwrap(), "aX\nYf");
    }

    #[test]
    fn repeated_newlines_keep_sibling_identity_and_plugin() {
        let mut p = Page::default();
        p.blocks.push(Block::paragraph(""));
        p.blocks.push(crate::plugins::TASKS.block());
        let mut e = Editor::new(p.clone()).unwrap();
        edit(
            &mut e,
            0,
            "\n",
            &Buffer {
                value: "\n\n".into(),
                first: 0,
            },
        )
        .unwrap();
        assert_eq!(e.page().blocks[2..], p.blocks[1..]);
        assert!(e.undo());
        assert_eq!(e.page(), &p);
    }

    #[test]
    fn slash_filter_and_enter_are_one_undo_step() {
        let ctx = egui::Context::default();
        let mut e = Editor::new(Page::default()).unwrap();
        let id = e.page().blocks[0].id;
        frame(&ctx, &mut e, true, vec![]);
        for t in ["/", "t", "a", "s", "k"] {
            frame(&ctx, &mut e, false, vec![Event::Text(t.into())]);
        }
        assert!(!e.can_undo());
        frame(&ctx, &mut e, false, vec![key(Key::Enter, Modifiers::NONE)]);
        assert_eq!(e.page().blocks[0].kind, "core.check");
        assert_eq!(e.page().blocks[0].id, id);
        assert!(e.undo());
        assert_eq!(e.page().blocks[0].text().unwrap(), "");
        assert!(!e.can_undo());
    }

    #[test]
    fn literal_paths_paste_and_code_stay_text() {
        for (code, events, want) in [
            (false, vec![Event::Paste("/task".into())], "/task"),
            (
                false,
                vec![Event::Text("/".into()), Event::Text("home".into())],
                "/home",
            ),
            (
                true,
                vec![Event::Text("/".into()), Event::Text("task".into())],
                "/task",
            ),
        ] {
            let ctx = egui::Context::default();
            let mut page = Page::default();
            if code {
                page.blocks[0].kind = "core.code".into();
            }
            let mut e = Editor::new(page).unwrap();
            frame(&ctx, &mut e, true, vec![]);
            frame(&ctx, &mut e, false, events);
            assert_eq!(e.page().blocks[0].text().unwrap(), want);
        }
    }
    #[test]
    fn keyboard_styles_and_moves_preserve_the_selection() {
        let ctx = egui::Context::default();
        let p = Page {
            blocks: vec![Block::paragraph("first"), Block::paragraph("second")],
            ..Default::default()
        };
        let mut e = Editor::new(p.clone()).unwrap();
        frame(&ctx, &mut e, true, vec![]);
        let sel = e.selection().unwrap();
        frame(
            &ctx,
            &mut e,
            false,
            vec![key(Key::Num2, Modifiers::COMMAND | Modifiers::ALT)],
        );
        assert_eq!(e.page().blocks[0].kind, "core.heading");
        frame(
            &ctx,
            &mut e,
            false,
            vec![key(Key::ArrowDown, Modifiers::SHIFT | Modifiers::ALT)],
        );
        assert_eq!(e.page().blocks[1].id, sel.caret.block);
        assert_eq!(e.selection(), Some(sel));
        assert!(e.undo() && e.undo());
        assert_eq!(e.page(), &p);
    }
}
