import {pageBytes,pageLimit} from "./block-model.js";
import {block,text} from "./editor.js";
import {convert} from "./files.js";
import {button} from "./explorer.js";

const mb = 1024*1024;
const id = () => crypto.randomUUID();
const note = (title,blocks,properties = {}) => ({id:id(),schemaVersion:1,title,blocks,properties});
const safe = name => typeof name === "string" && name.length && !name.startsWith(".") && !/[\\/\0]/.test(name);

async function digest(parts) {
  const hash = await crypto.subtle.digest("SHA-256",await new Blob(parts).arrayBuffer());
  return Array.from(new Uint8Array(hash),b => b.toString(16).padStart(2,"0")).join("");
}

function keep(raw,files) {
  const item = JSON.parse(raw);
  if (item.isTrashed) throw Error("In Keep Trash");
  const {title="",textContent="",listContent=[],attachments=[],labels=[]} = item;
  if (typeof title !== "string" || typeof textContent !== "string" ||
      ![listContent,attachments,labels].every(Array.isArray) ||
      !labels.every(l => typeof l.name === "string") ||
      !listContent.every(l => typeof l.text === "string" && typeof l.isChecked === "boolean") ||
      ![item.createdTimestampUsec,item.userEditedTimestampUsec].every(n => n==null || Number.isSafeInteger(n)) ||
      ![item.isArchived,item.isPinned].every(v => v==null || typeof v === "boolean") ||
      (item.color!=null && typeof item.color !== "string"))
    throw Error("Invalid Keep data");
  if (!textContent && !listContent.length && !attachments.length && !(title && item.createdTimestampUsec!=null))
    throw Error("No supported Keep content");
  const lines = textContent ? textContent.replaceAll("\r\n","\n").split("\n") : [];
  if (lines.length + listContent.length > 10000) throw Error("Too many blocks");
  const blocks = lines.map(block);
  for (const l of listContent) blocks.push({...block(l.text),kind:"core.check",props:{checked:l.isChecked}});
  const page = note(title,blocks.length ? blocks : [block()],{
    pinned:!!item.isPinned,tags:labels.map(l=>l.name),
    keep:{createdTimestampUsec:item.createdTimestampUsec??null,
      userEditedTimestampUsec:item.userEditedTimestampUsec??null,
      color:item.color??null,isArchived:!!item.isArchived}
  });
  const folders = item.isArchived ? ["Archive"] : [];
  const assets = attachments.map(({filePath:name}) => {
    if (!safe(name)) throw Error("Unsafe attachment name");
    const file = files.get(name);
    if (!file) throw Error("Missing attachment · "+name);
    if (file.size > 64*mb) throw Error("Attachment exceeds 64 MiB");
    return file;
  });
  return {page,folders,assets};
}

export async function scan(kind,selection,known,signal) {
  const files = new Map(), notes = [], skipped = [];
  for (const file of selection) {
    const parts = file.webkitRelativePath.split("/").slice(1);
    if (!parts.length || !parts.every(safe)) continue;
    if (parts.length > 33) throw Error("Folder depth exceeds 32");
    files.set(parts.join("/"),file);
  }
  const markdown = kind === "Markdown";
  const paths = [...files.keys()].filter(path => markdown ? /\.(md|markdown)$/i.test(path) :
    !path.includes("/") && /\.json$/i.test(path)).sort();
  if (paths.length > 10000) throw Error("Choose at most 10,000 notes");
  let budget = 0, duplicates = 0;
  for (const path of paths) {
    signal.throwIfAborted();
    try {
      const file = files.get(path);
      if (file.size > 4*mb) throw Error("Source exceeds 4 MiB");
      const bytes = await file.arrayBuffer();
      const raw = new TextDecoder("utf-8",{fatal:true}).decode(bytes);
      if (raw.includes("\0")) throw Error("Binary data");
      const item = markdown ? {
        page:note(file.name.replace(/\.(md|markdown)$/i,""),convert(raw.replaceAll("\r\n","\n"))),
        folders:path.split("/").slice(0,-1),assets:[]
      } : keep(raw,files);
      const hashes = [];
      for (const asset of item.assets) {
        signal.throwIfAborted();
        hashes.push(await digest([asset]));
      }
      const fingerprint = await digest([kind,path,"\0",bytes,...hashes]);
      if (known.has(fingerprint)) { duplicates++; continue; }
      item.page.properties.nodeiraImportV1 = fingerprint;
      const length = pageBytes(item.page);
      if (length > pageLimit) throw Error("Converted page exceeds 4 MiB");
      budget += length;
      notes.push({...item,path,hashes});
    } catch (error) { skipped.push(path+" · "+error.message); }
    if (budget > 128*mb) throw Error("Choose a smaller batch (128 MiB of converted pages)");
  }
  return {kind,notes,duplicates,skipped};
}

async function stage(plan,owner) {
  const folders = [], pages = [], blobs = new Map(), groups = new Map();
  function folder(parent,name) {
    const row = {id:id(),name,parent};
    folders.push(row);
    return row.id;
  }
  const root = folder(null,plan.kind+" import");
  function add(editor,parent,file = null) {
    pages.push({vault:owner.id,entry:{editor,file,folder:parent}});
  }
  for (const item of plan.notes) {
    let parent = root;
    for (const name of item.folders) {
      const key = parent+"/"+name;
      if (!groups.has(key)) groups.set(key,folder(parent,name));
      parent = groups.get(key);
    }
    const page = structuredClone(item.page);
    if (item.assets.length) {
      const label = (page.title || text(page.blocks[0]) || "Untitled").split("\n")[0];
      parent = folder(parent,Array.from(label).slice(0,80).join("") || "Untitled");
      page.properties.keepAttachments = [];
      for (const [i,file] of item.assets.entries()) {
        const data = await file.arrayBuffer();
        if (await digest([data]) !== item.hashes[i]) throw Error("Attachment changed. Review the folder again.");
        const name = file.name;
        const kind = /\.pdf$/i.test(name) ? "Pdf" : /\.(png|jpe?g|bmp|gif|webp)$/i.test(name) ? "Image" : "Other";
        const original = note(name,[block()]);
        add(original,parent,{kind,name,crlf:false});
        blobs.set(original.id,new Blob([data],{type:"application/octet-stream"}));
        page.properties.keepAttachments.push(original.id);
      }
    }
    if (pageBytes(page)>pageLimit) throw Error("Page too large · "+item.path);
    add(page,parent);
  }
  return {folders,pages,blobs};
}

export function reviewImport(book,owner,kind,opened) {
  const dialog = document.createElement("dialog");
  dialog.id = "batch";
  dialog.setAttribute("aria-labelledby","batchTitle");
  dialog.innerHTML = `<h2 id="batchTitle"></h2><p></p><input type="file" webkitdirectory multiple aria-label="Source folder">
    <div role="status"></div><section></section><details><summary>Skipped sources</summary><pre></pre></details>
    <div class="row"></div>`;
  dialog.querySelector("h2").textContent = "Import "+kind;
  dialog.querySelector("p").textContent = "Choose "+(kind === "Markdown" ? "a Markdown folder including subfolders" : "the Keep folder from an extracted Google Takeout export")+
    ". Review the selection before creating notes in "+owner.data.name+".";
  const picker = dialog.querySelector("input"), list = dialog.querySelector("section");
  const status = dialog.querySelector("[role=status]"), details = dialog.querySelector("details");
  let plan, controller;
  const known = () => new Set([...book.rows.values()].filter(r=>r.data.vault===owner.id)
    .map(r=>r.data.entry?.editor.properties.nodeiraImportV1).filter(Boolean));
  function summary() {
    const selected = plan.notes.filter(item=>item.selected);
    status.textContent = selected.length+" of "+plan.notes.length+" selected · "+
      selected.reduce((sum,n)=>sum+n.assets.length,0)+" attachments · "+plan.duplicates+" already imported · "+
      plan.skipped.length+" skipped";
    apply.disabled = !selected.length;
  }
  const cancel = button("Cancel",()=>dialog.close());
  cancel.classList.add("secondary");
  const apply = button("Import selected",async () => {
    picker.disabled = apply.disabled = cancel.disabled = true;
    list.inert = true;
    status.textContent = "Saving selected notes…";
    try {
      const notes = plan.notes.filter(item=>item.selected);
      const batch = await stage({...plan,notes},owner);
      await book.batch(owner,batch);
      dialog.close();
      opened(notes[0].page.id);
    } catch (error) {
      status.textContent = error.message;
      picker.disabled = cancel.disabled = false;
    }
  });
  apply.className = "primary";
  apply.disabled = details.hidden = true;
  const actions=dialog.querySelector(".row");
  actions.classList.add("dialogActions");
  actions.append(cancel,apply);
  dialog.oncancel = event => { if (cancel.disabled) event.preventDefault(); };
  dialog.onclose = () => { controller?.abort(); dialog.remove(); };
  picker.onchange = async () => {
    controller?.abort();
    controller = new AbortController();
    const {signal} = controller;
    list.inert = false;
    list.replaceChildren();
    apply.disabled = details.hidden = true;
    status.textContent = "Reviewing files…";
    try {
      const next = await scan(kind,picker.files,known(),signal);
      if (signal.aborted) return;
      plan = next;
      for (const item of plan.notes) {
        const label = document.createElement("label"), choice = document.createElement("input");
        choice.type = "checkbox";
        choice.checked = item.selected = true;
        choice.onchange = () => { item.selected = choice.checked; summary(); };
        label.append(choice,item.path+(item.assets.length ? " · "+item.assets.length+" files" : ""));
        list.append(label);
      }
      details.hidden = !plan.skipped.length;
      details.querySelector("pre").textContent = plan.skipped.join("\n");
      summary();
    } catch (error) { if (!signal.aborted) status.textContent = error.message; }
    finally { if (!signal.aborted) picker.value = ""; }
  };
  document.body.append(dialog);
  dialog.showModal();
}
