//! Incremental, single-owner replication. The durable SQLite page store contains
//! drafts, and page_base tracks the last server value independently for each ID.
pub(crate) mod account;
mod download;
pub(super) mod recovery;
#[cfg(windows)]
pub(super) mod windows;
use super::{Vault, egui, store::Store, workspace::Entry};
use nodeira_document::Uuid;
use rusqlite::{OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::Path,
    sync::mpsc,
    time::{Duration, Instant},
};
type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + std::marker::Sync>>;
type State = (usize, Vec<Vault>);
#[derive(Debug)]
struct RejectedUpload;

impl std::fmt::Display for RejectedUpload {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Server rejected the upload. Edits are saved locally. Correct invalid or oversized notes and retry.")
    }
}

impl std::error::Error for RejectedUpload {}

const MAX_FILE: u64 = 64 << 20;

#[derive(Serialize, Deserialize, Clone)]
struct Change {
    id: Uuid,
    rev: i64,
    data: Value,
}
impl Change {
    fn is_page(&self) -> bool {
        self.data.get("entry").is_some()
    }
    fn file(&self) -> bool {
        self.data
            .pointer("/entry/file")
            .is_some_and(Value::is_object)
    }
    fn label(&self) -> String {
        self.data
            .pointer("/entry/editor/title")
            .or_else(|| self.data.get("name"))
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("Untitled")
            .chars()
            .take(24)
            .collect()
    }
}

fn records(vaults: &[Vault]) -> impl Iterator<Item = Change> + '_ {
    let metadata = vaults.iter().map(|v| Change {
        id: v.id,
        rev: 0,
        data: {
            let mut data = json!({"vault":v.id,"name":v.name,"icon":v.icon,"folders":v.folders});
            if !v.plugin_settings.is_empty() {
                data["pluginSettings"] = json!(v.plugin_settings);
            }
            if let Some(catalog) = &v.page_plugins {
                data["pagePlugins"] = json!(catalog);
                data["disabledPlugins"] = json!(
                    v.disabled
                        .iter()
                        .filter(|id| catalog.contains_key(*id))
                        .collect::<Vec<_>>()
                );
            }
            data
        },
    });
    metadata.chain(vaults.iter().flat_map(|v| {
        v.entries.iter().map(move |e| Change {
            id: e.page().id,
            rev: 0,
            data: json!({"vault":v.id,"entry":e}),
        })
    }))
}

#[derive(Serialize, Deserialize, Default)]
struct Request {
    server: String,
    after: i64,
    changes: Vec<Change>,
}
#[derive(Deserialize)]
struct Response {
    server: String,
    changes: Vec<Change>,
    more: bool,
}
fn newer_release(installed: &str, advertised: &str) -> Option<semver::Version> {
    let latest = semver::Version::parse(advertised).ok()?;
    (latest.pre.is_empty()
        && latest.build.is_empty()
        && latest.major.max(latest.minor).max(latest.patch) <= 999_999
        && latest > semver::Version::parse(installed).ok()?)
    .then_some(latest)
}

struct Reply {
    release: Option<semver::Version>,
    sent: Request,
    remote: Response,
}
#[derive(Deserialize)]
struct Device {
    url: String,
    token: String,
    ca: Option<String>,
}
#[derive(Clone)]
pub struct Client {
    agent: ureq::Agent,
    url: String,
    auth: String,
}
impl Sync {
    pub(super) fn service(&self) -> Client {
        self.client.clone()
    }
}
impl Client {
    pub(super) fn origin(&self) -> &str {
        &self.url
    }
    pub(super) fn api(&self, path: &str, data: Option<Value>) -> Result<Value> {
        let url = format!("{}/v3/{}", self.url, path);
        let mut res = if let Some(body) = data {
            self.agent
                .post(url)
                .header("Authorization", &self.auth)
                .header("Content-Type", "application/json")
                .send(serde_json::to_vec(&body)?.as_slice())?
        } else {
            self.agent
                .get(url)
                .header("Authorization", &self.auth)
                .call()?
        };
        Ok(serde_json::from_slice(
            &res.body_mut().with_config().limit(8 << 20).read_to_vec()?,
        )?)
    }
    pub fn configured() -> Result<Option<Self>> {
        let device = if let Some(path) = std::env::var_os("NODEIRA_DEVICE_FILE") {
            serde_json::from_slice(&fs::read(path)?)?
        } else if let Ok(token) = std::env::var("NODEIRA_SYNC_TOKEN") {
            Device {
                url: std::env::var("NODEIRA_SYNC_URL")
                    .unwrap_or_else(|_| "http://127.0.0.1:17451".into()),
                token,
                ca: None,
            }
        } else {
            return Ok(None);
        };
        Ok(Some(Self::new(device)?))
    }
    fn new(d: Device) -> Result<Self> {
        let uri = d.url.parse::<ureq::http::Uri>()?;
        let host = uri.host().ok_or("Missing sync host")?;
        if host.contains('@')
            || uri.authority().is_none_or(|a| a.as_str().contains('@'))
            || uri.path() != "/"
            || uri.query().is_some()
            || !(uri.scheme_str() == Some("https")
                || uri.scheme_str() == Some("http") && host == "127.0.0.1")
        {
            return Err("Use an HTTPS sync origin or HTTP on 127.0.0.1".into());
        }
        if d.token.len() < 32 {
            return Err("Invalid sync credential".into());
        }
        let mut config = ureq::Agent::config_builder()
            .proxy(None)
            .max_redirects(0)
            .timeout_global(Some(Duration::from_secs(45)));
        if let Some(ca) = d.ca {
            let root = ureq::tls::Certificate::from_pem(ca.as_bytes())?;
            config = config.tls_config(
                ureq::tls::TlsConfig::builder()
                    .root_certs(ureq::tls::RootCerts::new_with_certs(&[root]))
                    .build(),
            );
        }
        Ok(Self {
            agent: config.build().new_agent(),
            url: d.url.trim_end_matches('/').into(),
            auth: format!("Bearer {}", d.token),
        })
    }
    fn exchange(&self, root: &Path, sent: Request) -> Result<Reply> {
        let dir = root.join("files");
        // Asset PUTs precede the batch. Verify a replacement endpoint before
        // exposing pending originals, even if credentials work on both hosts.
        if sent.changes.iter().any(|c| c.rev == 0 && c.file()) {
            if sent.server.is_empty() {
                return Err("Missing server identity for attachment".into());
            }
            let probe =
                serde_json::to_vec(&json!({"server":sent.server,"after":sent.after,"changes":[]}))?;
            let mut response = self
                .agent
                .post(format!("{}/v3/sync", self.url))
                .header("Authorization", &self.auth)
                .header("Content-Type", "application/json")
                .send(probe.as_slice())?;
            #[derive(Deserialize)]
            struct Identity {
                server: String,
            }
            if response.status() != 200
                || serde_json::from_slice::<Identity>(
                    &response
                        .body_mut()
                        .with_config()
                        .limit(20 << 20)
                        .read_to_vec()?,
                )?
                .server
                    != sent.server
            {
                return Err("Attachment destination unavailable".into());
            }
        }
        for c in &sent.changes {
            if c.rev == 0 && c.file() {
                let path = dir.join(c.id.to_string());
                if fs::metadata(&path)?.len() > MAX_FILE {
                    return Err("Attachment exceeds 64 MiB".into());
                }
                let resp = self
                    .agent
                    .put(format!("{}/v3/assets/{}", self.url, c.id))
                    .header("Authorization", &self.auth)
                    .send(fs::read(path)?.as_slice())?;
                if resp.status() != 204 {
                    return Err("Attachment upload failed".into());
                }
            }
        }
        let mut remote = Response {
            server: sent.server.clone(),
            changes: vec![],
            more: true,
        };
        let mut release = None;
        let mut cursor = sent.after;
        let mut body = serde_json::to_vec(&sent)?;
        while remote.more {
            let mut resp = self
                .agent
                .post(format!("{}/v3/sync", self.url))
                .header("Authorization", &self.auth)
                .header("Content-Type", "application/json")
                .send(body.as_slice())
                .map_err(
                    |e| -> Box<dyn std::error::Error + Send + std::marker::Sync> {
                        if matches!(e, ureq::Error::StatusCode(400 | 413))
                            && cursor == sent.after
                            && !sent.changes.is_empty()
                        {
                            Box::new(RejectedUpload)
                        } else {
                            Box::new(e)
                        }
                    },
                )?;
            if resp.status() != 200 {
                return Err("Invalid sync response".into());
            }
            release = resp
                .headers()
                .get("Nodeira-Desktop-Version")
                .and_then(|v| v.to_str().ok())
                .and_then(|v| newer_release(env!("CARGO_PKG_VERSION"), v));
            let page: Response = serde_json::from_slice(
                &resp
                    .body_mut()
                    .with_config()
                    .limit(20 << 20)
                    .read_to_vec()?,
            )?;
            if page.server.is_empty()
                || !remote.server.is_empty() && remote.server != page.server
                || page.more && page.changes.is_empty()
            {
                return Err("Invalid server identity or cursor".into());
            }
            remote.server = page.server;
            for item in page.changes {
                if item.rev <= cursor {
                    return Err("Invalid feed order".into());
                }
                cursor = item.rev;
                if item.file() {
                    let target = dir.join(item.id.to_string());
                    if !target.exists() {
                        let mut resp = self
                            .agent
                            .get(format!("{}/v3/assets/{}", self.url, item.id))
                            .header("Authorization", &self.auth)
                            .call()?;
                        if resp.status() != 200 {
                            return Err("Attachment unavailable".into());
                        }
                        let mut f = tempfile::NamedTempFile::new_in(&dir)?;
                        f.write_all(
                            &resp
                                .body_mut()
                                .with_config()
                                .limit(MAX_FILE)
                                .read_to_vec()?,
                        )?;
                        f.as_file().sync_all()?;
                        f.persist_noclobber(target)?;
                    }
                }
                remote.changes.push(item)
            }
            remote.more = page.more;
            if page.more {
                body = serde_json::to_vec(
                    &json!({"server":remote.server,"after":cursor,"changes":[]}),
                )?;
            }
        }
        Ok(Reply {
            sent,
            remote,
            release,
        })
    }
}
struct Base {
    rev: i64,
    data: Value,
    conflict: bool,
}
pub struct Sync {
    release: Option<semver::Version>,
    dismissed: Option<semver::Version>,
    download: download::Download,
    client: Client,
    pending: Option<mpsc::Receiver<Result<Reply>>>,
    due: Instant,
    error: Option<String>,
    dirty: bool,
    choice: Option<(Uuid, bool)>,
    skipped: usize,
    server: String,
    cursor: i64,
    base: BTreeMap<Uuid, Base>,
}

// Resolve independent changes to vault metadata before replaying plugin edits.
fn merge_vault(base: &Value, local: &Value, remote: &Value) -> Option<Value> {
    let mut merged = super::merge::vault_metadata(base, local, remote)?;
    replay_settings(&mut merged, base, local, remote)?;
    Some(merged)
}

fn replay_settings(merged: &mut Value, base: &Value, local: &Value, remote: &Value) -> Option<()> {
    if let Some(settings) = remote.get("pluginSettings") {
        merged["pluginSettings"] = settings.clone();
    }
    if let Some(plugins) = local["pluginSettings"].as_object() {
        for (id, settings) in plugins {
            for group in ["checkboxes", "moods", "fields"] {
                if let Some(items) = settings[group].as_object() {
                    for (key, item) in items {
                        if base["pluginSettings"][id][group][key] != *item {
                            let target = &mut merged["pluginSettings"];
                            if !(target.is_null() || target.is_object())
                                || !(target[id].is_null() || target[id].is_object())
                                || !(target[id][group].is_null() || target[id][group].is_object())
                            {
                                return None;
                            }
                            let slot = &mut target[id][group][key];
                            if slot.is_null() {
                                *slot = json!({});
                            }
                            slot.as_object_mut()?.extend(item.as_object()?.clone());
                        }
                    }
                }
            }
        }
    }
    Some(())
}

fn install(vaults: &mut Vec<Vault>, c: &Change) -> Result<()> {
    let owner: Uuid = serde_json::from_value(c.data["vault"].clone())?;
    if c.is_page() {
        let v = vaults
            .iter_mut()
            .find(|v| v.id == owner)
            .ok_or("Missing vault")?;
        let entry: Entry = serde_json::from_value(c.data["entry"].clone())?;
        if entry.page().id != c.id {
            return Err("Page ID mismatch".into());
        }
        if let Some(slot) = v.entries.iter_mut().find(|e| e.page().id == c.id) {
            *slot = entry
        } else {
            v.entries.push(entry)
        }
    } else {
        if owner != c.id {
            return Err("Vault ID mismatch".into());
        }
        let name = c.data["name"].as_str().ok_or("Missing name")?.to_owned();
        let folders = serde_json::from_value(c.data["folders"].clone())?;
        let icon = c.data["icon"].as_str().ok_or("Missing icon")?.to_owned();
        if let Some(v) = vaults.iter_mut().find(|v| v.id == owner) {
            v.name = name;
            v.icon = icon;
            let previous = std::mem::replace(&mut v.folders, folders);
            // Taking the server tree during conflict review must not
            // orphan pages filed locally during the conflict.
            for folder in previous {
                if !v.folders.iter().any(|f| f.id == folder.id) {
                    v.folders.push(folder);
                }
            }
        } else {
            let mut v = Vault::empty(name);
            v.id = owner;
            v.icon = icon;
            v.folders = folders;
            v.expanded.extend(v.folders.iter().map(|f| f.id));
            vaults.push(v);
        }
        if c.data["pluginSettings"].is_object() {
            let v = vaults
                .iter_mut()
                .find(|v| v.id == owner)
                .ok_or("Missing vault")?;
            v.plugin_settings = serde_json::from_value(c.data["pluginSettings"].clone())?;
        }
        if c.data["pagePlugins"].is_object() {
            let v = vaults
                .iter_mut()
                .find(|v| v.id == owner)
                .ok_or("Missing vault")?;
            let catalog: super::extensions::Catalog =
                serde_json::from_value(c.data["pagePlugins"].clone())?;
            v.disabled.retain(|id| {
                !catalog.contains_key(id) || super::plugins::PLUGINS.iter().any(|p| p.id == *id)
            });
            if let Some(ids) = c.data["disabledPlugins"].as_array() {
                v.disabled.extend(
                    ids.iter()
                        .filter_map(Value::as_str)
                        .filter(|id| {
                            catalog.contains_key(*id)
                                && !super::plugins::PLUGINS.iter().any(|p| p.id == *id)
                        })
                        .map(str::to_owned),
                );
            }
            v.page_plugins = Some(catalog);
        }
    }
    Ok(())
}

impl Sync {
    pub fn open(store: &Store, fresh: bool, client: Client) -> Result<Self> {
        if store.db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name='offline_restores')",
            [],
            |r| r.get::<_, bool>(0),
        )? {
            return Err(
                "Restored vaults are offline. Open this profile without sync credentials.".into(),
            );
        }
        store.db.execute_batch("CREATE TABLE IF NOT EXISTS sync_base(id INTEGER PRIMARY KEY,rev INTEGER,body BLOB);
        CREATE TABLE IF NOT EXISTS sync_archive(seq INTEGER PRIMARY KEY,body BLOB,saved_at TEXT DEFAULT CURRENT_TIMESTAMP);
        CREATE TABLE IF NOT EXISTS page_feed(id INTEGER PRIMARY KEY,server TEXT,cursor INTEGER,seed BLOB,pending BLOB);
        CREATE TABLE IF NOT EXISTS page_base(id TEXT PRIMARY KEY,rev INTEGER,data BLOB,conflict INTEGER);")?;
        let saved: Option<(String, i64)> = store
            .db
            .query_row("SELECT server,cursor FROM page_feed WHERE id=1", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?;
        let (server, cursor) = if let Some(pair) = saved {
            pair
        } else {
            let tx = store.db.unchecked_transaction()?;
            let old: Option<(i64, Vec<u8>)> = tx
                .query_row("SELECT rev,body FROM sync_base WHERE id=1", [], |r| {
                    Ok((r.get(0)?, r.get(1)?))
                })
                .optional()?;
            let mut seed = if fresh {
                Some(serde_json::to_vec(
                    &Store::read(&tx)?.ok_or("Missing workspace")?,
                )?)
            } else {
                None
            };
            if let Some((rev, bytes)) = old
                && !bytes.is_empty()
            {
                let vaults: Vec<Vault> = serde_json::from_slice(&bytes)?;
                if rev == 0 {
                    seed = Some(serde_json::to_vec(&(0, vaults))?);
                } else {
                    for c in records(&vaults) {
                        tx.execute(
                            "INSERT INTO page_base VALUES(?1,0,?2,0)",
                            params![c.id.to_string(), serde_json::to_vec(&c.data)?],
                        )?;
                    }
                }
            }
            tx.execute("INSERT INTO page_feed VALUES(1,'',0,?1,NULL)", [seed])?;
            tx.commit()?;
            (String::new(), 0)
        };
        let mut base = BTreeMap::new();
        let mut stmt = store
            .db
            .prepare("SELECT id,rev,data,conflict FROM page_base")?;
        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            base.insert(
                r.get::<_, String>(0)?.parse()?,
                Base {
                    rev: r.get(1)?,
                    data: serde_json::from_slice(&r.get::<_, Vec<u8>>(2)?)?,
                    conflict: r.get(3)?,
                },
            );
        }
        Ok(Self {
            client,
            pending: None,
            download: Default::default(),
            release: None,
            dismissed: None,
            due: Instant::now(),
            error: None,
            dirty: true,
            choice: None,
            skipped: 0,
            server,
            cursor,
            base,
        })
    }
    fn prepare(&mut self, store: &Store) -> Result<Request> {
        let bytes: Option<Vec<u8>> =
            store
                .db
                .query_row("SELECT pending FROM page_feed WHERE id=1", [], |r| r.get(0))?;
        if let Some(bytes) = bytes {
            return Ok(serde_json::from_slice(&bytes)?);
        }
        let mut req = Request {
            server: self.server.clone(),
            after: self.cursor,
            changes: vec![],
        };
        if self.server.is_empty() || !self.dirty {
            return Ok(req);
        }
        let (_, vaults): State = Store::read(&store.db)?.ok_or("Missing workspace")?;
        let mut size = 0;
        self.skipped = 0;
        for mut c in records(&vaults) {
            if let Some(old) = self.base.get(&c.id) {
                if old.conflict || (old.rev > 0 && old.data == c.data) {
                    continue;
                }
                c.rev = old.rev;
            }
            // Wait for acknowledgement of a new folder before publishing
            // pages that reference it in an existing vault.
            if let Some(folder) = c.data.pointer("/entry/folder").filter(|f| !f.is_null())
                && let Some(metadata) = self
                    .base
                    .get(&serde_json::from_value::<Uuid>(c.data["vault"].clone())?)
                && !metadata.data["folders"]
                    .as_array()
                    .is_some_and(|list| list.iter().any(|f| &f["id"] == folder))
            {
                continue;
            }
            if c.rev == 0
                && c.file()
                && !fs::metadata(store.root.join("files").join(c.id.to_string()))
                    .is_ok_and(|m| m.is_file() && m.len() <= MAX_FILE)
            {
                self.skipped += 1;
                continue;
            }
            size += serde_json::to_vec(&c)?.len();
            if size > 10 << 20 || req.changes.len() == 128 {
                break;
            }
            req.changes.push(c)
        }
        if !req.changes.is_empty() {
            store.db.execute(
                "UPDATE page_feed SET pending=?1 WHERE id=1",
                [serde_json::to_vec(&req)?],
            )?;
        }
        Ok(req)
    }
    fn accept(&mut self, store: &mut Store, reply: Reply) -> Result<Option<State>> {
        let Reply {
            sent,
            remote,
            release,
        } = reply;
        self.release = release;
        if remote.changes.is_empty()
            && sent.changes.is_empty()
            && !self.server.is_empty()
            && !self.dirty
        {
            return Ok(None);
        }
        let (mut idx, mut vaults): State = Store::read(&store.db)?.ok_or("Missing workspace")?;
        let tx = store.db.transaction()?;
        let mut local: BTreeMap<_, _> = records(&vaults).map(|c| (c.id, c.data)).collect();
        let mut replace = false;
        if self.server.is_empty() && !remote.changes.is_empty() {
            let seed: Option<Vec<u8>> =
                tx.query_row("SELECT seed FROM page_feed WHERE id=1", [], |r| r.get(0))?;
            if let Some(seed) = seed {
                let (_, samples): State = serde_json::from_slice(&seed)?;
                if records(&samples)
                    .map(|c| (c.id, c.data))
                    .collect::<BTreeMap<_, _>>()
                    == local
                {
                    vaults.clear();
                    local.clear();
                    idx = 0;
                    replace = true;
                }
            }
        }
        let mut cursor = self.cursor;
        let mut incoming = BTreeMap::new();
        for c in remote.changes {
            cursor = c.rev;
            incoming.insert(c.id, c);
        }
        let mut updates = Vec::new();
        let mut changes: Vec<_> = incoming.into_values().collect();
        changes.sort_by_key(|c| (c.is_page(), c.rev));
        for c in changes {
            let old = self.base.get(&c.id);
            let here = local.get(&c.id);
            let applied = sent
                .changes
                .iter()
                .any(|s| s.id == c.id && s.data == c.data);
            let clean = here.is_none() || old.is_some_and(|b| Some(&b.data) == here && !b.conflict);
            let different = here != Some(&c.data);
            let mut conflict = different
                && !clean
                && !applied
                && old.is_none_or(|b| b.data != c.data || b.conflict);
            let reconcile = if c.is_page() {
                super::merge::page
            } else {
                merge_vault
            };
            if conflict
                && let Some(base) = old.filter(|b| !b.conflict)
                && let Some(local) = here
                && let Some(data) = reconcile(&base.data, local, &c.data)
            {
                install(&mut vaults, &Change { data, ..c.clone() })?;
                conflict = false;
                replace = true;
            }
            if conflict && !c.is_page() {
                let v = vaults
                    .iter_mut()
                    .find(|v| v.id == c.id)
                    .ok_or("Missing vault")?;
                let folders: Vec<super::workspace::Folder> =
                    serde_json::from_value(c.data["folders"].clone())?;
                for folder in folders {
                    if !v.folders.iter().any(|f| f.id == folder.id) {
                        v.folders.push(folder);
                        replace = true;
                    }
                }
            }
            if different && clean && !applied {
                install(&mut vaults, &c)?;
                replace = true;
            }
            tx.execute(
                "INSERT OR REPLACE INTO page_base VALUES(?1,?2,?3,?4)",
                params![
                    c.id.to_string(),
                    c.rev,
                    serde_json::to_vec(&c.data)?,
                    conflict
                ],
            )?;
            updates.push((
                c.id,
                Base {
                    rev: c.rev,
                    data: c.data,
                    conflict,
                },
            ));
        }
        let mut saved = None;
        if replace {
            for v in &mut vaults {
                v.close_hidden();
                if v.active.is_none()
                    && v.tabs.is_empty()
                    && let Some(e) = v.entries.iter().find(|e| !v.hidden(e))
                {
                    v.open(e.page().id);
                }
            }
            Store::validate(idx, &vaults)?;
            let cache = Store::write(&tx, &store.cache, true, idx, &vaults)?;
            saved = Some(cache);
        }
        tx.execute(
            "UPDATE page_feed SET server=?1,cursor=?2,seed=NULL,pending=NULL WHERE id=1",
            params![remote.server, cursor],
        )?;
        tx.commit()?;
        self.base.extend(updates);
        self.cursor = cursor;
        self.server = remote.server;
        self.dirty = records(&vaults).any(|c| {
            self.base
                .get(&c.id)
                .is_none_or(|b| !b.conflict && (b.rev == 0 || b.data != c.data))
        });
        if let Some(cache) = saved {
            store.cache = cache;
            return Ok(Some((idx, vaults)));
        }
        Ok(None)
    }
    fn resolve(&mut self, store: &mut Store, id: Uuid, use_server: bool) -> Result<Option<State>> {
        let base = self.base.get_mut(&id).ok_or("Missing conflict")?;
        let tx = store.db.transaction()?;
        let (idx, mut vaults) = Store::read(&tx)?.ok_or("Missing workspace")?;
        if use_server {
            let archive = serde_json::to_vec(&(idx, &vaults))?;
            install(
                &mut vaults,
                &Change {
                    id,
                    rev: base.rev,
                    data: base.data.clone(),
                },
            )?;
            for vault in &mut vaults {
                vault.close_hidden();
            }
            Store::validate(idx, &vaults)?;
            tx.execute("INSERT INTO sync_archive(body) VALUES(?1)", [archive])?;
        } else {
            // Keep-local is an explicit decision to restore a competing deletion.
            for v in &mut vaults {
                if base.data["entry"]["trashed"] == true
                    && let Some(e) = v.entries.iter_mut().find(|e| e.page().id == id)
                {
                    e.trashed.get_or_insert(false);
                }
                if v.id == id
                    && let Some(remote) = base.data["folders"].as_array()
                {
                    // Keep-local may choose a different tree, but must not erase
                    // new setting keys created by another device during review.
                    let local = json!({"pluginSettings":v.plugin_settings});
                    let mut merged = local.clone();
                    replay_settings(&mut merged, &Value::Null, &local, &base.data)
                        .ok_or("Invalid settings")?;
                    v.plugin_settings = serde_json::from_value(merged["pluginSettings"].clone())?;
                    for f in &mut v.folders {
                        if remote
                            .iter()
                            .any(|r| r["id"] == f.id.to_string() && r["trashed"] == true)
                        {
                            f.trashed.get_or_insert(false);
                        }
                    }
                }
            }
        }
        let cache = Store::write(&tx, &store.cache, true, idx, &vaults)?;
        tx.execute(
            "UPDATE page_base SET conflict=0 WHERE id=?1",
            [id.to_string()],
        )?;
        tx.commit()?;
        base.conflict = false;
        self.dirty = true;
        self.due = Instant::now();
        store.cache = cache;
        Ok(Some((idx, vaults)))
    }
    pub fn status(&mut self, ui: &mut egui::Ui) {
        if let Some((&id, b)) = self.base.iter().find(|(_, b)| b.conflict) {
            let c = Change {
                id,
                rev: b.rev,
                data: b.data.clone(),
            };
            ui.colored_label(egui::Color32::YELLOW, format!("Conflict · {}", c.label()))
                .on_hover_text(format!(
                    "{} · {} · r{}",
                    if c.is_page() {
                        "Page"
                    } else {
                        "Vault settings"
                    },
                    id,
                    c.rev
                ));
            if ui
                .small_button("Keep local")
                .on_hover_text("Publish only this item")
                .clicked()
            {
                self.choice = Some((id, false))
            }
            if ui
                .small_button("Use server")
                .on_hover_text("Archive your draft and replace only this item")
                .clicked()
            {
                self.choice = Some((id, true))
            }
        } else {
            let label = if self.error.is_some() {
                "Offline · Retry".into()
            } else if self.skipped > 0 {
                format!("{} missing or oversized files · Retry", self.skipped)
            } else if self.dirty {
                "Sync pending".into()
            } else {
                format!("Synced · r{}", self.cursor)
            };
            if ui
                .small_button(label)
                .on_hover_text(self.error.as_deref().unwrap_or(&self.client.url))
                .clicked()
            {
                self.due = Instant::now();
            }
        }
        self.download.show(ui, &self.client);
        if let Some(version) = &self.release && self.dismissed.as_ref() != Some(version)
            && ui.small_button(format!("Update available · {version}"))
                .on_hover_text(concat!("Installed ", env!("CARGO_PKG_VERSION"),
                    ". Sync before installing the new desktop package. Click to dismiss for this session."))
                .clicked() {
            self.dismissed = Some(version.clone());
        }
    }
    pub fn changed(&mut self) {
        self.dirty = true;
        self.due = Instant::now() + Duration::from_millis(500);
    }
    pub fn tick(&mut self, ctx: &egui::Context, store: &mut Store) -> Option<State> {
        if store.error.is_some() {
            return None;
        }
        let mut result = None;
        if let Some(rx) = &self.pending {
            let answer = match rx.try_recv() {
                Ok(v) => v,
                Err(mpsc::TryRecvError::Empty) => {
                    ctx.request_repaint_after(Duration::from_secs(1));
                    return None;
                }
                Err(_) => Err("Sync worker stopped".into()),
            };
            self.pending = None;
            match answer.and_then(|reply| self.accept(store, reply)) {
                Ok(state) => {
                    self.error = None;
                    result = state;
                }
                Err(e) if e.is::<RejectedUpload>() => {
                    // Rebuild the rejected request from current drafts. Retain
                    // replay data on timeouts and interrupted acknowledgements.
                    self.dirty = true;
                    self.error = Some(
                        match store
                            .db
                            .execute("UPDATE page_feed SET pending=NULL WHERE id=1", [])
                        {
                            Ok(_) => e.to_string(),
                            Err(err) => err.to_string(),
                        },
                    );
                }
                Err(e) => self.error = Some(e.to_string()),
            }
            self.due = Instant::now()
                + Duration::from_millis(if self.error.is_some() {
                    8000
                } else if self.dirty && self.skipped == 0 && !self.base.values().any(|b| b.conflict)
                {
                    100
                } else {
                    3000
                });
            ctx.request_repaint();
        }
        if result.is_none()
            && let Some((id, choice)) = self.choice.take()
        {
            match self.resolve(store, id, choice) {
                Ok(state) => result = state,
                Err(e) => self.error = Some(e.to_string()),
            }
            ctx.request_repaint();
        }
        if Instant::now() >= self.due {
            match self.prepare(store) {
                Ok(req) => {
                    let (tx, rx) = mpsc::channel();
                    self.pending = Some(rx);
                    let (client, root, ctx) =
                        (self.client.clone(), store.root.clone(), ctx.clone());
                    std::thread::spawn(move || {
                        let _ = tx.send(client.exchange(&root, req));
                        ctx.request_repaint();
                    });
                }
                Err(e) => {
                    self.error = Some(e.to_string());
                    self.due = Instant::now() + Duration::from_secs(8)
                }
            }
        }
        ctx.request_repaint_after(if self.pending.is_some() {
            Duration::from_secs(1)
        } else {
            self.due.saturating_duration_since(Instant::now())
        });
        result
    }
}

#[derive(Deserialize)]
struct Revision {
    rev: i64,
    date: String,
}

impl Sync {
    pub(super) fn can_restore(&self, page: &nodeira_document::Page, latest: i64) -> bool {
        self.base.get(&page.id).is_some_and(|base| {
            !base.conflict && base.rev == latest && base.data["entry"]["editor"] == json!(page)
        })
    }

    pub(super) fn history(&self) -> Option<HistoryClient> {
        Some(HistoryClient(
            self.client.clone(),
            self.server.parse().ok()?,
        ))
    }
}

#[derive(Clone)]
pub(super) struct HistoryClient(Client, Uuid);

impl HistoryClient {
    fn get(&self, id: Uuid, query: &str, limit: u64) -> Result<Vec<u8>> {
        let mut result = self
            .0
            .agent
            .get(format!(
                "{}/v3/history/{id}?server={}{}",
                self.0.url, self.1, query
            ))
            .header("Authorization", &self.0.auth)
            .call()?;
        if result.status() != 200 {
            return Err("History unavailable".into());
        }
        Ok(result.body_mut().with_config().limit(limit).read_to_vec()?)
    }
    pub(super) fn list(&self, id: Uuid) -> Result<Vec<(i64, String)>> {
        let items: Vec<Revision> = serde_json::from_slice(&self.get(id, "", 64 << 10)?)?;
        Ok(items.into_iter().map(|r| (r.rev, r.date)).collect())
    }
    pub(super) fn page(&self, id: Uuid, rev: i64) -> Result<nodeira_document::Page> {
        let data = self.get(id, &format!("&rev={rev}"), 6 << 20)?;
        let page: nodeira_document::Page = serde_json::from_slice(&data)?;
        if page.id != id {
            return Err("Revision belongs to another page".into());
        }
        page.validate()?;
        Ok(page)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_newer_stable_releases_are_announced() {
        for value in [
            "0.9.2",
            "0.8.9",
            "0.10",
            "1.0.0-beta",
            "1.0.0+meta",
            "1000000.0.0",
            "https://example.com",
        ] {
            assert!(newer_release("0.9.2", value).is_none());
        }
        assert_eq!(newer_release("0.9.2", "0.10.0").unwrap().minor, 10);
        assert!(newer_release("0.9.2", "0.9.10").is_some());
    }

    #[test]
    fn local_tree_choice_preserves_remote_habits_and_extra_attributes() {
        let remote = json!({"pluginSettings":{"tracker":{"checkboxes":{
            "walk":{"label":"Walk","position":3,"future":{"color":"teal"}},
            "water":{"label":"Water","removed":true}
        }}}});
        let local = json!({"pluginSettings":{"tracker":{"checkboxes":{
            "walk":{"label":"Hike","removed":false}
        }}}});
        let mut merged = local.clone();
        replay_settings(&mut merged, &Value::Null, &local, &remote).unwrap();
        let items = &merged["pluginSettings"]["tracker"]["checkboxes"];
        assert_eq!(items["water"]["removed"], true);
        assert_eq!(items["walk"]["label"], "Hike");
        assert_eq!(items["walk"]["position"], 3);
        assert_eq!(items["walk"]["future"]["color"], "teal");
    }

    #[test]
    fn settings_merge_different_habits_and_round_trip() -> Result<()> {
        let mut vault = Vault::empty("Home".into());
        let base = records(std::slice::from_ref(&vault)).next().unwrap();
        vault.plugin_settings.insert(
            "nodeira-habits".into(),
            json!({"checkboxes":{"walk":{"label":"Run"}}}),
        );
        let local = records(std::slice::from_ref(&vault)).next().unwrap();
        let mut remote = base.clone();
        remote.data["pluginSettings"] =
            json!({"nodeira-habits":{"checkboxes":{"read":{"removed":true}}}});
        remote.data["name"] = json!("Remote");
        let merged = merge_vault(&base.data, &local.data, &remote.data).unwrap();
        let mut fresh = vec![];
        install(
            &mut fresh,
            &Change {
                data: merged.clone(),
                ..remote
            },
        )?;
        assert_eq!(fresh[0].name, "Remote");
        let settings = &fresh[0].plugin_settings["nodeira-habits"]["checkboxes"];
        assert_eq!(settings["walk"]["label"], "Run");
        assert_eq!(settings["read"]["removed"], true);
        assert_eq!(records(&fresh).next().unwrap().data, merged);
        Ok(())
    }

    #[test]
    fn plugin_catalog_round_trip_preserves_unknown_definitions_and_local_tools() -> Result<()> {
        let mut first = Vault::empty("Shared".into());
        let reading = serde_json::from_str(include_str!(
            "../../../../../packages/plugin-spec/examples/reading.json"
        ))?;
        first.page_plugins = Some(BTreeMap::from([
            ("reading-log".to_owned(), reading),
            ("future".to_owned(), json!({"apiVersion":99})),
        ]));
        first.disabled.insert("reading-log".into());
        first.disabled.insert("stats".into());
        let change = records(&[first]).next().unwrap();
        assert_eq!(change.data["disabledPlugins"], json!(["reading-log"]));
        let mut second = vec![];
        install(&mut second, &change)?;
        assert_eq!(records(&second).next().unwrap().data, change.data);
        assert!(second[0].disabled.contains("reading-log"));
        let mut host = crate::extensions::Extensions::default();
        assert!(!host.prepare(&mut second, 0));
        assert_eq!(host.list.len(), 1);
        assert_eq!(host.list[0].id, "reading-log");
        second[0].disabled.insert("tasks".into());
        let mut enabled = change;
        enabled.data["disabledPlugins"] = json!([]);
        install(&mut second, &enabled)?;
        assert!(!second[0].disabled.contains("reading-log"));
        assert!(second[0].disabled.contains("tasks"));
        Ok(())
    }

    #[test]
    fn refuses_cleartext_remote_and_userinfo() {
        for url in [
            "http://example.org",
            "http://127.0.0.1@host",
            "https://a:b@host",
            "https://host/path",
        ] {
            assert!(
                Client::new(Device {
                    url: url.into(),
                    token: "x".repeat(40),
                    ca: None
                })
                .is_err()
            );
        }
    }
    fn step(s: &mut Sync, db: &mut Store) -> Result<()> {
        let req = s.prepare(db)?;
        let reply = s.client.exchange(&db.root, req)?;
        s.accept(db, reply)?;
        Ok(())
    }
    fn rename(db: &mut Store, s: &mut Sync, index: usize, title: &str) -> Result<Uuid> {
        let (_, mut v) = db.load()?.unwrap();
        let e = &mut v[0].entries[index].editor;
        e.apply([nodeira_document::Command::SetTitle(title.into())], None)?;
        let id = e.page().id;
        db.save(0, &v)?;
        s.changed();
        Ok(id)
    }
    #[test]
    #[ignore = "Run via ops/test-plugins.cjs with disposable PostgreSQL"]
    fn browser_plugins() -> Result<()> {
        let port: u16 = std::env::var("NODEIRA_LOCAL_PORT")?.parse()?;
        let client = Client::new(Device {
            url: format!("http://127.0.0.1:{port}"),
            token: std::env::var("NODEIRA_SYNC_TOKEN")?,
            ca: None,
        })?;
        let root = tempfile::tempdir()?;
        let mut db = Store::open(root.path().into())?;
        db.save(0, &[Vault::empty("Fresh browser check".into())])?;
        let mut sync = Sync::open(&db, true, client)?;
        step(&mut sync, &mut db)?;
        let (_, mut vaults) = db.load()?.unwrap();
        let index = vaults
            .iter()
            .position(|v| v.name == "Plugin vault")
            .unwrap();
        let v = &mut vaults[index];
        let mut host = crate::extensions::Extensions::default();
        host.prepare(std::slice::from_mut(v), 0);
        assert_eq!(host.list.len(), 3);
        let journal = host
            .list
            .iter()
            .find(|m| m.id == "nodeira-journal")
            .unwrap();
        let count = v.entries.len();
        journal.open(v, "2024-02-29".parse()?)?;
        assert_eq!(v.entries.len(), count);
        let page = v.current().unwrap().page();
        assert_eq!(page.blocks[0].text()?, "Morning walk");
        let mut meta = page.properties["kindMeta"].clone();
        assert_eq!(meta["listeningTo"], "Android change");
        assert_eq!(meta["mood"], "great");
        meta["listeningTo"] = "Desktop change".into();
        v.editor().unwrap().apply(
            [nodeira_document::Command::SetProperty {
                block: None,
                key: "kindMeta".into(),
                value: meta,
            }],
            None,
        )?;
        db.save(index, &vaults)?;
        sync.changed();
        step(&mut sync, &mut db)?;
        Ok(())
    }
    #[test]
    #[ignore = "Run via ops/test-browser.cjs with disposable PostgreSQL"]
    fn browser_files() -> Result<()> {
        let port: u16 = std::env::var("NODEIRA_LOCAL_PORT")?.parse()?;
        let client = Client::new(Device {
            url: format!("http://127.0.0.1:{port}"),
            token: std::env::var("NODEIRA_SYNC_TOKEN")?,
            ca: None,
        })?;
        let root = tempfile::tempdir()?;
        let mut db = Store::open(root.path().into())?;
        db.save(0, &[Vault::empty("Fresh browser check".into())])?;
        let mut sync = Sync::open(&db, true, client)?;
        step(&mut sync, &mut db)?;
        let (_, mut vaults) = db.load()?.unwrap();
        let index = vaults.iter().position(|v| v.name == "Projects").unwrap();
        let v = &mut vaults[index];
        for (name, expected) in [
            (
                "report.md",
                b"# Field report\r\n- [ ] Collect **samples**\r\n".as_slice(),
            ),
            ("data.bin", &[0, 13, 10, 255, 4]),
        ] {
            let entry = v.entries.iter().find(|e| e.name() == name).unwrap();
            assert_eq!(v.path(entry.folder), "Library");
            assert_eq!(
                fs::read(crate::files::path(root.path(), entry.page().id))?,
                expected
            );
            if name == "report.md" {
                assert!(entry.file.as_ref().unwrap().crlf);
                assert_eq!(
                    entry.page().blocks[0].text()?,
                    "# Field report\n- [x] Collect **samples**\n"
                );
            }
        }
        let note = v.entries.iter().find(|e| e.name() == "report").unwrap();
        assert_eq!(note.page().blocks[0].kind, "core.heading");
        assert_eq!(note.page().blocks[1].props["checked"], true);
        crate::batch::tests::check_browser_imports(v, root.path())?;
        let path = root.path().join("desktop.md");
        fs::write(&path, "From Rust\n")?;
        crate::files::import(root.path(), v, &path)?;
        db.save(index, &vaults)?;
        sync.changed();
        step(&mut sync, &mut db)?;
        Ok(())
    }
    #[test]
    #[ignore = "Run via ops/test-browser.cjs with disposable PostgreSQL"]
    fn browser_workspace() -> Result<()> {
        let port: u16 = std::env::var("NODEIRA_LOCAL_PORT")?.parse()?;
        let client = Client::new(Device {
            url: format!("http://127.0.0.1:{port}"),
            token: std::env::var("NODEIRA_SYNC_TOKEN")?,
            ca: None,
        })?;
        let root = tempfile::tempdir()?;
        let mut db = Store::open(root.path().into())?;
        db.save(0, &[Vault::empty("Fresh browser check".into())])?;
        let mut sync = Sync::open(&db, true, client)?;
        step(&mut sync, &mut db)?;
        let (_, mut vaults) = db.load()?.unwrap();
        let index = vaults.iter().position(|v| v.name == "Projects").unwrap();
        let v = &mut vaults[index];
        assert_eq!(v.icon, "code");
        let field = v
            .entries
            .iter()
            .find(|e| e.name() == "Field notes")
            .unwrap();
        assert!(field.pinned() && !v.hidden(field));
        assert_eq!(v.path(field.folder), "Design   /   Roadmap");
        let field_id = field.page().id;
        let inbox = Uuid::new_v5(&v.id, b"nodeira/inbox");
        let capture = v.entries.iter().find(|e| e.folder == Some(inbox)).unwrap();
        assert_eq!(capture.page().blocks[0].text()?, "Quick thought");
        assert_eq!(capture.page().blocks[1].text()?, "Keep the original");
        assert_eq!(
            capture.page().properties["pageLinks"][field_id.to_string()],
            true
        );
        let capture_id = capture.page().id;
        v.open(field_id);
        crate::links::set(v, field_id, capture_id, true)?;
        v.folders
            .iter_mut()
            .find(|f| f.name == "Design")
            .unwrap()
            .name = "Studio".into();
        db.save(index, &vaults)?;
        sync.changed();
        step(&mut sync, &mut db)?;
        assert!(!sync.base.values().any(|row| row.conflict));
        Ok(())
    }
    #[test]
    #[ignore = "Run via Go TestReplicas with disposable PostgreSQL"]
    fn replicas() -> Result<()> {
        let client = Client::new(Device {
            url: std::env::var("NODEIRA_TEST_URL")?,
            token: std::env::var("NODEIRA_TEST_TOKEN")?,
            ca: None,
        })?;
        let a = tempfile::tempdir()?;
        let b = tempfile::tempdir()?;
        let mut first = Store::open(a.path().into())?;
        let mut second = Store::open(b.path().into())?;
        let mut local = crate::workspace::examples()?;
        let path = a.path().join("test.md");
        fs::write(&path, "# original")?;
        crate::files::import(a.path(), &mut local[0], &path)?;
        let fid = local[0].active.unwrap();
        first.save(0, &local)?;
        second.save(0, &crate::workspace::examples()?)?;
        let mut one = Sync::open(&first, true, client.clone())?;
        let mut two = Sync::open(&second, true, client.clone())?;
        step(&mut one, &mut first)?;
        step(&mut one, &mut first)?;
        assert!(!one.dirty);
        if let Ok(expected) = std::env::var("NODEIRA_TEST_DESKTOP_RELEASE") {
            assert_eq!(one.release.as_ref().unwrap().to_string(), expected);
        }
        step(&mut two, &mut second)?;
        assert_eq!(one.base.len(), two.base.len());
        assert_eq!(
            fs::read(b.path().join("files").join(fid.to_string()))?,
            b"# original"
        );
        assert_eq!(second.load()?.unwrap().1.len(), 3);
        assert!(two.base.values().all(|b| !b.conflict));
        let start = one.cursor;
        let page = rename(&mut first, &mut one, 0, "Apple")?;
        let other = rename(&mut second, &mut two, 1, "Pear")?;
        let req = one.prepare(&first)?;
        assert_eq!(req.changes.len(), 1);
        assert_eq!(req.changes[0].id, page);
        assert!(!String::from_utf8(serde_json::to_vec(&req)?)?.contains("original"));
        let mut bad = one.prepare(&first)?;
        bad.changes[0].data["entry"]["editor"]["blocks"] = json!([]);
        let Err(rejected) = one.client.exchange(&first.root, bad) else {
            panic!("empty document accepted");
        };
        assert!(rejected.is::<RejectedUpload>());
        // Crash after the server committed. Replay the exact saved batch.
        one.client.exchange(&first.root, req)?;
        drop(first);
        let mut first = Store::open(a.path().into())?;
        first.load()?;
        one = Sync::open(&first, false, client.clone())?;
        step(&mut one, &mut first)?;
        assert_eq!(one.cursor, start + 1);
        step(&mut two, &mut second)?;
        step(&mut one, &mut first)?;
        assert_eq!(one.cursor, start + 2);
        let history = two.history().unwrap();
        let versions = history.list(page)?;
        assert!(versions.len() >= 2);
        assert_eq!(history.page(page, versions[0].0)?.title, "Apple");
        assert_ne!(history.page(page, versions[1].0)?.title, "Apple");
        assert!(history.page(other, versions[0].0).is_err());
        assert_eq!(one.base[&other].data, two.base[&other].data);
        assert_eq!(first.load()?.unwrap().1[0].entries[1].name(), "Pear");
        assert_eq!(second.load()?.unwrap().1[0].entries[0].name(), "Apple");
        rename(&mut first, &mut one, 0, "Server")?;
        rename(&mut second, &mut two, 0, "Draft")?;
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        assert!(two.base[&page].conflict);
        assert_eq!(second.load()?.unwrap().1[0].entries[0].name(), "Draft");
        two = Sync::open(&second, false, client.clone())?;
        assert!(two.base[&page].conflict);
        rename(&mut second, &mut two, 1, "Still syncing")?;
        step(&mut two, &mut second)?;
        two.resolve(&mut second, page, true)?;
        assert_eq!(second.load()?.unwrap().1[0].entries[0].name(), "Server");
        assert_eq!(
            second.load()?.unwrap().1[0].entries[1].name(),
            "Still syncing"
        );
        rename(&mut first, &mut one, 0, "Third")?;
        step(&mut one, &mut first)?;
        let request = two.prepare(&second)?;
        let pull = two.client.exchange(&second.root, request)?;
        rename(&mut second, &mut two, 0, "Fourth")?;
        two.accept(&mut second, pull)?;
        assert!(two.base[&page].conflict);
        two.resolve(&mut second, page, false)?;
        step(&mut two, &mut second)?;
        step(&mut one, &mut first)?;
        assert_eq!(first.load()?.unwrap().1[0].entries[0].name(), "Fourth");
        assert_eq!(
            first.load()?.unwrap().1[0].entries[1].name(),
            "Still syncing"
        );
        // Distinct blocks changed while both devices were offline. The second
        // device should publish the combined page against the first new base.
        for (store, sync, index, prefix) in [
            (&mut first, &mut one, 0, "Laptop "),
            (&mut second, &mut two, 1, "Phone "),
        ] {
            let (_, mut copy) = store.load()?.unwrap();
            let editor = &mut copy[0].entries[0].editor;
            let id = editor.page().blocks[index].id;
            editor.apply(
                [nodeira_document::Command::Replace {
                    id,
                    range: 0..0,
                    text: prefix.into(),
                }],
                None,
            )?;
            store.save(0, &copy)?;
            sync.changed();
        }
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        assert!(!two.base[&page].conflict && two.dirty);
        step(&mut two, &mut second)?;
        step(&mut one, &mut first)?;
        for store in [&mut first, &mut second] {
            let (_, copy) = store.load()?.unwrap();
            let blocks = &copy[0].entries[0].page().blocks;
            assert!(blocks[0].text()?.starts_with("Laptop "));
            assert!(blocks[1].text()?.starts_with("Phone "));
            assert!(store.matching("laptop").unwrap().contains(&page));
        }
        let (_, mut all) = first.load()?.unwrap();
        for n in 0..140 {
            all[0].create_page(format!("Batch {n}"))?
        }
        first.save(0, &all)?;
        one.changed();
        step(&mut one, &mut first)?;
        assert!(one.dirty);
        step(&mut one, &mut first)?;
        assert!(!one.dirty);
        let cursor = two.cursor;
        step(&mut two, &mut second)?;
        assert_eq!(two.cursor, cursor + 140);
        assert_eq!(
            second.load()?.unwrap().1[0].entries.len(),
            all[0].entries.len()
        );
        let (_, mut all) = first.load()?.unwrap();
        let item = all[0]
            .entries
            .iter_mut()
            .find(|e| e.page().id == fid)
            .unwrap();
        item.trashed = Some(true);
        all[0].close_hidden();
        first.save(0, &all)?;
        one.changed();
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        let (_, mut all) = second.load()?.unwrap();
        let item = all[0]
            .entries
            .iter_mut()
            .find(|e| e.page().id == fid)
            .unwrap();
        assert_eq!(item.trashed, Some(true));
        item.trashed = Some(false);
        second.save(0, &all)?;
        two.changed();
        step(&mut two, &mut second)?;
        step(&mut one, &mut first)?;
        assert_eq!(
            first.load()?.unwrap().1[0].get(fid).unwrap().trashed,
            Some(false)
        );
        assert_eq!(
            fs::read(a.path().join("files").join(fid.to_string()))?,
            b"# original"
        );
        // A stale device keeps its edit for review without resurrecting a page.
        let (_, mut all) = first.load()?.unwrap();
        let target = all[0].entries[1].page().id;
        all[0].entries[1].trashed = Some(true);
        all[0].close_hidden();
        first.save(0, &all)?;
        one.changed();
        rename(&mut second, &mut two, 1, "Unsynced text")?;
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        assert!(two.base[&target].conflict);
        assert_eq!(two.base[&target].data["entry"]["trashed"], true);
        assert_eq!(
            second.load()?.unwrap().1[0].get(target).unwrap().name(),
            "Unsynced text"
        );
        two.resolve(&mut second, target, true)?;
        assert_eq!(
            second.load()?.unwrap().1[0].get(target).unwrap().trashed,
            Some(true)
        );
        let (_, mut all) = first.load()?.unwrap();
        let parent = all[0].add_folder(None, "Nested".into());
        let child = all[0].add_folder(Some(parent), "Child".into());
        all[0].entries[0].folder = Some(child);
        first.save(0, &all)?;
        one.changed();
        step(&mut one, &mut first)?;
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        // Concurrent rename and move of the same branch must converge without
        // uploading the notes or assets inside it.
        use crate::tree::Row;
        let (_, mut peer) = second.load()?.unwrap();
        peer[0]
            .folders
            .iter_mut()
            .find(|f| f.id == child)
            .unwrap()
            .name = "Renamed".into();
        second.save(0, &peer)?;
        two.changed();
        step(&mut two, &mut second)?;
        let mover = Row::Folder(child).source(&all[0]).unwrap();
        assert!(mover.apply(&mut all[0], None));
        first.save(0, &all)?;
        one.changed();
        let moves = one.prepare(&first)?;
        assert_eq!(moves.changes.len(), 1);
        assert!(!moves.changes[0].is_page());
        step(&mut one, &mut first)?;
        assert!(!one.base[&all[0].id].conflict);
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        for store in [&mut first, &mut second] {
            let (_, current) = store.load()?.unwrap();
            assert_eq!(current[0].path(Some(child)), "Renamed");
            assert_eq!(current[0].get(page).unwrap().folder, Some(child));
        }
        let (_, mut all) = first.load()?.unwrap();
        let mover = Row::Folder(child).source(&all[0]).unwrap();
        assert!(mover.apply(&mut all[0], Some(parent)));
        // Move a managed file independently and verify both its identity and bytes.
        let file = Row::Page(fid).source(&all[0]).unwrap();
        assert!(file.apply(&mut all[0], Some(child)));
        first.save(0, &all)?;
        one.changed();
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        assert_eq!(
            second.load()?.unwrap().1[0].get(fid).unwrap().folder,
            Some(child)
        );
        assert_eq!(
            fs::read(crate::files::path(&second.root, fid))?,
            b"# original"
        );
        all[0]
            .folders
            .iter_mut()
            .find(|f| f.id == parent)
            .unwrap()
            .trashed = Some(true);
        all[0].close_hidden();
        first.save(0, &all)?;
        one.changed();
        let batch = one.prepare(&first)?;
        assert_eq!(batch.changes.len(), 1);
        assert!(!batch.changes[0].is_page());
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        let (_, all) = second.load()?.unwrap();
        assert!(all[0].hidden(all[0].get(page).unwrap()));
        assert!(!all[0].tabs.contains(&page));

        let (note, asset) = crate::batch::tests::keep_fixture(&mut first)?;
        one.changed();
        step(&mut one, &mut first)?;
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        let (_, all) = second.load()?.unwrap();
        let e = all[0].get(note).unwrap();
        assert_eq!(e.page().properties["tags"], json!(["Travel"]));
        assert_eq!(e.page().blocks[0].props["checked"], true);
        assert_eq!(e.page().properties["keepAttachments"], json!([asset]));
        assert_eq!(all[0].get(asset).unwrap().folder, e.folder);
        assert_eq!(
            fs::read(crate::files::path(&second.root, asset))?,
            b"recording"
        );
        assert!(!two.base[&note].conflict);
        let (_, mut all) = first.load()?.unwrap();
        all[0].open(note);
        crate::links::set(&mut all[0], note, asset, true)?;
        first.save(0, &all)?;
        one.changed();
        assert_eq!(one.prepare(&first)?.changes.len(), 1);
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        let (_, all) = second.load()?.unwrap();
        assert_eq!(
            all[0].get(note).unwrap().page().properties["pageLinks"][asset.to_string()],
            true
        );

        // Competing moves of a single folder must survive a restart for review.
        let (_, mut mine) = first.load()?.unwrap();
        let (_, mut theirs) = second.load()?.unwrap();
        let vault = mine[0].id;
        let branch = mine[0]
            .folders
            .iter()
            .find(|f| f.name == "Nodeira")
            .unwrap()
            .id;
        let alternate = mine[0]
            .folders
            .iter()
            .find(|f| f.name == "Vigara")
            .unwrap()
            .id;
        assert!(
            Row::Folder(branch)
                .source(&mine[0])
                .unwrap()
                .apply(&mut mine[0], None)
        );
        assert!(
            Row::Folder(branch)
                .source(&theirs[0])
                .unwrap()
                .apply(&mut theirs[0], Some(alternate))
        );
        first.save(0, &mine)?;
        second.save(0, &theirs)?;
        one.changed();
        two.changed();
        step(&mut one, &mut first)?;
        step(&mut two, &mut second)?;
        assert!(two.base[&vault].conflict);
        let mut restarted = Sync::open(&second, false, client)?;
        assert!(restarted.base[&vault].conflict);
        let (_, current) = second.load()?.unwrap();
        assert_eq!(
            current[0].path(Some(branch)),
            "Projects   /   Vigara   /   Nodeira"
        );
        restarted.resolve(&mut second, vault, true)?;
        assert_eq!(second.load()?.unwrap().1[0].path(Some(branch)), "Nodeira");
        assert!(!restarted.base[&vault].conflict);

        // Two valid offline habit lists (11 and 6) combine into 13 choices.
        // Leave the complete wire state for the Android HTTPS integration test.
        let (_, mut mine) = first.load()?.unwrap();
        let (_, mut theirs) = second.load()?.unwrap();
        let habits = "nodeira-habits";
        for (v, range) in [(&mut mine[2], 0..7), (&mut theirs[2], 7..9)] {
            v.page_plugins = Some(BTreeMap::from([(
                habits.into(),
                serde_json::from_slice(crate::extensions::HABITS)?,
            )]));
            let mut settings = json!({"checkboxes":{}});
            for n in range {
                settings["checkboxes"][format!("custom_{n}")] =
                    json!({"label":format!("Habit {n}"),"position":n,"removed":false});
            }
            v.plugin_settings.insert(habits.into(), settings);
        }
        first.save(0, &mine)?;
        second.save(0, &theirs)?;
        one.changed();
        restarted.changed();
        step(&mut one, &mut first)?;
        step(&mut restarted, &mut second)?;
        step(&mut restarted, &mut second)?;
        step(&mut one, &mut first)?;
        for store in [&mut first, &mut second] {
            let (_, current) = store.load()?.unwrap();
            assert_eq!(
                current[2].plugin_settings[habits]["checkboxes"]
                    .as_object()
                    .unwrap()
                    .len(),
                9
            );
        }
        Ok(())
    }
}
