import {equal as same, merge, reconcile} from "./merge.js";
import {pageBytes,pageLimit} from "./block-model.js";

// One writer per browser profile. Persist each changed row together with the
// feed cursor so a reload can safely retry unacknowledged revisions.
function result(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

class Rejected extends Error {}
const offline = error => error instanceof TypeError || error.name === "TimeoutError";

async function exchange(token, server, after, changes = [], timeout = 45000) {
  const response = await fetch("/v3/sync", {
    method: "POST", redirect: "error", cache: "no-store",
    headers: {Authorization: "Bearer " + token, "Content-Type": "application/json"},
    body: JSON.stringify({server, after, changes}),
    signal: AbortSignal.timeout(timeout)
  });
  if (response.status === 401) throw new Rejected("Device token rejected");
  if (response.status === 409) throw Error("Server identity changed");
  if (!response.ok) throw Error("Sync failed · HTTP " + response.status);
  const page = await response.json();
  if (!page.server || (server && page.server !== server) || (page.more && !page.changes.length))
    throw Error("Invalid sync response");
  return page;
}


export async function connect(token, refresh, display) {
  // Only a previously accepted device may reopen its feed offline. Never
  // store the bearer itself or automatically select another server at this URL.
  const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode("nodeira-browser/" + token));
  const key = "nodeira-feed/" + btoa(String.fromCharCode(...new Uint8Array(digest)));
  let known, initial;
  try { known = localStorage.getItem(key); } catch {}
  function forget() {
    try { localStorage.removeItem(key); } catch {}
  }
  if (!known) {
    try { initial = await exchange(token,"",0); }
    catch (error) {
      if (offline(error)) throw Error("Connect once with this device before opening offline.");
      throw error;
    }
  }
  const server = known || initial.server;
  return openReplica({server,token,key,initial,known,forget},refresh,display);
}

// The local profile lives in a separate database namespace and cannot be
// selected by a sync server, even if a device is paired on the same origin.
export function openLocal(refresh,display) {
  return openReplica({localOnly:true,server:"local"},refresh,display);
}

async function openReplica({server,token,key,initial,known,forget,localOnly=false},refresh,display) {
  const open = indexedDB.open(localOnly ? "nodeira-local" : "nodeira-v3-" + server, 3);
  open.onupgradeneeded = event => {
    if (event.oldVersion < 1) open.result.createObjectStore("records");
    open.result.createObjectStore("assets");
    if (event.oldVersion < 2) open.result.createObjectStore("checkpoints", {autoIncrement:true}).createIndex("page","id");
  };
  const db = await result(open);
  const records = await result(db.transaction("records").objectStore("records").getAll());
  let cursor = 0, timer, syncing = false, failed = false, saving = 0;
  // Editors mutate their page in place. Keep an immutable last accepted
  // version in memory, and persist it with the first unsent change.
  const bases = new WeakMap();
  const rows = new Map();
  for (const row of records) {
    if (row.id) {
      if (!localOnly && !row.dirty) bases.set(row,structuredClone(row.data));
      rows.set(row.id, row);
    }
    else cursor = row.cursor;
  }

  // A newly issued device credential can point at an existing replica.
  // Discard discovery results older than its persisted cursor.
  if (initial && cursor) initial = await exchange(token,server,cursor);
  let verified = !known, rejected = false;
  if (known) {
    try {
      initial = await exchange(token,server,cursor,[],8000);
      verified = true;
    } catch (error) {
      if (error instanceof Rejected) forget();
      if (!offline(error) || !records.length) {
        db.close();
        throw error;
      }
    }
  }
  if (!known && !localOnly) {
    try { localStorage.setItem(key,server); } catch {}
  }

  let message = "Connecting…";
  function status(next) {
    message = next;
    display(failed ? "Storage error · keep this tab open" : saving ? "Saving…" : localOnly ? "Local only · saved" : message);
  }

  function persist(changed) {
    const tx = db.transaction("records", "readwrite",{durability:"strict"});
    const store = tx.objectStore("records");
    for (const row of changed) store.put(row, row.id);
    store.put({cursor}, "cursor");
    saving++;
    let finish;
    const committed = new Promise(resolve => { finish = resolve; });
    tx.oncomplete = () => {
      saving--;
      if (!saving) status(message);
      finish(true);
    };
    tx.onabort = () => {
      saving--;
      failed = true;
      finish(false);
      status(message);
    };
    return committed;
  }

  // Commit the original and queued page together. Do not keep every
  // attachment in RAM or rewrite it with every subsequent source edit.
  async function attach(data,blob) {
    if (failed) throw Error("Local storage unavailable");
    const id = data.entry.editor.id;
    const row = {id,data,rev:0,dirty:!localOnly};
    const tx = db.transaction(["records","assets"],"readwrite",{durability:"strict"});
    tx.objectStore("assets").add(blob,id);
    tx.objectStore("records").add(row,id);
    saving++;
    status("Pending");
    try {
      await new Promise((resolve,reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(Error("Unable to store file. Check available browser storage."));
      });
      rows.set(id,row);
    } finally {
      saving--;
      status(rows.has(id) ? (verified ? "Pending" : "Offline · saved locally") : "Import failed");
    }
    clearTimeout(timer);
    timer = setTimeout(sync,150);
  }

  let importing = false, idle;
  async function batch(owner,{folders,pages,blobs}) {
    if (importing) throw Error("Another import is running.");
    importing = true;
    saving++;
    const prior = message;
    status("Importing…");
    try {
      // Do not replace a vault while a response can still update its base.
      if (syncing) await new Promise(resolve => { idle = resolve; });
      if (failed || owner.conflict || owner !== rows.get(owner.id))
        throw Error("Vault changed. Review the folder again.");
      const known = new Set([...rows.values()].filter(r=>r.data.vault===owner.id)
        .map(r=>r.data.entry?.editor.properties.nodeiraImportV1).filter(Boolean));
      if (pages.some(data=>known.has(data.entry.editor.properties.nodeiraImportV1)))
        throw Error("Notes changed. Review the folder again.");
      const data = {...owner.data,folders:owner.data.folders.concat(folders)};
      if (new Blob([JSON.stringify(data)]).size > 6*1024*1024)
        throw Error("Vault layout exceeds 6 MiB. Choose a smaller batch.");
      const parent = {...owner,data,dirty:!localOnly};
      if (!owner.dirty && owner.rev) parent.base = bases.get(owner);
      const staged = pages.map(data => ({id:data.entry.editor.id,rev:0,dirty:!localOnly,data}));
      const tx = db.transaction(["records","assets"],"readwrite",{durability:"strict"});
      const records = tx.objectStore("records");
      try {
        records.put(parent,parent.id);
        for (const row of staged) records.add(row,row.id);
        for (const [id,blob] of blobs) tx.objectStore("assets").add(blob,id);
      } catch (error) { tx.abort(); throw error; }
      await new Promise((resolve,reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(Error("Import rolled back. Check browser storage."));
      });
      rows.set(parent.id,parent);
      for (const row of staged) rows.set(row.id,row);
      message = verified ? "Pending" : "Offline · saved locally";
    } finally {
      if (message === "Importing…") message = prior;
      importing = false;
      saving--;
      status(message);
      clearTimeout(timer);
      timer = setTimeout(sync,150);
    }
  }

  function cached(id) {
    return result(db.transaction("assets").objectStore("assets").get(id));
  }

  async function transfer(id,blob) {
    if (localOnly) throw Error("Missing local original");
    if (rejected) throw new Rejected("Device token rejected");
    const query = new URLSearchParams({server,after:cursor});
    const response = await fetch("/v3/assets/"+encodeURIComponent(id)+"?"+query,{
      method:blob ? "PUT" : "GET", body:blob, cache:"no-store", redirect:"error",
      headers:{Authorization:"Bearer "+token},signal:AbortSignal.timeout(180000)
    });
    if (response.status === 401) throw new Rejected("Device token rejected");
    if (response.status === 409) throw Error("Check the server identity and file version.");
    if (response.status !== (blob ? 204 : 200)) throw Error("File transfer failed · HTTP "+response.status);
    if (!blob) return response.blob();
  }

  async function original(id) {
    const existing = await cached(id);
    if (existing) return existing;
    const blob = await transfer(id);
    const tx = db.transaction("assets","readwrite");
    tx.objectStore("assets").put(blob,id);
    await new Promise((resolve,reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(Error("Unable to cache file. Check available storage."));
    });
    return blob;
  }

  function edit(data) {
    if (failed) throw Error("Local storage unavailable");
    const id = data.entry?.editor.id ?? data.vault;
    const row = rows.get(id) ?? {id, rev: 0};
    if (!row.dirty && row.rev) row.base = bases.get(row);
    row.data = data;
    row.dirty = !localOnly;
    rows.set(id, row);
    persist([row]);
    status(rejected ? "Device token rejected" : verified ? "Pending" : "Offline · saved locally");
    clearTimeout(timer);
    timer = setTimeout(sync, 600);
  }

  function apply(page) {
    const changed = [], redraw = new Set();
    for (const remote of page.changes) {
      if (!Number.isSafeInteger(remote.rev) || remote.rev <= cursor)
        throw Error("Invalid revision");
      cursor = remote.rev;
      const row = rows.get(remote.id);
      if (row?.dirty && !same(row.data, remote.data)) {
        row.rev = remote.rev;
        if (!same(row.pending, remote.data)) {
          const merged = !row.conflict && merge(row.base,row.data,remote.data);
          if (merged) {
            row.data = merged;
            row.dirty = !same(merged,remote.data);
          } else row.conflict = remote.data;
          redraw.add(row.id);
        }
        if (row.dirty) row.base = remote.data;
        else {
          bases.set(row,remote.data);
          delete row.base;
        }
        delete row.pending;
        changed.push(row);
      } else if (row && !row.conflict && same(row.data, remote.data)) {
        // Active editors still reference this exact object after acknowledgment.
        row.rev = remote.rev;
        row.dirty = false;
        bases.set(row,remote.data);
        delete row.base;
        delete row.pending;
        changed.push(row);
      } else {
        redraw.add(remote.id);
        bases.set(remote,structuredClone(remote.data));
        rows.set(remote.id, remote);
        changed.push(remote);
      }
    }
    if (changed.length) persist(changed);
    if (redraw.size) refresh(redraw);
  }

  async function resolve(id, local) {
    const row = rows.get(id);
    if (!row?.conflict) return;
    const serverData = structuredClone(row.conflict);
    const draft = structuredClone(row.data);
    const revision = row.rev;
    const other = local ? serverData : draft;
    const chosen = reconcile(local ? draft : serverData,other,local);
    await checkpoint(other);
    if (rows.get(id)!==row || row.rev!==revision || !same(serverData,row.conflict) || !same(draft,row.data))
      throw Error("The item changed during review. Compare the latest versions.");
    row.data = chosen;
    delete row.conflict;
    row.dirty = !same(chosen,serverData);
    if (row.dirty) row.base = serverData;
    else {
      delete row.base;
      bases.set(row,serverData);
    }
    persist([row]);
    refresh(new Set([id]));
    sync();
  }

  async function sync(first) {
    if (localOnly || syncing || failed || rejected || importing) return;
    syncing = true;
    let delay = 5000;
    try {
      // An offline edit followed by undo has no server revision to acknowledge.
      // Keep uncertain writes until the feed has confirmed their outcome.
      const reverted = [];
      for (const row of rows.values()) {
        if (row.dirty && row.base && !row.conflict && !row.pending && same(row.data,row.base)) {
          row.dirty = false;
          bases.set(row,row.base);
          delete row.base;
          reverted.push(row);
        }
      }
      if (reverted.length) persist(reverted);
      const queue = [...rows.values()].filter(row => row.dirty && !row.conflict)
        .sort((a,b) => Number(!!a.data.entry) - Number(!!b.data.entry));
      // Older clients could persist oversized titles. Keep those drafts
      // editable locally without starving every subsequent upload.
      let oversized;
      const next = queue.find(row => {
        if (!row.data.entry) return true;
        if (rows.get(row.data.vault)?.dirty) return false;
        if (pageBytes(row.data.entry.editor)<=pageLimit) return true;
        oversized ??= row;
        return false;
      });
      // If a response was lost, read the feed before replacing the
      // in-flight snapshot. The user may already have edited the page again.
      const uncertain = queue.filter(row => row.pending);
      let sent;
      if (verified && next && !first && !uncertain.length) {
        if (!next.rev && next.data.entry?.file) {
          const blob = await cached(next.id);
          if (!blob) throw Error("Missing local original");
          // Probe first so the byte stream never starts on a stale destination.
          await exchange(token,server,cursor);
          await transfer(next.id,blob);
        }
        next.pending = structuredClone(next.data);
        if (!await persist([next]) || failed) return;
        sent = {id:next.id, rev:next.rev, data:next.pending};
      }
      let page = first ?? await exchange(token, server, cursor, sent ? [sent] : []);
      while (true) {
        apply(page);
        if (!page.more) break;
        page = await exchange(token, server, cursor);
      }
      verified = true;
      const unseen = uncertain.filter(row => row.pending);
      if (unseen.length) {
        for (const row of unseen) delete row.pending;
        persist(unseen);
      }
      const all = [...rows.values()];
      const dirty = all.some(row => row.dirty);
      if (!failed) status(all.some(row => row.conflict) ? "Review changes" :
        oversized ? "Local only · shorten "+(oversized.data.entry.editor.title.slice(0,40)||"Untitled")+" to 4 MiB" :
        dirty ? "Pending" : "Synced");
      if (dirty && next) delay = 150;
    } catch (error) {
      verified = false;
      if (error instanceof Rejected) {
        rejected = true;
        forget();
      }
      if (!failed) status(offline(error) ? "Offline · retrying" : error.message);
    } finally {
      syncing = false;
      idle?.();
      idle = null;
      clearTimeout(timer);
      timer = setTimeout(sync, delay);
    }
  }

  window.addEventListener("beforeunload", event => {
    if (saving || failed) {
      event.preventDefault();
      event.returnValue = true;
    }
  });
  async function history(id, revision) {
    if (localOnly) throw Error("No shared history");
    const query = new URLSearchParams({server});
    if (revision) query.set("rev",revision);
    const response = await fetch("/v3/history/" + encodeURIComponent(id) + "?" + query, {
      headers:{Authorization:"Bearer " + token}, redirect:"error", cache:"no-store",
      signal:AbortSignal.timeout(15000)
    });
    if (!response.ok) throw Error("History unavailable");
    return response.json();
  }

  async function checkpoint(data) {
    if (failed) throw Error("Local storage unavailable.");
    const page = data.entry?.editor;
    const id = page?.id??data.vault;
    // Keep the v2 page checkpoint format. Files and vaults need the full
    // record to recover source, location, plugin settings and Trash state.
    const payload = page && !data.entry.file ? {page} : {record:data};
    const tx = db.transaction("checkpoints","readwrite",{durability:"strict"});
    const store = tx.objectStore("checkpoints");
    const keys = store.index("page").getAllKeys(id);
    keys.onsuccess = () => {
      for (const key of keys.result.slice(0,-19)) store.delete(key);
    };
    store.add({id,date:Date.now(),...payload});
    return new Promise((resolve,reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(Error("Checkpoint failed. Check local storage and retry."));
    });
  }

  const checkpoints = id => result(db.transaction("checkpoints").objectStore("checkpoints")
    .index("page").getAllKeys(id));
  const local = key => result(db.transaction("checkpoints").objectStore("checkpoints").get(key));
  async function restore({rows:incoming,ids,blobs}) {
    if (!localOnly || failed || importing) throw Error("Restore requires an available local workspace.");
    for (const row of rows.values()) {
      if (ids.has(row.id) || row.data.folders?.some(folder=>ids.has(folder.id)))
        throw Error("A vault, page or folder with this ID already exists. Nothing was replaced.");
    }
    const staged = incoming.map(data=>({id:data.entry?.editor.id ?? data.vault,rev:0,data}));
    saving++;
    status("Restoring…");
    try {
      const tx = db.transaction(["records","assets"],"readwrite",{durability:"strict"});
      try {
        for (const row of staged) tx.objectStore("records").add(row,row.id);
        for (const [id,blob] of blobs) tx.objectStore("assets").add(blob,id);
      } catch (error) { tx.abort(); throw error; }
      await new Promise((resolve,reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(Error("Restore rolled back. Check browser storage."));
      });
      for (const row of staged) rows.set(row.id,row);
    } finally {
      saving--;
      status(message);
    }
  }

  function start() {
    if (localOnly) return status("Local only · saved");
    window.addEventListener("offline", () => {
      verified = false;
      if (!rejected) status("Offline · saved locally");
    });
    window.addEventListener("online", () => sync());
    if (initial) {
      const page = initial;
      initial = undefined;
      return sync(page);
    }
    status("Offline · retrying");
    timer = setTimeout(sync,5000);
  }
  return {rows, localOnly, restore, edit, attach, batch, original, resolve, server, history, checkpoint, checkpoints, local, start};
}
