const $ = id => document.getElementById(id);
import {isCanvasPage,pageBytes,pageLimit} from "./block-model.js";
import {glyph,showReminders} from "./ui.js";

const actionIcons = new Map([
  ["×","close"],["⋯","more"],["‹","chevron"],["›","chevron"],["History","history"],
  ["File history","history"],["Pin","pin"],["Unpin","unpin"],["Move to Trash","trash"],["Restore","restore"]
]);
export function button(label, action, hint) {
  const node = document.createElement("button");
  node.type = "button";
  const icon=actionIcons.get(label);
  if (icon) {
    node.append(glyph(icon));
    if(label==="‹") node.classList.add("backArrow");
  }
  if (!icon || label.length>1) node.append(label);
  node.onclick = action;
  if (hint) {
    node.title = hint;
    node.setAttribute("aria-label",hint);
  }
  return node;
}

export function treeModel(folders) {
  const index = new Map(folders.map(f => [f.id,f]));
  const branch = id => {
    const chain = [];
    while (index.has(id) && chain.length < index.size) {
      const f = index.get(id);
      chain.push(f);
      id = f.parent;
    }
    return chain;
  };
  return {
    index,
    path: id => branch(id).reverse().map(f => f.name).join(" / "),
    hidden: id => branch(id).some(f => f.trashed),
    contains: (source, target) => branch(target).some(f => f.id === source),
    reveal: (id, folded) => branch(id).forEach(f => folded.delete(f.id))
  };
}

// Offer conversion only when the rest of the note is empty editor scaffolding.
function boardOnly(page) {
  if(page.properties.pluginId||page.properties.pageType)return;
  const blocks=page.blocks.filter(b=>!(b.kind==="core.paragraph"&&b.version===1&&!b.children.length&&
    !b.content.length&&!Object.keys(b.props).length&&Object.keys(b).length===6));
  if(isCanvasPage({properties:{pageType:"canvas"},blocks}))return blocks[0];
}

function notice(message = "") {
  $("notice").hidden = !message;
  $("notice").textContent = message;
}

// Native anchors preserve middle-click, modified clicks and Copy Link.
export function noteURL(id,localOnly) {
  return "/#/"+(localOnly?"local":"note")+"/"+encodeURIComponent(id);
}

function noteLink(label,url,activate) {
  const link = document.createElement("a");
  link.href = url;
  link.textContent = label;
  link.draggable = false; // The parent row handles moves within the tree.
  link.onclick = event=>{
    if (event.button!==0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    activate();
  };
  return link;
}

const rankStep = 1024;
function rank(row) {
  const value = row.data.entry.editor.properties.treePosition;
  return Number.isSafeInteger(value) ? value : undefined;
}

function comparePosition(a,b) {
  const x = rank(a), y = rank(b);
  if (x===undefined || y===undefined) return Number(x===undefined)-Number(y===undefined) || a.id.localeCompare(b.id);
  return x-y || a.id.localeCompare(b.id);
}

// Unordered siblings start in the displayed order. Leave gaps so later
// movements usually change only the dragged page, even across folders.
function positions(rows,index) {
  const before = index ? rank(rows[index-1]) : undefined;
  const after = index+1<rows.length ? rank(rows[index+1]) : undefined;
  if (rows.every((r,i)=>i===index || rank(r)!==undefined)) {
    const value = before===undefined ? (after??rankStep)-rankStep :
      after===undefined ? before+rankStep : Math.floor(before/2+after/2);
    if (Number.isSafeInteger(value) && (before===undefined || before<value) &&
        (after===undefined || value<after)) return [[rows[index],value]];
  }
  return rows.map((row,i)=>[row,(i+1)*rankStep]).filter(([row,value],i)=>i===index || rank(row)!==value);
}

export function drawTree({renameId,hiddenInbox,inboxId,owner, localOnly, pages, state, query, title, openPage, newPage, newCanvas, togglePin, toggleTrash, moveAttachment, addFiles, save, current, remember}) {
  const tree = $("tree");
  const folders = owner.data.folders;
  const model = treeModel(folders);
  const filtered=!!state.fileType;
  const nested = state.view === "Files" && (!query||filtered);
  const folded=filtered?state.filteredFolded:state.folded;
  const rows = [];
  let dragging;
  const active = document.activeElement?.dataset?.key;
  tree.querySelector(".actions:popover-open")?.hidePopover();
  tree.replaceChildren();
  notice();
  $("root").textContent = state.view;
  if (!model.index.has(state.destination) || model.hidden(state.destination)) state.destination = null;
  function chooseFolder(id) {
    state.destination = id;
    const name = model.path(id)||owner.data.name;
    $("root").setAttribute("aria-pressed",!id);
    $("new").title = "New note in "+name;
    $("newCanvas").title = "New canvas in "+name;
    $("newFolder").title = "New folder in "+name;
    $("attach").title = "Add files to "+name;
    for (const {item,folder} of rows) {
      if (folder && nested) item.setAttribute("aria-pressed",folder.id===id);
    }
  }
  $("root").onclick = ()=>{ chooseFolder(null); remember(); };
  $("newFolder").hidden = !nested || !!owner.conflict;
  if (owner.conflict) tree.append(button("Review vault changes", () => openPage(owner.id)));

  function valid() {
    if (current(owner) && !owner.conflict) return true;
    notice("Vault changed. Review its current version first.");
    return false;
  }

  function refocus(id) {
    const row = Array.from(tree.querySelectorAll("[data-key]")).find(item=>item.dataset.key===id);
    (row??$("root")).focus();
  }

  function editName(node, folder, parent, pageRow) {
    if (!valid()) return;
    const field = document.createElement("input");
    const page=pageRow?.data.entry.editor;
    field.setAttribute("aria-label",page?"Canvas name":folder ? "Folder name" : "New folder name");
    if(!page)field.maxLength = 120;
    field.value = page?.title ?? folder?.name ?? "";
    node.before(field);
    node.hidden = !!folder || !!page;
    field.focus();
    field.select();
    function cancel() {
      field.onblur = null;
      field.remove();
      if (folder || page) node.hidden = false;
      else node.remove();
    }
    // Chromium can dispatch blur while replaceChildren is still removing
    // this field. Let the tree refresh finish before touching its children.
    field.onblur = ()=>queueMicrotask(()=>{
      if (field.isConnected && document.activeElement!==field) cancel();
    });
    field.onkeydown = event => {
      event.stopPropagation();
      if (event.key === "Escape") { cancel(); return refocus(pageRow?.id??folder?.id??parent); }
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      const name = field.value.trim();
      if (!name || !valid()) return;
      if(page){
        if(!current(pageRow)||pageRow.conflict)return cancel();
        if(pageBytes({...page,title:name})>pageLimit)return notice("Canvas name exceeds the page size limit.");
        page.title=name;
        save(pageRow);
        return refocus(pageRow.id);
      }
      const id = folder?.id??crypto.randomUUID();
      if (folder) folder.name = name;
      else folders.push({id,name,parent});
      model.reveal(parent,state.folded);
      if (!folder) {state.destination = id;state.fileType="";}
      save(owner);
      refocus(id);
    };
  }

  function create(parent) {
    const spot = document.createElement("div");
    tree.prepend(spot);
    tree.scrollTop = 0;
    editName(spot,null,parent);
  }
  $("newFolder").onclick = () => create(state.destination);

  function allowed(source, target) {
    return !model.hidden(target) && (!target || model.index.has(target)) &&
      (source.folder ? !model.contains(source.id,target) : true);
  }

  function move(source, target) {
    if (!valid() || !allowed(source,target)) return;
    const row = source.folder ? owner : source.row;
    if (!current(row) || row.conflict) return notice("Item changed. Try again.");
    if (source.folder) source.folder.parent = target;
    else {
      if ((row.data.entry.folder??null)===target) return;
      delete row.data.entry.editor.properties.treePosition;
      row.data.entry.folder = target;
      if (source.id===state.selected) state.destination = target;
    }
    model.reveal(target,state.folded);
    save(row);
  }

  function place(source,parent,anchor,after) {
    if (!valid() || !allowed(source,parent)) return;
    if (source.folder) {
      if (source.folder===anchor || !folders.includes(anchor) || !folders.includes(source.folder)) return;
      folders.splice(folders.indexOf(source.folder),1);
      source.folder.parent = parent;
      folders.splice(folders.indexOf(anchor)+Number(after),0,source.folder);
      model.reveal(parent,state.folded);
      save(owner);
      refocus(source.id);
      return;
    }
    const siblings = contents.get(parent);
    const ordered = siblings.filter(r=>r!==source.row);
    const anchorIndex = ordered.indexOf(anchor);
    if (anchorIndex<0) return;
    const index = anchorIndex+Number(after);
    if (siblings.indexOf(source.row)===index) return;
    ordered.splice(index,0,source.row);
    const updates = positions(ordered,index);
    for (const [row,value] of updates) {
      if (!current(row) || row.conflict) return notice("Review changes in this folder before reordering.");
      const page = row.data.entry.editor;
      if (pageBytes({...page,properties:{...page.properties,treePosition:value}})>pageLimit)
        return notice("A page in this folder is too large to save its position.");
    }
    for (const [row,value] of updates) row.data.entry.editor.properties.treePosition=value;
    source.row.data.entry.folder = parent;
    if (source.id===state.selected) state.destination = parent;
    save(...updates.map(([row])=>row));
    refocus(source.id);
  }

  function choose(source) {
    if (!valid()) return;
    const dialog = $("moveDialog");
    const options = $("target");
    options.replaceChildren(new Option(owner.data.name + " /",""));
    for (const f of folders.filter(f => allowed(source,f.id))) {
      if(f.id===inboxId&&(source.folder||source.row.data.entry.file||isCanvasPage(source.row.data.entry.editor)))continue;
      options.add(new Option(f.id===inboxId?"Quick Notes":model.path(f.id),f.id));
    }
    options.value = (source.folder ? source.folder.parent : source.row.data.entry.folder) ?? "";
    dialog.returnValue = "";
    dialog.onclose = () => {
      if (dialog.returnValue === "ok") move(source,options.value || null);
      refocus(source.id);
    };
    options.onkeydown = e=>{
      if (e.key!=="Enter" || e.isComposing) return;
      e.preventDefault();
      dialog.close("ok");
    };
    dialog.showModal();
    options.focus();
  }

  function destination(node, target, parent) {
    // Folder centers accept children. Their edges sort sibling folders.
    function intent(event) {
      if (!dragging || dragging===target) return;
      if (!target) return "inside";
      if (!target.folder && dragging.folder) return;
      const rect = node.getBoundingClientRect();
      const y = (event.clientY-rect.top)/rect.height;
      if (target.folder && (!dragging.folder || (y>0.27 && y<0.73)))
        return allowed(dragging,target.id) ? "inside" : undefined;
      if (allowed(dragging,parent)) return y<0.5 ? "before" : "after";
    }
    function clear() {
      node.classList.remove("drop");
      delete node.dataset.insert;
    }
    node.ondragover = event=>{
      const direction = intent(event);
      clear();
      if (!direction) return;
      event.preventDefault();
      event.dataTransfer.dropEffect="move";
      if (direction==="inside") node.classList.add("drop");
      else node.dataset.insert=direction;
    };
    node.ondragleave = event=>{if (!node.contains(event.relatedTarget)) clear();};
    node.ondrop = event=>{
      event.preventDefault();
      const direction = intent(event);
      clear();
      if (direction==="inside") move(dragging,target?.id??null);
      else if (direction) place(dragging,parent,target.folder??target.row,direction==="after");
    };
  }
  destination($("root"),null,null);

  function row(node, source, label, activate, parent, actions, index) {
    const line = document.createElement("div");
    line.className = "treeRow";
    const item = source.folder ? button(label,activate) :
      noteLink(label,noteURL(source.id,localOnly),activate);
    const folder = source.folder;
    const entry=source.row?.data.entry;
    const board=entry && isCanvasPage(entry.editor);
    const icon=folder?"folder":source.row.conflict?"warning":board?"board":
      entry.file?.kind==="Image"?"image":entry.file?"file":entry.editor.properties.pluginId==="nodeira-journal"?"calendar":"file";
    item.prepend(glyph(icon));
    item.dataset.key = source.id;
    item.title = label;
    const controls = document.createElement("div");
    controls.className = "actions";
    controls.popover = "auto";
    controls.setAttribute("role","group");
    controls.setAttribute("aria-label","Actions for "+label);
    const more = button("⋯",event => {
      event.preventDefault();
      if (controls.matches(":popover-open")) return hide();
      showActions();
    }, "Actions for " + label);
    more.className = "more";
    more.popoverTargetElement = controls;
    more.setAttribute("aria-expanded","false");
    function hide() { controls.hidePopover(); }
    let convert;
    function showActions(pointer) {
      convert?.remove();
      if(editablePage&&!entry.file&&!entry.trashed&&!board&&boardOnly(entry.editor)){
        convert=addAction("Convert to canvas",()=>{
          if(!current(source.row)||!valid())return;
          const canvas=boardOnly(entry.editor);
          if(!canvas)return;
          const next={...entry.editor,properties:{...entry.editor.properties,pageType:"canvas"},blocks:[canvas]};
          if(pageBytes(next)>pageLimit)return notice("Canvas exceeds the page size limit.");
          entry.editor=next;
          save(source.row);
        },"board");
      }
      controls.showPopover();
      const rect = more.getBoundingClientRect();
      const {offsetWidth:w,offsetHeight:h} = controls;
      const x = pointer?.clientX ?? rect.right-w;
      const below = pointer ? pointer.clientY+4 : rect.bottom+4;
      const above = (pointer?.clientY ?? rect.top)-h-4;
      const top = below+h<=innerHeight-8 || above<0 ? below : above;
      controls.style.left = Math.max(8,Math.min(x,innerWidth-w-8))+"px";
      controls.style.top = Math.max(8,Math.min(top,innerHeight-h-8))+"px";
      controls.firstElementChild.focus({preventScroll:true});
    }
    controls.onbeforetoggle = event => {
      const open = event.newState==="open";
      more.setAttribute("aria-expanded",open);
      if (open) {
        tree.addEventListener("scroll",hide);
        window.addEventListener("resize",hide);
      } else {
        tree.removeEventListener("scroll",hide);
        window.removeEventListener("resize",hide);
      }
    };
    controls.onkeydown = e=>{
      const next = {
        ArrowDown:e.target.nextElementSibling ?? controls.firstElementChild,
        ArrowUp:e.target.previousElementSibling ?? controls.lastElementChild,
        Home:controls.firstElementChild, End:controls.lastElementChild
      }[e.key];
      if (e.key==="Escape") { e.preventDefault(); hide(); item.focus(); }
      else if (next) { e.preventDefault(); next.focus(); }
    };
    controls.onfocusout = e=>{
      if (e.relatedTarget && e.relatedTarget!==more && !controls.contains(e.relatedTarget)) hide();
    };
    function addAction(name,fn,icon) {
      const action = button(name, () => { hide(); fn(line); });
      if(!action.querySelector("svg")) action.prepend(glyph(icon));
      if (icon==="trash") action.className="danger";
      controls.insertBefore(action,controls.querySelector(".danger"));
      return action;
    }
    if (nested && !owner.conflict && !source.row?.conflict) {
      if (!filtered) {
        const siblings = (folder ? children : contents).get(parent);
        if (index>0) actions.push(["Move up",()=>place(source,parent,siblings[index-1],false),"moveUp"]);
        if (index+1<siblings.length) actions.push(["Move down",()=>place(source,parent,siblings[index+1],true),"moveDown"]);
        destination(line,source,parent);
        line.draggable = true;
        line.ondragstart = e => { dragging = source; e.dataTransfer.setData("text/plain",label); };
        line.ondragend = () => {
          dragging = null;
          $("root").classList.remove("drop");
          tree.querySelector(".drop")?.classList.remove("drop");
          tree.querySelectorAll("[data-insert]").forEach(row=>delete row.dataset.insert);
        };
      }
      actions.push(["Move to…", () => choose(source),"move"]);
    }
    const editablePage=entry&&!source.row.conflict&&!owner.conflict;
    if(editablePage){
      if(board&&!entry.trashed)actions.unshift(["Rename",()=>editName(line,null,parent,source.row),"pencil"]);
      if(!entry.trashed){
        const parentFolder=model.index.get(entry.folder);
        if(entry.file?.kind==="Image" && (parentFolder?.name!=="Attachments"||parentFolder.parent))
          actions.push(["Move to Attachments",()=>moveAttachment(source.row),"move"]);
        actions.push([entry.editor.properties.pinned?"Unpin":"Pin",()=>togglePin(source.row),entry.editor.properties.pinned?"unpin":"pin"]);
        actions.push(["Remind me",()=>showReminders(source.row.id),"bell"]);
        actions.push(["Copy link address",async()=>{
          try {await navigator.clipboard.writeText(item.href);}
          catch {notice("Could not copy the link. Open the page and copy its address.");}
        },"link"]);
      }
      actions.push([entry.trashed?"Restore":"Move to Trash",()=>toggleTrash(source.row),entry.trashed?"restore":"trash"]);
    }
    for (const action of actions) addAction(...action);
    line.append(item);
    if(editablePage&&!entry.trashed&&entry.editor.properties.pinned){
      const unpin=button("",()=>togglePin(source.row),"Unpin "+label);
      unpin.className="pinMarker";
      unpin.append(glyph("pin"));
      line.append(unpin);
    }
    if (controls.childElementCount) line.append(more);
    line.oncontextmenu = e => {
      if (e.shiftKey || !controls.childElementCount) return;
      e.preventDefault();
      // Linux fires contextmenu before the right button is released. Opening
      // an auto popover then lets that same release immediately dismiss it.
      if(e.buttons & 2){
        const pending=new AbortController();
        const options={once:true,signal:pending.signal};
        const cancel=()=>pending.abort();
        window.addEventListener("pointercancel",cancel,options);
        window.addEventListener("blur",cancel,options);
        window.addEventListener("pointerup",event=>{
          cancel();
          if(event.button===2&&line.isConnected)showActions(e);
        },options);
      } else showActions(e);
    };
    node.append(line,controls);
    rows.push({item,parent,folder});
    item.onkeydown = e => {
      const index = rows.findIndex(r => r.item === item);
      if (e.key === "ArrowUp") (rows[index-1]?.item ?? $("root")).focus();
      else if (e.key === "ArrowDown") rows[index+1]?.item.focus();
      else if (e.key === "Home") $("root").focus();
      else if (e.key === "End") rows.at(-1).item.focus();
      else if (e.key === "ArrowRight" && folder) {
        if (folded.has(source.id)) item.click();
        else if (rows[index+1]?.parent === source.id) rows[index+1].item.focus();
      } else if (e.key === "ArrowLeft") {
        if (folder && !folded.has(source.id)) item.click();
        else (rows.find(r => r.folder?.id === parent)?.item ?? $("root")).focus();
      } else if (e.key==="Enter" && folder && nested) {
        if (folded.has(source.id)) item.click();
        else { chooseFolder(source.id); remember(); }
      } else if (e.key === "F2" && folder && nested) editName(line,folder,parent);
      else if(e.key==="F2"&&editablePage&&board&&!entry.trashed)editName(line,null,parent,source.row);
      else if(e.key==="Delete"&&editablePage&&!entry.trashed&&!e.repeat){
        toggleTrash(source.row);
        refocus(rows[index+1]?.item.dataset.key??rows[index-1]?.item.dataset.key);
      }
      else if (e.key.toLowerCase() === "m" && e.ctrlKey && nested && !source.row?.conflict) choose(source);
      else if (e.key==="F10" && e.shiftKey && controls.childElementCount) {
        showActions();
      } else if (e.key === "Escape") hide();
      else return;
      e.preventDefault();
    };
    if(board&&editablePage&&renameId===source.id)editName(line,null,parent,source.row);
    return item;
  }

  const children = new Map(), contents = new Map();
  function bucket(map, parent, value) {
    if (!map.has(parent)) map.set(parent, []);
    map.get(parent).push(value);
  }
  for (const f of folders) {
    if (f.id===hiddenInbox)continue;
    if (nested && !f.trashed) bucket(children, f.parent ?? null, f);
    else if (!filtered && state.view === "Trash" && f.trashed && !model.hidden(f.parent) &&
        f.name.toLowerCase().includes(query)) bucket(children, null, f);
  }
  for (const r of pages) {
    const entry = r.data.entry;
    const hidden = model.hidden(entry.folder);
    if (!r.conflict && (hidden || !!entry.trashed !== (state.view === "Trash") ||
        (state.view === "Pinned" && !entry.editor.properties.pinned))) continue;
    bucket(contents,nested && !hidden ? entry.folder ?? null : null,r);
  }
  // Keep only matching branches. Filter expansion never changes the saved tree layout.
  if(filtered && nested){
    const visible=new Set();
    for(let id of contents.keys()){
      while(id&&!visible.has(id)){
        visible.add(id);
        id=model.index.get(id)?.parent;
      }
    }
    for(const [parent,items] of children)children.set(parent,items.filter(f=>visible.has(f.id)));
  }
  function list(node,parent) {
    for (const [index,f] of (children.get(parent) ?? []).entries()) {
      const expanded = !folded.has(f.id);
      const toggle = () => {
        if (!nested) return;
        state.destination = expanded ? parent : f.id;
        if (expanded) folded.add(f.id);
        else folded.delete(f.id);
        remember();
        drawTree({hiddenInbox,inboxId,owner,localOnly,pages,state,query,title,openPage,newPage,newCanvas,togglePin,toggleTrash,moveAttachment,addFiles,save,current,remember});
      };
      const actions = f.trashed ? [] : [
        ["New note", () => newPage(f.id),"fileAdd"],
        ["New canvas", () => newCanvas(f.id),"canvas"],
        ["Add files", () => addFiles(f.id),"upload"],
        ["New folder", () => create(f.id),"folderAdd"],
        ["Rename", line => editName(line,f,parent),"pencil"]
      ];
      actions.push([f.trashed ? "Restore folder" : "Move folder to Trash", () => {
        if (!valid()) return;
        f.trashed = !f.trashed;
        save(owner);
      },f.trashed ? "restore" : "trash"]);
      const item = row(node,{id:f.id,folder:f},f.name,toggle,parent,owner.conflict ? [] : actions,index);
      item.className = "folder";
      if (nested) item.setAttribute("aria-expanded",expanded);
      if (nested && expanded) {
        const branch = document.createElement("div");
        branch.className = "branch";
        node.append(branch);
        list(branch,f.id);
      }
    }
    const files = contents.get(parent) ?? [];
    if (nested) files.sort(comparePosition);
    for (const [index,r] of files.entries()) {
      const entry = r.data.entry;
      const label = title(entry.editor);
      const item = row(node,{id:r.id,row:r},label,() => openPage(r.id),parent,[],index);
      if (r.id === state.selected) item.setAttribute("aria-current","page");
    }
  }
  list(tree,null);
  chooseFolder(state.destination);
  $("root").onkeydown = event => {
    if (event.key === "ArrowDown") { event.preventDefault(); rows[0]?.item.focus(); }
    else if (event.key==="End") { event.preventDefault(); rows.at(-1)?.item.focus(); }
  };
  if (!tree.childElementCount) tree.textContent = query || filtered ? "No matches" : "No pages here";
  if (active && !renameId) rows.find(r => r.item.dataset.key === active)?.item.focus();
}
