import assert from 'node:assert/strict';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader']});
try {
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(String(e)));
 await page.goto(process.env.SBOX_BROWSER_URL??'http://127.0.0.1:4173');
 if(process.env.SBOX_PRODUCTION_ONLY!=='1') {
 const result=await page.evaluate(async()=>{
  const {createLiveWorkerSession}=await import('/src/runtime/liveWorkerSession.ts');
  const {createDemoGameTree}=await import('/src/runtime/gameTree.ts');
  const {serializeProject}=await import('/src/storage/serialization.ts');
  const tree=createDemoGameTree(),doc=serializeProject(tree.game),before=JSON.stringify(doc.root);
  const worker=createLiveWorkerSession();
  const wait=async predicate=>{const start=performance.now();while(!predicate()){if(performance.now()-start>12000)throw new Error(`Live wait timed out: ${worker.state} ${worker.message}`);await new Promise(r=>setTimeout(r,30));}};
  worker.start(doc);await wait(()=>worker.state==='playing'||!worker.isRunning);
  if(worker.state!=='playing')throw new Error(worker.message);
  const first=worker.root.Position.X;
  await worker.command({type:'input',keys:['KeyD']});await new Promise(r=>setTimeout(r,500));await worker.command({type:'input',keys:[]});
  await new Promise(r=>setTimeout(r,250));const walked=worker.root.Position.X-first;
  const coin=worker.game.GetDescendants().find(n=>n.Name==='KoinEmas');
  await worker.command({type:'move_to',position:[coin.Position.X,coin.Position.Y,coin.Position.Z]});
  await wait(()=>worker.game.GetDescendants().some(n=>n.Name==='Coins'&&n.Value===10));
  const collected=!worker.game.GetDescendants().some(n=>n.Name==='KoinEmas');
  worker.stop();const stopped=worker.state;
  const bad=structuredClone(doc);
  function find(node){if(node.className==='Script')return node;for(const c of node.children){const v=find(c);if(v)return v;}}
  find(bad.root).properties.Source='task.delay(0.4,function()local co=coroutine.create(function()while true do end end);coroutine.resume(co)end)';
  let ticks=0;const timer=setInterval(()=>ticks++,10);
  worker.start(bad);await wait(()=>worker.state==='playing'||!worker.isRunning);await wait(()=>!worker.isRunning);
  const timedOut=worker.state;clearInterval(timer);
  worker.start(doc);await wait(()=>worker.state==='playing'||!worker.isRunning);const recovered=worker.state;
  worker.stop();find(bad.root).properties.Source='for i=1,500 do pcall(function()Instance.new("Part")end)end';
  worker.start(bad);await wait(()=>!worker.isRunning);const allocationFault=worker.state;
  worker.stop();find(bad.root).properties.Source='local f=Instance.new("Folder",workspace);f:SetAttribute("payload",{text=string.rep("x",60000)});for i=1,100 do pcall(function()local c=f:Clone();c:Destroy()end)end';
  worker.start(bad);await wait(()=>!worker.isRunning);const dataFault=worker.state;
  worker.stop();find(bad.root).properties.Source='local root=Instance.new("Folder");local n=root;for i=1,128 do n=Instance.new("Folder",n)end;pcall(function()root:Destroy()end)';
  worker.start(bad);await wait(()=>!worker.isRunning);const destroyFault=worker.state;
  worker.stop();find(bad.root).properties.Source='local root=Instance.new("Folder");local n=root;for i=1,128 do n=Instance.new("Folder",n)end;pcall(function()root:Clone()end)';
  worker.start(bad);await wait(()=>!worker.isRunning);const cloneFault=worker.state;
  worker.stop();find(bad.root).properties.Source='local n=workspace;for i=1,50 do n=Instance.new("Folder",n)end';
  worker.start(bad);await wait(()=>!worker.isRunning);const hierarchyFault=worker.state;
  worker.stop();find(bad.root).properties.Source='local r=Instance.new("RemoteEvent",workspace);r.Name="Flood";r.OnServerEvent:Connect(function()end)';
  const findStarter=node=>node.className==='StarterPlayerScripts'?node:node.children.map(findStarter).find(Boolean);
  findStarter(bad.root).children.push({id:crypto.randomUUID(),className:'LocalScript',properties:{Name:'FloodClient',Archivable:true,Enabled:true,Source:'local r=workspace:WaitForChild("Flood");for i=1,100 do r:FireServer({text=string.rep("x",40000)})end'},attributes:{},children:[]});
  worker.start(bad);await wait(()=>!worker.isRunning);const eventByteFault=worker.state;
  worker.dispose();const unchanged=JSON.stringify(serializeProject(tree.game).root)===before;tree.game.Destroy();
  return {walked,collected,stopped,timedOut,ticks,recovered,allocationFault,dataFault,destroyFault,cloneFault,hierarchyFault,eventByteFault,unchanged};
 });
 assert.ok(result.walked>2,JSON.stringify(result));assert.equal(result.collected,true);assert.equal(result.stopped,'stopped');assert.equal(result.timedOut,'timed_out');assert.ok(result.ticks>100);assert.equal(result.recovered,'playing');assert.equal(result.allocationFault,'resource_exhausted');assert.equal(result.dataFault,'resource_exhausted');assert.equal(result.destroyFault,'resource_exhausted');assert.equal(result.cloneFault,'resource_exhausted');assert.equal(result.hierarchyFault,'resource_exhausted');assert.equal(result.eventByteFault,'resource_exhausted');assert.equal(result.unchanged,true);
 console.log('Live Worker browser engine audit',result);
 const toolResult=await page.evaluate(async()=>{
  const {AgentTools}=await import('/src/bridge/agentTools.ts');
  const {PlaytestController}=await import('/src/runtime/playtest.ts');
  const {createDemoGameTree}=await import('/src/runtime/gameTree.ts');
  const tree=createDemoGameTree(),controller=new PlaytestController(tree.game);
  const tools=new AgentTools({controller,getLogs:()=>[],changed:()=>{},play:()=>controller.play(),stop:()=>controller.stop()});
  const call=(action,extra={})=>tools.execute('sbox_playtest_control',{action,...extra});
  try {
   await call('play');let status;const start=performance.now();
   do{await new Promise(r=>setTimeout(r,100));status=await call('worker_status');if(performance.now()-start>12000)throw new Error(JSON.stringify(status));}while(status.state==='starting');
   const accepted=await call('worker_command',{command:{type:'move_to',position:[0,3,10]}});
   const stop=await call('stop');return{accepted,state:status.state,isolation:status.isolation,stop:stop.state,legacy:controller.state};
  }finally{await call('worker_stop');controller.dispose();tree.game.Destroy();}
 });
 assert.equal(toolResult.state,'playing');assert.equal(toolResult.isolation,'dedicated-worker');assert.equal(toolResult.accepted.accepted,true);assert.equal(toolResult.stop,'stopped');assert.equal(toolResult.legacy,'edit');
 }
 await page.getByRole('button',{name:'Interactive Worker',exact:true}).click();
 const panel=page.getByRole('region',{name:'Interactive Worker session'});
 await panel.getByText('Interactive Worker · playing',{exact:true}).waitFor({timeout:20000});
 const position=()=>panel.getByTestId('worker-position').textContent().then(JSON.parse);
 const initial=await position();
 await panel.getByLabel('3D viewport, click to focus keyboard controls').focus();
 await page.keyboard.down('d');await page.waitForTimeout(500);await page.keyboard.up('d');await page.waitForTimeout(250);
 const moved=await position();assert.ok(moved[0]>initial[0]+2,JSON.stringify({initial,moved}));
 await panel.getByRole('button',{name:'Walk to coin',exact:true}).click();
 await panel.getByText('Coins: 10',{exact:true}).waitFor({timeout:15000});
 assert.ok(await panel.locator('canvas').count());
 await panel.getByRole('button',{name:'Stop Worker',exact:true}).click();
 await panel.getByText('Interactive Worker · stopped',{exact:true}).waitFor();
 await panel.getByRole('button',{name:'Close Worker View',exact:true}).click();
 await panel.waitFor({state:'detached'});assert.deepEqual(errors,[]);
 console.log('Live Worker UI audit passed: viewport mirror, walk/coin+10, parent stop, editor return, no page errors');
} finally{await browser.close();}
