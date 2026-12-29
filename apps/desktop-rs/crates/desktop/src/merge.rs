//! Three-way merge for vault folders and individual notes. A block is atomic. We never combine
//! competing edits to its text, formatting, nested tree or opaque plugin data.
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy)]
enum Level {
    Envelope,
    Entry,
    Editor,
    Properties,
    Fields,
}

fn object(level: Level, base: &Value, local: &Value, remote: &Value) -> Option<Value> {
    let (b, l, r) = (base.as_object()?, local.as_object()?, remote.as_object()?);
    let mut out = Map::new();
    for key in b
        .keys()
        .chain(l.keys())
        .chain(r.keys())
        .collect::<BTreeSet<_>>()
    {
        let (before, left, right) = (b.get(key), l.get(key), r.get(key));
        let value = if left == right {
            left.cloned()
        } else if before == left {
            right.cloned()
        } else if before == right {
            left.cloned()
        } else {
            let empty = Value::Object(Map::new());
            let before = if matches!(level, Level::Properties) && key == "pageLinks" {
                before.unwrap_or(&empty)
            } else {
                before?
            };
            let (left, right) = (left?, right?);
            Some(match (level, key.as_str()) {
                (Level::Envelope, "entry") => object(Level::Entry, before, left, right)?,
                (Level::Entry, "editor") => object(Level::Editor, before, left, right)?,
                (Level::Editor, "properties") => object(Level::Properties, before, left, right)?,
                (Level::Properties, "kindMeta" | "pageLinks") => {
                    object(Level::Fields, before, left, right)?
                }
                (Level::Editor, "blocks") => {
                    let (a, x, y) = (before.as_array()?, left.as_array()?, right.as_array()?);
                    if a.len() != x.len() || x.len() != y.len() {
                        return None;
                    }
                    let mut blocks = Vec::with_capacity(a.len());
                    for ((original, local), remote) in a.iter().zip(x).zip(y) {
                        let id = original["id"].as_str()?;
                        if local["id"] != id || remote["id"] != id {
                            return None;
                        }
                        blocks.push(if local == remote || original == remote {
                            local.clone()
                        } else if original == local {
                            remote.clone()
                        } else {
                            return None;
                        });
                    }
                    Value::Array(blocks)
                }
                _ => return None,
            })
        };
        if let Some(v) = value {
            out.insert(key.clone(), v);
        }
    }
    Some(Value::Object(out))
}

// Folders are never hard deleted. Preserve server order, append offline
// additions and reject the entire proposed tree if two legal moves form a cycle.
fn folders(base: &Value, local: &Value, remote: &Value) -> Option<Value> {
    fn index(items: &Value) -> Option<BTreeMap<&str, &Value>> {
        let mut rows = BTreeMap::new();
        for f in items.as_array()? {
            if rows.insert(f["id"].as_str()?, f).is_some() {
                return None;
            }
        }
        Some(rows)
    }
    let old = index(base)?;
    let left = index(local)?;
    let right = index(remote)?;
    if old
        .keys()
        .any(|id| !left.contains_key(id) || !right.contains_key(id))
    {
        return None;
    }
    let mut merged = Vec::new();
    for r in remote.as_array()? {
        let id = r["id"].as_str()?;
        let row = match left.get(id) {
            Some(l) if *l != r => {
                let before = old.get(id)?;
                if *l != *before && r != *before && l["trashed"] != r["trashed"] {
                    return None;
                }
                object(Level::Fields, before, l, r)?
            }
            _ => r.clone(),
        };
        merged.push(row);
    }
    for l in local.as_array()? {
        if !right.contains_key(l["id"].as_str()?) {
            merged.push(l.clone());
        }
    }
    let result = Value::Array(merged);
    let rows = index(&result)?;
    let mut checked = BTreeSet::new();
    for id in rows.keys() {
        let mut path = BTreeSet::new();
        let mut cursor = Some(*id);
        while let Some(key) = cursor {
            if checked.contains(key) {
                break;
            }
            if !path.insert(key) {
                return None;
            }
            cursor = rows.get(key)?["parent"].as_str();
        }
        checked.extend(path);
    }
    Some(result)
}

pub(super) fn vault_metadata(base: &Value, local: &Value, remote: &Value) -> Option<Value> {
    fn header(data: &Value) -> Option<Value> {
        let mut header = data.as_object()?.clone();
        header.remove("folders");
        header.remove("pluginSettings");
        Some(Value::Object(header))
    }
    let mut result = object(
        Level::Fields,
        &header(base)?,
        &header(local)?,
        &header(remote)?,
    )?;
    result["folders"] = folders(&base["folders"], &local["folders"], &remote["folders"])?;
    Some(result)
}

pub(super) fn page(base: &Value, local: &Value, remote: &Value) -> Option<Value> {
    let original = &base["entry"]["editor"];
    for data in [base, local, remote] {
        let page = &data["entry"]["editor"];
        if data["entry"]["trashed"] != base["entry"]["trashed"]
            || data["vault"] != base["vault"]
            || !data["entry"]["file"].is_null()
            || page["schemaVersion"] != 1
            || page["id"] != original["id"]
            || ["pluginId", "kind", "deletedAt"]
                .iter()
                .any(|k| page["properties"][k] != original["properties"][k])
            || page["properties"]["kindMeta"]["date"] != original["properties"]["kindMeta"]["date"]
        {
            return None;
        }
    }
    let merged = object(Level::Envelope, base, local, remote)?;
    let page: nodeira_document::Page =
        serde_json::from_value(merged["entry"]["editor"].clone()).ok()?;
    page.validate().ok()?;
    Some(merged)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    #[test]
    fn disjoint_blocks_and_fields_commute_overlap_requires_review() {
        let page = nodeira_document::Page {
            blocks: vec![
                nodeira_document::Block::paragraph("a"),
                nodeira_document::Block::paragraph("b"),
            ],
            ..Default::default()
        };
        let mut base = json!({"vault":"one","entry":{"editor":page}});
        base["entry"]["editor"]["properties"]["kindMeta"] = json!({"date":"2026-12-27"});
        let mut left = base.clone();
        let mut right = base.clone();
        left["entry"]["editor"]["blocks"][0]["content"][0]["text"] = json!("A");
        left["entry"]["editor"]["properties"]["kindMeta"]["mood"] = json!("calm");
        right["entry"]["editor"]["blocks"][1]["content"][0]["text"] = json!("B");
        right["entry"]["editor"]["properties"]["kindMeta"]["energy"] = json!("high");
        let merged = super::page(&base, &left, &right).unwrap();
        assert_eq!(merged, super::page(&base, &right, &left).unwrap());
        let body = &merged["entry"]["editor"];
        assert_eq!(body["blocks"][0]["content"][0]["text"], "A");
        assert_eq!(body["blocks"][1]["content"][0]["text"], "B");
        assert_eq!(body["properties"]["kindMeta"]["mood"], "calm");
        assert_eq!(body["properties"]["kindMeta"]["energy"], "high");
        right["entry"]["editor"]["blocks"][0]["content"][0]["text"] = json!("overlap");
        assert!(super::page(&base, &left, &right).is_none());
    }

    #[test]
    fn merge_folder_additions_but_review_cycles_trash_and_competing_moves() {
        let base =
            json!([{"id":"a","parent":null},{"id":"b","parent":null},{"id":"c","parent":null}]);
        let mut left = base.clone();
        let mut right = base.clone();
        left[0]["parent"] = json!("b");
        right[0]["parent"] = json!("c");
        assert!(super::folders(&base, &left, &right).is_none());
        right = base.clone();
        right[1]["parent"] = json!("a");
        assert!(super::folders(&base, &left, &right).is_none());
        right = base.clone();
        right[0]["trashed"] = json!(true);
        assert!(super::folders(&base, &left, &right).is_none());
        right = base.clone();
        left.as_array_mut()
            .unwrap()
            .push(json!({"id":"d","parent":"b"}));
        right
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"e","parent":"a"}));
        let merged = super::folders(&base, &left, &right).unwrap();
        assert_eq!(merged[0]["parent"], "b");
        assert_eq!(merged[3]["id"], "e");
        assert_eq!(merged[4]["id"], "d");
    }
}
