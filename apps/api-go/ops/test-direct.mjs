import {test} from "node:test";
import assert from "node:assert/strict";
import {encodeSource,readSource,replaceOriginal} from "../web/direct.js";
import {convert} from "../web/files.js";

const file = value=>new File([value],"Journal.MARKDOWN");
const decode = bytes=>new TextDecoder("utf-8",{ignoreBOM:true}).decode(bytes);

test("local Markdown preserves supported bytes and blocks binary, mixed and oversized edits",async()=>{
  for (const original of ["\ufeffOne\r\nTwo\r\n","One\nTwo\n","\ufeff",""]) {
    const base = await readSource(file(original));
    assert.equal(base.warning,undefined);
    assert.equal(decode(encodeSource(base,base.text)),original);
  }
  for (const original of ["mixed\r\nend\n","lone\r","binary\0",new Uint8Array([0xff])]) {
    const base = await readSource(file(original));
    assert.match(base.warning,/Read only/);
    assert.throws(()=>encodeSource(base,"edit"));
  }
  await assert.rejects(readSource(file("a".repeat(4194305))),/4 MiB/);
  await assert.rejects(readSource(new File(["text"],"file.txt")),/Choose/);
  const base = await readSource(file("\ufeff\r\n"));
  assert.throws(()=>encodeSource(base,"\n".repeat(2097152)),/4 MiB/);
  assert.throws(()=>encodeSource(base,"a\0b"),/control/);
});

test("a competing write before or during staging never commits the pending replacement",async()=>{
  const base = await readSource(file("A"));
  for (const when of ["before","during","after","never"]) {
    let content = when==="before"?"B":"A", staged, opened=false, aborted=false, closed=false;
    const handle = {
      getFile:async()=>file(content),
      createWritable:async options=>{
        assert.equal(options.mode,"exclusive");
        opened = true;
        return {
          async write(bytes) { staged = decode(bytes); if (when==="during") content = "B"; },
          async close() { closed = true; content = when==="after"?"B":staged; },
          async abort() { aborted = true; }
        };
      }
    };
    const result = await replaceOriginal(handle,base,"C");
    assert.equal(opened,when!=="before");
    assert.equal(aborted,when==="during");
    assert.equal(closed,["never","after"].includes(when));
    if (when==="never") assert.equal(result.saved.text,"C");
    else assert.equal(result.conflict.text,"B");
  }
});

test("permission refusal and failed staging preserve the source",async()=>{
  const base = await readSource(file("A"));
  await assert.rejects(replaceOriginal({requestPermission:async()=>"denied"},base,"B"),/denied/);
  let aborted = false;
  const handle = {getFile:async()=>file("A"),createWritable:async()=>({
    write:async()=>{throw Error("disk full");}, abort:async()=>{aborted=true;}
  })};
  await assert.rejects(replaceOriginal(handle,base,"B"),/disk full/);
  assert.equal(aborted,true);
});

test("preview counts literal fallbacks separately from ordinary fenced code",()=>{
  const report = {fallback:0};
  convert("# Test\n> quote\n```markdown\nhello\n```\n```\nunfinished",report);
  assert.equal(report.fallback,2);
});
