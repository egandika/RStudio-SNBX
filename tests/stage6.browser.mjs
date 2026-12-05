import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const base=process.env.SBOX_BROWSER_URL??'http://127.0.0.1:4175';
const log=await readFile(process.env.SBOX_AUDIT_SERVER_LOG??'/tmp/stage6-dev.log','utf8');
const token=[...log.matchAll(/bearer token: ([^\s]+)/g)].at(-1)?.[1];if(!token)throw new Error('Audit server token unavailable');
const headers={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader']});
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto(base);await page.getByRole('button',{name:'Interactive Worker',exact:true}).waitFor();
 const wait=async fn=>{const start=performance.now();while(!await fn()){if(performance.now()-start>15000)throw new Error('Browser bridge wait timed out');await new Promise(r=>setTimeout(r,50));}};
 let browserId;await wait(async()=>{const response=await fetch(`${base}/api/agent`,{headers});if(!response.ok)throw new Error(`Discovery HTTP ${response.status}; audit credentials may be stale after server restart`);const d=await response.json();browserId=d.browsers[0]?.id;return browserId;});
 const call=async(tool,args)=>{const r=await fetch(`${base}/api/agent/${tool}`,{method:'POST',headers,body:JSON.stringify({...args,browserId})});const data=await r.json();if(!r.ok||data.error)throw new Error(data.error??`HTTP ${r.status}`);return data.result;};
 const edit=args=>call('sbox_edit_transaction',args);
 const baseline=await call('sbox_debug_snapshot',{target:'editor'});assert.equal(baseline.debugger.breakpoints,false);
 const scenario={version:1,seed:42,ticks:180,events:[{at:0,type:'move_to',position:[0,3,10]}],assertions:[{at:0,kind:'exists',path:['Workspace','KoinEmas']},{at:180,kind:'property',path:['Players','Player1','leaderstats','Coins'],key:'Value',expected:10},{at:180,kind:'no_errors'},{at:180,kind:'absent',path:['Workspace','KoinEmas']},{at:1,kind:'position',path:['Workspace','Player1','HumanoidRootPart'],position:[0,4.1,0],tolerance:0.6}]};
 const result=await call('sbox_run_scenario',{action:'run',scenario});assert.equal(result.result.status,'completed',JSON.stringify(result.result));assert.equal(result.result.scenario.verdict,'passed',JSON.stringify(result.result.scenario));assert.equal(result.gameplayVerdict,'not-evaluated');assert.ok(result.artifact);
 const replay=await call('sbox_run_scenario',{action:'replay',artifact:result.artifact});assert.equal(replay.replay.status,'matched',JSON.stringify(replay.replay));
 const tampered=structuredClone(result.artifact);tampered.scenario.assertions[1].expected=999;
 const divergence=await call('sbox_run_scenario',{action:'replay',artifact:tampered});assert.equal(divergence.replay.status,'diverged');assert.equal(divergence.result.scenario.verdict,'failed');
 const after=await call('sbox_debug_snapshot',{target:'editor'});assert.equal(after.revision,baseline.revision);
 // Actual UI must observe an atomic tree swap and its undo/redo; source must not run in preview.
 const state=await edit({action:'status'});
 const preview=await edit({action:'preview',baseRevision:state.revision,operations:[{tool:'sbox_upsert_instance',args:{path:'Workspace.Stage6Marker',className:'Part',properties:{Anchored:true,Position:[20,10,0]}}}]});
 assert.equal((await edit({action:'status'})).revision,state.revision);
 const commit=await edit({action:'commit',baseRevision:state.revision,planId:preview.planId,acknowledgeMutation:true});await page.getByText('Stage6Marker',{exact:true}).first().waitFor();
 const undo=await edit({action:'undo',baseRevision:commit.revision,acknowledgeMutation:true});assert.equal(undo.revision,state.revision);
 const redo=await edit({action:'redo',baseRevision:undo.revision,acknowledgeMutation:true});assert.equal(redo.revision,commit.revision);
 const restored=await edit({action:'undo',baseRevision:redo.revision,acknowledgeMutation:true});assert.equal(restored.revision,baseline.revision);
 // Hung nested coroutine cannot freeze the page; the parent watchdog kills only its disposable Worker.
 const bad=await edit({action:'preview',baseRevision:restored.revision,operations:[{tool:'sbox_upsert_script',args:{path:'ServerScriptService.CoinManager',className:'Script',source:'local co=coroutine.create(function() while true do end end);coroutine.resume(co)'}}]});
 const badCommit=await edit({action:'commit',baseRevision:restored.revision,planId:bad.planId,acknowledgeMutation:true});
 await page.evaluate(()=>{window.auditTicks=0;window.auditTimer=setInterval(()=>window.auditTicks++,10);});
 const hung=await call('sbox_run_scenario',{action:'run',scenario,deadlineMs:1500});assert.equal(hung.result.status,'timed_out');assert.equal(hung.artifact,null);
 const ticks=await page.evaluate(()=>{clearInterval(window.auditTimer);return window.auditTicks;});assert.ok(ticks>50,`Only ${ticks} responsive ticks`);
 const pendingCancel=call('sbox_run_scenario',{action:'run',scenario,deadlineMs:5000});
 await new Promise(resolve=>setTimeout(resolve,250));
 assert.equal((await call('sbox_run_scenario',{action:'cancel'})).status,'cancel-requested');
 const cancelled=await pendingCancel;assert.equal(cancelled.result.status,'cancelled');assert.equal(cancelled.artifact,null);
 assert.equal((await edit({action:'status'})).revision,badCommit.revision);
 const recovered=await edit({action:'undo',baseRevision:badCommit.revision,acknowledgeMutation:true});assert.equal(recovered.revision,baseline.revision);
 assert.equal((await call('sbox_run_scenario',{action:'run',scenario})).result.scenario.verdict,'passed');
 assert.deepEqual(errors,[]);
 console.log(`Stage 6 browser acceptance passed: authenticated REST→WS→actual Worker; physical coin+10, matched/diverged replay, editor immutability, UI commit/undo/redo, watchdog termination (${ticks} responsive ticks), recovery, no page errors.`);
}finally{await browser.close();}
