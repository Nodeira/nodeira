// Use Chromium's private filesystem for real handle writes in headless mode.
// Only the native OS picker prompt is substituted in this disposable profile.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const base = "http://127.0.0.1:"+Number(process.env.NODEIRA_LOCAL_PORT);
const token = process.env.NODEIRA_SYNC_TOKEN;
async function feed() {
  const response = await fetch(base+"/v3/sync",{method:"POST",headers:{Authorization:"Bearer "+token},
    body:JSON.stringify({server:"",after:0,changes:[]})});
  assert.equal(response.status,200);
  return response.json();
}
async function exercise(browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  const errors = [], uploads = [];
  page.on("pageerror",e=>{console.error(e.stack);errors.push(e.message);});
  page.on("request",r=>{if (r.method()==="POST") uploads.push(r.postData());});
  await page.addInitScript({path:require.resolve("axe-core/axe.min.js")});
  await page.addInitScript(()=>{
    window.showOpenFilePicker = async()=>[await (await navigator.storage.getDirectory()).getFileHandle("Draft.md")];
  });
  const write = value=>page.evaluate(async value=>{
    const root = await navigator.storage.getDirectory();
    const file = await root.getFileHandle("Draft.md",{create:true});
    const stream = await file.createWritable();
    await stream.write(value);
    await stream.close();
  },value);
  const read = ()=>page.evaluate(async()=>{
    const [handle] = await showOpenFilePicker();
    return new TextDecoder("utf-8",{ignoreBOM:true}).decode(await (await handle.getFile()).arrayBuffer());
  });
  const login = async()=>{
    await page.setInputFiles("#device",{name:"test.json",mimeType:"application/json",buffer:Buffer.from(JSON.stringify({url:base,token}))});
    await page.waitForSelector("#workspace");
  };
  const press = key=>page.keyboard.press(key);
  const click = id=>page.click("#md"+id);
  const source = page.locator("#mdText");
  const saved = ()=>page.getByText("Draft saved locally",{exact:true}).waitFor();
  const closed = ()=>page.waitForSelector("#direct",{state:"hidden"});
  const copy = async()=>{
    const [download] = await Promise.all([page.waitForEvent("download"),click("Copy")]);
    return fs.readFileSync(await download.path());
  };
  await page.goto(base);
  await page.getByText(/Offline ready/).waitFor();
  await login();
  await page.click("#addVault");
  await page.fill("#name","Markdown rehearsal");
  await page.click("#nameDialog .primary");
  await page.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
  const before = await feed();
  const original = "\ufeff# Private original\r\n- [ ] Check\r\n";
  const edited = "# Draft\n- [x] Check\n> literal\n";
  const expected = "\ufeff"+edited.replaceAll("\n","\r\n");
  await write(original);
  await page.click("#markdown");
  await click("Open");
  await source.waitFor();
  assert.equal(await source.inputValue(),"# Private original\n- [ ] Check\n");
  await source.fill(edited);
  await saved();
  assert.equal(await read(),original);
  await click("Toggle");
  assert.equal(await page.textContent("#mdPreview h1"),"Draft");
  await click("Toggle");
  await page.context().setOffline(true);
  await page.reload();
  await login();
  await page.click("#markdown");
  await page.getByText("Recovered local draft").waitFor();
  assert.equal(await source.inputValue(),edited);
  await source.focus();
  await press("Control+s");
  await page.getByText("Original saved",{exact:true}).waitFor();
  assert.equal(await read(),expected);
  await source.fill("Local unsent");
  await saved();
  await write("Changed elsewhere");
  await click("Save");
  await page.waitForSelector("#mdCompare");
  assert.equal(await page.textContent("#mdDisk"),"Changed elsewhere");
  assert.equal(await read(),"Changed elsewhere");
  assert.equal((await copy()).toString(),"\ufeffLocal unsent");
  const issues = await page.evaluate(async()=>(await axe.run(document,{runOnly:{type:"tag",
    values:["wcag2a","wcag2aa","wcag21a","wcag21aa"]}})).violations.map(v=>[v.id,v.nodes[0].target]));
  assert.deepEqual(issues,[]);
  if (process.env.NODEIRA_WEB_SHOTS) await page.screenshot({path:process.env.NODEIRA_WEB_SHOTS+"/markdown.png"});
  await write("Newer still");
  await click("Reload");
  await page.waitForFunction(()=>document.getElementById("mdDisk").textContent==="Newer still");
  assert.equal(await source.inputValue(),"Local unsent");
  page.once("dialog",d=>d.accept());
  await click("Reload");
  await page.waitForFunction(()=>document.querySelector("#mdText").value==="Newer still");
  await source.fill(edited);
  await saved();
  await press("Escape");
  await closed();
  await page.context().setOffline(false);
  await page.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
  assert.deepEqual(await feed(),before);
  await page.click("#markdown");
  await click("Import");
  await page.waitForSelector("#mdConfirm:focus");
  assert.match(await page.textContent("#mdSummary"),/3 blocks · 1 literal/);
  await click("Confirm");
  await closed();
  await page.waitForSelector(".writing:focus");
  await page.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
  const result = await feed();
  const owner = result.changes.find(r=>r.data.name==="Markdown rehearsal");
  const notes = result.changes.filter(r=>r.data.vault===owner.id && r.data.entry);
  assert.equal(notes.length,1);
  assert.deepEqual(notes[0].data.entry.editor.blocks.map(b=>b.kind),["core.heading","core.check","core.code"]);
  assert.ok(!notes[0].data.entry.file);
  assert.ok(!uploads.some(s=>s?.includes("Private original") || s?.includes("Local unsent") || s?.includes("Newer still")));
  await page.click("#markdown");
  await page.getByText("Recovered local draft").waitFor();
  page.once("dialog",d=>d.accept());
  await click("Discard");
  await click("Close");
  await closed();
  await page.click("#account");
  await page.click("#lock");
  await page.evaluate(()=>{ window.showOpenFilePicker = undefined; });
  await page.click("#standalone");
  await page.waitForSelector("#mdBrowse:focus");
  assert.ok(await source.isHidden());
  const mixed = Buffer.from("Mixed\r\nlines\n");
  await page.setInputFiles("#mdFile",{name:"copy.md",mimeType:"text/markdown",buffer:mixed});
  await source.waitFor();
  assert.equal(await source.isEditable(),false);
  assert.deepEqual(await copy(),mixed);
  await page.setInputFiles("#mdFile",{name:"copy.md",mimeType:"text/markdown",buffer:Buffer.from("Local only")});
  await page.evaluate(()=>{
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(...args) {
      const request = put.apply(this,args);
      if (this.name==="drafts") {
        IDBObjectStore.prototype.put = put;
        this.transaction.abort();
      }
      return request;
    };
  });
  await source.fill("Offline copy");
  await page.getByText(/Draft not saved/).waitFor();
  assert.deepEqual(await copy(),Buffer.from("Offline copy"));
  await click("Close");
  await closed();
  await page.reload();
  await page.click("#standalone");
  await source.waitFor();
  assert.equal(await source.inputValue(),"Offline copy");
  assert.deepEqual(await feed(),result);
  assert.deepEqual(errors,[]);
  console.log("Standalone Markdown draft recovery, write checks, conversion, original bytes and local isolation passed");
}
(async()=>{
  const browser = await chromium.launch({headless:true,channel:"chromium"});
  try { await exercise(browser); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
