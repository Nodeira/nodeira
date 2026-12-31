import {pageBytes,pageLimit} from "./block-model.js";
// Mirror the desktop three-way merge. An overlapping block (including nested
// content and unknown fields) is always a single conflict unit.
const conflict = Symbol("conflict");
const object = v => v !== null && typeof v === "object" && !Array.isArray(v);
const get = (o,k) => Object.hasOwn(o,k) ? o[k] : undefined;
export function equal(a,b) {
  if (a === b) return true;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((v,i) => equal(v,b[i]));
  if (!object(a) || !object(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(k => Object.hasOwn(b,k) && equal(a[k],b[k]));
}

function select(base,left,right,combine) {
  if (equal(left,right) || equal(base,right)) return left;
  if (equal(base,left)) return right;
  if (combine) return combine(base,left,right);
  throw conflict;
}

function fields(base,left,right,rules = {}) {
  if (![base,left,right].every(object)) throw conflict;
  const keys = new Set([base,left,right].flatMap(Object.keys));
  const entries = [];
  for (const key of keys) {
    const rule = typeof rules === "function" ? rules : get(rules,key);
    const value = select(get(base,key),get(left,key),get(right,key),rule);
    if (value !== undefined) entries.push([key,value]);
  }
  return Object.fromEntries(entries);
}

function blocks(base,left,right) {
  if (![base,left,right].every(Array.isArray) || base.length !== left.length || left.length !== right.length)
    throw conflict;
  return base.map((block,i) => {
    if (block.id !== left[i].id || block.id !== right[i].id) throw conflict;
    return select(block,left[i],right[i]);
  });
}

function note(base,left,right) {
  const original = base.entry.editor;
  for (const item of [base,left,right]) {
    const entry = item.entry, page = entry?.editor;
    if (entry?.file != null || (entry?.trashed ?? null) !== (base.entry.trashed ?? null) ||
        page?.schemaVersion !== 1 || page.id !== original.id ||
        ["pluginId","kind","deletedAt"].some(k => !equal(page.properties[k],original.properties[k])) ||
        page.properties.kindMeta?.date !== original.properties.kindMeta?.date) throw conflict;
  }
  const properties = (b,l,r) => fields(b,l,r,{kindMeta:fields,pageLinks:(b = {},l,r) => fields(b,l,r)});
  const editor = (b,l,r) => fields(b,l,r,{properties,blocks});
  return fields(base,left,right,{entry:(b,l,r) => fields(b,l,r,{editor})});
}

function folders(base,left,right) {
  const [old,local,remote] = [base,left,right].map(list => {
    if (!Array.isArray(list)) throw conflict;
    const index = new Map(list.map(f => [f.id,f]));
    if (index.size !== list.length) throw conflict;
    return index;
  });
  for (const id of old.keys()) if (!local.has(id) || !remote.has(id)) throw conflict;
  const result = new Map(remote);
  for (const [id,row] of local) {
    const other = remote.get(id);
    if (!other) result.set(id,row);
    else result.set(id,select(old.get(id),row,other,(b,l,r) => {
      if (l.trashed !== r.trashed) throw conflict;
      return fields(b,l,r);
    }));
  }
  const seen = new Set();
  for (let id of result.keys()) {
    const branch = new Set();
    while (id != null && !seen.has(id)) {
      if (branch.has(id) || !result.has(id)) throw conflict;
      branch.add(id);
      id = result.get(id).parent;
    }
    for (const key of branch) seen.add(key);
  }
  // Preserve deliberate ordering when the other replica only changed
  // folder fields. Concurrent incompatible reorders require review.
  const order = list=>list.map(f=>f.id).filter(id=>old.has(id));
  if (!equal(order(base),order(left))) {
    if (!equal(order(base),order(right)) && !equal(order(left),order(right))) throw conflict;
    return [...left.map(f=>result.get(f.id)), ...right.filter(f=>!local.has(f.id))];
  }
  return [...result.values()];
}

// Like Rust replay_settings, reapply a changed local item over the latest
// server item, retaining new server keys. Unknown groups stay atomic.
function settings(b = {},l,r) {
  const items = (b = {},l,r) => fields(b,l,r,(_base,local,remote)=>{
    if (!object(local) || !object(remote) || local.type!==remote.type) throw conflict;
    return {...remote,...local};
  });
  return fields(b,l,r,(b = {},l,r) => fields(b,l,r,{checkboxes:items,moods:items,fields:items}));
}

export function merge(base,left,right) {
  if (!base || base.vault !== left.vault || base.vault !== right.vault) return;
  try {
    const merged = base.entry ? note(base,left,right) :
      fields(base,left,right,{folders,pluginSettings:settings});
    // Independent edits can together exceed the document limit or
    // introduce a duplicate nested block ID even when both sides are valid.
    const size = value => new TextEncoder().encode(JSON.stringify(value)).length;
    if (size(merged) > 6*1024*1024) return;
    if (merged.entry) {
      if (pageBytes(merged.entry.editor) > pageLimit) return;
      const seen = new Set();
      function visit(list) {
        for (const block of list) {
          if (seen.has(block.id) || seen.size >= 10000) throw conflict;
          seen.add(block.id);
          visit(block.children);
        }
      }
      visit(merged.entry.editor.blocks);
    }
    return structuredClone(merged);
  } catch (error) {
    if (error !== conflict) throw error;
  }
}

// A keep-local vault decision applies to overlapping values. Do not erase
// remote-only plugin IDs, field IDs or unknown extension fields.
export function retainSettings(remote,local) {
  if (local === undefined) return remote;
  if (!object(remote) || !object(local)) return local;
  return Object.fromEntries([...new Set([...Object.keys(remote),...Object.keys(local)])]
    .map(k => [k,retainSettings(get(remote,k),get(local,k))]));
}

// Build a new record for an explicit conflict choice or local restore. The
// inputs remain unchanged until the version being replaced is durable.
export function reconcile(preferred,other,keepNew=true) {
  if (preferred.vault!==other.vault || !!preferred.entry!==!!other.entry)
    throw Error("The saved version belongs to another item.");
  const next = structuredClone(preferred);
  if (next.entry) {
    if (next.entry.editor.id!==other.entry.editor.id) throw Error("File identity changed.");
    if (other.entry.trashed && next.entry.trashed==null) next.entry.trashed = false;
    return next;
  }
  const known = new Map(next.folders.map(f=>[f.id,f]));
  for (const folder of other.folders) {
    const existing = known.get(folder.id);
    if (!existing) next.folders.push(structuredClone(folder));
    else if (folder.trashed && existing.trashed==null) existing.trashed = false;
  }
  if (keepNew && other.pagePlugins) next.pagePlugins = {...structuredClone(other.pagePlugins),...next.pagePlugins};
  if (keepNew && other.pluginSettings) {
    for (const [id,plugin] of Object.entries(other.pluginSettings)) {
      const current = get(next.pluginSettings??{},id);
      for (const [k,item] of Object.entries(plugin.fields??{})) {
        const choice = get(current?.fields??{},k);
        if (choice && choice.type!==item.type) throw Error("A custom field has a different type in this version.");
      }
    }
    next.pluginSettings = structuredClone(retainSettings(other.pluginSettings,next.pluginSettings));
  }
  if (new TextEncoder().encode(JSON.stringify(next)).length>6*1024*1024)
    throw Error("Combined vault exceeds 6 MiB.");
  return next;
}
