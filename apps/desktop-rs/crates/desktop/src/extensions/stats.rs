use super::*;
use serde_json::Value;
use std::collections::BTreeMap;

const COLORS: [u32; 8] = [
    0x63dbc4, 0xa8bafa, 0xffcc80, 0xdfa5fa, 0xff999f, 0x8ed4ff, 0xb6de81, 0xfaa97d,
];

#[derive(Clone, PartialEq, Eq)]
struct Category(String, usize);

impl Category {
    fn color(&self) -> Color32 {
        let [_, r, g, b] = COLORS[self.1 % COLORS.len()].to_be_bytes();
        Color32::from_rgb(r, g, b)
    }
}

impl Field {
    fn category(&self, meta: &Value) -> Option<Category> {
        let raw = &meta[&self.key];
        if self.kind == "checkbox" {
            return Some(if raw.as_bool()? {
                Category("Yes".into(), 0)
            } else {
                Category("No".into(), 1)
            });
        }
        let value = raw.as_str()?.trim();
        if value.is_empty() {
            return None;
        }
        if let Some(i) = (0..self.options.len()).find(|i| self.stored(*i) == value) {
            return Some(Category(self.options[i].clone(), i));
        }
        let label = if self.options.is_empty() && self.retired.is_empty() {
            value.to_string()
        } else {
            self.display(value)
        };
        let index = value.bytes().fold(0usize, |n, b| (n * 31 + b as usize) & 7);
        Some(Category(label, index))
    }
}

#[derive(Clone)]
struct Stats {
    month: Date,
    key: String,
    filter: Option<Category>,
}

impl Manifest {
    fn stats_month(
        &self,
        v: &Vault,
        month: Date,
        field: &Field,
    ) -> BTreeMap<Date, Option<Category>> {
        let mut values = BTreeMap::new();
        for entry in v.entries.iter().filter(|e| !v.hidden(e)) {
            let page = entry.page();
            if entry.file.is_none()
                && let Some(day) = self.date(page)
                && day.first_of_month() == month
            {
                values
                    .entry(day)
                    .or_insert_with(|| field.category(&page.properties["kindMeta"]));
            }
        }
        values
    }

    pub(super) fn journal_stats(&self, ui: &mut Ui, v: &Vault, today: Date) -> Option<Date> {
        let id = egui::Id::unique(("journal-stats", v.id));
        let mut state = if ui.button("Journal stats").clicked() {
            Stats {
                month: v.month.unwrap_or(today).first_of_month(),
                key: "mood".into(),
                filter: None,
            }
        } else {
            ui.data_mut(|d| d.get_temp::<Stats>(id))?
        };
        let mut open = None;
        let mut close = false;
        let response = egui::Modal::new(id)
            .area(egui::Modal::default_area(id).default_height(605.))
            .show(ui.ctx(), |ui| {
                ui.set_width(470.);
                ui.horizontal(|ui| {
                    ui.heading("Journal stats");
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        close = ui.button("Done").clicked();
                    });
                });
                ui.separator();
                ui.horizontal(|ui| {
                    if ui.button("◀").clicked()
                        && let Ok(date) = state.month.yesterday()
                    {
                        state.month = date.first_of_month();
                        state.filter = None;
                    }
                    ui.label(RichText::new(state.month.strftime("%B %Y").to_string()).strong());
                    if ui.button("▶").clicked()
                        && let Ok(date) = state.month.last_of_month().tomorrow()
                    {
                        state.month = date;
                        state.filter = None;
                    }
                    let field = self
                        .fields
                        .iter()
                        .find(|f| f.key == state.key)
                        .unwrap_or(&self.fields[0]);
                    egui::ComboBox::from_id_salt("metric")
                        .width(214.)
                        .selected_text(&field.label)
                        .show_ui(ui, |ui| {
                            for field in &self.fields {
                                if ui
                                    .selectable_value(
                                        &mut state.key,
                                        field.key.clone(),
                                        &field.label,
                                    )
                                    .changed()
                                {
                                    state.filter = None;
                                }
                            }
                        });
                });
                let field = self
                    .fields
                    .iter()
                    .find(|f| f.key == state.key)
                    .unwrap_or(&self.fields[0]);
                let days = self.stats_month(v, state.month, field);
                if !days.values().any(|value| value == &state.filter) {
                    state.filter = None;
                }
                egui::ScrollArea::vertical()
                    .max_height((ui.ctx().content_rect().height() - 160.).min(510.))
                    .min_scrolled_height((ui.ctx().content_rect().height() - 160.).min(465.))
                    .show(ui, |ui| {
                        ui.add_space(8.);
                        egui::Grid::new("stats-days")
                            .num_columns(7)
                            .spacing([5., 4.])
                            .show(ui, |ui| {
                                for label in ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] {
                                    ui.colored_label(MUTED, label);
                                }
                                ui.end_row();
                                let offset = state.month.weekday().to_monday_zero_offset();
                                for _ in 0..offset {
                                    ui.label("");
                                }
                                let mut day = state.month;
                                loop {
                                    let value = days.get(&day).and_then(Option::as_ref);
                                    let color = value
                                        .filter(|v| state.filter.as_ref().is_none_or(|f| f == *v))
                                        .map_or(LINE, Category::color);
                                    let text = RichText::new(day.day().to_string())
                                        .color(if color != LINE { BG } else { MUTED });
                                    let response = ui.add_enabled(
                                        days.contains_key(&day),
                                        egui::Button::new(text)
                                            .fill(color)
                                            .min_size(egui::vec2(60., 26.)),
                                    );
                                    if response.clicked() {
                                        open = Some(day);
                                    }
                                    if let Some(value) = value {
                                        response.on_hover_text(&value.0);
                                    }
                                    if day.weekday().to_monday_zero_offset() == 6 {
                                        ui.end_row();
                                    }
                                    if day == state.month.last_of_month() {
                                        break;
                                    }
                                    day = day.tomorrow().unwrap();
                                }
                            });
                        ui.add_space(10.);
                        let mut counts: Vec<(&Category, usize)> = vec![];
                        let mut total = 0;
                        for value in days.values().flatten() {
                            total += 1;
                            if let Some((_, n)) = counts.iter_mut().find(|(cat, _)| *cat == value) {
                                *n += 1;
                            } else {
                                counts.push((value, 1));
                            }
                        }
                        counts.sort_by_key(|(_, n)| std::cmp::Reverse(*n));
                        if total == 0 {
                            ui.colored_label(MUTED, "No values recorded this month");
                        } else {
                            ui.colored_label(
                                MUTED,
                                format!(
                                    "{total} days recorded · Select a value to highlight its days"
                                ),
                            );
                        }
                        for (cat, n) in counts {
                            ui.horizontal(|ui| {
                                let selected = state.filter.as_ref() == Some(cat);
                                let response = ui
                                    .add_sized(
                                        [145., 22.],
                                        egui::Button::selectable(
                                            selected,
                                            RichText::new(&cat.0).color(INK),
                                        )
                                        .truncate(),
                                    )
                                    .on_hover_text(&cat.0);
                                let (track, bar) = ui.allocate_exact_size(
                                    egui::vec2(254., 10.),
                                    egui::Sense::click(),
                                );
                                if response.clicked() || bar.clicked() {
                                    state.filter = (!selected).then(|| cat.clone());
                                }
                                ui.painter().rect_filled(track, 4., LINE);
                                let mut fill = track;
                                fill.set_width(track.width() * n as f32 / total as f32);
                                ui.painter().rect_filled(fill, 4., cat.color());
                                ui.colored_label(cat.color(), format!("{n:2}"));
                            });
                        }
                    });
            });
        if close || open.is_some() || response.should_close() {
            ui.data_mut(|d| d.remove::<Stats>(id));
        } else {
            ui.data_mut(|d| d.insert_temp(id, state));
        }
        open
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn monthly_stats_skip_gaps_and_use_configured_labels() {
        let mut journal = Manifest::parse(include_bytes!(
            "../../../../../../packages/plugin-spec/bundled/journal.json"
        ))
        .unwrap()
        .configured(None);
        let mut v = Vault::empty("Sample".into());
        for date in ["2024-02-01", "2024-02-29", "2024-03-01"] {
            journal.open(&mut v, date.parse().unwrap()).unwrap();
            let e = v.editor().unwrap();
            e.apply(
                [Command::SetProperty {
                    block: None,
                    key: "kindMeta".into(),
                    value: json!({"date":date,"mood":"great"}),
                }],
                e.selection(),
            )
            .unwrap();
        }
        journal.fields[0].options[0] = "Delighted".into();
        let days = journal.stats_month(&v, "2024-02-01".parse().unwrap(), &journal.fields[0]);
        assert_eq!(days.len(), 2);
        assert!(days.values().flatten().all(|cat| cat.0 == "Delighted"));
        journal.fields[0].options.clear();
        journal.fields[0]
            .retired
            .insert("great".into(), "Delighted".into());
        let days = journal.stats_month(&v, "2024-02-01".parse().unwrap(), &journal.fields[0]);
        assert!(
            days.values()
                .flatten()
                .all(|cat| cat.0 == "Delighted · Removed")
        );
        let field: Field =
            serde_json::from_value(json!({"type":"checkbox","key":"ran","label":"Ran"})).unwrap();
        assert!(field.category(&json!({})).is_none());
        assert_eq!(field.category(&json!({"ran":false})).unwrap().0, "No");
    }
}
