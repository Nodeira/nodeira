// Chromium keyboard rehearsal on the isolated loopback test stack.
const {chromium} = require("playwright");
const assert = require("node:assert/strict");
const base = "http://127.0.0.1:"+Number(process.env.NODEIRA_LOCAL_PORT);
const token = process.env.NODEIRA_SYNC_TOKEN;

async function exercise(browser) {
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await page.clock.setFixedTime(new Date(2024,1,29,12));
  const errors = [], issues = [];
  page.on("pageerror",e=>{console.error(e.stack);errors.push(e.message);});
  await page.addInitScript({path:require.resolve("axe-core/axe.min.js")});
  async function audit(screen) {
    const problems = await page.evaluate(async()=>{
      const result = await axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa"]}});
      return result.violations.map(v=>[v.id,...v.nodes.slice(0,3).map(n=>n.target.join(" "))]);
    });
    if (problems.length) { console.error(screen,problems); issues.push([screen,problems]); }
  }
  const key = k=>page.keyboard.press(k);
  const type = value=>page.keyboard.insertText(value);
  async function focused(selector) {
    assert.ok(await page.evaluate(s=>document.activeElement.matches(s),selector),
      "Expected "+selector+", got "+await page.evaluate(()=>document.activeElement.outerHTML.slice(0,130)));
  }
  async function tabTo(selector) {
    for (let i=0;i<65;i++) {
      if (await page.evaluate(s=>document.activeElement.matches(s),selector)) return;
      await key("Tab");
    }
    await focused(selector);
  }
  async function command(label) {
    await key("Control+Shift+p");
    await focused("#filter");
    await type(label);
    await key("Enter");
  }
  const login = async()=>{
    await page.setInputFiles("#device",{name:"keyboard.json",mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({url:base,token}))});
    await page.waitForSelector("#workspace");
  };
  await page.goto(base);
  await audit("sign in");
  await login();
  await command("New vault");
  await focused("#name");
  await type("Keyboard rehearsal");
  await key("Enter");
  await command("New note");
  await focused(".writing");
  await type("First page");
  await key("ArrowLeft");
  await key("F6");
  await focused("#tree [aria-current]");
  await key("F6");
  await focused(".writing");
  await type("!");
  assert.equal(await page.textContent(".runs"),"First pag!e");
  for (const [label,selector] of [
    ["Quick capture","#thought"],
    ["Add files","#uploads"],
    ["Import Markdown folder","#batch input"],
    ["Import Google Keep folder","#batch input"],
    ["Portable vault backup","#exportVault"],
    ["Page history","#history button"],
    ["Vault history","#history button"],
  ]) {
    await command(label);
    await page.waitForSelector("dialog[open]");
    assert.ok(await page.getByRole("dialog",{name:/\S/}).isVisible(),label);
    await focused(selector);
    await audit(label);
    await key("Escape");
    await page.waitForSelector("dialog[open]",{state:"detached"});
    await focused(".writing");
  }
  await type("?");
  assert.equal(await page.textContent(".runs"),"First pag!?e");
  await key("Backspace");
  await key("Shift+ArrowLeft");
  await key("Control+p");
  await key("Escape");
  await focused(".writing");
  assert.equal(await page.evaluate(()=>getSelection().toString()),"!");
  await key("ArrowRight");
  await key("Control+k");
  await focused("#filter");
  await audit("command palette");
  await key("Escape");
  await focused(".writing");
  await key("F6");
  await key("/");
  await focused("#search");
  await type("pag!");
  await key("ArrowDown");
  await focused("#tree [data-key]");
  await key("Enter");
  await focused(".writing");
  await key("F6");
  await key("Home");
  await focused("#root");
  await tabTo("#newFolder");
  await key("Enter");
  await focused("#tree input");
  assert.ok(await page.locator("#tree input").evaluate(input=>{
    const style=getComputedStyle(input);
    return parseFloat(style.outlineWidth)>0 && parseFloat(style.outlineOffset)+parseFloat(style.outlineWidth)<=0;
  }),"The folder focus ring must fit inside the scrollable tree");
  await type("Work");
  await key("Enter");
  await focused("#tree .folder");
  await key("F2");
  await type("Study");
  await key("Enter");
  await focused("#tree .folder");
  await key("F2");
  await type("Canceled by Escape");
  await key("Escape");
  await focused("#tree .folder");
  await key("F2");
  await type("Canceled by blur");
  await key("Tab");
  await page.waitForSelector("#tree input",{state:"detached"});
  assert.ok((await page.textContent("#tree .folder")).includes("Study"));
  await page.focus("#tree .folder");
  await key("Shift+F10");
  await focused(".actions button");
  await key("Escape");
  await focused("#tree .folder");
  await key("End");
  await key("Control+m");
  await focused("#target");
  await key("End");
  await key("Enter");
  await page.waitForFunction(()=>document.querySelector("#path").textContent.endsWith("Study"));
  await focused("#tree [aria-current]");
  await key("ArrowLeft");
  await key("Enter");
  await focused('#tree .folder[aria-pressed="true"]');
  await command("New note");
  await focused(".writing");
  assert.match(await page.textContent("#path"),/Study$/);
  await type("Second note");
  await key("Control+Alt+l");
  await focused("#inspector input");
  await type("First");
  await key("Enter");
  await focused("#inspector input");
  await page.getByRole("button",{name:"Unlink First pag!e"}).waitFor();
  await tabTo("#insert-tasks");
  await key("Enter");
  await page.locator(".inlineWidget").waitFor();
  await focused(".writing");
  await key("Control+z");
  assert.equal(await page.locator(".inlineWidget").count(),0);
  await key("Control+Shift+z");
  await audit("inspector");
  await key("Control+Alt+l");
  await key("Control+Alt+l");
  await tabTo("#enable-tasks");
  await key("Space");
  await focused("#enable-tasks");
  assert.equal(await page.locator(".inlineWidget").count(),0);
  await key("Escape");
  await focused(".writing");
  await key("Control+p");
  await type("First");
  await audit("switcher");
  await key("Enter");
  await focused(".writing");
  assert.equal(await page.textContent(".runs"),"First pag!e");
  await command("Journal");
  await page.getByRole("dialog",{name:"Journal",exact:true}).waitFor();
  await audit("calendar");
  await tabTo('dialog[open] [data-day][aria-current]');
  await key("ArrowRight");
  await focused('[data-day="2024-03-01"]');
  await key("ArrowLeft");
  await focused('[data-day="2024-02-29"]');
  await key("Enter");
  await page.getByLabel("Mood",{exact:true}).waitFor();
  await focused(".writing");
  await key("Shift+Tab");
  await focused('[aria-label="Listening to"]');
  await type("Rain");
  await key("Shift+Tab");
  await key("Shift+Tab");
  await key("Enter");
  await page.getByLabel("Mood 1",{exact:true}).waitFor();
  await audit("journal settings");
  await tabTo('[data-add="fields"]');
  await key("Enter");
  await focused('[aria-label="Field 1"]');
  await type("Weather");
  await key("Tab");
  await key("End");
  await focused('[aria-label="Field type 1"]');
  await key("Tab");
  await key("Enter");
  await focused('[data-add="fields"]');
  await tabTo(".pluginDialog .primary");
  await key("Enter");
  await page.waitForSelector(".pluginDialog",{state:"detached"});
  await focused(".pluginForm button:last-child");
  await key("Enter");
  await page.waitForSelector(".pluginDialog");
  await key("Escape");
  await focused(".pluginForm button");
  await command("Plugins");
  await page.getByRole("dialog",{name:"Plugins",exact:true}).waitFor();
  await audit("plugin manager");
  await key("Escape");
  await page.setViewportSize({width:390,height:844});
  await key("F6");
  await focused("#tree [aria-current]");
  await key("F6");
  await focused(".writing");
  await audit("narrow journal");
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
  await page.waitForFunction(()=>document.querySelector("#status").textContent==="Synced");
  await page.reload();
  await login();
  await key("Control+p");
  await type("Second note");
  await key("Enter");
  await key("Control+Alt+l");
  assert.equal(await page.getAttribute("#enable-tasks","aria-pressed"),"false");
  await tabTo("#enable-tasks");
  await key("Space");
  await page.locator(".inlineWidget").waitFor();
  await tabTo("#insert-tasks");
  await key("Enter");
  assert.equal(await page.locator(".inlineWidget").count(),0);
  assert.deepEqual(errors,[]);
  assert.deepEqual(issues,[]);
  console.log("Keyboard navigation, caret recovery, inspector widgets and axe checks passed");
}
(async()=>{
  const browser = await chromium.launch({headless:true,channel:"chromium"});
  try { await exercise(browser); } finally { await browser.close(); }
})().catch(e=>{console.error(e);process.exitCode=1;});
