import {button, treeModel} from "./explorer.js";

const $ = id => document.getElementById(id);

// RFC 9562 UUIDv5 with the vault as namespace, as used by Rust and Kotlin.
export async function namedId(vault, name) {
  const namespace = vault.replaceAll("-","").match(/../g).map(pair => parseInt(pair,16));
  const bytes = new Uint8Array([...namespace,...new TextEncoder().encode(name)]);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-1",bytes));
  digest[6] = (digest[6] & 15) | 80;
  digest[8] = (digest[8] & 63) | 128;
  const hex = Array.from(digest.slice(0,16),b => b.toString(16).padStart(2,"0")).join("");
  return [hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20)].join("-");
}

function inline(blocks, id) {
  return blocks.some(b => b.content.some(run =>
    ["pageRef","blockRef"].includes(run.type) && run.pageId === id) || inline(b.children,id));
}

export function targets(owner, entries) {
  const model = treeModel(owner.data.folders);
  return entries.filter(r => r.data.vault === owner.id && r.data.entry &&
    r.data.entry.editor.properties.pageType!=="task" && !r.data.entry.trashed && !model.hidden(r.data.entry.folder));
}

function references(page,id) {
  const attachments = page.properties.keepAttachments;
  return (Array.isArray(attachments) && attachments.includes(id)) || inline(page.blocks,id);
}

export function inspector(row, pages, title, openPage, save, model) {
  const panel = $("inspector");
  if (panel.hidden) return;
  const heading = document.createElement("strong");
  heading.textContent = "Page links";
  panel.replaceChildren(heading);
  const entry = row?.data.entry;
  if (!entry || row.conflict || entry.trashed) {
    panel.append("Select an available page to see its links.");
    return;
  }
  const page = entry.editor;
  const outgoing = page.properties.pageLinks;
  const writable = !entry.file && (outgoing === undefined ||
    (outgoing && typeof outgoing === "object" && !Array.isArray(outgoing)));
  const links = document.createElement("div"), backs = document.createElement("div");
  const find = document.createElement("input");
  find.placeholder = "Find a page to link";
  find.setAttribute("aria-label","Find a page to link");
  const choices = document.createElement("div");
  const candidates = pages.filter(r => r !== row);
  function toggle(id, added) {
    const updated = {...outgoing};
    if (added) updated[id] = true;
    else delete updated[id];
    save(updated);
    panel.querySelector("input")?.focus();
  }
  function item(target, removable) {
    const line = document.createElement("div");
    line.className = "row";
    const label = title(target.data.entry.editor);
    line.append(button(label, () => openPage(target.id)));
    if (removable && writable) line.append(button("×", () => toggle(target.id,false),"Unlink " + label));
    return line;
  }
  const missing = new Set(Object.keys(outgoing ?? {}).filter(id => outgoing[id] === true));
  for (const target of candidates) {
    missing.delete(target.id);
    const remote = target.data.entry.editor;
    const linked = outgoing?.[target.id] === true;
    if (linked || references(page,target.id)) links.append(item(target,linked));
    if (remote.properties.pageLinks?.[row.id] === true || references(remote,row.id)) backs.append(item(target,false));
  }
  for (const id of missing) {
    if (writable) links.append(button("Unlink unavailable page", () => toggle(id,false)));
  }
  find.oninput = () => {
    choices.replaceChildren();
    const query = find.value.toLowerCase().trim();
    if (!query) return;
    for (const target of candidates) {
      const label = title(target.data.entry.editor);
      if (outgoing?.[target.id] !== undefined || !(label+" "+model.path(target.data.entry.folder)).toLowerCase().includes(query)) continue;
      choices.append(button("Link " + label, () => toggle(target.id,true)));
    }
    if (!choices.childElementCount) choices.textContent = "No unlinked matches";
  };
  find.onkeydown = e=>{
    if (e.isComposing || !choices.firstElementChild) return;
    if (e.key==="Enter") choices.firstElementChild.click();
    else if (e.key==="ArrowDown") choices.firstElementChild.focus();
    else return;
    e.preventDefault();
  };
  if (writable) panel.append(find,choices);
  const backHeading = document.createElement("strong");
  backHeading.textContent = "Backlinks";
  panel.append(links.childElementCount ? links : "No links",backHeading,backs.childElementCount ? backs : "No backlinks");
}
