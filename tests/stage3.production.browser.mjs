import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader']});
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(String(error)));
 await page.goto(process.env.SBOX_BROWSER_URL??'http://127.0.0.1:4174');
 await page.getByRole('button',{name:'CoinManager Script',exact:true}).dblclick();
 const input=page.locator('.monaco-editor textarea').first();await input.waitFor();
 const replace=async source=>{await input.focus();await page.keyboard.press('ControlOrMeta+A');await page.keyboard.insertText(source);await page.waitForTimeout(100);};
 await replace('task.delay(0.4,function()local co=coroutine.create(function()while true do end end);coroutine.resume(co)end)');
 await page.evaluate(()=>{window.__stage3Ticks=0;window.__stage3Timer=setInterval(()=>window.__stage3Ticks++,10);});
 await page.getByRole('button',{name:'Interactive Worker',exact:true}).click();
 const panel=page.getByRole('region',{name:'Interactive Worker session'});
 await panel.getByText('Interactive Worker · timed_out',{exact:true}).waitFor({timeout:20000});
 const ticks=await page.evaluate(()=>{clearInterval(window.__stage3Timer);return window.__stage3Ticks;});
 assert.ok(ticks>100,`Parent heartbeat ${ticks}`);
 await panel.getByRole('button',{name:'Close Worker View',exact:true}).click();await panel.waitFor({state:'detached'});
 await replace('print("production recovery marker")');
 await page.getByRole('button',{name:'Interactive Worker',exact:true}).click();
 await panel.getByText('Interactive Worker · playing',{exact:true}).waitFor({timeout:20000});
 await panel.getByText('print: production recovery marker',{exact:true}).waitFor();
 await panel.getByRole('button',{name:'Stop Worker',exact:true}).click();
 await panel.getByText('Interactive Worker · stopped',{exact:true}).waitFor();
 await panel.getByRole('button',{name:'Close Worker View',exact:true}).click();
 await panel.waitFor({state:'detached'});assert.deepEqual(errors,[]);
 console.log('Production adversarial UI audit passed: bundled nested-coroutine runaway terminated, responsive parent',ticks,'ticks, source correction/restart/stop, no page errors');
}finally{await browser.close();}
