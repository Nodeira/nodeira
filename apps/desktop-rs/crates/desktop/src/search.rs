//! Substring lookup over saved, user-visible page text. Rebuild from the page
//! records when the index format changes. Tiny queries use the same text projection.
use super::{Uuid, store::Store, workspace::Entry};
use nodeira_document::Block;
use rusqlite::{Connection, Transaction, params};
use std::collections::HashSet;

fn append_text(blocks: &[Block], text: &mut String) {
    for block in blocks {
        if let Ok(value) = block.text() {
            text.push('\n');
            text.push_str(&value);
        }
        append_text(&block.children, text);
    }
}

pub(super) fn searchable(entry: &Entry) -> String {
    let mut text = entry.page().display_title().to_string();
    append_text(&entry.page().blocks, &mut text);
    text.to_lowercase()
}

pub(super) fn rebuild(tx: &Transaction<'_>) -> rusqlite::Result<()> {
    tx.execute_batch(
        "
      DROP TRIGGER IF EXISTS remove_index_entry;
      DROP TABLE IF EXISTS page_search;
      DROP TABLE IF EXISTS search_keys;
      CREATE TABLE search_keys(seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE);
      CREATE VIRTUAL TABLE page_search USING fts5(content,tokenize='trigram case_sensitive 1');
      CREATE TRIGGER remove_index_entry AFTER DELETE ON local_pages BEGIN
        DELETE FROM page_search WHERE rowid=(SELECT seq FROM search_keys WHERE id=OLD.id);
        DELETE FROM search_keys WHERE id=OLD.id;
      END;
      PRAGMA user_version=3;",
    )?;
    let mut stmt = tx.prepare("SELECT body FROM local_pages")?;
    let mut rows = stmt.query([])?;
    while let Some(row) = rows.next()? {
        let bytes: Vec<u8> = row.get(0)?;
        let entry: Entry = serde_json::from_slice(&bytes).map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Blob, Box::new(e))
        })?;
        update(tx, &entry)?;
    }
    Ok(())
}

pub(super) fn update(db: &Connection, entry: &Entry) -> rusqlite::Result<()> {
    let id = entry.page().id.to_string();
    db.execute("INSERT OR IGNORE INTO search_keys(id) VALUES(?)", [&id])?;
    db.execute(
        "INSERT OR REPLACE INTO page_search(rowid,content)
       VALUES((SELECT seq FROM search_keys WHERE id=?),?)",
        params![id, searchable(entry)],
    )?;
    Ok(())
}

impl Store {
    pub(super) fn matching(&self, query: &str) -> Option<HashSet<Uuid>> {
        if self.error.is_some() || query.chars().count() < 3 || query.contains('\0') {
            return None;
        }
        let literal = format!("\"{}\"", query.replace('"', "\"\""));
        let mut stmt=self.db.prepare_cached("SELECT k.id FROM page_search JOIN search_keys k ON k.seq=page_search.rowid WHERE page_search MATCH ?").ok()?;
        let matches = stmt
            .query_map([literal], |row| row.get::<_, String>(0))
            .ok()?;
        matches.map(|id| id.ok()?.parse().ok()).collect()
    }
}
