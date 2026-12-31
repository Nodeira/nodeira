use super::*;
use jiff::{
    Timestamp, ZonedDateTime,
    civil::{Date, DateTime},
};
use nodeira_document::{Block, Editor, Result};
use serde_json::{Value, json};
use workspace::Entry;

const PRIORITIES: [&str; 4] = ["urgent", "high", "normal", "low"];
const REPEATS: [&str; 6] = ["once", "daily", "weekdays", "weekly", "monthly", "yearly"];

#[derive(Default)]
pub struct Organizer {
    pub view: &'static str,
    pub query: String,
    pub kind: Option<&'static str>,
    dialog: Option<Draft>,
    pub done: bool,
    pub all: bool,
    group: usize,
    expanded: Option<Uuid>,
}
pub fn quick(v: &Vault, e: &Entry) -> bool {
    e.file.is_none()
        && !rich::standalone(e.page())
        && !e.page().properties.contains_key("pluginId")
        && v.folders.iter().any(|f| {
            Some(f.id) == e.folder
                && f.parent.is_none()
                && f.name == "Inbox"
                && f.trashed != Some(true)
        })
}
pub fn standalone(e: &Entry) -> bool {
    e.page()
        .properties
        .get("pageType")
        .is_some_and(|v| v == "task")
        && e.page().blocks.len() == 1
        && task(&e.page().blocks[0]).is_some()
}
fn task(b: &Block) -> Option<&Value> {
    b.props
        .get("nodeiraTask")
        .filter(|m| b.kind == "core.check" && m.is_object())
}
impl Organizer {
    pub fn includes(&self, e: &Entry) -> bool {
        self.kind.is_none_or(|k| {
            if let Some(f) = &e.file {
                format!("{:?}", f.kind) == k
            } else if rich::standalone(e.page()) {
                k == "Canvas"
            } else if e.page().properties.contains_key("pluginId") {
                k == "Plugin"
            } else {
                k == "Note"
            }
        })
    }
    pub fn reminder(&mut self, vault: Uuid, value: Value) {
        let mut draft = Draft::new(vault, None, vec![], &value);
        draft.title = value["label"].as_str().unwrap_or_default().into();
        draft.reminder = Some(value);
        self.dialog = Some(draft);
    }
}

fn local(value: &Value, zone: &str) -> String {
    value
        .as_str()
        .and_then(|s| s.parse::<Timestamp>().ok())
        .and_then(|t| t.in_tz(zone).ok())
        .map(|z| z.strftime("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_default()
}
fn zone() -> String {
    ZonedDateTime::now()
        .time_zone()
        .iana_name()
        .unwrap_or("UTC")
        .to_owned()
}
fn advance(m: &mut Value, now: Timestamp) -> Option<()> {
    let due = m["date"].as_str()?.parse::<Date>().ok()?;
    let anchor = m["anchor"].as_str()?.parse::<Date>().ok()?;
    let tz = m["zone"].as_str()?;
    let base = now.in_tz(tz).ok()?.date().max(due);
    let mut day = base.tomorrow().ok()?;
    for _ in 0..367 {
        let ok = match m["frequency"].as_str()? {
            "daily" => true,
            "weekdays" => day.weekday().to_monday_one_offset() <= 5,
            "weekly" => day.weekday() == anchor.weekday(),
            "monthly" | "yearly" => {
                (m["frequency"] == "monthly" || day.month() == anchor.month())
                    && day.day() == anchor.day().min(day.last_of_month().day())
            }
            _ => return None,
        };
        if ok {
            break;
        }
        day = day.tomorrow().ok()?;
    }
    if let Some(at) = m["remindAt"].as_str().filter(|s| !s.is_empty()) {
        let alarm = at.parse::<Timestamp>().ok()?.in_tz(tz).ok()?;
        let delta = day.since(due).ok()?;
        m["remindAt"] = json!(alarm.checked_add(delta).ok()?.timestamp().to_string());
    }
    m["date"] = json!(day.to_string());
    Some(())
}
pub fn toggle(e: &mut Editor, id: Uuid, on: bool) -> Result<()> {
    let b = e
        .page()
        .blocks
        .iter()
        .find(|b| b.id == id)
        .ok_or(nodeira_document::Error::Missing(id))?;
    let mut edits = vec![];
    let repeat = on
        && task(b).is_some_and(|m| {
            m["frequency"]
                .as_str()
                .is_some_and(|s| !s.is_empty() && s != "once")
        });
    if repeat {
        let mut m = b.props["nodeiraTask"].clone();
        advance(&mut m, Timestamp::now())
            .ok_or(nodeira_document::Error::Invalid("task schedule"))?;
        edits.push(Command::SetProperty {
            block: Some(id),
            key: "nodeiraTask".into(),
            value: m,
        });
    }
    edits.push(Command::SetProperty {
        block: Some(id),
        key: "checked".into(),
        value: (on && !repeat).into(),
    });
    e.apply(edits, e.selection())
}
#[derive(Clone)]
struct Draft {
    vault: Uuid,
    page: Option<Uuid>,
    items: Vec<Block>,
    title: String,
    priority: String,
    date: String,
    alarm: String,
    repeat: String,
    zone: String,
    reminder: Option<Value>,
    error: String,
    editable: bool,
}
impl Draft {
    fn new(vault: Uuid, page: Option<Uuid>, items: Vec<Block>, m: &Value) -> Self {
        let tz = m["zone"].as_str().map(String::from).unwrap_or_else(zone);
        let alarm = local(m.get("due").unwrap_or(&m["remindAt"]), &tz);
        Self {
            vault,
            page,
            title: items
                .iter()
                .filter_map(|b| b.text().ok())
                .collect::<Vec<_>>()
                .join("\n"),
            items,
            priority: m["priority"].as_str().unwrap_or("normal").into(),
            date: m["date"].as_str().unwrap_or_default().into(),
            repeat: m["frequency"].as_str().unwrap_or("once").into(),
            zone: tz,
            alarm,
            reminder: None,
            error: String::new(),
            editable: page.is_none(),
        }
    }
    fn save(&self, app: &mut Desktop, remove: bool) -> std::result::Result<(), String> {
        let v = app
            .vaults
            .iter_mut()
            .find(|v| v.id == self.vault)
            .ok_or("Vault unavailable")?;
        let at = if remove || self.alarm.trim().is_empty() {
            String::new()
        } else {
            let dt = format!("{}:00", self.alarm.trim())
                .parse::<DateTime>()
                .map_err(|_| "Enter YYYY-MM-DD HH:MM")?;
            if !(2000..=9900).contains(&dt.date().year()) {
                return Err("Check reminder year".into());
            }
            dt.in_tz(&self.zone)
                .map_err(|_| "Invalid time zone")?
                .timestamp()
                .to_string()
        };
        if let Some(r) = &self.reminder {
            if self.title.trim().is_empty() || at.is_empty() {
                return Err("Enter a title and reminder time".into());
            }
            let mut next = r.clone();
            next["label"] = json!(self.title);
            next["vault"] = json!(self.vault);
            next["due"] = json!(at);
            next["frequency"] = json!(self.repeat);
            next["zone"] = json!(self.zone);
            app.services.remind(app.sync.as_ref(), "save", next);
            return Ok(());
        }
        if !remove
            && (!self.date.is_empty() || self.repeat != "once")
            && !self
                .date
                .parse::<Date>()
                .is_ok_and(|d| (1..=9900).contains(&d.year()))
        {
            return Err("Enter a valid date for repeats".into());
        }
        let original = self.items.first().and_then(task);
        let anchor = original
            .filter(|m| m["date"] == self.date)
            .and_then(|m| m["anchor"].as_str())
            .unwrap_or(&self.date);
        let m = json!({"date":self.date,"priority":self.priority,"anchor":anchor,"zone":self.zone,"remindAt":at,"frequency":self.repeat});
        if self.editable && self.title.trim().is_empty() {
            return Err("Enter a title".into());
        }
        if let Some(id) = self.page {
            let entry = v
                .entries
                .iter_mut()
                .find(|e| e.page().id == id && e.trashed != Some(true))
                .ok_or("Page unavailable")?;
            let mut page = entry.page().clone();
            for old in &self.items {
                let b = page
                    .blocks
                    .iter_mut()
                    .find(|b| **b == *old)
                    .ok_or("The checklist changed. Reopen it.")?;
                if remove {
                    b.props.remove("nodeiraTask");
                } else {
                    b.props.insert("nodeiraTask".into(), m.clone());
                    if self.editable && self.title != old.text().unwrap_or_default() {
                        b.content = Block::paragraph(&self.title).content;
                    }
                }
            }
            entry.editor.restore(page).map_err(|e| e.to_string())?;
        } else {
            let mut p = workspace::page("", "");
            p.properties.insert("pageType".into(), json!("task"));
            let mut b = workspace::check(self.title.trim(), false);
            b.props.insert("nodeiraTask".into(), m);
            p.blocks = vec![b];
            v.add(None, p).map_err(|e| e.to_string())?;
        }
        Ok(())
    }
}
pub fn flag(ui: &mut Ui, e: &Editor, index: usize, pos: egui::Pos2) {
    let page = e.page();
    let b = &page.blocks[index];
    let meta = task(b);
    let rect = egui::Rect::from_center_size(pos, egui::vec2(21., 20.));
    let response = ui
        .place(
            rect,
            egui::Button::new(RichText::new("⚑").color(if meta.is_some() { TEAL } else { MUTED }))
                .frame(false),
        )
        .on_hover_text(if meta.is_some() {
            "Edit task"
        } else {
            "Promote to task"
        });
    let mut targets = response.clicked().then(|| vec![b.clone()]);
    if index == 0 || page.blocks[index - 1].kind != "core.check" {
        let items: Vec<_> = page.blocks[index..]
            .iter()
            .take_while(|b| b.kind == "core.check")
            .filter(|b| task(b).is_none() && b.text().is_ok_and(|s| !s.trim().is_empty()))
            .collect();
        if items.len() > 1
            && ui
                .place(
                    egui::Rect::from_min_size(rect.right_top(), egui::vec2(116., 20.)),
                    egui::Button::new(format!("Promote all ({})", items.len())).small(),
                )
                .clicked()
        {
            targets = Some(items.into_iter().cloned().collect());
        }
    }
    if let Some(items) = targets {
        ui.data_mut(|d| d.insert_temp(egui::Id::unique("task request"), (page.id, items)));
    }
}

impl Desktop {
    pub fn organizer_dialog(&mut self, ui: &mut Ui) {
        if let Some((page, items)) =
            ui.data_mut(|d| d.remove_temp::<(Uuid, Vec<Block>)>(egui::Id::unique("task request")))
        {
            let m = items.first().and_then(task).cloned().unwrap_or_default();
            self.organizer.dialog = Some(Draft::new(
                self.vaults[self.active].id,
                Some(page),
                items,
                &m,
            ));
        }
        let Some(mut d) = self.organizer.dialog.take() else {
            return;
        };
        let mut close = false;
        let response = egui::Modal::new(egui::Id::unique("schedule")).show(ui.ctx(), |ui| {
            ui.set_width(365.);
            let reminder = d.reminder.is_some();
            ui.heading(if reminder {
                "Reminder".to_owned()
            } else if d.items.len() > 1 {
                format!("Promote {} items", d.items.len())
            } else {
                "Task".into()
            });
            if d.editable {
                ui.label("Title");
                ui.text_edit_singleline(&mut d.title);
            } else {
                egui::ScrollArea::vertical()
                    .max_height(110.)
                    .show(ui, |ui| ui.label(&d.title));
            }
            if !reminder {
                ui.label("Due date · YYYY-MM-DD");
                ui.text_edit_singleline(&mut d.date);
                ui.horizontal(|ui| {
                    if ui.button("Today").clicked() {
                        d.date = ZonedDateTime::now().date().to_string()
                    }
                    if ui.button("Tomorrow").clicked() {
                        d.date = ZonedDateTime::now().date().tomorrow().unwrap().to_string()
                    }
                    if ui.button("Clear").clicked() {
                        d.date.clear()
                    }
                });
                ui.label("Priority");
                ui.horizontal(|ui| {
                    for p in PRIORITIES {
                        ui.selectable_value(&mut d.priority, p.into(), p);
                    }
                });
            }
            ui.label("Repeat");
            egui::ComboBox::from_id_salt("repeat")
                .selected_text(&d.repeat)
                .show_ui(ui, |ui| {
                    for r in REPEATS {
                        ui.selectable_value(&mut d.repeat, r.into(), r);
                    }
                });
            ui.label(format!("Reminder · YYYY-MM-DD HH:MM · {}", d.zone));
            ui.text_edit_singleline(&mut d.alarm);
            ui.horizontal(|ui| {
                if ui.button("In 15 minutes").clicked() {
                    d.alarm = local(&json!(snooze()), &d.zone);
                }
                if ui.button("Clear").clicked() {
                    d.alarm.clear()
                }
            });
            if !d.error.is_empty() {
                ui.colored_label(Color32::LIGHT_RED, &d.error);
            }
            let remove = !d.editable
                && d.items.first().and_then(task).is_some()
                && ui.button("Return to checklist").clicked();
            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                if ui.button("Save").clicked() || remove {
                    match d.save(self, remove) {
                        Ok(()) => close = true,
                        Err(err) => d.error = err,
                    }
                }
                if ui.button("Cancel").clicked() {
                    close = true
                }
            });
        });
        if !close && !response.should_close() {
            self.organizer.dialog = Some(d)
        }
    }
    pub fn organize(&mut self, ui: &mut Ui) -> Result<()> {
        let view = self.organizer.view;
        let o = &mut self.organizer;
        let vault = self.vaults[self.active].id;
        let quick_view = view == "Quick Notes";
        let alarms = view == "Reminders";
        ui.add_space(12.);
        ui.horizontal(|ui| {
            if ui.button("Back").clicked() {
                o.view = ""
            }
            ui.heading(view);
            if quick_view {
                if ui.button("New quick note").clicked() {
                    self.start_capture = true;
                    o.view = "";
                }
            } else if alarms {
                if ui.button("New reminder").clicked() {
                    o.reminder(vault, json!({}));
                }
                if ui.button("Refresh").clicked() {
                    self.services.fetch(self.sync.as_ref(), "reminders", None);
                }
            } else if ui.button("New task").clicked() {
                o.dialog = Some(Draft::new(vault, None, vec![], &Value::Null));
            }
        });
        ui.horizontal_wrapped(|ui| {
            ui.add(egui::TextEdit::singleline(&mut o.query).hint_text(format!("Search {view}")));
            if !quick_view {
                ui.checkbox(&mut o.done, "Completed");
                ui.checkbox(&mut o.all, "All vaults");
                if !alarms {
                    for (index, name) in ["Due date", "Priority", "Vault", "Source note"]
                        .iter()
                        .enumerate()
                    {
                        ui.selectable_value(&mut o.group, index, *name);
                    }
                }
            }
        });
        ui.separator();
        let mut open = None;
        let query = o.query.to_lowercase();
        egui::ScrollArea::vertical()
            .id_salt(view)
            .show(ui, |ui| -> Result<()> {
                if quick_view {
                    let v = &mut self.vaults[self.active];
                    let mut ids = v
                        .entries
                        .iter()
                        .filter(|e| {
                            quick(v, e) && !v.hidden(e) && search::searchable(e).contains(&query)
                        })
                        .map(|e| (!e.pinned(), e.page().id))
                        .collect::<Vec<_>>();
                    ids.sort_by_key(|x| x.0);
                    for (_, id) in ids {
                        let entry = v.entries.iter_mut().find(|e| e.page().id == id).unwrap();
                        ui.push_id(id, |ui| -> Result<()> {
                            let pinned = entry.pinned();
                            ui.horizontal(|ui| {
                                if ui
                                    .selectable_label(o.expanded == Some(id), entry.name())
                                    .clicked()
                                {
                                    o.expanded = (o.expanded != Some(id)).then_some(id);
                                }
                                if ui.button(if pinned { "Unpin" } else { "Pin" }).clicked() {
                                    let _ = entry.editor.apply(
                                        [Command::SetProperty {
                                            block: None,
                                            key: "pinned".into(),
                                            value: (!pinned).into(),
                                        }],
                                        entry.editor.selection(),
                                    );
                                }
                                if ui.button("Open").clicked() {
                                    open = Some((self.active, id));
                                }
                                if ui.button("Trash").clicked() {
                                    entry.trashed = Some(true);
                                }
                            });
                            if o.expanded == Some(id) {
                                let e = &mut entry.editor;
                                let mut title = e.page().title.clone();
                                if ui
                                    .add(egui::TextEdit::singleline(&mut title).hint_text("Title"))
                                    .changed()
                                {
                                    let mut p = e.page().clone();
                                    p.title = title;
                                    e.restore(p)?;
                                }
                                for i in 0..e.page().blocks.len() {
                                    let b = e.page().blocks[i].clone();
                                    if !b.editable_text() {
                                        continue;
                                    }
                                    let mut text = b.text()?;
                                    let bid = b.id;
                                    let mut checked =
                                        b.props.get("checked") == Some(&Value::Bool(true));
                                    let is_check = b.kind == "core.check";
                                    let mut toggle_item = false;
                                    ui.horizontal(|ui| {
                                        if is_check {
                                            toggle_item = ui.checkbox(&mut checked, "").changed();
                                        }
                                        if b.kind == "core.bullet" {
                                            ui.label("•");
                                        }
                                        if ui.text_edit_singleline(&mut text).changed() {
                                            let mut p = e.page().clone();
                                            p.blocks[i].content = Block::paragraph(&text).content;
                                            let _ = e.restore(p);
                                        }
                                        if is_check {
                                            let pos =
                                                ui.next_widget_position() + egui::vec2(12., 10.);
                                            flag(ui, e, i, pos);
                                        }
                                    });
                                    if toggle_item {
                                        toggle(e, bid, checked)?;
                                    }
                                }
                                ui.horizontal(|ui| {
                                    for (label, kind) in [
                                        ("+ Checkbox", "core.check"),
                                        ("+ Bullet", "core.bullet"),
                                        ("+ Line", "core.paragraph"),
                                    ] {
                                        if ui.button(label).clicked() {
                                            let mut p = e.page().clone();
                                            let mut b = if kind == "core.check" {
                                                workspace::check("", false)
                                            } else {
                                                Block::paragraph("")
                                            };
                                            b.kind = kind.into();
                                            p.blocks.push(b);
                                            let _ = e.restore(p);
                                        }
                                    }
                                });
                            } else {
                                ui.label(
                                    entry
                                        .page()
                                        .blocks
                                        .iter()
                                        .take(3)
                                        .filter_map(|b| b.text().ok())
                                        .collect::<Vec<_>>()
                                        .join("\n"),
                                );
                            }
                            ui.separator();
                            Ok(())
                        })
                        .inner?;
                    }
                    return Ok(());
                }
                if alarms {
                    self.services
                        .alerts(ui, self.sync.as_ref(), o, vault, &self.vaults, &mut open);
                }
                let mut rows = vec![];
                for (vi, v) in self.vaults.iter().enumerate() {
                    if !o.all && vi != self.active {
                        continue;
                    }
                    for e in v
                        .entries
                        .iter()
                        .filter(|e| !v.hidden(e) && e.file.is_none())
                    {
                        for b in &e.page().blocks {
                            let Some(m) = task(b) else { continue };
                            if (b.props.get("checked") == Some(&Value::Bool(true))) != o.done {
                                continue;
                            }
                            let date = m["date"]
                                .as_str()
                                .filter(|s| !s.is_empty())
                                .unwrap_or("No due date");
                            let priority = m["priority"].as_str().unwrap_or("normal");
                            let alarm = local(&m["remindAt"], &zone());
                            if alarms && alarm.is_empty() {
                                continue;
                            }
                            let title = b.text().unwrap_or_default();
                            if !format!("{} {title}", e.name())
                                .to_lowercase()
                                .contains(&query)
                            {
                                continue;
                            }
                            let source = if standalone(e) {
                                "Standalone"
                            } else {
                                e.name()
                            };
                            let group = match o.group {
                                1 => priority,
                                2 => &v.name,
                                3 => source,
                                _ => date,
                            };
                            let rank = PRIORITIES.iter().position(|p| *p == priority).unwrap_or(2);
                            rows.push((
                                (
                                    if o.group == 1 { rank } else { 0 },
                                    group.to_owned(),
                                    date.to_owned(),
                                    rank,
                                ),
                                vi,
                                e.page().id,
                                b.clone(),
                                title,
                                priority.to_owned(),
                                alarm,
                                standalone(e),
                                source.to_owned(),
                            ));
                        }
                    }
                }
                rows.sort_by(|a, b| a.0.cmp(&b.0));
                let mut prev = String::new();
                for ((_, group, date, _), vi, id, b, title, priority, alarm, single, source) in rows
                {
                    if group != prev {
                        ui.colored_label(TEAL, &group);
                        prev = group;
                    }
                    let v = &mut self.vaults[vi];
                    let Some(e) = v.entries.iter_mut().find(|e| e.page().id == id) else {
                        continue;
                    };
                    ui.push_id((id, b.id), |ui| {
                        ui.horizontal_wrapped(|ui| -> Result<()> {
                            let mut checked = o.done;
                            if ui.checkbox(&mut checked, "").changed() {
                                toggle(&mut e.editor, b.id, checked)?;
                            }
                            if ui.button(&title).clicked() {
                                let mut draft =
                                    Draft::new(v.id, Some(id), vec![b.clone()], task(&b).unwrap());
                                draft.editable = single;
                                o.dialog = Some(draft);
                            }
                            ui.label(format!("{priority} · {date}  {alarm}"));
                            if !single && ui.link(source).clicked() {
                                open = Some((vi, id));
                            }
                            if single && ui.button("Trash").clicked() {
                                e.trashed = Some(true);
                            }
                            if alarms && !o.done && ui.button("+15 min").clicked() {
                                let mut m = task(&b).unwrap().clone();
                                m["remindAt"] = json!(snooze());
                                e.editor.apply(
                                    [Command::SetProperty {
                                        block: Some(b.id),
                                        key: "nodeiraTask".into(),
                                        value: m,
                                    }],
                                    e.editor.selection(),
                                )?;
                            }
                            Ok(())
                        })
                        .inner
                    })
                    .inner?;
                }
                Ok(())
            })
            .inner?;
        if let Some((vi, id)) = open {
            self.switch(vi);
            self.vaults[vi].open(id);
        }
        Ok(())
    }
}
pub fn snooze() -> String {
    Timestamp::now()
        .checked_add(jiff::SignedDuration::from_secs(900))
        .unwrap()
        .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn calendar_repeats_preserve_local_time_and_anchor() {
        let mut m = json!({"date":"2026-03-07","anchor":"2026-03-07","zone":"America/New_York","frequency":"daily","remindAt":"2026-03-07T14:00:00Z"});
        advance(&mut m, "2026-03-07T18:00:00Z".parse().unwrap()).unwrap();
        assert_eq!(m["date"], "2026-03-08");
        assert_eq!(m["remindAt"], "2026-03-08T13:00:00Z");
        let mut m =
            json!({"date":"2027-01-31","anchor":"2027-01-31","zone":"UTC","frequency":"monthly"});
        for expected in ["2027-02-28", "2027-03-31"] {
            advance(&mut m, "2027-01-10T18:00:00Z".parse().unwrap()).unwrap();
            assert_eq!(m["date"], expected);
        }
    }
    #[test]
    fn promote_and_demote_are_single_undo_steps() {
        let mut app = Desktop::new().unwrap();
        let v = &mut app.vaults[0];
        let mut page = workspace::page("List", "");
        page.blocks = vec![
            workspace::check("Milk", false),
            workspace::check("Tea", true),
        ];
        let mut draft = Draft::new(v.id, Some(page.id), page.blocks.clone(), &Value::Null);
        let id = v.add(None, page).unwrap();
        draft.priority = "urgent".into();
        draft.save(&mut app, false).unwrap();
        let v = &mut app.vaults[0];
        v.open(id);
        let editor = v.editor().unwrap();
        assert!(
            editor
                .page()
                .blocks
                .iter()
                .all(|b| task(b).unwrap()["priority"] == "urgent")
        );
        assert_eq!(editor.page().blocks[1].props["checked"], true);
        assert!(editor.undo());
        assert!(editor.page().blocks.iter().all(|b| task(b).is_none()));
        assert!(editor.redo());
        draft.items = editor.page().blocks.clone();
        draft.save(&mut app, true).unwrap();
        assert!(
            app.vaults[0]
                .get(id)
                .unwrap()
                .page()
                .blocks
                .iter()
                .all(|b| task(b).is_none())
        );
    }
}
