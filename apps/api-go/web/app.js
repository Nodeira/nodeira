import {publishTasks,standaloneTask} from "./tasks.js";
import {sessions,settingsPage,localAvatar,showReminders,updateReminderBadge,configureIntegrations,glyph,mount,palette,quickNotes,pages as openTabs,navigation as navState,vaultEditor,inspectorOpen,explorerOpen} from "./ui.js";
import {accounts} from "./accounts.js";
import {figure} from "./format.js";
import {isCanvasPage,pageBytes,pageLimit,listNumbers} from "./block-model.js";
import {localMarkdown} from "./direct.js";
import {widgets,summary} from "./block-tools.js";
import {pluginForm,pluginRail} from "./plugins.js";
import {exportVault,readVault} from "./portable.js";
import {reviewImport} from "./import.js";
import {prepare,fileView} from "./files.js";
import {pageHistory,settingsSummary} from "./history.js";
import {namedId, inspector, targets} from "./commands.js";
import {connect,openLocal} from "./replica.js";
import {editor, block, text} from "./editor.js";
import {button, treeModel, drawTree, noteURL} from "./explorer.js";

const $ = id => document.getElementById(id);
const status = message => { $("status").textContent = message; };
const entries = () => [...book.rows.values()];
const title = page => page.title || text(page.blocks[0]).split("\n")[0] || (isCanvasPage(page)?"Untitled canvas":"Untitled");
const states = new Map();
let book, vault, state, activeEditor, busy = false;

const preview = document.documentElement.dataset.preview==="local";
const previewSettings=preview&&new URLSearchParams(location.search).get("settings");
mount({
  commands:()=>commands(true), portable:snapshot, newPage:()=>newPage(), newCanvas:()=>newCanvas(), addVault,
  quick:quickCapture, markdown:standalone, attach:()=>addFiles(), editVault,
  toggleExplorer:()=>collapse(!$("workspace").classList.contains("collapsed")),
  toggleInspector:toggleLinks,
  activate:id=>{activate(id);address();}, search:navigation,
  navigate:showView,
  filterFiles:kind=>{
    state.fileType=kind;
    state.filteredFolded=new Set();
    navigation();
  },
  standalone:()=>login(null,true,true), openLocal:()=>login(null,true)
});

function inboxFolder(owner) {
  return owner?.data.folders.find(f=>!f.parent&&!f.trashed&&f.name==="Inbox");
}
function fileType(entry){
  return entry.file?.kind??(isCanvasPage(entry.editor)?"Canvas":entry.editor.properties.pluginId?"Plugin":"Note");
}
function revealCreated(entry){
  if(!state.fileType)return;
  if(state.fileType!==fileType(entry))state.fileType="";
  else treeModel(book.rows.get(vault).data.folders).reveal(entry.folder,state.filteredFolded);
}
function isQuick(entry,inbox){
  return !!(inbox && entry && entry.folder===inbox.id && !entry.file &&
    !entry.editor.properties.pluginId && !isCanvasPage(entry.editor));
}
function showView(view) {
  if(view==="Quick Notes"||view==="Tasks"){
    if(!vault)return addVault();
    pendingLink=null;
    if(!state.collection)state.scroll.set(state.selected,$("paper").scrollTop);
    state.collection=view;
    state.view="Files";
    collapse(matchMedia("(max-width:700px)").matches);
    refresh();
    address();
    return;
  }
  collapse(false);
  const leaving=state.collection;
  state.collection=null;
  state.view=view;
  if(leaving){refresh();address();}
  else navigation();
}
function collapse(value) {
  explorerOpen.set(!value);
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
      selected:state.selected, collection:state.collection, tabs:state.tabs, folded:[...state.folded], view:state.view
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
  const url = !state.collection && row?.data.entry ? noteURL(row.id,book.localOnly) : "/";
  if (location.pathname+location.search+location.hash===url && history.state?.vault===vault && history.state?.collection===state.collection) return;
  const method = replace ? "replaceState" : "pushState";
  history[method]({vault,collection:state.collection}, "", url);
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

function activate(id,{target,missing,empty=false,collection=null}={}) {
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
      selected:saved?.selected, collection:saved?.collection??(saved?.quickOpen?"Quick Notes":null), tabs:saved?.tabs ?? [], folded:new Set(saved?.folded),
      view:saved?.view==="Tasks"?"Files":saved?.view??"Files", query:"", scroll:new Map()
    });
  }
  state = states.get(id);
  if (target) {
    state.query = "";
    const entry = target.data.entry;
    state.view = entry.trashed ? "Trash" : "Files";
    treeModel(book.rows.get(id).data.folders).reveal(entry.folder,state.folded);
    selectPage(target.id);
  } else if (missing || empty) {
    state.collection=collection;
    if(!collection)state.selected=undefined;
  }
  $("search").value = state.query;
  vaultEditor.set(null);
  refresh();
}

function addVault() {
  const id=crypto.randomUUID();
  vaultEditor.set({
    owner:{id,name:"",icon:"folder"},
    save(name,icon){
      book.edit({vault:id,name,icon,folders:[]});
      activate(id);
      address();
    }
  });
}

function selectPage(id) {
  state.collection=null;
  state.selected = id;
  const entry = book.rows.get(id)?.data.entry;
  if (entry && !entry.trashed) {
    if (!state.tabs.includes(id)) state.tabs.push(id);
    state.destination = isQuick(entry,inboxFolder(book.rows.get(vault)))?null:entry.folder??null;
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

function newCanvas(folder) {
  const id = newPage(folder,[figure("canvas")],"",{pageType:"canvas"});
  if (id) renameCanvas(id);
}

function renameCanvas(id) {
  collapse(false);
  if(state.fileType!=="Canvas")state.fileType="";
  state.filteredFolded?.clear();
  navigation({renameId:id});
}

async function attachments(vaultId) {
  const id=await namedId(vaultId,"nodeira/attachments");
  const owner=book.rows.get(vaultId);
  if(!owner || owner.conflict || vaultId!==vault) throw Error("Vault changed. Reopen the item.");
  const folders=owner.data.folders;
  const existing=folders.find(f=>!f.parent&&!f.trashed&&f.name==="Attachments");
  // Leave any renamed or trashed folder and its files intact.
  const folder=existing??{id:folders.some(f=>f.id===id)?crypto.randomUUID():id,name:"Attachments",parent:null};
  return {owner,folder,existing};
}

async function moveAttachment(row) {
  try {
    const {owner,folder,existing}=await attachments(row.data.vault);
    if(book.rows.get(row.id)!==row || row.conflict || row.data.entry.trashed)return;
    if(!existing){
      owner.data.folders.push(folder);
      state.folded.add(folder.id);
    }
    row.data.entry.folder=folder.id;
    delete row.data.entry.editor.properties.treePosition;
    book.editMany(existing?[row.data]:[owner.data,row.data]);
    if(state.selected===row.id)state.destination=folder.id;
    refresh(new Set([row.id]));
  } catch(error){status(error.message);}
}

function pinButton(row) {
  const control=button(row.data.entry.editor.properties.pinned?"Unpin":"Pin",()=>togglePin(row));
  control.id="pagePin";
  return control;
}

function togglePin(row) {
  if(book.rows.get(row.id)!==row || row.conflict || row.data.vault!==vault || row.data.entry.trashed)return;
  const page=row.data.entry.editor;
  const pinned=!page.properties.pinned;
  if(pageBytes({...page,properties:{...page.properties,pinned}})>pageLimit)
    return status("Shorten this page before changing the pin · 4 MiB limit");
  page.properties.pinned=pinned;
  book.edit(row.data);
  navigation();
  if(state.selected===row.id)$("pagePin")?.replaceWith(pinButton(row));
}

function toggleTrash(row) {
  if (book.rows.get(row.id)!==row || row.conflict || row.data.vault!==vault) return;
  const entry=row.data.entry;
  entry.trashed=!entry.trashed;
  book.edit(row.data);
  if(state.collection && state.selected===row.id)state.selected=undefined;
  if(state.selected!==row.id) return refresh(new Set([row.id]));
  if(!entry.trashed&&standaloneTask(entry)){state.selected=undefined;return showView("Tasks");}
  if(!entry.trashed) return pluginOpen(row.id);
  const index=state.tabs.indexOf(row.id);
  state.tabs=state.tabs.filter(id=>id!==row.id);
  state.selected=state.tabs[index]??state.tabs.at(-1);
  refresh();
  address(true);
}

function newPage(folder = state.destination??null, blocks = [block()],name = "",properties = {},stayQuick=false) {
  if (!vault) return addVault();
  const owner = book.rows.get(vault);
  if (owner.conflict) return openPage(vault);
  const model = treeModel(owner.data.folders);
  if (folder && (!model.index.has(folder) || model.hidden(folder))) return;
  model.reveal(folder,state.folded);
  const page = {id:crypto.randomUUID(),schemaVersion:1,title:name,properties,blocks};
  const entry={folder,file:null,editor:page};
  book.edit({vault,entry});
  if(!stayQuick)revealCreated(entry);
  $("search").value = "";
  state.view = "Files";
  if(stayQuick)refresh();else openPage(page.id);
  return page.id;
}

function tabs(owner) {
  const model = treeModel(owner.data.folders);
  state.tabs = state.tabs.filter(id => {
    const data = book.rows.get(id)?.data;
    return data?.vault === vault && data.entry && !data.entry.trashed && !model.hidden(data.entry.folder);
  });
  openTabs.set({
    tabs:state.tabs.map(id=>({id,label:title(book.rows.get(id).data.entry.editor),canvas:isCanvasPage(book.rows.get(id).data.entry.editor)})),
    selected:state.collection?undefined:state.selected, open:openPage,
    move(id,gap){
      const from=state.tabs.indexOf(id);
      if(from<0||gap===from||gap===from+1)return;
      state.tabs.splice(from,1);
      state.tabs.splice(gap>from?gap-1:gap,0,id);
      tabs(owner);
      remember();
    },
    close(id,scope="one") {
      const index=state.tabs.indexOf(id);
      if(index<0) return;
      const active=state.tabs.includes(state.selected);
      if(scope==="all")state.tabs=[];
      else if(scope==="left")state.tabs.splice(0,index);
      else if(scope==="right")state.tabs.splice(index+1);
      else state.tabs.splice(index,1);
      if(active&&!state.tabs.includes(state.selected)){
        const next=scope==="left"?id:state.tabs[index]??state.tabs.at(-1);
        if(!state.collection)return openPage(next);
        state.selected=next;
      }
      tabs(owner);
      remember();
    }
  });
}

let pluginCommands = [], updateReports;
function pluginOpen(id) {
  $("search").value = "";
  state.view = "Files";
  const model = treeModel(book.rows.get(vault).data.folders);
  model.reveal(book.rows.get(id)?.data.entry?.folder,state.folded);
  openPage(id);
}
function editVault() {
  const owner=book.rows.get(vault);
  if (!owner || owner.conflict) return;
  vaultEditor.set({
    owner:{id:owner.id,name:owner.data.name,icon:owner.data.icon},
    history:()=>pageHistory(book,owner,refresh),
    save(name,icon){
      if (book.rows.get(vault)!==owner || owner.conflict) return status("Vault changed · reopen settings");
      book.edit({...owner.data,name,icon});
      refresh();
    }
  });
}

// Count across the whole vault, independently of search and the active view.
function vaultSummaries(rows) {
  const vaults = new Map();
  for (const {id,data} of rows) {
    if (!data.entry) vaults.set(id,{
      summary:{id,name:data.name,icon:data.icon,notes:0},
      folders:treeModel(data.folders), hidden:new Map()
    });
  }
  for (const {data} of rows) {
    const entry = data.entry;
    if (!entry || entry.file || entry.trashed || standaloneTask(entry)) continue;
    const owner = vaults.get(data.vault);
    if (!owner) continue;
    const folder = entry.folder;
    if (!owner.hidden.has(folder)) owner.hidden.set(folder,owner.folders.hidden(folder));
    if (!owner.hidden.get(folder)) owner.summary.notes++;
  }
  return Array.from(vaults.values(),owner=>owner.summary);
}

function loadTasks(){
  publishTasks(book,entries(),title,refresh,(row,blockId)=>{
    follow({id:row.id,local:book.localOnly},vault);
    address();
    collapse(matchMedia("(max-width:700px)").matches);
    const index=row.data.entry.editor.blocks.findIndex(b=>b.id===blockId);
    const line=$("content").querySelector('[data-index="'+index+'"]');
    line?.scrollIntoView({block:"center"});
    line?.querySelector("input")?.focus({preventScroll:true});
  });
}

function navigation({renameId}={}) {
  const owner = book.rows.get(vault);
  const inbox=inboxFolder(owner);
  const all=entries();
  const visible=!!owner&&state.collection==="Quick Notes";
  const items=visible?all.filter(r=>r.data.vault===vault&&isQuick(r.data.entry,inbox)&&!r.data.entry.trashed)
    .reverse().map(r=>{
      const page=r.data.entry.editor;
      const numbers=listNumbers(page.blocks);
      const lines=page.blocks.map((b,i)=>{
        const prefix=b.kind==="core.check"?(b.props.checked?"☑ ":"☐ "):b.kind==="core.bullet"?(numbers[i]?numbers[i]+". ":"• "):"";
        return prefix+text(b);
      });
      const name=title(page);
      if(!page.title&&text(page.blocks[0])===name)lines.shift();
      const body=lines.join("\n").trim();
      return {id:r.id,title:name,body,search:(name+" "+body).toLowerCase(),pinned:!!page.properties.pinned,
        conflict:!!r.conflict,url:noteURL(r.id,book.localOnly),created:page.properties.quickCapturedAt??0,
        document:page,
        edit:root=>{
          const instance=editor(root,page,()=>{
            if(book.rows.get(r.id)!==r||r.conflict)return;
            book.edit(r.data);
            navigation();
          },undefined,undefined,{compact:true});
          instance.focus();
          return ()=>{instance.dispose();root.replaceChildren();};
        },
        open:()=>openPage(r.id),pin:()=>togglePin(r),trash:()=>toggleTrash(r)};
    }).sort((a,b)=>Number(b.pinned)-Number(a.pinned)||b.created-a.created):[];
  quickNotes.set({visible,items});
  if(state.collection==="Tasks")loadTasks();
  navState.set({active:vault,fileType:state.fileType,view:state.collection||state.view,conflict:!!owner?.conflict,
    vaults:vaultSummaries(entries())});
  $("attach").disabled = !vault || !!owner?.conflict;
  $("newFolder").hidden = !vault;
  pluginCommands = pluginRail(book,owner,state.selected,refresh,pluginOpen);
  if (!owner) { $("new").title = "Create a vault"; return; }
  const current = row => book.rows.get(row.id) === row && row.data.vault === vault;
  const query = $("search").value.trim().toLowerCase();
  const pages = entries().filter(r => {
    const entry = r.data.entry;
    if (!entry || r.data.vault !== vault) return false;
    if(!query&&state.view==="Files"&&!r.conflict&&isQuick(entry,inbox))return false;
    if(state.fileType&&!r.conflict&&fileType(entry)!==state.fileType)return false;
    if(standaloneTask(entry)&&state.view!=="Trash"&&!r.conflict)return false;
    return r.conflict || !query || [entry.editor.title,...entry.editor.blocks.map(text)].join(" ").toLowerCase().includes(query);
  });
  // Keep non-note files, nested folders and conflicts in mixed Inboxes reachable.
  const hiddenInbox=inbox&&!owner.data.folders.some(f=>!f.trashed&&f.parent===inbox.id)&&
    !all.some(r=>r.data.vault===vault&&r.data.entry?.folder===inbox.id&&!r.data.entry.trashed&&
      (!isQuick(r.data.entry,inbox)||r.conflict))?inbox.id:null;
  if(inbox&&state.destination===inbox.id)state.destination=null;
  drawTree({renameId,hiddenInbox,inboxId:inbox?.id,owner,localOnly:book.localOnly,pages,state,query,title,openPage,newPage,newCanvas,togglePin,toggleTrash,moveAttachment,addFiles,current,remember,save:(...rows) => {
    book.editMany(rows.map(row=>row.data));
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
  const selected = state.collection?undefined:state.selected;
  const current = book.rows.get(selected);
  const model = treeModel(owner?.data.folders ?? []);
  const quick=isQuick(current?.data.entry,inboxFolder(owner));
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
    activeEditor?.refreshReferences(changed);
    // Preserve focus and text selection if only the surrounding folders changed.
    if (changed.has(vault) && current?.data.entry && $("path")) {
      const path = [owner.data.name, quick?"Quick Notes":model.path(current.data.entry.folder)].filter(Boolean).join(" / ");
      $("path").textContent = $("path").title = path;
    }
    return;
  }
  const tools = $("tools"), content = $("content");
  updateReports = null;
  activeEditor?.dispose();
  activeEditor = null;
  releasePreview?.();
  releasePreview = null;
  tools.replaceChildren();
  content.replaceChildren();
  if(state.collection)return;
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
  crumb.textContent = [owner.data.name, quick?"Quick Notes":model.path(entry.folder)].filter(Boolean).join(" / ");
  crumb.title = crumb.textContent;
  if(quick)tools.append(button("Quick Notes",()=>showView("Quick Notes"),"Back to Quick Notes"));
  tools.append(crumb);
  let label = title(entry.editor);
  const save = () => {
    book.edit(row.data);
    const next = title(entry.editor);
    if (label !== next || $("search").value) navigation();
    if (state.showLinks) counts(entry.editor);
    label = next;
  };
  if(isCanvasPage(entry.editor)&&!entry.trashed) tools.append(button("Rename",()=>{
    state.view="Files";
    $("search").value="";
    model.reveal(entry.folder,state.folded);
    renameCanvas(row.id);
  },"Rename canvas"));
  tools.append(button(entry.file?"File history":"History", () => pageHistory(book,row,refresh)));
  if(!entry.trashed){
    const remind=button("",()=>showReminders(row.id),"Remind me");
    remind.append(glyph("bell"));
    remind.dataset.reminders=row.id;
    tools.append(remind,pinButton(row));
    updateReminderBadge();
  }
  tools.append(button(entry.trashed ? "Restore" : "Move to Trash", () => toggleTrash(row)));
  if (entry.file) {
    releasePreview = fileView(content,book,row,save,blocks =>
      newPage(entry.folder,blocks,entry.editor.title.replace(/\.(md|markdown)$/i,"")));
  } else {
    activeEditor = editor(content,entry.editor,save,hiddenWidgets,{
      canvases:()=>targets(owner,entries()).filter(r=>r.id!==row.id).flatMap(r=>
        r.data.entry.editor.blocks.filter(b=>b.kind==="nodeira.canvas" && b.version===1).map((block,index)=>
          ({pageId:r.id,block,name:title(r.data.entry.editor)+(isCanvasPage(r.data.entry.editor)?"":" · Canvas "+(index+1))}))),
      targets:()=>targets(owner,entries()).filter(r=>r.id!==row.id).map(r=>({id:r.id,name:title(r.data.entry.editor),kind:r.data.entry.file?.kind})),
      list:()=>targets(owner,entries()).filter(r=>r.data.entry.file?.kind==="Pdf")
        .map(r=>({id:r.id,name:r.data.entry.file.name})),
      bytes:id=>book.original(id), open:openPage,
      async addImage(file) {
        const {data,blob}=await prepare(file,owner.id,null);
        if(data.entry.file.kind!=="Image") throw Error("Choose a PNG, JPEG, GIF, WebP or BMP image.");
        const {owner:active,folder,existing}=await attachments(owner.id);
        data.entry.folder=folder.id;
        if(existing)await book.attach(data,blob);
        else {
          await book.batch(active,{folders:[folder],pages:[data],blobs:[[data.entry.editor.id,blob]]});
          if(vault===owner.id)state.folded.add(folder.id);
        }
        navigation();
        return data.entry.editor.id;
      },
      async add(file) {
        const {data,blob}=await prepare(file,owner.id,entry.folder);
        if(data.entry.file.kind!=="Pdf" || await blob.slice(0,5).text()!=="%PDF-") throw Error("Choose a PDF file.");
        await book.attach(data,blob);
        navigation();
        return data.entry.editor.id;
      }
    });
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
    if (preview && localOnly && !book.rows.size) {
      const {seed}=await import("/preview.js");
      await seed(book,(await import("./bundled.js")).default);
    }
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
    if(location.hash.startsWith("#/tasks/")&&vault){
      const [, ,page,blockId]=location.hash.split("/");
      state.collection="Tasks";state.view="Files";refresh();
      $("tasksView")?.querySelectorAll(".taskLine").forEach(el=>{
        if(el.dataset.key===page+"/"+blockId){el.scrollIntoView({block:"center"});el.querySelector("button")?.focus();}
      });
    }
    if (!pendingLink) address(true);
    if (state.selected && matchMedia("(max-width:700px)").matches) collapse(true);
    const demo=preview?(await import("/preview.js")).demoServer():undefined;
    configureIntegrations({token,preview,demo,loadTasks,active:()=>vault,open:id=>{follow({id,local:localOnly},vault);address();},
      title:id=>{
        const row=book.rows.get(id),entry=row?.data.entry;
        if(entry&&!entry.trashed&&!treeModel(book.rows.get(row.data.vault)?.data.folders??[]).hidden(entry.folder))return title(entry.editor);
      }});
    if (!token?.startsWith("web_")) {
      $("account").hidden=false;
      $("signedInAs").textContent=localOnly?(preview?"Local design preview":"Local workspace"):"Connected with a device token";
      if(localOnly)localAvatar();
      $("localSettings").hidden=!localOnly;
      $("localCopy").onclick=snapshot;
      $("serverSettings").hidden=$("switchAccount").hidden=$("notificationSettings").hidden=true;
      $("account").onclick=()=>settingsPage.set("profile");
      if(preview){
        sessions.set([{username:"Alex",id:"preview",name:"Preview browser",current:true,admin:true,revoke:()=>{}}]);
        $("signedInAs").textContent="Alex · Local design preview";
        $("notificationSettings").hidden=false;
        if(["profile","notifications","apps","admin"].includes(previewSettings)) settingsPage.set(previewSettings);
      }
    }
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
if ((preview && !location.search.includes("login")) || route()?.local) {
  $("lock").onclick = ()=>{ history.replaceState(null,"",preview?"/?login":"/"); location.reload(); };
  login(null,true);
} else accounts(login);
window.addEventListener("popstate",event=>{
  if (!state) return;
  const link = route();
  if (link && link.local!==book.localOnly) return location.reload();
  if (link) follow(link,vault);
  else if (!location.hash) {
    const id = event.state?.vault;
    activate(book.rows.has(id) ? id : vault,{empty:true,collection:event.state?.collection});
  }
});
window.addEventListener("pageshow", event => { if (event.persisted) location.reload(); });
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
window.addEventListener("keydown", event => {
  if (!$("sessions").hidden || !state || event.defaultPrevented || event.isComposing || document.querySelector("dialog[open]")) return;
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
  if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === "k") {
    event.preventDefault();
    commands(true);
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
  if (event.key === "/" && !event.ctrlKey && !event.metaKey && !event.altKey &&
      !event.target.isContentEditable && !event.target.closest("input,textarea,select,[role=menu],[role=textbox]")) {
    event.preventDefault();
    focusSearch();
    return;
  }
  if (event.key === "F6") {
    event.preventDefault();
    collapse(false);
    state.view = "Files";
    $("search").value = "";
    const folder = book.rows.get(state.selected)?.data.entry?.folder;
    if (vault) treeModel(book.rows.get(vault).data.folders).reveal(folder,state.folded);
    navigation();
    ($("tree").querySelector("[aria-current]") ?? $("root")).focus();
  }
});

function focusSearch() {
  if(state.collection){
    const input=$(state.collection==="Tasks"?"taskSearch":"quickSearch");
    input.focus();
    input.select();
    return;
  }
  collapse(false);
  $("search").focus();
  $("search").select();
}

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
  inspectorOpen.set(!state.collection && !!owner && !!state.showLinks);
  const panel = $("inspector");
  if (state.collection || !owner || !state.showLinks) {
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
      if (!entry.file && !isCanvasPage(entry.editor)) {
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
  if (state.collection) return;
  state.showLinks = !state.showLinks;
  remember();
  showLinks();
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
  const existing=inboxFolder(owner);
  const folder=existing?.id??(owner.data.folders.some(f=>f.id===inbox)?crypto.randomUUID():inbox);
  $("destination").textContent = owner.data.name+" / Quick Notes";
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
      owner.data.folders.push({id:folder,name:"Inbox",parent:null});
      book.edit(owner.data);
    }
    dialog.close();
    newPage(folder,blocks,"",{quickCapturedAt:Date.now()},state.collection==="Quick Notes");
  };
  $("cancelCapture").onclick = () => dialog.close();
  dialog.showModal();
  field.focus();
}

function commands(commandsOnly) {
  const owner = book.rows.get(vault);
  const command = (section,icon,label,run,shortcut)=>({section,icon,label,run,shortcut});
  const items = [
    command("Notes","quick","Quick capture",quickCapture,"Ctrl Alt N"),
    command("Notes","note","Quick Notes",()=>showView("Quick Notes")),
    command("Notes","tasks","Tasks",()=>showView("Tasks")),
    command("Notes","bell","Reminders",()=>showReminders()),
    command("Notes","fileAdd","New note",() => newPage()),
    command("Notes","canvas","New canvas",() => newCanvas()),
    command("Notes","search","Search notes",focusSearch,"/"),
    command("Notes","upload","Add files",() => addFiles()),
    ...pluginCommands,
    command("Workspace","sidebar","Toggle explorer",() => $("toggle").click()),
    command("Workspace","link","Toggle page links and plugin inspector",toggleLinks,"Ctrl Alt L"),
    command("Vaults","folderAdd","New vault",addVault),
    command("Vaults","archive","Portable vault backup and recovery",snapshot),
    command("Files and imports","markdown","Open local Markdown",standalone,"Ctrl Shift O"),
    command("Files and imports","import","Import Markdown folder",() => importFolder("Markdown")),
    command("Files and imports","note","Import Google Keep folder",() => importFolder("Google Keep")),
  ];
  const current = book.rows.get(state.selected);
  if(current?.data.entry&&!current.data.entry.trashed&&!state.collection)
    items.push(command("Notes","bell","Remind me about this note",()=>showReminders(current.id)));
  if (owner && !owner.conflict)
    items.push({label:"Vault history",section:"Vaults",icon:"history",run:() => pageHistory(book,owner,refresh)});
  if (current?.data.entry && !current.conflict)
    items.push({label:current.data.entry.file?"File history":"Page history",section:"Notes",icon:"history",run:() => pageHistory(book,current,refresh)});
  if (owner && !commandsOnly) {
    const model = treeModel(owner.data.folders);
    for (const row of targets(owner,entries())) {
      const page = row.data.entry.editor;
      items.push({label:[title(page),isQuick(row.data.entry,inboxFolder(owner))?"Quick Notes":model.path(row.data.entry.folder)].filter(Boolean).join("  ·  "),
        icon:row.data.entry.file?"file":"note", body:page.blocks.map(text).join(" "), run:() => openPage(row.id)});
    }
  }
  palette(items,commandsOnly);
}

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
if (!preview) prepareOffline();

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
    if (!model.hidden(f.id)&&f.id!==inboxFolder(owner)?.id) target.add(new Option(model.path(f.id),f.id));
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
          revealCreated(data.entry);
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
    state.fileType="";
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
