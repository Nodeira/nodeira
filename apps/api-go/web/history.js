import {equal,reconcile} from "./merge.js";
import {button,treeModel} from "./explorer.js";
import {text} from "./editor.js";

export function settingsSummary(data) {
  const lines = [];
  for (const [id,plugin] of Object.entries(data.pagePlugins??{})) {
    const name = typeof plugin.name==="string"?plugin.name:id;
    const disabled = Array.isArray(data.disabledPlugins) && data.disabledPlugins.includes(id);
    lines.push(name+(disabled?" · disabled":" · enabled"));
  }
  for (const [plugin,settings] of Object.entries(data.pluginSettings??{})) {
    for (const group of ["moods","fields","checkboxes"]) {
      for (const [key,item] of Object.entries(settings[group]??{})) {
        lines.push([plugin,group,item.label??key,item.removed?"removed":"",...(Array.isArray(item.options)?item.options.filter(v=>typeof v==="string"):[])].filter(Boolean).join(" · "));
      }
    }
  }
  return lines;
}

export function pageHistory(book,row,refresh) {
  const {id,rev} = row;
  const vault = !row.data.entry, file = row.data.entry?.file;
  const shared = !vault && !file && !book.localOnly;
  const original = JSON.stringify(row.data);
  const dialog = document.createElement("dialog");
  dialog.id = "history";
  dialog.setAttribute("aria-label","Page history");
  dialog.innerHTML = `
    <div class="row"><strong>Page history</strong></div>
    <p>Restoring replaces the title, blocks and properties. The current folder stays the same.</p>
    <div class="row"></div>
    <select aria-label="Version"></select>
    <article></article>
    <p role="status"></p>`;
  if (vault || file) {
    const name = vault ? "Vault history" : "File history";
    dialog.setAttribute("aria-label",name);
    dialog.querySelector("strong").textContent = name;
    dialog.querySelector("p").textContent = vault ?
      "Local snapshots include the vault name, icon, folders and plugin settings. Pages stay in their folders. Newly added folders and settings keys are retained." :
      "Local snapshots include file details, folder, Trash state and Markdown edits. Restoring leaves the original bytes intact.";
  }
  const [header,actions] = dialog.querySelectorAll(".row");
  const choices = dialog.querySelector("select");
  const preview = dialog.querySelector("article");
  const message = dialog.querySelector("[role=status]");
  const current = () => book.rows.get(id) === row && !row.conflict &&
    row.rev === rev && JSON.stringify(row.data) === original;
  let latest, candidate, generation = 0;
  function ready() {
    return current() && (choices.value.startsWith("local") || (!row.dirty && rev === latest));
  }
  function blocks(list) {
    for (const block of list) {
      const line = document.createElement("div");
      line.textContent = text(block) || block.kind;
      preview.append(line);
      blocks(block.children);
    }
  }
  async function show() {
    const request = ++generation;
    restore.disabled = true;
    preview.replaceChildren();
    if (!choices.value) return;
    const [source,key] = choices.value.split("/");
    message.textContent = "Loading…";
    try {
      const saved = source === "local" ? await book.local(Number(key)) : null;
      if (source==="local" && saved?.id!==id) throw Error();
      const page = saved ? saved.page??saved.record?.entry?.editor : await book.history(id,key);
      if (request !== generation || !dialog.open) return;
      const heading = document.createElement("strong");
      preview.append(heading);
      if (saved) preview.append(" · " + new Date(saved.date).toLocaleString());
      if (vault) {
        const data = saved.record;
        candidate = reconcile(data,row.data);
        heading.textContent = data.name+" · "+data.icon;
        const model = treeModel(data.folders);
        for (const f of data.folders) preview.append("\n"+model.path(f.id)+(f.trashed?" · Trash":""));
        for (const line of settingsSummary(data)) preview.append("\n"+line);
      } else {
        if (page.id!==id || !Array.isArray(page.blocks)) throw Error();
        heading.textContent = page.title || "Untitled";
        candidate = {...row.data,entry:{...row.data.entry,editor:page}};
        if (file && saved?.record) {
          candidate = reconcile(saved.record,row.data);
          const entry = candidate.entry;
          const model = treeModel(book.rows.get(candidate.vault).data.folders);
          preview.append("\n"+(model.path(entry.folder)||"Vault root")+(entry.trashed?" · Trash":""));
        }
        blocks(page.blocks);
      }
      const details = document.createElement("details"), label = document.createElement("summary");
      label.textContent = vault || file ? "Full record" : "Full document";
      details.append(label,JSON.stringify(saved?.record??page,null,2));
      preview.append(details);
      const unchanged = equal(candidate,row.data);
      restore.disabled = !ready() || unchanged;
      message.textContent = !ready() ? "Sync changes and reopen history." :
        unchanged ? "Current content" : "A local checkpoint will be saved before restoring.";
    } catch {
      if (request === generation) message.textContent = "Could not read this version.";
    }
  }
  async function list(localOnly) {
    restore.disabled = true;
    capture.disabled = true;
    choices.replaceChildren();
    preview.replaceChildren();
    message.textContent = "Loading…";
    const request = ++generation;
    try {
      if (localOnly) {
        const keys = await book.checkpoints(id);
        if (request !== generation) return;
        for (const key of keys.reverse()) choices.add(new Option("Local checkpoint " + key,"local/"+key));
      } else {
        const versions = await book.history(id);
        if (request !== generation) return;
        latest = versions[0]?.rev;
        for (const v of versions) choices.add(new Option(v.date+" UTC · Revision "+v.rev,"server/"+v.rev));
      }
      if (choices.length) await show();
      else message.textContent = "No saved versions yet.";
    } catch {
      if (request === generation) message.textContent = "History unavailable. Try local checkpoints.";
    } finally { capture.disabled = false; }
  }
  const capture = button("Save checkpoint",async () => {
    capture.disabled = true;
    try {
      if (!current()) throw Error();
      await book.checkpoint(row.data);
      await list(true);
    } catch {
      message.textContent = "Checkpoint failed. Check local storage and reopen history.";
      capture.disabled = false;
    }
  });
  const restore = button("Restore this version",async () => {
    const selected = candidate;
    const selection = generation;
    restore.disabled = true;
    try {
      if (!ready()) throw Error();
      await book.checkpoint(row.data);
      if (!dialog.open || selection !== generation || !ready()) throw Error();
      book.edit(selected);
      dialog.close();
      refresh();
    } catch {
      message.textContent = current() ? "Restore failed. Check local storage and reopen history." :
        "The item changed while history was open. Reopen history to review the latest version.";
    }
  });
  choices.onchange = show;
  header.append(button("Close",() => dialog.close()));
  if (shared) actions.append(button("Shared",() => list(false)),button("Local",() => list(true)));
  actions.append(capture);
  dialog.append(restore);
  dialog.onclose = () => dialog.remove();
  document.body.append(dialog);
  dialog.showModal();
  list(!shared);
}
