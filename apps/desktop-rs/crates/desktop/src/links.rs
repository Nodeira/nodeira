//! Store only outgoing IDs. Resolve titles, paths and incoming links inside the current vault.
use super::*;
use nodeira_document::Page;
use serde_json::{Map, Value};
const KEY: &str = "pageLinks";

pub(super) struct Browser {
    source: Uuid,
    query: String,
    focus: bool,
    error: Option<String>,
}

impl Browser {
    pub fn new(source: Uuid) -> Self {
        Self {
            source,
            query: String::new(),
            focus: true,
            error: None,
        }
    }
}
fn outgoing(page: &Page) -> Option<&Map<String, Value>> {
    page.properties.get(KEY)?.as_object()
}

pub(super) fn set(
    v: &mut Vault,
    source: Uuid,
    target: Uuid,
    add: bool,
) -> nodeira_document::Result<()> {
    use nodeira_document::Error::Invalid;
    if source == target
        || v.active != Some(source)
        || v.get(source)
            .is_none_or(|e| v.hidden(e) || e.file.is_some())
        || (add && v.get(target).is_none_or(|e| v.hidden(e)))
    {
        return Err(Invalid("unavailable page"));
    }
    let editor = v.editor().ok_or(Invalid("missing editor"))?;
    let mut links = match editor.page().properties.get(KEY) {
        None => Map::new(),
        Some(Value::Object(map)) => map.clone(),
        Some(_) => return Err(Invalid("unsupported links format")),
    };
    let key = target.to_string();
    if links.get(&key).is_some_and(|value| value != true) {
        return Err(Invalid("unsupported link format"));
    }
    if add == links.contains_key(&key) {
        return Ok(());
    }
    if add {
        links.insert(key, Value::Bool(true));
    } else {
        links.remove(&key);
    }
    editor.apply(
        [Command::SetProperty {
            block: None,
            key: KEY.into(),
            value: Value::Object(links),
        }],
        None,
    )?;
    Ok(())
}

fn references(blocks: &[nodeira_document::Block], visit: &mut impl FnMut(&str) -> bool) -> bool {
    blocks.iter().any(|b| {
        b.content.iter().any(|run| {
            matches!(
                run.get("type").and_then(Value::as_str),
                Some("pageRef" | "blockRef")
            ) && run
                .get("pageId")
                .and_then(Value::as_str)
                .is_some_and(&mut *visit)
        }) || references(&b.children, visit)
    })
}

struct Target {
    id: Uuid,
    title: String,
    path: String,
    linked: bool,
    inline: bool,
    backlink: bool,
    available: bool,
}
fn targets(v: &Vault, source: Uuid) -> Vec<Target> {
    let Some(entry) = v.get(source).filter(|e| !v.hidden(e)) else {
        return vec![];
    };
    let mut missing = std::collections::BTreeSet::new();
    if let Some(map) = outgoing(entry.page()) {
        for (key, value) in map {
            if value == true
                && let Ok(id) = Uuid::parse_str(key)
                && id.to_string() == *key
                && id != source
            {
                missing.insert(id);
            }
        }
    }
    let explicit = missing.clone();
    let mut inline = std::collections::BTreeSet::new();
    references(&entry.page().blocks, &mut |key| {
        if let Ok(id) = Uuid::parse_str(key)
            && id != source
        {
            inline.insert(id);
            missing.insert(id);
        }
        false
    });
    let source_key = source.to_string();
    let mut rows = vec![];
    for e in &v.entries {
        let id = e.page().id;
        if id == source || v.hidden(e) {
            continue;
        }
        missing.remove(&id);
        rows.push(Target {
            id,
            title: e.name().to_owned(),
            path: v.path(e.folder),
            linked: explicit.contains(&id),
            inline: inline.contains(&id),
            backlink: outgoing(e.page())
                .and_then(|m| m.get(&source_key))
                .is_some_and(|b| b == true)
                || references(&e.page().blocks, &mut |key| key == source_key),
            available: true,
        });
    }
    for id in missing {
        rows.push(Target {
            id,
            title: "Unavailable page".into(),
            path: "In Trash or awaiting sync".into(),
            linked: explicit.contains(&id),
            inline: inline.contains(&id),
            backlink: false,
            available: false,
        });
    }
    rows.sort_by_cached_key(|r| {
        (
            !(r.linked || r.inline || r.backlink),
            r.title.to_lowercase(),
        )
    });
    rows
}

impl Desktop {
    pub(super) fn show_links(&mut self, ui: &mut Ui) {
        let Some(browser) = &mut self.links else {
            return;
        };
        let v = &mut self.vaults[self.active];
        let source = browser.source;
        let Some(entry) = v
            .current()
            .filter(|e| e.page().id == source && !v.hidden(e))
        else {
            self.links = None;
            return;
        };
        let editable = entry.file.is_none();
        let mut open = None;
        let mut toggle = None;
        let mut done = false;
        let response = egui::Modal::new(egui::Id::unique("page-links")).show(ui.ctx(), |ui| {
            ui.set_width(500.);
            ui.horizontal(|ui| {
                ui.heading("Page links");
                right(ui, |ui| done = ui.button("Done").clicked());
            });
            ui.add_space(8.);
            let search = ui.add(
                egui::TextEdit::singleline(&mut browser.query)
                    .hint_text("Search this vault by title or folder")
                    .desired_width(f32::INFINITY)
                    .margin(8),
            );
            if browser.focus {
                search.request_focus();
                browser.focus = false;
            }
            if let Some(msg) = &browser.error {
                ui.colored_label(Color32::LIGHT_RED, msg);
            }
            let query = browser.query.trim().to_lowercase();
            let rows = targets(v, source);
            let mut related = false;
            let mut others = false;
            egui::ScrollArea::vertical()
                .max_height(300.)
                .show(ui, |ui| {
                    for row in rows {
                        let linked = row.linked || row.inline || row.backlink;
                        if !linked && !editable {
                            continue;
                        }
                        if !row.title.to_lowercase().contains(&query)
                            && !row.path.to_lowercase().contains(&query)
                        {
                            continue;
                        }
                        if linked && !related {
                            ui.add_space(10.);
                            ui.colored_label(TEAL, "Links and backlinks");
                            related = true;
                        }
                        if !linked && !others {
                            ui.add_space(10.);
                            ui.colored_label(MUTED, "Add a link");
                            others = true;
                        }
                        ui.push_id(row.id, |ui| {
                            ui.horizontal(|ui| {
                                ui.vertical(|ui| {
                                    ui.set_width(391.);
                                    if ui
                                        .add_enabled(
                                            row.available,
                                            egui::Button::new(&row.title).frame(false).truncate(),
                                        )
                                        .on_hover_text(&row.title)
                                        .clicked()
                                    {
                                        open = Some(row.id);
                                    }
                                    let label = match (row.linked, row.backlink) {
                                        (false, true) if row.inline => "Inline + backlink   ·   ",
                                        (false, false) if row.inline => "Inline reference   ·   ",
                                        (true, true) => "Both ways   ·   ",
                                        (false, true) => "Backlink   ·   ",
                                        (true, false) => "Linked   ·   ",
                                        _ => "",
                                    };
                                    ui.add(
                                        egui::Label::new(
                                            RichText::new(format!("{label}{}", row.path))
                                                .color(MUTED)
                                                .small(),
                                        )
                                        .truncate(),
                                    )
                                    .on_hover_text(&row.path);
                                });
                                if editable
                                    && (!row.inline || row.linked)
                                    && ui
                                        .button(if row.linked { "Unlink" } else { "+ Link" })
                                        .clicked()
                                {
                                    toggle = Some((row.id, !row.linked));
                                }
                            });
                            ui.separator();
                        });
                    }
                    if !related && !others {
                        ui.label("No matching pages");
                    }
                });
        });
        if let Some((id, add)) = toggle {
            browser.error = set(v, source, id, add).err().map(|e| e.to_string());
            browser.query.clear();
            ui.ctx().request_repaint();
        }
        if let Some(id) = open {
            v.open(id);
            v.view = View::Files;
            v.extension = None;
            v.search.clear();
            self.focus = true;
            done = true;
        }
        if done || response.should_close() {
            self.links = None;
            ui.ctx().request_repaint();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn links_follow_identity_and_respect_trash() -> nodeira_document::Result<()> {
        let mut v = Vault::empty("Private".into());
        let a = v.add(None, Page::default())?;
        let b = v.add(None, Page::default())?;
        v.open(a);
        assert!(set(&mut v, a, a, true).is_err());
        assert!(set(&mut v, a, Uuid::new_v4(), true).is_err());
        set(&mut v, a, b, true)?;
        assert!(targets(&v, b)[0].backlink);
        assert!(v.editor().unwrap().undo());
        assert!(!targets(&v, b)[0].backlink);
        assert!(v.editor().unwrap().redo());
        let folder = v.add_folder(None, "Moved".into());
        v.entries[1].folder = Some(folder);
        v.entries[1]
            .editor
            .apply([Command::SetTitle("Renamed".into())], None)?;
        let row = &targets(&v, a)[0];
        assert_eq!(row.title, "Renamed");
        assert_eq!(row.path, "Moved");
        v.folders[0].trashed = Some(true);
        assert!(!targets(&v, a)[0].available);
        assert!(targets(&v, b).is_empty());
        v.folders[0].trashed = Some(false);
        assert!(targets(&v, a)[0].available);
        set(&mut v, a, b, false)?;
        assert!(!targets(&v, b)[0].backlink);
        Ok(())
    }
    #[test]
    fn inline_targets_are_derived_without_rewriting_the_document() -> nodeira_document::Result<()> {
        let mut vault = Vault::empty("Test".into());
        let target = Page::default();
        let mut source = Page::default();
        source.blocks[0].content.push(serde_json::from_value(
            json!({"type":"blockRef","pageId":target.id,"blockId":target.blocks[0].id}),
        )?);
        let a = vault.add(None, source.clone())?;
        let b = vault.add(None, target)?;
        assert!(targets(&vault, a)[0].inline);
        assert!(targets(&vault, b)[0].backlink);
        assert_eq!(&source, vault.get(a).unwrap().page());
        Ok(())
    }

    #[test]
    fn independent_links_merge_both_directions() {
        let base = json!({"vault":"test","entry":{"editor":Page::default()}});
        let a = Uuid::new_v4().to_string();
        let b = Uuid::new_v4().to_string();
        let mut left = base.clone();
        let mut right = base.clone();
        left["entry"]["editor"]["properties"][KEY] = json!({&a:true});
        right["entry"]["editor"]["properties"][KEY] = json!({&b:true});
        let result = merge::page(&base, &left, &right).unwrap();
        assert_eq!(
            result["entry"]["editor"]["properties"][KEY],
            json!({&a:true,&b:true})
        );
        assert_eq!(Some(result), merge::page(&base, &right, &left));
    }
}
