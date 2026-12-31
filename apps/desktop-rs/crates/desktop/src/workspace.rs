use nodeira_document::{Block, Command, Document, Editor, Page, Result, Uuid};

use serde::{Deserialize, Serialize};
#[derive(Serialize, Deserialize, Clone)]
pub struct Folder {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trashed: Option<bool>,

    pub id: Uuid,
    pub parent: Option<Uuid>,
    pub name: String,
}

#[derive(Serialize, Deserialize)]
pub struct Entry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trashed: Option<bool>,

    pub folder: Option<Uuid>,
    #[serde(with = "crate::store::editor")]
    pub editor: Editor,
    pub file: Option<crate::files::Attachment>,
}
impl Entry {
    pub fn page(&self) -> &Page {
        self.editor.page()
    }
    pub fn name(&self) -> &str {
        if self.page().title.is_empty() && super::rich::standalone(self.page()) {
            return "Untitled canvas";
        }
        self.page()
            .display_title()
            .lines()
            .next()
            .unwrap_or("Untitled")
    }
    pub fn pinned(&self) -> bool {
        self.page()
            .properties
            .get("pinned")
            .is_some_and(|p| p == true)
    }
}

#[derive(Clone, Copy, PartialEq, Default)]
pub enum View {
    #[default]
    Files,
    Pinned,
    Trash,
}

#[derive(Serialize, Deserialize)]
pub struct Vault {
    #[serde(default = "Uuid::new_v4")]
    pub id: Uuid,
    pub icon: String,
    pub name: String,
    pub folders: Vec<Folder>,
    pub entries: Vec<Entry>,
    pub tabs: Vec<Uuid>,
    pub active: Option<Uuid>,
    pub expanded: std::collections::BTreeSet<Uuid>,
    pub destination: Option<Uuid>,
    #[serde(skip)]
    pub search: String,
    #[serde(skip)]
    pub view: View,
    #[serde(skip)]
    pub extension: Option<String>,
    #[serde(skip)]
    pub month: Option<jiff::civil::Date>,
    // None denotes a legacy vault with no published plugin catalog yet.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_plugins: Option<crate::extensions::Catalog>,
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub plugin_settings: crate::extensions::Catalog,
    pub disabled: std::collections::BTreeSet<String>,
    pub inspector: bool,
    #[serde(skip)]
    pub featured: Option<&'static str>,
}

pub fn check(text: &str, checked: bool) -> Block {
    let mut b = Block::paragraph(text);
    b.kind = "core.check".into();
    b.props.insert("checked".into(), checked.into());
    b
}

pub(super) fn page(title: &str, text: &str) -> Page {
    Page {
        title: title.into(),
        blocks: vec![Block::paragraph(text)],
        ..Page::default()
    }
}

impl Vault {
    // Keep the same serialized vault format while storing page bodies separately.
    pub(super) fn header(&self) -> Self {
        Self {
            id: self.id,
            icon: self.icon.clone(),
            name: self.name.clone(),
            folders: self.folders.clone(),
            entries: vec![],
            tabs: self.tabs.clone(),
            active: self.active,
            expanded: self.expanded.clone(),
            destination: self.destination,
            page_plugins: self.page_plugins.clone(),
            plugin_settings: self.plugin_settings.clone(),
            disabled: self.disabled.clone(),
            inspector: self.inspector,
            search: String::new(),
            view: View::Files,
            extension: None,
            month: None,
            featured: None,
        }
    }
    pub fn empty(name: String) -> Self {
        Self {
            id: Uuid::new_v4(),
            icon: "folder".into(),
            name,
            folders: vec![],
            entries: vec![],
            tabs: vec![],
            active: None,
            expanded: Default::default(),
            destination: None,
            search: String::new(),
            view: View::Files,
            extension: None,
            month: None,
            page_plugins: None,
            plugin_settings: Default::default(),
            disabled: Default::default(),
            inspector: true,
            featured: None,
        }
    }
    pub fn add_folder(&mut self, parent: Option<Uuid>, name: String) -> Uuid {
        self.add_folder_with_id(Uuid::new_v4(), parent, name)
    }
    pub fn add_folder_with_id(&mut self, id: Uuid, parent: Option<Uuid>, name: String) -> Uuid {
        self.folders.push(Folder {
            id,
            parent,
            name,
            trashed: None,
        });
        self.expanded.insert(id);
        if let Some(parent) = parent {
            self.expanded.insert(parent);
        }
        id
    }
    pub fn add(&mut self, folder: Option<Uuid>, page: Page) -> Result<Uuid> {
        let id = page.id;
        self.entries.push(Entry {
            trashed: None,
            folder,
            editor: Editor::new(page)?,
            file: None,
        });
        Ok(id)
    }
    pub fn get(&self, id: Uuid) -> Option<&Entry> {
        self.entries.iter().find(|e| e.page().id == id)
    }
    pub fn current(&self) -> Option<&Entry> {
        self.get(self.active?)
    }
    pub fn editor(&mut self) -> Option<&mut Editor> {
        let id = self.active?;
        self.entries
            .iter_mut()
            .find(|e| e.page().id == id)
            .map(|e| &mut e.editor)
    }
    pub fn hidden_folder(&self, mut id: Option<Uuid>) -> bool {
        for _ in 0..=self.folders.len() {
            let Some(current) = id else { return false };
            let Some(folder) = self.folders.iter().find(|f| f.id == current) else {
                return false;
            };
            if folder.trashed == Some(true) {
                return true;
            }
            id = folder.parent;
        }
        true
    }
    pub fn hidden(&self, e: &Entry) -> bool {
        e.trashed == Some(true) || self.hidden_folder(e.folder)
    }
    pub fn close_hidden(&mut self) {
        let mut tabs = std::mem::take(&mut self.tabs);
        tabs.retain(|id| self.get(*id).is_some_and(|e| !self.hidden(e)));
        self.tabs = tabs;
        if self.active.is_some_and(|id| !self.tabs.contains(&id)) {
            self.active = self.tabs.last().copied();
        }
        if self.hidden_folder(self.destination) {
            self.destination = None
        }
    }
    pub fn open(&mut self, id: Uuid) {
        if self.get(id).is_some_and(|e| self.hidden(e)) {
            self.view = View::Trash;
            self.extension = None;
            return;
        }

        let Some(entry) = self.get(id) else { return };
        self.destination = entry.folder;
        if !self.tabs.contains(&id) {
            self.tabs.push(id)
        }
        self.active = Some(id);
    }
    pub fn close(&mut self, id: Uuid) {
        let Some(i) = self.tabs.iter().position(|x| *x == id) else {
            return;
        };
        self.tabs.remove(i);
        if self.active == Some(id) {
            self.active = None;
            if let Some(&other) = self.tabs.get(i).or_else(|| self.tabs.last()) {
                self.open(other)
            }
        }
    }
    pub fn path(&self, mut folder: Option<Uuid>) -> String {
        let mut names = vec![];
        while let Some(f) = self.folders.iter().find(|f| Some(f.id) == folder) {
            names.push(f.name.as_str());
            folder = f.parent;
        }
        names.reverse();
        if names.is_empty() {
            self.name.clone()
        } else {
            names.join("   /   ")
        }
    }
    pub fn create_canvas(&mut self, title: String) -> Result<()> {
        let mut board = page(&title, "");
        board.properties.insert("pageType".into(), "canvas".into());
        let block = &mut board.blocks[0];
        block.kind = "nodeira.canvas".into();
        block.props.insert("cards".into(), serde_json::json!([]));
        self.open_new_editor(Editor::new(board)?);
        Ok(())
    }
    pub fn create_page(&mut self, title: String) -> Result<()> {
        self.open_new_editor(Editor::new(page(&title, ""))?);
        Ok(())
    }
    pub(super) fn open_new_editor(&mut self, editor: Editor) {
        let id = editor.page().id;
        self.entries.push(Entry {
            trashed: None,
            folder: self.destination,
            editor,
            file: None,
        });
        self.open(id);
        self.view = View::Files;
        self.extension = None;
        self.search.clear();
        if let Some(id) = self.destination {
            self.expanded.insert(id);
        }
    }
    pub fn toggle_pin(&mut self) -> Result<()> {
        if let Some(current) = self.current() {
            let value = (!current.pinned()).into();
            if let Some(e) = self.editor() {
                e.apply(
                    [Command::SetProperty {
                        block: None,
                        key: "pinned".into(),
                        value,
                    }],
                    e.selection(),
                )?;
            }
        }
        Ok(())
    }
}

pub fn examples() -> Result<Vec<Vault>> {
    let mut dev = Vault::empty("Development".into());
    let projects = dev.add_folder(None, "Projects".into());
    let nodeira = dev.add_folder(Some(projects), "Nodeira".into());
    let mut release = page(
        "Desktop release",
        "The first native build should open straight into a note. Capture a thought, close the window, and find it again without a connection.",
    );
    release.properties.insert("pinned".into(), true.into());
    release.blocks.extend([
        check("Connect the Rust document engine", true),
        check("Restore tabs for each vault", true),
        check("Test offline capture on Linux", false),
        crate::plugins::TASKS.block(),
    ]);
    let start = dev.add(Some(nodeira), release)?;
    let roadmap = dev.add(
        Some(nodeira),
        page(
            "Roadmap",
            "Try the calendar on the left to start a daily journal. Drop a Markdown file here to keep an editable local copy.",
        ),
    )?;
    dev.add(
        Some(nodeira),
        page(
            "Design notes",
            "Keep the editor usable even when a plugin is offline.",
        ),
    )?;
    for (name, doc, text) in [
        (
            "Vigara",
            "Deployment notes",
            "Track environment changes here.",
        ),
        (
            "Craft libraries",
            "Components",
            "Reusable controls for the desktop shell.",
        ),
    ] {
        let folder = dev.add_folder(Some(projects), name.into());
        dev.expanded.remove(&folder);
        dev.add(Some(folder), page(doc, text))?;
    }
    let scratch = dev.add(None, page("Scratchpad", ""))?;
    for id in [start, roadmap, scratch, start] {
        dev.open(id)
    }
    let mut personal = Vault::empty("Personal".into());
    let home = personal.add_folder(None, "Home".into());
    let Document::Editable(mut checklist) = Document::open(super::CHECKLIST)? else {
        return Err(nodeira_document::Error::Protected);
    };
    checklist.id = Uuid::new_v4();
    checklist.title = "Checklist".into();
    let id = personal.add(Some(home), checklist)?;
    personal.open(id);
    let mut work = Vault::empty("Work".into());
    let meetings = work.add_folder(None, "Meetings".into());
    let id = work.add(
        Some(meetings),
        page(
            "Design review",
            "Review the workspace with the team. Start with keyboard navigation.",
        ),
    )?;
    work.open(id);
    dev.icon = "code".into();
    personal.icon = "home".into();
    work.icon = "flag".into();
    Ok(vec![dev, personal, work])
}
