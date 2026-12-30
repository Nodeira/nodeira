// Serve the embedded UI under three build identities on one loopback origin.
// Simulate the exclusive writer in the legacy shell and a broken install.
const {chromium} = require("playwright");
const http = require("node:http");
const assert = require("node:assert/strict");
const upstream = "http://127.0.0.1:"+Number(process.env.NODEIRA_LOCAL_PORT);
const token = process.env.NODEIRA_SYNC_TOKEN;
let release = "previous", disconnected = false, sentMismatch = false;
const proxy = http.createServer(async(req,res)=>{
  try {
    if (req.method==="POST" && req.url==="/v3/sync") {
      if (disconnected) return res.destroy();
      const request = http.request(upstream+req.url,{method:"POST",headers:req.headers},response=>{
        res.writeHead(response.statusCode,response.headers);
        response.pipe(res);
      });
      request.on("error",()=>res.destroy());
      return req.pipe(request);
    }
    if (req.method!=="GET" || !/^\/(?:update|logo\.svg|[a-z-]+\.(?:css|js))?$/.test(req.url))
      return res.writeHead(404).end();
    const mode = release;
    const response = await fetch(upstream+req.url);
    for (const key of ["content-type","content-security-policy","x-nodeira-build"])
      if (response.headers.has(key)) res.setHeader(key,response.headers.get(key));
    let body = await response.text();
    if (mode!=="current") {
      if (req.url==="/worker.js") body = body.replace(/^const build = "[a-f0-9]+"/,'const build = "'+mode+'"');
      if (mode==="broken" && req.url==="/app.css") sentMismatch = true;
      else if (response.headers.has("x-nodeira-build")) res.setHeader("x-nodeira-build",mode);
      if (req.url==="/app.js") body = body.replace('mode:"shared"','mode:"exclusive"');
      if (req.url==="/") body += "<!-- "+mode+" -->";
    }
    res.writeHead(response.status).end(body);
  } catch { res.destroy(); }
});
async function exercise(browser) {
  const title = "Queued through update "+require("node:crypto").randomUUID();
  const base = "http://127.0.0.1:"+proxy.address().port;
  const context = await browser.newContext();
  context.setDefaultTimeout(12000);
  let page = await context.newPage();
  const login = async()=>{
    await page.setInputFiles("#device",{name:"test.json",mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({url:base,token}))});
    await page.waitForSelector("#workspace");
  };
  const synced = ()=>page.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
  const build = ()=>page.evaluate(async()=>(await fetch("/")).headers.get("x-nodeira-build"));
  const update = ()=>page.evaluate(async()=>{
    const registration = await navigator.serviceWorker.ready;
    const state = new Promise((resolve,reject)=>{
      const timeout = setTimeout(()=>reject(Error("Worker installation stalled")),15000);
      registration.addEventListener("updatefound",()=>{
        const worker = registration.installing;
        function check() {
          if (worker.state==="installing") return;
          clearTimeout(timeout);
          resolve(worker.state);
        }
        worker.addEventListener("statechange",check);
        check();
      },{once:true});
    });
    await registration.update();
    return state;
  });
  await page.goto(base);
  await page.getByText(/Offline ready/).waitFor();
  // This initial, uncontrolled tab can observe the actual activation event.
  const observer = page;
  assert.ok(await observer.evaluate(()=>!navigator.serviceWorker.controller));
  page = await context.newPage();
  await page.goto(base);
  assert.equal(await build(),"previous");
  await login();
  await page.click("#addVault");
  await page.fill("#name","Upgrade "+title.slice(-12));
  await page.click("#nameDialog .primary");
  await page.click("#new");
  await page.fill("#title","Before update");
  await synced();
  disconnected = true;
  await page.fill("#title",title);
  await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("Offline"));
  release = "broken";
  assert.equal(await update(),"redundant");
  assert.equal(await page.evaluate(()=>caches.has("nodeira-shell-broken")),false);
  assert.equal(await build(),"previous");
  assert.ok(sentMismatch);
  assert.ok(await page.isHidden("#update"));
  release = "current";
  const editor = page;
  page = await context.newPage();
  await page.goto(base+"/update");
  await page.waitForURL(base+"/");
  const current = (await fetch(upstream+"/")).headers.get("x-nodeira-build");
  assert.equal(await build(),current);
  await editor.waitForSelector("#update");
  assert.equal(await editor.inputValue("#title"),title);
  await editor.click("#update button");
  assert.ok(await editor.isHidden("#update"));
  assert.deepEqual(await page.evaluate(async()=>(await caches.keys()).filter(k=>k.startsWith("nodeira-shell-"))),
    ["nodeira-shell-"+current]);
  await context.setOffline(true);
  const opening = login();
  await page.waitForSelector("#problem:text('older version')");
  // Refresh only the legacy writer. The waiting tab resumes on its own.
  await editor.reload();
  await opening;
  await page.waitForSelector("#title");
  assert.equal(await page.inputValue("#title"),title);
  await editor.setInputFiles("#device",{name:"test.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({url:base,token}))});
  await editor.waitForSelector("#title");
  assert.equal(await editor.inputValue("#title"),title);
  disconnected = false;
  await context.setOffline(false);
  await synced();
  const feed = await fetch(upstream+"/v3/sync",{method:"POST",headers:{Authorization:"Bearer "+token},
    body:JSON.stringify({server:"",after:0,changes:[]})});
  assert.equal(feed.status,200);
  const rows = (await feed.json()).changes;
  assert.equal(rows.filter(r=>r.data.entry?.editor?.title===title).length,1);
  console.log("Incomplete UI rejection, in-place upgrade, concurrent offline tabs and queued edit replay passed");
}
(async()=>{
  await new Promise(resolve=>proxy.listen(0,"127.0.0.1",resolve));
  const browser = await chromium.launch({headless:true,channel:"chromium"});
  try { await exercise(browser); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>proxy.close());
