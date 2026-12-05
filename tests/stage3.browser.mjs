import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader']});
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',error=>errors.push(String(error)));
 await page.goto(process.env.SBOX_BROWSER_URL??'http://127.0.0.1:4173');
 const result=await page.evaluate(async()=>{
  const {createLiveWorkerSession}=await import('/src/runtime/liveWorkerSession.ts');
  const {createBrowserIsolatedPlaytest}=await import('/src/runtime/browserIsolatedPlaytest.ts');
  const {createDemoGameTree}=await import('/src/runtime/gameTree.ts');
  const {serializeProject,WORKER_SERIALIZATION_LIMITS}=await import('/src/storage/serialization.ts');
  const tree=createDemoGameTree(),doc=serializeProject(tree.game,WORKER_SERIALIZATION_LIMITS),before=JSON.stringify(doc.root);
  const live=createLiveWorkerSession(),probe=createBrowserIsolatedPlaytest();
  const wait=async predicate=>{const start=performance.now();while(!predicate()){if(performance.now()-start>12000)throw new Error(`Wait failed: ${live.state} ${live.message}`);await new Promise(resolve=>setTimeout(resolve,30));}};
  let ticks=0;const ticker=setInterval(()=>ticks++,10);
  try{
   // Real immediate termination during Worker startup, then successful restart.
   for(let i=0;i<3;i++){live.start(doc);live.stop();}
   live.start(doc);await wait(()=>live.state==='playing'||!live.isRunning);
   if(live.state!=='playing')throw new Error(live.message);
   const startX=live.root.Position.X,revision=live.snapshotRevision;
   const runaway=structuredClone(doc);
   const script=node=>node.className==='Script'?node:node.children.map(script).find(Boolean);
   script(runaway.root).properties.Source='local co=coroutine.create(function()while true do end end);coroutine.resume(co)';
   const pending=probe.run(runaway,{durationMs:500,deadlineMs:2000});
   await live.command({type:'input',keys:['KeyD']});
   await new Promise(resolve=>setTimeout(resolve,500));
   await live.command({type:'input',keys:[]});
   const outcome=await pending;
   await new Promise(resolve=>setTimeout(resolve,250));
   const moved=live.root.Position.X-startX,frames=live.snapshotRevision-revision;
   const flood=await Promise.allSettled(Array.from({length:64},()=>live.command({type:'jump'})));
   const accepted=flood.filter(r=>r.status==='fulfilled').length,rejected=flood.length-accepted;
   const liveState=live.state;
   live.stop();
   const recovered=await probe.run(doc,{durationMs:50,deadlineMs:12000});
   return {outcome:outcome.status,moved,frames,accepted,rejected,liveState,recovered:recovered.status,ticks,unchanged:before===JSON.stringify(serializeProject(tree.game).root)};
  }finally{clearInterval(ticker);live.dispose();probe.cancel();tree.game.Destroy();}
 });
 assert.equal(result.outcome,'timed_out',JSON.stringify(result));
 assert.ok(result.moved>2&&result.frames>=2,JSON.stringify(result));
 assert.equal(result.accepted,16);assert.equal(result.rejected,48);
 assert.equal(result.liveState,'playing');assert.equal(result.recovered,'completed');
 assert.ok(result.ticks>100);assert.equal(result.unchanged,true);assert.deepEqual(errors,[]);
 console.log('Concurrent Stage 3 browser stress passed',result);
}finally{await browser.close();}
