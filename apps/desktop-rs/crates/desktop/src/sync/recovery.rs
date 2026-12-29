//! Pull into a new profile with no inherited cursor, pending batch or credentials.
mod phone;
use super::*;
use crate::portable;
use rusqlite::{Connection, OpenFlags};
use std::{io::Read, path::PathBuf};

pub(crate) fn command() -> Result<()> {
    let args = std::env::args_os().skip(2).collect::<Vec<_>>();
    let [source, old, new, parent] = args.as_slice() else {
        return Err("Expected --recover-profile SOURCE OLD_UUID NEW_UUID OUTPUT_DIRECTORY".into());
    };
    let id = |raw: &std::ffi::OsStr| {
        raw.to_str()
            .ok_or("Invalid UUID")?
            .parse::<Uuid>()
            .map_err(|_| "Invalid UUID")
    };
    let client = Client::configured()?.ok_or("Supply fresh recovery credentials")?;
    let path = recover(
        &client,
        Path::new(source),
        id(old)?,
        id(new)?,
        Path::new(parent),
    )?;
    println!("{}", path.display());
    Ok(())
}

fn recover(client: &Client, source: &Path, old: Uuid, new: Uuid, parent: &Path) -> Result<PathBuf> {
    let source = source.canonicalize()?;
    let parent = parent.canonicalize()?;
    if old == new || parent.starts_with(&source) {
        return Err("Use a new server identity and an output directory outside the source".into());
    }
    let extracted;
    let lock;
    let (source, cursor, idx, vaults) = if source.is_file() {
        extracted = tempfile::Builder::new()
            .prefix(".phone-")
            .tempdir_in(&parent)?;
        let (cursor, vaults) = phone::read(&source, old, extracted.path())?;
        (extracted.path().to_owned(), cursor, 0, vaults)
    } else {
        lock = portable::open(&source.join("writer.lock"))?;
        lock.try_lock()
            .map_err(|_| "Close the source profile before recovery")?;
        let db = Connection::open_with_flags(
            source.join("workspace.sqlite3"),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
        )?;
        let version: i64 = db.query_row("PRAGMA user_version", [], |r| r.get(0))?;
        if version != 3 {
            return Err("Expected a current desktop profile".into());
        }
        let (server, cursor): (String, i64) =
            db.query_row("SELECT server,cursor FROM page_feed WHERE id=1", [], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })?;
        if server != old.to_string() {
            return Err("Source profile belongs to another feed".into());
        }
        let (idx, vaults) = Store::read(&db)?.ok_or("Missing workspace")?;
        (source, cursor, idx, vaults)
    };
    let stage = tempfile::Builder::new()
        .prefix(".recovering-")
        .tempdir_in(&parent)?;
    let mut store = Store::open(stage.path().to_owned())?;
    store.save(idx, &vaults)?;
    // Send no local data. Download remote assets first, so a local file cannot
    // mask different bytes under the same immutable attachment ID.
    let reply = client.exchange(
        &store.root,
        Request {
            server: new.to_string(),
            ..Default::default()
        },
    )?;
    let files = store.root.join("files");
    let mut incoming = BTreeMap::new();
    for c in &reply.remote.changes {
        incoming.insert(c.id, c);
    }
    let mut local_only = Vec::new();
    for c in records(&vaults) {
        match incoming.get(&c.id) {
            Some(other) if other.data["vault"] != c.data["vault"] || other.file() != c.file() => {
                return Err(format!("Record identity mismatch for {}", c.id).into());
            }
            None => local_only.push(c.id),
            _ => {}
        }
        if c.file() {
            let file = c.id.to_string();
            let dest = files.join(&file);
            let src = source.join("files").join(file);
            if dest.try_exists()? && !src.try_exists()? {
                continue;
            }
            if !src.try_exists()? {
                return Err(
                    format!("Missing original attachment {} on both replicas", c.id).into(),
                );
            }
            let mut input = portable::open(&src)?.take(MAX_FILE + 1);
            if dest.try_exists()? {
                let mut data = vec![];
                input.read_to_end(&mut data)?;
                if data != fs::read(dest)? {
                    return Err(format!("Attachment bytes differ for {}", c.id).into());
                }
            } else {
                let mut output = fs::File::create_new(dest)?;
                if std::io::copy(&mut input, &mut output)? > MAX_FILE {
                    return Err("Oversized attachment".into());
                }
                output.sync_all()?;
            }
        }
    }
    portable::flush(&files)?;
    let mut sync = Sync::open(&store, false, client.clone())?;
    // No common base is assumed. Each different item requires review even if it
    // had been acknowledged on the lost server after the last backup.
    sync.accept(&mut store, reply)?;
    let review = sync
        .base
        .iter()
        .filter_map(|(id, b)| b.conflict.then_some(id))
        .collect::<Vec<_>>();
    let comparisons = store.root.join("review");
    fs::create_dir(&comparisons)?;
    for c in records(&vaults) {
        if let Some(base) = sync.base.get(&c.id).filter(|b| b.conflict) {
            let mut file = fs::File::create_new(comparisons.join(format!("{}.json", c.id)))?;
            serde_json::to_writer_pretty(
                &mut file,
                &json!({"local":c.data,"server":base.data,"revision":base.rev}),
            )?;
            file.sync_all()?;
        }
    }
    portable::flush(&comparisons)?;
    let mut report = fs::File::create_new(store.root.join("recovery-report.json"))?;
    serde_json::to_writer_pretty(
        &mut report,
        &json!({"oldServer":old,"oldCursor":cursor,
        "newServer":new,"newCursor":sync.cursor,"localOnly":local_only,"review":review}),
    )?;
    report.sync_all()?;
    drop(report);
    drop(store);
    portable::flush(stage.path())?;
    eprintln!(
        "{} records need review. {} local-only records will upload when paired.",
        review.len(),
        local_only.len()
    );
    let path = parent.join(format!("recovered-{}", Uuid::new_v4()));
    fs::rename(stage.path(), &path)?;
    portable::flush(&parent)?;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nodeira_document::Command;

    fn step(sync: &mut Sync, store: &mut Store) -> Result<()> {
        let request = sync.prepare(store)?;
        let reply = sync.client.exchange(&store.root, request)?;
        sync.accept(store, reply)?;
        Ok(())
    }

    #[test]
    #[ignore = "Run via ops/test-disaster.sh with disposable PostgreSQL and test profiles"]
    fn disaster() -> Result<()> {
        let root = PathBuf::from(std::env::var("NODEIRA_RECOVERY_TEST_ROOT")?);
        let phase = std::env::var("NODEIRA_RECOVERY_PHASE")?;
        let client = Client::configured()?.ok_or("Missing test client")?;
        assert!(client.url.starts_with("http://127.0.0.1:"));
        let mut store = Store::open(root.join("source"))?;
        if phase == "seed" {
            let mut vault = Vault::empty("Recovery".into());
            vault.create_page("Before".into())?;
            vault.create_page("Prefer backup".into())?;
            let file = root.join("original.md");
            fs::write(&file, b"# Original\r\n")?;
            crate::files::import(&store.root, &mut vault, &file)?;
            store.save(0, &[vault])?;
            let mut sync = Sync::open(&store, false, client)?;
            step(&mut sync, &mut store)?;
            step(&mut sync, &mut store)?;
            assert_eq!(sync.cursor, 4);
            return Ok(());
        }
        let mut sync = Sync::open(&store, false, client.clone())?;
        let (_, mut all) = store.load()?.unwrap();
        let vault = &mut all[0];
        let note = vault.entries[0].page().id;
        let other = vault.entries[1].page().id;
        if phase == "draft" {
            vault.create_page("After backup".into())?;
            store.save(0, &all)?;
            step(&mut sync, &mut store)?;
            assert_eq!(sync.cursor, 5);
            let v = &mut all[0];
            v.entries[0]
                .editor
                .apply([Command::SetTitle("In flight".into())], None)?;
            v.entries[1]
                .editor
                .apply([Command::SetTitle("Alternate".into())], None)?;
            v.destination = Some(v.add_folder(None, "Offline".into()));
            v.create_page("Unsent".into())?;
            let file = root.join("draft.bin");
            fs::write(&file, b"offline\0attachment")?;
            crate::files::import(&store.root, v, &file)?;
            store.save(0, &all)?;
            sync.changed();
            assert!(!sync.prepare(&store)?.changes.is_empty());
            all[0].entries[0]
                .editor
                .apply([Command::SetTitle("Latest draft".into())], None)?;
            store.save(0, &all)?;
            return Ok(());
        }
        if phase == "phone" {
            // Reconcile the phone after publishing the recovered desktop. Keep
            // its newer folder tree but choose the phone's text for this page.
            let mut phone = Store::open(PathBuf::from(std::env::var("NODEIRA_RECOVERY_PATH")?))?;
            let mut mobile = Sync::open(&phone, false, client.clone())?;
            assert_eq!(
                mobile.base[&note].data["entry"]["editor"]["title"],
                "Latest draft"
            );
            mobile.resolve(&mut phone, vault.id, true)?;
            mobile.resolve(&mut phone, note, false)?;
            step(&mut mobile, &mut phone)?;
            step(&mut mobile, &mut phone)?;
            assert!(!mobile.dirty && !mobile.base.values().any(|b| b.conflict));
            let mut clean = Store::open(root.join("after-phone"))?;
            clean.save(0, &[Vault::empty("Empty".into())])?;
            let mut replica = Sync::open(&clean, true, client)?;
            step(&mut replica, &mut clean)?;
            let (_, result) = clean.load()?.unwrap();
            assert_eq!(result[0].entries.len(), 7);
            assert_eq!(json!(result[0].folders), json!(vault.folders));
            assert_eq!(result[0].get(note).unwrap().name(), "Phone draft");
            let file = result[0]
                .entries
                .iter()
                .find(|e| e.name() == "offline.md")
                .unwrap();
            assert_eq!(
                fs::read(crate::files::path(&clean.root, file.page().id))?,
                b"Phone only\r\n"
            );
            return Ok(());
        }
        assert_eq!(phase, "verify");
        let request = sync.prepare(&store)?;
        assert_eq!(request.after, 5);
        assert!(
            request
                .changes
                .iter()
                .any(|c| c.data["entry"]["editor"]["title"] == "In flight")
        );
        assert_eq!(vault.get(note).unwrap().name(), "Latest draft");
        assert!(client.exchange(&store.root, request).is_err());
        // A different feed may already have passed the old cursor. Even when
        // the cursor is in range, refuse to upload an old pending attachment.
        let mut stale = Request {
            server: sync.server.clone(),
            ..Default::default()
        };
        stale.changes.push(
            records(std::slice::from_ref(vault))
                .find(|c| c.data["entry"]["editor"]["title"] == "draft.bin")
                .unwrap(),
        );
        let id = stale.changes[0].id;
        assert!(client.exchange(&store.root, stale).is_err());
        assert!(matches!(
            client
                .agent
                .get(format!("{}/v3/assets/{id}", client.url))
                .header("Authorization", &client.auth)
                .call(),
            Err(ureq::Error::StatusCode(404))
        ));
        let mut recovered = Store::open(PathBuf::from(std::env::var("NODEIRA_RECOVERY_PATH")?))?;
        let mut fresh = Sync::open(&recovered, false, client.clone())?;
        assert_ne!(sync.server, fresh.server);
        assert_eq!(fresh.cursor, 4);
        assert_eq!(fresh.base.values().filter(|b| b.conflict).count(), 3);
        assert_eq!(fresh.base[&note].data["entry"]["editor"]["title"], "Before");
        assert_eq!(
            recovered.load()?.unwrap().1[0].get(note).unwrap().name(),
            "Latest draft"
        );
        let pending: Option<Vec<u8>> =
            recovered
                .db
                .query_row("SELECT pending FROM page_feed", [], |r| r.get(0))?;
        assert!(pending.is_none());
        // While the folder conflict is outstanding, only the page at root
        // can upload. The new folder and its children must wait for review.
        let queued = fresh.prepare(&recovered)?;
        assert_eq!(queued.changes.len(), 1);
        assert_eq!(
            queued.changes[0].data["entry"]["editor"]["title"],
            "After backup"
        );
        step(&mut fresh, &mut recovered)?;
        fresh.resolve(&mut recovered, vault.id, false)?;
        fresh.resolve(&mut recovered, note, false)?;
        fresh.resolve(&mut recovered, other, true)?;
        step(&mut fresh, &mut recovered)?;
        step(&mut fresh, &mut recovered)?;
        assert!(!fresh.dirty);
        assert!(!fresh.base.values().any(|b| b.conflict));
        let mut peer = Store::open(root.join("clean"))?;
        peer.save(0, &[Vault::empty("Empty".into())])?;
        let mut third = Sync::open(&peer, true, client)?;
        step(&mut third, &mut peer)?;
        let (_, verified) = peer.load()?.unwrap();
        let result = &verified[0];
        assert_eq!(result.entries.len(), 6);
        assert_eq!(result.get(note).unwrap().name(), "Latest draft");
        assert_eq!(result.get(other).unwrap().name(), "Prefer backup");
        for e in &vault.entries[2..] {
            let id = e.page().id;
            let remote = result.get(id).unwrap();
            assert_eq!(remote.folder, e.folder);
            assert_eq!(remote.page(), e.page());
            if e.file.is_some() {
                assert_eq!(
                    fs::read(crate::files::path(&peer.root, id))?,
                    fs::read(crate::files::path(&store.root, id))?
                );
            }
        }
        Ok(())
    }
}
