// Version 1 desktop snapshots are flat directories. A browser download wraps
// the same files in a plain ustar archive with generated ASCII names only.
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8",{fatal:true});
const mb = 1024*1024;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const string = value => typeof value === "string";
const validId = value => string(value) && uuid.test(value);
function preserveNumbers(key,value) {
  requireValid(typeof value!=="number" || Number.isFinite(value) &&
    (!Number.isInteger(value) || Number.isSafeInteger(value)),"Snapshot has a number the browser cannot preserve.");
  return value;
}
const json = value => new Blob([JSON.stringify(value,preserveNumbers)]);
function requireValid(ok,message = "Invalid vault snapshot") {
  if (!ok) throw Error(message);
}
function keys(data,allowed) {
  requireValid(object(data) && Object.keys(data).every(k => allowed.includes(k)),"Unsupported snapshot metadata");
}
async function digest(blob) {
  const hash = await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());
  return Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,"0")).join("");
}
function allowed(name) {
  return ["manifest.json","manifest.sha256","vault.json"].includes(name) ||
    validId(name.slice(0,36)) && [".json",".asset"].includes(name.slice(36));
}
function limit(name) {
  return name === "manifest.sha256" ? 64 : name.endsWith(".asset") ? 64*mb :
    ["manifest.json","vault.json"].includes(name) ? 32*mb : 8*mb;
}
function add(files,name,blob) {
  requireValid(allowed(name) && !files.has(name),"Unexpected or duplicate snapshot file");
  requireValid(blob.size <= limit(name),"Snapshot file exceeds the size limit · "+name);
  files.set(name,blob);
}
const padding = size => (512 - size%512)%512;
function checksum(header) {
  return header.reduce((sum,n,i)=>sum+(i>=148 && i<156 ? 32 : n),0);
}
function archive(files) {
  const chunks = [];
  for (const [name,blob] of files) {
    const header = new Uint8Array(512);
    function put(offset,value) { header.set(encoder.encode(value),offset); }
    const octal = n => n.toString(8).padStart(11,"0");
    put(0,name);
    put(100,"0000600"); put(108,"0000000"); put(116,"0000000");
    put(124,octal(blob.size)); put(136,octal(Math.floor(Date.now()/1000)));
    put(156,"0"); put(257,"ustar"); put(263,"00");
    put(148,checksum(header).toString(8).padStart(6,"0")+"\0 ");
    chunks.push(header,blob,new Uint8Array(padding(blob.size)));
  }
  return new Blob([...chunks,new Uint8Array(1024)],{type:"application/x-tar"});
}
async function unpack(file) {
  const files = new Map();
  let offset = 0;
  while (offset+512<=file.size) {
    const header = new Uint8Array(await file.slice(offset,offset+512).arrayBuffer());
    if (!header.some(Boolean)) {
      requireValid(file.size === offset+1024 &&
        !new Uint8Array(await file.slice(offset+512).arrayBuffer()).some(Boolean),"Damaged end of archive");
      return files;
    }
    const read = (start,end) => decoder.decode(header.subarray(start,end)).split("\0")[0];
    const number = (start,end) => {
      const value = read(start,end);
      requireValid(/^[0-7]+$/.test(value),"Invalid archive number");
      return parseInt(value,8);
    };
    requireValid(read(257,263)==="ustar" && header[156]===48 && !header.subarray(345).some(Boolean) &&
      checksum(header) === number(148,156),"Not a Nodeira vault archive");
    const size = number(124,136);
    offset += 512;
    requireValid(offset+size<=file.size,"Truncated vault archive");
    add(files,read(0,100),file.slice(offset,offset+size));
    offset += size+padding(size);
  }
  throw Error("Incomplete vault archive");
}

function validatePage(page) {
  requireValid(object(page) && validId(page.id) && page.schemaVersion===1 && string(page.title) &&
    object(page.properties) && Array.isArray(page.blocks) && page.blocks.length &&
    json(page).size<=4*mb,"Unsupported page or document size");
  const {pinned,tags} = page.properties;
  requireValid((pinned===undefined || typeof pinned==="boolean") &&
    (tags===undefined || Array.isArray(tags) && tags.every(string)));
  const seen = new Set();
  function inspect(blocks,depth) {
    for (const b of blocks) {
      requireValid(depth<=32 && seen.size<10000 && object(b) && validId(b.id) && !seen.has(b.id) &&
        string(b.kind) && /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/.test(b.kind) &&
        Number.isInteger(b.version) && b.version>0 && b.version<=4294967295 &&
        object(b.props) && Array.isArray(b.content) && b.content.every(object) && Array.isArray(b.children),
        "Invalid or duplicate block");
      seen.add(b.id);
      if (b.version===1 && b.kind==="core.callout") requireValid(!b.content.length);
      if (b.version===1 && ["core.heading","core.paragraph","core.check","core.bullet","core.code"].includes(b.kind)) {
        requireValid(!b.children.length);
        if (b.kind==="core.heading") requireValid([1,2,3,4,5,6].includes(b.props.level));
        if (b.kind==="core.check") requireValid(typeof b.props.checked==="boolean");
        for (const run of b.content) {
          requireValid(string(run.type) && run.type.length);
          if (b.kind==="core.code") requireValid(run.type==="text" && !run.marks?.length && run.link===undefined);
          if (run.type==="pageRef" || run.type==="blockRef") requireValid(validId(run.pageId));
          if (run.type==="blockRef") requireValid(validId(run.blockId));
          if (run.type!=="text") continue;
          requireValid(string(run.text));
          if (run.marks!==undefined) {
            const marks = run.marks;
            requireValid(Array.isArray(marks) && marks.every(m=>string(m) && m.length) &&
              new Set(marks).size===marks.length);
            if (marks.length>1 && marks.every(m=>["bold","italic","code"].includes(m)))
              requireValid(marks.join(",")==="bold,italic");
          }
          if (run.link!==undefined) requireValid(string(run.link) && /^https?:\/\/[^/\s?#]/.test(run.link) &&
            !/[^!-~]|[\\<>"{}|^`]/.test(run.link) && URL.canParse(run.link));
        }
      }
      inspect(b.children,depth+1);
    }
  }
  inspect(page.blocks,1);
}

function validate(header,entries) {
  keys(header,["id","name","icon","folders","entries","active","tabs","expanded","destination",
    "page_plugins","plugin_settings","disabled","inspector"]);
  requireValid(validId(header.id) && string(header.name) && string(header.icon) &&
    Array.isArray(header.entries) && !header.entries.length && Array.isArray(header.folders) &&
    Array.isArray(header.disabled) && header.disabled.every(string) && typeof header.inspector==="boolean");
  for (const catalog of [header.page_plugins,header.plugin_settings])
    requireValid(catalog===undefined || object(catalog));
  const ids = new Set([header.id]), folders = new Map(), pages = new Set();
  function unique(key) {
    requireValid(validId(key) && !ids.has(key),"Duplicate or invalid snapshot ID");
    ids.add(key);
  }
  for (const folder of header.folders) {
    keys(folder,["id","parent","name","trashed"]);
    unique(folder.id);
    requireValid(string(folder.name) && (folder.trashed===undefined || typeof folder.trashed==="boolean"));
    folders.set(folder.id,folder.parent);
  }
  const checked = new Set();
  for (let current of folders.keys()) {
    const path = new Set();
    while (current!==null && !checked.has(current)) {
      requireValid(folders.has(current) && !path.has(current),"Missing folder or cycle in snapshot");
      path.add(current);
      current = folders.get(current);
    }
    for (const key of path) checked.add(key);
  }
  for (const entry of entries) {
    keys(entry,["folder","file","editor","trashed"]);
    validatePage(entry.editor);
    unique(entry.editor.id);
    pages.add(entry.editor.id);
    requireValid((entry.folder===null || folders.has(entry.folder)) &&
      (entry.trashed===undefined || typeof entry.trashed==="boolean"));
    if (entry.file!==null) {
      keys(entry.file,["kind","crlf","name"]);
      requireValid(["Markdown","Pdf","Image","Other"].includes(entry.file.kind) &&
        typeof entry.file.crlf==="boolean" && string(entry.file.name));
    }
  }
  requireValid(Array.isArray(header.tabs) && header.tabs.every(id=>pages.has(id)) &&
    (header.active===null || pages.has(header.active)) && Array.isArray(header.expanded) &&
    header.expanded.every(id=>folders.has(id)) &&
    (header.destination===null || folders.has(header.destination)),"Invalid vault layout");
  return ids;
}

export async function exportVault(book,vault,state,progress) {
  const data = book.rows.get(vault)?.data;
  requireValid(data && !data.entry,"Select a vault first.");
  const rows = [...book.rows.values()].filter(row=>row.data.vault===vault);
  requireValid(!rows.some(r=>r.conflict),"Review changes in this vault before exporting.");
  // Freeze metadata before the first asynchronous read. Original blobs are immutable.
  const entries = rows.filter(row=>row.data.entry).map(row=>structuredClone(row.data.entry));
  const ids = new Set(entries.map(e=>e.editor.id));
  // Rust reserializes expanded and disabled as ordered sets during its lossless import check.
  const header = {id:vault,name:data.name,icon:data.icon,folders:data.folders,entries:[],
    active:ids.has(state.selected) ? state.selected : null,tabs:state.tabs.filter(id=>ids.has(id)),
    expanded:data.folders.map(f=>f.id).filter(id=>!state.folded.has(id)).sort(),
    destination:state.destination??null,
    disabled:[...new Set(state.hiddenWidgets ?
      [...(data.disabledPlugins??[]).filter(id=>!["stats","tasks"].includes(id)),...state.hiddenWidgets] :
      data.disabledPlugins??[])].sort(),inspector:!!state.showLinks};
  if (data.pagePlugins!==undefined) header.page_plugins = data.pagePlugins;
  if (data.pluginSettings && Object.keys(data.pluginSettings).length) header.plugin_settings = data.pluginSettings;
  keys(data,["vault","name","icon","folders","disabledPlugins","pagePlugins","pluginSettings"]);
  validate(header,entries);
  const files = new Map();
  const body = json(header);
  add(files,"vault.json",body);
  const manifest = {version:1,vault_sha256:await digest(body),pages:[]};
  for (const entry of entries) {
    const id = entry.editor.id;
    progress("Packing "+(manifest.pages.length+1)+" of "+entries.length);
    const page = json(entry);
    add(files,id+".json",page);
    const record = {id,page_sha256:await digest(page),asset_sha256:null};
    if (entry.file) {
      let blob;
      try { blob = await book.original(id); }
      catch { throw Error("Original unavailable · "+entry.file.name+". Reconnect and try again."); }
      add(files,id+".asset",blob);
      record.asset_sha256 = await digest(blob);
    }
    manifest.pages.push(record);
  }
  const index = json(manifest);
  add(files,"manifest.json",index);
  add(files,"manifest.sha256",new Blob([await digest(index)]));
  return archive(files);
}

export async function readVault(selection,folder = false) {
  const files = folder ? new Map() : await unpack(selection[0]);
  if (folder) for (const file of selection) {
    const parts = file.webkitRelativePath.split("/");
    requireValid(parts.length===2 && parts[1]===file.name,"Choose the snapshot folder itself.");
    add(files,file.name,file);
  }
  async function take(name,hash) {
    const blob = files.get(name);
    requireValid(blob,"Missing snapshot file · "+name);
    files.delete(name);
    requireValid(await digest(blob)===hash,"Checksum mismatch · "+name);
    return blob;
  }
  async function parse(name,hash) {
    const blob = await take(name,hash);
    return JSON.parse(decoder.decode(await blob.arrayBuffer()),preserveNumbers);
  }
  const seal = files.get("manifest.sha256");
  requireValid(seal,"Missing manifest checksum");
  files.delete("manifest.sha256");
  const manifest = await parse("manifest.json",await seal.text());
  keys(manifest,["version","vault_sha256","pages"]);
  requireValid(manifest.version===1 && Array.isArray(manifest.pages),"Unsupported snapshot version");
  const header = await parse("vault.json",manifest.vault_sha256);
  const entries = [], blobs = new Map();
  for (const record of manifest.pages) {
    keys(record,["id","page_sha256","asset_sha256"]);
    requireValid(validId(record.id));
    const entry = await parse(record.id+".json",record.page_sha256);
    requireValid(entry?.editor?.id===record.id && (entry.file===null)===(record.asset_sha256===null),
      "Manifest and page disagree");
    if (entry.file) {
      const file = await take(record.id+".asset",record.asset_sha256);
      // Detach from the source folder so editing or removing it cannot change the restored copy.
      blobs.set(record.id,new Blob([await file.arrayBuffer()],{type:"application/octet-stream"}));
    }
    entries.push(entry);
  }
  requireValid(!files.size,"Unexpected files in snapshot");
  const ids = validate(header,entries);
  const data = {vault:header.id,name:header.name,icon:header.icon,folders:header.folders,disabledPlugins:header.disabled};
  if (header.page_plugins!==undefined) data.pagePlugins = header.page_plugins;
  if (header.plugin_settings!==undefined) data.pluginSettings = header.plugin_settings;
  const rows = [data,...entries.map(entry=>({vault:header.id,entry}))];
  const expanded = new Set(header.expanded);
  const layout = {selected:header.active,tabs:header.tabs,folded:header.folders.map(f=>f.id).filter(id=>!expanded.has(id)),
    showLinks:header.inspector,destination:header.destination,view:"Files"};
  return {rows,blobs,ids,layout};
}
