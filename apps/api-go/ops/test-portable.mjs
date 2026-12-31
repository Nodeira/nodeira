import {test} from "node:test";
import assert from "node:assert/strict";
import {exportVault,readVault} from "../web/portable.js";

function fixture() {
  const vault=crypto.randomUUID(), folder=crypto.randomUUID(), page=crypto.randomUUID();
  const header = {vault,name:"Library",icon:"code",folders:[{id:folder,name:"Files",parent:null}],
    pagePlugins:{journal:{version:1}},pluginSettings:{journal:{fields:{listen:{label:"Listening to"}}}},
    disabledPlugins:["journal"]};
  const entry = {folder,editor:{id:page,title:"Archived",properties:{tags:["A"]},schemaVersion:1,
    blocks:[{id:crypto.randomUUID(),kind:"custom.widget",version:2,props:{future:true},content:[],children:[]}]},
    trashed:true,file:{kind:"Other",name:"../../manifest.json",crlf:false}};
  const rows = new Map([[vault,{data:header}],[page,{data:{vault,entry}}]]);
  const original = new Blob([new Uint8Array([255,0,8,1])]);
  const book = {rows,original:async id => {assert.equal(id,page);return original;}};
  const state = {selected:page,tabs:[page],folded:new Set([folder]),showLinks:true};
  return {book,vault,header,page,folder,entry,original,pack:()=>exportVault(book,vault,state,()=>{})};
}

test("unmodified originals, plugin and document extensions survive the portable archive",async () => {
  const f = fixture();
  const archive = await f.pack();
  const result = await readVault([archive]);
  assert.deepEqual(result.rows[0],f.header);
  assert.deepEqual(result.rows[1].entry,f.entry);
  assert.deepEqual(result.layout.folded,[f.folder]);
  assert.equal(result.layout.showLinks,true);
  assert.deepEqual(await result.blobs.get(f.page).arrayBuffer(),await f.original.arrayBuffer());
});

test("reject missing originals, unreviewed conflicts and unsupported metadata",async () => {
  const f = fixture();
  f.book.original = async () => {throw Error("offline");};
  await assert.rejects(f.pack,/Original unavailable/);
  f.book.rows.get(f.page).conflict = {};
  await assert.rejects(f.pack,/Review changes/);
  delete f.book.rows.get(f.page).conflict;
  f.entry.futureField = true;
  await assert.rejects(f.pack,/Unsupported snapshot metadata/);
});

test("reject damaged archives, trailing data, invalid folders and duplicate blocks",async () => {
  const f = fixture(), archive = await f.pack();
  await assert.rejects(readVault([archive.slice(0,archive.size-1)]));
  await assert.rejects(readVault([new Blob([archive,"junk"])]));
  const corrupt = new Uint8Array(await archive.arrayBuffer());
  corrupt[512] ^= 1;
  await assert.rejects(readVault([new Blob([corrupt])]),/Checksum/);
  f.header.folders[0].parent=f.folder;
  await assert.rejects(f.pack,/cycle/);
  f.header.folders[0].parent=null;
  f.entry.editor.blocks.push(structuredClone(f.entry.editor.blocks[0]));
  await assert.rejects(f.pack,/duplicate block/);
});

test("local widget preferences round-trip without modifying synced plugin switches",async()=>{
  const f = fixture();
  f.header.disabledPlugins.push("tasks");
  const state = {selected:f.page,tabs:[f.page],folded:new Set(),destination:f.folder,hiddenWidgets:["stats"]};
  const archive = await exportVault(f.book,f.vault,state,()=>{});
  const restored = await readVault([archive]);
  assert.deepEqual(restored.rows[0].disabledPlugins,["journal","stats"]);
  assert.deepEqual(f.header.disabledPlugins,["journal","tasks"]);
  assert.equal(restored.layout.destination,f.folder);
});
