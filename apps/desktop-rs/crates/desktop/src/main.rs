#![cfg_attr(target_os = "windows", windows_subsystem = "windows")]

mod batch;
mod block_commands;
mod capture;
mod continuous;
mod direct;
mod explorer;
mod extensions;
mod files;
mod history;
mod links;
mod markdown;
mod merge;
mod organizer;
mod palette;
mod paper;
mod plugins;
mod portable;
mod rich;
mod search;
mod services;
mod store;
mod sync;
mod tree;
mod workspace;
use craft_behavior::IconId;
use workspace::{Vault, View};

use craft_ui_widgets::{
    buttons::{Button, IconButton},
    contract::{Props as _, Show as _},
    display::Icon,
};
use eframe::egui::{self, Color32, Frame, Key, Modifiers, RichText, Ui};
use nodeira_document::{Command, Uuid};
use std::sync::Arc;

const INK: Color32 = Color32::from_rgb(229, 235, 242);
const MUTED: Color32 = Color32::from_rgb(158, 172, 188);
const TEAL: Color32 = Color32::from_rgb(100, 218, 190);
const BG: Color32 = Color32::from_rgb(28, 32, 38);
const NAV: Color32 = Color32::from_rgb(23, 27, 32);
const RAIL: Color32 = Color32::from_rgb(18, 22, 27);
const LINE: Color32 = Color32::from_rgb(48, 53, 61);
const SELECT: Color32 = Color32::from_rgb(31, 58, 56);
const CHECKLIST: &[u8] =
    include_bytes!("../../../../../packages/document-spec/fixtures/valid/checklist.json");

fn main() -> eframe::Result {
    let result = launch();
    #[cfg(windows)]
    if let Err(err) = &result {
        rfd::MessageDialog::new()
            .set_level(rfd::MessageLevel::Error)
            .set_title("Nodeira could not start")
            .set_description(err.to_string())
            .show();
    }
    result
}

fn launch() -> eframe::Result {
    if std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--recover-profile")) {
        if let Err(err) = sync::recovery::command() {
            eprintln!("Profile recovery failed · {err}");
            std::process::exit(1);
        }
        return Ok(());
    }
    if matches!(
        std::env::args_os()
            .nth(1)
            .as_deref()
            .and_then(|v| v.to_str()),
        Some("--export-vault" | "--restore-vault")
    ) {
        if let Err(e) = portable::command() {
            eprintln!("Vault operation failed · {e}");
            std::process::exit(1);
        }
        return Ok(());
    }
    let markdown = std::env::args_os()
        .skip_while(|arg| arg != "--markdown")
        .nth(1)
        .map(std::path::PathBuf::from);
    let capture = std::env::args_os().any(|a| a == "--capture");
    #[cfg(unix)]
    if capture && capture::forward() {
        return Ok(());
    }
    #[cfg(windows)]
    let paired = match sync::windows::startup().map_err(eframe::Error::AppCreation)? {
        sync::windows::Startup::Cancelled => return Ok(()),
        sync::windows::Startup::Open(client) => client,
    };
    let viewport = egui::ViewportBuilder::default()
        .with_app_id("nodeira-native")
        .with_inner_size([1140., 740.])
        .with_min_inner_size([680., 480.]);
    eframe::run_native(
        "Nodeira",
        eframe::NativeOptions {
            viewport,
            ..Default::default()
        },
        Box::new(move |cc| {
            cc.egui_ctx.set_theme(egui::Theme::Dark);
            craft_ui_widgets::install(
                &cc.egui_ctx,
                craft_ui_widgets::InstallSpec::new(
                    Default::default(),
                    Arc::new(craft_window::system::NoWindows),
                ),
            )?;
            if let Some(provider) = craft_ui_contract::fonts::system_font_provider("en") {
                cc.egui_ctx.add_font_provider(provider);
            }
            let mut app = if let Some(account) = sync::account::Account::load()? {
                let mut app = Desktop::open_profile(
                    &cc.egui_ctx,
                    account.profile()?,
                    Some(account.client()?),
                    capture,
                )?;
                app.login.active = true;
                app.login.origin = account.origin().to_owned();
                app
            } else {
                #[cfg(not(windows))]
                let (profile, client) = (store::profile()?, sync::Client::configured()?);
                #[cfg(windows)]
                let (profile, client) = (store::profile_for(paired.is_some())?, paired);
                Desktop::open_profile(&cc.egui_ctx, profile, client, capture)?
            };
            if let Some((kind, dir)) = batch::argument() {
                app.start_batch(kind, dir);
            }
            if markdown.is_some() && !capture {
                app.open_markdown(markdown);
            }
            Ok(Box::new(app))
        }),
    )
}

fn glyph(ui: &mut Ui, name: &'static str) {
    Icon::new(IconId::new(name).into()).show(ui);
}
// The text field retains keyboard focus while arrows change a menu selection.
// Publish the highlighted item on the stable help row for assistive technology.
fn menu_status(row: egui::Response, label: &str, index: usize, total: usize) {
    row.ctx.accesskit_node_builder(row.id, |node| {
        node.set_role(egui::Role::Status);
        node.set_live(egui::accesskit::Live::Polite);
        node.set_label(if total == 0 {
            label.to_owned()
        } else {
            format!("{label}, {} of {total}", index + 1)
        });
    });
}

fn tool(ui: &mut Ui, name: &'static str, label: &str) -> bool {
    let out = IconButton::new(IconId::new(name))
        .label(label.to_owned())
        .id_salt((name, label.to_owned()))
        .show(ui);
    out.response.clone().on_hover_text(label);
    out.clicked()
}
fn section(ui: &mut Ui, name: &'static str, title: &str) {
    ui.horizontal(|ui| {
        glyph(ui, name);
        ui.label(RichText::new(title).strong().size(15.).color(INK));
    });
}
fn right(ui: &mut Ui, add: impl FnOnce(&mut Ui)) {
    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), add);
}
fn search_id(index: usize) -> egui::Id {
    egui::Id::unique(("vault-search", index))
}

#[derive(PartialEq, Clone, Copy)]
enum Prompt {
    Vault,
    Folder,
    Page,
    Canvas,
    Task,
}
struct Desktop {
    organizer: organizer::Organizer,
    services: services::Services,
    store: Option<store::Store>,
    batch: Option<batch::Review>,
    history: Option<history::Browser>,
    links: Option<links::Browser>,
    palette: Option<palette::Palette>,
    capture_draft: Option<capture::Draft>,
    start_capture: bool,
    capture_rx: Option<std::sync::mpsc::Receiver<()>>,
    login: sync::account::Login,
    sync: Option<sync::Sync>,
    files: files::Viewer,
    local: Option<direct::LocalFile>,
    local_visible: bool,
    extensions: extensions::Extensions,
    theme: craft_ui_contract::runtime::env::RootEnv,
    vaults: Vec<Vault>,
    active: usize,
    explorer: bool,
    navigation: Option<tree::Navigation>,
    focus: bool,
    error: Option<String>,
    prompt: Option<Prompt>,
    draft: String,
    vault_name: String,
    folder_name: String,
    narrow: bool,
    customize: bool,
    rename_folder: Option<Uuid>,
}
impl Desktop {
    fn open_profile(
        ctx: &egui::Context,
        profile: std::path::PathBuf,
        client: Option<sync::Client>,
        capture: bool,
    ) -> Result<Self, Box<dyn std::error::Error + Send + Sync>> {
        #[cfg(not(unix))]
        let _ = ctx;
        let mut app = Desktop::new()?;
        let mut storage = store::Store::open(profile)?;
        let loaded = storage.load()?;
        let fresh = loaded.is_none();
        if let Some((active, vaults)) = loaded {
            app.vaults = vaults;
            app.active = active;
        } else if std::env::var_os("NODEIRA_DEMO").is_none() {
            app.vaults = vec![Vault::empty("Personal".into())];
        }
        app.extensions.load(&storage.root);
        app.extensions.prepare(&mut app.vaults, app.active);
        storage.save(app.active, &app.vaults)?;
        if let Some(client) = client {
            app.sync = Some(sync::Sync::open(&storage, fresh, client)?);
        }
        app.start_capture = capture;
        #[cfg(unix)]
        match capture::listen(&storage.root, ctx.clone()) {
            Ok(rx) => app.capture_rx = Some(rx),
            Err(err) => app.error = Some(format!("Quick capture unavailable: {err}")),
        }
        match direct::LocalFile::recover(&storage.root) {
            Ok(recovered) => app.local = recovered,
            Err(e) => app.error = Some(format!("Markdown recovery failed · {e}")),
        }
        app.local_visible = app.local.is_some() && !capture;
        app.store = Some(storage);
        Ok(app)
    }
    fn new() -> nodeira_document::Result<Self> {
        Ok(Self {
            store: None,
            organizer: Default::default(),
            services: Default::default(),
            batch: None,
            history: None,
            links: None,
            palette: None,
            capture_draft: None,
            start_capture: false,
            capture_rx: None,
            login: Default::default(),
            sync: None,
            files: Default::default(),
            local: None,
            local_visible: false,
            extensions: Default::default(),
            theme: craft_ui_contract::runtime::env::RootEnv::new()
                .mode(craft_theme::ModeChoice::Dark),
            vaults: workspace::examples()?,
            active: 0,
            explorer: true,
            navigation: None,
            focus: true,
            error: None,
            prompt: None,
            draft: String::new(),
            vault_name: String::new(),
            folder_name: String::new(),
            narrow: false,
            customize: false,
            rename_folder: None,
        })
    }
    fn switch(&mut self, i: usize) {
        self.organizer = Default::default();
        self.active = i;
        self.customize = false;
        self.rename_folder = None;
        self.focus = true;
        self.error = None;
        self.prompt = None;
    }
    fn ask(&mut self, kind: Prompt) {
        self.rename_folder = None;
        self.customize = false;
        self.prompt = Some(kind);
        self.draft.clear();
    }
    fn submit(&mut self, kind: Prompt) -> nodeira_document::Result<()> {
        let name = self.draft.trim().to_owned();
        let v = &mut self.vaults[self.active];
        match kind {
            Prompt::Vault => {
                if self
                    .vaults
                    .iter()
                    .any(|v| v.name.eq_ignore_ascii_case(&name))
                {
                    return Err(nodeira_document::Error::Invalid("vault already exists"));
                }
                self.vaults.push(Vault::empty(name));
                self.switch(self.vaults.len() - 1);
            }
            Prompt::Page => v.create_page(name)?,
            Prompt::Canvas => v.create_canvas(name)?,
            Prompt::Folder => {
                v.destination = Some(v.add_folder(v.destination, name));
                v.view = View::Files;
                v.extension = None;
                v.search.clear();
            }
            Prompt::Task => {
                if let Some(e) = v.editor() {
                    let index = e
                        .page()
                        .blocks
                        .iter()
                        .position(|b| plugins::PLUGINS.iter().any(|p| p.kind == b.kind))
                        .unwrap_or(e.page().blocks.len());
                    e.apply(
                        [Command::Insert {
                            parent: None,
                            index,
                            block: workspace::check(&name, false),
                        }],
                        e.selection(),
                    )?;
                }
            }
        }
        self.focus = true;
        self.prompt = None;
        self.error = None;
        Ok(())
    }
    fn dialog(&mut self, ui: &mut Ui, kind: Prompt) {
        let title = match kind {
            Prompt::Vault => "New vault",
            Prompt::Page => "New page",
            Prompt::Canvas => "New canvas",
            Prompt::Folder => "New folder",
            Prompt::Task => "Add checklist item",
        };
        let mut save = false;
        let mut cancel = false;
        egui::Modal::new(egui::Id::unique("create")).show(ui.ctx(), |ui| {
            ui.set_width(300.);
            ui.heading(title);
            if matches!(kind, Prompt::Page | Prompt::Canvas | Prompt::Folder) {
                let v = &self.vaults[self.active];
                ui.label(v.path(v.destination));
            }
            let input = ui.add(
                egui::TextEdit::singleline(&mut self.draft)
                    .desired_width(f32::INFINITY)
                    .hint_text(if matches!(kind, Prompt::Page | Prompt::Canvas) {
                        "Optional title"
                    } else {
                        "Name"
                    }),
            );
            input.accessible_name(title).request_focus();
            let valid =
                matches!(kind, Prompt::Page | Prompt::Canvas) || !self.draft.trim().is_empty();
            if let Some(error) = &self.error {
                ui.colored_label(Color32::LIGHT_RED, error);
            }
            ui.horizontal(|ui| {
                save = Button::new("Save").enabled(valid).show(ui).clicked()
                    || valid && ui.input(|i| i.key_pressed(Key::Enter));
                cancel = Button::new("Cancel").show(ui).clicked()
                    || ui.input(|i| i.key_pressed(Key::Escape));
            });
        });
        if cancel {
            self.prompt = None;
            self.error = None;
            self.focus = true
        } else if save && let Err(err) = self.submit(kind) {
            self.error = Some(err.to_string())
        }
    }
    fn import(&mut self, source: &std::path::Path) {
        if let Some(store) = &self.store {
            self.error = files::import(&store.root, &mut self.vaults[self.active], source).err();
            self.focus = false;
        }
    }
    fn pick_file(&mut self) {
        if let Some(path) = rfd::FileDialog::new().pick_file() {
            self.import(&path)
        }
    }
    fn top(&mut self, ui: &mut Ui) {
        ui.horizontal_centered(|ui| {
            let (r, _) = ui.allocate_exact_size(egui::vec2(22., 22.), egui::Sense::hover());
            let point = |x, y| r.min + egui::vec2(x, y);
            ui.painter().add(egui::Shape::line(
                vec![
                    point(3., 19.),
                    point(3., 3.),
                    point(19., 19.),
                    point(19., 3.),
                ],
                egui::Stroke::new(3.5, TEAL),
            ));
            ui.label(RichText::new("Nodeira").size(17.).strong());
            if tool(ui, "panel_left", "Toggle explorer") {
                self.explorer = !self.explorer;
            }
            let w = (ui.available_width() - 130.).min(410.);
            ui.add_space(((ui.available_width() - w) / 2. - 45.).max(0.));
            let v = &mut self.vaults[self.active];
            let input = ui.add(
                egui::TextEdit::singleline(&mut v.search)
                    .id(search_id(self.active))
                    .desired_width(w)
                    .margin(7)
                    .hint_text(format!("Search {}      /", v.name)),
            );
            let input = input.accessible_name("Search notes");
            if input.changed() {
                self.explorer = true;
                v.view = View::Files;
                v.extension = None;
            }
            if (input.has_focus() || input.lost_focus())
                && ui.input_mut(|i| i.consume_key(Modifiers::NONE, Key::Escape))
            {
                v.search.clear();
                self.focus = true
            }
            let mut new_page = false;
            let mut import = false;
            let mut markdown = false;
            right(ui, |ui| {
                if tool(ui, "panel_right", "Toggle inspector") {
                    v.inspector = !v.inspector || (self.narrow && self.explorer);
                    if v.inspector && self.narrow {
                        self.explorer = false
                    }
                }
                markdown = tool(
                    ui,
                    "code",
                    if self.local.is_some() {
                        "Resume local Markdown draft"
                    } else {
                        "Open Markdown original (Ctrl Shift O)"
                    },
                );
                import = tool(ui, "import", "Import file (Ctrl O)");
                if tool(ui, "new_file", "New page") {
                    new_page = true
                }
            });
            if markdown {
                self.open_markdown(None);
            }
            if import {
                self.pick_file()
            }
            if new_page {
                self.ask(Prompt::Page)
            }
        });
    }
    fn rail(&mut self, ui: &mut Ui) {
        ui.vertical_centered(|ui| {
            if ui.button("Quick").on_hover_text("Quick Notes").clicked() {
                self.organizer.view = "Quick Notes";
                self.organizer.query.clear();
            }
            if ui.button("Tasks").clicked() {
                self.organizer.view = "Tasks";
                self.organizer.query.clear();
            }
            if ui.button("Alerts").on_hover_text("Reminders").clicked() {
                self.organizer.view = "Reminders";
                self.organizer.query.clear();
                self.services.fetch(self.sync.as_ref(), "reminders", None);
            }
            for (view, name, label) in [
                (View::Files, "folder_open", "Explorer"),
                (View::Pinned, "pin", "Pinned pages"),
                (View::Trash, "trash", "Trash"),
            ] {
                let v = &mut self.vaults[self.active];
                let selected = self.explorer && v.extension.is_none() && v.view == view;
                let clicked = Frame::NONE
                    .fill(if selected {
                        SELECT
                    } else {
                        Color32::TRANSPARENT
                    })
                    .corner_radius(6)
                    .inner_margin(4)
                    .show(ui, |ui| tool(ui, name, label))
                    .inner;
                if clicked {
                    self.explorer = !selected || !self.organizer.view.is_empty();
                    self.organizer.view = "";
                    v.view = view;
                    v.extension = None;
                    v.search.clear();
                }
                ui.add_space(5.);
            }
            ui.separator();
            let v = &mut self.vaults[self.active];
            for p in &self.extensions.list {
                if !v.disabled.contains(&p.id)
                    && ui
                        .push_id(&p.id, |ui| tool(ui, extensions::icon(&p.icon), &p.name))
                        .inner
                {
                    self.organizer.view = "";
                    match p.open(v, jiff::ZonedDateTime::now().date()) {
                        Ok(()) => {
                            self.explorer = true;
                            self.focus = true;
                        }
                        Err(e) => self.error = Some(e.to_string()),
                    }
                }
            }
            for plugin in plugins::PLUGINS {
                if !v.disabled.contains(plugin.id) && tool(ui, plugin.icon, plugin.label) {
                    v.inspector = true;
                    if self.narrow {
                        self.explorer = false;
                    }
                    v.featured = Some(plugin.id);
                }
            }
        });
    }
    fn inspector(&mut self, ui: &mut Ui) {
        let v = &mut self.vaults[self.active];
        ui.horizontal(|ui| {
            section(ui, "layout_grid", "Plugins");
            right(ui, |ui| {
                if tool(ui, "close", "Close inspector") {
                    v.inspector = false;
                }
            });
        });
        ui.separator();
        egui::ScrollArea::vertical()
            .id_salt(("inspector", self.active))
            .show(ui, |ui| {
                if let Some(store) = &self.store {
                    match self.extensions.inspector(ui, &store.root, v) {
                        Ok(true) => {
                            self.explorer = true;
                            self.focus = true;
                        }
                        Ok(false) => {}
                        Err(e) => self.error = Some(e.to_string()),
                    }
                    ui.separator();
                }
                let mut ordered = plugins::PLUGINS.iter().collect::<Vec<_>>();
                ordered.sort_by_key(|plugin| v.featured != Some(plugin.id));
                for plugin in ordered {
                    ui.push_id(plugin.id, |ui| {
                        ui.add_space(12.);
                        section(ui, plugin.icon, plugin.label);
                        ui.add_space(8.);
                        let mut enabled = !v.disabled.contains(plugin.id);
                        if enabled
                            && let Some(entry) = v
                                .current()
                                .filter(|e| e.file.is_none() && !rich::standalone(e.page()))
                        {
                            (plugin.render)(ui, entry.page());
                            ui.add_space(8.);
                            let present = plugin.find(entry.page()).is_some();
                            let action = if present {
                                "Remove from page"
                            } else {
                                "+ Insert in page"
                            };
                            if Button::new(action).show(ui).clicked()
                                && let Some(e) = v.editor()
                                && let Err(error) = plugin.toggle(e)
                            {
                                self.error = Some(error.to_string());
                            }
                        }
                        if ui.checkbox(&mut enabled, "Enabled in vault").changed() {
                            if enabled {
                                v.disabled.remove(plugin.id);
                            } else {
                                v.disabled.insert(plugin.id.into());
                            }
                        }
                        ui.add_space(14.);
                        ui.separator();
                    });
                }
            });
    }
}
impl eframe::App for Desktop {
    fn logic(&mut self, ctx: &egui::Context, _: &mut eframe::Frame) {
        if let Some(storage) = &mut self.store
            && self.batch.is_none()
            && self.prompt.is_none()
            && self.rename_folder.is_none()
            && !self.customize
            && let Some(sync) = &mut self.sync
            && let Some((active, mut vaults)) = sync.tick(ctx, storage)
        {
            // Preserve the current editing session for pages untouched by the pull.
            let mut refocus = true;
            for v in &mut vaults {
                let Some(old) = self.vaults.iter_mut().find(|o| o.id == v.id) else {
                    continue;
                };
                v.search = std::mem::take(&mut old.search);
                v.view = old.view;
                v.extension = old.extension.take();
                v.month = old.month;
                v.featured = old.featured;
                let mut editors = old
                    .entries
                    .drain(..)
                    .map(|e| (e.page().id, e.editor))
                    .collect::<std::collections::HashMap<_, _>>();
                for entry in &mut v.entries {
                    if let Some(editor) = editors.remove(&entry.page().id)
                        && editor.page() == entry.page()
                    {
                        if v.id == self.vaults[self.active].id && Some(entry.page().id) == v.active
                        {
                            refocus = false;
                        }
                        entry.editor = editor;
                    }
                }
            }
            self.vaults = vaults;
            self.active = active;
            self.focus = refocus;
        }
    }
    fn raw_input_hook(&mut self, ctx: &egui::Context, _: &mut egui::RawInput) {
        use craft_ui_contract::runtime::frame::{self, FrameInput};
        frame::set_input(ctx, FrameInput::new(self.theme.clone()));
    }
    fn ui(&mut self, ui: &mut Ui, _: &mut eframe::Frame) {
        if self.batch.is_some() {
            self.review_batch(ui);
            return;
        }
        let initialized = self.extensions.prepare(&mut self.vaults, self.active);
        ui.visuals_mut().override_text_color = Some(INK);
        ui.visuals_mut().selection.bg_fill = SELECT;
        ui.visuals_mut().widgets.noninteractive.bg_stroke.color = LINE;
        ui.visuals_mut().extreme_bg_color = BG;
        let capture = self
            .local
            .as_ref()
            .is_none_or(direct::LocalFile::can_suspend)
            && self.prompt.is_none()
            && self.palette.is_none()
            && self.history.is_none()
            && self.links.is_none()
            && !self.customize
            && self.rename_folder.is_none()
            && (std::mem::take(&mut self.start_capture)
                || self
                    .capture_rx
                    .as_ref()
                    .is_some_and(|rx| rx.try_recv().is_ok())
                || ui.input_mut(|i| i.consume_key(Modifiers::COMMAND | Modifiers::SHIFT, Key::N)));
        if capture && self.capture_draft.is_none() {
            match capture::Draft::new(self.vaults[self.active].id, ui.memory(|m| m.focused())) {
                Ok(draft) => self.capture_draft = Some(draft),
                Err(e) => self.error = Some(e.to_string()),
            }
        }
        if self.capture_draft.is_some() {
            self.show_draft(ui, capture);
            self.persist_workspace(ui, initialized || self.capture_draft.is_none());
            return;
        }
        if self.local_visible {
            self.local_editor(ui);
            return;
        }
        let activity = capture
            || ui.input(|i| {
                !i.raw.dropped_files.is_empty()
                    || i.events.iter().any(|ev| {
                        !matches!(
                            ev,
                            egui::Event::PointerMoved(_) | egui::Event::MouseMoved(_)
                        )
                    })
            });
        self.services
            .poll(ui.ctx(), self.sync.as_ref(), self.login.active);
        self.tree_keys(ui);
        self.narrow = ui.available_width() < 900.;
        if self.prompt.is_none() && self.links.is_none() {
            if self.palette.is_none()
                && self.history.is_none()
                && ui.input_mut(|i| i.consume_key(Modifiers::COMMAND | Modifiers::SHIFT, Key::O))
            {
                self.open_markdown(None);
                ui.ctx().request_repaint();
            } else if ui.input_mut(|i| i.consume_key(Modifiers::COMMAND, Key::O)) {
                self.pick_file();
            }
            let account_open = self.login.open;
            for file in ui
                .input(|i| i.raw.dropped_files.clone())
                .into_iter()
                .filter(|_| !account_open)
            {
                let v = &mut self.vaults[self.active];
                if let Some(store) = &self.store
                    && let Some(item) = v.current()
                    && rich::standalone(item.page())
                    && files::image_path(file.path())
                {
                    let block = item.page().blocks[0].id;
                    self.error = files::canvas_image(&store.root, v, block, file.path()).err();
                } else {
                    self.import(file.path());
                }
            }
            if ui.input_mut(|i| i.consume_key(Modifiers::COMMAND, Key::F))
                || !ui.ctx().egui_wants_keyboard_input()
                    && ui.input_mut(|i| i.consume_key(Modifiers::NONE, Key::Slash))
            {
                self.navigation = None;
                self.explorer = true;
                ui.memory_mut(|m| m.request_focus(search_id(self.active)));
            }
            if ui.input_mut(|i| i.consume_key(Modifiers::COMMAND, Key::N)) {
                self.ask(Prompt::Page)
            }
        }
        egui::Panel::top("top")
            .exact_size(48.)
            .frame(
                Frame::NONE
                    .fill(RAIL)
                    .inner_margin(egui::Margin::symmetric(15, 0)),
            )
            .show(ui, |ui| self.top(ui));
        egui::Panel::bottom("status")
            .exact_size(30.)
            .frame(
                Frame::NONE
                    .fill(RAIL)
                    .inner_margin(egui::Margin::symmetric(14, 0)),
            )
            .show(ui, |ui| {
                ui.horizontal_centered(|ui| {
                    let v = &self.vaults[self.active];
                    ui.label(RichText::new(&v.name).color(TEAL).size(12.));
                    ui.label(
                        RichText::new(if self.store.as_ref().is_some_and(|s| s.error.is_some()) {
                            "Save failed"
                        } else {
                            "Local  ·  SQLite"
                        })
                        .size(12.)
                        .color(MUTED),
                    );
                    if ui
                        .small_button(if self.login.active {
                            "Account"
                        } else {
                            "Sign in"
                        })
                        .clicked()
                    {
                        self.login.open = true;
                    }
                    if let Some(sync) = &mut self.sync {
                        sync.status(ui);
                    }
                    if self.local.is_some() && ui.link("Resume Markdown").clicked() {
                        self.local_visible = true;
                    }
                    if let Some(err) = self
                        .store
                        .as_ref()
                        .and_then(|s| s.error.as_ref())
                        .or(self.error.as_ref())
                    {
                        ui.add(
                            egui::Label::new(RichText::new(err).color(Color32::LIGHT_RED))
                                .truncate(),
                        )
                        .on_hover_text(err);
                    }
                    right(ui, |ui| {
                        if let Some(entry) = v.current() {
                            ui.label(
                                RichText::new(format!("{} words", plugins::words(entry.page())))
                                    .size(12.)
                                    .color(MUTED),
                            );
                        }
                    });
                });
            });
        egui::Panel::left("activity")
            .exact_size(51.)
            .resizable(false)
            .frame(
                Frame::NONE
                    .fill(RAIL)
                    .inner_margin(egui::Margin::symmetric(5, 12)),
            )
            .show(ui, |ui| {
                egui::Panel::bottom("account-avatar")
                    .exact_size(43.)
                    .show(ui, |ui| {
                        if self.services.avatar(ui) {
                            self.login.open = true;
                        }
                    });
                self.rail(ui);
            });
        if self.explorer {
            egui::Panel::left("explorer")
                .default_size(238.)
                .size_range(190.0..=300.)
                .frame(Frame::NONE.fill(NAV).inner_margin(11))
                .show(ui, |ui| self.explorer(ui));
        }
        if self.vaults[self.active].inspector && (!self.explorer || !self.narrow) {
            egui::Panel::right("plugins")
                .default_size(237.)
                .size_range(205.0..=280.)
                .frame(Frame::NONE.fill(NAV).inner_margin(15))
                .show(ui, |ui| self.inspector(ui));
        }
        egui::CentralPanel::default()
            .frame(Frame::NONE.fill(BG))
            .show(ui, |ui| {
                if self.organizer.view.is_empty() {
                    if let Err(e) = self.paper(ui) {
                        self.error = Some(e.to_string());
                    }
                } else if let Err(e) = self.organize(ui) {
                    self.error = Some(e.to_string())
                }
            });
        if let Some((block, path)) = ui.data_mut(|d| {
            d.remove_temp::<(Uuid, std::path::PathBuf)>(egui::Id::unique("canvas image"))
        }) && let Some(store) = &self.store
        {
            self.error =
                files::canvas_image(&store.root, &mut self.vaults[self.active], block, &path).err();
        }
        self.organizer_dialog(ui);
        self.show_links(ui);
        self.palette(ui);
        self.show_history(ui);
        if let Some(kind) = self.prompt {
            self.dialog(ui, kind);
            if self.prompt.is_none() {
                ui.ctx().request_repaint();
            }
        }
        self.persist_workspace(ui, initialized || activity);
        self.account_dialog(ui.ctx());
    }
}

impl Desktop {
    fn persist_workspace(&mut self, ui: &mut Ui, activity: bool) {
        let published = self.extensions.prepare(&mut self.vaults, self.active);
        if let Some(storage) = &mut self.store {
            let before = storage.db.total_changes();
            let closing = ui.input(|i| i.viewport().close_requested());
            if published || closing || activity || storage.error.is_some() {
                storage.error = storage
                    .save(self.active, &self.vaults)
                    .err()
                    .map(|e| e.to_string());
                if storage.error.is_some() {
                    ui.ctx()
                        .request_repaint_after(std::time::Duration::from_secs(2));
                    if closing {
                        ui.ctx()
                            .send_viewport_cmd(egui::ViewportCommand::CancelClose);
                    }
                }
            }
            let changed = storage.db.total_changes() != before;
            if changed && let Some(sync) = &mut self.sync {
                sync.changed();
                ui.ctx().request_repaint();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switching_vaults_restores_navigation_and_separates_edits() {
        let mut app = Desktop::new().unwrap();
        let v = &mut app.vaults[0];
        let id = v.tabs[1];
        v.open(id);
        v.search = "map".into();
        v.expanded.clear();
        v.disabled.insert(plugins::TASKS.id.into());
        v.inspector = false;
        v.toggle_pin().unwrap();
        let before = v.current().unwrap().page().clone();
        app.switch(1);
        let p = &mut app.vaults[1];
        assert!(p.search.is_empty() && p.inspector && p.disabled.is_empty());
        assert!(p.get(id).is_none());
        p.open(id);
        assert_ne!(p.active, Some(id));
        p.create_page("Private".into()).unwrap();
        app.switch(0);
        let v = &app.vaults[0];
        assert_eq!(v.active, Some(id));
        assert_eq!(v.search, "map");
        assert!(v.expanded.is_empty() && !v.inspector);
        assert_eq!(v.current().unwrap().page(), &before);
        assert!(v.current().unwrap().pinned());
        assert!(v.entries.iter().all(|e| e.name() != "Private"));
    }

    #[test]
    fn closing_last_tab_preserves_nested_page() {
        let mut v = Vault::empty("Test".into());
        let folder = v.add_folder(None, "Projects".into());
        let child = v.add_folder(Some(folder), "Notes".into());
        v.destination = Some(child);
        v.create_page("Release".into()).unwrap();
        let id = v.active.unwrap();
        v.open(id);
        assert_eq!(v.tabs.len(), 1);
        v.close(id);
        assert!(v.current().is_none());
        v.open(id);
        assert_eq!(v.current().unwrap().name(), "Release");
        assert_eq!(v.path(v.destination), "Projects   /   Notes");
    }

    #[test]
    fn widgets_are_undoable_and_reading_them_does_not_change_the_page() {
        let mut app = Desktop::new().unwrap();
        let editor = app.vaults[0].editor().unwrap();
        let page = editor.page().clone();
        let task = page.blocks[3].id;
        assert_eq!(plugins::counts(&page), (2, 3));
        editor
            .apply(
                [Command::SetProperty {
                    block: Some(task),
                    key: "checked".into(),
                    value: true.into(),
                }],
                None,
            )
            .unwrap();
        assert_eq!(plugins::counts(editor.page()), (3, 3));
        let edited = editor.page().clone();
        plugins::TASKS.toggle(editor).unwrap();
        assert!(plugins::TASKS.find(editor.page()).is_none());
        assert!(editor.undo());
        assert_eq!(editor.page(), &edited);
        assert!(editor.undo());
        assert_eq!(editor.page(), &page);
        app.vaults[0].disabled.insert(plugins::TASKS.id.into());
        app.draft = "Another task".into();
        app.submit(Prompt::Task).unwrap();
        let entry = app.vaults[0].current().unwrap();
        assert_eq!(entry.page().blocks.last(), page.blocks.last());
        assert_eq!(plugins::counts(entry.page()), (2, 4));
    }

    #[test]
    fn standalone_canvas_keeps_its_folder_and_block_identity() {
        let mut app = Desktop::new().unwrap();
        app.draft = "Boards".into();
        app.submit(Prompt::Folder).unwrap();
        app.draft = "Planning".into();
        app.submit(Prompt::Canvas).unwrap();
        let v = &app.vaults[app.active];
        let entry = v.current().unwrap();
        assert_eq!(entry.folder, v.destination);
        assert_eq!(entry.name(), "Planning");
        let restored: workspace::Entry =
            serde_json::from_slice(&serde_json::to_vec(entry).unwrap()).unwrap();
        assert!(rich::standalone(restored.page()));
        assert_eq!(entry.page().blocks, restored.page().blocks);
    }

    #[test]
    fn workspace_starts_with_an_editable_blank_vault() {
        let mut app = Desktop::new().unwrap();
        app.draft = "Research".into();
        app.submit(Prompt::Vault).unwrap();
        app.draft = "Reading".into();
        app.submit(Prompt::Folder).unwrap();
        app.draft.clear();
        app.submit(Prompt::Page).unwrap();
        let v = &app.vaults[app.active];
        assert_eq!(v.name, "Research");
        assert_eq!(v.current().unwrap().name(), "Untitled");
        assert_eq!(v.path(v.destination), "Reading");
    }
}
