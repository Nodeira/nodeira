//! Atomic workspace layout, page records and local revision history.
use super::workspace::{Entry, Vault};
use nodeira_document::Uuid;
use nodeira_document::{Editor, Page};
use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use std::{
    fs::{self, File},
    path::PathBuf,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;

pub mod editor {
    use super::*;
    pub fn serialize<S: serde::Serializer>(
        editor: &Editor,
        s: S,
    ) -> std::result::Result<S::Ok, S::Error> {
        editor.page().serialize(s)
    }
    pub fn deserialize<'de, D: serde::Deserializer<'de>>(
        d: D,
    ) -> std::result::Result<Editor, D::Error> {
        Editor::new(Page::deserialize(d)?).map_err(serde::de::Error::custom)
    }
}

pub struct Store {
    pub(super) db: Connection,
    _lock: File,
    pub root: PathBuf,
    pub(super) cache: Cache,
    pub error: Option<String>,
}
#[cfg(not(windows))]
pub fn profile() -> Result<PathBuf> {
    profile_for(std::env::var_os("NODEIRA_DEVICE_FILE").is_some())
}
pub fn profile_for(remote: bool) -> Result<PathBuf> {
    if let Some(dir) = std::env::var_os("NODEIRA_PROFILE") {
        return Ok(PathBuf::from(dir));
    }
    Ok(dirs::data_local_dir()
        .ok_or("No application data directory")?
        .join(if remote {
            "nodeira-remote"
        } else {
            "nodeira-native"
        }))
}
impl Store {
    pub fn open(root: PathBuf) -> Result<Self> {
        fs::create_dir_all(root.join("files"))?;
        fs::create_dir_all(root.join("plugins"))?;
        let root = root.canonicalize()?;
        let lock = File::options()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(root.join("writer.lock"))?;
        lock.try_lock()
            .map_err(|_| "This Nodeira profile already has a writer")?;
        let mut db = Connection::open(root.join("workspace.sqlite3"))?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version > 3 {
            return Err("This profile needs a newer Nodeira version".into());
        }
        db.execute_batch(
            "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;",
        )?;
        if version == 0 {
            db.execute_batch("BEGIN;
 CREATE TABLE snapshots (seq INTEGER PRIMARY KEY, body BLOB NOT NULL, saved_at TEXT DEFAULT CURRENT_TIMESTAMP);
 PRAGMA user_version=1; COMMIT;")?;
            let habits = root.join("plugins/habits.json");
            if !habits.exists() {
                fs::write(habits, crate::extensions::HABITS)?;
            }
            let journal = root.join("plugins/journal.json");
            if !journal.exists() {
                fs::write(
                    journal,
                    include_bytes!("../../../../../packages/plugin-spec/bundled/journal.json"),
                )?;
            }
        }
        if version < 2 {
            Self::migrate(&mut db)?;
        }
        if version < 3 {
            let tx = db.transaction()?;
            crate::search::rebuild(&tx)?;
            tx.commit()?;
        }
        Ok(Self {
            db,
            _lock: lock,
            root,
            cache: Cache::default(),
            error: None,
        })
    }
    fn migrate(db: &mut Connection) -> Result<()> {
        let tx = db.transaction()?;
        let bytes: Option<Vec<u8>> = tx
            .query_row(
                "SELECT body FROM snapshots ORDER BY seq DESC LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        tx.execute_batch(include_str!("storage.sql"))?;
        if let Some(bytes) = bytes {
            let (index, vaults): (usize, Vec<Vault>) = serde_json::from_slice(&bytes)?;
            Self::validate(index, &vaults)?;
            Self::write(&tx, &Cache::default(), false, index, &vaults)?;
        }
        tx.commit()?;
        Ok(())
    }

    pub(super) fn read(db: &Connection) -> Result<Option<(usize, Vec<Vault>)>> {
        let bytes: Option<Vec<u8>> = db
            .query_row(
                "SELECT body FROM workspace_layout WHERE singleton=1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        let Some(bytes) = bytes else {
            if db.query_row("SELECT EXISTS(SELECT 1 FROM local_pages)", [], |r| {
                r.get::<_, bool>(0)
            })? {
                return Err("Missing workspace layout".into());
            }
            return Ok(None);
        };
        let (index, layouts): (usize, Vec<(Vault, Vec<Uuid>)>) = serde_json::from_slice(&bytes)?;
        let mut vaults = Vec::with_capacity(layouts.len());
        let mut stmt = db.prepare_cached("SELECT body FROM local_pages WHERE id=?")?;
        let mut total = 0;
        for (mut vault, ids) in layouts {
            if !vault.entries.is_empty() {
                return Err("Unexpected embedded pages".into());
            }
            for id in ids {
                let body: Vec<u8> = stmt.query_row([id.to_string()], |row| row.get(0))?;
                let entry: Entry = serde_json::from_slice(&body)?;
                if entry.page().id != id {
                    return Err("Stored page identity mismatch".into());
                }
                vault.entries.push(entry);
                total += 1;
            }
            vaults.push(vault);
        }
        if total
            != db.query_row("SELECT count(*) FROM local_pages", [], |r| {
                r.get::<_, usize>(0)
            })?
        {
            return Err("Unexpected unreferenced pages".into());
        }
        Self::validate(index, &vaults)?;
        Ok(Some((index, vaults)))
    }

    pub fn load(&mut self) -> Result<Option<(usize, Vec<Vault>)>> {
        let loaded = Self::read(&self.db)?;
        if let Some((_, vaults)) = &loaded {
            self.cache = Cache::from_vaults(vaults);
        }
        Ok(loaded)
    }
    pub fn validate(active: usize, vaults: &[Vault]) -> Result<()> {
        let mut ids = std::collections::HashSet::new();
        for v in vaults {
            if !ids.insert(v.id)
                || v.folders.iter().any(|f| !ids.insert(f.id))
                || v.entries.iter().any(|e| {
                    !ids.insert(e.page().id)
                        || e.folder
                            .is_some_and(|id| !v.folders.iter().any(|f| f.id == id))
                })
            {
                return Err("Duplicate ID or missing folder".into());
            }
        }
        if active >= vaults.len() {
            return Err("Missing active vault".into());
        }
        for v in vaults {
            if v.active.is_some_and(|id| v.get(id).is_none())
                || v.tabs.iter().any(|id| v.get(*id).is_none())
            {
                return Err("Unknown page in stored tabs".into());
            }
            for f in &v.folders {
                let mut parent = f.parent;
                let mut hops = 0;
                while let Some(id) = parent {
                    hops += 1;
                    if hops > v.folders.len() {
                        return Err("Cycle in stored folders".into());
                    }
                    parent = v
                        .folders
                        .iter()
                        .find(|x| x.id == id)
                        .ok_or("Unknown folder parent")?
                        .parent;
                }
            }
        }
        Ok(())
    }
    pub(super) fn write(
        tx: &rusqlite::Transaction<'_>,
        old: &Cache,
        incoming: bool,
        index: usize,
        vaults: &[Vault],
    ) -> Result<Cache> {
        let indexed = tx.query_row("PRAGMA user_version", [], |r| r.get::<_, i64>(0))? >= 3;
        let mut next = Cache::default();
        let mut layout = Vec::new();
        // Group bursts of local typing. A restored or remotely replaced page always
        // gets a recovery point, even immediately after a local edit.
        let mut save_prior = tx.prepare_cached(
            "INSERT INTO local_history(id,body)
             SELECT id,body FROM local_pages WHERE id=?1 AND body<>?2",
        )?;
        let mut upsert = tx.prepare_cached(
            "INSERT INTO local_pages(id,body) VALUES(?1,?2)
            ON CONFLICT(id) DO UPDATE SET body=excluded.body WHERE body<>excluded.body",
        )?;
        for v in vaults {
            let mut ids = Vec::with_capacity(v.entries.len());
            for entry in &v.entries {
                let id = entry.page().id;
                let stamp = Stamp::from(entry);
                let checkpoint = old.checkpoints.get(&id).copied();
                if let Some(time) = checkpoint {
                    next.checkpoints.insert(id, time);
                }
                if old.pages.get(&id) != Some(&stamp) {
                    let key = id.to_string();
                    let body = serde_json::to_vec(entry)?;
                    if (incoming
                        || checkpoint.is_none_or(|time| time.elapsed() >= Duration::from_secs(60)))
                        && save_prior.execute(rusqlite::params![&key, &body])? > 0
                    {
                        next.checkpoints.insert(id, Instant::now());
                    }
                    if upsert.execute(rusqlite::params![key, body])? > 0 && indexed {
                        crate::search::update(tx, entry)?;
                    }
                }
                if next.pages.insert(id, stamp).is_some() {
                    return Err("Duplicate page in workspace".into());
                }
                ids.push(id);
            }
            layout.push((v.header(), ids));
        }
        for id in old.pages.keys().filter(|id| !next.pages.contains_key(id)) {
            tx.execute("DELETE FROM local_pages WHERE id=?", [id.to_string()])?;
        }
        tx.execute(
            "INSERT INTO workspace_layout VALUES(1,?1)
            ON CONFLICT(singleton) DO UPDATE SET body=excluded.body WHERE body<>excluded.body",
            [serde_json::to_vec(&(index, layout))?],
        )?;
        Ok(next)
    }
    pub fn save(&mut self, index: usize, vaults: &[Vault]) -> Result<()> {
        let tx = self.db.transaction()?;
        let next = Self::write(&tx, &self.cache, false, index, vaults)?;
        tx.commit()?;
        self.cache = next;
        Ok(())
    }
}

#[derive(Default)]
pub(super) struct Cache {
    pages: HashMap<Uuid, Stamp>,
    checkpoints: HashMap<Uuid, Instant>,
}

impl Cache {
    fn from_vaults(vaults: &[Vault]) -> Self {
        Self {
            pages: vaults
                .iter()
                .flat_map(|v| &v.entries)
                .map(|e| (e.page().id, Stamp::from(e)))
                .collect(),
            checkpoints: HashMap::new(),
        }
    }
}

#[derive(PartialEq)]
struct Stamp(
    u64,
    Option<Uuid>,
    Option<crate::files::Attachment>,
    Option<bool>,
);
impl From<&Entry> for Stamp {
    fn from(e: &Entry) -> Self {
        Self(e.editor.generation(), e.folder, e.file.clone(), e.trashed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::extensions::Extensions;
    #[test]
    fn restart_restores_daily_entries_tabs_icons_and_preferences() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_owned();
        let mut db = Store::open(root.clone()).unwrap();
        assert!(Store::open(root.clone()).is_err());
        let mut plugins = Extensions::default();
        plugins.load(&root);
        let journal = plugins
            .list
            .iter()
            .find(|m| m.id == "nodeira-journal")
            .unwrap();
        let mut vaults = [Vault::empty("One".into()), Vault::empty("Two".into())];
        let date = "2026-08-15".parse().unwrap();
        for v in &mut vaults {
            journal.open(v, date).unwrap();
            journal.open(v, date).unwrap();
            journal.open(v, date.yesterday().unwrap()).unwrap();
            assert_eq!(v.entries.len(), 2);
        }
        vaults[1].icon = "star".into();
        vaults[1].disabled.insert(journal.id.clone());
        db.save(1, &vaults).unwrap();
        drop(db);
        let mut db = Store::open(root).unwrap();
        let (active, loaded) = db.load().unwrap().unwrap();
        assert_eq!(active, 1);
        assert_eq!(loaded[1].icon, "star");
        assert_ne!(loaded[0].active, loaded[1].active);
        assert_eq!(
            serde_json::to_vec(&vaults).unwrap(),
            serde_json::to_vec(&loaded).unwrap()
        );
    }
}

impl Store {
    pub(super) fn end_group(&mut self, id: Uuid) {
        self.cache.checkpoints.remove(&id);
    }
    pub(super) fn revisions(&self, id: Uuid) -> Result<Vec<(i64, String)>> {
        let mut stmt = self.db.prepare_cached(
            "SELECT seq,saved_at FROM local_history WHERE id=? ORDER BY seq DESC",
        )?;
        Ok(stmt
            .query_map([id.to_string()], |row| Ok((row.get(0)?, row.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?)
    }

    pub(super) fn revision(&self, id: Uuid, seq: i64) -> Result<Page> {
        let body: Vec<u8> = self.db.query_row(
            "SELECT body FROM local_history WHERE id=? AND seq=?",
            rusqlite::params![id.to_string(), seq],
            |row| row.get(0),
        )?;
        let entry: Entry = serde_json::from_slice(&body)?;
        if entry.page().id != id {
            return Err("History item belongs to another page".into());
        }
        Ok(entry.page().clone())
    }
}

#[cfg(test)]
mod persistence_tests {
    use super::*;
    use nodeira_document::Command;
    fn legacy(root: &std::path::Path, bytes: &[u8]) {
        let db = Connection::open(root.join("workspace.sqlite3")).unwrap();
        db.execute_batch("CREATE TABLE snapshots(seq INTEGER PRIMARY KEY, body BLOB NOT NULL); PRAGMA user_version=1;").unwrap();
        db.execute("INSERT INTO snapshots(body) VALUES(?)", [bytes])
            .unwrap();
    }

    #[test]
    fn migration_preserves_snapshot_and_only_writes_changed_page() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let old = serde_json::to_vec(&(0, crate::workspace::examples()?))?;
        legacy(dir.path(), &old);
        let mut store = Store::open(dir.path().into())?;
        let (index, mut vaults) = store.load()?.unwrap();
        assert_eq!(old, serde_json::to_vec(&(index, &vaults))?);
        store.db.execute_batch("CREATE TEMP TABLE writes(id TEXT); CREATE TEMP TRIGGER tally AFTER UPDATE ON local_pages BEGIN INSERT INTO writes VALUES(NEW.id); END;")?;
        let before = store.db.total_changes();
        store.save(index, &vaults)?;
        assert_eq!(before, store.db.total_changes());
        let original = vaults[0].entries[0].page().clone();
        let id = original.id;
        vaults[0].entries[0]
            .editor
            .apply([Command::SetTitle("new title".into())], None)?;
        store.save(index, &vaults)?;
        assert_eq!(
            store
                .db
                .query_row("SELECT count(*) FROM writes", [], |row| row
                    .get::<_, i64>(0))?,
            1
        );
        assert!(store.matching("new title").unwrap().contains(&id));
        assert!(store.revisions(vaults[0].entries[1].page().id)?.is_empty());
        drop(store);
        let mut store = Store::open(dir.path().into())?;
        let (_, mut vaults) = store.load()?.unwrap();
        let revision = store.revisions(id)?[0].0;
        let e = &mut vaults[0].entries[0].editor;
        assert_eq!(e.page().title, "new title");
        e.restore(store.revision(id, revision)?)?;
        assert_eq!(e.page(), &original);
        assert!(e.undo());
        assert_eq!(e.page().title, "new title");
        assert!(e.redo());
        store.save(index, &vaults)?;
        let snapshot: Vec<u8> = store
            .db
            .query_row("SELECT body FROM snapshots", [], |row| row.get(0))?;
        assert_eq!(old, snapshot);
        assert_eq!(store.load()?.unwrap().1[0].entries[0].page(), &original);
        assert!(!store.matching("new title").unwrap().contains(&id));
        Ok(())
    }

    #[test]
    fn history_groups_typing_and_limits_recovery_points() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut store = Store::open(dir.path().into())?;
        let mut vaults = crate::workspace::examples()?;
        store.save(0, &vaults)?;
        let id = vaults[0].entries[0].page().id;
        let original = vaults[0].entries[0].name().to_string();
        for title in ["R", "Re", "Rev"] {
            vaults[0].entries[0]
                .editor
                .apply([Command::SetTitle(title.into())], None)?;
            store.save(0, &vaults)?;
        }
        let history = store.revisions(id)?;
        assert_eq!(history.len(), 1);
        assert_eq!(store.revision(id, history[0].0)?.title, original);
        for i in 0..52 {
            store.end_group(id);
            vaults[0].entries[0]
                .editor
                .apply([Command::SetTitle(format!("revision {i}"))], None)?;
            store.save(0, &vaults)?;
        }
        let history = store.revisions(id)?;
        assert_eq!(history.len(), 50);
        assert_eq!(store.revision(id, history[0].0)?.title, "revision 50");
        Ok(())
    }

    #[test]
    fn migration_rolls_back_if_snapshot_is_invalid() -> Result<()> {
        let dir = tempfile::tempdir()?;
        legacy(dir.path(), b"broken");
        assert!(Store::open(dir.path().into()).is_err());
        let db = Connection::open(dir.path().join("workspace.sqlite3"))?;
        assert_eq!(
            db.query_row("PRAGMA user_version", [], |row| row.get::<_, i64>(0))?,
            1
        );
        assert_eq!(
            db.query_row("SELECT body FROM snapshots", [], |row| row
                .get::<_, Vec<u8>>(0))?,
            b"broken"
        );
        Ok(())
    }

    #[test]
    fn save_failure_rolls_back_pages_history_and_cache() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut store = Store::open(dir.path().into())?;
        let mut vaults = crate::workspace::examples()?;
        store.save(0, &vaults)?;
        let id = vaults[0].entries[0].page().id;
        vaults[0].entries[0]
            .editor
            .apply([Command::SetTitle("draft".into())], None)?;
        vaults[0].name = "renamed".into();
        store.db.execute_batch("CREATE TRIGGER fail BEFORE UPDATE ON workspace_layout BEGIN SELECT RAISE(ABORT,'simulate full disk'); END;")?;
        assert!(store.save(0, &vaults).is_err());
        assert!(store.revisions(id)?.is_empty());
        assert_ne!(
            Store::read(&store.db)?.unwrap().1[0].entries[0].name(),
            "draft"
        );
        store.db.execute_batch("DROP TRIGGER fail;")?;
        store.save(0, &vaults)?;
        assert_eq!(store.load()?.unwrap().1[0].entries[0].name(), "draft");
        Ok(())
    }
}
