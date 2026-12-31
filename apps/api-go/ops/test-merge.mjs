import {test} from "node:test";
import assert from "node:assert/strict";
import {equal,merge,reconcile,retainSettings} from "../web/merge.js";

const record = {vault:"home",entry:{editor:{id:"day",schemaVersion:1,
  properties:{pluginId:"journal",kindMeta:{date:"2026-12-01"}},
  blocks:[{id:"first",children:[]},{id:"last",children:[]}]}}};
const vault = {vault:"home",folders:[{id:"a"},{id:"b"},{id:"c"}]};

test("independent journal fields, links and blocks commute without aliasing", () => {
  const left = structuredClone(record), right = structuredClone(record);
  const a = left.entry.editor, b = right.entry.editor;
  a.properties.kindMeta.mood = "Good";
  b.properties.kindMeta.energy = "High";
  a.properties.pageLinks = {a:true};
  b.properties.pageLinks = {b:true};
  a.blocks[0].custom = {unknown:[1,true]};
  b.blocks[1].custom = "hello";
  const merged = merge(record,left,right);
  assert.deepEqual(merged,merge(record,right,left));
  const editor = merged.entry.editor;
  assert.deepEqual(editor.properties.kindMeta,{date:"2026-12-01",mood:"Good",energy:"High"});
  assert.deepEqual(editor.properties.pageLinks,{a:true,b:true});
  editor.blocks[0].custom.unknown.pop();
  assert.deepEqual(a.blocks[0].custom.unknown,[1,true]);
  assert.ok(equal({a:1,b:2},{b:2,a:1}));
});

test("overlaps, identity changes, incompatible structure and duplicate nested IDs need review", () => {
  const left = structuredClone(record);
  left.entry.editor.blocks[0].children.push({id:"nested",children:[]});
  for (const change of [
    e => e.trashed = true,
    e => e.editor.properties.kindMeta.date = "2026-12-02",
    e => e.editor.properties.pluginId = "other",
    e => e.editor.blocks.reverse(),
    e => e.editor.blocks[0].extra = 1,
    e => e.editor.blocks[1].children.push({id:"nested",children:[]})
  ]) {
    const right = structuredClone(record);
    change(right.entry);
    assert.equal(merge(record,left,right),undefined);
  }
});

test("combined moves must preserve a valid tree", () => {
  const left = structuredClone(vault), right = structuredClone(vault);
  left.folders[0].parent = "b";
  right.folders[1].parent = "a";
  assert.equal(merge(vault,left,right),undefined);
  delete right.folders[1].parent;
  right.folders[0].trashed = true;
  assert.equal(merge(vault,left,right),undefined);
  delete right.folders[0].trashed;
  right.folders[0].name = "renamed";
  assert.deepEqual(merge(vault,left,right).folders[0],{id:"a",parent:"b",name:"renamed"});
});

test("settings overlay the pending item and preserve unknown server data", () => {
  const left = {...vault,pluginSettings:{journal:{fields:{a:{label:"Energy"}}}}};
  const right = {...vault,pluginSettings:{journal:{fields:{b:{label:"Weather"}}},extra:{future:1}}};
  const expected = {journal:{fields:{a:{label:"Energy"},b:{label:"Weather"}}},extra:{future:1}};
  assert.deepEqual(merge(vault,left,right).pluginSettings,expected);
  right.pluginSettings.journal.fields.a = {label:"Sleep",future:{key:"kept"}};
  expected.journal.fields.a.future = {key:"kept"};
  assert.deepEqual(merge(vault,left,right).pluginSettings,expected);
  assert.deepEqual(retainSettings(right.pluginSettings,left.pluginSettings),expected);
});

test("replay only modified habit keys over the server, matching desktop",()=>{
  const make = (walk,read)=>({...vault,pluginSettings:{tracker:{checkboxes:{walk,read}}}});
  const base = make({label:"Walk",removed:false},{label:"Read"});
  const local = make({label:"Hike",removed:false},{label:"Read"});
  const server = make({label:"Run",removed:true,extra:1},{label:"Study"});
  assert.deepEqual(merge(base,local,server),make({label:"Hike",removed:false,extra:1},{label:"Study"}));
  assert.deepEqual(merge(base,server,local),server);
});

test("vault restore keeps new identities and explicit Trash markers without mutating either copy",()=>{
  const draft = {...vault,pluginSettings:{journal:{fields:{a:{type:"text",label:"Local"}}}}};
  const server = {...vault,folders:[{id:"a",trashed:true},{id:"b"},{id:"c"},{id:"d",parent:"a"}],
    pagePlugins:{future:{id:"future"}},pluginSettings:{journal:{fields:{
      a:{type:"text",label:"Shared",position:1},b:{type:"checkbox",label:"Outside"}}}}};
  const result = reconcile(draft,server);
  assert.deepEqual(result.folders,[{id:"a",trashed:false},{id:"b"},{id:"c"},{id:"d",parent:"a"}]);
  assert.deepEqual(result.pluginSettings.journal.fields.a,{type:"text",label:"Local",position:1});
  assert.deepEqual(result.pluginSettings.journal.fields.b,server.pluginSettings.journal.fields.b);
  result.pagePlugins.future.id = "changed";
  assert.equal(server.pagePlugins.future.id,"future");
  assert.equal(draft.folders[0].trashed,undefined);
  server.pluginSettings.journal.fields.a.type = "checkbox";
  assert.throws(()=>reconcile(draft,server),/different type/);
  assert.deepEqual(reconcile(server,draft,false),server);
});

test("files always require review and restoration preserves the original identity",()=>{
  const file = structuredClone(record);
  file.entry.file = {name:"diary.md",kind:"Markdown",crlf:true};
  const remote = structuredClone(file);
  remote.entry.trashed = true;
  assert.equal(merge(file,file,remote),undefined);
  const chosen = reconcile(file,remote);
  assert.equal(chosen.entry.trashed,false);
  assert.deepEqual(chosen.entry.file,file.entry.file);
  remote.entry.editor.id = "other";
  assert.throws(()=>reconcile(file,remote));
});

test("folder order survives independent renames and additions, conflicting sorts need review", () => {
  const sorted = structuredClone(vault), changed = structuredClone(vault);
  sorted.folders.reverse();
  changed.folders[0].name = "Renamed";
  changed.folders.push({id:"d"});
  const expected = [{id:"c"},{id:"b"},{id:"a",name:"Renamed"},{id:"d"}];
  assert.deepEqual(merge(vault,sorted,changed).folders,expected);
  assert.deepEqual(merge(vault,changed,sorted).folders,expected);
  changed.folders.unshift(changed.folders.splice(1,1)[0]);
  assert.equal(merge(vault,sorted,changed),undefined);
});

test("reordering a page and editing its content merge independently", () => {
  const moved = structuredClone(record), edited = structuredClone(record);
  moved.entry.editor.properties.treePosition = 1024;
  edited.entry.editor.blocks[0].text = "Edited";
  const merged = merge(record,moved,edited);
  assert.equal(merged.entry.editor.properties.treePosition,1024);
  assert.equal(merged.entry.editor.blocks[0].text,"Edited");
});
