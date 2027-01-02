use super::*;
use std::path::PathBuf;

#[derive(Default)]
pub(super) struct Download {
    password: Option<String>,
    running: Option<mpsc::Receiver<Result<PathBuf>>>,
    message: Option<String>,
    personal: bool,
}

impl Client {
    fn download_backup(&self, password: &str, path: &Path) -> Result<()> {
        let response = self
            .agent
            .post(format!("{}/v3/backup", self.url))
            .header("Authorization", &self.auth)
            .header("Content-Type", "application/json")
            .config()
            .timeout_global(Some(Duration::from_secs(1800)))
            .build()
            .send(serde_json::to_vec(&serde_json::json!({"password":password}))?.as_slice())?;
        Self::save_download(response, "application/x-tar", path)
    }
    pub(super) fn export_account(&self, path: &Path) -> Result<()> {
        let response = self
            .agent
            .get(format!("{}/v3/export", self.url))
            .header("Authorization", &self.auth)
            .config()
            .timeout_global(Some(Duration::from_secs(1800)))
            .build()
            .call()?;
        Self::save_download(response, "application/zip", path)
    }
    fn save_download(
        mut response: ureq::http::Response<ureq::Body>,
        mime: &str,
        path: &Path,
    ) -> Result<()> {
        if response.status() != 200
            || response
                .headers()
                .get("Content-Type")
                .and_then(|v| v.to_str().ok())
                != Some(mime)
        {
            return Err("Unexpected download format".into());
        }
        let size: u64 = response
            .headers()
            .get("Content-Length")
            .ok_or("Missing backup length")?
            .to_str()?
            .parse()?;
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().ok_or("Choose a file")?)?;
        if size == 0 || std::io::copy(&mut response.body_mut().as_reader(), &mut temp)? != size {
            return Err("Incomplete download".into());
        }
        temp.as_file().sync_all()?;
        temp.persist_noclobber(path)?;
        Ok(())
    }
}

impl Download {
    pub(super) fn begin_backup(&mut self) -> bool {
        if self.running.is_some() {
            return false;
        }
        self.personal = false;
        self.password = Some(String::new());
        true
    }

    pub(super) fn export(&mut self, ctx: &egui::Context, client: &Client) -> bool {
        if self.running.is_some() {
            return false;
        }
        let Some(path) = rfd::FileDialog::new()
            .set_file_name("nodeira-account.zip")
            .save_file()
        else {
            return false;
        };
        self.personal = true;
        let client = client.clone();
        let ctx = ctx.clone();
        let (tx, rx) = mpsc::channel();
        self.running = Some(rx);
        std::thread::spawn(move || {
            let _ = tx.send(client.export_account(&path).map(|_| path));
            ctx.request_repaint();
        });
        true
    }

    pub(super) fn show(&mut self, ui: &mut egui::Ui, client: &Client) {
        if let Some(rx) = &self.running {
            match rx.try_recv() {
                Err(mpsc::TryRecvError::Empty) => {
                    ui.spinner();
                    ui.label(if self.personal {
                        "Exporting account…"
                    } else {
                        "Downloading backup…"
                    });
                    ui.ctx().request_repaint_after(Duration::from_secs(1));
                    return;
                }
                result => {
                    self.running = None;
                    self.message = Some(match result {
                        Ok(Ok(path)) => format!("Saved to {}", path.display()),
                        _ if self.personal => "Export failed. Check your session and connection, then choose an unused filename.".into(),
                        Ok(Err(e)) if e.downcast_ref::<ureq::Error>().is_some_and(|e| matches!(e, ureq::Error::StatusCode(401|403))) =>
                            "Check your current password and administrator access.".into(),
                        _ => "Download failed. Check the latest export, connection and available disk space. Choose a new filename.".into(),
                    });
                }
            }
        }
        if let Some(message) = &self.message {
            let response =
                egui::Modal::new(egui::Id::unique("download-result")).show(ui.ctx(), |ui| {
                    ui.set_width(380.);
                    ui.label(message);
                    ui.button("Done").clicked()
                });
            if response.inner || response.should_close() {
                self.message = None;
            }
        }
        let Some(password) = self.password.as_mut() else {
            return;
        };
        let mut cancel = false;
        let modal = egui::Modal::new(egui::Id::unique("server-backup")).show(ui.ctx(), |ui| {
            ui.set_width(410.);
            ui.heading("Download server backup");
            ui.label(&client.url);
            ui.add_space(10.);
            ui.label("This operator backup contains all accounts and credentials. For just your own synced data, use Account → Export everything. Save backups privately.");
            ui.add_space(10.);
            let field = ui.add(egui::TextEdit::singleline(password).password(true)
                .hint_text("Current administrator password").desired_width(f32::INFINITY));
            if password.is_empty() { field.request_focus(); }
            ui.horizontal(|ui| {
                cancel = ui.button("Cancel").clicked();
                let enabled = !password.is_empty() && password.len()<=1024;
                ui.add_enabled(enabled, egui::Button::new("Choose location…")).clicked()
                    || (enabled && field.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)))
            }).inner
        });
        if cancel || modal.should_close() {
            self.password = None;
        } else if modal.inner {
            let credential = self.password.take().unwrap();
            let Some(path) = rfd::FileDialog::new()
                .set_file_name("nodeira-backup.tar")
                .save_file()
            else {
                return;
            };
            let client = client.clone();
            let ctx = ui.ctx().clone();
            let (tx, rx) = mpsc::channel();
            self.running = Some(rx);
            std::thread::spawn(move || {
                let _ = tx.send(client.download_backup(&credential, &path).map(|_| path));
                ctx.request_repaint();
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn download_is_private_and_never_replaces_an_existing_file() {
        use std::io::{BufRead, BufReader};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let client = Client::new(Device {
            url: format!("http://{address}"),
            token: "d".repeat(40),
            ca: None,
        })
        .unwrap();
        let worker = std::thread::spawn(move || {
            for len in [100, 4, 4] {
                let (mut stream, _) = listener.accept().unwrap();
                // Closing a socket with unread POST data can reset it on Windows.
                let mut reader = BufReader::new(&stream);
                let headers = std::io::Read::by_ref(&mut reader)
                    .lines()
                    .map_while(std::io::Result::ok)
                    .take_while(|l| !l.is_empty())
                    .collect::<Vec<_>>();
                assert_eq!(headers[0], "POST /v3/backup HTTP/1.1");
                let expected = serde_json::json!({"password": "a".repeat(40)});
                let mut body = vec![0; expected.to_string().len()];
                assert!(headers.iter().any(|h| {
                    h.eq_ignore_ascii_case(&format!("content-length: {}", body.len()))
                }));
                std::io::Read::read_exact(&mut reader, &mut body).unwrap();
                assert_eq!(
                    serde_json::from_slice::<serde_json::Value>(&body).unwrap(),
                    expected
                );
                assert!(headers.iter().any(|h| {
                    h.eq_ignore_ascii_case(&format!("authorization: bearer {}", "d".repeat(40)))
                }));
                write!(stream,"HTTP/1.1 200 OK\r\nContent-Length: {len}\r\nContent-Type: application/x-tar\r\nConnection: close\r\n\r\ndump").unwrap();
            }
        });
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("copy.tar");
        let fetch = || client.download_backup(&"a".repeat(40), &path);
        assert!(fetch().is_err());
        assert!(!path.exists());
        fetch().unwrap();
        assert_eq!(fs::read(&path).unwrap(), b"dump");
        fs::write(&path, b"original").unwrap();
        assert!(fetch().is_err());
        assert_eq!(fs::read(&path).unwrap(), b"original");
        worker.join().unwrap();
    }
}
