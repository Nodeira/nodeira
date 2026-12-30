//! A snapshot contains only vault data. All payload paths are generated from typed IDs.
use crate::{
    Desktop,
    store::Store,
    workspace::{Entry, Vault},
};
use nodeira_document::Uuid;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
const MAX_INDEX: u64 = 32 << 20;
const MAX_ENTRY: u64 = 8 << 20;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Manifest {
    version: u32,
    vault_sha256: String,
    pages: Vec<Record>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    id: Uuid,
    page_sha256: String,
    asset_sha256: Option<String>,
}

pub(super) fn open(path: &Path) -> Result<File> {
    if !path.symlink_metadata()?.is_file() {
        return Err("Expected a regular snapshot file".into());
    }
    let mut options = File::options();
    options.read(true);
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(rustix::fs::OFlags::NOFOLLOW.bits() as i32);
    }
    Ok(options.open(path)?)
}

fn write_json(path: &Path, data: &impl Serialize, limit: u64) -> Result<String> {
    let bytes = serde_json::to_vec(data)?;
    if bytes.len() as u64 > limit {
        return Err("Snapshot record exceeds the portable format limit".into());
    }
    let mut file = File::create_new(path)?;
    file.write_all(&bytes)?;
    file.sync_all()?;
    Ok(format!("{:x}", Sha256::digest(&bytes)))
}
fn read_json<T: serde::de::DeserializeOwned + Serialize>(
    path: &Path,
    hash: &str,
    limit: u64,
) -> Result<T> {
    let mut bytes = Vec::new();
    open(path)?.take(limit + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > limit {
        return Err("Oversized snapshot record".into());
    }
    if format!("{:x}", Sha256::digest(&bytes)) != hash {
        return Err("Snapshot checksum mismatch".into());
    }
    let value: T = serde_json::from_slice(&bytes)?;
    // Reject fields a newer writer introduced if this reader would silently drop them.
    if serde_json::to_value(&value)? != serde_json::from_slice::<serde_json::Value>(&bytes)? {
        return Err("Snapshot contains unsupported metadata".into());
    }
    Ok(value)
}

fn transfer(from: &Path, to: &mut File) -> Result<String> {
    let mut input = open(from)?;
    let mut hash = Sha256::new();
    let mut buf = vec![0; 128 * 1024];
    loop {
        let n = input.read(&mut buf)?;
        if n == 0 {
            break;
        }
        to.write_all(&buf[..n])?;
        hash.update(&buf[..n]);
    }
    to.sync_all()?;
    Ok(format!("{:x}", hash.finalize()))
}

pub(super) fn flush(dir: &Path) -> Result<()> {
    #[cfg(unix)]
    File::open(dir)?.sync_all()?;
    #[cfg(not(unix))]
    let _ = dir;
    Ok(())
}

fn export(root: &Path, v: &Vault, parent: &Path) -> Result<PathBuf> {
    Store::validate(0, std::slice::from_ref(v))?;
    let parent = parent.canonicalize()?;
    if parent.starts_with(root) {
        return Err("Choose a directory outside this profile".into());
    }
    let stage = tempfile::Builder::new()
        .prefix(".nodeira-export-")
        .tempdir_in(&parent)?;
    let dir = stage.path();
    let mut manifest = Manifest {
        version: 1,
        vault_sha256: write_json(&dir.join("vault.json"), &v.header(), MAX_INDEX)?,
        pages: vec![],
    };
    for entry in &v.entries {
        let id = entry.page().id;
        let page_sha256 = write_json(&dir.join(format!("{id}.json")), entry, MAX_ENTRY)?;
        let asset_sha256 = if entry.file.is_some() {
            let mut output = File::create_new(dir.join(format!("{id}.asset")))?;
            Some(
                transfer(&root.join("files").join(id.to_string()), &mut output)
                    .map_err(|e| format!("Cannot export attachment for {} · {e}", entry.name()))?,
            )
        } else {
            None
        };
        manifest.pages.push(Record {
            id,
            page_sha256,
            asset_sha256,
        });
    }
    let digest = write_json(&dir.join("manifest.json"), &manifest, MAX_INDEX)?;
    let mut seal = File::create_new(dir.join("manifest.sha256"))?;
    seal.write_all(digest.as_bytes())?;
    seal.sync_all()?;
    // Windows refuses to move a directory containing an open file.
    drop(seal);
    flush(dir)?;
    let dest = parent.join(format!("nodeira-{}", Uuid::new_v4()));
    fs::rename(dir, &dest)?;
    flush(&parent)?;
    Ok(dest)
}

fn offline(store: &Store) -> Result<()> {
    if store.db.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name IN ('page_feed','sync_base'))",
        [],
        |r| r.get::<_, bool>(0),
    )? {
        return Err("Restore in a separate offline profile to protect synced data".into());
    }
    Ok(())
}

fn restore(store: &mut Store, vaults: &mut Vec<Vault>, dir: &Path) -> Result<usize> {
    offline(store)?;
    let mut digest = String::new();
    open(&dir.join("manifest.sha256"))?
        .take(65)
        .read_to_string(&mut digest)?;
    let manifest: Manifest = read_json(&dir.join("manifest.json"), &digest, MAX_INDEX)?;
    if manifest.version != 1 {
        return Err("Unsupported snapshot version".into());
    }
    let mut vault: Vault = read_json(&dir.join("vault.json"), &manifest.vault_sha256, MAX_INDEX)?;
    if !vault.entries.is_empty() {
        return Err("Unexpected embedded pages".into());
    }
    for record in &manifest.pages {
        let entry: Entry = read_json(
            &dir.join(format!("{}.json", record.id)),
            &record.page_sha256,
            MAX_ENTRY,
        )?;
        if entry.page().id != record.id || entry.file.is_some() != record.asset_sha256.is_some() {
            return Err("Manifest does not match page or attachment".into());
        }
        vault.entries.push(entry);
    }
    let index = vaults.len();
    vaults.push(vault);
    let mut installed = vec![];
    let files = store.root.join("files");
    let result = (|| -> Result<()> {
        Store::validate(index, vaults)?;
        for record in &manifest.pages {
            let Some(expected) = &record.asset_sha256 else {
                continue;
            };
            let source = dir.join(format!("{}.asset", record.id));
            let mut temp = NamedTempFile::new_in(&files)?;
            if transfer(&source, temp.as_file_mut())? != *expected {
                return Err("Attachment checksum mismatch".into());
            }
            let dest = files.join(record.id.to_string());
            // An interrupted restore can leave a complete file before the SQLite commit.
            if dest.try_exists()? {
                let mut hash = Sha256::new();
                std::io::copy(&mut open(&dest)?, &mut hash)?;
                if format!("{:x}", hash.finalize()) != *expected {
                    return Err("Existing attachment differs from snapshot".into());
                }
                continue;
            }
            temp.persist_noclobber(&dest)?;
            installed.push(dest);
        }
        flush(&files)?;
        let tx = store.db.transaction()?;
        tx.execute_batch("CREATE TABLE IF NOT EXISTS offline_restores(vault TEXT PRIMARY KEY)")?;
        tx.execute(
            "INSERT INTO offline_restores VALUES(?)",
            [vaults[index].id.to_string()],
        )?;
        let cache = Store::write(&tx, &store.cache, false, index, vaults)?;
        tx.commit()?;
        store.cache = cache;
        Ok(())
    })();
    if let Err(err) = result {
        vaults.pop();
        for path in installed {
            let _ = fs::remove_file(path);
        }
        return Err(err);
    }
    Ok(index)
}

/// Noninteractive, single-writer access for local backups and recovery drills.
pub(super) fn command() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let mode = args.next().ok_or("Missing operation")?;
    let dir = PathBuf::from(args.next().ok_or("Supply a directory")?);
    if args.next().is_some() {
        return Err("Expected exactly one directory".into());
    }
    let profile =
        PathBuf::from(std::env::var_os("NODEIRA_PROFILE").ok_or("Set NODEIRA_PROFILE explicitly")?);
    if !profile.is_absolute() {
        return Err("Use an absolute profile path".into());
    }
    if mode == "--restore-vault" {
        if std::env::var_os("NODEIRA_DEVICE_FILE").is_some()
            || std::env::var_os("NODEIRA_SYNC_TOKEN").is_some()
        {
            return Err("Restore without sync credentials".into());
        }
    } else if !profile.join("workspace.sqlite3").is_file() {
        return Err("Missing source database".into());
    }
    let mut store = Store::open(profile)?;
    let (index, mut vaults) = store.load()?.unwrap_or_default();
    if mode == "--export-vault" {
        let v = vaults.get(index).ok_or("No active vault")?;
        println!("{}", export(&store.root, v, &dir)?.display());
    } else {
        let i = restore(&mut store, &mut vaults, &dir)?;
        println!(
            "Restored {} pages in vault {}",
            vaults[i].entries.len(),
            vaults[i].id
        );
    }
    Ok(())
}

impl Desktop {
    pub(super) fn portable_vault(&mut self, import: bool) {
        let Some(store) = &mut self.store else { return };
        let v = &self.vaults[self.active];
        let title = if import {
            "Restore portable vault"
        } else {
            "Export portable vault"
        };
        let description = if import {
            if self.sync.is_some() || offline(store).is_err() {
                self.error =
                    Some("Restore in a separate offline profile to protect synced data".into());
                return;
            }
            "Select a trusted snapshot folder containing manifest.json. Existing vaults stay in place. This profile will remain offline to protect the restored IDs.".to_string()
        } else {
            format!(
                "Export {} including {} pages, Trash, plugin settings and original attachments to a new unencrypted folder. Select a private destination. History and credentials are excluded.",
                v.name,
                v.entries.len()
            )
        };
        if rfd::MessageDialog::new()
            .set_title(title)
            .set_description(description)
            .set_buttons(rfd::MessageButtons::OkCancel)
            .show()
            != rfd::MessageDialogResult::Ok
        {
            return;
        }
        let Some(dir) = rfd::FileDialog::new().set_title(title).pick_folder() else {
            return;
        };
        let result = if import {
            restore(store, &mut self.vaults, &dir).map(|i| {
                self.switch(i);
                format!(
                    "Restored {} pages into {}",
                    self.vaults[i].entries.len(),
                    self.vaults[i].name
                )
            })
        } else {
            export(&store.root, v, &dir).map(|dest| format!("Saved to {}", dest.display()))
        };
        let dialog = rfd::MessageDialog::new().set_title(title);
        match result {
            Ok(msg) => {
                self.error = None;
                dialog.set_description(msg).show();
            }
            Err(e) => {
                dialog
                    .set_level(rfd::MessageLevel::Error)
                    .set_description(e.to_string())
                    .show();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::files;
    use serde_json::json;

    fn sample(parent: &Path) -> Result<(Vault, PathBuf)> {
        let mut store = Store::open(parent.join("source"))?;
        let mut v = Vault::empty("Daily 🌲".into());
        let folder = v.add_folder(None, "Work".into());
        let child = v.add_folder(Some(folder), "Client".into());
        v.destination = Some(child);
        v.plugin_settings
            .insert("journal".into(), json!({"moods":["Okay","Great"]}));
        v.disabled.insert("habits".into());
        let note = v.add(Some(child), serde_json::from_slice(crate::CHECKLIST)?)?;
        v.open(note);
        for (name, data) in [
            ("log.md", b"hello\r\n".as_slice()),
            ("photo.bin", &[0, 255, 5]),
        ] {
            let path = parent.join(name);
            fs::write(&path, data)?;
            files::import(&store.root, &mut v, &path)?;
        }
        v.entries[1].trashed = Some(true);
        v.close_hidden();
        store.save(0, std::slice::from_ref(&v))?;
        let (_, mut vaults) = store.load()?.unwrap();
        let v = vaults.pop().unwrap();
        let path = export(&store.root, &v, parent)?;
        Ok((v, path))
    }

    #[test]
    fn clean_profile_round_trip_and_duplicate_rejection() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let (v, dir) = sample(tmp.path())?;
        let path = tmp.path().join("clean");
        let mut store = Store::open(path.clone())?;
        let mut vaults = vec![];
        assert_eq!(restore(&mut store, &mut vaults, &dir)?, 0);
        assert!(restore(&mut store, &mut vaults, &dir).is_err());
        assert_eq!(vaults.len(), 1);
        drop(store);
        let mut store = Store::open(path)?;
        let (active, vaults) = store.load()?.unwrap();
        assert_eq!(active, 0);
        assert_eq!(serde_json::to_value(&vaults[0])?, serde_json::to_value(&v)?);
        assert!(
            store
                .matching("coffee")
                .unwrap()
                .contains(&v.entries[0].page().id)
        );
        for entry in &v.entries[1..] {
            let name = &entry.file.as_ref().unwrap().name;
            assert_eq!(
                fs::read(store.root.join("files").join(entry.page().id.to_string()))?,
                fs::read(tmp.path().join(name))?
            );
        }
        Ok(())
    }

    #[test]
    fn corrupt_snapshot_and_failed_commit_preserve_other_vaults() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let (v, dir) = sample(tmp.path())?;
        let mut store = Store::open(tmp.path().join("clean"))?;
        let mut vaults = vec![Vault::empty("Existing".into())];
        store.save(0, &vaults)?;
        let files = store.root.join("files");
        for name in [
            "manifest.json".into(),
            "vault.json".into(),
            format!("{}.json", v.entries[0].page().id),
            format!("{}.asset", v.entries[2].page().id),
        ] {
            let target = dir.join(name);
            let bytes = fs::read(&target)?;
            fs::write(&target, b"changed")?;
            assert!(restore(&mut store, &mut vaults, &dir).is_err());
            assert_eq!(vaults.len(), 1);
            assert_eq!(fs::read_dir(&files)?.count(), 0);
            fs::write(target, bytes)?;
        }
        store.db.execute_batch("CREATE TRIGGER fail BEFORE INSERT ON local_pages BEGIN SELECT RAISE(ABORT,'disk full'); END;")?;
        assert!(restore(&mut store, &mut vaults, &dir).is_err());
        assert_eq!(fs::read_dir(&files)?.count(), 0);
        assert_eq!(store.load()?.unwrap().1.len(), 1);
        store.db.execute_batch("DROP TRIGGER fail")?;
        let orphan = files.join(v.entries[1].page().id.to_string());
        fs::write(&orphan, b"unrelated")?;
        assert!(restore(&mut store, &mut vaults, &dir).is_err());
        assert_eq!(fs::read(&orphan)?, b"unrelated");
        fs::write(&orphan, b"hello\r\n")?;
        assert_eq!(restore(&mut store, &mut vaults, &dir)?, 1);
        assert_eq!(store.load()?.unwrap().1.len(), 2);
        Ok(())
    }

    #[test]
    fn paired_profiles_and_incomplete_exports_are_rejected() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let (v, dir) = sample(tmp.path())?;
        let mut store = Store::open(tmp.path().join("paired"))?;
        store
            .db
            .execute_batch("CREATE TABLE page_feed(id INTEGER)")?;
        assert!(restore(&mut store, &mut vec![], &dir).is_err());
        let output = tmp.path().join("exports");
        fs::create_dir(&output)?;
        assert!(export(&store.root, &v, &output).is_err());
        assert_eq!(fs::read_dir(output)?.count(), 0);
        #[cfg(unix)]
        {
            let asset = dir.join(format!("{}.asset", v.entries[2].page().id));
            fs::remove_file(&asset)?;
            std::os::unix::fs::symlink(tmp.path().join("photo.bin"), asset)?;
            let mut clean = Store::open(tmp.path().join("clean"))?;
            assert!(restore(&mut clean, &mut vec![], &dir).is_err());
            assert!(clean.load()?.is_none());
        }
        Ok(())
    }
}
