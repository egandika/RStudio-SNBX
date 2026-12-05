import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader']});
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto(process.env.SBOX_BROWSER_URL??'http://127.0.0.1:4173');
 const download=async button=>{const event=page.waitForEvent('download');await page.getByRole('button',{name:button,exact:true}).click();const file=await event;const stream=await file.createReadStream();const chunks=[];for await(const chunk of stream)chunks.push(chunk);return Buffer.concat(chunks).toString('utf8');};
 const original=JSON.parse(await download('Export Project JSON'));assert.equal(original.version,1);
 await page.getByRole('button',{name:'Save Project',exact:true}).click();await page.getByText('Project tersimpan ke IndexedDB.',{exact:true}).first().waitFor();
 const snapshot=structuredClone(original);snapshot.root.properties.Name='Imported fidelity marker';
 const confirm=()=>page.once('dialog',d=>d.accept());
 confirm();await page.getByLabel('Import project file').setInputFiles({name:'test.project.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(snapshot))});
 await page.getByText('Project imported: test.project.json. Native Studio verification has not been performed.',{exact:true}).waitFor();
 const imported=JSON.parse(await download('Export Project JSON'));assert.equal(imported.root.properties.Name,'Imported fidelity marker');
 const broken=structuredClone(snapshot);broken.root.properties.UnsupportedProperty=true;
 await page.getByLabel('Import project file').setInputFiles({name:'bad.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(broken))});
 await page.getByText(/Import refused; editor preserved:.*Unknown instance property/).waitFor();
 assert.deepEqual(JSON.parse(await download('Export Project JSON')).root,imported.root);
 // An imported tree is a different editing session: overwrite requires a second, explicit acknowledgement.
 confirm();await page.getByRole('button',{name:'Save Project',exact:true}).click();
 await page.waitForTimeout(300);
 confirm();await page.getByRole('button',{name:'Recover Previous',exact:true}).click();
 await page.getByText('Project berhasil dimuat dari IndexedDB.',{exact:true}).first().waitFor();
 assert.deepEqual(JSON.parse(await download('Export Project JSON')).root,original.root);
 // Native XML export and supported-subset reimport through the real file control.
 confirm();const xml=await download('Export .rbxlx');assert.ok(xml.startsWith('<?xml'));
 confirm();await page.getByLabel('Import project file').setInputFiles({name:'native.rbxlx',mimeType:'application/xml',buffer:Buffer.from(xml)});
 await page.getByText('Project imported: native.rbxlx. Native Studio verification has not been performed.',{exact:true}).waitFor();
 const native=JSON.parse(await download('Export Project JSON'));assert.ok(native.root.children.some(n=>n.className==='Workspace'));
 await page.getByRole('button',{name:'Interactive Worker',exact:true}).click();const panel=page.getByRole('region',{name:'Interactive Worker session'});
 await panel.getByText('Interactive Worker · playing',{exact:true}).waitFor({timeout:20000});
 await panel.getByRole('button',{name:'Walk to coin',exact:true}).click();await panel.getByText('Coins: 10',{exact:true}).waitFor({timeout:15000});
 await panel.getByRole('button',{name:'Close Worker View',exact:true}).click();await panel.waitFor({state:'detached'});
 assert.deepEqual(JSON.parse(await download('Export Project JSON')).root,native.root);assert.deepEqual(errors,[]);
 console.log('Persistence browser audit passed: actual JSON/XML downloads and imports, rejected import preserves editor, IndexedDB save/overwrite/previous recovery, reimported game Worker coin+10, editor immutable, no page errors');
}finally{await browser.close();}
