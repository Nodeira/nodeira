import {accounts} from "./accounts.js";
import {pageBytes,pageLimit} from "./block-model.js";
import {localMarkdown} from "./direct.js";
import {widgets,summary} from "./block-tools.js";
import {pluginForm,pluginRail} from "./plugins.js";
import {exportVault,readVault} from "./portable.js";
import {reviewImport} from "./import.js";
import {prepare,fileView} from "./files.js";
import {pageHistory,settingsSummary} from "./history.js";
import {namedId, palette, inspector, targets} from "./commands.js";
import {connect,openLocal} from "./replica.js";
import {editor, block, text} from "./editor.js";
import {button, icons, vaultSettings, treeModel, drawTree, noteURL} from "./explorer.js";

const $ = id => document.getElementById(id);
const status = message => { $("status").textContent = message; };
const entries = () => [...book.rows.values()];
const title = page => page.title || text(page.blocks[0]).split("\n")[0] || "Untitled";
const states = new Map();
let book, vault, state, activeEditor, busy = false;

function collapse(value) {
  $("workspace").classList.toggle("collapsed",value);
  $("toggle").setAttribute("aria-expanded",!value);
}
function focusEditor() {
  if (matchMedia("(max-width:700px)").matches) collapse(true);
  if (activeEditor) activeEditor.focus();
  else ($("content").querySelector("textarea,button:not(:disabled)")??$("tools").querySelector("button")??$("new")).focus();
}
function hiddenWidgets() {
  const ids = state.hiddenWidgets??book.rows.get(vault)?.data.disabledPlugins;
  return Array.isArray(ids) ? ids.filter(id=>widgets.some(w=>w.id===id)) : [];
}

// Keep navigation independent on reload, with the last layout as the
// starting point for a newly opened tab.
function layout(key) {
  return sessionStorage.getItem(key) ?? localStorage.getItem(key);
}
function saveLayout(key,value) {
  sessionStorage.setItem(key,value);
  localStorage.setItem(key,value);
}
function remember() {
  if (!vault) return;
  try {
    saveLayout(book.server + "/active",vault);
    saveLayout(book.server + "/" + vault,JSON.stringify({
      hiddenWidgets:state.hiddenWidgets, destination:state.destination, showLinks:book.localOnly && state.showLinks,
      selected:state.selected, tabs:state.tabs, folded:[...state.folded], view:state.view
    }));
  } catch { /* Layout is optional. Document persistence is reported separately. */ }
}

// The fragment stays out of HTTP requests and works with the offline shell.
// Resolve the vault from the record so moving or renaming it keeps the URL.
function route() {
  const match = /^#\/(note|local)\/(.*)$/.exec(location.hash);
  return match && {local:match[1]==="local",id:match[2]};
}

let pendingLink;
function address(replace=false) {
  const row = book.rows.get(state.selected);
  const url = row?.data.entry ? noteURL(row.id,book.localOnly) : "/";
  if (location.pathname+location.search+location.hash===url && history.state?.vault===vault) return;
  const method = replace ? "replaceState" : "pushState";
  history[method]({vault}, "", url);
}

function follow(link,fallback) {
  const row = book.rows.get(link.id);
  const owner = row?.data.entry && book.rows.get(row.data.vault);
  if (!owner || (treeModel(owner.data.folders).hidden(row.data.entry.folder) && !row.conflict)) {
    // A peer may have shared the link before the record finished syncing.
    activate(fallback,{missing:link});
    return;
  }
  activate(owner.id,{target:row});
}

function activate(id,{target,missing,empty=false}={}) {
  pendingLink = missing;
  if (state) {
    state.query = $("search").value;
    state.scroll.set(state.selected,$("paper").scrollTop);
  }
  vault = id;
  if (!states.has(id)) {
    let saved;
    try { saved = JSON.parse(layout(book.server + "/" + id)); } catch {}
    states.set(id, {
      hiddenWidgets:saved?.hiddenWidgets, destination:saved?.destination, showLinks:saved?.showLinks,
      selected:saved?.selected, tabs:saved?.tabs ?? [], folded:new Set(saved?.folded),
      view:saved?.view ?? "Files", query:"", scroll:new Map()
    });
  }
  state = states.get(id);
  if (target) {
    state.query = "";
    const entry = target.data.entry;
    state.view = entry.trashed ? "Trash" : "Files";
    treeModel(book.rows.get(id).data.folders).reveal(entry.folder,state.folded);
    selectPage(target.id);
  } else if (missing || empty) state.selected = undefined;
  $("search").value = state.query;
  $("custom").hidden = true;
  refresh();
}

function addVault() {
  const dialog = $("nameDialog");
  $("subject").textContent = "Vault name";
  const field = $("name");
  field.value = "";
  field.setCustomValidity("");
  field.oninput = () => field.setCustomValidity("");
  dialog.querySelector("form").onsubmit = e => {
    if (e.submitter?.value === "cancel") return;
    const name = field.value.trim();
    if (!name || entries().some(r => !r.data.entry && r.data.name.toLowerCase() === name.toLowerCase())) {
      e.preventDefault();
      field.setCustomValidity("Enter a unique vault name.");
      field.reportValidity();
      return;
    }
    const id = crypto.randomUUID();
    book.edit({vault:id,name,icon:"folder",folders:[]});
    activate(id);
    address();
  };
  dialog.showModal();
  field.focus();
}

function selectPage(id) {
  state.selected = id;
  const entry = book.rows.get(id)?.data.entry;
  if (entry && !entry.trashed) {
    if (!state.tabs.includes(id)) state.tabs.push(id);
    state.destination = entry.folder??null;
  }
}

function openPage(id) {
  pendingLink = null;
  state.scroll.set(state.selected,$("paper").scrollTop);
  selectPage(id);
  if (matchMedia("(max-width:700px)").matches) collapse(true);
  refresh();
  address();
  focusEditor();
}

function newPage(folder = state.destination??null, blocks = [block()],name = "") {
  if (!vault) return addVault();
  const owner = book.rows.get(vault);
  if (owner.conflict) return openPage(vault);
  const model = treeModel(owner.data.folders);
  if (folder && (!model.index.has(folder) || model.hidden(folder))) return;
  model.reveal(folder,state.folded);
  const page = {id:crypto.randomUUID(),schemaVersion:1,title:name,properties:{},blocks};
  book.edit({vault,entry:{folder,file:null,editor:page}});
  $("search").value = "";
  state.view = "Files";
  openPage(page.id);
}

function tabs(owner) {
  const panel = $("tabs");
  const left = panel.scrollLeft;
  panel.replaceChildren();
  const model = treeModel(owner.data.folders);
  state.tabs = state.tabs.filter(id => {
    const data = book.rows.get(id)?.data;
    return data?.vault === vault && data.entry && !data.entry.trashed && !model.hidden(data.entry.folder);
  });
  for (const id of state.tabs) {
    const label = title(book.rows.get(id).data.entry.editor);
    const tab = document.createElement("div");
    const choose = button(label, () => openPage(id));
    if (state.selected === id) choose.setAttribute("aria-current","page");
    const close = button("×", () => {
      const index = state.tabs.indexOf(id);
      state.tabs.splice(index,1);
      if (state.selected === id) openPage(state.tabs[index] ?? state.tabs.at(-1));
      else { tabs(owner); remember(); }
    }, "Close " + label);
    tab.append(choose,close);
    panel.append(tab);
  }
  panel.scrollLeft = left;
}

let pluginCommands = [], updateReports;
function pluginOpen(id) {
  $("search").value = "";
  state.view = "Files";
  const model = treeModel(book.rows.get(vault).data.folders);
  model.reveal(book.rows.get(id)?.data.entry?.folder,state.folded);
  openPage(id);
}
function navigation() {
  const menu = $("vault");
  menu.replaceChildren();
  const vaults = entries().filter(r => !r.data.entry);
  for (const {id,data} of vaults) menu.add(new Option(data.name,id));
  menu.value = vault ?? "";
  $("attach").disabled = !vault || !!book.rows.get(vault)?.conflict;
  $("customize").disabled = !vault;
  $("newFolder").hidden = !vault;
  const owner = book.rows.get(vault);
  pluginCommands = pluginRail($("pluginRail"),book,owner,state.selected,refresh,pluginOpen);
  if (!owner) { $("new").title = "Create a vault"; return; }
  $("customize").textContent = icons.get(owner.data.icon) ?? "▱";
  $("customize").disabled = !!owner.conflict;
  const current = row => book.rows.get(row.id) === row && row.data.vault === vault;
  $("vaultHistory").onclick = () => {
    $("custom").hidden = true;
    pageHistory(book,owner,refresh);
  };
  $("customize").onclick = () => {
    if (!$("custom").hidden) { $("custom").hidden = true; return; }
    vaultSettings(owner,vaults,data => {
      if (!current(owner) || owner.conflict) return status("Vault changed · reopen settings");
      book.edit(data);
      refresh();
    });
  };
  for (const item of $("views").querySelectorAll(":scope > button")) item.setAttribute("aria-pressed", item.textContent === state.view);
  const query = $("search").value.trim().toLowerCase();
  const pages = entries().filter(r => {
    const entry = r.data.entry;
    if (!entry || r.data.vault !== vault) return false;
    if (state.view === "Tasks" && !entry.editor.blocks.some(b => b.kind === "core.check")) return false;
    return r.conflict || !query || [entry.editor.title,...entry.editor.blocks.map(text)].join(" ").toLowerCase().includes(query);
  });
  drawTree({owner,localOnly:book.localOnly,pages,state,query,title,openPage,newPage,addFiles,current,remember,save:row => {
    book.edit(row.data);
    refresh();
  }});
  tabs(owner);
  remember();
}

let releasePreview;
function refresh(changed) {
  if (!state) return;
  if (pendingLink && changed && (changed.has(pendingLink.id) ||
      changed.has(book.rows.get(pendingLink.id)?.data.vault))) return follow(pendingLink,vault);
  if (!vault && entries().some(row => !row.data.entry))
    return activate(entries().find(row => !row.data.entry).id,{missing:pendingLink});
  const owner = book.rows.get(vault);
  const selected = state.selected;
  const current = book.rows.get(selected);
  const model = treeModel(owner?.data.folders ?? []);
  if (current?.data.entry && model.hidden(current.data.entry.folder) && !current.conflict) {
    state.selected = undefined;
    address(true);
    return refresh();
  }
  navigation();
  showLinks();
  const pluginChanged = changed?.has(vault) && current?.data.entry?.editor.properties.pluginId;
  if (changed && selected && !changed.has(selected) && !pluginChanged) {
    updateReports?.();
    // Preserve focus and text selection if only the surrounding folders changed.
    if (changed.has(vault) && current?.data.entry && $("path")) {
      const path = [owner.data.name, model.path(current.data.entry.folder)].filter(Boolean).join(" / ");
      $("path").textContent = $("path").title = path;
    }
    return;
  }
  const tools = $("tools"), content = $("content");
  updateReports = null;
  activeEditor = null;
  releasePreview?.();
  releasePreview = null;
  tools.replaceChildren();
  content.replaceChildren();
  const row = book.rows.get(selected);
  if (!row || row.data.vault !== vault) {
    if (pendingLink) {
      const message = document.createElement("p");
      message.textContent = "This note is unavailable. Check your account, sync status or Trash.";
      content.append(message);
    }
    content.append(button(vault ? "＋ Create a note" : "＋ Create a vault", () => newPage()));
    return;
  }
  if (row.conflict) {
    review(row,tools,content);
    return;
  }
  const entry = row.data.entry;
  if (!entry) return;
  const crumb = document.createElement("span");
  crumb.id = "path";
  crumb.textContent = [owner.data.name, model.path(entry.folder)].filter(Boolean).join(" / ");
  crumb.title = crumb.textContent;
  const links = button("Links",toggleLinks);
  links.setAttribute("aria-controls","inspector");
  links.setAttribute("aria-expanded",!!state.showLinks);
  tools.append(crumb,links);
  let label = title(entry.editor);
  const save = () => {
    book.edit(row.data);
    const next = title(entry.editor);
    if (label !== next || $("search").value) navigation();
    if (state.showLinks) counts(entry.editor);
    label = next;
  };
  tools.append(button(entry.file?"File history":"History", () => pageHistory(book,row,refresh)));
  const props = entry.editor.properties;
  tools.append(button(props.pinned ? "Unpin" : "Pin", () => {
    const pinned = !props.pinned;
    if (pageBytes({...entry.editor,properties:{...props,pinned}})>pageLimit)
      return status("Shorten this page before changing the pin · 4 MiB limit");
    props.pinned = pinned;
    save(); refresh();
  }),button(entry.trashed ? "Restore" : "Move to Trash", () => {
    entry.trashed = !entry.trashed;
    save(); state.selected = null; refresh(); address(true);
  }));
  if (entry.file) {
    releasePreview = fileView(content,book,row,save,blocks =>
      newPage(entry.folder,blocks,entry.editor.title.replace(/\.(md|markdown)$/i,"")));
  } else {
    activeEditor = editor(content,entry.editor,save,hiddenWidgets);
    updateReports = pluginForm(content,book,owner,row,refresh,pluginOpen,save);
  }
  $("paper").scrollTop = state.scroll.get(selected) ?? 0;
}

function standalone() {
  const opener = document.activeElement;
  let imported = false;
  const owner = book.rows.get(vault);
  const folder = state.destination??null;
  const path = owner && treeModel(owner.data.folders).path(folder);
  const vaultName = owner?.data.name;
  const destination = owner && !owner.conflict ? {
    label:[owner.data.name,path].filter(Boolean).join(" / "),
    create(blocks,name) {
      const current = book.rows.get(vault);
      const model = treeModel(owner.data.folders);
      if (owner!==current || owner.conflict || owner.data.name!==vaultName ||
          folder && (!model.index.has(folder) || model.hidden(folder) || model.path(folder)!==path))
        throw Error("The destination changed. Reopen Local Markdown to review it.");
      newPage(folder,blocks,name);
      imported = true;
    }
  } : null;
  $("direct").addEventListener("close",()=>{
    // The sign-in button is hidden once the local workspace has opened.
    // On import the newly created editor was inert behind the modal.
    if (imported || opener===document.body || !opener.getClientRects().length) {
      if (state.selected) focusEditor();
      else $("markdown").focus();
    }
  },{once:true});
  localMarkdown(book.server,destination);
}

// Only pre-multitab clients use the exclusive mode. Modern tabs can all
// hold a shared lock while editing. Serialize the one-time transition so
// an old, still-open editor cannot overwrite another tab's IndexedDB rows.
let compatibleEditor;
function waitForLegacyEditor() {
  return compatibleEditor ??= new Promise((ready,reject)=>{
    const hint = setTimeout(()=>{
      $("problem").textContent = "An older version is editing notes. Once saved, refresh that tab. This one will continue automatically.";
    },500);
    navigator.locks.request("nodeira-writer",{mode:"shared"},()=>{
      clearTimeout(hint);
      $("problem").textContent = "";
      ready();
      return new Promise(done=>window.addEventListener("pagehide",done,{once:true}));
    }).catch(error=>{clearTimeout(hint); reject(error);});
  });
}

async function login(token,localOnly=false,direct=false) {
  if (busy || book) return;
  busy = true;
  $("problem").textContent = "";
  try {
    status("Connecting…");
    await waitForLegacyEditor();
    book = localOnly ? await openLocal(refresh,status) : await connect(token, refresh, status);
    await book.start();
    $("welcome").hidden = true;
    for (const id of ["toggle","lock","workspace","commands","portable"]) $(id).hidden = false;
    const vaults = entries().filter(r => !r.data.entry);
    let prior;
    try { prior = layout(book.server + "/active"); } catch {}
    const fallback = vaults.find(r => r.id === prior)?.id ?? vaults[0]?.id;
    const capture = new URLSearchParams(location.search).has("capture");
    const link = route();
    if (link && link.local===localOnly) follow(link,fallback);
    else activate(fallback);
    if (!pendingLink) address(true);
    if (state.selected && matchMedia("(max-width:700px)").matches) collapse(true);
    if (direct) standalone();
    else if (localOnly && !vault && !pendingLink) snapshot();
    else if (capture && vault) quickCapture();
  } catch (error) {
    $("problem").textContent = error.message;
    status("");
  } finally { busy = false; }
}

$("deviceLogin").onsubmit = event => {
  event.preventDefault();
  const token = $("token").value.trim();
  $("token").value = "";
  login(token);
};
$("device").onchange = async event => {
  const file = event.target.files[0];
  $("problem").textContent = "";
  if (!file) return;
  event.target.value = "";
  try {
    if (file.size > 32768) throw Error("Invalid device file");
    const device = JSON.parse(await file.text());
    if (new URL(device.url).origin !== location.origin || typeof device.token !== "string")
      throw Error("Choose a device file for this server.");
    login(device.token);
  } catch (error) { $("problem").textContent = error.message; }
};
$("markdown").onclick = standalone;
$("standalone").onclick = ()=>login(null,true,true);
$("local").onclick = () => login(null,true);
if (route()?.local) {
  $("lock").onclick = ()=>{ history.replaceState(null,"","/"); location.reload(); };
  login(null,true);
} else accounts(login);
window.addEventListener("popstate",event=>{
  if (!state) return;
  const link = route();
  if (link && link.local!==book.localOnly) return location.reload();
  if (link) follow(link,vault);
  else if (!location.hash) {
    const id = event.state?.vault;
    activate(book.rows.has(id) ? id : vault,{empty:true});
  }
});
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
$("toggle").onclick = () => collapse(!$("workspace").classList.contains("collapsed"));
$("addVault").onclick = addVault;
$("new").onclick = () => newPage();
$("vault").onchange = () => { activate($("vault").value); address(); };
$("search").oninput = navigation;
$("search").onkeydown = event=>{
  if (event.isComposing) return;
  const first = $("tree").querySelector("[data-key]");
  if (event.key==="Escape") {
    $("search").value = "";
    navigation();
    if (state.selected) focusEditor();
  } else if (first && event.key==="ArrowDown") first.focus();
  else if (first && event.key==="Enter") first.click();
  else return;
  event.preventDefault();
};
for (const item of $("views").querySelectorAll(":scope > button")) item.onclick = () => {
  collapse(false);
  state.view = item.textContent;
  navigation();
};
window.addEventListener("keydown", event => {
  if (!state || event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
  if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase()==="o") {
    event.preventDefault();
    standalone();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.altKey && event.key.toLowerCase()==="l" && vault) {
    event.preventDefault();
    toggleLinks();
    return;
  }
  if (event.key==="Escape" && $("inspector").contains(event.target)) {
    event.preventDefault();
    toggleLinks();
    return;
  }
  if (event.key==="F6" && ($("explorer").contains(event.target) || $("inspector").contains(event.target)) && state.selected) {
    event.preventDefault();
    focusEditor();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "p") {
    event.preventDefault();
    commands(event.shiftKey);
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.altKey && event.key.toLowerCase() === "n") {
    event.preventDefault();
    quickCapture();
    return;
  }
  if (event.key === "F6" || (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    collapse(false);
    if (event.key === "F6") {
      state.view = "Files";
      $("search").value = "";
      const folder = book.rows.get(state.selected)?.data.entry?.folder;
      if (vault) treeModel(book.rows.get(vault).data.folders).reveal(folder,state.folded);
      navigation();
      ($("tree").querySelector("[aria-current]") ?? $("root")).focus();
    } else {
      $("search").focus();
      $("search").select();
    }
  }
});

function counts(page) {
  for (const w of widgets) {
    const info = $("info-"+w.id);
    if (!info) continue;
    summary(info,w,page.blocks);
    const action = $("insert-"+w.id);
    if (action) {
      const present = page.blocks.some(b=>b.kind===w.kind && b.version===1);
      action.textContent = present?"Remove from page":"Insert in page";
      action.setAttribute("aria-label",present?"Remove "+w.name+" from page":"Insert "+w.name+" in page");
    }
  }
}

function showLinks() {
  const row = book.rows.get(state.selected), owner = book.rows.get(vault);
  const panel = $("inspector");
  if (!owner || !state.showLinks) {
    panel.hidden = true;
    return;
  }
  const focused = panel.contains(document.activeElement) ? document.activeElement : null;
  panel.hidden = false;
  inspector(row,targets(owner,entries()),title,openPage,links => {
    if (book.rows.get(row.id) !== row || row.conflict) return;
    row.data.entry.editor.properties.pageLinks = links;
    book.edit(row.data);
    showLinks();
  },treeModel(owner.data.folders));
  panel.prepend(button("×",toggleLinks,"Close inspector"));
  panel.append(button("Manage page plugins",()=>pluginCommands.at(-1)?.run()));
  const entry = row?.data.entry;
  for (const w of widgets) {
    const section = document.createElement("section");
    const heading = document.createElement("strong");
    heading.textContent = w.name;
    const enabled = !hiddenWidgets().includes(w.id);
    const toggle = button(enabled?"Enabled":"Disabled",()=>{
      const hidden = new Set(hiddenWidgets());
      if (enabled) hidden.add(w.id); else hidden.delete(w.id);
      state.hiddenWidgets = [...hidden];
      remember();
      activeEditor?.redraw();
      showLinks();
      $("enable-"+w.id).focus();
    },"Enable "+w.name+" in this vault");
    toggle.id = "enable-"+w.id;
    toggle.setAttribute("aria-pressed",enabled);
    section.append(heading,toggle);
    if (enabled && entry && !row.conflict && !entry.trashed) {
      const info = document.createElement("div");
      info.id = "info-"+w.id;
      section.append(info);
      if (!entry.file) {
        const action = button("",()=>activeEditor?.toggleWidget(w));
        action.id = "insert-"+w.id;
        section.append(action);
      }
    }
    panel.append(section);
  }
  if (entry) counts(entry.editor);
  if (focused?.matches("input") && panel.querySelector("input")) {
    const find = panel.querySelector("input");
    find.value = focused.value;
    find.oninput();
    find.focus();
    find.setSelectionRange(focused.selectionStart,focused.selectionEnd);
  } else if (focused?.id) $(focused.id)?.focus();
}
function toggleLinks() {
  state.showLinks = !state.showLinks;
  remember();
  showLinks();
  $("tools").querySelector('[aria-controls="inspector"]')?.setAttribute("aria-expanded",state.showLinks);
  if (state.showLinks) {
    if (matchMedia("(max-width:700px)").matches) collapse(true);
    ($("inspector").querySelector("input")??$("inspector").querySelector("button"))?.focus();
  } else focusEditor();
}

async function quickCapture() {
  if (!vault) return addVault();
  const id = vault;
  const inbox = await namedId(id,"nodeira/inbox");
  const owner = book.rows.get(id);
  if (vault !== id || !owner || $("capture").open) return;
  if (owner.conflict) return openPage(id);
  const dialog = $("capture"), field = $("thought");
  const existing = owner.data.folders.find(f => f.id === inbox || (!f.parent && f.name === "Inbox"));
  const model = treeModel(owner.data.folders);
  const folder = existing ? (model.hidden(existing.id) ? null : existing.id) : inbox;
  $("destination").textContent = [owner.data.name,existing ? model.path(folder) : "Inbox"].filter(Boolean).join(" / ");
  field.value = "";
  field.setCustomValidity("");
  field.oninput = () => field.setCustomValidity("");
  const form = dialog.querySelector("form");
  field.onkeydown = e => {
    if (e.key === "Enter" && !e.isComposing && (e.ctrlKey || e.metaKey)) form.requestSubmit();
  };
  form.onsubmit = e => {
    e.preventDefault();
    const value = field.value;
    const blocks = value.split("\n").map(block);
    if (book.rows.get(id) !== owner || owner.conflict || vault !== id)
      field.setCustomValidity("Vault changed. Copy your draft and reopen capture.");
    else if (!value.trim() || blocks.length > 10000 || pageBytes(blocks) > pageLimit-1024)
      field.setCustomValidity("Enter a nonempty note under 4 MiB and 10,000 blocks.");
    if (!field.reportValidity()) return;
    if (!existing) {
      owner.data.folders.push({id:inbox,name:"Inbox",parent:null});
      book.edit(owner.data);
    }
    dialog.close();
    newPage(folder,blocks);
  };
  $("cancelCapture").onclick = () => dialog.close();
  dialog.showModal();
  field.focus();
}

function commands(commandsOnly) {
  const owner = book.rows.get(vault);
  const items = [
    ["Quick capture in Inbox",quickCapture],
    ["New note",() => newPage()],
    ["Add files",() => addFiles()],
    ["Open local Markdown",standalone],
    ["Import Markdown folder",() => importFolder("Markdown")],
    ["Import Google Keep folder",() => importFolder("Google Keep")],
    ["New vault",addVault],
    ["Portable vault backup and recovery",snapshot],
    ["Toggle explorer",() => $("toggle").click()],
    ["Toggle page links and plugin inspector",toggleLinks]
  ].map(([label,run]) => ({label,run,command:true}));
  items.push(...pluginCommands);
  const current = book.rows.get(state.selected);
  if (owner && !owner.conflict)
    items.push({label:"Vault history",command:true,run:() => pageHistory(book,owner,refresh)});
  if (current?.data.entry && !current.conflict)
    items.push({label:current.data.entry.file?"File history":"Page history",command:true,run:() => pageHistory(book,current,refresh)});
  if (owner) {
    const model = treeModel(owner.data.folders);
    for (const row of targets(owner,entries())) {
      const page = row.data.entry.editor;
      items.push({label:[title(page),model.path(row.data.entry.folder)].filter(Boolean).join("  ·  "),
        body:page.blocks.map(text).join(" "), run:() => openPage(row.id)});
    }
  }
  palette(items,commandsOnly);
}
$("commands").onclick = () => commands(true);
$("quick").onclick = quickCapture;

async function prepareOffline() {
  try {
    if (navigator.serviceWorker.controller) {
      navigator.serviceWorker.addEventListener("controllerchange",()=>{
        $("update").hidden = false;
      });
    }
    await navigator.serviceWorker.register("/worker.js",{updateViaCache:"none"});
    const notice = $("update");
    notice.querySelector("button").onclick = ()=>{ notice.hidden = true; };
    await navigator.serviceWorker.ready;
    $("availability").textContent = "Offline ready · Stay signed in or reuse your device file to reopen saved notes.";
  } catch {
    $("availability").textContent = "Offline startup unavailable in this browser.";
  }
}
prepareOffline();

function review(row,tools,content) {
  const warning = document.createElement("p");
  const kind = !row.data.entry ? "vault" : row.data.entry.file ? "file" : "page";
  const tabs = !!row.variants;
  warning.textContent = (tabs ? "Two tabs changed this " : "Both devices changed this ")+kind+". The version you set aside will be saved in local "+
    kind+" history."+(kind==="vault"?" New folders from both versions will be kept.":"");
  const comparison = document.createElement("div");
  comparison.id = "comparison";
  content.append(warning,comparison);
  for (const [label,data] of [[tabs?"First draft":"Local draft",row.data],[tabs?"Other draft":"Server · revision " + row.rev,row.conflict]]) {
    const panel = document.createElement("section");
    const add = (tag,value) => {
      const element = document.createElement(tag);
      element.textContent = value;
      panel.append(element);
    };
    add("strong",label);
    if (data.entry) {
      const page = data.entry.editor;
      if (page.title) add("h2",page.title);
      if (data.entry.file) {
        const model = treeModel(book.rows.get(data.vault).data.folders);
        add("p",data.entry.file.name+" · "+(model.path(data.entry.folder)||"Vault root"));
      }
      if (data.entry.trashed) add("p","In Trash");
      for (const block of page.blocks) add("div",text(block) || block.kind);
    } else {
      add("h2",data.name);
      for (const line of settingsSummary(data)) add("div",line);
      const model = treeModel(data.folders);
      for (const f of data.folders) add("div",model.path(f.id) + (f.trashed ? " · Trash" : ""));
    }
    const details = document.createElement("details"), heading = document.createElement("summary");
    heading.textContent = "Full record";
    const preview = document.createElement("pre");
    preview.textContent = JSON.stringify(data,null,2);
    details.append(heading,preview);
    panel.append(details);
    comparison.append(panel);
  }
  async function decide(local) {
    for (const child of tools.children) child.disabled = true;
    try {
      await book.resolve(row.id,local);
    } catch (error) {
      warning.textContent = "Could not finish review. "+error.message;
      for (const child of tools.children) child.disabled = false;
    }
  }
  tools.append(button(tabs?"Keep first":"Keep local", () => decide(true)),button(tabs?"Use other":"Use server", () => decide(false)));
}

$("attach").onclick = () => addFiles();
function addFiles(folder = state.destination??null) {
  if (!vault) return addVault();
  const owner = book.rows.get(vault);
  if (owner.conflict) return openPage(vault);
  const dialog = $("importFiles"), form = dialog.querySelector("form");
  const problem = dialog.querySelector("[role=alert]"), target = $("fileFolder");
  const picker = $("uploads"), submit = form.querySelector(".primary");
  const model = treeModel(owner.data.folders);
  problem.textContent = "";
  picker.value = "";
  target.replaceChildren(new Option(owner.data.name+" /",""));
  for (const f of owner.data.folders)
    if (!model.hidden(f.id)) target.add(new Option(model.path(f.id),f.id));
  target.value = folder ?? "";
  $("cancelFiles").onclick = () => dialog.close();
  dialog.oncancel = event => { if (submit.disabled) event.preventDefault(); };
  form.onsubmit = async event => {
    event.preventDefault();
    const files = [...picker.files], parent = target.value || null;
    const failures = [];
    for (const element of form.elements) element.disabled = true;
    try {
      for (const file of files) {
        problem.textContent = "Copying "+file.name+"…";
        try {
          const {data,blob} = await prepare(file,owner.id,parent);
          if (book.rows.get(vault) !== owner || owner.conflict || model.hidden(parent))
            throw Error("Vault changed. Reopen Add files.");
          await book.attach(data,blob);
          model.reveal(parent,state.folded);
          state.view = "Files";
          $("search").value = "";
          openPage(data.entry.editor.id);
        } catch (error) { failures.push(file.name+" · "+error.message); }
      }
      if (!failures.length) dialog.close();
      else {
        picker.value = "";
        problem.textContent = failures.join("\n");
      }
    } finally {
      for (const element of form.elements) element.disabled = false;
    }
  };
  dialog.showModal();
}

function importFolder(kind) {
  if (!vault) return addVault();
  const owner = book.rows.get(vault);
  if (owner.conflict) return openPage(vault);
  reviewImport(book,owner,kind,id => {
    state.view = "Files";
    $("search").value = "";
    openPage(id);
  });
}
for (const action of $("importFiles").querySelectorAll("[data-kind]")) {
  action.onclick = () => {
    $("importFiles").close();
    importFolder(action.dataset.kind);
  };
}

$("portable").onclick = snapshot;
function snapshot() {
  const dialog = $("snapshot"), info = dialog.querySelector("[role=status]");
  const restore = $("restoreVault"), download = $("exportVault");
  const owner = book.rows.get(vault);
  $("pack").hidden = !owner;
  $("unpack").hidden = !book.localOnly;
  $("restoreHint").hidden = book.localOnly;
  if (owner) $("pack").querySelector("p").textContent =
    "Save "+owner.data.name+" with its notes, Trash, settings and original attachments. This unencrypted copy excludes credentials and revision history.";
  info.textContent = "";
  let staged, working = false;
  restore.hidden = true;
  function freeze(value) {
    working = value;
    for (const control of dialog.querySelectorAll("button")) control.disabled = working;
  }
  dialog.oncancel = event => { if (working) event.preventDefault(); };
  dialog.onclose = () => { staged = undefined; };
  $("closeSnapshot").onclick = () => dialog.close();
  download.onclick = async () => {
    freeze(true);
    info.textContent = "Preparing vault…";
    try {
      const tar = await exportVault(book,vault,state,value=>{ info.textContent = value; });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(tar);
      link.download = "nodeira-"+vault+".tar";
      link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),30000);
      info.textContent = "Archive ready. Check your downloads before clearing local data.";
    } catch (error) { info.textContent = error.message; }
    finally { freeze(false); }
  };
  for (const [trigger,input] of [["readTar","tar"],["readFolder","directory"]]) {
    $(trigger).onclick = () => $(input).click();
    $(input).onchange = async () => {
      if (!$(input).files.length) return;
      staged = undefined;
      restore.hidden = true;
      freeze(true);
      info.textContent = "Checking snapshot…";
      try {
        staged = await readVault($(input).files,input==="directory");
        info.textContent = staged.rows[0].name+" · "+(staged.rows.length-1)+" pages · "+staged.blobs.size+" files";
        restore.hidden = false;
      } catch (error) { info.textContent = error.message; }
      finally { $(input).value = ""; freeze(false); }
    };
  }
  restore.onclick = async () => {
    freeze(true);
    try {
      await book.restore(staged);
      const {layout,rows} = staged;
      states.set(rows[0].vault,{...layout,folded:new Set(layout.folded),query:"",scroll:new Map()});
      activate(rows[0].vault);
      address();
      dialog.close();
    } catch (error) { info.textContent = error.message; }
    finally { freeze(false); }
  };
  dialog.showModal();
}
