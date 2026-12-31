use super::*;
use serde_json::Value;
use std::collections::BTreeMap;

pub type History = Vec<(Date, Option<Value>)>;

impl Extensions {
    pub fn history(&self, vault: &Vault) -> History {
        let Some(page) = vault.current().map(|entry| entry.page()) else {
            return vec![];
        };
        let Some(plugin) = self.list.iter().find(|plugin| {
            !plugin.views.is_empty() && !vault.disabled.contains(&plugin.id) && plugin.owns(page)
        }) else {
            return vec![];
        };
        let Some(end) = plugin.date(page) else {
            return vec![];
        };
        let length = plugin.views.iter().map(|view| view.days).max().unwrap_or(0);
        let mut dates: BTreeMap<_, _> = std::iter::successors(Some(end), |d| d.yesterday().ok())
            .take(length)
            .map(|date| (date, None))
            .collect();
        for entry in vault.entries.iter().filter(|e| !vault.hidden(e)) {
            let page = entry.page();
            if entry.file.is_none()
                && let Some(date) = plugin.date(page)
                && let Some(slot) = dates.get_mut(&date)
                && slot.is_none()
            {
                *slot = page.properties.get("kindMeta").cloned();
            }
        }
        dates.into_iter().rev().collect()
    }
}

fn completed(days: &[(Date, Option<Value>)], key: &str) -> usize {
    days.iter()
        .filter(|(_, meta)| meta.as_ref().is_some_and(|m| m[key] == true))
        .count()
}

impl Manifest {
    pub(super) fn show_reports(&self, ui: &mut Ui, history: &History) {
        for (index, report) in self.views.iter().enumerate() {
            let days = &history[..report.days.min(history.len())];
            let fields = report
                .fields
                .iter()
                .filter_map(|key| self.fields.iter().find(|f| &f.key == key))
                .collect::<Vec<_>>();
            ui.add_space(9.);
            ui.separator();
            ui.horizontal(|ui| {
                ui.label(RichText::new(&report.title).strong().size(16.));
                ui.colored_label(
                    MUTED,
                    format!(
                        "{} – {}",
                        days[days.len() - 1].0.strftime("%b %-d"),
                        days[0].0.strftime("%b %-d")
                    ),
                );
            });
            ui.add_space(5.);
            if report.kind == "chart" {
                let width = ui.available_width();
                for field in &fields {
                    let n = completed(days, &field.key);
                    ui.horizontal(|ui| {
                        ui.vertical(|ui| {
                            ui.set_width(width * 0.23);
                            ui.label(&field.label);
                        });
                        let (track, _) = ui.allocate_exact_size(
                            egui::vec2((width * 0.77 - 78.).max(30.), 10.),
                            egui::Sense::hover(),
                        );
                        ui.painter().rect_filled(track, 5., LINE);
                        if n > 0 {
                            let mut fill = track;
                            fill.set_width(track.width() * n as f32 / days.len() as f32);
                            ui.painter().rect_filled(fill, 5., TEAL);
                        }
                        ui.label(format!("{n}/{}", days.len()));
                    });
                }
            } else {
                let column_width =
                    (ui.available_width() / (fields.len() + 1) as f32 - 16.).max(58.);
                egui::ScrollArea::horizontal()
                    .id_salt(("table", index))
                    .show(ui, |ui| {
                        egui::Grid::new(("report", index))
                            .min_col_width(column_width)
                            .striped(true)
                            .spacing([16., 5.])
                            .show(ui, |ui| {
                                ui.colored_label(MUTED, "Date");
                                for field in &fields {
                                    ui.colored_label(MUTED, &field.label);
                                }
                                ui.end_row();
                                for (date, meta) in days {
                                    ui.label(date.strftime("%b %-d").to_string());
                                    for field in &fields {
                                        let Some(meta) = meta else {
                                            ui.colored_label(MUTED, "—");
                                            continue;
                                        };
                                        let value = &meta[&field.key];
                                        if field.kind == "checkbox" {
                                            if value == true {
                                                ui.colored_label(TEAL, "Yes");
                                            } else {
                                                ui.colored_label(MUTED, "No");
                                            }
                                        } else {
                                            let text = value.as_str().unwrap_or_default();
                                            let display = field
                                                .options
                                                .iter()
                                                .find(|s| s.to_lowercase() == text)
                                                .map_or(text, String::as_str);
                                            ui.add(egui::Label::new(display).truncate())
                                                .on_hover_text(display);
                                        }
                                    }
                                    ui.end_row();
                                }
                            });
                    });
                ui.colored_label(MUTED, "—  No entry");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reports_follow_selected_date_and_ignore_unrelated_pages() {
        let mut host = Extensions::default();
        host.list.push(Manifest::parse(HABITS).unwrap());
        let mut vault = Vault::empty("Personal".into());
        for date in ["2024-02-23", "2024-02-29", "2024-03-02", "2024-03-01"] {
            host.list[0]
                .open(&mut vault, date.parse().unwrap())
                .unwrap();
            let e = vault.editor().unwrap();
            e.apply(
                [Command::SetProperty {
                    block: None,
                    key: "kindMeta".into(),
                    value: json!({"date":date,"walk":true,"read":false}),
                }],
                e.selection(),
            )
            .unwrap();
        }
        let days = host.history(&vault);
        assert_eq!(days.len(), 7);
        assert_eq!(days[1].0.to_string(), "2024-02-29");
        assert!(days[2].1.is_none());
        assert_eq!(completed(&days, "walk"), 2);
        assert_eq!(completed(&days, "read"), 0);
        vault.disabled.insert(host.list[0].id.clone());
        assert!(host.history(&vault).is_empty());
    }

    #[test]
    fn validates_report_sources_and_v1_compatibility() {
        let raw = std::str::from_utf8(HABITS).unwrap();
        for invalid in [
            raw.replace("\"apiVersion\": 2", "\"apiVersion\": 1"),
            raw.replace("\"days\": 7", "\"days\": 0"),
            raw.replace("\"daily\"", "\"note\""),
            raw.replace("\"chart\"", "\"script\""),
            raw.replace("\"walk\", \"read\"", "\"bad\", \"read\""),
            raw.replace(", \"type\": \"checkbox\"", ""),
        ] {
            assert!(Manifest::parse(invalid.as_bytes()).is_err());
        }
    }
}
