//! Versioned Nodeira documents. All persistent edits go through [Editor::apply].
mod edit;
mod text;
pub use edit::{Anchor, BlockStyle, Command, Editor, Selection, duplicate};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
pub use text::{Mark, TextPosition};
pub use uuid::Uuid;

pub const MAX_BYTES: usize = 4 * 1024 * 1024;
pub const MAX_BLOCKS: usize = 10_000;
pub const MAX_DEPTH: usize = 32;
type Object = Map<String, Value>;
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error("invalid document: {0}")]
    Invalid(&'static str),
    #[error("missing block {0}")]
    Missing(Uuid),
    #[error("unsupported or protected content")]
    Protected,
    #[error("invalid index or text range")]
    Range,
}
use Error::Invalid;

fn canonical_id<'de, D: serde::Deserializer<'de>>(de: D) -> std::result::Result<Uuid, D::Error> {
    let raw = String::deserialize(de)?;
    parse_id(&raw).ok_or_else(|| serde::de::Error::custom("expected lowercase hyphenated UUID"))
}

fn parse_id(raw: &str) -> Option<Uuid> {
    Uuid::parse_str(raw).ok().filter(|id| id.to_string() == raw)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub schema_version: u32,
    #[serde(deserialize_with = "canonical_id")]
    pub id: Uuid,
    pub title: String,
    pub properties: Object,
    pub blocks: Vec<Block>,
    #[serde(flatten)]
    pub extra: Object,
}
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Block {
    #[serde(deserialize_with = "canonical_id")]
    pub id: Uuid,
    pub kind: String,
    pub version: u32,
    pub props: Object,
    pub content: Vec<Object>,
    pub children: Vec<Block>,
    #[serde(flatten)]
    pub extra: Object,
}

/// Newer page formats have no editable representation. Retain the original bytes.
#[derive(Debug)]
pub enum Document {
    Editable(Page),
    Future(Vec<u8>),
}

impl Document {
    pub fn open(bytes: &[u8]) -> Result<Self> {
        if bytes.len() > MAX_BYTES {
            return Err(Invalid("size limit"));
        }
        let raw: Value = serde_json::from_slice(bytes)?;
        match raw["schemaVersion"].as_u64() {
            Some(1) => {}
            Some(2..) => return Ok(Self::Future(bytes.to_owned())),
            _ => return Err(Invalid("schemaVersion")),
        }
        // v1 is the baseline. Future migrations operate on a copy before validation.
        // Bound the typed tree before recursively deserializing it. The JSON
        // parser already caps arbitrary nesting in extension properties.
        let mut stack = vec![(&raw["blocks"], 1)];
        let mut remaining = MAX_BLOCKS;
        while let Some((blocks, depth)) = stack.pop() {
            let blocks = blocks.as_array().ok_or(Invalid("blocks"))?;
            if depth > MAX_DEPTH || blocks.len() > remaining {
                return Err(Invalid("tree limits"));
            }
            remaining -= blocks.len();
            for block in blocks {
                if block["children"].as_array().is_some_and(|a| !a.is_empty()) {
                    stack.push((&block["children"], depth + 1));
                }
            }
        }
        drop(raw);
        let page: Page = serde_json::from_slice(bytes)?;
        page.validate()?;
        Ok(Self::Editable(page))
    }
    pub fn export(&self) -> Result<Vec<u8>> {
        match self {
            Self::Future(bytes) => Ok(bytes.clone()),
            Self::Editable(page) => {
                page.validate()?;
                Ok(serde_json::to_vec(page)?)
            }
        }
    }
}

impl Default for Page {
    fn default() -> Self {
        Self {
            schema_version: 1,
            id: Uuid::new_v4(),
            title: String::new(),
            properties: Object::new(),
            blocks: vec![Block::paragraph("")],
            extra: Object::new(),
        }
    }
}

impl Page {
    pub fn validate(&self) -> Result<()> {
        if ["schemaVersion", "title", "id", "blocks", "properties"]
            .iter()
            .any(|k| self.extra.contains_key(*k))
        {
            return Err(Invalid("reserved page field"));
        }
        if self.schema_version != 1 || self.blocks.is_empty() {
            return Err(Invalid("page version or empty page"));
        }
        if self
            .properties
            .get("pinned")
            .is_some_and(|v| !v.is_boolean())
            || self.properties.get("tags").is_some_and(|v| {
                !v.as_array()
                    .is_some_and(|tags| tags.iter().all(Value::is_string))
            })
        {
            return Err(Invalid("page properties"));
        }
        let mut seen = std::collections::HashSet::new();
        let mut stack = vec![(self.blocks.as_slice(), 1)];
        while let Some((blocks, depth)) = stack.pop() {
            for b in blocks {
                if depth > MAX_DEPTH || seen.len() >= MAX_BLOCKS {
                    return Err(Invalid("tree limits"));
                }
                if !seen.insert(b.id) {
                    return Err(Invalid("duplicate block id"));
                }
                b.validate()?;
                if !b.children.is_empty() {
                    stack.push((&b.children, depth + 1))
                }
            }
        }
        if serde_json::to_vec(self)?.len() > MAX_BYTES {
            return Err(Invalid("size limit"));
        }
        Ok(())
    }
    pub fn display_title(&self) -> &str {
        if !self.title.trim().is_empty() {
            return &self.title;
        }
        fn first(blocks: &[Block]) -> Option<&str> {
            blocks.iter().find_map(|b| {
                if b.container() {
                    first(&b.children)
                } else if b.leaf() {
                    b.content
                        .iter()
                        .filter_map(|run| run.get("text")?.as_str())
                        .find(|t| !t.trim().is_empty())
                } else {
                    None
                }
            })
        }
        first(&self.blocks).unwrap_or("Untitled")
    }
}

impl Block {
    pub fn paragraph(text: &str) -> Self {
        let mut b = Self {
            id: Uuid::new_v4(),
            kind: "core.paragraph".into(),
            version: 1,
            props: Object::new(),
            content: vec![],
            children: vec![],
            extra: Object::new(),
        };
        if !text.is_empty() {
            b.content.push(text_run(text))
        }
        b
    }
    pub fn container(&self) -> bool {
        self.version == 1 && self.kind == "core.callout"
    }
    fn leaf(&self) -> bool {
        self.version == 1
            && matches!(
                self.kind.as_str(),
                "core.paragraph" | "core.heading" | "core.bullet" | "core.check" | "core.code"
            )
    }
    pub fn editable_text(&self) -> bool {
        self.leaf()
            && self.content.iter().all(|r| {
                r.get("type").and_then(Value::as_str) == Some("text")
                    && r.get("marks").is_none_or(|m| {
                        m.as_array().is_some_and(|a| a.iter().all(text::known_mark))
                    })
            })
    }
    fn validate(&self) -> Result<()> {
        if ["id", "kind", "version", "content", "children", "props"]
            .iter()
            .any(|k| self.extra.contains_key(*k))
        {
            return Err(Invalid("reserved block field"));
        }
        if self.version == 0
            || !self.kind.contains('.')
            || !self.kind.split('.').all(|part| {
                part.starts_with(|c: char| c.is_ascii_lowercase())
                    && part
                        .bytes()
                        .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
            })
        {
            return Err(Invalid("block kind or version"));
        }
        if self.container() && !self.content.is_empty() {
            return Err(Invalid("callout content"));
        }
        if !self.leaf() {
            return Ok(());
        }
        if !self.children.is_empty() {
            return Err(Invalid("leaf children"));
        }
        match self.kind.as_str() {
            "core.heading"
                if !matches!(self.props.get("level").and_then(Value::as_u64), Some(1..=6)) =>
            {
                return Err(Invalid("heading level"));
            }
            "core.check" if !self.props.get("checked").is_some_and(Value::is_boolean) => {
                return Err(Invalid("checkbox state"));
            }
            _ => {}
        }
        for run in &self.content {
            text::validate_run(run, self.kind == "core.code")?
        }
        Ok(())
    }
}

fn text_run(s: &str) -> Object {
    Object::from_iter([("type".into(), json!("text")), ("text".into(), json!(s))])
}
