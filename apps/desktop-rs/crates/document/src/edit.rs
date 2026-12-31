use crate::{Block, Error, Mark, Page, Result, TextPosition, Uuid, Value};
use std::{
    collections::{HashMap, VecDeque},
    ops::Range,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Anchor {
    pub block: Uuid,
    pub grapheme: usize,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Selection {
    pub anchor: Anchor,
    pub caret: Anchor,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BlockStyle {
    Paragraph,
    Heading(u8),
    Task,
    Bullet,
    Code,
}

#[derive(Clone, Debug)]
pub enum Command {
    Style {
        id: Uuid,
        style: BlockStyle,
    },
    /// Replace an ordered range across editable text siblings in one undo step.
    ReplaceSpan {
        start: Anchor,
        end: Anchor,
        text: String,
    },
    Insert {
        parent: Option<Uuid>,
        index: usize,
        block: Block,
    },
    Replace {
        id: Uuid,
        range: Range<usize>,
        text: String,
    },
    SetLink {
        id: Uuid,
        range: Range<usize>,
        link: Option<String>,
    },
    ToggleMark {
        id: Uuid,
        range: Range<usize>,
        mark: Mark,
    },
    Split {
        id: Uuid,
        at: usize,
        right: Uuid,
    },
    Join {
        id: Uuid,
    },
    Move {
        id: Uuid,
        parent: Option<Uuid>,
        index: usize,
    },
    Delete {
        id: Uuid,
    },
    SetProperty {
        block: Option<Uuid>,
        key: String,
        value: Value,
    },
    SetTitle(String),
}

#[derive(Clone)]
struct State {
    generation: u64,
    page: Page,
    selection: Option<Selection>,
}

pub struct Editor {
    current: State,
    undo: VecDeque<State>,
    redo: Vec<State>,
}

// Identifies immutable page contents within this process, including undo/redo.
// This is never serialized or used as a sync revision.
fn next_generation() -> u64 {
    use std::sync::atomic::{AtomicU64, Ordering};
    static GENERATION: AtomicU64 = AtomicU64::new(1);
    GENERATION.fetch_add(1, Ordering::Relaxed)
}

impl Editor {
    pub fn generation(&self) -> u64 {
        self.current.generation
    }

    pub fn new(page: Page) -> Result<Self> {
        page.validate()?;
        Ok(Self {
            current: State {
                generation: next_generation(),
                page,
                selection: None,
            },
            undo: VecDeque::new(),
            redo: Vec::new(),
        })
    }
    pub fn page(&self) -> &Page {
        &self.current.page
    }
    pub fn selection(&self) -> Option<Selection> {
        self.current.selection
    }
    pub fn select(&mut self, selection: Option<Selection>) -> Result<()> {
        check_selection(self.page(), selection)?;
        self.current.selection = selection;
        Ok(())
    }
    /// Indices for moves are measured after removal. A transaction is one undo step.
    pub fn apply(
        &mut self,
        commands: impl IntoIterator<Item = Command>,
        after: Option<Selection>,
    ) -> Result<()> {
        let mut page = self.page().clone();
        for command in commands {
            execute(&mut page, command)?;
        }
        if page.blocks.is_empty() {
            page.blocks.push(Block::paragraph(""))
        }
        page.validate()?;
        check_selection(&page, after)?;
        if page == self.current.page {
            self.current.selection = after;
            return Ok(());
        }
        self.replace(page, after);
        Ok(())
    }
    /// Restore a validated revision of this page as one undoable edit.
    pub fn restore(&mut self, page: Page) -> Result<()> {
        if page.id != self.page().id {
            return Err(Error::Missing(page.id));
        }
        page.validate()?;
        if page != *self.page() {
            self.replace(page, None);
        }
        Ok(())
    }
    fn replace(&mut self, page: Page, after: Option<Selection>) {
        let previous = std::mem::replace(
            &mut self.current,
            State {
                generation: next_generation(),
                page,
                selection: after,
            },
        );
        self.undo.push_back(previous);
        if self.undo.len() > 50 {
            self.undo.pop_front();
        }
        self.redo.clear();
    }
    pub fn can_undo(&self) -> bool {
        !self.undo.is_empty()
    }
    pub fn can_redo(&self) -> bool {
        !self.redo.is_empty()
    }
    pub fn undo(&mut self) -> bool {
        let Some(previous) = self.undo.pop_back() else {
            return false;
        };
        self.redo
            .push(std::mem::replace(&mut self.current, previous));
        true
    }
    pub fn redo(&mut self) -> bool {
        let Some(next) = self.redo.pop() else {
            return false;
        };
        self.undo
            .push_back(std::mem::replace(&mut self.current, next));
        true
    }
}

fn check_selection(page: &Page, selection: Option<Selection>) -> Result<()> {
    if let Some(s) = selection {
        for a in [s.anchor, s.caret] {
            let b = lookup(&page.blocks, a.block).ok_or(Error::Missing(a.block))?;
            TextPosition::from_grapheme(&b.text()?, a.grapheme)?;
        }
    }
    Ok(())
}

fn lookup(blocks: &[Block], id: Uuid) -> Option<&Block> {
    for b in blocks {
        if b.id == id {
            return Some(b);
        }
        if b.container()
            && let Some(found) = lookup(&b.children, id)
        {
            return Some(found);
        }
    }
    None
}

// Descend only through recognized containers. Opaque subtrees cannot be targeted.
fn locate(blocks: &mut Vec<Block>, id: Uuid) -> Result<(&mut Vec<Block>, usize)> {
    if let Some(i) = blocks.iter().position(|b| b.id == id) {
        return Ok((blocks, i));
    }
    for b in blocks {
        if b.container()
            && let Ok(found) = locate(&mut b.children, id)
        {
            return Ok(found);
        }
    }
    Err(Error::Missing(id))
}

fn insert(page: &mut Page, parent: Option<Uuid>, index: usize, block: Block) -> Result<()> {
    let dest = if let Some(id) = parent {
        let (list, i) = locate(&mut page.blocks, id)?;
        if !list[i].container() {
            return Err(Error::Protected);
        }
        &mut list[i].children
    } else {
        &mut page.blocks
    };
    if index > dest.len() {
        return Err(Error::Range);
    }
    dest.insert(index, block);
    Ok(())
}

fn execute(page: &mut Page, command: Command) -> Result<()> {
    match command {
        Command::Style { id, style } => {
            let (list, i) = locate(&mut page.blocks, id)?;
            let b = &mut list[i];
            if !b.editable_text() {
                return Err(Error::Protected);
            }
            let kind = match style {
                BlockStyle::Paragraph => "core.paragraph",
                BlockStyle::Heading(1..=6) => "core.heading",
                BlockStyle::Heading(_) => return Err(Error::Invalid("heading level")),
                BlockStyle::Task => "core.check",
                BlockStyle::Bullet => "core.bullet",
                BlockStyle::Code => "core.code",
            };
            b.props.remove("decoration");
            b.props.remove("number");
            if !matches!(kind, "core.bullet" | "core.check") {
                b.props.remove("indent");
            }
            if kind != b.kind {
                match b.kind.as_str() {
                    "core.heading" => {
                        b.props.remove("level");
                    }
                    "core.check" => {
                        b.props.remove("checked");
                        b.props.remove("nodeiraTask");
                    }
                    "core.bullet" => {
                        b.props.remove("number");
                    }
                    "core.code" if b.text()?.contains('\n') => return Err(Error::Protected),
                    _ => {}
                }
                if style == BlockStyle::Task {
                    b.props.insert("checked".into(), false.into());
                }
                if style == BlockStyle::Code
                    && b.content.iter().any(|run| {
                        run.contains_key("link")
                            || run
                                .get("marks")
                                .is_some_and(|m| m.as_array().is_none_or(|a| !a.is_empty()))
                    })
                {
                    return Err(Error::Protected);
                }
                b.kind = kind.into();
            }
            if let BlockStyle::Heading(level) = style {
                b.props.insert("level".into(), level.into());
            }
        }
        Command::ReplaceSpan { start, end, text } => {
            let (blocks, i) = locate(&mut page.blocks, start.block)?;
            let j = blocks
                .iter()
                .position(|b| b.id == end.block)
                .ok_or(Error::Missing(end.block))?;
            if j < i || (j == i && start.grapheme > end.grapheme) {
                return Err(Error::Range);
            }
            if blocks[i..=j].iter().any(|b| !b.editable_text()) {
                return Err(Error::Protected);
            }
            let text = text.replace("\r\n", "\n").replace('\r', "\n");
            if i == j && (blocks[i].kind == "core.code" || !text.contains('\n')) {
                return blocks[i].replace(start.grapheme..end.grapheme, &text);
            }
            let breaks = text.matches('\n').count();
            if breaks > crate::MAX_BLOCKS {
                return Err(Error::Invalid("too many lines"));
            }
            // Keep the two unselected fragments verbatim, including extension fields.
            let tail = blocks[j].split_at(end.grapheme)?;
            blocks[i].split_at(start.grapheme)?;
            let mut lines = text.split('\n');
            let first = lines.next().unwrap_or_default();
            if !first.is_empty() {
                blocks[i].content.push(crate::text_run(first));
            }
            let mut added = Vec::with_capacity(breaks);
            for (n, line) in lines.enumerate() {
                let mut next = Block::paragraph(line);
                if n + 1 == breaks && i != j {
                    next.id = blocks[j].id;
                    next.kind = blocks[j].kind.clone();
                    next.props = blocks[j].props.clone();
                    next.extra = blocks[j].extra.clone();
                } else if blocks[i].kind == "core.check" {
                    next.kind = "core.check".into();
                    next.props.insert("checked".into(), false.into());
                } else if blocks[i].kind == "core.bullet" {
                    next.kind = "core.bullet".into();
                    if blocks[i].props.contains_key("number") {
                        next.props.insert("number".into(), 1.into());
                    }
                }
                if matches!(next.kind.as_str(), "core.bullet" | "core.check")
                    && let Some(indent) = blocks[i].props.get("indent")
                {
                    next.props.insert("indent".into(), indent.clone());
                }
                added.push(next);
            }
            let last = added.last_mut().unwrap_or(&mut blocks[i]);
            last.content.extend(tail);
            last.compact();
            blocks.splice(i + 1..j + 1, added);
        }
        Command::SetTitle(title) => page.title = title,
        Command::SetProperty { block, key, value } => {
            let props = if let Some(id) = block {
                let (list, i) = locate(&mut page.blocks, id)?;
                if !list[i].editable_text() && !list[i].container() {
                    return Err(Error::Protected);
                }
                &mut list[i].props
            } else {
                &mut page.properties
            };
            props.insert(key, value);
        }
        Command::Insert {
            parent,
            index,
            block,
        } => insert(page, parent, index, block)?,
        Command::Delete { id } => {
            let (list, i) = locate(&mut page.blocks, id)?;
            list.remove(i);
        }
        Command::Move { id, parent, index } => {
            let (list, i) = locate(&mut page.blocks, id)?;
            let block = list.remove(i);
            insert(page, parent, index, block)?;
        }
        Command::Replace { id, range, text } => {
            let (list, i) = locate(&mut page.blocks, id)?;
            list[i].replace(range, &text)?;
        }
        Command::SetLink { id, range, link } => {
            let (list, i) = locate(&mut page.blocks, id)?;
            list[i].set_link(range, link)?;
        }
        Command::ToggleMark { id, range, mark } => {
            let (list, i) = locate(&mut page.blocks, id)?;
            list[i].toggle(range, mark)?;
        }
        Command::Split { id, at, right } => {
            let (list, i) = locate(&mut page.blocks, id)?;
            let tail = list[i].split_at(at)?;
            let mut next = list[i].clone();
            next.id = right;
            next.content = tail;
            list.insert(i + 1, next);
        }
        Command::Join { id } => {
            let (list, i) = locate(&mut page.blocks, id)?;
            let next = list.get(i + 1).ok_or(Error::Range)?;
            let first = &list[i];
            if !first.editable_text()
                || !next.editable_text()
                || first.kind != next.kind
                || first.props != next.props
                || first.extra != next.extra
            {
                return Err(Error::Protected);
            }
            let next = list.remove(i + 1);
            list[i].content.extend(next.content);
            list[i].compact();
        }
    }
    Ok(())
}

/// Prepare a subtree for same-page paste. Only declared block references are rewritten.
pub fn duplicate(block: &Block, page_id: Uuid) -> Block {
    fn assign(b: &mut Block, ids: &mut HashMap<Uuid, Uuid>) {
        let id = Uuid::new_v4();
        ids.insert(b.id, id);
        b.id = id;
        for child in &mut b.children {
            assign(child, ids)
        }
    }
    fn rewrite(b: &mut Block, page_id: Uuid, ids: &HashMap<Uuid, Uuid>) {
        if b.leaf() {
            for item in &mut b.content {
                if item.get("type").and_then(Value::as_str) == Some("blockRef")
                    && item.get("pageId").and_then(Value::as_str) == Some(&page_id.to_string())
                    && let Some(old) = item
                        .get("blockId")
                        .and_then(Value::as_str)
                        .and_then(|s| s.parse::<Uuid>().ok())
                    && let Some(new) = ids.get(&old)
                {
                    item.insert("blockId".into(), Value::String(new.to_string()));
                }
            }
        }
        for child in &mut b.children {
            rewrite(child, page_id, ids)
        }
    }
    let mut copy = block.clone();
    let mut ids = HashMap::new();
    assign(&mut copy, &mut ids);
    rewrite(&mut copy, page_id, &ids);
    copy
}
