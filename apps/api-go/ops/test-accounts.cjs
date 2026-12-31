// Chromium treats the isolated loopback origin as a secure context for offline use.
const {chromium}=require("playwright");
const assert=require("node:assert/strict");
const url=process.argv[2];
async function exercise(browser) {
  assert.match(url,/^http:\/\/127\.0\.0\.1:\d+$/);
  const context=await browser.newContext();
  let page=await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror",error=>console.error(error.message));
  await page.goto(url);
  assert.equal(await page.locator("header a[href='/backups']").count(),0);
  await page.waitForFunction(()=>document.querySelector("#login img[src='/logo.svg']")?.naturalWidth>0);
  await page.fill("#username","test");
  await page.fill("#password","example-only-long-password");
  await page.check("#remember");
  await page.click("#accountLogin button");
  await page.waitForSelector("#workspace");
  assert.equal(await page.locator("#vault span").textContent(),"Personal");
  assert.equal(await page.locator("header #lock").count(),0);
  const photo={name:"profile.png",mimeType:"image/png",buffer:await page.locator("#account").screenshot()};
  const upload=()=>page.locator(".avatarSettings input").setInputFiles(photo);
  await page.click("#account");
  await upload();
  await page.waitForFunction(()=>document.querySelector("#account img")?.naturalWidth===256);
  await page.reload();
  await page.waitForSelector("#account img");
  await page.click("#account");
  await page.locator(".avatarSettings").getByText("Remove").click();
  await page.waitForSelector("#account img",{state:"detached"});
  await upload();
  await page.waitForSelector("#account img");
  await page.click("#sessions .backToNotes");
  await page.click("#new");
  const firstURL=page.url();
  assert.match(firstURL, /\/#\/note\/[0-9a-f-]{36}$/);
  await page.fill("#title","A synced note");
  assert.equal(page.url(),firstURL);
  await page.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
  await page.waitForFunction(()=>document.querySelector("#availability").textContent.includes("Offline ready"));
  await context.setOffline(true);
  await page.reload();
  await page.waitForSelector("#workspace");
  await page.click("#new");
  await page.fill("#title","Written offline");
  await page.waitForFunction(()=>!document.querySelector("#status").textContent.includes("Saving"));
  await context.setOffline(false);
  await page.evaluate(()=>window.dispatchEvent(new Event("online")));
  await page.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
  const secondURL=page.url();
  assert.notEqual(firstURL,secondURL);
  const link=page.locator("#tree a").filter({hasText:"A synced note"});
  assert.equal(await link.evaluate(a=>a.href),firstURL);
  const checkTitle=(tab,value)=>tab.waitForFunction(value=>document.querySelector("#title")?.value===value,value);
  for (const options of [{button:"middle"},{modifiers:["Control"]}]) {
    const [opened]=await Promise.all([context.waitForEvent("page",{timeout:5000}),link.click(options)]);
    await checkTitle(opened,"A synced note");
    assert.equal(opened.url(),firstURL);
    assert.equal(page.url(),secondURL);
    assert.equal(await page.inputValue("#title"),"Written offline");
    await opened.close();
  }
  await link.click();
  assert.equal(page.url(),firstURL);
  assert.equal(context.pages().length,1);
  await page.goBack();
  await checkTitle(page,"Written offline");
  await page.goForward();
  await checkTitle(page,"A synced note");
  await page.goBack();
  await checkTitle(page,"Written offline");
  // Open a copied link in a fresh profile. Sign-in must resume the
  // target even when this user last selected another note.
  const fresh=await browser.newPage();
  await fresh.goto(firstURL);
  await fresh.fill("#username","test");
  await fresh.fill("#password","example-only-long-password");
  await fresh.click("#accountLogin button");
  await checkTitle(fresh,"A synced note");
  await fresh.click("#addVault");
  await fresh.fill("#name","Separate vault");
  await fresh.click("#nameDialog .primary");
  await fresh.click("#new");
  await fresh.fill("#title","Different vault note");
  const crossURL=fresh.url();
  await fresh.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
  await fresh.goto(firstURL);
  await checkTitle(fresh,"A synced note");
  assert.equal(await fresh.textContent("#vault span"),"Personal");
  await fresh.goBack();
  await checkTitle(fresh,"Different vault note");
  assert.equal(fresh.url(),crossURL);
  await fresh.goto(url+"/#/note/00000000-0000-0000-0000-000000000000");
  await fresh.waitForSelector("#content :text('This note is unavailable')");
  assert.equal(await fresh.locator("#title").count(),0);
  await fresh.close();
  await context.setOffline(true);
  const offline=await context.newPage();
  await offline.goto(firstURL);
  await checkTitle(offline,"A synced note");
  await offline.close();
  await context.setOffline(false);
  // Keep the existing fixture focused on the second note in a new tab.
  await link.click();
  await page.goBack();
  await checkTitle(page,"Written offline");
  // Let a peer deliberately miss a notification to exercise a stale
  // editor deterministically, without relying on sub-millisecond timing.
  const peer=await context.newPage();
  peer.setDefaultTimeout(10000);
  await peer.addInitScript(()=>{
    const Native=BroadcastChannel;
    window.BroadcastChannel=class extends Native {
      constructor(name) {
        super(name);
        if (name.startsWith("nodeira-replica/")) this.addEventListener("message",event=>{
          if (window.delayRefresh) event.stopImmediatePropagation();
        });
      }
    };
  });
  await peer.goto(url);
  const title=(tab,value)=>tab.waitForFunction(value=>document.querySelector("#title")?.value===value,value);
  const synced=tab=>tab.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
  await title(peer,"Written offline");
  await peer.fill("#title","First live edit");
  await title(page,"First live edit");
  await page.fill("#title","Written offline");
  await title(peer,"Written offline");
  await synced(page);
  await context.setOffline(true);
  await peer.evaluate(()=>window.delayRefresh=true);
  await page.fill("#title","First offline draft");
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("saved locally"));
  await peer.fill("#title","Second offline draft");
  await peer.evaluate(()=>window.delayRefresh=false);
  for (const tab of [page,peer]) {
    await tab.waitForSelector("#comparison");
    const comparison=await tab.innerText("#comparison");
    assert.match(comparison,/First offline draft/);
    assert.match(comparison,/Second offline draft/);
  }
  await peer.getByText("Use other",{exact:true}).click();
  await title(page,"Second offline draft");
  await title(peer,"Second offline draft");
  await peer.click("#new");
  await peer.fill("#title","Independent note");
  await page.waitForSelector("#tree :text('Independent note')");
  assert.equal(await page.inputValue("#title"),"Second offline draft");
  await page.fill("#title","Written offline");
  await peer.waitForSelector("#tree :text('Written offline')");
  await context.setOffline(false);
  await synced(page);
  await synced(peer);
  // One tab owns a stalled upload. Kill it after a newer edit is
  // durable, then verify the survivor drains the uncertain write.
  let notify;
  const uploading=new Promise(resolve=>{notify=resolve;});
  let uploads=0;
  const hold=async route=>{
    if (!route.request().postDataJSON().changes.length) return route.continue();
    uploads++;
    notify(route.request().frame().page());
  };
  await context.route("**/v3/sync",hold);
  await peer.fill("#title","Unacknowledged");
  const leader=await uploading;
  const survivor=leader===peer?page:peer;
  await survivor.waitForSelector("#tree :text('Unacknowledged')");
  await peer.fill("#title","Independent note");
  await page.waitForSelector("#tree :text('Independent note')");
  await page.waitForTimeout(850);
  assert.equal(uploads,1);
  await context.unroute("**/v3/sync",hold);
  await leader.close();
  page=survivor;
  await synced(page);
  await page.click("#new");
  await page.fill("#title","After peer closed");
  await synced(page);
  const auth=await context.request.post(url+"/v3/auth/native",{data:{username:"test",password:"example-only-long-password",device:"Desktop"}});
  assert.equal(auth.status(),200);
  const {token}=await auth.json();
  const sync=()=>context.request.post(url+"/v3/sync",{headers:{Authorization:"Bearer "+token},data:{server:"",after:0,changes:[]}});
  const response=await sync();
  assert.equal(response.status(),200);
  const feed=await response.text();
  for (const name of ["Written offline","Independent note","After peer closed"]) assert.ok(feed.includes(name));

  await page.click("#account");
  await page.locator("#devices .row").filter({hasText:"Desktop"}).getByText("Revoke").click();
  await page.waitForFunction(()=>!document.querySelector("#devices").textContent.includes("Desktop"));
  assert.equal((await sync()).status(),401);
  assert.equal(await page.textContent("#signedInAs"),"Signed in as test");
  assert.equal(await page.locator("#sessions a[href='/backups'],#authorizeDevice,#showQR").count(),0);
  const exported=page.waitForEvent("download");
  await page.click("#exportAccount");
  const archive=await exported;
  assert.equal(archive.suggestedFilename(),"nodeira-account.zip");
  assert.equal(await archive.failure(),null);
  const other=await context.newPage();
  await other.goto(url);
  await other.waitForSelector("#workspace");
  await page.click("#switchAccount");
  await other.waitForSelector("#username");
  assert.equal(await other.isVisible("#workspace"),false);
  await other.close();
  await page.waitForSelector("#username");
  await page.fill("#username","second");
  await page.fill("#password","example-only-long-password");
  await page.click("#accountLogin button");
  await page.waitForSelector("#workspace");
  assert.doesNotMatch(await page.innerText("#workspace"),/Written offline/);
  await page.click("#account");
  await page.waitForSelector("#signedInAs:text('Signed in as second')");
  assert.equal(await page.locator("#account img").count(),0);
  await page.click("#sessions .backToNotes");
  const transient=await context.newPage();
  await transient.goto(url);
  await transient.waitForSelector("#workspace");
  assert.equal(await transient.evaluate(()=>localStorage.getItem("nodeira-browser-session")),null);
  await page.click("#account");
  await page.click("#lock");
  await transient.waitForSelector("#username");
  await page.waitForSelector("#username");
  assert.equal(await page.evaluate(()=>localStorage.getItem("nodeira-browser-session")),null);
}
(async()=>{
  const browser=await chromium.launch({channel:"chromium",args:["--disable-dev-shm-usage"]});
  try { await exercise(browser); } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
