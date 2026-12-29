//! Host-rendered page plugins. Manifests have no filesystem or execution capabilities.
use super::*;
use jiff::civil::Date;
mod reports;
mod settings;
mod stats;
use nodeira_document::{Block, Editor, Page, Result};
use serde::Deserialize;
use serde_json::json;
use std::{collections::BTreeSet, fs, path::Path};

pub const HABITS: &[u8] = include_bytes!("../../../../../packages/plugin-spec/bundled/habits.json");
pub const ICONS: &[&str] = &[
    "folder", "home", "flag", "code", "calendar", "star", "image", "layers", "list", "pin",
    "success", "file",
];
pub fn icon(s: &str) -> &'static str {
    ICONS.iter().copied().find(|i| *i == s).unwrap_or("folder")
}

pub type Catalog = std::collections::BTreeMap<String, serde_json::Value>;

#[derive(Default)]
pub struct Extensions {
    pub list: Vec<Manifest>,
    errors: Vec<String>,
    local: Catalog,
    displayed: Option<Catalog>,
    displayed_settings: Catalog,
    draft: Option<settings::Draft>,
    publish: bool,
    removed: BTreeSet<String>,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    api_version: u8,
    pub id: String,
    pub name: String,
    pub icon: String,
    folder: String,
    schedule: String,
    #[serde(default)]
    template: String,
    #[serde(default)]
    fields: Vec<Field>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    views: Vec<Report>,
    #[serde(skip)]
    choices: Vec<settings::Choice>,
    #[serde(skip)]
    review_settings: bool,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Report {
    #[serde(rename = "type")]
    kind: String,
    title: String,
    days: usize,
    fields: Vec<String>,
}
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct Field {
    #[serde(default, rename = "type", skip_serializing_if = "String::is_empty")]
    kind: String,
    key: String,
    label: String,
    #[serde(default)]
    options: Vec<String>,
    #[serde(skip)]
    option_keys: Vec<String>,
    #[serde(skip)]
    retired: std::collections::BTreeMap<String, String>,
}
impl Field {
    fn stored(&self, index: usize) -> String {
        self.option_keys
            .get(index)
            .cloned()
            .unwrap_or_else(|| self.options[index].to_lowercase())
    }
    fn display(&self, value: &str) -> String {
        if value.is_empty() {
            return "Choose…".into();
        }
        self.options
            .iter()
            .enumerate()
            .find(|(i, _)| self.stored(*i) == value)
            .map(|(_, label)| label.clone())
            .unwrap_or_else(|| {
                format!(
                    "{} · Removed",
                    self.retired.get(value).map_or(value, String::as_str)
                )
            })
    }
}
fn valid_key(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 64
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}
fn label(s: &str) -> bool {
    !s.trim().is_empty() && s.len() <= 80 && !s.chars().any(char::is_control)
}
impl Manifest {
    fn read(path: &Path) -> std::result::Result<Self, String> {
        let meta = path.symlink_metadata().map_err(|e| e.to_string())?;
        if !meta.is_file() || meta.len() > 65536 {
            return Err("Expected a JSON file under 64 KiB".into());
        }
        Self::parse(&fs::read(path).map_err(|e| e.to_string())?)
    }
    fn parse(bytes: &[u8]) -> std::result::Result<Self, String> {
        if bytes.len() > 65536 {
            return Err("Manifest exceeds 64 KiB".into());
        }
        let m: Self = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        let mut keys = BTreeSet::new();
        if m.api_version == 1 {
            let source: serde_json::Value =
                serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
            if source.get("views").is_some()
                || source["fields"]
                    .as_array()
                    .is_some_and(|fields| fields.iter().any(|field| field.get("type").is_some()))
            {
                return Err("Fields with explicit types and views require v2".into());
            }
        }
        if !matches!(m.api_version, 1 | 2)
            || !valid_key(&m.id)
            || plugins::PLUGINS.iter().any(|p| p.id == m.id)
            || !label(&m.name)
            || !label(&m.folder)
            || !ICONS.contains(&m.icon.as_str())
            || !matches!(m.schedule.as_str(), "daily" | "note")
            || m.template.split('\n').count() > 10000
            || m.fields.len() > 12
            || m.fields.iter().any(|f| {
                !valid_key(&f.key)
                    || !matches!(f.kind.as_str(), "" | "checkbox")
                    || (f.kind == "checkbox" && !f.options.is_empty())
                    || f.key == "date"
                    || !keys.insert(&f.key)
                    || !label(&f.label)
                    || f.options.len() > 32
                    || f.options.iter().any(|s| !label(s))
            })
        {
            return Err("Invalid plugin version, identity, schedule or fields".into());
        }
        if m.views.len() > 4
            || (!m.views.is_empty() && m.schedule != "daily")
            || m.views.iter().any(|view| {
                let mut seen = BTreeSet::new();
                !matches!(view.kind.as_str(), "table" | "chart")
                    || !label(&view.title)
                    || !(1..=31).contains(&view.days)
                    || view.fields.is_empty()
                    || view.fields.iter().any(|key| {
                        !seen.insert(key)
                            || !m.fields.iter().any(|field| {
                                &field.key == key
                                    && (view.kind != "chart" || field.kind == "checkbox")
                            })
                    })
            })
        {
            return Err("Invalid daily report or field reference".into());
        }
        Ok(m)
    }
    fn owns(&self, p: &Page) -> bool {
        p.properties
            .get("pluginId")
            .is_some_and(|id| id == &self.id)
    }
    fn date(&self, p: &Page) -> Option<Date> {
        if !self.owns(p) {
            return None;
        }
        p.properties
            .get("kindMeta")?
            .get("date")?
            .as_str()?
            .parse()
            .ok()
    }
    pub fn open(&self, v: &mut Vault, date: Date) -> Result<()> {
        let daily = self.schedule == "daily";
        let existing = v
            .entries
            .iter()
            .find(|e| daily && self.date(e.page()) == Some(date))
            .map(|e| e.page().id);
        let id = if let Some(id) = existing {
            id
        } else {
            let mut page = Page {
                title: if daily {
                    format!("{} · {date}", self.name)
                } else {
                    self.name.clone()
                },
                blocks: self.template.split('\n').map(Block::paragraph).collect(),
                ..Default::default()
            };
            // Match Android when both clients open a new day before a pull.
            // Pages created by earlier versions are still selected by date above.
            if daily {
                page.id = uuid::Uuid::new_v5(&v.id, format!("{}/{date}", self.id).as_bytes());
                for (index, block) in page.blocks.iter_mut().enumerate() {
                    let key = if index == 0 {
                        "body".to_string()
                    } else {
                        format!("body/{index}")
                    };
                    block.id = uuid::Uuid::new_v5(&page.id, key.as_bytes());
                }
            }
            page.properties.insert("pluginId".into(), json!(self.id));
            page.properties.insert(
                "kind".into(),
                json!(if self.id == "nodeira-journal" {
                    "journal"
                } else {
                    &self.id
                }),
            );
            page.properties.insert(
                "kindMeta".into(),
                if daily {
                    json!({"date":date.to_string()})
                } else {
                    json!({})
                },
            );
            page.validate()?;
            let folder_id = uuid::Uuid::new_v5(&v.id, format!("{}/folder", self.id).as_bytes());
            let folder = v
                .folders
                .iter()
                .find(|f| f.id == folder_id || (f.parent.is_none() && f.name == self.folder))
                .map(|f| f.id)
                .unwrap_or_else(|| v.add_folder_with_id(folder_id, None, self.folder.clone()));
            if v.hidden_folder(Some(folder)) {
                v.extension = None;
                v.view = crate::workspace::View::Trash;
                v.search.clear();
                return Ok(());
            }
            v.add(Some(folder), page)?
        };
        if v.get(id).is_some_and(|e| v.hidden(e)) {
            v.extension = None;
            v.view = crate::workspace::View::Trash;
            v.search.clear();
            return Ok(());
        }
        v.open(id);
        v.search.clear();
        v.month = Some(date);
        v.extension = Some(self.id.clone());
        Ok(())
    }
    pub fn sidebar(&self, ui: &mut Ui, v: &mut Vault) -> Result<bool> {
        section(ui, icon(&self.icon), &self.name);
        let today = jiff::ZonedDateTime::now().date();
        let daily = self.schedule == "daily";
        let mut create = ui
            .button(if daily { "Open today" } else { "+ New entry" })
            .clicked()
            .then_some(today);
        if self.id == "nodeira-journal" && daily && !self.fields.is_empty() {
            create = self.journal_stats(ui, v, today).or(create);
        }
        let mut items = v
            .entries
            .iter()
            .filter(|e| !v.hidden(e) && self.owns(e.page()))
            .map(|e| (self.date(e.page()), e))
            .collect::<Vec<_>>();
        items.sort_by_key(|(date, _)| std::cmp::Reverse(*date));
        if daily {
            let month = v.month.unwrap_or(today).first_of_month();
            ui.horizontal(|ui| {
                if ui.small_button("◀").clicked() {
                    v.month = month.yesterday().ok()
                }
                ui.label(format!("{}-{:02}", month.year(), month.month()));
                if ui.small_button("▶").clicked() {
                    v.month = month.last_of_month().tomorrow().ok()
                }
            });
            let dates = items
                .iter()
                .filter_map(|(d, _)| *d)
                .collect::<BTreeSet<_>>();
            let selected = v.current().and_then(|e| self.date(e.page()));
            ui.scope(|ui| {
                ui.spacing_mut().button_padding.x = 2.;
                egui::Grid::new("calendar")
                    .num_columns(7)
                    .min_col_width(19.)
                    .spacing([2., 3.])
                    .show(ui, |ui| {
                        for d in ["M", "T", "W", "T", "F", "S", "S"] {
                            ui.label(d);
                        }
                        ui.end_row();
                        for _ in 0..month.weekday().to_monday_zero_offset() {
                            ui.label("");
                        }
                        let mut day = month;
                        loop {
                            let mut text = RichText::new(day.day().to_string());
                            if dates.contains(&day) {
                                text = text.color(TEAL).strong()
                            }
                            if today == day {
                                text = text.underline()
                            }
                            if ui.selectable_label(Some(day) == selected, text).clicked() {
                                create = Some(day)
                            }
                            if day.weekday().to_monday_zero_offset() == 6 {
                                ui.end_row();
                            }
                            if day == month.last_of_month() {
                                break;
                            }
                            day = day.tomorrow().expect("within month");
                        }
                    });
            });
        }
        ui.separator();
        let mut open = None;
        for (_, e) in items {
            if ui
                .selectable_label(v.active == Some(e.page().id), e.name())
                .clicked()
            {
                open = Some(e.page().id)
            }
        }
        if let Some(date) = create {
            self.open(v, date)?;
        }
        if let Some(id) = open {
            v.open(id);
            v.month = v.current().and_then(|e| self.date(e.page()));
        }
        Ok(open.is_some() || create.is_some())
    }
}
impl Extensions {
    fn install(&mut self, root: &Path, source: &Path) -> std::result::Result<(), String> {
        let dir = root.join("plugins");
        let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|e| e.to_string())?;
        if !source.is_file() || source.metadata().map_err(|e| e.to_string())?.len() > 65536 {
            return Err("Choose a plugin manifest under 64 KiB".into());
        }
        std::io::copy(
            &mut fs::File::open(source).map_err(|e| e.to_string())?,
            &mut tmp,
        )
        .map_err(|e| e.to_string())?;
        let m = Manifest::read(tmp.path())?;
        if self.list.iter().any(|p| p.id == m.id) {
            return Err(format!("Already installed · {}", m.id));
        }
        tmp.persist_noclobber(dir.join(format!("{}.json", m.id)))
            .map_err(|e| e.to_string())?;
        self.load(root);
        self.publish = true;
        Ok(())
    }
    pub fn load(&mut self, root: &Path) {
        self.list.clear();
        self.errors.clear();
        let paths = match fs::read_dir(root.join("plugins")) {
            Ok(p) => p,
            Err(e) => {
                self.errors.push(e.to_string());
                return;
            }
        };
        let mut files = paths
            .filter_map(|p| p.ok().map(|p| p.path()))
            .filter(|p| p.extension().is_some_and(|x| x == "json"))
            .collect::<Vec<_>>();
        files.sort();
        for file in files {
            match Manifest::read(&file) {
                Ok(m) if self.list.iter().any(|x| x.id == m.id) => {
                    self.errors.push(format!("Duplicate plugin {}", m.id))
                }
                Ok(m) => self.list.push(m),
                Err(e) => self.errors.push(format!("{} · {e}", file.display())),
            }
        }
        let next: Catalog = self.list.iter().map(|m| (m.id.clone(), json!(m))).collect();
        self.removed = self
            .local
            .keys()
            .filter(|id| !next.contains_key(*id))
            .cloned()
            .collect();
        self.local = next;
        self.displayed = None;
    }

    // Only an explicit install/reload republishes local files. Opening another
    // desktop must not replace newer synced definitions with stale disk copies.
    pub fn prepare(&mut self, vaults: &mut [Vault], active: usize) -> bool {
        let mut changed = false;
        for v in vaults.iter_mut() {
            if v.page_plugins.is_none() || self.publish {
                let catalog = v.page_plugins.get_or_insert_with(Default::default);
                catalog.retain(|id, _| !self.removed.contains(id));
                catalog.extend(self.local.clone());
                changed = true;
            }
        }
        self.publish = false;
        let catalog = vaults[active].page_plugins.as_ref().unwrap();
        let settings = &vaults[active].plugin_settings;
        if self.displayed.as_ref() != Some(catalog) || &self.displayed_settings != settings {
            self.list = catalog
                .iter()
                .filter_map(|(id, value)| {
                    Manifest::parse(value.to_string().as_bytes())
                        .ok()
                        .filter(|m| m.id == *id)
                        .map(|m| m.configured(settings.get(id)))
                })
                .collect();
            self.displayed = Some(catalog.clone());
            self.displayed_settings = settings.clone();
        }
        changed
    }
    pub fn inspector(&mut self, ui: &mut Ui, root: &Path, v: &mut Vault) -> Result<bool> {
        let mut opened = false;
        for p in &self.list {
            ui.push_id(&p.id, |ui| -> Result<()> {
                section(ui, icon(&p.icon), &p.name);
                let mut on = !v.disabled.contains(&p.id);
                if ui.checkbox(&mut on, "Enabled in vault").changed() {
                    if on {
                        v.disabled.remove(&p.id);
                    } else {
                        v.disabled.insert(p.id.clone());
                        if v.extension.as_ref() == Some(&p.id) {
                            v.extension = None;
                        }
                    }
                }
                if on
                    && ui
                        .button(if p.schedule == "daily" {
                            "Open today"
                        } else {
                            "+ New entry"
                        })
                        .clicked()
                {
                    p.open(v, jiff::ZonedDateTime::now().date())?;
                    opened = true;
                }
                if on && !p.choices.is_empty() {
                    settings::manage(ui, v, p, &mut self.draft);
                }
                ui.separator();
                Ok(())
            })
            .inner?;
        }
        if !self.list.iter().any(|plugin| plugin.id == "nodeira-habits")
            && ui.button("Add Habit Tracker").clicked()
        {
            let m = Manifest::parse(HABITS).expect("validated bundled plugin");
            let catalog = v.page_plugins.get_or_insert_with(Default::default);
            catalog.entry(m.id.clone()).or_insert_with(|| json!(m));
            ui.ctx().request_repaint();
        }
        if ui.button("Install plugin…").clicked()
            && let Some(path) = rfd::FileDialog::new()
                .add_filter("Plugin manifest", &["json"])
                .pick_file()
            && let Err(e) = self.install(root, &path)
        {
            self.errors.push(e)
        }
        if ui
            .button("Reload plugins")
            .on_hover_text(root.join("plugins").display().to_string())
            .clicked()
        {
            self.load(root);
            self.publish = true;
            v.extension = None;
        }
        for err in &self.errors {
            ui.colored_label(egui::Color32::LIGHT_RED, err);
        }
        Ok(opened)
    }
    pub fn header(
        &self,
        ui: &mut Ui,
        e: &mut Editor,
        disabled: &BTreeSet<String>,
        history: &mut reports::History,
    ) -> Result<()> {
        let Some(m) = self
            .list
            .iter()
            .find(|m| m.owns(e.page()) && !disabled.contains(&m.id))
        else {
            if let Some(id) = e
                .page()
                .properties
                .get("pluginId")
                .and_then(|id| id.as_str())
            {
                ui.colored_label(MUTED, format!("{id} unavailable · Fields preserved"));
            }
            return Ok(());
        };
        if m.review_settings {
            ui.colored_label(
                Color32::YELLOW,
                "Some options are hidden. Review plugin settings to resolve synced edits.",
            );
        }
        let mut meta = e
            .page()
            .properties
            .get("kindMeta")
            .cloned()
            .unwrap_or(json!({}));
        if !meta.is_object() {
            return Ok(());
        }
        let mut changed = false;
        ui.push_id(e.page().id, |ui| {
            Frame::NONE
                .fill(NAV)
                .stroke(egui::Stroke::new(1., LINE))
                .corner_radius(9)
                .inner_margin(14)
                .show(ui, |ui| {
                    ui.set_width(ui.available_width());
                    if let Some(date) = m.date(e.page()) {
                        ui.horizontal(|ui| {
                            glyph(ui, "calendar");
                            ui.label(
                                RichText::new(date.strftime("%A, %B %-d, %Y").to_string())
                                    .color(TEAL)
                                    .strong()
                                    .size(15.),
                            );
                        });
                        ui.add_space(10.);
                    }
                    let mut field_ui = |ui: &mut Ui, field: &Field| {
                        if field.kind == "checkbox" {
                            let mut checked = meta[&field.key].as_bool().unwrap_or(false);
                            if ui
                                .push_id(&field.key, |ui| ui.checkbox(&mut checked, &field.label))
                                .inner
                                .changed()
                            {
                                meta[&field.key] = checked.into();
                                changed = true;
                            }
                            return;
                        }
                        ui.label(RichText::new(&field.label).color(MUTED).size(13.));
                        ui.spacing_mut().interact_size.y = 32.;
                        ui.visuals_mut().extreme_bg_color = BG;
                        let mut val = meta[&field.key].as_str().unwrap_or_default().to_owned();
                        let old = val.clone();
                        if field.options.is_empty() && !field.retired.is_empty() {
                            ui.label(if val.is_empty() {
                                "Restore a mood in settings".into()
                            } else {
                                field.display(&val)
                            });
                        } else if field.options.is_empty() {
                            ui.add(
                                egui::TextEdit::singleline(&mut val)
                                    .id_salt(&field.key)
                                    .margin(egui::Margin::symmetric(9, 7))
                                    .hint_text("Optional…")
                                    .desired_width(f32::INFINITY),
                            );
                        } else {
                            let label = field.display(&val);
                            egui::ComboBox::from_id_salt(&field.key)
                                .width(ui.available_width())
                                .selected_text(label)
                                .show_ui(ui, |ui| {
                                    ui.selectable_value(&mut val, String::new(), "None");
                                    for (index, s) in field.options.iter().enumerate() {
                                        ui.selectable_value(&mut val, field.stored(index), s);
                                    }
                                });
                        }
                        if val != old {
                            meta[&field.key] = val.into();
                            changed = true;
                        }
                    };
                    if !m.fields.is_empty() && m.fields.iter().all(|field| field.kind == "checkbox")
                    {
                        let cols = ((ui.available_width() / 122.) as usize)
                            .clamp(1, 4)
                            .min(m.fields.len());
                        for group in m.fields.chunks(cols) {
                            ui.columns(cols, |columns| {
                                for (column, field) in columns.iter_mut().zip(group) {
                                    field_ui(column, field);
                                }
                            });
                            ui.add_space(4.);
                        }
                    } else if m.fields.len() == 2 && ui.available_width() >= 360. {
                        ui.horizontal_top(|ui| {
                            let width = ui.available_width();
                            ui.spacing_mut().item_spacing.x = 14.;
                            ui.vertical(|ui| {
                                ui.set_width(width * 0.33);
                                field_ui(ui, &m.fields[0])
                            });
                            ui.vertical(|ui| {
                                ui.set_width(ui.available_width());
                                field_ui(ui, &m.fields[1])
                            });
                        });
                    } else {
                        for field in &m.fields {
                            field_ui(ui, field);
                            ui.add_space(5.);
                        }
                    }
                    if let Some((_, current)) = history.first_mut() {
                        *current = Some(meta.clone());
                        m.show_reports(ui, history);
                    }
                });
        });
        if changed {
            e.apply(
                [Command::SetProperty {
                    block: None,
                    key: "kindMeta".into(),
                    value: meta,
                }],
                e.selection(),
            )?
        }
        ui.add_space(23.);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mobile_and_desktop_share_daily_ids() {
        let journal: Manifest = serde_json::from_str(include_str!(
            "../../../../../packages/plugin-spec/bundled/journal.json"
        ))
        .unwrap();
        let mut v = Vault::empty("Test".into());
        v.id = "01940000-0000-7000-8000-000000000000".parse().unwrap();
        journal.open(&mut v, "2026-12-27".parse().unwrap()).unwrap();
        let page = v.current().unwrap().page();
        assert_eq!(page.id.to_string(), "d8f73e10-34e0-5743-bbdf-64a79940b01f");
        assert_eq!(
            page.blocks[0].id.to_string(),
            "c69e835c-da64-5204-aa42-6e245b1047e9"
        );
        assert_eq!(
            v.folders[0].id.to_string(),
            "2dcd3ef6-63e8-5eb5-87fe-c973f9c8a837"
        );
    }
    #[test]
    fn second_daily_plugin_uses_its_own_calendar_and_template() {
        let mut m = Manifest::parse(include_bytes!(
            "../../../../../packages/plugin-spec/examples/reading.json"
        ))
        .unwrap();
        m.schedule = "daily".into();
        let mut a = Vault::empty("A".into());
        let mut b = Vault::empty("A".into());
        b.id = a.id;
        let date = "2026-12-27".parse().unwrap();
        m.open(&mut a, date).unwrap();
        m.open(&mut a, date).unwrap();
        m.open(&mut b, date).unwrap();
        assert_eq!(a.entries.len(), 1);
        assert_eq!(a.current().unwrap().page(), b.current().unwrap().page());
        assert_eq!(a.current().unwrap().page().blocks.len(), 3);
        assert_eq!(a.folders[0].id, b.folders[0].id);
    }

    #[test]
    fn install_validates_before_publishing_and_reload_preserves_pages() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        fs::create_dir(root.join("plugins")).unwrap();
        let path = root.join("manifest.json");
        let mut extensions = Extensions::default();
        let mut m = json!({"apiVersion":1,"id":"notes","icon":"star","folder":"Notes","name":"Notes","schedule":"note","template":"a\nb","script":"unsupported"});
        fs::write(&path, m.to_string()).unwrap();
        assert!(extensions.install(root, &path).is_err());
        m.as_object_mut().unwrap().remove("script");
        fs::write(&path, m.to_string()).unwrap();
        extensions.install(root, &path).unwrap();
        assert!(extensions.install(root, &path).is_err());
        let mut v = Vault::empty("test".into());
        extensions.list[0]
            .open(&mut v, "2026-02-12".parse().unwrap())
            .unwrap();
        assert_eq!(v.current().unwrap().page().blocks.len(), 2);
        fs::write(root.join("plugins/notes.json"), "oops").unwrap();
        extensions.load(root);
        assert!(extensions.list.is_empty() && !extensions.errors.is_empty());
        assert_eq!(v.current().unwrap().page().blocks[1].text().unwrap(), "b");
    }
}
