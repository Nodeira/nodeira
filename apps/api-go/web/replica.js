import {equal as same, merge, reconcile} from "./merge.js";
import {pageBytes,pageLimit} from "./block-model.js";

// IndexedDB serializes short read/modify/write transactions across tabs.
// Broadcast only invalidations. The database is authoritative even if a
// notification arrives late or a tab closes during an upload.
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

  const writer = crypto.randomUUID();
  const rows = new Map(), snapshots = new Map(), editing = new Map();
  let closed = false, cursor = 0, timer, syncing = false, failed = false, saving = 0;
  const records = await result(db.transaction("records").objectStore("records").getAll());
  function adopt(record, redraw) {
    if (!record) return;
    if (!record.id) { cursor = Math.max(cursor,record.cursor); return; }
    const {id,data} = record;
    if (editing.has(id)) return;
    // Expose a tab collision through the existing review UI. A server
    // conflict underneath it is independent and must survive its resolution.
    if (record.variants?.length) record.conflict = record.variants[0].data;
    const previous = rows.get(id);
    if (previous && same(previous.data,data) && same(previous.conflict,record.conflict) &&
        same(previous.variants,record.variants)) {
      // Preserve the editor's object identity, focus and selection on ACK.
      for (const key of Object.keys(previous)) if (!(key in record)) delete previous[key];
      Object.assign(previous,record,{data:previous.data});
    } else {
      rows.set(id,record);
      redraw?.add(id);
    }
    snapshots.set(id,structuredClone(data));
  }
  for (const record of records) adopt(record);

  // A newly issued device credential can point at an existing replica.
  // Discard discovery results older than its persisted cursor.
  if (initial && cursor) initial = await exchange(token,server,cursor);
  const cursorAtLogin = cursor;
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

  const channel = new BroadcastChannel("nodeira-replica/" + server);
  let message = "Connecting…";
  function status(next) {
    message = next;
    display(failed ? "Storage error · keep this tab open" : saving ? "Saving…" : localOnly ? (message==="Review changes" ? message : "Local only · saved") : message);
  }

  async function reload(ids) {
    const store = db.transaction("records").objectStore("records");
    const records = ids ? await Promise.all([...ids,"cursor"].map(id=>result(store.get(id)))) :
      await result(store.getAll());
    const redraw = new Set();
    for (const record of records) adopt(record,redraw);
    if (redraw.size) refresh(redraw);
    if ([...rows.values()].some(row=>row.conflict)) status("Review changes");
    else if (message==="Review changes") status("Pending");
  }

  function announce(ids) {
    if (!closed) channel.postMessage({ids});
  }

  // Only synchronous work inside this transaction. Never hold the writer
  // across a network operation or trust the tab's cached cursor for a write.
  async function update(ids,change) {
    const tx = db.transaction("records","readwrite",{durability:"strict"});
    const store = tx.objectStore("records");
    const committed = new Promise((resolve,reject)=>{
      tx.oncomplete = resolve;
      tx.onabort = ()=>reject(Error("Local storage write failed"));
    });
    let changed;
    try {
      const [head,...items] = await Promise.all(["cursor",...ids].map(id=>result(store.get(id))));
      changed = change(new Map(ids.map((id,i)=>[id,items[i]])),head?.cursor??0);
      for (const row of changed??[]) store.put(row,row.id??"cursor");
    } catch (err) {
      try { tx.abort(); } catch {}
      await committed.catch(()=>{});
      throw err;
    }
    await committed;
    if (changed?.length) announce(ids);
    return changed;
  }

  function schedule(delay) {
    if (closed || localOnly || rejected) return;
    clearTimeout(timer);
    timer = setTimeout(()=>sync(),delay);
  }

  function storageError() {
    failed = true;
    status(message);
  }

  channel.onmessage = ({data})=>{
    if (data.closed) {
      reload().then(()=>schedule(0)).catch(storageError);
    } else if (data.ids) {
      reload(data.ids).catch(storageError);
      schedule(600);
    } else if (data.status && !rejected) {
      status(data.status);
      schedule(6500);
    }
  };
  window.addEventListener("focus",()=>reload().catch(storageError));
  window.addEventListener("pagehide",()=>{
    clearTimeout(timer);
    closed = true;
    channel.postMessage({closed:true});
    channel.close();
  },{once:true});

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
      adopt(row);
      announce([id]);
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
      if (!owner.dirty && owner.rev) parent.base = snapshots.get(owner.id);
      const staged = pages.map(data => ({id:data.entry.editor.id,rev:0,dirty:!localOnly,data}));
      const tx = db.transaction(["records","assets"],"readwrite",{durability:"strict"});
      const records = tx.objectStore("records");
      try {
        const current = records.get(parent.id);
        current.onsuccess = ()=>{
          if (!same(current.result,owner)) { tx.abort(); return; }
          records.put(parent,parent.id);
        };
        for (const row of staged) records.add(row,row.id);
        for (const [id,blob] of blobs) tx.objectStore("assets").add(blob,id);
      } catch (error) { tx.abort(); throw error; }
      await new Promise((resolve,reject) => {
        tx.oncomplete = resolve;
        tx.onabort = () => reject(Error("Import rolled back. Check browser storage."));
      });
      adopt(parent);
      announce([parent.id]);
      for (const row of staged) adopt(row);
      announce(staged.map(row=>row.id));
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
    editMany([data]);
  }

  // Persist a folder reorder in one IndexedDB transaction. The sync queue
  // continues to send individual changed pages through the normal path.
  function editMany(changes) {
    if (failed) throw Error("Local storage unavailable");
    const edits = changes.map(data=>{
      const id = data.entry?.editor.id ?? data.vault;
      const row = rows.get(id) ?? {id, rev: 0};
      const base = snapshots.get(id);
      const draft = structuredClone(data);
      snapshots.set(id,draft);
      row.data = data;
      row.dirty = !localOnly;
      rows.set(id,row);
      editing.set(id,(editing.get(id)??0)+1);
      return {id,base,draft};
    });
    const ids = edits.map(edit=>edit.id);
    saving++;
    status(rejected ? "Device token rejected" : verified ? "Pending" : "Offline · saved locally");
    update(ids,stored=>edits.map(({id,base,draft})=>{
      const current = stored.get(id) ?? {id,rev:0};
      const combined = !current.data || same(base,current.data) || same(draft,current.data) ? draft :
        merge(base,draft,current.data);
      if (!combined || current.conflict || current.variants) {
        // Coalesce successive keystrokes from one losing editor, keeping
        // additional tabs' drafts independently reviewable.
        current.variants ??= [];
        const prior = current.variants.find(v=>v.writer===writer);
        if (prior) prior.data = draft;
        else current.variants.push({writer,data:draft});
      } else {
        if (current.rev && !current.dirty) current.base = current.data;
        current.data = combined;
        current.dirty = !localOnly;
      }
      return current;
    })).catch(storageError).finally(async()=>{
      const ready = ids.filter(id=>{
        editing.set(id,editing.get(id)-1);
        if (editing.get(id)) return false;
        editing.delete(id);
        return true;
      });
      if (!failed && ready.length) await reload(ready).catch(storageError);
      saving--;
      status(message);
      schedule(600);
    });
  }

  async function apply(page,after) {
    const ids = [...new Set(page.changes.map(r=>r.id))];
    if (!ids.length) return;
    await update(ids,(stored,head)=>{
      if (head!==after) return;
      for (const remote of page.changes) {
        if (!Number.isSafeInteger(remote.rev) || remote.rev<=head) throw Error("Invalid revision");
        head = remote.rev;
        const row = stored.get(remote.id);
        if (row?.dirty && !same(row.data,remote.data)) {
          row.rev = remote.rev;
          if (!same(row.pending,remote.data)) {
            const merged = !row.conflict && merge(row.base,row.data,remote.data);
            if (merged) {
              row.data = merged;
              row.dirty = !same(merged,remote.data);
            } else row.conflict = remote.data;
          }
          if (row.dirty) row.base = remote.data;
          else delete row.base;
          delete row.pending;
        } else {
          if (row?.variants) remote.variants = row.variants;
          stored.set(remote.id,remote);
        }
      }
      return [...stored.values(),{cursor:head}];
    });
    await reload(ids);
  }

  async function resolve(id,local) {
    const row = rows.get(id);
    if (!row?.conflict) return;
    const snapshot = structuredClone(row);
    const other = local ? snapshot.conflict : snapshot.data;
    const chosen = reconcile(local ? snapshot.data : snapshot.conflict,other,local);
    await checkpoint(other);
    const changed = await update([id],stored=>{
      const current = stored.get(id);
      if (!current || current.rev!==snapshot.rev || !same(current.data,snapshot.data) ||
          !same(current.variants,snapshot.variants) ||
          !same(current.variants?.[0].data??current.conflict,snapshot.conflict)) return;
      if (current.variants) {
        current.variants.shift();
        if (!current.variants.length) delete current.variants;
        if (!current.dirty && current.rev) current.base = current.data;
        current.dirty = !localOnly;
      } else {
        delete current.conflict;
        current.dirty = !same(chosen,snapshot.conflict);
        if (current.dirty) current.base = snapshot.conflict;
        else delete current.base;
      }
      current.data = chosen;
      return [current];
    });
    await reload([id]);
    if (!changed) throw Error("The item changed during review. Compare the latest versions.");
    schedule(0);
  }

  // Elect a leader for one exchange at a time. A frozen or closed tab
  // cannot own the role between polls. Followers keep a fallback timer.
  async function sync(first) {
    if (localOnly || syncing || failed || rejected || importing) return;
    syncing = true;
    let delay = 5000;
    try {
      await navigator.locks.request("nodeira-sync/"+server,{ifAvailable:true},async lock=>{
        if (!lock) {
          if (first) status("Connecting…");
          delay = 1000;
          return;
        }

        const queue = [...rows.values()].filter(row=>row.dirty && !row.conflict)
          .sort((a,b)=>Number(!!a.data.entry)-Number(!!b.data.entry));
        let oversized;
        const next = queue.find(row=>{
          if (!row.data.entry) return true;
          if (rows.get(row.data.vault)?.dirty) return false;
          if (pageBytes(row.data.entry.editor)<=pageLimit) return true;
          oversized ??= row;
          return false;
        });
        const uncertain = queue.filter(row=>row.pending).map(row=>row.id);
        let sent;
        if (verified && next && !uncertain.length && !first) {
          if (!next.rev && next.data.entry?.file) {
            const blob = await cached(next.id);
            if (!blob) throw Error("Missing local original");
            await exchange(token,server,cursor);
            await transfer(next.id,blob);
          }
          const changed = await update([next.id],(stored,head)=>{
            const row = stored.get(next.id);
            if (head!==cursor || !row?.dirty || row.conflict || row.variants || row.pending) return;
            if (row.base && same(row.data,row.base)) {
              row.dirty = false;
              delete row.base;
            } else {
              row.pending = structuredClone(row.data);
              sent = {id:row.id,rev:row.rev,data:row.pending};
            }
            return [row];
          });
          await reload(changed ? [next.id] : undefined);
        }
        if (!first || first.more) {
          let page;
          do {
            const after = cursor;
            page = await exchange(token,server,after,sent ? [sent] : []);
            sent = undefined;
            await apply(page,after);
          } while (page.more);
          verified = true;
          if (uncertain.length) {
            await update(uncertain,stored=>{
              const unseen = [...stored.values()].filter(row=>row?.pending);
              for (const row of unseen) delete row.pending;
              return unseen;
            });
            await reload(uncertain);
          }
        }
        const all = [...rows.values()];
        const dirty = all.some(row=>row.dirty);
        status(all.some(row=>row.conflict) ? "Review changes" :
          oversized ? "Local only · shorten "+(oversized.data.entry.editor.title.slice(0,40)||"Untitled")+" to 4 MiB" :
          dirty ? "Pending" : "Synced");
        if (!closed) channel.postMessage({status:message});
        if (dirty && next) delay = 150;
      });
    } catch (error) {
      verified = false;
      if (error instanceof Rejected) {
        rejected = true;
        forget();
      }
      status(offline(error) ? "Offline · retrying" : error.message);
    } finally {
      syncing = false;
      idle?.();
      idle = null;
      schedule(delay);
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
      for (const row of staged) adopt(row);
      announce(staged.map(row=>row.id));
    } finally {
      saving--;
      status(message);
    }
  }

  async function start() {
    // Notifications can race initial credential verification. Re-read
    // before showing the workspace, including when a peer holds the lock.
    if (initial) await apply(initial,cursorAtLogin);
    await reload();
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
  return {rows, localOnly, restore, edit, editMany, attach, batch, original, resolve, server, history, checkpoint, checkpoints, local, start};
}
