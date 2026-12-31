// Invoked only on an isolated loopback server by the Compose rehearsal.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const base = "http://127.0.0.1:"+Number(process.env.NODEIRA_LOCAL_PORT);
const token = process.env.NODEIRA_SYNC_TOKEN;
async function feed(batch = {server:"",after:0,changes:[]}) {
  const response = await fetch(base+"/v3/sync",{method:"POST",headers:{Authorization:"Bearer "+token},
    body:JSON.stringify(batch)});
  assert.equal(response.status,200);
  return response.json();
}

async function exercise(browser) {
  const page = await browser.newPage({timezoneId:"America/New_York",viewport:{width:1300,height:840}});
  page.setDefaultTimeout(8000);
  await page.clock.setFixedTime(new Date("2024-03-01T02:00:00Z"));
  const errors = [];
  page.on("pageerror",e=>{errors.push(e.message);console.error(e.message);});
  const btn = name=>page.getByRole("button",{name,exact:true});
  const field = name=>page.getByLabel(name,{exact:true});
  const synced = async ()=>{try {await page.waitForFunction(()=>document.querySelector("#status").textContent==="Synced",null,{timeout:14000});} catch(error){console.error(await page.textContent("#status"));throw error;}};
  page.on("response",r=>{if (r.status()>=400) console.log(r.status(),new URL(r.url()).pathname);});
  const capture = async name=>{
    if (process.env.NODEIRA_WEB_SHOTS) await page.screenshot({path:process.env.NODEIRA_WEB_SHOTS+"/"+name+".png"});
  };
  const login = async ()=>{
    await page.setInputFiles("#device",{name:"test.json",mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({url:base,token}))});
    await page.waitForSelector("#workspace");
  };
  await page.goto(base);
  await page.getByText(/Offline ready/).waitFor();
  await login();
  await page.click("#addVault");
  await page.fill("#name","Plugin vault");
  await page.click("#nameDialog .primary");
  await synced();
  await btn("Journal").click();
  await btn("Today").click();
  await field("Mood").selectOption("great");
  await field("Listening to").fill("Birdsong");
  await page.fill("#content .writing","Morning walk");
  assert.equal(await page.inputValue("#title"),"Journal · 2024-02-29");
  await btn("Settings").click();
  await field("Mood 1").fill("Excellent");
  await btn("Add mood").click();
  await field("Mood 7").fill("Rested");
  await btn("Add field").click();
  await field("Field 1").fill("Energy");
  await field("Field type 1").selectOption("choice");
  await field("Choices 1").fill("Low\nHigh");
  await btn("Add field").click();
  await field("Field 2").fill("Outside");
  await field("Field type 2").selectOption("checkbox");
  await btn("Save settings").click();
  await field("Energy").selectOption("high");
  await field("Outside").check();
  assert.equal(await field("Mood").inputValue(),"great");
  await synced();
  await capture("journal-form");
  await btn("Journal").click();
  await btn("Add 2024-02-27").click();
  await field("Mood").selectOption({label:"Rested"});
  await field("Energy").selectOption("low");
  await page.fill("#title","Earlier day");
  await synced();
  await btn("Journal").click();
  await btn("Journal stats").click();
  await btn("Excellent · 1").click();
  assert.equal(await page.locator(".match").getAttribute("data-day"),"2024-02-29");
  await field("Chart field").selectOption({label:"Energy"});
  await btn("Low · 1").click();
  assert.equal(await page.locator(".match").getAttribute("data-day"),"2024-02-27");
  await capture("journal-stats");
  await btn("Open 2024-02-27").click();
  assert.equal(await page.inputValue("#title"),"Earlier day");
  await btn("Plugins").click();
  await btn("Install Habit Tracker").click();
  await btn("Habit Tracker").click();
  await btn("Today").click();
  await field("Walk").check();
  await btn("Settings").click();
  await field("Habit 1").fill("Hike");
  await btn("Add habit").click();
  await field("Habit 5").fill("Read");
  await btn("Save settings").click();
  await page.getByText(/Duplicate name/).waitFor();
  await field("Habit 5").fill("Meditate");
  await btn("Save settings").click();
  assert.equal(await field("Hike").isChecked(),true);
  await field("Meditate").check();
  await synced();
  await page.context().setOffline(true);
  await btn("2024-02-28").click();
  await field("Hike").check();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("Offline"));
  await page.reload();
  await login();
  await btn("Habit Tracker").click();
  await btn("Today").click();
  assert.equal(await page.locator('progress[aria-label="Hike count"]').getAttribute("value"),"2");
  assert.equal(await page.locator(".reports tbody tr").count(),7);
  await capture("habits");
  await btn("Settings").click();
  await page.locator(".setting").first().getByText("Remove").click();
  await btn("Save settings").click();
  assert.equal(await field("Hike").count(),0);
  await btn("Settings").click();
  await page.locator(".setting").first().getByText("Restore").click();
  await btn("Save settings").click();
  assert.equal(await field("Hike").isChecked(),true);
  await page.context().setOffline(false);
  await synced();
  await btn("Plugins").click();
  await btn("Disable Habit Tracker").click();
  assert.equal(await field("Hike").count(),0);
  await btn("Plugins").click();
  await btn("Enable Habit Tracker").click();
  assert.equal(await field("Hike").isChecked(),true);
  await btn("Plugins").click();
  const manifest = JSON.parse(fs.readFileSync("../../packages/plugin-spec/examples/reading.json","utf8"));
  await field("Plugin manifest").setInputFiles({name:"bad.json",mimeType:"application/json",
    buffer:Buffer.from(JSON.stringify({...manifest,script:"untrusted"}))});
  await page.getByText(/Unsupported plugin/).waitFor();
  const drop=page.locator(".manifestDrop");
  const transfer=await page.evaluateHandle(value=>{
    const files=new DataTransfer();
    files.items.add(new File([JSON.stringify(value)],"reading.json",{type:"application/json"}));
    return files;
  },manifest);
  await drop.dispatchEvent("dragover",{dataTransfer:transfer});
  await page.waitForSelector(".manifestDrop.dragging");
  await drop.dispatchEvent("drop",{dataTransfer:transfer});
  await btn("Reading log").click();
  await btn("New Reading log").click();
  await field("Author").fill("A. Reader");
  await field("Status").selectOption("finished");
  assert.equal(await page.locator("#content .writing .block").count(),3);
  await synced();
  const snapshot = await feed();
  const owner = snapshot.changes.find(r=>r.data.name==="Plugin vault");
  const notes = snapshot.changes.filter(r=>r.data.vault===owner.id && r.data.entry);
  assert.equal(notes.length,5);
  assert.equal(Object.keys(owner.data.pagePlugins).length,3);
  assert.equal(owner.data.pluginSettings["nodeira-journal"].moods.great.label,"Excellent");
  await page.setViewportSize({width:390,height:844});
  await page.click("#toggle");
  await page.click("#toggle");
  await btn("Journal").click();
  await btn("Today").click();
  await field("Energy").waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await capture("journal-narrow");
  const path = require("node:path").resolve(process.argv[2],"plugin-feed.json");
  fs.writeFileSync(path,JSON.stringify(snapshot),{mode:0o600});
  execFileSync("bash",["gradlew","--offline","--no-daemon","--max-workers=1",
    "-Pkotlin.compiler.execution.strategy=in-process",":notes:testDebugUnitTest","--tests","*.BrowserPluginTest","--rerun"],
    {cwd:"../mobile",env:{...process.env,NODEIRA_BROWSER_FEED:path},stdio:"inherit"});
  const batch = JSON.parse(fs.readFileSync(path+".batch","utf8"));
  assert.equal(batch.changes.length,1);
  await feed(batch);
  const output = execFileSync("cargo",["test","--locked","--offline","-p","nodeira-desktop",
    "sync::tests::browser_plugins","--","--ignored","--exact","--nocapture"],{cwd:"../desktop-rs",encoding:"utf8"});
  assert.match(output,/1 passed/);
  await page.waitForFunction(()=>document.querySelector('[aria-label="Listening to"]')?.value==="Desktop change");
  assert.equal(await field("Energy").inputValue(),"high");
  assert.deepEqual(errors,[]);
  console.log("Plugin settings, stats, reports, backfill, offline editing, toggles and manifest validation passed");
}

(async()=>{
  const browser = await chromium.launch({headless:true,channel:"chromium"});
  try { await exercise(browser); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
