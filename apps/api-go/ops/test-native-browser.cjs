// Called by test-native-browser.sh inside a disposable Xvfb and D-Bus session.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync,spawn} = require("node:child_process");
const {setTimeout:wait} = require("node:timers/promises");
const {chromium} = require("playwright");
const home = process.argv[2];
assert.ok(home && home===process.env.HOME && home===process.env.XDG_RUNTIME_DIR);
const base = "http://127.0.0.1:"+Number(process.env.NODEIRA_LOCAL_PORT);
const x = (...args)=>execFileSync("xdotool",args,{encoding:"utf8",timeout:4000}).trim();
const key = chord=>x("key","--clearmodifiers",chord);
async function until(read,match,description) {
  const deadline = Date.now()+8000;
  let value;
  do {
    await wait(100);
    value = read();
    if (match(value)) return;
  } while (Date.now()<deadline);
  assert.fail(description+" · last result "+JSON.stringify(value));
}
const focus = (role,name,alert="")=>until(
  ()=>JSON.parse(execFileSync("/usr/bin/python3",["ops/browser-focus.py"],{timeout:5000})),
  items=>items.some(([r,n,a])=>r===role && n===name && a===alert),role+" "+name);

const desktopFocus = (name,selection="")=>until(
  ()=>JSON.parse(execFileSync("/usr/bin/python3",["ops/browser-focus.py","--desktop"],{timeout:5000})),
  items=>items.some(([role,label])=>role==="entry" && label===name)
    && (!selection || items.some(([role,label])=>role==="status bar" && label.startsWith(selection))),
  "Rust focus "+name+" "+selection);

async function desktopClipboard(page) {
  const browserWindow = x("getactivewindow");
  key("ctrl+a");
  await page.keyboard.insertText("Cross-client 🌿");
  key("Return");
  x("type","Second block");
  key("ctrl+a");
  key("ctrl+b");
  await page.locator(".runs .bold").nth(1).waitFor();
  key("ctrl+c");
  const profile = path.join(home,"desktop");
  const env = {...process.env,NODEIRA_PROFILE:profile,WINIT_UNIX_BACKEND:"x11",LIBGL_ALWAYS_SOFTWARE:"1"};
  for (const name of Object.keys(env)) if (name.startsWith("NODEIRA_") && name!=="NODEIRA_PROFILE") delete env[name];
  const binary = process.env.NODEIRA_TEST_BINARY || "../desktop-rs/target/debug/nodeira-desktop";
  fs.accessSync(binary,fs.constants.X_OK);
  const desktop = spawn(binary,["--capture"],{env,stdio:"inherit"});
  try {
    await until(()=>x("getactivewindow","getwindowpid"),pid=>Number(pid)===desktop.pid,"Desktop capture focus");
    await desktopFocus("Quick capture");
    key("slash");
    await desktopFocus("Quick capture","Paragraph, 1 of ");
    key("Down");
    await desktopFocus("Quick capture","Heading 1, 2 of ");
    key("Escape");
    await desktopFocus("Quick capture");
    const read = ()=>JSON.parse(execFileSync("python3",["-c",`
import json,sqlite3,sys
db=sqlite3.connect("file:"+sys.argv[1]+"/workspace.sqlite3?mode=ro",uri=True)
print(json.dumps(["".join(run["text"] for run in block["content"])
    for (body,) in db.execute("SELECT body FROM local_pages")
    for block in json.loads(body)["editor"]["blocks"]]))
`,profile],{encoding:"utf8",timeout:3000}));
    key("ctrl+v");
    const pasted = ["Cross-client 🌿","Second block"];
    await until(read,v=>JSON.stringify(v)===JSON.stringify(pasted),"Desktop saved clipboard text");
    await desktopFocus("Note body");
    for (const [shortcut,name] of [
      ["ctrl+f","Search notes"],["ctrl+k","Command palette"],["ctrl+p","Switch page"],["ctrl+shift+p","Command palette"],
      ["ctrl+n","New page"],["ctrl+shift+n","Quick capture"]
    ]) {
      key(shortcut);
      await desktopFocus(name);
      if (name==="Command palette") {
        key("Down");
        await desktopFocus(name,"New page, 2 of ");
      }
      key("Escape");
      await desktopFocus("Note body");
    }
    console.log("Rust AT-SPI focus, command selection and editor resumption passed");
    key("ctrl+z");
    await until(read,v=>v.join("")==="","Undo paste");
    key("ctrl+y");
    await until(read,v=>JSON.stringify(v)===JSON.stringify(pasted),"Redo paste");
    x("type"," edited");
    await until(read,v=>v[1]==="Second block edited","Desktop edit");
    key("ctrl+a");
    key("ctrl+c");
    await wait(200);
    x("windowactivate","--sync",browserWindow);
    await focus("entry","Note body");
    key("ctrl+a");
    key("ctrl+v");
    await page.getByText("Second block edited",{exact:true}).first().waitFor();
    assert.deepEqual(await page.locator(".writing .runs").allTextContents(),[pasted[0],"Second block edited"]);
    assert.equal(await page.locator(".writing .bold").count(),0);
    console.log("X11 Chromium to Rust clipboard, persistent paste, undo, redo and return paste passed");
  } finally {
    desktop.kill();
  }
}

async function exercise(browser) {
  const page = browser.pages()[0];
  page.setDefaultTimeout(8000);
  const file = path.join(home,"Documents","write-test.md");
  fs.mkdirSync(path.dirname(file),{recursive:true});
  const original = "\ufeff# Original\r\n";
  fs.writeFileSync(file,original,{flag:"wx"});
  const read = ()=>fs.readFileSync(file,"utf8");
  await page.goto(base);
  await page.getByText(/Offline ready/).waitFor();
  // Protocol clicks can leave the real keyboard focus in the address bar.
  const [left,top] = await page.locator("#standalone").evaluate(el=>{
    const r = el.getBoundingClientRect();
    return [screenX+r.left+r.width/2,screenY+outerHeight-innerHeight+r.top+r.height/2].map(Math.round);
  });
  x("mousemove",String(left),String(top),"click","1");
  await focus("button","Open original");
  async function picker() {
    key("Return");
    await until(()=>x("getactivewindow","getwindowname"),name=>/Select a file|Open File/i.test(name),"Native picker");
    await wait(600);
  }
  await picker();
  // Some Linux sessions fall back to Chromium's GTK chooser when the
  // desktop portal exits. Cancel that second window as well.
  const first = x("getactivewindow");
  key("Escape");
  await wait(600);
  if (x("getactivewindow")!==first && /Select a file|Open File/i.test(x("getactivewindow","getwindowname")))
    key("Escape");
  await focus("button","Open original");
  await picker();
  const chooser = x("getactivewindow");
  const inspectChooser = ()=>JSON.parse(execFileSync("/usr/bin/python3",["ops/browser-focus.py","--chooser"],{encoding:"utf8",timeout:5000}));
  try {
    // GTK opens the location field on slash, including in Recent Files.
    key("slash");
    await wait(600);
    execFileSync("xclip",["-selection","clipboard"],{input:file.slice(1),stdio:["pipe","ignore","ignore"]});
    key("ctrl+v");
    // GTK resolves the path asynchronously. Return can initially accept
    // a completion without submitting the chooser.
    await wait(1000);
    console.log("Location before opening",inspectChooser());
    key("Return");
    await wait(1200);
    if (x("getactivewindow")===chooser) key("alt+o");
    await until(()=>x("getactivewindow"),id=>id!==chooser,"File chooser closed");
    await focus("entry","Local Markdown editor");
  } catch (error) {
    try { console.error(inspectChooser()); } catch { /* Preserve the original failure. */ }
    console.error("File selection",x("getactivewindow","getwindowname"),
      await page.evaluate(()=>[document.activeElement.id,document.hasFocus(),
        document.querySelector("#mdName").textContent,document.querySelector("#mdNotice").textContent]));
    throw error;
  }
  const source = page.locator("#mdText");
  assert.equal(await source.inputValue(),"# Original\n");
  await source.fill("A draft\n");
  const prompt = "Save changes to write-test.md?";
  key("ctrl+s");
  await focus("button","Cancel",prompt);
  key("Escape");
  await page.getByText(/Write access was denied/).waitFor();
  assert.equal(read(),original);
  assert.equal(await source.inputValue(),"A draft\n");
  await focus("entry","Local Markdown editor");
  key("ctrl+s");
  await focus("button","Cancel",prompt);
  key("Tab");
  await focus("button","Save changes",prompt);
  await wait(650);
  key("Return");

  await page.getByText("Original saved",{exact:true}).waitFor();
  assert.equal(read(),"\ufeffA draft\r\n");
  await source.fill("Keep my edit");
  fs.writeFileSync(file,"Outside change");
  key("ctrl+s");
  await page.waitForSelector("#mdCompare");
  assert.equal(await page.textContent("#mdDisk"),"Outside change");
  assert.equal(read(),"Outside change");
  assert.equal(await source.inputValue(),"Keep my edit");
  page.once("dialog",d=>d.accept());
  await page.click("#mdReload");
  await focus("entry","Local Markdown editor");
  assert.equal(await source.inputValue(),"Outside change");
  console.log("Native picker, cancellation, denied and renewed write permission and disk conflict passed");
  key("Escape");
  await focus("button","Local Markdown");
  await page.click("#addVault");
  await page.fill("#name","Keyboard test");
  await page.click("#nameDialog .primary");
  await page.click("#new");
  await focus("entry","Note body");
  x("type","Keyboard draft");
  key("F6");
  await focus("link","Keyboard draft");
  key("F6");
  await focus("entry","Note body");
  key("F6");
  key("slash");
  await focus("entry","Search notes");
  key("Escape");
  await focus("entry","Note body");
  key("ctrl+p");
  await focus("list item","Keyboard draft");
  key("Escape");
  await focus("entry","Note body");
  key("ctrl+shift+p");
  await focus("list item","Quick capture");
  key("Escape");
  await focus("entry","Note body");
  key("ctrl+alt+n");
  await focus("entry","Quick capture");
  key("Escape");
  await focus("entry","Note body");
  key("ctrl+shift+o");
  await focus("button","Open original");
  key("Escape");
  await focus("entry","Note body");
  console.log("Linux AT-SPI editor, explorer, search, switcher, commands, capture and Markdown focus passed");
  await desktopClipboard(page);
}
(async()=>{
  const browser = await chromium.launchPersistentContext(path.join(home,"browser"),{
    channel:"chromium",headless:false,viewport:null,args:["--force-renderer-accessibility","--ozone-platform=x11","--lang=en-US"]
  });
  try { await exercise(browser); } finally { await browser.close(); }
})().catch(error=>{console.error(error);process.exitCode=1;});
