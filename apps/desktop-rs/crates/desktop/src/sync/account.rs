//! Passwords are used once over HTTPS. Only a revocable device session
//! is saved here. The feed UUID selects an independent on-disk replica.
use super::{Client, Device, Result};
use crate::{Desktop, egui};
use serde::{Deserialize, Serialize};
use std::{env, fs, io::Write, path::PathBuf, sync::mpsc, time::Duration};

#[derive(Deserialize, Serialize)]
pub(crate) struct Account {
    url: String,
    token: String,
    server: nodeira_document::Uuid,
}
fn directory() -> Result<PathBuf> {
    Ok(dirs::data_local_dir()
        .ok_or("No local data directory")?
        .join("nodeira-notes"))
}
fn session_path() -> Result<PathBuf> {
    Ok(directory()?.join("account.json"))
}
impl Account {
    pub(crate) fn origin(&self) -> &str {
        &self.url
    }
    pub(crate) fn load() -> Result<Option<Self>> {
        if env::var_os("NODEIRA_OFFLINE").as_deref() == Some(std::ffi::OsStr::new("1"))
            || env::args_os().any(|a| a == "--local" || a == "--pair")
            || [
                "NODEIRA_PROFILE",
                "NODEIRA_DEVICE_FILE",
                "NODEIRA_SYNC_TOKEN",
                "NODEIRA_DEMO",
            ]
            .iter()
            .any(|n| env::var_os(n).is_some())
        {
            return Ok(None);
        }
        let path = session_path()?;
        if !path.try_exists()? {
            return Ok(None);
        }
        Ok(serde_json::from_slice(&fs::read(path)?)?)
    }
    pub(crate) fn profile(&self) -> Result<PathBuf> {
        use sha2::Digest;
        Ok(directory()?.join("accounts").join(
            &format!(
                "{:x}",
                sha2::Sha256::digest(format!("{}\n{}", self.url, self.server))
            )[..32],
        ))
    }
    pub(crate) fn client(&self) -> Result<Client> {
        validate(&self.url)?;
        Client::new(Device {
            url: self.url.clone(),
            token: self.token.clone(),
            ca: None,
        })
    }
    fn save(session: Option<&Self>) -> Result<()> {
        let root = directory()?;
        fs::create_dir_all(&root)?;
        let mut tmp = tempfile::NamedTempFile::new_in(root)?;
        tmp.write_all(&serde_json::to_vec(&session)?)?;
        tmp.as_file().sync_all()?;
        tmp.persist(session_path()?)?;
        Ok(())
    }
}
fn validate(origin: &str) -> Result<()> {
    let uri = origin.parse::<ureq::http::Uri>()?;
    if uri.scheme_str() != Some("https")
        || uri
            .authority()
            .is_none_or(|a| a.as_str().contains('@') || format!("https://{a}") != origin)
        || uri.host().is_none()
    {
        return Err("Enter the HTTPS server address without a path".into());
    }
    Ok(())
}
type LoginResult = std::result::Result<Account, String>;

fn sign_in(origin: &str, username: &str, password: &str) -> LoginResult {
    validate(origin).map_err(|_| "Enter the HTTPS server address without a path.")?;
    let agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .proxy(None)
        .timeout_global(Some(Duration::from_secs(20)))
        .build()
        .new_agent();
    authenticate(origin, &agent, username, password)
}

fn authenticate(origin: &str, agent: &ureq::Agent, username: &str, password: &str) -> LoginResult {
    let body = serde_json::to_vec(&serde_json::json!({
        "device":"Desktop", "username":username.trim(), "password":password
    }))
    .map_err(|_| "Could not prepare sign-in.")?;
    let mut response = agent
        .post(format!("{origin}/v3/auth/native"))
        .header("Content-Type", "application/json")
        .send(body.as_slice())
        .map_err(|error| match error {
            ureq::Error::StatusCode(401) => "Check your username and password.",
            ureq::Error::StatusCode(429) => "Too many attempts. Try again in a minute.",
            ureq::Error::StatusCode(404) => "This server needs an update for direct sign-in.",
            _ => "Sign-in failed. Check your connection and HTTPS server address.",
        })?;
    if response.status() != 200 {
        return Err("Unexpected sign-in response.".into());
    }
    let bytes = response
        .body_mut()
        .with_config()
        .limit(2048)
        .read_to_vec()
        .map_err(|_| "Invalid sign-in response.")?;
    #[derive(Deserialize)]
    struct Session {
        token: String,
        server: nodeira_document::Uuid,
    }
    let session: Session =
        serde_json::from_slice(&bytes).map_err(|_| "Invalid sign-in response.")?;
    let account = Account {
        url: origin.into(),
        token: session.token,
        server: session.server,
    };
    account.client().map_err(|_| "Invalid session.")?;
    Ok(account)
}
#[derive(Default)]
pub(crate) struct Login {
    pub(crate) open: bool,
    pub(crate) active: bool,
    pub(crate) origin: String,
    username: String,
    password: String,
    error: String,
    pending: Option<mpsc::Receiver<LoginResult>>,
}

fn revoke(client: Client) {
    std::thread::spawn(move || {
        let _ = client
            .agent
            .post(format!("{}/v3/auth/logout", client.url))
            .header("Content-Type", "application/json")
            .header("Authorization", &client.auth)
            .send("{}");
    });
}

impl Desktop {
    fn sign_out(&mut self, ctx: &egui::Context) -> Result<()> {
        let current = self.store.as_mut().ok_or("Storage unavailable")?;
        current.save(self.active, &self.vaults)?;
        let old = self.sync.as_ref().ok_or("Missing account")?.client.clone();
        let mut next = Self::open_profile(ctx, crate::store::profile_for(false)?, None, false)?;
        Account::save(None)?;
        revoke(old);
        next.login.origin = self.login.origin.clone();
        *self = next;
        Ok(())
    }

    fn switch_account(&mut self, ctx: &egui::Context, account: Account) -> Result<()> {
        let old = self
            .sync
            .as_ref()
            .filter(|_| self.login.active)
            .map(|s| s.client.clone());
        let root = account.profile()?;
        let client = account.client()?;
        let current = self.store.as_mut().ok_or("Storage unavailable")?;
        current.save(self.active, &self.vaults)?;
        if root.try_exists()? && current.root == root.canonicalize()? {
            let sync = self.sync.as_mut().ok_or("Missing account profile")?;
            Account::save(Some(&account))?;
            sync.client = client;
            sync.due = std::time::Instant::now();
            self.login.open = false;
        } else {
            let mut next = Self::open_profile(ctx, root, Some(client), false)?;
            Account::save(Some(&account))?;
            next.login.active = true;
            next.login.origin = account.url;
            *self = next;
        }
        if let Some(client) = old {
            revoke(client);
        }
        Ok(())
    }

    pub(crate) fn account_dialog(&mut self, ctx: &egui::Context) {
        if !self.login.open {
            return;
        }
        let mut ready = None;
        let mut logout = false;
        let sync = self.sync.as_mut();
        let login = &mut self.login;
        if let Some(rx) = &login.pending {
            ctx.request_repaint_after(Duration::from_millis(150));
            match rx.try_recv() {
                Ok(result) => {
                    login.pending = None;
                    match result {
                        Ok(account) => ready = Some(account),
                        Err(e) => login.error = e,
                    }
                }
                Err(mpsc::TryRecvError::Disconnected) => {
                    login.pending = None;
                    login.error = "Sign-in interrupted. Try again.".into();
                }
                Err(mpsc::TryRecvError::Empty) => {}
            }
        }
        let response = egui::Modal::new(egui::Id::unique("account")).show(ctx, |ui| {
            ui.set_width(370.);
            ui.heading(if login.active {
                "Account"
            } else {
                "Sign in to Nodeira"
            });
            if let Some(sync)=sync && login.pending.is_none() {
                self.services.settings(ui,sync);
if self.services.admin && ui.button("Download database backup…").clicked() && sync.download.begin_backup(){login.open=false;}
                ui.label("Download all synced vaults, notes, files and history as a private ZIP. Sync pending edits first.");
                if ui.button("Export everything…").clicked() && sync.download.export(ctx,&sync.client) {
                    login.open=false;
                }
                ui.separator();
            }
            if login.active {
                ui.label("Pending edits stay on this PC. Sign back in to resume syncing.");
                if login.pending.is_none() {
                    if ui.button("Sign out on this PC").clicked() {
                        logout = true;
                    }
                    ui.label("Offline? Revoke this session from the web app when connected.");
                    ui.separator();
                    ui.strong("Switch account");
                }
            }
            ui.label("Server address");
            ui.add_enabled(
                login.pending.is_none(),
                egui::TextEdit::singleline(&mut login.origin)
                    .hint_text("https://notes.example.org"),
            );
            let enabled = login.pending.is_none() && ready.is_none();
            ui.label("Username");
            ui.add_enabled(
                enabled,
                egui::TextEdit::singleline(&mut login.username).desired_width(f32::INFINITY),
            );
            ui.label("Password");
            let field = ui.add_enabled(
                enabled,
                egui::TextEdit::singleline(&mut login.password)
                    .password(true)
                    .desired_width(f32::INFINITY),
            );
            let enter = field.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter));
            if !login.error.is_empty() {
                ui.colored_label(egui::Color32::LIGHT_RED, &login.error);
            }
            if enabled {
                let complete = !login.origin.trim().is_empty()
                    && !login.username.trim().is_empty()
                    && !login.password.is_empty();
                if ui
                    .add_enabled(complete, egui::Button::new("Sign in"))
                    .clicked()
                    || (complete && enter)
                {
                    login.error.clear();
                    login.origin = login.origin.trim().trim_end_matches('/').to_owned();
                    let origin = login.origin.clone();
                    let username = login.username.clone();
                    let password = std::mem::take(&mut login.password);
                    let (tx, rx) = mpsc::channel();
                    login.pending = Some(rx);
                    std::thread::spawn(move || {
                        if let Err(mpsc::SendError(Ok(account))) =
                            tx.send(sign_in(&origin, &username, &password))
                            && let Ok(client) = account.client()
                        {
                            revoke(client);
                        }
                    });
                }
            } else {
                ui.spinner();
            }
            if ui.button("Cancel").clicked() {
                login.open = false;
            }
        });
        if logout {
            if let Err(error) = self.sign_out(ctx) {
                self.login.error = error.to_string();
            }
            return;
        }
        if response.should_close() {
            login.open = false;
        }
        if !login.open {
            login.pending = None;
            login.password.clear();
            login.username.clear();
            login.error.clear();
            return;
        }
        if let Some(account) = ready
            && let Err(e) = self.switch_account(ctx, account)
        {
            self.login.error = e.to_string();
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "Run by the Go account integration test"]
    fn native_login() -> Result<()> {
        let url = env::var("NODEIRA_LOGIN_URL")?;
        let ca = env::var("NODEIRA_LOGIN_CA")?;
        let client = Client::new(Device {
            url: url.clone(),
            token: "t".repeat(40),
            ca: Some(ca.clone()),
        })?;
        let account = authenticate(&url, &client.agent, "test", "example-only-long-password")?;
        let signed = Client::new(Device {
            url,
            token: account.token,
            ca: Some(ca),
        })?;
        let result = signed
            .agent
            .post(format!("{}/v3/sync", signed.url))
            .header("Authorization", &signed.auth)
            .send(br#"{"server":"","after":0,"changes":[]}"# as &[u8])?
            .body_mut()
            .read_to_vec()?;
        let data: serde_json::Value = serde_json::from_slice(&result)?;
        assert_eq!(data["server"], account.server.to_string());
        assert_eq!(data["changes"][0]["data"]["name"], "Personal");
        let dir = tempfile::tempdir()?;
        let path = dir.path().join("account.zip");
        signed.export_account(&path)?;
        assert!(fs::read(&path)?.starts_with(b"PK"));
        assert!(signed.export_account(&path).is_err());
        Ok(())
    }
    #[test]
    fn profile_is_scoped_to_origin_and_feed() -> Result<()> {
        let mut account = Account {
            url: "https://notes.example.org".into(),
            token: "one".into(),
            server: nodeira_document::Uuid::nil(),
        };
        let first = account.profile()?;
        account.token = "two".into();
        assert_eq!(first, account.profile()?);
        account.url = "https://second.example.org".into();
        assert_ne!(first, account.profile()?);
        account.url = "https://notes.example.org".into();
        account.server = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa".parse()?;
        assert_ne!(first, account.profile()?);
        Ok(())
    }
    #[test]
    fn requires_https_origin() {
        assert!(validate("https://notes.example.org:8443").is_ok());
        for invalid in [
            "http://example.com",
            "https://user@host",
            "https://host/path",
            "https://host?key=x",
            "https://host/#x",
        ] {
            assert!(validate(invalid).is_err());
        }
    }
}
