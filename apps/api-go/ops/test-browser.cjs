// Only called from the disposable loopback Compose drill.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {execFileSync} = require("node:child_process");
const base = "http://127.0.0.1:" + Number(process.env.NODEIRA_LOCAL_PORT);
const token = process.env.NODEIRA_SYNC_TOKEN;
const directory = process.argv[2];

async function sync(server = "", after = 0, changes = []) {
  const r = await fetch(base + "/v3/sync", {method:"POST",headers:{Authorization:"Bearer "+token},
    body:JSON.stringify({server,after,changes})});
  assert.equal(r.status,200);
  return r.json();
}

async function exercise(browser) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => { console.error(e.message); errors.push(e.message); });
  page.on("response", res => { if (res.status() >= 400) console.log(res.status(), new URL(res.url()).pathname); });
  page.setDefaultTimeout(10000);
  await page.goto(base + "/backups");
  if (process.env.NODEIRA_WEB_SHOTS) await page.screenshot({path:process.env.NODEIRA_WEB_SHOTS+"/backups.png"});
  await page.fill("#token", token);
  await page.click("button");
  await page.waitForSelector("[role=alert]");
  await page.fill("#token", process.env.NODEIRA_DOWNLOAD_TOKEN);
  const download = page.waitForEvent("download");
  await page.click("button");
  const saved = await download;
  assert.equal(saved.suggestedFilename(), "nodeira-backup.tar");
  assert.equal(await page.inputValue("#token"), "");
  await saved.saveAs(directory + "/browser.tar");
  execFileSync("python3", ["ops/unpack.py",directory+"/browser.tar",directory+"/browser"]);
  assert.ok(fs.statSync(directory + "/browser/sync.dump").size > 0);
  await page.goto(base);
  await page.getByText(/Offline ready/).waitFor();
  async function login() {
    await page.setInputFiles("#device", {name:"web.json", mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({url:base,token}))});
    await page.waitForSelector("#workspace:visible, #problem:not(:empty)");
    assert.equal(await page.textContent("#problem"),"");
  }
  await login();
  await page.click("#addVault");
  await page.fill("#name","Web vault");
  await page.click("#nameDialog .primary");
  await page.click("#new");
  await page.fill("#title","Field notes");
  const first = page.locator(".writing .runs").first();
  async function fillFirst(value) {
    await first.evaluate(el=>{
      el.closest(".writing").focus();
      document.getSelection().selectAllChildren(el);
    });
    await page.keyboard.insertText(value);
  }
  await fillFirst("Morning");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type(" journal");
  await page.keyboard.press("Home");
  await page.keyboard.press("Backspace");
  assert.equal(await first.textContent(),"Morning journal");
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Synced");
  if (process.env.NODEIRA_WEB_SHOTS) await page.screenshot({path:process.env.NODEIRA_WEB_SHOTS+"/notes.png"});
  const state = await sync();
  const note = state.changes.find(row => row.data.entry?.editor.title === "Field notes");
  assert.equal(note.data.entry.editor.blocks[0].content.map(run => run.text).join(""), "Morning journal");
  await page.locator("#pagePin").click();
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Synced");
  await page.context().setOffline(true);
  await fillFirst("Unsent browser draft");
  await page.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Offline"));
  const before = await sync();
  const remote = before.changes.find(row => row.id === note.id);
  assert.equal(remote.data.entry.editor.properties.pinned,true);
  remote.data.entry.editor.title = "Desktop revision";
  remote.data.entry.editor.blocks[0].content = [{type:"text",text:"Competing edit"}];
  await sync(before.server,before.changes.at(-1).rev,[remote]);
  await page.context().setOffline(false);
  await page.reload();
  await login();
  await page.locator("#tree a").filter({hasText:"Field notes"}).click();
  await page.getByText("Keep local").click();
  assert.equal(await first.textContent(),"Unsent browser draft");
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Synced");
  const final = (await sync()).changes.find(row => row.id === note.id);
  assert.equal(final.data.entry.editor.blocks[0].content.map(run => run.text).join(""),"Unsent browser draft");
  await page.getByRole("button",{name:"Move to Trash",exact:true}).click();
  await page.getByText("Trash",{exact:true}).click();
  await page.locator("#tree a").filter({hasText:"Field notes"}).click();
  await page.getByRole("button",{name:"Restore",exact:true}).click();
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Synced");
  const synced = () => page.waitForFunction(() => document.querySelector("#status").textContent === "Synced");
  const action = async (label, name) => {
    await page.getByRole("button",{name:"Actions for "+label,exact:true}).click();
    await page.locator("#tree .actions:visible").getByRole("button",{name,exact:true}).click();
  };
  const treeItem = label => page.locator("#tree [data-key]").filter({hasText:label});
  async function folder(name, parent) {
    if (parent) await action(parent,"New folder");
    else { await page.click("#root"); await page.click("#newFolder"); }
    await page.getByLabel("New folder name").fill(name);
    await page.keyboard.press("Enter");
    await treeItem(name).waitFor();
  }
  await page.locator("#views").getByText("Files").click();
  await page.click("#customize");
  await page.fill("#vaultName","Projects");
  await page.locator("#icons [title=code]").click();
  await page.click("#custom .primary");
  await folder("Engineering");
  await folder("Planning","Engineering");
  await folder("Design");
  await treeItem("Planning").focus();
  await page.keyboard.press("F2");
  await page.getByLabel("Folder name",{exact:true}).fill("Roadmap");
  await page.keyboard.press("Enter");
  await action("Engineering","Move to…");
  assert.deepEqual(await page.locator("#target option").allTextContents(),["Projects /","Design"]);
  await page.keyboard.press("Escape");
  await treeItem("Field notes").dragTo(treeItem("Roadmap"));
  await treeItem("Field notes").click();
  assert.equal(await page.textContent("#path"),"Projects / Engineering / Roadmap");
  await page.keyboard.press("F6");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Control+m");
  await page.selectOption("#target",{label:"Design"});
  await page.click("#moveDialog .primary");
  await page.waitForFunction(() => document.querySelector("#path")?.textContent === "Projects / Design / Roadmap");
  assert.equal(await page.textContent("#path"),"Projects / Design / Roadmap");
  await action("Roadmap","New note");
  await page.fill("#title","Milestones");
  await fillFirst("Release review");
  await synced();
  if (process.env.NODEIRA_WEB_SHOTS) await page.screenshot({path:process.env.NODEIRA_WEB_SHOTS+"/tree.png"});
  await action("Design","Move up");
  await synced();
  const fileNames = await page.locator("#tree a").allTextContents();
  const pair = fileNames.filter(name=>["Field notes","Milestones"].includes(name));
  assert.equal(pair.length,2);
  await action(pair[1],"Move up");
  await synced();
  const workspace = await sync();
  const project = workspace.changes.find(r => r.data.name === "Projects");
  assert.equal(project.data.icon,"code");
  const roadmap = project.data.folders.find(f => f.name === "Roadmap");
  assert.deepEqual(project.data.folders.filter(f=>!f.parent).map(f=>f.name),["Design","Engineering"]);
  const savedOrder = workspace.changes.filter(r=>r.data.entry?.folder===roadmap.id)
    .map(r=>r.data.entry.editor).sort((a,b)=>a.properties.treePosition-b.properties.treePosition);
  assert.ok(savedOrder.every(p=>Number.isSafeInteger(p.properties.treePosition)));
  assert.deepEqual(savedOrder.map(p=>p.title),pair.reverse());
  console.log("Go sync returned the custom folder and page order");
  assert.equal(roadmap.parent,project.data.folders.find(f => f.name === "Design").id);
  assert.equal(workspace.changes.find(r => r.id === note.id).data.entry.folder,roadmap.id);
  await page.click("#addVault");
  await page.fill("#name","Second");
  await page.keyboard.press("Enter");
  await page.click("#new");
  await page.fill("#title","Private");
  await synced();
  assert.equal(await page.locator("#tabs").innerText().then(text => text.includes("Milestones")),false);
  await page.click("#vault");
  await page.getByRole("menuitemradio",{name:/^Projects /}).click();
  assert.equal(await page.inputValue("#title"),"Milestones");
  await page.reload();
  await login();
  assert.equal(await page.inputValue("#title"),"Milestones");
  await page.locator("#tabs").getByText("Field notes",{exact:true}).click();
  assert.equal(await first.textContent(),"Unsent browser draft");
  await page.getByLabel("Close Milestones").click();
  await action("Design","Move folder to Trash");
  assert.equal(await treeItem("Field notes").count(),0);
  assert.equal(await page.locator("#tabs button").count(),0);
  await synced();
  await page.getByText("Trash",{exact:true}).click();
  await action("Design","Restore folder");
  await page.locator("#views").getByText("Files").click();
  await treeItem("Milestones").click();
  assert.equal(await first.textContent(),"Release review");
  await synced();
  console.log("Vault settings, tabs, nested moves, cycle prevention, inline rename and branch restore passed");
  const baseCount = (await sync()).changes.length;
  await page.click("#quick");
  await page.waitForSelector("#thought");
  await page.keyboard.press("Escape");
  await page.waitForSelector("#capture",{state:"hidden"});
  assert.equal((await sync()).changes.length,baseCount);
  await page.keyboard.press("Control+Alt+n");
  await page.fill("#thought","Quick thought\nKeep the original");
  await page.keyboard.press("Control+Enter");
  await page.waitForFunction(() => document.querySelector("#path")?.textContent === "Projects / Quick Notes");
  await synced();
  const captured = (await sync()).changes.find(row => row.data.entry?.editor.blocks.length === 2);
  const inbox = execFileSync("python3",["-c","import uuid,sys; print(uuid.uuid5(uuid.UUID(sys.argv[1]),'nodeira/inbox'))",project.id],{encoding:"utf8"}).trim();
  assert.equal(captured.data.entry.folder,inbox);
  assert.equal(captured.data.entry.editor.blocks[1].content[0].text,"Keep the original");
  await page.getByText("Links",{exact:true}).click();
  await page.fill("#inspector input","Field notes");
  await page.getByText("Link Field notes",{exact:true}).click();
  await synced();
  assert.equal((await sync()).changes.find(r => r.id === captured.id).data.entry.editor.properties.pageLinks[note.id],true);
  await page.locator("#inspector").getByText("Field notes",{exact:true}).click();
  await page.locator("#inspector").getByText("Quick thought",{exact:true}).click();
  // A desktop edits the same vault while this browser creates an offline
  // folder and page. The independent rename should merge automatically.
  await page.context().setOffline(true);
  await folder("Offline drafts");
  await action("Offline drafts","New note");
  await page.fill("#title","Queued child");
  await page.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Offline"));
  const rust = execFileSync("cargo",["test","--locked","--offline","-p","nodeira-desktop",
    "sync::tests::browser_workspace","--","--ignored","--exact"],{cwd:"../desktop-rs",encoding:"utf8"});
  assert.match(rust,/1 passed/);
  await page.context().setOffline(false);
  await page.reload();
  await login();
  assert.equal(await page.getByText("Review vault changes",{exact:true}).count(),0);
  await synced();
  const combined = await sync();
  const folders = combined.changes.find(r => r.id === project.id).data.folders;
  assert.ok(folders.some(f => f.name === "Studio"));
  const child = combined.changes.find(r => r.data.entry?.editor.title === "Queued child");
  assert.equal(child.data.entry.folder,folders.find(f => f.name === "Offline drafts").id);
  await page.click("#quickDestination");
  await page.locator("#quickNotes a").filter({hasText:"Quick thought"}).click();
  await page.getByRole("button",{name:"Open full note"}).click();
  await page.getByText("Links",{exact:true}).click();
  assert.equal(await page.locator("#inspector").getByText("Field notes",{exact:true}).count(),2);
  await page.getByRole("button",{name:"Unlink Field notes"}).click();
  await synced();
  assert.deepEqual((await sync()).changes.find(r => r.id === captured.id).data.entry.editor.properties.pageLinks,{});
  // Diverge while offline, close the editor, and require the persisted
  // ancestor to reconcile independent changes after the next login.
  const source = await sync();
  const peer = source.changes.find(r => r.id === captured.id);
  await page.context().setOffline(true);
  await fillFirst("Browser first block");
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Offline · saved locally");
  peer.data.entry.editor.blocks[1].content[0].text = "Desktop second block";
  peer.data.entry.editor.properties.opaque = {future:[1,true]};
  await sync(source.server,source.changes.at(-1).rev,[peer]);
  await page.reload();
  await login();
  assert.equal(await first.textContent(),"Browser first block");
  await page.context().setOffline(false);
  await synced();
  const reconciled = (await sync()).changes.find(r => r.id === captured.id).data.entry.editor;
  assert.deepEqual(reconciled.blocks.map(b => b.content[0].text),["Browser first block","Desktop second block"]);
  assert.deepEqual(reconciled.properties.opaque,{future:[1,true]});
  const competing = await sync();
  const peerPage = competing.changes.find(r => r.id === captured.id);
  await page.context().setOffline(true);
  await fillFirst("Draft before choosing server");
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Offline · saved locally");
  peerPage.data.entry.editor.blocks[0].content[0].text = "Shared first block";
  await sync(competing.server,competing.changes.at(-1).rev,[peerPage]);
  await page.context().setOffline(false);
  await page.locator("#comparison").getByText("Shared first block",{exact:true}).waitFor();
  await page.locator("#comparison").getByText("Draft before choosing server",{exact:true}).waitFor();
  await page.getByText("Use server",{exact:true}).click();
  await synced();
  assert.equal(await first.textContent(),"Shared first block");
  await page.getByRole("button",{name:"History",exact:true}).click();
  await page.locator("#history").getByRole("button",{name:"Local",exact:true}).click();
  await page.locator("#history article").filter({hasText:"Draft before choosing server"}).waitFor();
  await page.keyboard.press("Escape");
  // Competing renames must remain in review and retain queued descendants.
  await page.context().setOffline(true);
  await folder("Review branch");
  await treeItem("Studio").focus();
  await page.keyboard.press("F2");
  await page.getByLabel("Folder name",{exact:true}).fill("Browser rename");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Offline · saved locally");
  const snapshot = await sync();
  const serverOwner = snapshot.changes.find(r => r.id === project.id);
  serverOwner.data.folders.find(f => f.name === "Studio").name = "Shared studio";
  await sync(snapshot.server,snapshot.changes.at(-1).rev,[serverOwner]);
  await page.context().setOffline(false);
  await page.getByText("Review vault changes",{exact:true}).click();
  await page.getByText("Use server",{exact:true}).click();
  await synced();
  const afterReview = (await sync()).changes.find(r => r.id === project.id).data.folders;
  for (const name of ["Shared studio","Review branch"]) assert.ok(afterReview.some(f => f.name === name));
  console.log("Disjoint blocks, remote properties, independent tree changes and overlapping renames passed");
  await page.keyboard.press("Control+p");
  await page.fill("#filter","release review");
  await page.keyboard.press("Enter");
  assert.equal(await page.inputValue("#title"),"Milestones");
  await page.click("#commands");
  await page.fill("#filter",">quick");
  await page.keyboard.press("Enter");
  await page.getByLabel("Quick capture",{exact:true}).filter({visible:true}).first().waitFor();
  await page.click("#cancelCapture");
  await page.setViewportSize({width:390,height:844});
  await treeItem("Milestones").click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth),390);
  if (process.env.NODEIRA_WEB_SHOTS) await page.screenshot({path:process.env.NODEIRA_WEB_SHOTS+"/narrow.png"});
  console.log("Capture cancellation, Inbox UUID, commands, search, links, backlinks and narrow layout passed");
  // Commit to PostgreSQL but discard the HTTP response. Persist a newer
  // draft before reloading, then recover without a spurious conflict.
  const intercept = async route => {
    if (!route.request().postDataJSON().changes.length) return route.continue();
    const response = await route.fetch();
    assert.equal(response.status(),200);
    await route.abort();
  };
  await page.route("**/v3/sync",intercept);
  await fillFirst("Accepted but unseen");
  await page.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Offline"));
  await page.unroute("**/v3/sync",intercept);
  await page.context().setOffline(true);
  await fillFirst("After lost acknowledgement");
  await page.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Offline"));
  await page.context().setOffline(false);
  await page.reload();
  await login();
  await synced();
  assert.equal(await first.textContent(),"After lost acknowledgement");
  const recovered = (await sync()).changes.find(r => r.data.entry?.editor.title === "Milestones");
  assert.equal(recovered.data.entry.editor.blocks[0].content[0].text,"After lost acknowledgement");
  console.log("Recovered newer draft after losing the previous commit response");
  const history = page.locator("#history");
  const historyButton = name => history.getByRole("button",{name,exact:true});
  const openHistory = () => page.getByRole("button",{name:"History",exact:true}).click();
  await openHistory();
  await history.getByText("Current content").waitFor();
  await history.locator("select").selectOption({index:1});
  await history.locator("article").filter({hasText:"Accepted but unseen"}).waitFor();
  await historyButton("Restore this version").click();
  await history.waitFor({state:"detached"});
  await synced();
  assert.equal(await first.textContent(),"Accepted but unseen");
  await page.reload();
  await login();
  await page.context().setOffline(true);
  await openHistory();
  await historyButton("Local").click();
  await history.locator("article").filter({hasText:"After lost acknowledgement"}).waitFor();
  await historyButton("Restore this version").click();
  await history.waitFor({state:"detached"});
  assert.equal(await first.textContent(),"After lost acknowledgement");
  await openHistory();
  await historyButton("Save checkpoint").click();
  await history.getByText("Current content").waitFor();
  assert.equal(await history.locator("option").count(),3);
  await historyButton("Close").click();
  await page.context().setOffline(false);
  await synced();
  const restored = (await sync()).changes.find(r => r.id === recovered.id);
  assert.equal(restored.data.entry.folder,recovered.data.entry.folder);
  assert.deepEqual(restored.data.entry.editor,recovered.data.entry.editor);
  console.log("Shared history, offline checkpoint restore and folder preservation passed");
  // Start from a fresh navigation while disconnected. Never cache
  // authenticated responses or silently open a different local feed.
  await page.context().setOffline(true);
  await page.goto(base+"/?capture");
  await page.getByText("Use a device token",{exact:true}).click();
  await page.fill("#token","x".repeat(48));
  await page.click("#login details button.primary");
  await page.getByText(/Connect once/).waitFor();
  assert.equal(await page.locator("#workspace").isVisible(),false);
  await login();
  await page.fill("#thought","Offline cold start");
  await page.keyboard.press("Control+Enter");
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Offline · saved locally" && document.querySelector("#tabs [aria-current]")?.textContent === "Offline cold start");
  await page.goto(base);
  await login();
  await page.waitForSelector("#content .writing");
  assert.equal(await first.textContent(),"Offline cold start");
  const cached = await page.evaluate(async () => {
    const files = [];
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const request of await cache.keys()) files.push(new URL(request.url).pathname);
    }
    return {files,storage:JSON.stringify(localStorage)};
  });
  assert.ok(cached.files.includes("/") && cached.files.includes("/app.js"));
  assert.ok(cached.files.every(path => path === "/" || path === "/logo.svg" || /^\/[a-z-]+\.(js|css)$/.test(path) && !path.includes("backup")));
  assert.ok(!cached.storage.includes(token));
  const attempts = [];
  const mismatch = route => {
    attempts.push(route.request().postDataJSON());
    return route.fulfill({status:409});
  };
  await page.route("**/v3/sync",mismatch);
  await page.context().setOffline(false);
  await page.getByText("Server identity changed",{exact:true}).waitFor();
  assert.ok(attempts.length > 0 && attempts.every(r => r.server === state.server && !r.changes.length));
  await page.unroute("**/v3/sync",mismatch);
  await synced();
  assert.ok((await sync()).changes.some(r => r.data.entry?.editor.blocks[0]?.content[0]?.text === "Offline cold start"));
  if (!await page.locator("#views").isVisible()) await page.click("#toggle");
  await page.click("#account");
  await page.click("#lock");
  await page.waitForSelector("#welcome");
  const revoked = route => route.fulfill({status:401});
  await page.route("**/v3/sync",revoked);
  await page.setInputFiles("#device",{name:"web.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({url:base,token}))});
  await page.getByText("Device token rejected").waitFor();
  await page.unroute("**/v3/sync",revoked);
  await page.context().setOffline(true);
  await page.setInputFiles("#device",{name:"web.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({url:base,token}))});
  await page.getByText(/Connect once/).waitFor();
  assert.equal(await page.locator("#workspace").isVisible(),false);
  await page.context().setOffline(false);
  await login();
  await synced();
  assert.equal(await first.textContent(),"Offline cold start");
  console.log("Offline launch, capture, credential rejection, cache isolation and feed verification passed");

  await page.setViewportSize({width:1280,height:820});
  if (!await page.locator("aside").isVisible()) await page.click("#toggle");
  await folder("Library");
  await synced();
  await action("Library","Add files");
  await page.setInputFiles("#uploads",{name:"bad.md",mimeType:"text/markdown",buffer:Buffer.from([255])});
  await page.click("#importFiles .primary");
  await page.getByText(/UTF-8 Markdown/).waitFor();
  await page.click("#cancelFiles");
  await page.context().setOffline(true);
  const md = Buffer.from("# Field report\r\n- [ ] Collect **samples**\r\n");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=","base64");
  const other = Buffer.from([0,13,10,255,4]);
  let pdf = "%PDF-1.4\n";
  const paint = "0.1 0.7 0.6 rg 50 50 100 100 re f\n";
  const offsets = [];
  for (const body of ["<< /Type /Catalog /Pages 2 0 R >>","<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>",
    "<< /Length "+paint.length+" >>\nstream\n"+paint+"endstream"]) {
    offsets.push(pdf.length);
    pdf += offsets.length+" 0 obj\n"+body+"\nendobj\n";
  }
  const xref = pdf.length;
  pdf += "xref\n0 5\n0000000000 65535 f \n"+offsets.map(n=>String(n).padStart(10,"0")+" 00000 n \n").join("")+
    "trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";
  await action("Library","Add files");
  await page.setInputFiles("#uploads",[
    {name:"pixel.png",mimeType:"image/png",buffer:png},
    {name:"manual.pdf",mimeType:"application/pdf",buffer:Buffer.from(pdf)},
    {name:"data.bin",mimeType:"application/octet-stream",buffer:other},
    {name:"report.md",mimeType:"text/markdown",buffer:md}
  ]);
  await page.click("#importFiles .primary");
  await page.waitForSelector("#importFiles",{state:"hidden"});
  assert.equal(await page.textContent("#path"),"Projects / Library");
  const sourceField = page.getByLabel("Markdown source");
  const edited = md.toString().replaceAll("\r\n","\n").replace("[ ]","[x]");
  await sourceField.fill(edited);
  await page.waitForFunction(() => document.querySelector("#status").textContent.startsWith("Offline"));
  await page.reload();
  await login();
  assert.equal(await sourceField.inputValue(),edited);
  const fileButton = name => page.locator(".file").getByRole("button",{name,exact:true});
  const verifyDownload = async (label,expected) => {
    const wait = page.waitForEvent("download");
    await fileButton(label).click();
    const result = await wait;
    assert.deepEqual(fs.readFileSync(await result.path()),expected);
  };
  await verifyDownload("Download original",md);
  await verifyDownload("Download Markdown",Buffer.from(edited.replaceAll("\n","\r\n")));
  await fileButton("Preview").click();
  assert.equal(await page.textContent(".file article strong"),"samples");
  await fileButton("Convert to note").click();
  assert.equal(await page.inputValue("#title"),"report");
  assert.equal(await page.getByRole("checkbox").isChecked(),true);
  await treeItem("pixel.png").click();
  await page.waitForFunction(() => document.querySelector(".picture img")?.naturalWidth === 1);
  await verifyDownload("Download original",png);
  await treeItem("manual.pdf").click();
  await page.waitForSelector(".file iframe");
  if (process.env.NODEIRA_WEB_SHOTS) {
    await page.waitForTimeout(900);
    await page.screenshot({path:process.env.NODEIRA_WEB_SHOTS+"/file-pdf.png"});
  }
  await verifyDownload("Download original",Buffer.from(pdf));
  await treeItem("data.bin").click();
  await verifyDownload("Download original",other);
  assert.equal((await sync()).changes.filter(c=>c.data.entry?.file).length,0);
  await page.context().setOffline(false);
  await synced();
  const fileFeed = await sync();
  const attachments = fileFeed.changes.filter(c=>c.data.entry?.file);
  assert.equal(attachments.length,4);
  for (const guard of ["server="+fileFeed.server+"&after=9999999","server=11111111-1111-4111-8111-111111111111&after=0"]) {
    const url = base+"/v3/assets/"+attachments[0].id+"?"+guard;
    for (const method of ["GET","PUT"]) {
      const response = await fetch(url,{method,headers:{Authorization:"Bearer "+token}});
      assert.equal(response.status,409);
    }
  }
  // Review actual directory handles, including a skipped relative escape.
  const keepDir = directory+"/Keep", mdDir = directory+"/Markdown";
  fs.mkdirSync(keepDir);
  fs.mkdirSync(mdDir+"/Trips",{recursive:true});
  fs.writeFileSync(mdDir+"/Trips/Route.md","# Route\n- [ ] Windmill\n");
  fs.writeFileSync(mdDir+"/Skip.md","Skipped by choice");
  fs.writeFileSync(keepDir+"/packing.json",JSON.stringify({title:"Packing",isArchived:true,isPinned:true,
    labels:[{name:"Travel"}],createdTimestampUsec:1234567890123,
    listContent:[{text:"Toothbrush",isChecked:true},{text:"Passport",isChecked:false}],
    attachments:[{filePath:"note.ogg",mimetype:"audio/ogg"}]}));
  fs.writeFileSync(keepDir+"/note.ogg","recording");
  fs.writeFileSync(keepDir+"/unsafe.json",JSON.stringify({attachments:[{filePath:"../outside"}]}));
  fs.writeFileSync(keepDir+"/trash.json",JSON.stringify({textContent:"deleted",isTrashed:true}));
  async function reviewFolder(kind,dir) {
    await page.click("#attach");
    await page.locator("#importFiles").getByRole("button",{name:kind,exact:true}).click();
    await page.setInputFiles("#batch input[type=file]",dir);
    await page.locator("#batch [role=status]").filter({hasText:"already imported"}).waitFor();
  }
  const submitBatch = async () => {
    await page.click("#batch .primary");
    await page.waitForSelector("#batch",{state:"detached"});
  };
  await reviewFolder("Markdown",mdDir);
  await page.keyboard.press("Escape");
  assert.equal(await treeItem("Markdown import").count(),0);
  await reviewFolder("Markdown",mdDir);
  await page.getByLabel("Skip.md").uncheck();
  // Inject a failed IndexedDB write during staging and verify no rows leak.
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function(...args) {
      if (this.name === "records") {
        IDBObjectStore.prototype.add = add;
        throw Error("Simulated import failure");
      }
      return add.apply(this,args);
    };
  });
  await page.click("#batch .primary");
  await page.getByText("Simulated import failure").waitFor();
  await page.reload();
  await login();
  assert.equal(await treeItem("Markdown import").count(),0);
  await page.context().setOffline(true);
  await reviewFolder("Markdown",mdDir);
  await page.getByLabel("Skip.md").uncheck();
  await submitBatch();
  assert.equal(await page.textContent("#path"),"Projects / Markdown import / Trips");
  await reviewFolder("Google Keep",keepDir);
  assert.match(await page.textContent("#batch [role=status]"),/1 of 1 selected · 1 attachments · 0 already imported · 2 skipped/);
  await submitBatch();
  assert.equal(await page.textContent("#path"),"Projects / Google Keep import / Archive / Packing");
  await page.reload();
  await login();
  assert.equal(await page.inputValue("#title"),"Packing");
  await reviewFolder("Google Keep",keepDir);
  assert.match(await page.textContent("#batch [role=status]"),/1 already imported/);
  assert.equal(await page.locator("#batch .primary").isDisabled(),true);
  await page.keyboard.press("Escape");
  await page.getByText("Links",{exact:true}).click();
  await page.locator("#inspector").getByText("note.ogg",{exact:true}).click();
  await verifyDownload("Download original",Buffer.from("recording"));
  await page.context().setOffline(false);
  await synced();
  const imported = (await sync()).changes;
  assert.ok(!imported.some(r=>r.data.entry?.editor.title === "Skip"));
  const check = imported.find(r=>r.data.entry?.editor.title === "Packing").data.entry.editor;
  assert.deepEqual(check.properties.tags,["Travel"]);
  assert.equal(check.properties.pinned,true);
  assert.equal(check.blocks[1].props.checked,false);
  console.log("Reviewed Markdown and Keep imports, rollback, duplicate detection and linked media passed");

  const desktop = execFileSync("cargo",["test","--locked","--offline","-p","nodeira-desktop",
    "sync::tests::browser_files","--","--ignored","--exact","--nocapture"],{cwd:"../desktop-rs",encoding:"utf8",
    env:{...process.env,NODEIRA_WEB_FIXTURES:directory}});
  assert.match(desktop,/1 passed/);
  await treeItem("desktop.md").click();
  await verifyDownload("Download original",Buffer.from("From Rust\n"));
  await page.context().setOffline(true);
  await page.reload();
  await login();
  await verifyDownload("Download original",Buffer.from("From Rust\n"));
  await page.context().setOffline(false);
  console.log("Offline file imports, original bytes, Markdown edit, conversion, previews and Rust interoperability passed");

  // Export the synced browser vault without network access. Accept only
  // generated names before unpacking the test artifact into its own directory.
  const path = require("node:path");
  await page.context().setOffline(true);
  async function exportCopy(tab,name) {
    await tab.click("#portable");
    const pending = tab.waitForEvent("download",{timeout:10000});
    await tab.click("#exportVault");
    const file = await pending;
    const tar = path.resolve(directory,name+".tar");
    await file.saveAs(tar);
    await tab.click("#closeSnapshot");
    return tar;
  }
  const archive = await exportCopy(page,"vault");
  const contents = execFileSync("tar",["-tf",archive],{encoding:"utf8"}).trim().split("\n");
  assert.ok(contents.every(name=>/^(vault\.json|manifest\.(sha256|json)|[0-9a-f-]{36}\.(asset|json))$/.test(name)));
  assert.equal(contents.filter(n=>n.endsWith(".asset")).length,6);
  const unpacked = path.resolve(directory,"export");
  fs.mkdirSync(unpacked);
  execFileSync("tar",["-xf",archive,"-C",unpacked]);
  const env = {...process.env,NODEIRA_PROFILE:path.resolve(directory,"offline-rust")};
  for (const key of ["NODEIRA_SYNC_TOKEN","NODEIRA_DEVICE_FILE","NODEIRA_DOWNLOAD_TOKEN"]) delete env[key];
  const runDesktop = (command,dir) => execFileSync("cargo",["run","--offline","--locked","-q","-p","nodeira-desktop","--",command,dir],
    {cwd:"../desktop-rs",encoding:"utf8",env}).trim();
  assert.match(runDesktop("--restore-vault",unpacked),/Restored \d+ pages/);
  const reexport = runDesktop("--export-vault",path.resolve(directory));
  const header = JSON.parse(fs.readFileSync(reexport+"/vault.json"));
  assert.equal(header.name,"Projects");
  const localRequests = [];
  const watch = request => { if (request.url().includes("/v3/")) localRequests.push(request.url()); };
  async function openLocal(tab) {
    await tab.getByText("Offline vault recovery",{exact:true}).click();
    await tab.click("#local");
    await tab.waitForSelector("#workspace");
  }
  await page.reload();
  // The previous synced workspace can poll right up to unload. Watch from
  // the locked screen, before choosing recovery, through every local reload.
  page.on("request",watch);
  await openLocal(page);
  const damaged = fs.readFileSync(archive);
  damaged[515] ^= 1;
  await page.setInputFiles("#tar",{name:"broken.tar",mimeType:"application/x-tar",buffer:damaged});
  await page.getByText(/Checksum mismatch/).waitFor();
  assert.ok(await page.isDisabled("#vault"));
  await page.setInputFiles("#directory",reexport);
  await page.waitForSelector("#restoreVault");
  if (process.env.NODEIRA_WEB_SHOTS) await page.screenshot({path:process.env.NODEIRA_WEB_SHOTS+"/recovery.png"});
  // Fail after records have been staged but before the originals commit.
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function(...args) {
      if (this.name === "assets") {
        IDBObjectStore.prototype.add = add;
        throw Error("Simulated storage failure during restore");
      }
      return add.apply(this,args);
    };
  });
  await page.click("#restoreVault");
  await page.getByText("Simulated storage failure during restore").waitFor();
  assert.ok(await page.isDisabled("#vault"));
  await page.reload();
  await openLocal(page);
  await page.waitForSelector("#snapshot");
  assert.ok(await page.isDisabled("#vault"));
  await page.setInputFiles("#directory",reexport);
  await page.click("#restoreVault");
  await page.waitForSelector("#snapshot",{state:"hidden"});
  await verifyDownload("Download original",Buffer.from("From Rust\n"));
  await treeItem("Milestones").click();
  await fillFirst("Private restored copy");
  await page.waitForFunction(() => document.querySelector("#status").textContent === "Local only · saved");
  await page.reload();
  await page.waitForSelector("#workspace");
  assert.equal(await first.textContent(),"Private restored copy");
  await page.click("#portable");
  await page.setInputFiles("#tar",archive);
  await page.click("#restoreVault");
  await page.getByText(/already exists. Nothing was replaced/).waitFor();
  await page.click("#closeSnapshot");
  assert.equal(await first.textContent(),"Private restored copy");
  await page.context().setOffline(false);
  await exportCopy(page,"edited-local");
  assert.deepEqual(localRequests,[]);
  page.off("request",watch);
  await page.click("#account");
  await page.click("#lock");
  await page.waitForSelector("#welcome");
  await login();
  await treeItem("Milestones").click();
  assert.equal(await first.textContent(),"After lost acknowledgement");
  const clone = await browser.newPage();
  await clone.goto(base);
  await openLocal(clone);
  await clone.setInputFiles("#tar",archive);
  await clone.click("#restoreVault",{timeout:10000});
  await clone.waitForSelector("#snapshot",{state:"hidden"});
  assert.equal(await clone.locator("#vault span").first().textContent(),"Projects");
  await clone.close();
  console.log("Browser archive, Rust restore and re-export, offline isolation, corruption and duplicate checks passed");

  // Model the first browser release with an unacknowledged version-1 draft.
  const old = await browser.newPage();
  await old.goto(base);
  await old.evaluate(feed => new Promise((resolve,reject) => {
    const request = indexedDB.open("nodeira-v3-" + feed.server,1);
    request.onupgradeneeded = () => request.result.createObjectStore("records");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const tx = request.result.transaction("records","readwrite");
      const records = tx.objectStore("records");
      for (const row of feed.changes) {
        if (row.data.entry?.editor.title === "Milestones") {
          row.data.entry.editor.title = "Queued before upgrade";
          row.dirty = true;
        }
        records.put(row,row.id);
      }
      records.put({cursor:feed.changes.at(-1).rev},"cursor");
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onabort = () => reject(tx.error);
    };
  }),await sync());
  await old.setInputFiles("#device",{name:"browser.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({url:base,token}))});
  await old.waitForSelector("#workspace");
  await old.waitForFunction(() => document.querySelector("#status").textContent === "Synced");
  assert.equal((await sync()).changes.find(r => r.id === restored.id).data.entry.editor.title,"Queued before upgrade");
  await old.close();
  console.log("Browser database upgrade retained the pending draft and cursor");
  assert.deepEqual(errors,[]);
  console.log("Browser backup, vault, block split/join, sync, offline conflict and Trash passed");
}

(async () => {
  const browser = await chromium.launch({headless:true,channel:"chromium"});
  try { await exercise(browser); } finally { await browser.close(); }
})().catch(error => {console.error(error);process.exitCode=1;});
