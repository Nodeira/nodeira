//! Explorer launches have no shell wrapper. Resolve the credential once so
//! the client and profile always agree, even if another process pairs later.
use super::{Client, Device, Result};
use rfd::{FileDialog, MessageButtons, MessageDialog, MessageDialogResult};
use std::{env, fs, io::Write, path::Path};

pub(crate) enum Startup {
    Cancelled,
    Open(Option<Client>),
}

fn read_device(bytes: &[u8]) -> Result<Client> {
    let device: Device = serde_json::from_slice(bytes)?;
    let client = Client::new(device)?;
    if !client.url.starts_with("https://") {
        return Err("Choose a device file for an HTTPS server".into());
    }
    Ok(client)
}

fn save_device(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path.parent().ok_or("Missing settings directory")?;
    fs::create_dir_all(parent)?;
    let mut tmp = tempfile::NamedTempFile::new_in(parent)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(path)?;
    Ok(())
}

pub(crate) fn startup() -> Result<Startup> {
    let arg = env::args_os().nth(1);
    let pair = arg.as_deref() == Some(std::ffi::OsStr::new("--pair"));
    if arg.as_deref() == Some(std::ffi::OsStr::new("--local"))
        || env::var("NODEIRA_OFFLINE").as_deref() == Ok("1")
    {
        return Ok(Startup::Open(None));
    }
    if [
        "NODEIRA_PROFILE",
        "NODEIRA_DEVICE_FILE",
        "NODEIRA_SYNC_TOKEN",
    ]
    .iter()
    .any(|key| env::var_os(key).is_some())
    {
        if pair {
            return Err(
                "Close Nodeira and pair without custom profile or sync environment variables"
                    .into(),
            );
        }
        return Ok(Startup::Open(Client::configured()?));
    }
    let path = dirs::data_local_dir()
        .ok_or("Missing Windows application data directory")?
        .join("nodeira-notes")
        .join("nodeira-device.json");
    // A null selector means the user explicitly signed out. Do not silently
    // reactivate an old device file. Explicit --pair still works.
    if !pair && path.with_file_name("account.json").try_exists()? {
        return Ok(Startup::Open(None));
    }
    if !pair {
        return Ok(Startup::Open(if path.try_exists()? {
            Some(read_device(&fs::read(path)?)?)
        } else {
            None
        }));
    }
    let Some(source) = FileDialog::new()
        .set_title("Choose this PC's Nodeira device file")
        .add_filter("Nodeira device", &["json"])
        .pick_file()
    else {
        return Ok(Startup::Cancelled);
    };
    let bytes = fs::read(source)?;
    let client = read_device(&bytes)?;
    let root = crate::store::profile_for(true)?;
    // Refuse to change credentials while the paired profile is being edited.
    fs::create_dir_all(&root)?;
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(root.join("writer.lock"))?;
    lock.try_lock()
        .map_err(|_| "Close the paired Nodeira window before pairing again")?;
    if path.try_exists()? && read_device(&fs::read(&path)?)?.url != client.url {
        return Err("This Windows profile is already paired to another server".into());
    }
    if MessageDialog::new().set_title("Pair this PC with Nodeira")
        .set_description(format!("Use {} for the paired profile? This replaces any saved device key. Local-only notes stay separate.",client.url))
        .set_buttons(MessageButtons::YesNo).show() != MessageDialogResult::Yes {
        return Ok(Startup::Cancelled);
    }
    save_device(&path, &bytes)?;
    Ok(Startup::Open(Some(client)))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn windows_device_file_roundtrip() -> Result<()> {
        let tmp = tempfile::tempdir()?;
        let path = tmp.path().join("Nodeira Settings/device.json");
        for url in [
            "https://notes.example.org",
            "http://127.0.0.1",
            "https://example.org/wrong",
        ] {
            let bytes = serde_json::to_vec(&serde_json::json!({"url":url,"token":"a".repeat(48)}))?;
            if url == "https://notes.example.org" {
                save_device(&path, &bytes)?;
                assert_eq!(read_device(&fs::read(&path)?)?.url, url);
            } else {
                assert!(read_device(&bytes).is_err());
            }
        }
        assert!(read_device(b"{}").is_err());
        Ok(())
    }
}
