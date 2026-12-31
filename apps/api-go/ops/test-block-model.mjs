import {test} from "node:test";
import assert from "node:assert/strict";
import {block,boundary,caret,editable,mark,pageBytes,replace,selected,style,text} from "../web/block-model.js";

test("replacement across blocks preserves endpoint IDs, attributes, marked fragments and untouched objects",()=>{
  const first = {...block("Hello"),kind:"core.heading",props:{level:2},future:true};
  first.content[0].marks = ["italic"];
  first.content[0].extra = {future:37};
  const last = {...block("World"),kind:"core.check",props:{checked:true}};
  last.content[0].link = "https://example.org";
  const original = [first,block("middle"),last,block("unchanged")];
  const snapshot = structuredClone(original);
  const range = {a:[2,3],b:[0,2]};
  assert.equal(selected(original,range).value,"llo\nmiddle\nWor");
  const {blocks,range:after} = replace(original,range,"New\r\n\rEnd");
  assert.deepEqual(original,snapshot);
  assert.deepEqual(blocks.map(text),["HeNew","","Endld","unchanged"]);
  assert.deepEqual(blocks[0],{...first,content:[{...first.content[0],text:"He"},{type:"text",text:"New"}]});
  assert.deepEqual(blocks[2],{...last,content:[{type:"text",text:"End"},{...last.content[0],text:"ld"}]});
  assert.equal(blocks[3],original[3]);
  assert.deepEqual(after,caret(2,3));
});

test("grapheme boundaries and marks follow the whole block across runs",()=>{
  const value = "a👩🏽‍💻e\u0301";
  assert.equal(boundary(value,2,false),1);
  assert.equal(boundary(value,2,true),value.length-2);
  assert.equal(boundary(value,value.length-1,false),value.length-2);
  const range = {a:[0,0],b:[0,value.length]};
  let list = [block(value)];
  for (const name of ["italic","bold"]) list = mark(list,range,name).blocks;
  assert.deepEqual(list[0].content[0].marks,["bold","italic"]);
  list = mark(list,range,"code").blocks;
  assert.deepEqual(list[0].content[0].marks,["code"]);
  assert.throws(()=>style(list,range,9));
  assert.ok(!mark(list,range,"code").blocks[0].content[0].marks);
});

test("typing inside a link retains its URL, typing at the end does not extend it",()=>{
  const b = block("site");
  b.content[0].link = "https://example.org";
  assert.deepEqual(replace([b],caret(0,2),"n").blocks[0].content,[{...b.content[0],text:"sinte"}]);
  assert.deepEqual(replace([b],caret(0,4),"!").blocks[0].content,[b.content[0],{type:"text",text:"!"}]);
});

test("code and opaque blocks cannot silently lose metadata",()=>{
  const code = {...block("a"),kind:"core.code"};
  assert.deepEqual(replace([code],caret(0,1),"\nb").blocks.map(text),["a\nb"]);
  const future = {...block(),kind:"extension.unknown",payload:{nested:1}};
  const unfamiliar = block("x");
  unfamiliar.content[0].marks = ["future"];
  for (const b of [future,unfamiliar]) {
    assert.equal(editable(b),false);
    const blocks = [block("x"),b,block("y")];
    assert.throws(()=>replace(blocks,{a:[0,1],b:[2,0]},""));
    assert.deepEqual(replace(blocks,caret(2),"a").blocks[1],b);
  }
  const marked = mark([block("bold")],{a:[0,0],b:[0,4]},"bold").blocks[0];
  assert.throws(()=>replace([code,marked],{a:[0,1],b:[1,0]},""));
  assert.throws(()=>replace([block()],caret(0),"\n".repeat(10000)));
});

test("rich paste retains the selected endpoints and never inherits the old URL",()=>{
  const left = block("Keep start"), right = block("end intact");
  const link = "https://example.org/old";
  left.content[0].link = link;
  const marked = {type:"text",text:"new",marks:["bold"]};
  const lines = [[marked],[],[{type:"text",text:"end",marks:["italic"]}]];
  const before = structuredClone([left,right]);
  const range = {a:[1,3],b:[0,5]};
  const result = replace([left,right],range,"new\r\n\r\nend",{lines});
  assert.equal(result.blocks[0].id,left.id);
  assert.equal(result.blocks[2].id,right.id);
  assert.deepEqual(result.blocks.map(text),["Keep new","","end intact"]);
  assert.deepEqual(result.blocks[0].content,[{type:"text",text:"Keep ",link},marked]);
  assert.deepEqual(result.blocks[2].content,[...lines[2],{type:"text",text:" intact"}]);
  assert.deepEqual(result.range,caret(2,3));
  assert.deepEqual([left,right],before);
  for (const clipboard of [{},{lines:[[marked]]}]) {
    const plain = replace([left],{a:[0,0],b:[0,10]},"other",clipboard);
    assert.deepEqual(plain.blocks[0].content,[{type:"text",text:"other"}]);
  }
  const code = {...block(),kind:"core.code"};
  assert.deepEqual(replace([code],caret(0),"new",{lines:[[marked]]}).blocks[0].content,
    [{type:"text",text:"new"}]);
});

test("document limit counts UTF-8 and the API's escaped Unicode separators",()=>{
  assert.equal(pageBytes("日本✨"),11);
  assert.equal(pageBytes("\u2028\u2029"),14);
  assert.equal(pageBytes("<&>"),5);
});

test("formatting and nested lists survive across the native fixture",async()=>{
  const {readFile}=await import("node:fs/promises");
  const {decorate,listNumbers}=await import("../web/block-model.js");
  const {blocks}=JSON.parse(await readFile(new URL("../../../packages/document-spec/fixtures/valid/formatting.json",import.meta.url)));
  const range={a:[0,0],b:[0,9]};
  const changed=mark(blocks,range,"blue").blocks;
  assert.deepEqual(changed[0].content[0].marks,["blue","bold","highlight-yellow","italic","strike"]);
  assert.equal(changed[0].content[0].link,"https://example.org/");
  assert.deepEqual(changed.slice(1),blocks.slice(1));
  assert.deepEqual(listNumbers([blocks[1],blocks[2],blocks[1]]),[1,1,2]);
  const nested=replace(blocks,caret(2,6),"\n").blocks;
  assert.equal(nested[3].props.indent,1);
  assert.equal(decorate(nested,caret(3),"outdent").blocks[3].props.indent,0);
});
