use crate::{Block, Error, Invalid, Object, Result, Value, json, text_run};
use std::ops::Range;
use unicode_segmentation::UnicodeSegmentation;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mark {
    Bold,
    Italic,
    Code,
    Strike,
    Highlight,
    Mint,
    Amber,
    Rose,
    Blue,
    Clear,
}
impl Mark {
    fn name(self) -> &'static str {
        match self {
            Self::Bold => "bold",
            Self::Italic => "italic",
            Self::Code => "code",
            Self::Strike => "strike",
            Self::Highlight => "highlight-yellow",
            Self::Mint => "mint",
            Self::Amber => "amber",
            Self::Rose => "rose",
            Self::Blue => "blue",
            Self::Clear => "clear",
        }
    }
}
pub(crate) fn known_mark(m: &Value) -> bool {
    matches!(
        m.as_str(),
        Some(
            "bold"
                | "italic"
                | "code"
                | "strike"
                | "highlight-yellow"
                | "mint"
                | "amber"
                | "rose"
                | "blue"
        )
    )
}

pub(crate) fn validate_run(run: &Object, code: bool) -> Result<()> {
    match run.get("type").and_then(Value::as_str) {
        Some("text") if run.get("text").is_some_and(Value::is_string) => {}
        Some(kind @ ("pageRef" | "blockRef")) if !code => {
            let valid = |name: &str| {
                run.get(name)
                    .and_then(Value::as_str)
                    .and_then(crate::parse_id)
                    .is_some()
            };
            if valid("pageId") && (kind == "pageRef" || valid("blockId")) {
                return Ok(());
            }
            return Err(Invalid("reference id"));
        }
        Some(s) if !code && !s.is_empty() && s != "text" => return Ok(()),
        _ => return Err(Invalid("inline type or text")),
    }
    if let Some(m) = run.get("marks") {
        let a = m.as_array().ok_or(Invalid("mark list"))?;
        let mut seen = std::collections::HashSet::new();
        for v in a {
            let name = v.as_str().ok_or(Invalid("mark name"))?;
            if name.is_empty() || !seen.insert(name) || code {
                return Err(Invalid("invalid mark"));
            }
        }
        if a.iter()
            .all(|v| matches!(v.as_str(), Some("bold" | "italic" | "code")))
            && a.len() > 1
            && m != &json!(["bold", "italic"])
        {
            return Err(Invalid("mark order or combination"));
        }
    }
    if let Some(v) = run.get("link") {
        let s = v.as_str().ok_or(Invalid("link"))?;
        let authority = s
            .strip_prefix("https://")
            .or_else(|| s.strip_prefix("http://"))
            .ok_or(Invalid("link scheme"))?;
        if code
            || authority.starts_with(['/', '?', '#'])
            || !s.is_ascii()
            || s.contains(['\\', '<', '>', '"', '{', '}', '|', '^', '`'])
            || s.contains(char::is_control)
            || s.contains(char::is_whitespace)
            || url::Url::parse(s).is_err()
        {
            return Err(Invalid("link"));
        }
    }
    Ok(())
}

/// All three offsets refer to the same extended grapheme boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextPosition {
    pub grapheme: usize,
    pub character: usize,
    pub byte: usize,
}
impl TextPosition {
    fn boundaries(s: &str) -> impl Iterator<Item = Self> + '_ {
        let mut p = Self {
            grapheme: 0,
            character: 0,
            byte: 0,
        };
        std::iter::once(p).chain(s.graphemes(true).map(move |g| {
            p.grapheme += 1;
            p.character += g.chars().count();
            p.byte += g.len();
            p
        }))
    }
    pub fn from_character(s: &str, n: usize) -> Result<Self> {
        Self::boundaries(s)
            .find(|p| p.character == n)
            .ok_or(Error::Range)
    }
    pub fn from_byte(s: &str, n: usize) -> Result<Self> {
        Self::boundaries(s)
            .find(|p| p.byte == n)
            .ok_or(Error::Range)
    }
    pub fn from_grapheme(s: &str, n: usize) -> Result<Self> {
        Self::boundaries(s).nth(n).ok_or(Error::Range)
    }
}

impl Block {
    pub fn text(&self) -> Result<String> {
        if !self.editable_text() {
            return Err(Error::Protected);
        }
        self.content
            .iter()
            .map(|r| r.get("text").and_then(Value::as_str).ok_or(Invalid("text")))
            .collect()
    }
    // Compute boundaries on the whole leaf. One grapheme may span formatted runs.
    pub(crate) fn split_at(&mut self, n: usize) -> Result<Vec<Object>> {
        let mut byte = TextPosition::from_grapheme(&self.text()?, n)?.byte;
        for i in 0..self.content.len() {
            if byte == 0 {
                return Ok(self.content.split_off(i));
            }
            let run = &mut self.content[i];
            let s = run["text"].as_str().unwrap();
            if byte < s.len() {
                let mut right = run.clone();
                right.insert("text".into(), json!(&s[byte..]));
                run.insert("text".into(), json!(&s[..byte]));
                let mut tail = self.content.split_off(i + 1);
                tail.insert(0, right);
                return Ok(tail);
            }
            byte -= s.len()
        }
        Ok(vec![])
    }
    pub(crate) fn replace(&mut self, range: Range<usize>, s: &str) -> Result<()> {
        if range.start > range.end {
            return Err(Error::Range);
        }
        let tail = self.split_at(range.end)?;
        let removed = self.split_at(range.start)?;
        if !s.is_empty() {
            let mut inserted = text_run(s);
            // Replacements inherit the first selected run. Typing at a boundary
            // follows the preceding style, but never expands a link past its end.
            let source = removed.first().or(self.content.last()).or(tail.first());
            if let Some(run) = source {
                if let Some(marks) = run.get("marks") {
                    inserted.insert("marks".into(), marks.clone());
                }
                if let Some(link) = run.get("link")
                    && (!removed.is_empty()
                        || (self.content.last().and_then(|r| r.get("link")) == Some(link)
                            && tail.first().and_then(|r| r.get("link")) == Some(link)))
                {
                    inserted.insert("link".into(), link.clone());
                }
            }
            self.content.push(inserted);
        }
        self.content.extend(tail);
        self.compact();
        Ok(())
    }
    pub(crate) fn set_link(&mut self, range: Range<usize>, link: Option<String>) -> Result<()> {
        if range.is_empty() {
            return Err(Error::Range);
        }
        let tail = self.split_at(range.end)?;
        let mut selected = self.split_at(range.start)?;
        for run in &mut selected {
            if let Some(s) = &link {
                run.insert("link".into(), json!(s));
            } else {
                run.remove("link");
            }
        }
        self.content.extend(selected);
        self.content.extend(tail);
        self.compact();
        Ok(())
    }

    // Avoid creating one run per keystroke. Preserve extension-bearing runs.
    pub(crate) fn compact(&mut self) {
        if !self.editable_text() {
            return;
        }
        let mut merged: Vec<Object> = Vec::new();
        for run in std::mem::take(&mut self.content) {
            if run
                .keys()
                .all(|k| matches!(k.as_str(), "type" | "text" | "marks" | "link"))
                && let Some(last) = merged.last_mut()
                && last.len() == run.len()
                && last.get("marks") == run.get("marks")
                && last.get("link") == run.get("link")
                && let Some(Value::String(previous)) = last.get_mut("text")
                && let Some(text) = run.get("text").and_then(Value::as_str)
            {
                previous.push_str(text);
            } else {
                merged.push(run)
            }
        }
        self.content = merged;
    }

    pub(crate) fn toggle(&mut self, range: Range<usize>, mark: Mark) -> Result<()> {
        if range.is_empty() {
            return Err(Error::Range);
        }
        let tail = self.split_at(range.end)?;
        let mut selected = self.split_at(range.start)?;
        let name = json!(mark.name());
        let remove = selected.iter().all(|r| {
            r.get("marks")
                .is_some_and(|m| m.as_array().unwrap().contains(&name))
        });
        for r in &mut selected {
            if mark == Mark::Clear {
                r.remove("marks");
                r.remove("link");
                continue;
            }
            let marks = r
                .entry("marks")
                .or_insert(json!([]))
                .as_array_mut()
                .unwrap();
            if matches!(mark, Mark::Mint | Mark::Amber | Mark::Blue | Mark::Rose) {
                marks.retain(|v| !matches!(v.as_str(), Some("mint" | "amber" | "blue" | "rose")));
            }
            marks.retain(|v| v != &name && mark != Mark::Code && v != "code");
            if !remove {
                marks.push(name.clone());
                marks.sort_by(|a, b| a.as_str().cmp(&b.as_str()))
            }
            if marks.is_empty() {
                r.remove("marks");
            }
        }
        self.content.extend(selected);
        self.content.extend(tail);
        self.compact();
        Ok(())
    }
}
