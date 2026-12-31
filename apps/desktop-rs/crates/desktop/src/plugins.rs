//! Trusted contributions only. Renderers see one page and cannot mutate the workspace.
use super::{INK, MUTED, TEAL, section};
use eframe::egui::{self, RichText, Ui};
use nodeira_document::{Block, Command, Editor, Page, Result};

pub struct Plugin {
    pub id: &'static str,
    pub label: &'static str,
    pub icon: &'static str,
    pub kind: &'static str,
    pub render: fn(&mut Ui, &Page),
}
impl Plugin {
    pub fn block(&self) -> Block {
        let mut block = Block::paragraph("");
        block.kind = self.kind.into();
        block
    }
    pub fn find(&self, page: &Page) -> Option<nodeira_document::Uuid> {
        page.blocks
            .iter()
            .find(|b| b.kind == self.kind && b.version == 1)
            .map(|b| b.id)
    }
    pub fn toggle(&self, e: &mut Editor) -> Result<()> {
        if let Some(id) = self.find(e.page()) {
            return e.apply([Command::Delete { id }], e.selection());
        }
        e.apply(
            [Command::Insert {
                parent: None,
                index: e.page().blocks.len(),
                block: self.block(),
            }],
            e.selection(),
        )
    }
}
pub const TASKS: Plugin = Plugin {
    id: "tasks",
    label: "Task summary",
    icon: "success",
    kind: "core.task-summary",
    render: summary,
};
pub const PLUGINS: &[Plugin] = &[
    TASKS,
    Plugin {
        id: "stats",
        label: "Page insights",
        icon: "layers",
        kind: "nodeira.insights",
        render: insights,
    },
];

pub fn counts(page: &Page) -> (usize, usize) {
    let mut done = 0;
    let mut total = 0;
    fn visit(blocks: &[Block], done: &mut usize, total: &mut usize) {
        for b in blocks {
            if b.container() {
                visit(&b.children, done, total)
            }
            if b.kind == "core.check" && b.version == 1 {
                *total += 1;
                if b.props["checked"] == true {
                    *done += 1
                }
            }
        }
    }
    visit(&page.blocks, &mut done, &mut total);
    (done, total)
}
pub fn words(page: &Page) -> usize {
    page.blocks
        .iter()
        .filter_map(|b| b.text().ok())
        .map(|s| s.split_whitespace().count())
        .sum()
}
fn summary(ui: &mut Ui, page: &Page) {
    let (done, total) = counts(page);
    if total == 0 {
        ui.label(RichText::new("No tasks on this page").color(MUTED));
        return;
    }
    ui.label(
        RichText::new(format!("{done} of {total} complete"))
            .color(INK)
            .size(15.),
    );
    ui.add_space(5.);
    ui.add(
        egui::ProgressBar::new(done as f32 / total as f32)
            .fill(TEAL)
            .desired_height(5.),
    );
}
fn insights(ui: &mut Ui, page: &Page) {
    ui.label(
        RichText::new(format!(
            "{} words   ·   {} blocks",
            words(page),
            page.blocks.len()
        ))
        .size(14.)
        .color(INK),
    );
}
pub fn inline(ui: &mut Ui, page: &Page, plugin: &Plugin) {
    egui::Frame::NONE
        .fill(super::NAV)
        .stroke(egui::Stroke::new(1., super::LINE))
        .corner_radius(9)
        .inner_margin(16)
        .show(ui, |ui| {
            ui.set_width(ui.available_width());
            section(ui, plugin.icon, plugin.label);
            ui.add_space(6.);
            (plugin.render)(ui, page);
        });
}
