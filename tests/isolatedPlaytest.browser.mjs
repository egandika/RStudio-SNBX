import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader']});
try {
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto(process.env.SBOX_BROWSER_URL??'http://127.0.0.1:4173');
 if(process.env.SBOX_PRODUCTION_ONLY==='1') {
  await page.getByRole('button',{name:'Worker Probe (1s)',exact:true}).click();
  await page.getByText(/Worker Probe: completed/).waitFor({timeout:20000});
  assert.deepEqual(errors,[]);
  console.log('Production bundled Worker + WASM UI probe passed');
 } else {
 const result=await page.evaluate(async()=>{
  const {createBrowserIsolatedPlaytest}=await import('/src/runtime/browserIsolatedPlaytest.ts');
  const {createDemoGameTree}=await import('/src/runtime/gameTree.ts');
  const {serializeProject}=await import('/src/storage/serialization.ts');
  const tree=createDemoGameTree();const project=serializeProject(tree.game);
  const editorBefore=JSON.stringify(project);
  const rootBefore=JSON.stringify(project.root);
  const runner=createBrowserIsolatedPlaytest();
  let ticks=0;const ticker=setInterval(()=>ticks++,10);
  const normal=await runner.run(project,{durationMs:100,deadlineMs:12000});
  const bad=structuredClone(project);
  function script(node){if(node.className==='Script')return node;for(const child of node.children){const found=script(child);if(found)return found;}}
  script(bad.root).properties.Source='error("WorkerIntentional")';
  const failure=await runner.run(bad,{durationMs:50,deadlineMs:12000});
  script(bad.root).properties.Source='task.spawn(function() error("EarlyFault") end);for i=1,400 do print("flood") end';
  const logFlood=await runner.run(bad,{durationMs:50,deadlineMs:12000});
  script(bad.root).properties.Source='local thread=coroutine.create(function() while true do end end); coroutine.resume(thread)';
  const before=ticks;
  const runaway=await runner.run(bad,{durationMs:100,deadlineMs:1500});
  const runawayTicks=ticks-before;
  script(bad.root).properties.Source='local tooBig=string.rep("x",64*1024*1024);print(tooBig)';
  const memory=await runner.run(bad,{durationMs:50,deadlineMs:12000});
  script(bad.root).properties.Source='for i=1,600 do Instance.new("Part",workspace) end';
  const growth=await runner.run(bad,{durationMs:50,deadlineMs:12000});
  script(bad.root).properties.Source='for i=1,500 do pcall(function()Instance.new("Part")end)end;print("handled")';
  const caughtAllocation=await runner.run(bad,{durationMs:50,deadlineMs:12000});
  script(bad.root).properties.Source='local f=Instance.new("Folder",workspace);f:SetAttribute("payload",{text=string.rep("x",60000)});for i=1,100 do pcall(function()local c=f:Clone();c:Destroy()end)end';
  const caughtData=await runner.run(bad,{durationMs:50,deadlineMs:12000});
  script(bad.root).properties.Source='local root=Instance.new("Folder");local n=root;for i=1,128 do n=Instance.new("Folder",n)end;pcall(function()root:Destroy()end)';
  const caughtDestroy=await runner.run(bad,{durationMs:50,deadlineMs:12000});
  script(bad.root).properties.Source='local root=Instance.new("Folder");local n=root;for i=1,128 do n=Instance.new("Folder",n)end;pcall(function()root:Clone()end)';
  const caughtClone=await runner.run(bad,{durationMs:50,deadlineMs:12000});
  script(bad.root).properties.Source='local n=workspace;for i=1,50 do n=Instance.new("Folder",n)end';
  const hierarchyOutput=await runner.run(bad,{durationMs:50,deadlineMs:12000});
  script(bad.root).properties.Source='local r=Instance.new("RemoteEvent",workspace);r.Name="Flood";r.OnServerEvent:Connect(function()end)';
  const findStarter=node=>node.className==='StarterPlayerScripts'?node:node.children.map(findStarter).find(Boolean);
  findStarter(bad.root).children.push({id:crypto.randomUUID(),className:'LocalScript',properties:{Name:'FloodClient',Archivable:true,Enabled:true,Source:'local r=workspace:WaitForChild("Flood");for i=1,100 do r:FireServer({text=string.rep("x",40000)})end'},attributes:{},children:[]});
  const eventBytes=await runner.run(bad,{durationMs:50,deadlineMs:12000});
  const cancellation=new AbortController();
  const pending=runner.run(project,{durationMs:5000,deadlineMs:10000,signal:cancellation.signal});
  setTimeout(()=>cancellation.abort(),50);
  const cancelled=await pending;
  const recovered=await runner.run(project,{durationMs:50,deadlineMs:12000});
  clearInterval(ticker);
  const editorUnchanged=JSON.stringify(serializeProject(tree.game).root)===rootBefore;
  tree.game.Destroy();
  return {normal,failure,logFlood,runaway,runawayTicks,memory,growth,caughtAllocation,caughtData,caughtDestroy,caughtClone,hierarchyOutput,eventBytes,cancelled,recovered,unchanged:JSON.stringify(project)===editorBefore&&editorUnchanged};
 });
 assert.equal(result.normal.status,'completed',JSON.stringify(result.normal));
 assert.equal(result.normal.isolation,'dedicated-worker');
 assert.ok(result.normal.document);
 assert.equal(result.normal.verdict,'not-evaluated');
 assert.equal(result.failure.status,'runtime_error',JSON.stringify(result.failure));
 assert.equal(result.logFlood.status,'runtime_error',JSON.stringify(result.logFlood));
 assert.equal(result.logFlood.logSummary.errorCount,1);
 assert.equal(result.logFlood.logSummary.truncated,true);
 assert.ok(result.normal.document.root.children.some(node=>node.children.some(child=>child.children.some(v=>v.properties.Name==='leaderstats'))));
 assert.ok(result.failure.logs.some(log=>log.message.includes('WorkerIntentional')));
 assert.ok(['timed_out','resource_exhausted','runtime_error'].includes(result.runaway.status),JSON.stringify(result.runaway));
 assert.ok(result.runawayTicks>10,JSON.stringify(result));
 assert.equal(result.memory.status,'resource_exhausted',JSON.stringify(result.memory));
 assert.equal(result.growth.status,'resource_exhausted',JSON.stringify(result.growth));
 assert.equal(result.caughtAllocation.status,'resource_exhausted',JSON.stringify(result.caughtAllocation));
 assert.equal(result.caughtAllocation.resources.allocations.instances.used,384);
 assert.ok(result.caughtAllocation.resources.allocations.limitHits>0);
 assert.equal(result.normal.resources.isolation,'dedicated-worker');
 assert.equal(result.caughtClone.status,'resource_exhausted',JSON.stringify(result.caughtClone));
 assert.ok(result.caughtClone.resources.allocations.data.limitHits>0);
 assert.equal(result.hierarchyOutput.status,'resource_exhausted',JSON.stringify(result.hierarchyOutput));
 assert.equal(result.eventBytes.status,'resource_exhausted',JSON.stringify(result.eventBytes));
 assert.ok(result.eventBytes.resources.droppedHostEvents>0);
 assert.equal(result.caughtDestroy.status,'resource_exhausted',JSON.stringify(result.caughtDestroy));
 assert.ok(result.caughtDestroy.resources.allocations.data.limitHits>0);
 assert.equal(result.caughtData.status,'resource_exhausted',JSON.stringify(result.caughtData));
 assert.ok(result.caughtData.resources.allocations.data.limitHits>0);
 assert.ok(result.caughtData.resources.allocations.data.used<=4*1024*1024);
 assert.ok(result.caughtData.resources.allocations.instances.used<384);
 assert.equal(result.cancelled.status,'cancelled');
 assert.equal(result.recovered.status,'completed',JSON.stringify(result.recovered));
 assert.equal(result.unchanged,true);
 const tool=await page.evaluate(async()=>{
   const {AgentTools}=await import('/src/bridge/agentTools.ts');
   const {PlaytestController}=await import('/src/runtime/playtest.ts');
   const {createDemoGameTree}=await import('/src/runtime/gameTree.ts');
   const tree=createDemoGameTree();const controller=new PlaytestController(tree.game);
   const tools=new AgentTools({controller,getLogs:()=>[],changed:()=>{},play:()=>controller.play(),stop:()=>controller.stop()});
   try {return await tools.execute('sbox_playtest_control',{action:'probe',durationMs:50,deadlineMs:12000});}
   finally{controller.dispose();tree.game.Destroy();}
 });
 assert.equal(tool.status,'completed',JSON.stringify(tool));
 await page.getByRole('button',{name:'Worker Probe (1s)',exact:true}).click();
 await page.getByText(/Worker Probe: completed/).waitFor({timeout:20000});
 assert.deepEqual(errors,[]);
 console.log(`Worker browser audit passed: real isolated world, runtime error, runaway ${result.runaway.status}, responsive parent (${result.runawayTicks} ticks), cancellation/restart, editor unchanged, UI probe`);
 }
} finally {await browser.close();}
