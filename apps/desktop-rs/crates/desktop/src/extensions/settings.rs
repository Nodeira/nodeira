//! Per-vault plugin settings. Keys, never labels, identify saved values.
use super::*;
use serde_json::Value;

#[derive(Clone, PartialEq)]
pub(super) struct Choice {
    key: String,
    name: String,
    removed: bool,
    kind: String,
    options: String,
}

pub(super) struct Draft {
    vault: Uuid,
    plugin: String,
    original: Vec<Choice>,
    items: Vec<Choice>,
    fields_tab: bool,
}

impl Choice {
    fn group(&self) -> &'static str {
        match self.kind.as_str() {
            "habit" => "checkboxes",
            "mood" => "moods",
            _ => "fields",
        }
    }
    fn labels(&self) -> Vec<String> {
        self.options
            .split(',')
            .map(|s| s.trim().to_owned())
            .collect()
    }
    fn valid_options(&self) -> bool {
        if self.kind != "choice" {
            return true;
        }
        let options = self.labels();
        let mut seen = BTreeSet::new();
        options.len() <= 32
            && options
                .iter()
                .all(|s| label(s) && seen.insert(s.to_lowercase()))
    }
    fn preset(key: &str, name: &str, kind: &str, overrides: &Value) -> Self {
        let item = &overrides[key];
        Self {
            key: key.into(),
            name: item["label"]
                .as_str()
                .filter(|s| label(s))
                .unwrap_or(name)
                .into(),
            kind: kind.into(),
            removed: item["removed"] == true,
            options: String::new(),
        }
    }
}

fn additions(overrides: &Value, kind: &str, reserved: &BTreeSet<String>) -> Vec<Choice> {
    let Some(map) = overrides.as_object() else {
        return vec![];
    };
    let mut items = map
        .iter()
        .filter(|(key, _)| key.starts_with("custom_") && valid_key(key) && !reserved.contains(*key))
        .collect::<Vec<_>>();
    items.sort_by_key(|(key, item)| (item["position"].as_u64().unwrap_or(0), *key));
    items
        .into_iter()
        .filter_map(|(key, item)| {
            let name = item["label"].as_str().filter(|s| label(s))?;
            let kind = if kind == "field" {
                item["type"]
                    .as_str()
                    .filter(|s| matches!(*s, "checkbox" | "text" | "choice"))?
            } else {
                kind
            };
            let options = item["options"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .collect::<Vec<_>>()
                .join(", ");
            let choice = Choice {
                key: key.clone(),
                name: name.into(),
                removed: item["removed"] == true,
                kind: kind.into(),
                options,
            };
            choice.valid_options().then_some(choice)
        })
        .collect()
}

// A valid pair of offline drafts can exceed a limit or collide by name.
// Keep all overrides editable and bound just the rendered form and reports.
fn visible(item: &Choice, names: &mut BTreeSet<String>, limit: usize, review: &mut bool) -> bool {
    if item.removed {
        return false;
    }
    if names.len() >= limit || !names.insert(item.name.trim().to_lowercase()) {
        *review = true;
        return false;
    }
    true
}

impl Manifest {
    pub(super) fn configured(mut self, settings: Option<&Value>) -> Self {
        let settings = settings.unwrap_or(&Value::Null);
        let mut labels = BTreeSet::new();
        let reserved = self.fields.iter().map(|f| f.key.clone()).collect();
        if self.id == "nodeira-journal"
            && let Some(mood) = self
                .fields
                .iter_mut()
                .find(|f| f.key == "mood" && !f.options.is_empty())
        {
            let overrides = &settings["moods"];
            self.choices = mood
                .options
                .iter()
                .map(|name| Choice::preset(&name.to_lowercase(), name, "mood", overrides))
                .collect();
            let keys = self.choices.iter().map(|c| c.key.clone()).collect();
            self.choices.extend(additions(overrides, "mood", &keys));
            mood.options.clear();
            let mut names = BTreeSet::new();
            for item in &self.choices {
                if visible(item, &mut names, 32, &mut self.review_settings) {
                    mood.options.push(item.name.clone());
                    mood.option_keys.push(item.key.clone());
                } else {
                    mood.retired.insert(item.key.clone(), item.name.clone());
                }
            }
            self.review_settings |= mood.options.is_empty();
            labels.extend(self.fields.iter().map(|f| f.label.trim().to_lowercase()));
            let capacity = labels.len() + 12usize.saturating_sub(self.fields.len());
            for item in additions(&settings["fields"], "field", &reserved) {
                if visible(&item, &mut labels, capacity, &mut self.review_settings) {
                    self.fields.push(Field {
                        key: item.key.clone(),
                        label: item.name.clone(),
                        kind: item.kind.clone(),
                        options: if item.kind == "choice" {
                            item.labels()
                        } else {
                            vec![]
                        },
                        option_keys: vec![],
                        retired: Default::default(),
                    });
                }
                self.choices.push(item);
            }
            return self;
        }
        if self.api_version != 2
            || self.fields.is_empty()
            || !self.fields.iter().all(|field| field.kind == "checkbox")
        {
            return self;
        }
        let overrides = &settings["checkboxes"];
        for field in &self.fields {
            self.choices
                .push(Choice::preset(&field.key, &field.label, "habit", overrides));
        }
        let defaults = self.choices.len();
        self.choices
            .extend(additions(overrides, "habit", &reserved));
        self.fields = self
            .choices
            .iter()
            .filter(|c| visible(c, &mut labels, 12, &mut self.review_settings))
            .map(|c| Field {
                kind: "checkbox".into(),
                key: c.key.clone(),
                label: c.name.clone(),
                options: vec![],
                option_keys: vec![],
                retired: Default::default(),
            })
            .collect();
        for view in &mut self.views {
            view.fields
                .retain(|key| self.fields.iter().any(|f| &f.key == key));
            view.fields.extend(
                self.choices[defaults..]
                    .iter()
                    .filter(|c| self.fields.iter().any(|f| f.key == c.key))
                    .map(|c| c.key.clone()),
            );
        }
        self.views.retain(|v| !v.fields.is_empty());
        self
    }
}

impl Draft {
    fn save(&self, vault: &mut Vault) {
        let settings = vault
            .plugin_settings
            .entry(self.plugin.clone())
            .or_insert_with(|| json!({}));
        if !settings.is_object() {
            return;
        }
        for (index, item) in self.items.iter().enumerate() {
            let original = self
                .original
                .iter()
                .find(|c| c.key == item.key && c.group() == item.group());
            if original == Some(item) || (original.is_none() && item.removed) {
                continue;
            }
            let name = if item.removed && !label(item.name.trim()) {
                original.unwrap().name.trim()
            } else {
                item.name.trim()
            };
            let group = item.group();
            if !settings[group].is_object() {
                settings[group] = json!({});
            }
            let previous = &mut settings[group][&item.key];
            let position = previous["position"].as_u64().unwrap_or(index as u64);
            if !previous.is_object() {
                *previous = json!({});
            }
            previous["label"] = json!(name);
            previous["removed"] = json!(item.removed);
            previous["position"] = json!(position);
            if group == "fields" {
                previous["type"] = json!(item.kind);
                if item.kind == "choice" {
                    let source = if item.valid_options() {
                        item
                    } else {
                        original.unwrap()
                    };
                    previous["options"] = json!(source.labels());
                }
            }
        }
    }
}

pub(super) fn manage(ui: &mut Ui, vault: &mut Vault, plugin: &Manifest, draft: &mut Option<Draft>) {
    let habits = plugin.id == "nodeira-habits";
    let journal = plugin.id == "nodeira-journal";
    let title = if journal {
        "Journal settings"
    } else if habits {
        "Manage habits"
    } else {
        "Manage checkboxes"
    };
    if plugin.review_settings {
        let count = plugin.choices.iter().filter(|c| !c.removed).count();
        let message = if journal {
            "Review moods and fields. Restore a mood, rename duplicates or remove extra rows."
                .to_string()
        } else if count > 12 {
            format!(
                "Showing {} of {count}. Keep up to 12 unique names. History is preserved.",
                plugin.fields.len()
            )
        } else {
            "Rename duplicate rows to show them in the tracker.".to_string()
        };
        ui.colored_label(Color32::from_rgb(255, 194, 121), message);
    }
    let Some(edit) = draft
        .as_mut()
        .filter(|d| d.vault == vault.id && d.plugin == plugin.id)
    else {
        if ui.button(title).clicked() {
            *draft = Some(Draft {
                vault: vault.id,
                plugin: plugin.id.clone(),
                original: plugin.choices.clone(),
                items: plugin.choices.clone(),
                fields_tab: false,
            });
        }
        return;
    };
    ui.add_space(5.);
    ui.strong(title);
    if edit.original != plugin.choices {
        ui.label("Settings changed on another device. Reopen to edit the latest version.");
        if ui.button("Reload settings").clicked() {
            edit.original = plugin.choices.clone();
            edit.items = plugin.choices.clone();
        }
        return;
    }
    if journal {
        ui.horizontal(|ui| {
            ui.selectable_value(&mut edit.fields_tab, false, "Moods");
            ui.selectable_value(&mut edit.fields_tab, true, "Fields");
        });
        if edit.fields_tab {
            ui.small("Mood and Listening to are built in.");
        }
    }
    ui.small("Remove hides a row. Restore brings back its history.");
    for item in &mut edit.items {
        if journal && edit.fields_tab != (item.group() == "fields") {
            continue;
        }
        if item.group() == "fields" && !item.removed {
            ui.small(&item.kind);
        }
        ui.push_id(&item.key, |ui| {
            ui.horizontal(|ui| {
                let width = (ui.available_width() - 74.).max(55.);
                if item.removed {
                    ui.add_sized(
                        [width, 24.],
                        egui::Label::new(RichText::new(&item.name).color(MUTED)).truncate(),
                    );
                } else {
                    ui.add(
                        egui::TextEdit::singleline(&mut item.name)
                            .hint_text("Name")
                            .desired_width(width),
                    );
                }
                if ui
                    .button(if item.removed { "Restore" } else { "Remove" })
                    .clicked()
                {
                    item.removed = !item.removed;
                }
            });
            if item.kind == "choice" && !item.removed {
                ui.add(
                    egui::TextEdit::singleline(&mut item.options)
                        .hint_text("Options, comma separated")
                        .desired_width(f32::INFINITY),
                );
            }
        });
    }
    let built_in = plugin
        .fields
        .iter()
        .filter(|f| {
            !plugin
                .choices
                .iter()
                .any(|c| c.group() == "fields" && c.key == f.key)
        })
        .collect::<Vec<_>>();
    let mut fields = BTreeSet::new();
    if journal {
        fields.extend(built_in.iter().map(|f| f.label.trim().to_lowercase()));
    }
    let mut moods = BTreeSet::new();
    let mut valid = true;
    for item in edit.items.iter().filter(|c| !c.removed) {
        let names = if item.kind == "mood" {
            &mut moods
        } else {
            &mut fields
        };
        valid &= names.insert(item.name.trim().to_lowercase())
            && label(item.name.trim())
            && item.valid_options();
    }
    let active = edit.items.iter().filter(|i| !i.removed);
    let mood_count = active.clone().filter(|i| i.kind == "mood").count();
    let field_count = active.count() - mood_count + if journal { built_in.len() } else { 0 };
    valid &= field_count <= 12 && (!journal || (1..=32).contains(&mood_count));
    let types: &[(&str, &str)] = if !journal {
        &[(
            "habit",
            if habits {
                "+ Add habit"
            } else {
                "+ Add checkbox"
            },
        )]
    } else if edit.fields_tab {
        &[
            ("text", "+ Text"),
            ("choice", "+ Choice"),
            ("checkbox", "+ Checkbox"),
        ]
    } else {
        &[("mood", "+ Add mood")]
    };
    ui.horizontal_wrapped(|ui| {
        for &(kind, name) in types {
            if ui
                .add_enabled(
                    if kind == "mood" {
                        mood_count < 32
                    } else {
                        field_count < 12
                    },
                    egui::Button::new(name),
                )
                .clicked()
            {
                edit.items.push(Choice {
                    key: format!("custom_{}", Uuid::new_v4()),
                    name: String::new(),
                    removed: false,
                    kind: kind.into(),
                    options: String::new(),
                });
                valid = false;
            }
        }
    });
    if !valid {
        ui.small(if journal {
            "Keep 1–32 moods and up to 12 fields. Use unique names and options (1–80 UTF-8 bytes)."
        } else {
            "Use up to 12 unique names, each 1–80 UTF-8 bytes."
        });
    }
    let mut done = false;
    ui.horizontal(|ui| {
        if ui.add_enabled(valid, egui::Button::new("Save")).clicked() {
            edit.save(vault);
            done = true;
        }
        done |= ui.button("Cancel").clicked();
    });
    if done {
        *draft = None;
        ui.ctx().request_repaint();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn journal_settings_keep_stable_mood_and_field_keys() {
        let bundled = || {
            Manifest::parse(include_bytes!(
                "../../../../../../packages/plugin-spec/bundled/journal.json"
            ))
            .unwrap()
        };
        let mut vault = Vault::empty("Home".into());
        let initial = bundled().configured(None);
        let mut edit = Draft {
            vault: vault.id,
            plugin: initial.id.clone(),
            original: initial.choices.clone(),
            items: initial.choices,
            fields_tab: false,
        };
        edit.items[0].name = "Delighted".into();
        edit.items[1].removed = true;
        for (key, kind, name) in [
            ("custom_calm", "mood", "Calm"),
            ("custom_energy", "choice", "Energy"),
            ("custom_ran", "checkbox", "Ran"),
            ("custom_weather", "text", "Weather"),
        ] {
            edit.items.push(Choice {
                key: key.into(),
                kind: kind.into(),
                name: name.into(),
                removed: false,
                options: if kind == "choice" {
                    "Low, High".into()
                } else {
                    String::new()
                },
            });
        }
        edit.save(&mut vault);
        let result = bundled().configured(vault.plugin_settings.get(&initial.id));
        let mood = &result.fields[0];
        assert_eq!(mood.display("great"), "Delighted");
        assert_eq!(mood.display("good"), "Good · Removed");
        assert_eq!(mood.stored(mood.options.len() - 1), "custom_calm");
        assert_eq!(result.fields[2].options, ["Low", "High"]);
        assert_eq!(result.fields[3].kind, "checkbox");
        assert_eq!(result.fields[4].key, "custom_weather");
        edit.original = result.choices.clone();
        edit.items[1].removed = false;
        edit.items[7].name = "Energy level".into();
        edit.save(&mut vault);
        let result = bundled().configured(vault.plugin_settings.get(&initial.id));
        assert_eq!(result.fields[0].display("good"), "Good");
        assert_eq!(result.fields[2].key, "custom_energy");
        assert_eq!(result.fields[2].label, "Energy level");
    }

    #[test]
    fn changes_are_scoped_to_each_vault_and_preserve_history() {
        let mut host = Extensions::default();
        let default: Value = serde_json::from_slice(HABITS).unwrap();
        host.local
            .insert("nodeira-habits".to_owned(), default.clone());
        let mut vaults = [Vault::empty("Home".into()), Vault::empty("Work".into())];
        host.prepare(&mut vaults, 0);
        let plugin = &host.list[0];
        plugin
            .open(&mut vaults[0], "2026-12-27".parse().unwrap())
            .unwrap();
        let editor = vaults[0].editor().unwrap();
        editor
            .apply(
                [Command::SetProperty {
                    block: None,
                    key: "kindMeta".into(),
                    value: json!({"date":"2026-12-27","walk":true}),
                }],
                editor.selection(),
            )
            .unwrap();
        let mut edit = Draft {
            vault: vaults[0].id,
            plugin: plugin.id.clone(),
            original: plugin.choices.clone(),
            items: plugin.choices.clone(),
            fields_tab: false,
        };
        edit.items[0].name = "Hike".into();
        edit.items[1].removed = true;
        edit.items.push(Choice {
            key: "custom_abc".into(),
            name: "Meditate".into(),
            kind: "habit".into(),
            options: String::new(),
            removed: false,
        });
        edit.save(&mut vaults[0]);
        host.prepare(&mut vaults, 0);
        let updated = &host.list[0];
        assert_eq!(updated.fields[0].key, "walk");
        assert_eq!(updated.fields[0].label, "Hike");
        assert!(
            updated
                .views
                .iter()
                .all(|v| v.fields == ["walk", "stretch", "water", "custom_abc"])
        );
        assert_eq!(
            vaults[0].page_plugins.as_ref().unwrap()[&updated.id],
            default
        );
        assert_eq!(
            vaults[0].current().unwrap().page().properties["kindMeta"]["walk"],
            true
        );
        edit.original = updated.choices.clone();
        host.prepare(&mut vaults, 1);
        assert_eq!(host.list[0].fields[0].label, "Walk");
        assert!(vaults[1].plugin_settings.is_empty());
        for item in &mut edit.items {
            item.removed = true;
        }
        edit.save(&mut vaults[0]);
        host.prepare(&mut vaults, 0);
        assert!(host.list[0].fields.is_empty() && host.list[0].views.is_empty());
        edit.original = host.list[0].choices.clone();
        edit.items[0].removed = false;
        edit.save(&mut vaults[0]);
        host.prepare(&mut vaults, 0);
        assert_eq!(host.list[0].views[0].fields, ["walk"]);
    }

    #[test]
    fn journal_review_preserves_history_and_bounds_the_active_form() {
        let journal = || {
            Manifest::parse(include_bytes!(
                "../../../../../../packages/plugin-spec/bundled/journal.json"
            ))
            .unwrap()
        };
        let mut settings = json!({"moods":{"custom_dup":{"label":" GREAT "}},"fields":{"custom_dup":{"label":"Mood","type":"text"}}});
        for i in 0..27 {
            settings["moods"][format!("custom_m{i}")] =
                json!({"position":i,"label":format!("Mood {i}")});
        }
        for i in 0..11 {
            settings["fields"][format!("custom_f{i}")] =
                json!({"position":i,"label":format!("Field {i}"),"type":"text"});
        }
        let review = journal().configured(Some(&settings));
        assert!(review.review_settings);
        assert_eq!(review.fields.len(), 12);
        assert_eq!(review.fields.last().unwrap().key, "custom_f9");
        assert_eq!(review.fields[0].options.len(), 32);
        assert_eq!(review.fields[0].stored(0), "great");
        assert_eq!(review.fields[0].stored(31), "custom_m25");
        assert_eq!(review.choices.len(), 46);
        for item in review.choices {
            settings[item.group()][&item.key]["removed"] = json!(true);
        }
        let empty = journal().configured(Some(&settings));
        assert!(empty.review_settings);
        assert!(empty.fields[0].options.is_empty());
        assert_eq!(empty.fields[0].display("good"), "Good · Removed");
        settings["moods"]["good"]["removed"] = json!(false);
        let restored = journal().configured(Some(&settings));
        assert!(!restored.review_settings);
        assert_eq!(restored.fields[0].options, ["Good"]);
    }

    #[test]
    fn habits_review_keeps_report_columns_in_sync_with_fields() {
        let mut settings = json!({"checkboxes":{}});
        for n in 0..9 {
            settings["checkboxes"][format!("custom_{n}")] =
                json!({"position":n,"label":format!("Habit {n}")});
        }
        let review = Manifest::parse(HABITS).unwrap().configured(Some(&settings));
        assert!(review.review_settings);
        assert_eq!(review.choices.len(), 13);
        assert_eq!(review.fields.len(), 12);
        assert_eq!(review.fields.last().unwrap().key, "custom_7");
        for view in review.views {
            assert!(view.fields.iter().eq(review.fields.iter().map(|f| &f.key)));
        }
        settings["checkboxes"]["walk"] = json!({"removed":true});
        let fixed = Manifest::parse(HABITS).unwrap().configured(Some(&settings));
        assert!(!fixed.review_settings);
        assert_eq!(fixed.fields.last().unwrap().key, "custom_8");
    }
}
