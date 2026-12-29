// Disposable loopback service only. Act as a second writer through the Go feed.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const base = "http://127.0.0.1:"+Number(process.env.NODEIRA_LOCAL_PORT);
const token = process.env.NODEIRA_SYNC_TOKEN;
async function feed(server="",after=0,changes=[]) {
  const response = await fetch(base+"/v3/sync",{method:"POST",headers:{Authorization:"Bearer "+token},
    body:JSON.stringify({server,after,changes})});
  assert.equal(response.status,200);
  return response.json();
}
async function peer(id,edit) {
  const before = await feed();
  const row = before.changes.find(r=>r.id===id);
  edit(row.data);
  const result = await feed(before.server,before.changes.at(-1).rev,[row]);
  assert.equal(result.changes[0].id,id);
}

async function exercise(browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror",e=>{errors.push(e.message); console.error(e.message);});
  const button = name=>page.getByRole("button",{name,exact:true});
  const login = async ()=>{
    await page.setInputFiles("#device",{name:"recovery.json",mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({url:base,token}))});
    await page.waitForSelector("#workspace");
  };
  const status = prefix=>page.waitForFunction(p=>document.querySelector("#status").textContent.startsWith(p),prefix);
  const offline = ()=>page.context().setOffline(true);
  const online = ()=>page.context().setOffline(false);
  const history = page.locator("#history");
  const restore = async value=>{
    await history.locator("article").filter({hasText:value}).waitFor();
    await button("Restore this version").click();
    await history.waitFor({state:"detached"});
  };
  const setMood = async value=>{
    await button("Journal").click();
    await button("Settings").click();
    await page.getByLabel("Mood 1",{exact:true}).fill(value);
    await button("Save settings").click();
  };
  await page.goto(base);
  await page.getByText(/Offline ready/).waitFor();
  await login();
  await page.click("#addVault");
  await page.fill("#name","History test");
  await page.click("#nameDialog .primary");
  await setMood("Fantastic");
  await status("Synced");
  const owner = (await feed()).changes.find(r=>r.data.name==="History test");
  const moods = data=>data.pluginSettings["nodeira-journal"].moods;
  const current = async id=>(await feed()).changes.find(r=>r.id===id).data;
  await offline();
  await setMood("Energized");
  await status("Offline");
  await peer(owner.id,data=>{
    moods(data).great.label = "Bright";
    moods(data).custom_extra = {label:"Quiet",position:30,removed:false};
  });
  await online();
  await status("Synced");
  const merged = moods(await current(owner.id));
  assert.equal(merged.great.label,"Energized");
  assert.equal(merged.custom_extra.label,"Quiet");

  await offline();
  await page.click("#customize");
  await page.fill("#vaultName","Offline name");
  await page.click("#custom .primary");
  await setMood("Excellent");
  await status("Offline");
  await peer(owner.id,data=>{
    data.name = "Shared name";
    moods(data).great.label = "Wonderful";
    moods(data).custom_recent = {label:"Restful",position:31,removed:false};
    data.folders.push({id:crypto.randomUUID(),name:"New on server",parent:null});
  });
  await online();
  await button("Review vault changes").click();
  const review = page.locator("#comparison");
  await review.getByText(/moods · Excellent/).waitFor();
  await review.getByText(/moods · Wonderful/).waitFor();
  // An aborted checkpoint must leave the conflict intact across a restart.
  await page.evaluate(()=>{
    const original = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function(...args) {
      const result = original.apply(this,args);
      if (this.name==="checkpoints") {
        IDBObjectStore.prototype.add = original;
        this.transaction.abort();
      }
      return result;
    };
  });
  await button("Use server").click();
  await page.getByText(/Could not finish review/).waitFor();
  await offline();
  await page.reload();
  await login();
  await button("Review vault changes").click();
  await review.getByText(/moods · Excellent/).waitFor();
  await review.getByText(/moods · Wonderful/).waitFor();
  await online();
  await button("Use server").click();
  await status("Synced");
  await offline();
  await page.reload();
  await login();
  await page.click("#customize");
  await button("Vault history").click();
  await restore("Excellent");
  await status("Offline");
  assert.equal(await page.locator("#vault option:checked").textContent(),"Offline name");
  await page.click("#customize");
  await button("Vault history").click();
  await history.locator("article").filter({hasText:"Wonderful"}).waitFor();
  await button("Close").click();
  await online();
  await status("Synced");
  const restored = await current(owner.id);
  assert.equal(restored.name,"Offline name");
  assert.equal(moods(restored).great.label,"Excellent");
  assert.equal(moods(restored).custom_recent.label,"Restful");
  assert.equal(restored.folders[0].name,"New on server");

  const original = Buffer.from("Original\r\n");
  await page.click("#attach");
  await page.setInputFiles("#uploads",{name:"history.md",mimeType:"text/markdown",buffer:original});
  await page.click("#importFiles .primary");
  const source = page.getByLabel("Markdown source");
  await source.waitFor();
  await status("Synced");
  const file = (await feed()).changes.find(r=>r.data.vault===owner.id && r.data.entry?.file);
  for (const keep of [false,true]) {
    const local = "Local "+keep, server = "Remote "+keep;
    await offline();
    await source.fill(local);
    await status("Offline");
    await peer(file.id,data=>{data.entry.editor.blocks[0].content[0].text=server;});
    await online();
    await review.getByText(server,{exact:true}).waitFor();
    await button(keep?"Keep local":"Use server").click();
    await source.waitFor();
    await status("Synced");
    assert.equal(await source.inputValue(),keep?local:server);
    await offline();
    await page.reload();
    await login();
    await button("File history").click();
    await restore(keep?server:local);
    await status("Offline");
    await online();
    await status("Synced");
    const entry = (await current(file.id)).entry;
    assert.deepEqual(entry.file,file.data.entry.file);
    assert.equal(entry.editor.blocks[0].content[0].text,keep?server:local);
    const [download] = await Promise.all([page.waitForEvent("download"),button("Download original").click()]);
    assert.deepEqual(require("node:fs").readFileSync(await download.path()),original);
  }
  // A newer remote write while a preview is open invalidates its restore.
  await button("File history").click();
  await history.locator("article").filter({hasText:"Local true"}).waitFor();
  await peer(file.id,data=>{data.entry.editor.blocks[0].content[0].text="Newer remote";});
  await page.waitForFunction(()=>document.querySelector('[aria-label="Markdown source"]')?.value==="Newer remote");
  await button("Restore this version").click();
  await history.getByText(/changed while history was open/).waitFor();
  await button("Close").click();
  assert.equal(await source.inputValue(),"Newer remote");
  assert.deepEqual(errors,[]);
  console.log("Vault recovery, concurrent settings, both Markdown decisions and offline restore passed");
}
(async()=>{
  const browser = await chromium.launch({headless:true,channel:"chromium"});
  try { await exercise(browser); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
