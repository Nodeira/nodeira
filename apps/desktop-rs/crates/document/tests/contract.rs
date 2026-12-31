use nodeira_document::*;
use serde_json::{Value, json};
use std::{fs, path::Path};

const ROOT: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../../packages/document-spec/fixtures"
);
fn page(name: &str) -> Page {
    let data = fs::read(Path::new(ROOT).join(format!("valid/{name}.json"))).unwrap();
    let Document::Editable(p) = Document::open(&data).unwrap() else {
        panic!()
    };
    p
}
fn cursor(block: Uuid, grapheme: usize) -> Option<Selection> {
    let anchor = Anchor { block, grapheme };
    Some(Selection {
        anchor,
        caret: anchor,
    })
}
fn replace(id: Uuid, text: &str) -> Command {
    Command::Replace {
        id,
        range: 0..1,
        text: text.into(),
    }
}

#[test]
fn shared_fixture_contract() {
    for kind in ["valid", "invalid", "semantic-invalid", "future"] {
        let files = fs::read_dir(Path::new(ROOT).join(kind)).unwrap();
        let mut count = 0;
        for file in files {
            let path = file.unwrap().path();
            let bytes = fs::read(&path).unwrap();
            let doc = Document::open(&bytes);
            match kind {
                "invalid" | "semantic-invalid" => assert!(doc.is_err(), "accepted {path:?}"),
                "future" => {
                    let d = doc.unwrap();
                    assert!(matches!(d, Document::Future(_)));
                    assert_eq!(d.export().unwrap(), bytes)
                }
                _ => {
                    let out = doc.unwrap().export().unwrap();
                    assert_eq!(
                        serde_json::from_slice::<Value>(&out).unwrap(),
                        serde_json::from_slice::<Value>(&bytes).unwrap(),
                        "{path:?}"
                    );
                    assert_eq!(Document::open(&out).unwrap().export().unwrap(), out);
                }
            }
            count += 1;
        }
        assert!(count > 0)
    }
}

#[test]
fn sibling_edits_undo_and_redo_preserve_extensions_and_selection() {
    let original = page("widget");
    let id = original.blocks[0].id;
    let mut editor = Editor::new(original.clone()).unwrap();
    editor.select(cursor(id, 1)).unwrap();
    editor
        .apply(
            [replace(id, "Æ"), Command::SetTitle("Updated".into())],
            cursor(id, 0),
        )
        .unwrap();
    assert_eq!(editor.page().blocks[1..], original.blocks[1..]);
    let after = editor.page().clone();
    assert!(editor.undo());
    assert_eq!(*editor.page(), original);
    assert_eq!(editor.selection(), cursor(id, 1));
    assert!(editor.redo());
    assert_eq!(*editor.page(), after);
    assert_eq!(editor.selection(), cursor(id, 0));
    for b in &original.blocks[1..] {
        assert!(
            editor
                .apply([Command::SetTitle("bad".into()), replace(b.id, "no")], None)
                .is_err()
        );
        assert_eq!(*editor.page(), after);
        assert_eq!(editor.selection(), cursor(id, 0));
    }
    assert!(editor.undo());
    assert!(!editor.undo());
    editor
        .apply([Command::SetTitle("new".into())], None)
        .unwrap();
    assert!(!editor.redo());
}

#[test]
fn positions_and_ranges_use_extended_graphemes() {
    let text = "e\u{301}👩🏿‍💻م";
    let mut offsets = vec![0, 3, text.len() - 2, text.len()];
    for (g, b) in offsets.drain(..).enumerate() {
        let p = TextPosition::from_grapheme(text, g).unwrap();
        assert_eq!(p.byte, b);
        assert_eq!(TextPosition::from_byte(text, b).unwrap(), p);
        assert_eq!(
            TextPosition::from_character(text, text[..b].chars().count()).unwrap(),
            p
        );
    }
    assert!(TextPosition::from_character(text, 1).is_err());
    assert!(TextPosition::from_byte(text, 5).is_err());
    let mut p = Page::default();
    p.blocks[0] = Block::paragraph("e");
    p.blocks[0]
        .content
        .extend(Block::paragraph(&text[1..]).content);
    let id = p.blocks[0].id;
    let mut e = Editor::new(p).unwrap();
    e.apply(
        [Command::Replace {
            id,
            range: 1..2,
            text: "界".into(),
        }],
        None,
    )
    .unwrap();
    assert_eq!(e.page().blocks[0].text().unwrap(), "e\u{301}界م");
}

#[test]
fn split_join_and_marks() {
    let p = page("checklist");
    let id = p.blocks[0].id;
    let right = Uuid::new_v4();
    let mut e = Editor::new(p.clone()).unwrap();
    e.apply([Command::Split { id, at: 4, right }], cursor(right, 0))
        .unwrap();
    assert_eq!(e.page().blocks[0].text().unwrap(), "Café");
    assert_eq!(e.page().blocks[1].id, right);
    assert_eq!(e.page().blocks[1].content[0]["custom"], true);
    e.apply(
        [
            Command::Join { id },
            Command::ToggleMark {
                id,
                range: 2..6,
                mark: Mark::Code,
            },
        ],
        None,
    )
    .unwrap();
    let block = &e.page().blocks[0];
    assert_eq!(block.text().unwrap(), p.blocks[0].text().unwrap());
    assert_eq!(block.id, id);
    assert_eq!(block.content[1]["marks"], json!(["code"]));
    assert!(e.undo() && e.undo());
    assert_eq!(*e.page(), p)
}

#[test]
fn moves_properties_and_cycles_are_atomic() {
    let p = page("project");
    let parent = p.blocks[1].id;
    let id = p.blocks[0].id;
    let mut e = Editor::new(p.clone()).unwrap();
    e.apply(
        [
            Command::Move {
                id,
                parent: Some(parent),
                index: 1,
            },
            Command::SetProperty {
                block: Some(parent),
                key: "tone".into(),
                value: json!("red"),
            },
        ],
        None,
    )
    .unwrap();
    assert_eq!(e.page().blocks[0].children[1].id, id);
    assert_eq!(e.page().blocks[0].props["tone"], "red");
    assert!(
        e.apply(
            [Command::Move {
                id: parent,
                parent: Some(id),
                index: 0
            }],
            None
        )
        .is_err()
    );
    assert!(
        e.apply(
            [Command::Insert {
                parent: None,
                index: 0,
                block: p.blocks[0].clone()
            }],
            None
        )
        .is_err()
    );
    assert!(
        e.apply([Command::SetTitle("oops".into())], cursor(id, 100))
            .is_err()
    );
    assert!(e.undo());
    assert_eq!(*e.page(), p)
}

#[test]
fn duplicate_remaps_only_internal_references() {
    let mut p = page("project");
    let local = p.blocks[1].children[1].id;
    let external = p.blocks[0].id;
    let refs = &mut p.blocks[1].children[0].content;
    for block in [local, external] {
        refs.push(
            serde_json::from_value(json!({"type":"blockRef","pageId":p.id,"blockId":block}))
                .unwrap(),
        );
    }
    let copy = duplicate(&p.blocks[1], p.id);
    assert_ne!(copy.id, p.blocks[1].id);
    assert_ne!(copy.children[1].id, local);
    assert_eq!(
        copy.children[0].content[1]["blockId"],
        json!(copy.children[1].id)
    );
    assert_eq!(copy.children[0].content[2]["blockId"], json!(external));
    p.blocks.push(copy);
    p.validate().unwrap();
}

#[test]
fn empty_page_recovery_and_invalid_props() {
    let p = page("checklist");
    let id = p.blocks[1].id;
    let mut e = Editor::new(p.clone()).unwrap();
    assert_eq!(e.page().display_title(), p.blocks[0].text().unwrap());
    assert!(
        e.apply(
            [Command::SetProperty {
                block: Some(id),
                key: "checked".into(),
                value: json!("invalid")
            }],
            None
        )
        .is_err()
    );
    e.apply(p.blocks.iter().map(|b| Command::Delete { id: b.id }), None)
        .unwrap();
    assert_eq!(e.page().blocks.len(), 1);
    assert_eq!(e.page().display_title(), "Untitled");
    assert!(e.undo());
    assert_eq!(*e.page(), p)
}

#[test]
fn resource_limits() {
    let mut p = Page::default();
    for _ in 1..MAX_DEPTH {
        let mut parent = Block::paragraph("");
        parent.kind = "core.callout".into();
        parent.children = std::mem::take(&mut p.blocks);
        p.blocks.push(parent);
    }
    Document::open(&serde_json::to_vec(&p).unwrap()).unwrap();
    let mut extra = p.blocks[0].clone();
    extra.id = Uuid::new_v4();
    extra.children = std::mem::take(&mut p.blocks);
    p.blocks.push(extra);
    assert!(Document::open(&serde_json::to_vec(&p).unwrap()).is_err());
    assert!(Document::open(&vec![b' '; MAX_BYTES + 1]).is_err());
    p.blocks = (0..=MAX_BLOCKS).map(|_| Block::paragraph("")).collect();
    assert!(p.validate().is_err());
}

#[test]
fn generated_transactions_round_trip_or_roll_back() {
    use rand::{Rng, SeedableRng, rngs::SmallRng};
    use unicode_segmentation::UnicodeSegmentation;
    for seed in 0..16 {
        let mut rng = SmallRng::seed_from_u64(seed);
        let mut e = Editor::new(Page::default()).unwrap();
        for _ in 0..64 {
            let before = e.page().clone();
            let count = before.blocks.len();
            let i = rng.random_range(0..count);
            let b = &before.blocks[i];
            let id = b.id;
            let len = b.text().unwrap().graphemes(true).count();
            let at = rng.random_range(0..=len);
            let range = at..rng.random_range(at..=len);
            let index = rng.random_range(0..=count);
            let command = match rng.random_range(0..9) {
                0 => Command::Insert {
                    parent: None,
                    index,
                    block: Block::paragraph("a界👩🏿‍💻"),
                },
                1 => Command::Delete { id },
                2 => Command::Move {
                    id,
                    index,
                    parent: None,
                },
                3 => Command::Split {
                    id,
                    at,
                    right: Uuid::new_v4(),
                },
                4 => Command::Join { id },
                5 => Command::ToggleMark {
                    id,
                    range,
                    mark: Mark::Italic,
                },
                6 => Command::SetLink {
                    id,
                    range,
                    link: Some("https://example.org".into()),
                },
                _ => Command::Replace {
                    id,
                    range,
                    text: "e\u{301}".into(),
                },
            };
            if e.apply([command], None).is_err() {
                assert_eq!(*e.page(), before);
            } else {
                let after = e.page().clone();
                let bytes = serde_json::to_vec(&after).unwrap();
                let Document::Editable(reloaded) = Document::open(&bytes).unwrap() else {
                    panic!()
                };
                assert_eq!(after, reloaded);
                if before != after {
                    assert!(e.undo());
                    assert_eq!(*e.page(), before);
                    assert!(e.redo());
                    assert_eq!(*e.page(), after);
                }
            }
        }
    }
}

#[test]
fn unsupported_container_blocks_direct_child_edits() {
    let mut p = page("project");
    p.blocks[1].version = 3;
    let id = p.blocks[1].children[0].id;
    let mut e = Editor::new(p.clone()).unwrap();
    assert!(e.apply([Command::Delete { id }], None).is_err());
    assert!(e.apply([replace(id, "no")], None).is_err());
    assert!(e.select(cursor(id, 0)).is_err());
    assert_eq!(*e.page(), p);
}

#[test]
fn typing_coalesces_and_invalid_link_does_not_commit() {
    let mut e = Editor::new(Page::default()).unwrap();
    let id = e.page().blocks[0].id;
    for i in 0..10 {
        e.apply(
            [Command::Replace {
                id,
                range: i..i,
                text: "x".into(),
            }],
            None,
        )
        .unwrap();
    }
    let p = e.page().clone();
    assert_eq!(p.blocks[0].content.len(), 1);
    assert!(
        e.apply(
            [Command::SetLink {
                id,
                range: 0..4,
                link: Some("broken".into())
            }],
            None
        )
        .is_err()
    );
    assert_eq!(*e.page(), p);
    e.apply(
        [Command::SetLink {
            id,
            range: 0..4,
            link: Some("https://example.org".into()),
        }],
        None,
    )
    .unwrap();
    assert_eq!(e.page().blocks[0].content[0]["link"], "https://example.org");
    e.apply(
        [Command::SetLink {
            id,
            range: 0..4,
            link: None,
        }],
        None,
    )
    .unwrap();
    assert_eq!(*e.page(), p);
}

#[test]
fn typing_inside_a_formatted_run_keeps_the_style() {
    let mut e = Editor::new(page("checklist")).unwrap();
    let id = e.page().blocks[0].id;
    e.apply(
        [Command::Replace {
            id,
            range: 2..2,
            text: "!".into(),
        }],
        None,
    )
    .unwrap();
    let runs = &e.page().blocks[0].content;
    assert_eq!(runs[1]["marks"], json!(["bold", "italic"]));
    assert_eq!(runs[1]["link"], "https://example.org");
    assert_eq!(runs[0]["custom"], true);
    assert_eq!(runs[2]["custom"], true);
}

#[test]
fn unknown_numeric_payload_is_preserved() {
    let raw = include_str!("../../../../../packages/document-spec/fixtures/valid/widget.json")
        .replace(
            "\"settings\":",
            "\"largeId\": 123456789012345678901234567890, \"settings\":",
        );
    let bytes = Document::open(raw.as_bytes()).unwrap().export().unwrap();
    assert!(
        String::from_utf8(bytes)
            .unwrap()
            .contains("123456789012345678901234567890")
    );
}

#[test]
fn span_replacement_preserves_formatted_edges_and_protects_widgets() {
    let mut left = Block::paragraph("one");
    left.content[0].insert("marks".into(), json!(["bold"]));
    let mut right = Block::paragraph("three");
    right.content[0].insert("marks".into(), json!(["italic"]));
    let start = Anchor {
        block: left.id,
        grapheme: 1,
    };
    let end = Anchor {
        block: right.id,
        grapheme: 2,
    };
    let mut p = Page {
        blocks: vec![left, Block::paragraph("two"), right],
        ..Default::default()
    };
    let cmd = || Command::ReplaceSpan {
        start,
        end,
        text: "1\n2\n3".into(),
    };
    let mut e = Editor::new(p.clone()).unwrap();
    e.apply([cmd()], None).unwrap();
    let blocks = &e.page().blocks;
    assert_eq!(blocks[0].text().unwrap(), "o1");
    assert_eq!(blocks[2].text().unwrap(), "3ree");
    assert_eq!(
        blocks[0].content[0]["marks"],
        p.blocks[0].content[0]["marks"]
    );
    assert_eq!(
        blocks[2].content.last().unwrap()["marks"],
        p.blocks[2].content[0]["marks"]
    );
    assert_eq!(blocks[2].id, end.block);
    assert!(e.undo());
    assert_eq!(e.page(), &p);
    p.blocks[1].kind = "example.widget".into();
    let mut protected = Editor::new(p.clone()).unwrap();
    assert!(protected.apply([cmd()], None).is_err());
    assert_eq!(protected.page(), &p);
    assert!(!protected.can_undo());
}

#[test]
fn styles_preserve_identity_and_protect_formatted_text() {
    let original = page("checklist");
    let mut editor = Editor::new(original.clone()).unwrap();
    let id = original.blocks[0].id;
    let task = original.blocks[1].id;
    let style = |id, style| Command::Style { id, style };
    editor
        .apply([style(id, BlockStyle::Heading(3))], cursor(id, 2))
        .unwrap();
    let heading = &editor.page().blocks[0];
    assert_eq!(heading.id, id);
    assert_eq!(heading.props["level"], 3);
    assert_eq!(heading.content, original.blocks[0].content);
    assert!(
        editor
            .apply(
                [style(task, BlockStyle::Bullet), style(id, BlockStyle::Code)],
                None
            )
            .is_err()
    );
    assert_eq!(editor.page().blocks[1], original.blocks[1]);
    assert!(
        editor
            .apply([style(id, BlockStyle::Heading(7))], None)
            .is_err()
    );
    assert!(editor.undo());
    assert_eq!(editor.page(), &original);
    editor.apply([style(task, BlockStyle::Task)], None).unwrap();
    assert_eq!(editor.page(), &original);
    editor
        .apply([style(task, BlockStyle::Bullet)], None)
        .unwrap();
    assert!(!editor.page().blocks[1].props.contains_key("checked"));
    assert!(editor.undo());
    assert_eq!(editor.page(), &original);
}
