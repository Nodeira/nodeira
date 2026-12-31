// Run only from TestBrowserPrivateHTTPS. The CONNECT tunnel transports raw
// TLS to loopback. Chromium validates the IP and certificate chain itself.
const {chromium} = require("playwright");
const {execFileSync} = require("node:child_process");
const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const [home,phase,socket,fingerprint] = process.argv.slice(2);
const device = path.join(home,phase+".json");
const {url,ca,token} = JSON.parse(fs.readFileSync(device));
assert.equal(url,"https://100.97.88.55:8443");
assert.match(socket,/^127\.0\.0\.1:\d+$/);
const proxy = http.createServer((req,res)=>res.writeHead(403).end());
proxy.on("connect",(req,client,head)=>{
  if (req.url!==new URL(url).host) return client.destroy();
  const remote = net.connect(Number(socket.split(":")[1]),"127.0.0.1",()=>{
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    remote.write(head);
    remote.pipe(client).pipe(remote);
  });
  client.on("error",()=>remote.destroy());
  remote.on("error",()=>client.destroy());
  client.on("close",()=>remote.destroy());
  remote.on("close",()=>client.destroy());
});

async function exercise() {
  await new Promise(resolve=>proxy.listen(0,"127.0.0.1",resolve));
  const env = {...process.env,HOME:home,XDG_CONFIG_HOME:path.join(home,".config"),XDG_DATA_HOME:path.join(home,".local/share"),XDG_CACHE_HOME:path.join(home,".cache")};
  const launch = profile=>chromium.launchPersistentContext(path.join(home,profile),{
    channel:"chromium",headless:true,env,proxy:{server:"http://127.0.0.1:"+proxy.address().port}
  });
  const nss = path.join(home,".pki/nssdb");
  const cert = (...args)=>execFileSync("certutil",["-d","sql:"+nss,...args],{env});
  if (phase==="initial") {
    fs.mkdirSync(nss,{recursive:true});
    cert("-N","--empty-password");
  }
  // A fresh profile has no service worker that could answer this navigation.
  const probe = await launch("probe-"+phase);
  try {
    await assert.rejects(probe.pages()[0].goto(url),/ERR_CERT_AUTHORITY_INVALID/);
  } finally { await probe.close(); }
  if (phase==="rotated") cert("-D","-n","initial");
  const file = path.join(home,phase+".pem");
  const extract = pin=>execFileSync("python3",["ops/browser-ca.py",device,pin,file],{stdio:"pipe"});
  assert.throws(()=>extract("0".repeat(64)),/CA fingerprint differs/);
  assert.ok(!fs.existsSync(file));
  extract(fingerprint);
  assert.throws(()=>extract(fingerprint),/File exists/);
  assert.equal(fs.readFileSync(file,"utf8"),ca);
  cert("-A","-t","C,,","-n",phase,"-i",file);
  const browser = await launch("workspace");
  try {
    browser.setDefaultTimeout(12000);
    const page = browser.pages()[0];
    const response = await page.goto(url+"/backups");
    const details = await response.securityDetails();
    assert.equal(details.protocol,"TLS 1.3");
    assert.equal(details.issuer,"Nodeira private CA");
    await page.fill("#token",token);
    await page.click("button");
    await page.waitForSelector("[role=alert]");
    await page.fill("#token",process.env.NODEIRA_TEST_BACKUP);
    const [download] = await Promise.all([page.waitForEvent("download"),page.click("button")]);
    assert.deepEqual(fs.readFileSync(await download.path()),fs.readFileSync(path.join(home,"fixture.tar")));
    await page.goto(url);
    await page.getByText(/Offline ready/).waitFor();
    const synced = ()=>page.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
    if (phase==="rotated") {
      await page.setInputFiles("#device",path.join(home,"initial.json"));
      await page.getByText("Device token rejected",{exact:true}).waitFor();
      assert.ok(await page.isHidden("#workspace"));
    }
    await page.setInputFiles("#device",device);
    await page.waitForSelector("#workspace");
    if (phase==="initial") {
      await page.click("#addVault");
      await page.fill("#name","Private HTTPS");
      await page.click("#nameDialog .primary");
      await page.click("#new");
      await page.fill("#title","Before rotation");
      await synced();
      await browser.setOffline(true);
      await page.fill("#title","Across rotation");
      await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("Offline"));
    } else {
      await synced();
      assert.equal(await page.inputValue("#title"),"Across rotation");
    }
    console.log(phase,"private HTTPS trust, credential and owner download checks passed");
  } finally { await browser.close(); }
}
exercise().catch(error=>{console.error(error);process.exitCode=1;}).finally(()=>proxy.close());
