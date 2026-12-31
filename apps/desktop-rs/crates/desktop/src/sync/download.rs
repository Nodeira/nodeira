use super::*;
use std::path::PathBuf;

#[derive(Default)]
pub(super) struct Download {
    token: Option<String>,
    running: Option<mpsc::Receiver<Result<PathBuf>>>,
    message: Option<String>,
    personal: bool,
}

impl Client {
    fn download_backup(&self, token: &str, path: &Path) -> Result<()> {
        self.download_file(
            "backup",
            "application/x-tar",
            &format!("Bearer {token}"),
            path,
        )
    }

    pub(super) fn export_account(&self, path: &Path) -> Result<()> {
        self.download_file("export", "application/zip", &self.auth, path)
    }

    fn download_file(
        &self,
        route: &str,
        mime: &str,
        authorization: &str,
        path: &Path,
    ) -> Result<()> {
        let mut response = self
            .agent
            .get(format!("{}/v3/{route}", self.url))
            .header("Authorization", authorization)
            .config()
            .timeout_global(Some(Duration::from_secs(1800)))
            .build()
            .call()?;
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
                        Ok(Err(e)) if e.downcast_ref::<ureq::Error>().is_some_and(|e| matches!(e, ureq::Error::StatusCode(401))) =>
                            "Download token rejected. Use the separate backup token.".into(),
                        _ => "Download failed. Check the latest export, connection and available disk space. Choose a new filename.".into(),
                    });
                }
            }
        }
        if ui.small_button("Download backup").clicked() {
            self.personal = false;
            self.token = Some(String::new());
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
        let Some(token) = self.token.as_mut() else {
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
            let field = ui.add(egui::TextEdit::singleline(token).password(true)
                .hint_text("Backup download token").desired_width(f32::INFINITY));
            if token.is_empty() { field.request_focus(); }
            ui.horizontal(|ui| {
                cancel = ui.button("Cancel").clicked();
                let enabled = (32..=256).contains(&token.trim().len());
                ui.add_enabled(enabled, egui::Button::new("Choose location…")).clicked()
                    || (enabled && field.lost_focus() && ui.input(|i| i.key_pressed(egui::Key::Enter)))
            }).inner
        });
        if cancel || modal.should_close() {
            self.token = None;
        } else if modal.inner {
            let credential = self.token.take().unwrap();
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
                let _ = tx.send(
                    client
                        .download_backup(credential.trim(), &path)
                        .map(|_| path),
                );
                ctx.request_repaint();
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "Run with the disposable Compose export drill"]
    fn download_real_export() -> Result<()> {
        let port: u16 = std::env::var("NODEIRA_LOCAL_PORT")?.parse()?;
        let client = Client::new(Device {
            url: format!("http://127.0.0.1:{port}"),
            token: std::env::var("NODEIRA_SYNC_TOKEN")?,
            ca: None,
        })?;
        let output = tempfile::tempdir()?;
        let path = output.path().join("download.tar");
        assert!(
            client
                .download_backup(&std::env::var("NODEIRA_SYNC_TOKEN")?, &path)
                .is_err()
        );
        assert!(!path.exists());
        client.download_backup(&std::env::var("NODEIRA_DOWNLOAD_TOKEN")?, &path)?;
        let unpack = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../api-go/ops/unpack.py");
        assert!(
            std::process::Command::new("python3")
                .arg(unpack)
                .arg(path)
                .arg(output.path().join("verified"))
                .status()?
                .success()
        );
        Ok(())
    }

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
                let headers = BufReader::new(&stream)
                    .lines()
                    .map_while(std::io::Result::ok)
                    .take_while(|l| !l.is_empty())
                    .collect::<Vec<_>>();
                assert_eq!(headers[0], "GET /v3/backup HTTP/1.1");
                assert!(headers.iter().any(|h| {
                    h.eq_ignore_ascii_case(&format!("authorization: bearer {}", "a".repeat(40)))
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
