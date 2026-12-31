const {chromium}=require("playwright");
const assert=require("node:assert/strict");
(async()=>{
 const browser=await chromium.launch({channel:"chromium"});
 try {
  const page=await browser.newPage();
  page.setDefaultTimeout(9000);
  const base=process.argv[2];
  assert.match(base,/^http:\/\/127\.0\.0\.1:\d+$/);
  await page.goto(base);
  await page.fill("#setupToken","wrong");
  await page.fill("#username","FirstOwner");
  await page.fill("#password","example-only-long-password");
  await page.fill("#confirmPassword","example-only-long-password");
  await page.click("#accountLogin button");
  await page.getByText(/Check the setup token/).waitFor();
  await page.fill("#setupToken",process.env.NODEIRA_TEST_OWNER_KEY);
  await page.click("#accountLogin button");
  await page.waitForSelector("#workspace");
  assert.equal(await page.textContent("#vault span"),"Personal");
  assert.equal(await page.inputValue("#setupToken"),"");
  await page.click("#account")
  await page.click("#sessions button:has-text('Administration')")
  await page.getByText("Database size").waitFor()
  assert.equal(await page.locator("#views").isVisible(),true)
  assert.equal(await page.locator("#explorer").isVisible(),false)
  assert.equal(await page.locator("#authorizeDevice,#showQR,dialog#sessions").count(),0)
  if(process.env.NODEIRA_TEST_SETTINGS_SHOT)await page.screenshot({path:process.env.NODEIRA_TEST_SETTINGS_SHOT})
  await page.getByRole("button",{name:"Add user"}).click()
  await page.fill(".confirmAdmin [name=username]","NewMember")
  await page.fill(".confirmAdmin [name=newPassword]","example-only-member-password")
  await page.fill(".confirmAdmin [name=password]","example-only-long-password")
  await page.click(".confirmAdmin .primary")
  await page.getByText("newmember",{exact:true}).waitFor()
  await page.click("button:has-text('Download database backup')")
  await page.fill(".confirmAdmin [name=password]","wrong")
  await page.click(".confirmAdmin .primary")
  await page.getByText(/Check your current password/).waitFor()
  await page.setViewportSize({width:390,height:844})
  assert.ok(await page.locator("#sessions").evaluate(el=>el.scrollWidth<=el.clientWidth))
  await page.click(".backToNotes")
  await page.waitForSelector("#sessions",{state:"hidden"})
  await page.waitForSelector("#explorer")
  const next=await browser.newPage();
  await next.goto(base);
  await next.waitForSelector("#username");
  assert.equal((await (await next.request.get(base+"/v3/auth/options")).json()).setup,false);
  assert.equal(await next.locator("#setupToken").isVisible(),false);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
