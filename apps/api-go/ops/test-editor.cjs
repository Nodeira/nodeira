// Run only against the loopback rehearsal. Use Chromium's actual clipboard.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const base = "http://127.0.0.1:"+Number(process.env.NODEIRA_LOCAL_PORT);
const token = process.env.NODEIRA_SYNC_TOKEN;
async function exercise(browser) {
  const page = await browser.newPage({permissions:["clipboard-read","clipboard-write"]});
  const errors = [];
  page.on("pageerror",error=>{errors.push(error.message);console.error(error.message);});
  page.setDefaultTimeout(10000);
  const key = k=>page.keyboard.press(k);
  const type = value=>page.keyboard.insertText(value);
  const rows = page.locator(".writing .runs");
  const values = async (...expected)=>assert.deepEqual(await rows.allTextContents(),expected);
  const synced = ()=>page.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
  const login = async ()=>{
    await page.setInputFiles("#device",{name:"editor.json",mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({url:base,token}))});
    await page.waitForSelector("#workspace");
  };
  await page.goto(base);
  await page.getByText(/Offline ready/).waitFor();
  await login();
  await page.click("#addVault");
  await page.fill("#name","Editor test");
  await page.click("#nameDialog .primary");
  await page.click("#new");
  await type("First");
  await key("Enter");
  await type("Second");
  await key("Enter");
  await type("Third");
  await values("First","Second","Third");
  await key("Home");
  await key("Shift+ArrowUp");
  await key("Control+c");
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),"Second\n");
  await key("ArrowRight");
  await page.evaluate(()=>{
    const nodes = [...document.querySelectorAll(".writing .runs")].map(r=>r.firstChild.firstChild);
    document.getSelection().setBaseAndExtent(nodes[2],2,nodes[0],3);
  });
  await key("Control+x");
  await values("Firird");
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),"st\nSecond\nTh");
  await key("Control+z");
  await values("First","Second","Third");
  assert.deepEqual(await page.evaluate(()=>{
    const s = document.getSelection();
    return [s.anchorNode.textContent,s.anchorOffset,s.focusNode.textContent,s.focusOffset];
  }),["Third",2,"First",3]);
  await key("Control+Shift+z");
  await values("Firird");
  await key("Control+v");
  await rows.nth(2).waitFor();
  await values("First","Second","Third");
  await key("Control+a");
  await key("Control+b");
  await key("Control+i");
  assert.equal(await page.locator(".runs .bold.italic").count(),3);
  await key("Control+Alt+7");
  assert.equal(await page.getByRole("checkbox").count(),3);
  await page.getByRole("checkbox").first().check();
  await key("End");
  await key("Enter");
  await values("First","","Second","Third");
  assert.equal(await page.getByRole("checkbox").nth(1).isChecked(),false);
  await key("Backspace");
  await values("First","Second","Third");
  await key("Control+z");
  await values("First","","Second","Third");
  await key("Control+y");
  await values("First","Second","Third");
  await synced();
  await page.context().setOffline(true);
  await key("Control+a");
  await page.evaluate(()=>navigator.clipboard.writeText("One\r\nTwo\nThree"));
  await key("Control+v");
  await page.getByText("Three",{exact:true}).waitFor();
  await type("👩🏽‍💻");
  await key("Backspace");
  await values("One","Two","Three");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.imeSetComposition",{text:"に",selectionStart:1,selectionEnd:1});
  await cdp.send("Input.insertText",{text:"日本"});
  await values("One","Two","Three日本");
  await page.waitForFunction(()=>document.querySelector("#status").textContent.startsWith("Offline"));
  await page.reload();
  await login();
  await values("One","Two","Three日本");
  await page.context().setOffline(false);
  await synced();
  async function sync(server="",after=0,changes=[]) {
    const response = await fetch(base+"/v3/sync",{method:"POST",headers:{Authorization:"Bearer "+token},
      body:JSON.stringify({server,after,changes})});
    assert.equal(response.status,200);
    return response.json();
  }
  const feed = await sync();
  const owner = feed.changes.find(r=>r.data.name==="Editor test");
  const note = feed.changes.find(r=>r.data.vault===owner.id && r.data.entry);
  const {blocks} = note.data.entry.editor;
  assert.deepEqual(blocks.map(b=>b.content.map(r=>r.text).join("")),["One","Two","Three日本"]);
  assert.deepEqual(blocks.map(b=>b.props.checked),[true,false,false]);
  await rows.last().click();
  await key("Control+Enter");
  await page.keyboard.type("/h2");
  await key("Enter");
  await type("Heading");
  assert.equal(await page.locator(".block.h2").textContent(),"Heading");
  await key("Alt+Shift+ArrowUp");
  await values("One","Two","Heading","Three日本");
  await key("Alt+Shift+ArrowDown");
  await key("Control+/");
  await page.getByLabel("Filter block commands").fill("summary");
  await key("Enter");
  assert.match(await page.locator(".inlineWidget").textContent(),/1 of 3 complete/);
  await page.getByRole("checkbox").nth(1).check();
  assert.match(await page.locator(".inlineWidget").textContent(),/2 of 3 complete/);
  await key("Control+a");
  await key("Control+c");
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),"One\nTwo\nThree日本");
  await key("Alt+ArrowDown");
  await key("Control+Enter");
  await page.keyboard.type("/tmp/notes");
  await values("One","Two","Three日本","Heading","/tmp/notes");
  await key("Control+/");
  await page.getByLabel("Filter block commands").fill("insights");
  await key("Enter");
  assert.match(await page.locator(".inlineWidget").last().textContent(),/5 words · 7 blocks/);
  await page.getByLabel("Remove Page insights").click();
  await key("Control+z");
  assert.equal(await page.locator(".inlineWidget").count(),2);
  const grip = page.locator(".grip").first();
  await grip.dragTo(page.locator(".block").nth(1));
  await values("Two","One","Three日本","Heading","/tmp/notes");
  await key("Control+z");
  await values("One","Two","Three日本","Heading","/tmp/notes");
  await synced();
  const latest = await sync();
  const peer = latest.changes.find(r=>r.id===note.id);
  const content = peer.data.entry.editor.blocks;
  const future = {id:crypto.randomUUID(),version:4,kind:"example.new",children:[],props:{opaque:[1,2]},
    content:[{type:"widget",text:"Future feature",custom:{flag:true}}]};
  content.splice(1,0,future);
  content[0].content[0].extension = "retained";
  content[0].content[0].marks = ["italic"];
  await sync(latest.server,latest.changes.at(-1).rev,[peer]);
  await page.reload();
  await login();
  await page.getByText("Future feature",{exact:true}).waitFor();
  await rows.first().click();
  await key("End");
  await key("Delete");
  await type("!");
  await synced();
  const result = (await sync()).changes.find(r=>r.id===note.id).data.entry.editor.blocks;
  assert.deepEqual(result.map(b=>b.id),content.map(b=>b.id));
  assert.deepEqual(result[0].content,[...content[0].content,{type:"text",text:"!",marks:["italic"]}]);
  assert.deepEqual(result.slice(1),content.slice(1));
  await page.click("#new");
  await page.fill("#title","Rich clipboard");
  await page.locator(".writing").click();
  async function rich(plain,html,shortcut="Control+v") {
    await page.evaluate(([plain,html])=>navigator.clipboard.write([new ClipboardItem({
      "text/plain":new Blob([plain],{type:"text/plain"}),
      "text/html":new Blob([html],{type:"text/html"})
    })]),[plain,html]);
    await key(shortcut);
  }
  const plain = "Bold & <safe>\n\nRead docs";
  const html = '<div><strong>Bold</strong> &amp; &lt;safe&gt;</div><div><br></div>'+
    '<div><em>Read</em> <a href="https://example.org/docs"><code>docs</code></a></div>';
  await rich(plain,html);
  await values("Bold & <safe>","","Read docs");
  await page.locator(".runs .code.link").waitFor();
  await key("Control+a");
  await key("Control+x");
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),plain);
  await values("");
  await key("Control+v");
  await page.locator(".runs .code.link").waitFor();
  assert.equal(await page.textContent(".runs .bold"),"Bold");
  assert.equal(await page.textContent(".runs .italic"),"Read");
  await synced();
  const saved = (await sync()).changes.find(r=>r.data.entry?.editor.title==="Rich clipboard");
  assert.deepEqual(saved.data.entry.editor.blocks[2].content.at(-1),
    {type:"text",text:"docs",marks:["code"],link:"https://example.org/docs"});
  await key("Control+End");
  for (let i=0;i<4;i++) await key("Shift+ArrowLeft");
  await rich("text","<strong>text</strong>","Control+Shift+v");
  await values("Bold & <safe>","","Read text");
  assert.equal(await page.locator(".runs .link,.runs .code").count(),0);
  await key("Control+z");
  await page.locator(".runs .code.link").waitFor();
  await key("Control+y");
  await values("Bold & <safe>","","Read text");
  await key("Control+a");
  await rich("Plain","<strong>Different text</strong>");
  await values("Plain");
  assert.equal(await page.locator(".runs .bold").count(),0);
  await key("Control+a");
  await rich("Untrusted",'<a href="javascript:void(0)">Untrusted</a>');
  await values("Untrusted");
  assert.equal(await page.locator(".runs .link").count(),0);
  await key("Control+a");
  await rich("Literal","<b>Literal</b>","Control+Shift+v");
  await values("Literal");
  assert.equal(await page.locator(".runs .bold").count(),0);
  await key("Control+Alt+9");
  await key("Control+a");
  await rich(plain,html);
  await values(plain);
  assert.equal(await page.locator(".runs .bold,.runs .link").count(),0);
  console.log("Rich clipboard round trip, literal code, plain paste and unsafe link fallback passed");
  await page.click("#new");
  await page.fill("#title","Long editor session");
  await page.locator(".writing").click();
  const long = Array.from({length:1000},(_,i)=>"Paragraph "+i+" "+"Unicode ✨ ".repeat(8)).join("\n");
  await page.evaluate(value=>navigator.clipboard.writeText(value),long);
  const started = performance.now();
  await key("Control+v");
  await rows.nth(999).waitFor();
  const pasted = performance.now();
  await page.keyboard.type("complete");
  const elapsed = performance.now()-pasted;
  console.log("1000-block paste",Math.round(pasted-started),"ms, eight keystrokes",Math.round(elapsed),"ms");
  assert.equal(await rows.count(),1000);
  assert.equal(await rows.last().textContent(),long.split("\n").at(-1)+"complete");
  await synced();
  await page.reload();
  await login();
  await rows.nth(999).waitFor();
  assert.equal(await rows.count(),1000);
  assert.equal(await rows.last().textContent(),long.split("\n").at(-1)+"complete");
  // Reopen a legacy oversized draft ahead of a valid offline note. The
  // latter must upload before the first draft has been repaired.
  await page.reload();
  await page.evaluate(async ({server,vault})=>{
    const {block,pageBytes,pageLimit} = await import("/block-model.js");
    const request = indexedDB.open("nodeira-v3-"+server);
    await new Promise((resolve,reject)=>{
      request.onerror = ()=>reject(request.error);
      request.onsuccess = ()=>{
        const db = request.result;
        const tx = db.transaction("records","readwrite");
        for (const [index,title] of ["Oversized legacy","Following draft"].entries()) {
          const id = "00000000-0000-4000-8000-00000000000"+index;
          const editor = {id,schemaVersion:1,title,blocks:[block("body")],properties:{padding:""}};
          if (!index) editor.properties.padding = "x".repeat(pageLimit-pageBytes(editor)+2);
          const data = {vault,entry:{folder:null,file:null,editor}};
          tx.objectStore("records").add({id,data,dirty:true,rev:0},id);
        }
        tx.oncomplete = ()=>{db.close();resolve();};
        tx.onabort = ()=>reject(tx.error);
      };
    });
  },{server:feed.server,vault:owner.id});
  await login();
  await page.waitForFunction(()=>document.querySelector("#status").textContent.includes("Oversized legacy"));
  await page.waitForFunction(async ({base,token})=>{
    const response = await fetch(base+"/v3/sync",{method:"POST",headers:{Authorization:"Bearer "+token},
      body:JSON.stringify({server:"",after:0,changes:[]})});
    return (await response.json()).changes.some(row=>row.data.entry?.editor.title==="Following draft");
  },{base,token});
  await key("Control+p");
  await type("Oversized legacy");
  await key("Enter");
  await page.fill("#title","Oversized legac");
  await page.getByText(/Keep shortening/).waitFor();
  await page.fill("#title","Fixed");
  await synced();
  await page.fill("#title","A much longer title than will fit");
  assert.equal(await page.inputValue("#title"),"Fixed");
  await page.getByText(/This edit would exceed/).waitFor();
  await rows.first().click();
  await key("End");
  await type("12345");
  await key("Control+z");
  await page.fill("#title","Title length14");
  await rows.first().click();
  await key("Control+y");
  await values("body");
  await page.getByText(/This edit would exceed/).waitFor();
  await page.fill("#title","Restored");
  await rows.first().click();
  await key("Control+y");
  await values("body12345");
  await synced();
  console.log("Legacy oversize isolation, title bounds and retryable redo passed");
  assert.deepEqual(errors,[]);
  console.log("Continuous selections, clipboard, formatting, task splits, undo, IME and offline reload passed");
}
(async()=>{
  const browser = await chromium.launch({headless:true,channel:"chromium"});
  try { await exercise(browser); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
