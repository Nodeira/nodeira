use super::*;
use base64::prelude::{BASE64_STANDARD, Engine as _};
use serde_json::{Value, json};
use std::sync::mpsc;
use std::time::Duration;

type Job = mpsc::Receiver<(&'static str, Option<Value>)>;
#[derive(Default)]
pub struct Services {
    pub admin: bool,
    jobs: Vec<Job>,
    alerts: Vec<Value>,
    connected: Vec<Value>,
    settings: Value,
    name: String,
    photo: Option<egui::TextureHandle>,
    started: bool,
    pub status: String,
    token: String,
}
fn photo(path: &std::path::Path) -> Option<String> {
    if path.metadata().ok()?.len() > 10 << 20 {
        return None;
    }
    let img = image::ImageReader::open(path)
        .ok()?
        .with_guessed_format()
        .ok()?
        .decode()
        .ok()?;
    let small = img
        .resize_to_fill(256, 256, image::imageops::FilterType::Triangle)
        .to_rgb8();
    let mut buf = vec![];
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buf, 90)
        .encode_image(&small)
        .ok()?;
    Some(BASE64_STANDARD.encode(buf))
}
impl Services {
    pub fn fetch(&mut self, sync: Option<&sync::Sync>, path: &'static str, body: Option<Value>) {
        let Some(client) = sync.map(sync::Sync::service) else {
            self.status = "Sign in to connect to the server".into();
            return;
        };
        let (tx, rx) = mpsc::channel();
        self.jobs.push(rx);
        self.status = "Connecting…".into();
        std::thread::spawn(move || {
            let _ = tx.send((path, client.api(path, body).ok()));
        });
    }
    pub fn poll(&mut self, ctx: &egui::Context, sync: Option<&sync::Sync>, active: bool) {
        if active && !self.started && sync.is_some() {
            self.started = true;
            self.fetch(sync, "auth/profile", None);
        }
        for rx in std::mem::take(&mut self.jobs) {
            match rx.try_recv() {
                Ok((path, Some(r))) => {
                    self.status.clear();
                    match path {
                        "auth/profile" | "auth/avatar" => {
                            if let Some(name) = r["username"].as_str() {
                                self.admin = r["admin"].as_bool().unwrap_or(false);
                                self.name = name.into();
                            }
                            self.photo = r["avatar"]
                                .as_str()
                                .and_then(|v| BASE64_STANDARD.decode(v).ok())
                                .and_then(|bytes| image::load_from_memory(&bytes).ok())
                                .map(|img| {
                                    let img = img.to_rgba8();
                                    ctx.load_texture(
                                        "avatar",
                                        egui::ColorImage::from_rgba_unmultiplied(
                                            [img.width() as usize, img.height() as usize],
                                            &img,
                                        ),
                                        Default::default(),
                                    )
                                });
                        }
                        "notifications" => {
                            if r["settings"].is_object() {
                                self.settings = r["settings"].clone();
                                self.token.clear();
                            }
                            self.status = "Notifications updated".into();
                        }
                        "reminders" => self.alerts = r.as_array().cloned().unwrap_or_default(),
                        "connectors" => {
                            if let Some(list) = r.as_array() {
                                self.connected = list.clone()
                            } else {
                                self.fetch(sync, "connectors", None)
                            }
                        }
                        _ => {}
                    }
                }
                Err(mpsc::TryRecvError::Empty) => self.jobs.push(rx),
                _ => {
                    self.status =
                        "Request failed. Check sign-in, sync and settings before retrying.".into()
                }
            }
        }
        if !self.jobs.is_empty() {
            ctx.request_repaint_after(Duration::from_millis(100));
        }
    }
    pub fn avatar(&self, ui: &mut Ui) -> bool {
        let button = if let Some(tex) = &self.photo {
            ui.add(egui::Button::image(egui::Image::new((
                tex.id(),
                egui::vec2(28., 28.),
            ))))
        } else {
            ui.button(
                RichText::new(
                    self.name
                        .chars()
                        .next()
                        .unwrap_or('◎')
                        .to_uppercase()
                        .to_string(),
                )
                .color(TEAL)
                .size(18.),
            )
        };
        button
            .on_hover_text(format!("Account · {}", self.name))
            .clicked()
    }
    pub fn remind(&mut self, s: Option<&sync::Sync>, action: &str, r: Value) {
        self.fetch(s, "reminders", Some(json!({"action":action,"reminder":r})));
    }
    pub fn alerts(
        &mut self,
        ui: &mut Ui,
        s: Option<&sync::Sync>,
        o: &mut organizer::Organizer,
        vault: Uuid,
        vaults: &[Vault],
        open: &mut Option<(usize, Uuid)>,
    ) {
        ui.label(&self.status);
        for mut r in self.alerts.clone() {
            if !o.all && r["vault"] != json!(vault)
                || r["completed"] != o.done
                || !r["label"]
                    .as_str()
                    .unwrap_or("")
                    .to_lowercase()
                    .contains(&o.query.to_lowercase())
            {
                continue;
            }
            ui.push_id(r["id"].to_string(), |ui| {
                ui.horizontal_wrapped(|ui| {
                    ui.label(r["label"].as_str().unwrap_or_default());
                    ui.label(r["due"].as_str().unwrap_or_default());
                    if let Some(id) = r["page"].as_str().and_then(|s| s.parse::<Uuid>().ok())
                        && let Some(i) = vaults.iter().position(|v| v.get(id).is_some())
                        && ui.button("Open").clicked()
                    {
                        *open = Some((i, id));
                    }
                    if ui.button("Edit").clicked()
                        && let Some(id) = r["vault"].as_str().and_then(|s| s.parse().ok())
                    {
                        o.reminder(id, r.clone());
                    }
                    if !o.done && ui.button("Done").clicked() {
                        self.remind(s, "complete", r.clone());
                    }
                    if !o.done && ui.button("+15 min").clicked() {
                        r["due"] = json!(organizer::snooze());
                        self.remind(s, "snooze", r.clone());
                    }
                    if ui.button("Remove").clicked() {
                        self.remind(s, "remove", r);
                    }
                })
            });
        }
    }
    pub fn settings(&mut self, ui: &mut Ui, s: &sync::Sync) {
        ui.horizontal(|ui| {
            self.avatar(ui);
            ui.label(&self.name);
            if ui.button("Upload avatar").clicked()
                && let Some(path) = rfd::FileDialog::new()
                    .add_filter("Image", &["png", "jpg", "jpeg", "webp"])
                    .pick_file()
            {
                if let Some(value) = photo(&path) {
                    self.fetch(Some(s), "auth/avatar", Some(json!({"avatar":value})));
                } else {
                    self.status = "Use a PNG, JPEG or WebP under 10 MB".into();
                }
            }
            if self.photo.is_some() && ui.button("Remove").clicked() {
                self.fetch(Some(s), "auth/avatar", Some(json!({"avatar":""})));
            }
        });
        ui.horizontal(|ui| {
            if ui.button("Notifications").clicked() {
                self.fetch(Some(s), "notifications", None);
            }
            if ui.button("Connected apps · MCP").clicked() {
                self.fetch(Some(s), "connectors", None);
            }
        });
        ui.label(&self.status);
        egui::ScrollArea::vertical()
            .max_height(215.)
            .show(ui, |ui| {
                ui.collapsing("MCP setup and access", |ui| {
                    let endpoint = format!("{}/mcp", s.service().origin());
                    ui.label(format!("ChatGPT · OAuth · {endpoint}"));
                    let cmd = format!(
                        "codex mcp add nodeira --url {endpoint} --oauth-client-id nodeira-codex"
                    );
                    if ui.button("Copy Codex command").clicked() {
                        ui.ctx().copy_text(cmd.clone());
                    }
                    ui.label(cmd);
                    ui.label("Approve selected vaults in your browser.");
                    for app in self.connected.clone() {
                        ui.horizontal(|ui| {
                            ui.label(if app["client"] == "nodeira-codex" {
                                "Codex"
                            } else {
                                "ChatGPT"
                            });
                            ui.label(if app["write"] == true {
                                "Edit"
                            } else {
                                "Read only"
                            });
                            if ui.button("Revoke access").clicked() {
                                self.fetch(
                                    Some(s),
                                    "connectors",
                                    Some(json!({"action":"revoke","id":app["id"]})),
                                );
                            }
                        });
                        if let Some(events) = app["recent"].as_array() {
                            for event in events {
                                ui.label(format!("{} · {}", event["tool"], event["at"]));
                            }
                        }
                    }
                });
                if self.settings.is_object() {
                    ui.label(self.settings["origin"].as_str().unwrap_or_default());
                    let mut topic = self.settings["topic"]
                        .as_str()
                        .unwrap_or_default()
                        .to_owned();
                    if ui
                        .add(egui::TextEdit::singleline(&mut topic).hint_text("Private topic"))
                        .changed()
                    {
                        self.settings["topic"] = json!(topic);
                    }
                    ui.add(
                        egui::TextEdit::singleline(&mut self.token)
                            .password(true)
                            .hint_text("Publish token"),
                    );
                    for (key, label) in [
                        ("enabled", "Enable ntfy"),
                        ("title", "Include title"),
                        ("preview", "Include preview"),
                        ("clear", "Clear saved token"),
                    ] {
                        let mut on = self.settings[key] == true;
                        if ui.checkbox(&mut on, label).changed() {
                            self.settings[key] = json!(on);
                        }
                    }
                    let mut priority = self.settings["priority"].as_u64().unwrap_or(3);
                    if ui
                        .add(egui::Slider::new(&mut priority, 1..=5).text("Priority"))
                        .changed()
                    {
                        self.settings["priority"] = json!(priority);
                    }
                    for (label, test) in [("Send test", true), ("Save notifications", false)] {
                        if ui.button(label).clicked() {
                            let mut payload = self.settings.clone();
                            payload["token"] = json!(self.token);
                            payload["test"] = json!(test);
                            self.fetch(Some(s), "notifications", Some(payload));
                        }
                    }
                }
            });
    }
}
