//! Version-one formatting shared with the browser and Android.
use super::*;
use nodeira_document::{Anchor, Block, BlockStyle, Editor, Error, Mark, Result, Selection};
use serde_json::{Value, json};
use std::path::Path;

pub struct CanvasSource {
    pub page: Uuid,
    pub id: Uuid,
    pub name: String,
    pub block: Option<Block>,
}

pub const EXTRA: &[(&str, &str)] = &[
    ("ordered", "Numbered list"),
    ("quote", "Blockquote"),
    ("callout", "Callout"),
    ("indent", "Indent"),
    ("outdent", "Outdent"),
    ("table", "Table"),
    ("divider", "Divider"),
    ("toggle", "Collapsible section"),
    ("canvas", "Canvas"),
    ("pdf", "Embed PDF"),
];
pub fn depth(block: &Block) -> usize {
    block
        .props
        .get("indent")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(6) as usize
}

fn ensure(e: &mut Editor) -> Result<Selection> {
    if let Some(s) = e.selection() {
        return Ok(s);
    }
    let b = e
        .page()
        .blocks
        .iter()
        .find(|b| b.editable_text())
        .ok_or(Error::Protected)?;
    let caret = Anchor {
        block: b.id,
        grapheme: 0,
    };
    let selection = Selection {
        anchor: caret,
        caret,
    };
    e.select(Some(selection))?;
    Ok(selection)
}

pub fn apply(e: &mut Editor, key: &str, value: Option<String>) -> Result<()> {
    let selection = ensure(e)?;
    let blocks = &e.page().blocks;
    let pos = |id| blocks.iter().position(|b| b.id == id).ok_or(Error::Range);
    let a = pos(selection.anchor.block)?;
    let b = pos(selection.caret.block)?;
    let mut edits = vec![];
    if matches!(
        key,
        "table" | "canvas" | "canvas-ref" | "toggle" | "divider" | "pdf"
    ) {
        let mut block = Block::paragraph("");
        block.kind = format!("nodeira.{key}");
        let props = match key {
            "table" => json!({"rows":vec![vec!["";3];3]}),
            "toggle" => json!({"summary":"Details","body":""}),
            "canvas" => json!({"cards":[]}),
            "canvas-ref" => {
                let (page, canvas) = value
                    .as_deref()
                    .and_then(|s| s.split_once('/'))
                    .ok_or(Error::Range)?;
                json!({"pageId":page,"canvasId":canvas})
            }
            "pdf" => json!({"pageId":value.unwrap_or_default()}),
            _ => json!({}),
        };
        block.props = props.as_object().unwrap().clone();
        let i = a.max(b);
        let index = i + usize::from(!blocks[i].content.is_empty());
        edits.push(Command::Insert {
            parent: None,
            index,
            block,
        });
        if !blocks.get(index).is_some_and(Block::editable_text) {
            edits.push(Command::Insert {
                parent: None,
                index: index + 1,
                block: Block::paragraph(""),
            });
        }
    } else {
        for block in &blocks[a.min(b)..=a.max(b)] {
            let id = block.id;
            let (prop, v) = match key {
                "ordered" => {
                    edits.push(Command::Style {
                        id,
                        style: BlockStyle::Bullet,
                    });
                    ("number", json!(1))
                }
                "quote" | "callout" => {
                    edits.push(Command::Style {
                        id,
                        style: BlockStyle::Paragraph,
                    });
                    ("decoration", json!(key))
                }
                "language" if block.kind == "core.code" => ("language", json!(value)),
                "indent" | "outdent"
                    if matches!(block.kind.as_str(), "core.bullet" | "core.check") =>
                {
                    let depth = depth(block);
                    (
                        "indent",
                        json!(if key == "indent" {
                            (depth + 1).min(6)
                        } else {
                            depth.saturating_sub(1)
                        }),
                    )
                }
                _ => continue,
            };
            edits.push(Command::SetProperty {
                block: Some(id),
                key: prop.into(),
                value: v,
            });
        }
    }
    if edits.is_empty() {
        return Ok(());
    }
    e.apply(edits, Some(selection))
}

fn selected_link(e: &Editor) -> Option<&str> {
    let pos = e.selection()?.caret;
    let block = e
        .page()
        .blocks
        .iter()
        .find(|b| b.id == pos.block && b.editable_text())?;
    let mut offset =
        nodeira_document::TextPosition::from_grapheme(&block.text().ok()?, pos.grapheme)
            .ok()?
            .character;
    for run in &block.content {
        let size = run["text"].as_str()?.chars().count();
        if offset <= size {
            return run["link"].as_str();
        }
        offset -= size;
    }
    None
}

fn marks(ui: &mut Ui, e: &mut Editor) -> Result<bool> {
    for (label, mark) in [
        ("Bold", Mark::Bold),
        ("Italic", Mark::Italic),
        ("Strike", Mark::Strike),
        ("Inline code", Mark::Code),
        ("Highlight", Mark::Highlight),
    ] {
        if ui.button(label).clicked() {
            continuous::format_selection(e, Some(mark), None)?;
            return Ok(true);
        }
    }
    let mut choice = None;
    ui.menu_button("Color", |ui| {
        for (name, mark) in [
            ("Mint", Mark::Mint),
            ("Amber", Mark::Amber),
            ("Rose", Mark::Rose),
            ("Blue", Mark::Blue),
            ("Clear formatting", Mark::Clear),
        ] {
            if ui.button(name).clicked() {
                choice = Some(mark);
                ui.close();
            }
        }
    });
    if let Some(mark) = choice {
        continuous::format_selection(e, Some(mark), None)?;
        return Ok(true);
    }
    let mut link = None;
    ui.menu_button("Link", |ui| {
        let current = selected_link(e);
        let id = ui.scope_id().with((
            e.page().id,
            e.selection().map(|s| (s.caret.block, s.caret.grapheme)),
            current,
        ));
        let mut url = ui
            .data(|d| d.get_temp::<String>(id))
            .unwrap_or_else(|| current.unwrap_or_default().to_owned());
        if let Some(link) = current {
            ui.hyperlink_to("Open link", link);
        }
        ui.label("Web address");
        ui.text_edit_singleline(&mut url);
        if ui.button("Apply link").clicked() {
            link = Some(Some(url.trim().to_owned()));
            ui.close();
        }
        if ui.button("Remove link").clicked() {
            link = Some(None);
            ui.close();
        }
        ui.data_mut(|d| d.insert_temp(id, url));
    });
    if let Some(url) = link {
        continuous::format_selection(e, None, url)?;
        return Ok(true);
    }
    Ok(false)
}

pub fn toolbar(
    ui: &mut Ui,
    e: &mut Editor,
    pdfs: &[(Uuid, String)],
    canvases: &[CanvasSource],
) -> Result<bool> {
    let mut style = None;
    let mut selected = None;
    let mut value = None;
    let changed = ui
        .horizontal_wrapped(|ui| -> Result<bool> {
            for (label, s) in [
                ("¶", BlockStyle::Paragraph),
                ("H1", BlockStyle::Heading(1)),
                ("H2", BlockStyle::Heading(2)),
                ("H3", BlockStyle::Heading(3)),
            ] {
                if ui.button(label).clicked() {
                    style = Some(s);
                }
            }
            if marks(ui, e)? {
                return Ok(true);
            }
            for (label, s) in [
                ("Bullet", BlockStyle::Bullet),
                ("Task", BlockStyle::Task),
                ("Code", BlockStyle::Code),
            ] {
                if ui.button(label).clicked() {
                    style = Some(s);
                }
            }
            if let Some(b) = e.selection().and_then(|s| {
                e.page()
                    .blocks
                    .iter()
                    .find(|b| b.id == s.caret.block && b.kind == "core.code")
            }) {
                ui.menu_button(
                    b.props
                        .get("language")
                        .and_then(Value::as_str)
                        .unwrap_or("Language"),
                    |ui| {
                        for name in [
                            "plaintext",
                            "bash",
                            "c",
                            "cpp",
                            "csharp",
                            "css",
                            "go",
                            "html",
                            "java",
                            "javascript",
                            "json",
                            "kotlin",
                            "markdown",
                            "python",
                            "rust",
                            "sql",
                            "typescript",
                            "yaml",
                        ] {
                            if ui.button(name).clicked() {
                                selected = Some("language");
                                value = Some(name.into());
                                ui.close();
                            }
                        }
                    },
                );
            }
            ui.menu_button("More", |ui| {
                if !canvases.is_empty() {
                    ui.menu_button("Embed existing canvas", |ui| {
                        for c in canvases {
                            if ui.button(&c.name).clicked() {
                                selected = Some("canvas-ref");
                                value = Some(format!("{}/{}", c.page, c.id));
                                ui.close();
                            }
                        }
                    });
                }
                for &(key, label) in EXTRA {
                    if key == "pdf" {
                        ui.menu_button(label, |ui| {
                            if pdfs.is_empty() {
                                ui.label("Add a PDF to this vault first.");
                            }
                            for (id, title) in pdfs {
                                if ui.button(title).clicked() {
                                    selected = Some(key);
                                    value = Some(id.to_string());
                                    ui.close();
                                }
                            }
                        });
                    } else if ui.button(label).clicked() {
                        selected = Some(key);
                        ui.close();
                    }
                }
            });
            Ok(false)
        })
        .inner?;
    if let Some(style) = style {
        ensure(e)?;
        block_commands::Action::Style(style).apply(e)?;
        return Ok(true);
    }
    if let Some(key) = selected {
        apply(e, key, value)?;
        return Ok(true);
    }
    if let Some(s) = e.selection()
        && s.anchor != s.caret
        && let Some(pos) =
            ui.data(|d| d.get_temp::<egui::Pos2>(egui::Id::unique(("selection", e.page().id))))
    {
        return egui::Area::new(egui::Id::unique(("format", e.page().id)))
            .fixed_pos(pos)
            .order(egui::Order::Foreground)
            .show(ui.ctx(), |ui| {
                egui::Frame::popup(ui.style())
                    .show(ui, |ui| ui.horizontal(|ui| marks(ui, e)).inner)
                    .inner
            })
            .inner;
    }
    Ok(changed)
}

pub fn standalone(page: &nodeira_document::Page) -> bool {
    page.properties.get("pageType").and_then(Value::as_str) == Some("canvas")
        && matches!(&page.blocks[..],[b] if b.kind=="nodeira.canvas" && supported(b))
}

pub fn supported(b: &Block) -> bool {
    b.version == 1
        && b.content.is_empty()
        && b.children.is_empty()
        && matches!(
            b.kind.as_str(),
            "nodeira.table"
                | "nodeira.toggle"
                | "nodeira.pdf"
                | "nodeira.canvas-ref"
                | "nodeira.canvas"
                | "nodeira.divider"
        )
}

type Target = (Uuid, String, bool);
fn canvas(
    ui: &mut Ui,
    b: &mut Block,
    targets: &[Target],
    open: &mut Option<Uuid>,
    root: Option<&Path>,
) {
    let key = egui::Id::unique(("full canvas", b.id));
    let full = ui.data(|d| d.get_temp::<bool>(key)).unwrap_or(false);
    let mut board = |ui: &mut Ui, h: f32| {
        let (rect, _) = ui.allocate_exact_size(
            egui::vec2(ui.available_width().max(1.), h.max(1.)),
            egui::Sense::hover(),
        );
        ui.painter_at(rect).rect_filled(rect, 6., RAIL);
        cards(ui, b, rect, targets, open, root);
    };
    if full {
        let response = egui::Modal::new(key).show(ui.ctx(), |ui| {
            let size = ui.ctx().content_rect().size();
            ui.set_width((size.x - 48.).max(1.));
            let exit = ui.button("Exit full screen").clicked();
            board(ui, size.y - 190.);
            exit
        });
        if response.inner || response.should_close() {
            ui.data_mut(|d| d.insert_temp(key, false));
        }
    } else {
        if ui.button("Full screen").clicked() {
            ui.data_mut(|d| d.insert_temp(key, true));
        }
        board(ui, ui.available_width() * 0.5);
    }
}

fn table(ui: &mut Ui, b: &mut Block) {
    let Ok(mut rows) = serde_json::from_value::<Vec<Vec<String>>>(
        b.props.get("rows").cloned().unwrap_or_default(),
    ) else {
        ui.label("Unsupported table");
        return;
    };
    if rows.is_empty() || rows[0].is_empty() || rows.iter().any(|r| r.len() != rows[0].len()) {
        ui.label("Invalid table");
        return;
    }
    let id = ui.scope_id().with(b.id);
    let (mut row, mut col) = ui
        .data(|d| d.get_temp::<(usize, usize)>(id))
        .unwrap_or_default();
    row = row.min(rows.len() - 1);
    col = col.min(rows[0].len() - 1);
    egui::ScrollArea::horizontal().id_salt(b.id).show(ui, |ui| {
        egui::Grid::new(b.id).striped(true).show(ui, |ui| {
            for (i, r) in rows.iter_mut().enumerate() {
                for (j, cell) in r.iter_mut().enumerate() {
                    if ui
                        .add(
                            egui::TextEdit::multiline(cell)
                                .desired_rows(1)
                                .desired_width(136.),
                        )
                        .has_focus()
                    {
                        row = i;
                        col = j;
                    }
                }
                ui.end_row();
            }
        });
    });
    ui.data_mut(|d| d.insert_temp(id, (row, col)));
    ui.horizontal_wrapped(|ui| {
        if ui.button("+ Row").clicked() {
            rows.insert(row + 1, vec![String::new(); rows[0].len()]);
        }
        if ui.button("+ Column").clicked() {
            for r in &mut rows {
                r.insert(col + 1, String::new());
            }
        }
        if rows.len() > 1 && ui.button("Delete row").clicked() {
            rows.remove(row);
        }
        if rows[0].len() > 1 && ui.button("Delete column").clicked() {
            for r in &mut rows {
                r.remove(col);
            }
        }
    });
    b.props.insert("rows".into(), json!(rows));
}

type References<'a> = (&'a [(Uuid, String)], &'a [Target], &'a [CanvasSource]);
pub fn figure(
    ui: &mut Ui,
    e: &mut Editor,
    index: usize,
    (pdfs, targets, canvases): References<'_>,
    open: &mut Option<Uuid>,
    root: Option<&Path>,
) -> Result<()> {
    let mut b = e.page().blocks[index].clone();
    let mut remove = false;
    ui.push_id(b.id, |ui| {
        match b.kind.as_str() {
            "nodeira.table" => table(ui, &mut b),
            "nodeira.divider" => {
                ui.separator();
            }
            "nodeira.toggle" => {
                let mut title = b
                    .props
                    .get("summary")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                let mut body = b
                    .props
                    .get("body")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .to_owned();
                egui::CollapsingHeader::new(&title)
                    .id_salt(b.id)
                    .default_open(true)
                    .show(ui, |ui| {
                        if ui.text_edit_singleline(&mut title).changed() {
                            b.props.insert("summary".into(), json!(title));
                        }
                        if ui.text_edit_multiline(&mut body).changed() {
                            b.props.insert("body".into(), json!(body));
                        }
                    });
            }
            "nodeira.pdf" => {
                if let Some((id, name)) = pdfs
                    .iter()
                    .find(|(id, _)| b.props.get("pageId").is_some_and(|v| v == &id.to_string()))
                {
                    if ui.button(format!("Open PDF · {name}")).clicked() {
                        *open = Some(*id);
                    }
                    if let Some(root) = root {
                        files::embedded(ui, root, *id);
                    }
                } else {
                    ui.label("Choose a vault PDF");
                    for (id, name) in pdfs {
                        if ui.button(name).clicked() {
                            b.props.insert("pageId".into(), json!(id));
                        }
                    }
                }
            }
            "nodeira.canvas-ref" => {
                if let Some(c) = canvases.iter().find(|c| {
                    b.props.get("pageId") == Some(&json!(c.page))
                        && b.props.get("canvasId") == Some(&json!(c.id))
                }) {
                    if ui.button(format!("Open {}", c.name)).clicked() {
                        *open = Some(c.page);
                    }
                    if let Some(mut board) = c.block.clone() {
                        ui.add_enabled_ui(false, |ui| canvas(ui, &mut board, targets, open, root));
                    }
                } else {
                    ui.label("Canvas unavailable");
                }
            }
            "nodeira.canvas" => canvas(ui, &mut b, targets, open, root),
            _ => (),
        }
        remove = !standalone(e.page()) && ui.small_button("Remove block").clicked();
    });
    if remove || b.props != e.page().blocks[index].props {
        let mut cmds = vec![Command::Delete { id: b.id }];
        if !remove {
            cmds.push(Command::Insert {
                parent: None,
                index,
                block: b,
            });
        }
        e.apply(cmds, e.selection())?;
    }
    Ok(())
}

fn cards(
    ui: &mut Ui,
    b: &mut Block,
    rect: egui::Rect,
    targets: &[Target],
    open: &mut Option<Uuid>,
    root: Option<&Path>,
) {
    let mut list = b
        .props
        .get("cards")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    if !list.iter().all(Value::is_object) {
        return;
    }
    let key = ui.scope_id().with(("card", b.id));
    let mut selected = ui.data(|d| d.get_temp::<String>(key)).unwrap_or_default();
    let point = |c: &Value| {
        egui::vec2(
            c["x"].as_i64().unwrap_or(0) as f32,
            c["y"].as_i64().unwrap_or(0) as f32,
        )
    };
    let dimensions = |c: &Value| {
        let group = c["group"] == true;
        egui::vec2(
            c["width"]
                .as_i64()
                .unwrap_or(if group { 450 } else { 220 })
                .max(1) as f32,
            c["height"]
                .as_i64()
                .unwrap_or(if group { 220 } else { 90 })
                .max(1) as f32,
        )
    };
    let mut extent = egui::Rect::from_min_size(egui::Pos2::ZERO, egui::vec2(1000., 500.));
    for card in &list {
        extent = extent.union(egui::Rect::from_min_size(
            point(card).to_pos2(),
            dimensions(card),
        ));
    }
    let scale = (rect.width() / extent.width()).min(rect.height() / extent.height());
    let origin = |c: &Value| rect.min + (point(c) - extent.min.to_vec2()) * scale;
    let painter = ui.painter_at(rect);
    let line = |source: &Value, target: &Value| {
        painter.line_segment(
            [
                origin(source) + dimensions(source) * scale * 0.5,
                origin(target) + dimensions(target) * scale * 0.5,
            ],
            egui::Stroke::new(2., TEAL),
        );
    };
    for card in &list {
        if let Some(target) = list.iter().find(|c| c["id"] == card["to"]) {
            line(card, target);
        }
    }
    if let Some(links) = b.props.get("connections").and_then(Value::as_array) {
        for link in links {
            if let (Some(from), Some(to)) = (
                list.iter().find(|c| c["id"] == link["source"]),
                list.iter().find(|c| c["id"] == link["target"]),
            ) {
                line(from, to);
            }
        }
    }
    let mut changed = false;
    for group in [true, false] {
        for c in list.iter_mut().filter(|c| (c["group"] == true) == group) {
            let Some(id) = c["id"].as_str().map(str::to_owned) else {
                continue;
            };
            let size = dimensions(c);
            let bounds = egui::Rect::from_min_size(origin(c), size * scale);
            let response = ui.interact(bounds, key.with(&id), egui::Sense::click_and_drag());
            if response.clicked() || response.dragged() {
                selected = id.clone();
            }
            if response.dragged() {
                let p = point(c) + response.drag_delta() / scale;
                c["x"] = json!(p.x.round() as i32);
                c["y"] = json!(p.y.round() as i32);
                changed = true;
            }
            painter.rect_filled(
                bounds,
                5.,
                if group {
                    Color32::from_rgba_unmultiplied(70, 140, 120, 60)
                } else {
                    BG
                },
            );
            if let Some(root) = root
                && let Some((id, _, true)) = targets
                    .iter()
                    .find(|(id, _, _)| c["pageId"] == id.to_string())
                && ui.is_rect_visible(bounds)
            {
                files::thumbnail(ui, root, *id, bounds);
            }
            painter.rect_stroke(
                bounds,
                5.,
                egui::Stroke::new(1., if selected == id { TEAL } else { MUTED }),
                egui::StrokeKind::Inside,
            );
            painter.with_clip_rect(bounds.intersect(rect)).text(
                bounds.min + egui::vec2(5., 5.),
                egui::Align2::LEFT_TOP,
                c["label"].as_str().unwrap_or("Card"),
                egui::FontId::proportional(14.),
                INK,
            );
        }
    }
    if ui.button("+ Image").clicked()
        && let Some(path) = rfd::FileDialog::new()
            .add_filter("Images", &["jpg", "jpeg", "png", "gif", "webp", "bmp"])
            .pick_file()
    {
        ui.data_mut(|d| d.insert_temp(egui::Id::unique("canvas image"), (b.id, path)));
    }
    if ui.button("+ Card").clicked() {
        selected = Uuid::new_v4().to_string();
        list.push(
            json!({"id":selected,"x":25+list.len()%4*240,"y":25+list.len()/4%4*115,"label":"Card"}),
        );
        changed = true;
    }
    if let Some(i) = list.iter().position(|c| c["id"] == selected) {
        let mut card = list[i].clone();
        ui.horizontal_wrapped(|ui| {
            for (key, hint) in [("label", "Card text"), ("href", "Web link")] {
                let mut text = card[key].as_str().unwrap_or_default().to_owned();
                if ui
                    .add(
                        egui::TextEdit::singleline(&mut text)
                            .desired_width(135.)
                            .hint_text(hint),
                    )
                    .changed()
                {
                    card[key] = json!(text);
                }
            }
            if let Some(url) = card["href"]
                .as_str()
                .filter(|s| s.starts_with("https://") || s.starts_with("http://"))
            {
                ui.hyperlink_to("Open link", url);
            }
            let mut group = card["group"] == true;
            if ui.checkbox(&mut group, "Group").changed() {
                card["group"] = json!(group);
            }
            ui.menu_button("Reference", |ui| {
                if ui.button("None").clicked() {
                    card["pageId"] = json!("");
                    ui.close();
                }
                for (id, label, _) in targets {
                    if ui.button(label).clicked() {
                        card["pageId"] = json!(id);
                        ui.close();
                    }
                }
            });
            if let Some((id, name, _)) = targets
                .iter()
                .find(|(id, _, _)| card["pageId"] == id.to_string())
                && ui.button(name).clicked()
            {
                *open = Some(*id);
            }
            ui.menu_button("Connect to", |ui| {
                if ui.button("None").clicked() {
                    card["to"] = json!("");
                    ui.close();
                }
                for other in &list {
                    if other["id"] != selected
                        && ui
                            .button(other["label"].as_str().unwrap_or("Card"))
                            .clicked()
                    {
                        card["to"] = other["id"].clone();
                        ui.close();
                    }
                }
            });
        });
        changed |= card != list[i];
        list[i] = card;
        if ui.button("Remove card").clicked() {
            list.remove(i);
            if let Some(links) = b.props.get_mut("connections").and_then(Value::as_array_mut) {
                links.retain(|link| link["source"] != selected && link["target"] != selected);
            }
            for c in &mut list {
                if c["to"] == selected {
                    c["to"] = json!("");
                }
            }
            selected.clear();
            changed = true;
        }
    }
    ui.data_mut(|d| d.insert_temp(key, selected));
    if changed {
        b.props.insert("cards".into(), Value::Array(list));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nodeira_document::Page;

    #[test]
    fn browser_fixture_formats_without_changing_embeds() {
        let page: Page = serde_json::from_str(include_str!(
            "../../../../../packages/document-spec/fixtures/valid/formatting.json"
        ))
        .unwrap();
        let mut e = Editor::new(page.clone()).unwrap();
        let a = Anchor {
            block: page.blocks[0].id,
            grapheme: 0,
        };
        e.select(Some(Selection {
            anchor: a,
            caret: Anchor { grapheme: 9, ..a },
        }))
        .unwrap();
        continuous::format_selection(&mut e, Some(Mark::Blue), None).unwrap();
        let run = &e.page().blocks[0].content[0];
        assert_eq!(
            run["marks"],
            json!(["blue", "bold", "highlight-yellow", "italic", "strike"])
        );
        assert_eq!(run["link"], "https://example.org/");
        assert_eq!(e.page().blocks[1..], page.blocks[1..]);
        assert!(e.page().blocks[4..9].iter().all(supported));
        assert!(e.undo());
        assert_eq!(e.page(), &page);
        apply(&mut e, "ordered", None).unwrap();
        apply(&mut e, "indent", None).unwrap();
        assert_eq!(depth(&e.page().blocks[0]), 1);
        assert!(e.undo());
        assert!(e.undo());
        for key in [
            "ordered", "quote", "table", "divider", "toggle", "canvas", "pdf",
        ] {
            apply(&mut e, key, None).unwrap();
            assert_ne!(e.page(), &page);
            assert!(e.undo());
            assert_eq!(e.page(), &page);
        }
    }
}
