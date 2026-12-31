const {chromium}=require('playwright'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({channel:'chromium'});
 try{
 const context=await browser.newContext({viewport:{width:1312,height:820}});
 const page=await context.newPage();
 const errors=[];
 page.on('pageerror',e=>errors.push(e.message));page.on('console',e=>{if(e.type()==='error')errors.push(e.text().slice(0,130))});
 page.setDefaultTimeout(5000);
 await page.goto('http://127.0.0.1:5178/');
 await page.waitForSelector('#title');
 for(const id of ['quickDestination','reminderDestination']){
  assert.equal(await page.locator('#views #'+id).count(),1)
  assert.equal(await page.locator('#explorer #'+id).count(),0)
 }
 await page.click('#views #reminderDestination')
 await page.locator('dialog.integration [aria-label=Close]').click()
 const filterType=async label=>{
   await page.click('#fileFilter')
   await page.getByRole('menuitemradio',{name:label,exact:true}).click()
 }
 await filterType('Notes')
 await page.fill('#search','Studio refresh')
 assert.deepEqual(await page.locator('#tree a').allTextContents(),['Studio refresh'])
 assert.deepEqual(await page.locator('#tree .folder').allTextContents(),['Projects'])
 await filterType('PDFs')
 await page.getByText('No matches',{exact:true}).waitFor()
 await page.fill('#search','')
 await filterType('All types')
 const more=page.getByRole('button',{name:'Actions for Studio refresh'});
 const sibling=page.getByRole('link',{name:'Garden calendar'});
 const position=await sibling.boundingBox();
 await more.click();
 const actions=page.locator('#tree .actions:popover-open');
 await actions.waitFor();
 assert.deepEqual(await sibling.boundingBox(),position);
 assert.ok(await more.evaluate(node=>node.scrollWidth===node.clientWidth));
 await more.click();
 await actions.waitFor({state:'hidden'});
 const folder=page.locator('#tree .folder').first();
 await folder.press('Shift+F10');
 await actions.waitFor();
 await page.keyboard.press('ArrowDown');
 assert.equal(await actions.locator('button:focus').textContent(),'New canvas');
 await page.keyboard.press('ArrowDown');
 assert.equal(await actions.locator('button:focus').textContent(),'Add files');
 await page.keyboard.press('Escape');
 assert.ok(await folder.evaluate(node=>node===document.activeElement));
 await more.click();
 await page.click('#status');
 await actions.waitFor({state:'hidden'});
 await more.click();
 await actions.getByText('Move to…').click();
 await page.waitForSelector('#moveDialog[open]');
 await page.keyboard.press('Escape');
 await page.keyboard.press('Control+k');
 await page.waitForSelector('#filter:focus');
 assert.deepEqual(await page.locator('.paletteSection').allTextContents(),['Notes','Plugins','Workspace','Vaults','Files and imports']);
 assert.equal(await page.locator('#results [role=option]:not(:has(svg))').count(),0);
 await page.fill('#filter','Journal stats');
 await page.keyboard.press('Enter');
 await page.waitForSelector('dialog[open]');
 await page.keyboard.press('Escape');
 await page.focus('#root');
 await page.keyboard.press('/');
 await page.waitForSelector('#search:focus');
 await page.keyboard.press('Escape');
 await page.focus('.writing');
 await page.keyboard.press('Control+k');
 await page.waitForSelector('#filter:focus');
 await page.keyboard.press('Escape');
 await page.waitForSelector('.writing:focus');
 await page.focus('#title');
 await page.keyboard.press('End');
 await page.keyboard.press('/');
 assert.equal(await page.inputValue('#title'),'Studio refresh/');
 await page.keyboard.press('Backspace');
 await page.click('#toggle');
 assert.equal(await page.isVisible('#explorer'),false);
 await page.click('#toggle');
 await page.click('#toggleInspector');
 await page.waitForSelector('#inspector');
 await page.click('#vault');
 const personal=page.getByRole('menuitemradio',{name:/Personal 8 notes/});
 await personal.locator('.tabler-icon-home').waitFor();
 assert.equal(await personal.getAttribute('aria-checked'),'true');
 await page.getByRole('menuitemradio',{name:/Work 1 note/}).locator('.tabler-icon-briefcase').waitFor();
 await page.keyboard.press('Escape');
 const beforeEdit=await sibling.boundingBox();
 await page.click('#customize');
 await page.waitForSelector('#vaultPanel:modal');
 assert.deepEqual(await sibling.boundingBox(),beforeEdit);
 assert.equal(await page.locator("#icons button").count(),84);
 await page.fill('#iconFilter','rocket');
 await page.click('#icons [title=rocket]');
 await page.click('#custom .primary');
 await page.waitForSelector('#customize .tabler-icon-rocket');
 await page.click('#toggleInspector');
 await page.click('#quick');
 await page.fill('#thought','Capture this thought');
 await page.keyboard.press('Control+Enter');
 await page.waitForSelector('#tools [title="Back to Quick Notes"]');
 assert.equal(await page.locator('#tree').getByText('Inbox',{exact:true}).count(),0);
 assert.equal(await page.locator('#tree').getByText('Capture this thought').count(),0);
 await page.click('#quickDestination');
 await page.waitForSelector("#quickNotes strong:text('Capture this thought')");
 await page.click('#pluginRail button[title=Journal]');
 await page.waitForSelector('dialog[open]');
 await page.keyboard.press('Escape');
 await page.click("#vault");
 await page.getByRole("menuitemradio",{name:/Personal 9 notes/}).locator(".tabler-icon-rocket").waitFor();
 await page.getByRole("menuitemradio",{name:/^Work /}).click();
 await page.waitForSelector("#tree a:text('Project notes')");
 await page.click("#vault");
 await page.getByRole("menuitemradio",{name:/^Personal /}).click();
 await page.locator('#tree a').filter({hasText:'Studio refresh'}).click();
 // Reordering should survive a reload and propagate to another open tab.
 const other=await page.context().newPage();
 other.setDefaultTimeout(5000);
 await other.goto(page.url());
 await other.waitForSelector('#tree a');
 await page.bringToFront();
 const projects=p=>p.locator('#tree .branch').first().locator('a');
 const ordered=async (p,titles)=>{
   await p.waitForFunction(expected=>Array.from(document.querySelector('#tree .branch').querySelectorAll('a'),e=>e.textContent).join('|')===expected,titles.join('|'));
   assert.deepEqual(await projects(p).allTextContents(),titles);
 };
 const original=await projects(page).allTextContents();
 const link=name=>page.getByRole('link',{name,exact:true});
 await link(original[2]).dragTo(link(original[0]),{targetPosition:{x:40,y:4}});
 const moved=[original[2],original[0],original[1]];
 await ordered(page,moved);
 await ordered(other,moved);
 await other.close();
 await page.reload();
 await page.waitForSelector('#tree a');
 await ordered(page,moved);
 await page.getByRole('button',{name:'Actions for '+original[2]}).click();
 await page.getByRole('button',{name:'Move down',exact:true}).click();
 await ordered(page,[original[0],original[2],original[1]]);
 await link(original[2]).dragTo(link(original[1]),{targetPosition:{x:40,y:29}});
 await ordered(page,original);
 const folderNamed=name=>page.locator('#tree .folder').filter({hasText:name});
 const folders=page.locator('#tree > .treeRow .folder');
 const initial=await folders.allTextContents();
 await folderNamed('Reference').dragTo(folderNamed('Projects'),{targetPosition:{x:40,y:4}});
 const sorted=['Reference',...initial.filter(title=>title!=='Reference')];
 assert.deepEqual(await folders.allTextContents(),sorted);
 await page.reload();
 await folders.first().waitFor();
 assert.deepEqual(await folders.allTextContents(),sorted);
 await page.getByRole('button',{name:'Actions for Reference'}).click();
 await page.getByRole('button',{name:'Move down',exact:true}).click();
 assert.deepEqual(await folders.allTextContents(),initial);
 await folderNamed('Ideas').dragTo(folderNamed('Projects'));
 assert.ok(!((await folders.allTextContents()).includes('Ideas')));
 await folderNamed('Projects').dragTo(folderNamed('Ideas'));
 assert.ok(await folderNamed('Projects').isVisible());
 await folderNamed('Ideas').dragTo(folderNamed('Reference'),{targetPosition:{x:40,y:29}});
 assert.deepEqual(await folders.allTextContents(),initial);
 await page.click('#views [title="Quick Notes"]');
 const quick=page.locator('#quickNotes');
 await quick.getByText('New quick note').click();
 await page.fill('#thought','Find upholstery samples\nCheck the blue swatches');
 await page.click('#capture .primary');
 await quick.getByRole('button',{name:'Pin Capture this thought'}).click();
 assert.equal(await quick.locator('article a strong').first().textContent(),'Capture this thought');
 await page.fill('#quickSearch','swatches');
 assert.equal(await quick.locator('article').count(),1);
 assert.equal(await page.inputValue('#search'),'');
 await quick.getByRole('button',{name:'Table view'}).click();
 await quick.locator('article a').click();
 const inline=quick.locator('.expanded')
 await inline.locator('#quickTitle').fill('Shopping')
 await inline.locator('.runs').last().click()
 await page.keyboard.press('End')
 await inline.getByRole('button',{name:'Checklist'}).click()
 await page.keyboard.press('End')
 await page.keyboard.press('Enter')
 await page.keyboard.type('Milk')
 await inline.locator('input[type=checkbox]').first().check()
 assert.equal(await inline.locator('input[type=checkbox]').count(),2)
 await inline.getByText('Done',{exact:true}).click()
 await quick.getByText('Shopping',{exact:true}).click()
 assert.equal(await inline.locator('#quickTitle').inputValue(),'Shopping')
 assert.ok(await inline.locator('input[type=checkbox]').first().isChecked())
 await inline.getByText('Open full note').click()
 await page.waitForSelector('#title');
 assert.equal(await page.inputValue('#title'),'Shopping')
 assert.equal(await page.locator('#content .block.check .runs').last().textContent(),'Milk')
 await page.goBack();
 await page.waitForSelector('#quickNotes.quickTable');
 assert.equal(await page.inputValue('#quickSearch'),'swatches');
 await page.fill('#quickSearch','');
 await page.reload();
 await page.waitForSelector('#quickNotes');
 assert.equal(await quick.locator('article a strong').first().textContent(),'Capture this thought');
 await page.click('#addVault');
 await page.waitForSelector('#nameDialog:modal');
 assert.deepEqual(await page.locator('#nameDialog .vaultFooter button').allTextContents(),['Cancel','Save']);
 await page.fill('#name','Archive');
 await page.fill('#iconFilter','rocket');
 await page.click('#icons button[title="rocket"]');
 await page.click('#nameDialog .primary');
 await page.waitForSelector('#customize .tabler-icon-rocket');
 await page.click('#quickDestination');
 await quick.getByText('No quick notes yet').waitFor();
 await page.click('#attach')
 await page.setInputFiles('#uploads',['guide.md','invoice.pdf','budget.csv'].map(name=>({name,mimeType:'application/octet-stream',buffer:Buffer.from('sample')})))
 await page.click('#importFiles .primary')
 await page.waitForSelector('#importFiles',{state:'hidden'})
 for(const [label,name] of [['PDFs','invoice.pdf'],['Markdown','guide.md'],['Other attachments','budget.csv']]){
   await filterType(label)
   assert.deepEqual(await page.locator('#tree a').allTextContents(),[name])
 }
 await filterType('All types')
 assert.equal(await page.locator('#tree a').count(),3)
 await filterType('PDFs')
 await page.click('#newCanvas')
 await page.getByLabel('Canvas name',{exact:true}).fill('Plan')
 await page.keyboard.press('Enter')
 await filterType('Canvases')
 assert.deepEqual(await page.locator('#tree a').allTextContents(),['Plan'])
 await filterType('All types')
 await page.setViewportSize({width:390,height:844});
 await page.waitForTimeout(150);
 if(!await page.isVisible('#explorer')) await page.click('#toggle');
 await page.click('#toggle');

 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),390);
 assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1})
