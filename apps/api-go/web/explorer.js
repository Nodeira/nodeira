const $ = id => document.getElementById(id);
export const icons = new Map(Object.entries({
  folder:"▱", home:"⌂", flag:"⚑", code:"‹›", calendar:"▦", star:"★",
  image:"▧", layers:"◇", list:"☷", pin:"⚐", success:"✓", file:"▤"
}));

export function button(label, action, hint) {
  const node = document.createElement("button");
  node.type = "button";
  node.textContent = label;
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

function notice(message = "") {
  $("notice").hidden = !message;
  $("notice").textContent = message;
}

export function vaultSettings(owner, vaults, save) {
  const form = $("custom");
  const field = $("vaultName");
  const current = owner.data;
  let icon = current.icon;
  field.value = current.name;
  field.setCustomValidity("");
  field.oninput = () => field.setCustomValidity("");
  const choices = $("icons");
  choices.replaceChildren();
  for (const [name,symbol] of icons) {
    const item = button(symbol, () => {
      icon = name;
      for (const child of choices.children) child.setAttribute("aria-pressed", child === item);
    }, name);
    item.setAttribute("aria-pressed", name === icon);
    choices.append(item);
  }
  form.hidden = false;
  field.select();
  $("cancelVault").onclick = () => { form.hidden = true; };
  form.onsubmit = e => {
    e.preventDefault();
    const name = field.value.trim();
    if (!name || vaults.some(v => v !== owner && v.data.name.toLowerCase() === name.toLowerCase())) {
      field.setCustomValidity("Enter a unique vault name.");
      field.reportValidity();
      return;
    }
    form.hidden = true;
    save({...current, name, icon});
  };
}

// Rebuild from current IDs after a pull. Never apply a stale selection to a
// replacement record or to a different vault.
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

export function drawTree({owner, localOnly, pages, state, query, title, openPage, newPage, addFiles, save, current, remember}) {
  const tree = $("tree");
  const folders = owner.data.folders;
  const model = treeModel(folders);
  const nested = state.view === "Files" && !query;
  const rows = [];
  let dragging;
  const active = document.activeElement?.dataset?.key;
  tree.replaceChildren();
  notice();
  $("root").textContent = state.view;
  if (!model.index.has(state.destination) || model.hidden(state.destination)) state.destination = null;
  function chooseFolder(id) {
    state.destination = id;
    const name = model.path(id)||owner.data.name;
    $("root").setAttribute("aria-pressed",!id);
    $("new").title = "New note in "+name;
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

  function editFolder(node, folder, parent) {
    if (!valid()) return;
    const field = document.createElement("input");
    field.setAttribute("aria-label",folder ? "Folder name" : "New folder name");
    field.maxLength = 120;
    field.value = folder?.name ?? "";
    node.before(field);
    node.hidden = !!folder;
    field.focus();
    field.select();
    function cancel() {
      field.onblur = null;
      field.remove();
      if (folder) node.hidden = false;
      else node.remove();
    }
    // Chromium can dispatch blur while replaceChildren is still removing
    // this field. Let the tree refresh finish before touching its children.
    field.onblur = ()=>queueMicrotask(()=>{
      if (field.isConnected && document.activeElement!==field) cancel();
    });
    field.onkeydown = event => {
      event.stopPropagation();
      if (event.key === "Escape") { cancel(); return refocus(folder?.id??parent); }
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      const name = field.value.trim();
      if (!name || !valid()) return;
      const id = folder?.id??crypto.randomUUID();
      if (folder) folder.name = name;
      else folders.push({id,name,parent});
      model.reveal(parent,state.folded);
      if (!folder) state.destination = id;
      save(owner);
      refocus(id);
    };
  }

  function create(parent) {
    const spot = document.createElement("div");
    tree.prepend(spot);
    tree.scrollTop = 0;
    editFolder(spot,null,parent);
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
      row.data.entry.folder = target;
      if (source.id===state.selected) state.destination = target;
    }
    model.reveal(target,state.folded);
    save(row);
  }

  function choose(source) {
    if (!valid()) return;
    const dialog = $("moveDialog");
    const options = $("target");
    options.replaceChildren(new Option(owner.data.name + " /",""));
    for (const f of folders.filter(f => allowed(source,f.id))) {
      options.add(new Option(model.path(f.id),f.id));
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

  function destination(node, id) {
    node.ondragover = e => {
      if (!dragging || !allowed(dragging,id)) return;
      e.preventDefault();
      node.classList.add("drop");
    };
    node.ondragleave = () => node.classList.remove("drop");
    node.ondrop = e => {
      e.preventDefault();
      node.classList.remove("drop");
      if (dragging) move(dragging,id);
    };
  }
  destination($("root"),null);

  function row(node, source, label, activate, parent, actions) {
    const line = document.createElement("div");
    line.className = "treeRow";
    const item = source.folder ? button(label,activate) :
      noteLink(label,noteURL(source.id,localOnly),activate);
    item.dataset.key = source.id;
    item.title = label;
    const folder = source.folder;
    const controls = document.createElement("div");
    controls.className = "actions";
    controls.hidden = true;
    const more = button("⋯",() => {
      const visible = controls.hidden;
      for (const group of tree.querySelectorAll(".actions")) group.hidden = true;
      for (const other of tree.querySelectorAll(".more")) other.setAttribute("aria-expanded","false");
      controls.hidden = !visible;
      more.setAttribute("aria-expanded",visible);
    }, "Actions for " + label);
    more.className = "more";
    more.setAttribute("aria-expanded","false");
    function hide() {
      controls.hidden = true;
      more.setAttribute("aria-expanded","false");
    }
    controls.onkeydown = e=>{
      if (e.key==="Escape") { e.preventDefault(); hide(); item.focus(); }
    };
    for (const [name,fn] of actions) controls.append(button(name, () => {
      hide();
      fn(line);
    }));
    if (nested && !owner.conflict && !source.row?.conflict) {
      controls.append(button("Move to…", () => { hide(); choose(source); }));
      line.draggable = true;
      line.ondragstart = e => { dragging = source; e.dataTransfer.setData("text/plain",label); };
      line.ondragend = () => { dragging = null; };
      if (folder) destination(line,source.id);
    }
    line.append(item);
    if (controls.childElementCount) line.append(more);
    line.oncontextmenu = e => {
      if (e.target.closest("a")) return;
      e.preventDefault();
      more.click();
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
        if (state.folded.has(source.id)) item.click();
        else if (rows[index+1]?.parent === source.id) rows[index+1].item.focus();
      } else if (e.key === "ArrowLeft") {
        if (folder && !state.folded.has(source.id)) item.click();
        else (rows.find(r => r.folder?.id === parent)?.item ?? $("root")).focus();
      } else if (e.key==="Enter" && folder && nested) {
        if (state.folded.has(source.id)) item.click();
        else { chooseFolder(source.id); remember(); }
      } else if (e.key === "F2" && folder && nested) editFolder(line,folder,parent);
      else if (e.key.toLowerCase() === "m" && e.ctrlKey && nested && !source.row?.conflict) choose(source);
      else if (e.key==="F10" && e.shiftKey && controls.childElementCount) {
        if (controls.hidden) more.click();
        controls.firstElementChild.focus();
      } else if (e.key === "Escape") hide();
      else return;
      e.preventDefault();
    };
    return item;
  }

  const children = new Map(), contents = new Map();
  function bucket(map, parent, value) {
    if (!map.has(parent)) map.set(parent, []);
    map.get(parent).push(value);
  }
  for (const f of folders) {
    if (nested && !f.trashed) bucket(children, f.parent ?? null, f);
    else if (state.view === "Trash" && f.trashed && !model.hidden(f.parent) &&
        f.name.toLowerCase().includes(query)) bucket(children, null, f);
  }
  for (const r of pages) {
    const entry = r.data.entry;
    const hidden = model.hidden(entry.folder);
    if (!r.conflict && (hidden || !!entry.trashed !== (state.view === "Trash") ||
        (state.view === "Pinned" && !entry.editor.properties.pinned))) continue;
    bucket(contents,nested && !hidden ? entry.folder ?? null : null,r);
  }
  function list(node,parent) {
    for (const f of children.get(parent) ?? []) {
      const expanded = !state.folded.has(f.id);
      const toggle = () => {
        if (!nested) return;
        state.destination = expanded ? parent : f.id;
        if (expanded) state.folded.add(f.id);
        else state.folded.delete(f.id);
        remember();
        drawTree({owner,localOnly,pages,state,query,title,openPage,newPage,addFiles,save,current,remember});
      };
      const actions = f.trashed ? [] : [
        ["New note", () => newPage(f.id)],
        ["Add files", () => addFiles(f.id)],
        ["New folder", () => create(f.id)],
        ["Rename", line => editFolder(line,f,parent)]
      ];
      actions.push([f.trashed ? "Restore folder" : "Move folder to Trash", () => {
        if (!valid()) return;
        f.trashed = !f.trashed;
        save(owner);
      }]);
      const item = row(node,{id:f.id,folder:f},f.name,toggle,parent,owner.conflict ? [] : actions);
      item.className = "folder";
      if (nested) item.setAttribute("aria-expanded",expanded);
      if (nested && expanded) {
        const branch = document.createElement("div");
        branch.className = "branch";
        node.append(branch);
        list(branch,f.id);
      }
    }
    for (const r of contents.get(parent) ?? []) {
      const entry = r.data.entry;
      const label = (r.conflict ? "⚠ " : entry.editor.properties.pinned ? "★ " : "") + title(entry.editor);
      const item = row(node,{id:r.id,row:r},label,() => openPage(r.id),parent,[]);
      if (r.id === state.selected) item.setAttribute("aria-current","page");
    }
  }
  list(tree,null);
  chooseFolder(state.destination);
  $("root").onkeydown = event => {
    if (event.key === "ArrowDown") { event.preventDefault(); rows[0]?.item.focus(); }
    else if (event.key==="End") { event.preventDefault(); rows.at(-1)?.item.focus(); }
  };
  if (!tree.childElementCount) tree.textContent = query ? "No matches" : "No pages here";
  if (active) rows.find(r => r.item.dataset.key === active)?.item.focus();
}
