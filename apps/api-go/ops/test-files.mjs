import assert from "node:assert/strict";
import {test} from "node:test";
import {convert,prepare} from "../web/files.js";
import {scan} from "../web/import.js";

function source(path,data) {
  const file = new File([data],path.split("/").at(-1));
  Object.defineProperty(file,"webkitRelativePath",{value:"folder/"+path});
  return file;
}
const inspect = (kind,files,known = new Set()) => scan(kind,files,known,new AbortController().signal);

test("basic Markdown remains data and unrecognized constructs stay literal", () => {
  const result = convert("## Plan\n- [x] **Finished**\n1. [Task](https://example.org/)\n```rust\nlet x = 1;\n```\n<img src=x>\n~~later~~");
  assert.deepEqual(result.map(b=>b.kind),["core.heading","core.check","core.bullet","core.code","core.code","core.code"]);
  assert.equal(result[0].props.level,2);
  assert.equal(result[1].props.checked,true);
  assert.deepEqual(result[1].content[0].marks,["bold"]);
  assert.equal(result[2].content[0].link,"https://example.org/");
  assert.equal(result[3].props.language,"rust");
  assert.equal(result[4].content[0].text,"<img src=x>");
  assert.equal(result[5].content[0].text,"~~later~~");
});

test("file import checks limits before reading and rejects malformed UTF-8",async () => {
  await assert.rejects(prepare({name:"large",size:64*1024*1024+1}),/64 MiB/);
  await assert.rejects(prepare({name:"large.MD",size:4*1024*1024+1}),/4 MiB/);
  await assert.rejects(prepare(source("broken.md",new Uint8Array([255]))),/UTF-8/);
  const {data,blob} = await prepare(source("file.MARKDOWN","hello\r\n"),"vault",null);
  assert.equal(await blob.text(),"hello\r\n");
  assert.equal(data.entry.editor.blocks[0].content[0].text,"hello\n");
  assert.equal(data.entry.file.crlf,true);
});

test("folder scan keeps nested Markdown, ignores hidden files and recognizes changed sources",async () => {
  const path = "A/B/C.md";
  const batch = await inspect("Markdown",[source(path,"Hello"),source(".hidden/X.md","skip"),source("A/file.pdf","ignore")]);
  assert.equal(batch.notes.length,1);
  assert.deepEqual(batch.notes[0].folders,["A","B"]);
  const known = new Set([batch.notes[0].page.properties.nodeiraImportV1]);
  assert.equal((await inspect("Markdown",[source(path,"Hello")],known)).duplicates,1);
  assert.equal((await inspect("Markdown",[source(path,"Changed")],known)).duplicates,0);
});

test("Keep fingerprint includes attachment bytes and traversal is rejected",async () => {
  const note = path => JSON.stringify({attachments:[{filePath:path}]});
  const scanKeep = (bytes,known) => inspect("Google Keep",[
    source("one.json",note("item.png")),source("item.png",bytes),
    source("two.json",note("missing")),source("three.json",note("../file")),
    source("four.json",note("..\\file")),source("five.json","{}")
  ],known);
  const batch = await scanKeep("v1");
  assert.equal(batch.notes.length,1);
  assert.equal(batch.skipped.length,4);
  const known = new Set([batch.notes[0].page.properties.nodeiraImportV1]);
  assert.equal((await scanKeep("v1",known)).duplicates,1);
  assert.equal((await scanKeep("v2",known)).notes.length,1);
});
