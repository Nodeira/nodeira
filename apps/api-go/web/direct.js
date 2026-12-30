import {convert,download,preview} from "./files.js";

const limit = 4*1024*1024;
const encoder = new TextEncoder();
const extension = /\.(md|markdown)$/i;
const sameBytes = (a,b)=>a.length===b.length && a.every((v,i)=>v===b[i]);

export async function readSource(file) {
  if (!extension.test(file.name)) throw Error("Choose a .md or .markdown file.");
  if (file.size>limit) throw Error("The file exceeds 4 MiB.");
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raw, warning;
  try { raw = new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(bytes); }
  catch {
    raw = new TextDecoder().decode(bytes);
    warning = "Read only · This file is not UTF-8. Invalid characters appear as �.";
  }
  const crlf = raw.includes("\r\n"), rest = raw.replaceAll("\r\n","");
  if (rest.includes("\r") || rest.includes("\0") || crlf && rest.includes("\n"))
    warning = "Read only · Mixed line endings, lone CR or binary data.";
  const bom = raw.startsWith("\ufeff");
  return {name:file.name,bytes,crlf,bom,warning,text:raw.slice(bom?1:0).replaceAll("\r\n","\n")};
}

export function encodeSource(base,text) {
  if (base.warning) throw Error("This file is read only.");
  if (/[\r\0]/.test(text)) throw Error("Unsupported control character.");
  const bytes = encoder.encode((base.bom?"\ufeff":"")+(base.crlf?text.replaceAll("\n","\r\n"):text));
  if (bytes.length>limit) throw Error("This edit exceeds 4 MiB.");
  return bytes;
}

// The picker grants a handle to a single file. A browser writer stages bytes
// until close. Recheck after staging to catch edits during a long write.
export async function replaceOriginal(handle,base,text) {
  const bytes = encodeSource(base,text);
  if (handle.requestPermission && await handle.requestPermission({mode:"readwrite"})!=="granted")
    throw Error("Write access was denied. Download a copy to keep your changes.");
  const read = async()=>readSource(await handle.getFile());
  const before = await read();
  if (!sameBytes(base.bytes,before.bytes)) return {conflict:before};
  const writer = await handle.createWritable({mode:"exclusive"});
  try {
    await writer.write(bytes);
    const latest = await read();
    if (!sameBytes(base.bytes,latest.bytes)) {
      await writer.abort();
      return {conflict:latest};
    }
    await writer.close();
  } catch (error) {
    try { await writer.abort(); } catch {}
    throw error;
  }
  const saved = await read();
  return sameBytes(bytes,saved.bytes)?{saved}:{conflict:saved};
}

// Separate from replica rows, asset uploads and portable vault archives.
// Only the standalone Markdown dialog shares a single draft slot per scope.
async function storage(scope) {
  const open = indexedDB.open("nodeira-markdown",1);
  open.onupgradeneeded = ()=>open.result.createObjectStore("drafts");
  const db = await new Promise((resolve,reject)=>{
    open.onsuccess = ()=>resolve(open.result);
    open.onerror = ()=>reject(open.error);
  });
  function transact(mode,action) {
    return new Promise((resolve,reject)=>{
      const tx = db.transaction("drafts",mode,{durability:"strict"});
      const request = action(tx.objectStore("drafts"));
      tx.oncomplete = ()=>resolve(request.result);
      tx.onabort = ()=>reject(Error("Draft storage failed. Download a copy before leaving."));
    });
  }
  return {
    load:()=>transact("readonly",s=>s.get(scope)),
    store:value=>transact("readwrite",s=>value?s.put(value,scope):s.delete(scope)),
    close:()=>db.close()
  };
}

export function localMarkdown(scope,destination) {
  return navigator.locks.request("nodeira-markdown/"+scope,{ifAvailable:true},async lock=>{
    const dialog = document.getElementById("direct");
    if (dialog.open || dialog.onclose) return;
    if (!lock) {
      document.getElementById("status").textContent = "Markdown draft open in another tab";
      return;
    }
    const closed = new Promise(resolve=>dialog.addEventListener("close",resolve,{once:true}));
    await openMarkdown(scope,destination);
    await closed;
  });
}

async function openMarkdown(scope,destination) {
  const dialog = document.getElementById("direct");
  if (dialog.open || dialog.onclose) return;
  const el = id=>dialog.querySelector("#md"+id);
  const source = el("Text"), notice = el("Notice"), status = el("Status"), picker = el("File");
  let base, handle, disk, db, pending, failed = false, busy = false, revision = 0;
  const dirty = ()=>base && !base.warning && source.value!==base.text;
  function controls() {
    for (const b of dialog.querySelectorAll("button")) b.disabled = busy;
    source.readOnly = busy || !!base?.warning;
    el("Open").hidden = !window.showOpenFilePicker;
    el("Browse").textContent = window.showOpenFilePicker?"Open a copy":"Open Markdown";
    el("Open").disabled = el("Browse").disabled = busy || !!dirty() || !db || failed || !!pending;
    el("Document").hidden = !base;
    el("Save").hidden = !handle || !!base?.warning;
    el("Save").disabled = busy || !dirty() || !!disk;
    el("Check").hidden = !handle;
    el("Discard").hidden = !dirty();
    el("Import").disabled = busy || !destination || !!base?.warning;
    el("Import").title = destination?"Create a new page in "+destination.label:"Create a vault before importing.";
    el("Compare").hidden = !disk;
    el("Disk").textContent = disk?.text??"";
    el("Copy").textContent = base?.warning?"Download original":"Download copy";
  }
  function resetView() {
    source.hidden = false;
    el("Preview").hidden = el("Review").hidden = true;
    el("Preview").replaceChildren();
    el("Toggle").textContent = "Preview";
  }
  function display(file,link,value=file.text) {
    base = file;
    handle = link;
    disk = null;
    source.value = value;
    el("Name").textContent = file.name;
    el("Format").textContent = file.warning??["UTF-8"+(file.bom?" BOM":""),file.crlf?"CRLF":"LF",
      handle?"Original linked":"Copy only"].join(" · ");
    resetView();
    controls();
    status.textContent = dirty()?"Recovered local draft":"";
  }
  function guard(event) {
    if (pending || busy || failed) { event.preventDefault(); event.returnValue = true; }
  }
  async function run(fn) {
    if (busy) return;
    const trigger = document.activeElement;
    busy = true;
    notice.textContent = "";
    controls();
    try { await fn(); }
    catch (e) { if (e.name!=="AbortError") notice.textContent = e.message; }
    finally {
      busy = false;
      controls();
      // Disabling a focused button during a native prompt drops focus on
      // the document. Restore it unless the action already moved focus.
      const active = document.activeElement;
      if (dialog.open && (!dialog.contains(active) || active===dialog || active===trigger && trigger.matches("button"))) {
        if (!db) el("Close").focus();
        else if (!base) el(window.showOpenFilePicker?"Open":"Browse").focus();
        else if (trigger===el("Import") && !el("Review").hidden) el("Confirm").focus();
        else if (disk && trigger===el("Save")) el("Reload").focus();
        else if (trigger.matches("button:enabled") && trigger.getClientRects().length) trigger.focus();
        else (source.hidden?el("Toggle"):source).focus();
      }
    }
  }
  function checkpoint() {
    revision++;
    if (pending) return pending;
    status.textContent = "Saving draft…";
    pending = (async()=>{
      try {
        let saved;
        do {
          saved = revision;
          await db.store(dirty()?{base,handle,text:source.value}:null);
        } while (revision!==saved);
        failed = false;
        status.textContent = dirty()?"Draft saved locally":"";
      } catch {
        failed = true;
        status.textContent = "Draft not saved · Download a copy or retry before leaving.";
      } finally { pending = null; controls(); }
    })();
    return pending;
  }
  function changed(other) {
    if (disk && sameBytes(other.bytes,disk.bytes)) return;
    disk = sameBytes(other.bytes,base.bytes)?null:other;
    if (disk) resetView();
  }
  async function inspect() {
    if (!handle || busy || !dialog.open) return;
    const original = base, link = handle;
    try {
      const other = await readSource(await link.getFile());
      if (dialog.open && dialog.onclose===cleanup && !busy && original===base && handle===link) {
        changed(other);
        controls();
      }
    } catch { /* Only an explicit check should prompt for file access. */ }
  }
  const check = ()=>run(async()=>{
    if (handle.requestPermission && await handle.requestPermission({mode:"read"})!=="granted")
      throw Error("Read access was denied. Your draft is still available.");
    changed(await readSource(await handle.getFile()));
    if (!disk) notice.textContent = "Original unchanged";
  });
  function save() {
    if (!dirty()) return;
    if (!handle) { el("Copy").click(); return; }
    if (disk) return;
    run(async()=>{
      const result = await replaceOriginal(handle,base,source.value);
      if (result.conflict) return changed(result.conflict);
      base = result.saved;
      await checkpoint();
      if (!failed) status.textContent = "Original saved";
    });
  }
  function leave() {
    run(async()=>{
      await pending;
      if (failed) await checkpoint();
      if (!failed || confirm("Draft storage failed. Close anyway? Unsaved changes may be lost and an older draft may return.")) dialog.close();
    });
  }
  source.oninput = ()=>{
    notice.textContent = "";
    try { encodeSource(base,source.value); }
    catch (e) {
      notice.textContent = e.message;
      source.value = prior;
      return;
    }
    prior = source.value;
    controls();
    checkpoint();
  };
  let prior;
  async function load(file,link) {
    const next = await readSource(file);
    display(next,link);
    prior = source.value;
    source.focus();
  }
  el("Open").onclick = ()=>run(async()=>{
    const [link] = await window.showOpenFilePicker({multiple:false,types:[{description:"Markdown",accept:{"text/markdown":[".md",".markdown"]}}]});
    await load(await link.getFile(),link);
  });
  el("Browse").onclick = ()=>picker.click();
  picker.onchange = ()=>{
    const file = picker.files[0];
    picker.value = "";
    if (file && !dirty()) run(()=>load(file,null));
  };
  el("Check").onclick = check;
  el("Save").onclick = save;
  el("Copy").onclick = ()=>run(()=>{
    const bytes = base.warning?base.bytes:encodeSource(base,source.value);
    download(new Blob([bytes],{type:"text/markdown"}),base.name.replace(extension,"-copy$&"));
  });
  el("Reload").onclick = ()=>run(async()=>{
    const latest = await readSource(await handle.getFile());
    if (!sameBytes(latest.bytes,disk.bytes)) return changed(latest);
    if (!confirm("Replace your draft with the version shown from disk?")) return;
    await pending;
    await db.store(null);
    failed = false;
    display(latest,handle);
    prior = source.value;
  });
  el("Discard").onclick = ()=>run(async()=>{
    if (!confirm("Discard this local draft? The original file will stay untouched.")) return;
    await pending;
    await db.store(null);
    failed = false;
    display(base,handle);
    prior = source.value;
  });
  function render(review) {
    const report = {fallback:0};
    const blocks = convert(source.value,report);
    preview(el("Preview"),blocks);
    source.hidden = true;
    el("Preview").hidden = false;
    el("Toggle").textContent = "Source";
    el("Review").hidden = !review;
    if (review) {
      el("Summary").textContent = destination.label+" · "+blocks.length+" blocks · "+report.fallback+" literal Markdown sections";
      el("Confirm").onclick = ()=>run(async()=>{
        await pending;
        if (failed) throw Error("Save your draft locally before importing.");
        destination.create(blocks,base.name.replace(extension,""));
        dialog.close();
      });
    }
  }
  el("Toggle").onclick = ()=>run(()=>source.hidden?resetView():render(false));
  el("Import").onclick = ()=>run(()=>render(true));
  el("Close").onclick = leave;
  dialog.oncancel = e=>{e.preventDefault();leave();};
  dialog.onkeydown = e=>{
    if (e.isComposing || !(e.ctrlKey || e.metaKey)) return;
    if (e.key.toLowerCase()==="s") { e.preventDefault(); if (!busy) save(); }
    if (e.key.toLowerCase()==="w") { e.preventDefault(); leave(); }
  };
  function cleanup() {
    window.removeEventListener("focus",inspect);
    dialog.onclose = dialog.oncancel = dialog.onkeydown = null;
    for (const button of dialog.querySelectorAll("button")) button.onclick = null;
    picker.onchange = source.oninput = null;
    el("Name").textContent = el("Format").textContent = el("Summary").textContent = "";
    window.removeEventListener("beforeunload",guard);
    db?.close();
    source.value = "";
    resetView();
    el("Disk").textContent = "";
  }
  dialog.onclose = cleanup;
  notice.textContent = status.textContent = "";
  controls();
  dialog.showModal();
  window.addEventListener("beforeunload",guard);
  await run(async()=>{
    const store = await storage(scope);
    let draft;
    try { draft = await store.load(); }
    catch {
      store.close();
      throw Error("Could not read local drafts. Reopen Local Markdown to retry.");
    }
    db = store;
    if (draft) {
      display(draft.base,draft.handle,draft.text);
      prior = source.value;
      source.focus();
    }
  });
  window.addEventListener("focus",inspect);
  inspect();
}
