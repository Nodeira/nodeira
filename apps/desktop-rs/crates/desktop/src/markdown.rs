//! One-way conversion. Unsupported top-level constructs retain their literal source.
use nodeira_document::{Block, MAX_BLOCKS, MAX_BYTES, Page};
use pulldown_cmark::{CodeBlockKind, Event, Options, Parser, Tag, TagEnd};
use serde_json::json;

pub(super) struct Import {
    pub page: Page,
    pub literals: usize,
}

fn literal(text: &str) -> Block {
    let mut b = Block::paragraph(text);
    b.kind = "core.code".into();
    b.props.insert("language".into(), json!("markdown"));
    b
}

fn convert(events: &[Event<'_>]) -> Option<Vec<Block>> {
    let mut out = Vec::new();
    let mut block = Block::paragraph("");
    let list = match events.first()? {
        Event::Start(Tag::Paragraph) => false,
        Event::Start(Tag::Heading { level, .. }) => {
            block.kind = "core.heading".into();
            block.props.insert("level".into(), json!(*level as u8));
            false
        }
        Event::Start(Tag::CodeBlock(kind)) => {
            block.kind = "core.code".into();
            if let CodeBlockKind::Fenced(info) = kind {
                block.props.insert("language".into(), json!(info.as_ref()));
            }
            false
        }
        Event::Start(Tag::List(start)) => {
            if let Some(start) = start {
                block.props.insert("start".into(), json!(start));
            }
            true
        }
        _ => return None,
    };
    let (mut bold, mut italic, mut link) = (false, false, None);
    let mut paragraphs = 0;
    let mut number = block.props.get("start").and_then(|v| v.as_u64());
    for event in events.iter().skip(1) {
        let text = match event {
            Event::Start(Tag::Item) if list => {
                paragraphs = 0;
                block = Block::paragraph("");
                block.kind = "core.bullet".into();
                if let Some(n) = number {
                    block.props.insert("number".into(), json!(n));
                    number = n.checked_add(1);
                }
                continue;
            }
            Event::End(TagEnd::Item) if list => {
                out.push(std::mem::replace(&mut block, Block::paragraph("")));
                continue;
            }
            Event::TaskListMarker(done) if list => {
                block.kind = "core.check".into();
                block.props.insert("checked".into(), json!(done));
                continue;
            }
            Event::Start(Tag::Paragraph) if list && paragraphs == 0 => {
                paragraphs += 1;
                continue;
            }
            Event::Start(Tag::Strong) if !bold => {
                bold = true;
                continue;
            }
            Event::End(TagEnd::Strong) => {
                bold = false;
                continue;
            }
            Event::Start(Tag::Emphasis) if !italic => {
                italic = true;
                continue;
            }
            Event::End(TagEnd::Emphasis) => {
                italic = false;
                continue;
            }
            Event::Start(Tag::Link {
                dest_url, title, ..
            }) if title.is_empty() => {
                link = Some(dest_url.as_ref());
                continue;
            }
            Event::End(TagEnd::Link) => {
                link = None;
                continue;
            }
            Event::End(
                TagEnd::List(_) | TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::CodeBlock,
            ) => continue,
            Event::Text(t) => t.as_ref(),
            Event::Code(t) if !bold && !italic => t.as_ref(),
            Event::SoftBreak | Event::HardBreak => "\n",
            _ => return None,
        };
        let mut run = serde_json::Map::from_iter([
            ("type".into(), json!("text")),
            ("text".into(), json!(text)),
        ]);
        let marks = match (bold, italic) {
            (true, true) => Some(json!(["bold", "italic"])),
            (true, false) => Some(json!(["bold"])),
            (false, true) => Some(json!(["italic"])),
            _ if matches!(event, Event::Code(_)) => Some(json!(["code"])),
            _ => None,
        };
        if let Some(marks) = marks {
            run.insert("marks".into(), marks);
        }
        if let Some(url) = link {
            run.insert("link".into(), json!(url));
        }
        block.content.push(run);
    }
    if !list {
        out.push(block);
    }
    let probe = Page {
        blocks: out,
        ..Page::default()
    };
    probe.validate().ok()?;
    Some(probe.blocks)
}

pub(super) fn parse(title: &str, source: &str) -> Result<Import, String> {
    if source.len() > MAX_BYTES {
        return Err("Source exceeds 4 MiB".into());
    }
    let mut result = Import {
        page: Page {
            title: title.to_owned(),
            blocks: vec![],
            ..Page::default()
        },
        literals: 0,
    };
    let options = Options::ENABLE_TASKLISTS
        | Options::ENABLE_TABLES
        | Options::ENABLE_STRIKETHROUGH
        | Options::ENABLE_FOOTNOTES;
    let mut cursor = 0;
    let mut depth = 0;
    let mut group = Vec::new();
    let mut start = 0;
    for (event, span) in Parser::new_ext(source, options).into_offset_iter() {
        if depth == 0 {
            start = span.start;
            if start > cursor && !source[cursor..start].trim().is_empty() {
                result.page.blocks.push(literal(&source[cursor..start]));
                result.literals += 1;
            }
        }
        match event {
            Event::Start(_) => depth += 1,
            Event::End(_) => depth -= 1,
            _ => {}
        }
        if group.len() >= 100_000 {
            return Err("Too many elements in one Markdown section".into());
        }
        group.push(event);
        if depth != 0 {
            continue;
        }
        cursor = span.end;
        if let Some(blocks) = convert(&group) {
            result.page.blocks.extend(blocks);
        } else {
            result.page.blocks.push(literal(&source[start..cursor]));
            result.literals += 1;
        }
        group.clear();
        if result.page.blocks.len() > MAX_BLOCKS {
            return Err("Import exceeds 10,000 blocks".into());
        }
    }
    if !source[cursor..].trim().is_empty() {
        result.page.blocks.push(literal(&source[cursor..]));
        result.literals += 1;
    }
    if result.page.blocks.is_empty() {
        result.page.blocks.push(Block::paragraph(""));
    }
    result
        .page
        .validate()
        .map_err(|e| format!("Cannot import page · {e}"))?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn converts_runs_lists_and_code_with_fresh_ids() {
        let raw = "# Plan\n\n**bold** *soft* [link](https://example.org) `x`\n\n- a\n- [x] done\n\n```rs\nlet x = 5;\n```\n";
        let import = parse("Monday", raw).unwrap();
        assert_eq!(import.literals, 0);
        let b = &import.page.blocks;
        assert_eq!(b.len(), 5);
        assert_eq!(b[0].props["level"], 1);
        for expected in ["bold", "italic", "code"] {
            assert!(
                b[1].content
                    .iter()
                    .any(|r| r.get("marks") == Some(&json!([expected])))
            );
        }
        assert!(
            b[1].content
                .iter()
                .any(|r| r.get("link") == Some(&json!("https://example.org")))
        );
        assert_eq!(b[2].kind, "core.bullet");
        assert_eq!(b[3].props["checked"], true);
        assert_eq!(b[4].props["language"], "rs");
        assert_eq!(b[4].text().unwrap(), "let x = 5;\n");
        let second = parse("Monday", raw).unwrap();
        assert_ne!(second.page.id, import.page.id);
        assert_ne!(second.page.blocks[0].id, b[0].id);
    }
    #[test]
    fn unsupported_sections_are_literal_and_never_fetched() {
        for raw in [
            "> quoted",
            "- outer\n  - nested",
            "![image](private.jpg)",
            "[local](file:///home/test)",
            "<script>unsafe</script>",
            "~~strike~~",
            "---",
        ] {
            let import = parse("Test", raw).unwrap();
            assert_eq!(import.literals, 1, "{raw}");
            assert_eq!(import.page.blocks[0].text().unwrap(), raw);
        }
        assert_eq!(parse("", "").unwrap().page.blocks.len(), 1);
    }
}
