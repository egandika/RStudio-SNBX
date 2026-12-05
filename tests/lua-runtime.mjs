import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
const dir = await mkdtemp(resolve('node_modules/.lua-tests-'));
let engine;
const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  for (const name of ['runtimeCapabilities', 'datatypes', 'instance', 'gameTree', 'luauPreprocessor', 'mockRobloxApi', 'luaEngine']) {
    let source = await readFile(`src/runtime/${name}.ts`, 'utf8');
    source = source.replace(/import wasmUrl from ['"]wasmoon\/dist\/glue\.wasm\?url['"];?/, `const wasmUrl = ${JSON.stringify(resolve('node_modules/wasmoon/dist/glue.wasm'))};`);
    const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
    await writeFile(join(dir, name+'.mjs'), outputText.replace(/from (["'])\.\/(\w+)\1/g, 'from "./$2.mjs"'));
  }
  const { LuaEngine } = await import(pathToFileURL(join(dir, 'luaEngine.mjs')));
  const { preprocessLuau } = await import(pathToFileURL(join(dir, 'luauPreprocessor.mjs')));
  assert.equal(preprocessLuau('-- x += 2\nlocal text = \"a: number += continue\"'), '-- x += 2\nlocal text = \"a: number += continue\"');
  assert.throws(() => preprocessLuau('continue'), /outside a loop/);
  assert.equal(preprocessLuau('local v=(thing :: Vector3).X'), 'local v=(thing ).X');
  assert.equal(preprocessLuau('local text="x :: Vector3" -- :: Model'), 'local text="x :: Vector3" -- :: Model');
  assert.throws(()=>preprocessLuau('local x=(v :: {x:number})'), /named Luau/);
  assert.throws(()=>preprocessLuau('local x=(v :: A | B)'), /Complex Luau/);
  const { createGameTree } = await import(pathToFileURL(join(dir, 'gameTree.mjs')));
  const { Instance } = await import(pathToFileURL(join(dir, 'instance.mjs')));
  const tree = createGameTree();
  engine = new LuaEngine({game:tree.game, frameMilliseconds:5});
  engine.Output.Connect(log => console.log(`[${log.type}] ${log.scriptName}: ${log.message}`));
  const script = Instance.new('Script', tree.workspace); script.Name='Integration';
  script.Source=`
local part = Instance.new("Part", script.Parent)
part.Name = "TouchTarget"
part.Position = Vector3.new(1,2,3) + Vector3.one * 2
assert(part.Position == Vector3.new(3,4,5))
assert(typeof(part) == "Instance")
local stats = Instance.new("Folder", part)
stats.Name = "leaderstats"
local Coins = Instance.new("IntValue", stats)
Coins.Name = "Coins"
Coins.Value += 10
part.Touched:Connect(function(hit: BasePart)
  Coins.Value += 10
  print("touched", hit.Name, Coins.Value)
  task.wait(0.02)
  print("callback resumed")
end)
local a = 2
 a *= 3 + 4
 assert(a == 14)
 a -= 2; a /= 2; assert(a == 6)
 local text = "a"; text ..= "b" .. "c"; assert(text == "abc")
 local reps=0
 repeat reps += 1 until reps == 3
 local w=0
 while w < 3 do w += 1; if w == 2 then continue end end
 assert(w==3)
 assert(Enum.Material.Neon.Name=="Neon")
 assert(CFrame.new(1,2,3) + Vector3.one == CFrame.new(2,3,4))
 local sum: number = 0
for i=1,5 do
  if i == 3 then continue end
  local j = i
  sum += j
end
assert(sum == 12)
local f = function(hit: BasePart, dt: number): boolean
  return hit ~= nil and dt > 0
end
assert(f(part, 1))
print("before")
task.spawn(function() task.wait(0.01); print("spawned") end)
task.delay(0.02, function() warn("delayed") end)
task.wait(0.04)
print("after")
`;
  await engine.runScript(script);
  assert.equal(engine.logs.filter(l=>l.type==='error').length,0);
  const other=Instance.new('LocalScript',tree.game.StarterPlayer); other.Name='Other';
  other.Source='task.wait(0.01); assert(script.Name=="Other"); print("isolated", script.Parent.Name)';
  await engine.runScript(other);
  const part=tree.workspace.FindFirstChild('TouchTarget'); assert.ok(part);
  part.Touched.Fire(tree.baseplate);
  await sleep(130);
  assert.equal(part.FindFirstChild('leaderstats').FindFirstChild('Coins').Value,20);
  for (const word of ['before','spawned','delayed','after','callback resumed']) assert.ok(engine.logs.some(l=>l.message===word),word);
  const module=Instance.new('ModuleScript', tree.game.ReplicatedStorage); module.Name='Counter';
  module.Source='print("module executed"); task.wait(0.01); return {value=42}';
  await engine.execute(`local m=game:GetService("ReplicatedStorage"):FindFirstChild("Counter")
local a=require(m); assert(a==require(m)); assert(a.value==42); print("required")`, 'Modules');
  await sleep(60);
  assert.ok(engine.logs.some(l=>l.message==='required'));
  assert.equal(engine.logs.filter(l=>l.message==='module executed').length,1);
  await engine.execute(`
local p=workspace:FindFirstChild("TouchTarget")
local c=game:GetService("CollectionService")
c:AddTag(p,"Test"); assert(c:HasTag(p,"Test")); assert(#c:GetTagged("Test")==1)
c:RemoveTag(p,"Test"); assert(not c:HasTag(p,"Test"))
local r=game:GetService("RunService")
assert(r:IsServer() and r:IsStudio() and not r:IsClient())
local elapsed=r.Heartbeat:Wait(); assert(elapsed>0)
local tw=game:GetService("TweenService"):Create(p,TweenInfo.new(0.08,Enum.EasingStyle.Linear),{Transparency=1,Position=Vector3.new(10,20,30),Color=Color3.new(1,0,0)})
tw:Play(); task.wait(0.03); assert(p.Transparency>0 and p.Transparency<1)
tw:Pause(); local value=p.Transparency; task.wait(0.02); assert(p.Transparency==value)
tw:Play(); local state=tw.Completed:Wait(); assert(state==Enum.PlaybackState.Completed)
assert(p.Position==Vector3.new(10,20,30)); assert(p.Transparency==1); print("tween complete")
`, 'Services');
  await sleep(220);
  assert.ok(engine.logs.some(l=>l.message==='tween complete'));
  await engine.execute(`
local p=workspace:FindFirstChild("TouchTarget")
local tween=game:GetService("TweenService"):Create(p,TweenInfo.new(0.5),{Transparency=0})
local done=false
local conn=tween.Completed:Connect(function(state) assert(state==Enum.PlaybackState.Cancelled); done=true end)
tween:Play(); task.wait(0.01); tween:Cancel(); task.wait(0.01); assert(done)
conn:Disconnect(); assert(not conn.Connected)
local child=Instance.new("Folder",workspace); child.Parent=nil; assert(child.Parent==nil)
print("cancelled")
`, 'Cancellation');
  await sleep(90);
  assert.ok(engine.logs.some(l=>l.message==='cancelled'));
  await engine.execute('local elapsed=task.wait(1); assert(elapsed>=1); print("one second resumed")','LongWait');
  assert.ok(!engine.logs.some(l=>l.message==='one second resumed'));
  await sleep(1080);
  assert.ok(engine.logs.some(l=>l.message==='one second resumed'));
  await engine.execute('task.wait(0.01)\nerror("intentional failure")','BrokenScript');
  await sleep(40);
  assert.ok(engine.logs.some(l=>l.type==='error' && l.scriptName==='BrokenScript' && l.line===2));
  assert.equal(engine.logs.filter(l=>l.type==='error' && l.scriptName!=='BrokenScript').length,0);
  await engine.execute(`
local victim
 task.defer(function() task.cancel(victim) end)
 victim=task.defer(function() error("cancelled ready task ran") end)
local p=workspace.TouchTarget
local waiter=task.spawn(function() p.Touched:Wait(); error("cancelled signal waiter ran") end)
task.wait(0.02)
task.cancel(waiter)
p.Name="TouchTarget"
task.wait(0.02)
print("scheduler cancellation regression passed")
`, 'SchedulerAudit');
  await sleep(30); part.Touched.Fire(part);
  await sleep(70);
  assert.equal(engine.logs.filter(l=>l.type==='error' && l.scriptName==='SchedulerAudit').length,0);
  assert.ok(engine.logs.some(l=>l.message==='scheduler cancellation regression passed'));
  await engine.execute(`
local text=Instance.new("StringValue",workspace)
text.Value="@rbx:1";assert(text.Value=="@rbx:1")
text.Value="@@rbx:2";assert(text.Value=="@@rbx:2")
workspace:SetAttribute("literal","@rbx:1");assert(workspace:GetAttribute("literal")=="@rbx:1")
assert(not pcall(function() text.Value=42 end))
assert(not pcall(function() workspace.Position=Vector3.zero end))
assert(not pcall(function() workspace.Parent="bad" end))
assert(not pcall(function() workspace._children={} end))
assert(not pcall(function() Enum.Material.Neon.Name="Changed" end))
assert(Enum.Material.Neon.Name=="Neon")
print("literal handle strings preserved")
`, 'HandleAudit');
  assert.equal(engine.logs.filter(l=>l.type==='error' && l.scriptName==='HandleAudit').length,0);
  await engine.execute(`
local order={"before"}
task.defer(function() table.insert(order,"deferred") end)
task.spawn(function() table.insert(order,"spawned") end)
table.insert(order,"after")
assert(table.concat(order,",")=="before,spawned,after")
task.wait()
assert(table.concat(order,",")=="before,spawned,after,deferred")
assert(not pcall(function() return workspace.DefinitelyMissingMember end))
assert(workspace.Parent==game and game.Parent==nil)
assert(not pcall(function() workspace.ChildAdded:Fire(workspace) end))
assert(not pcall(function() workspace.ChildAdded:DisconnectAll() end))
assert(not pcall(function() workspace.ChildAdded.Fire=function() end end))
assert(select("#",CFrame.new():GetComponents())==12)
assert(select("#",CFrame.new():ToEulerAnglesXYZ())==3)
local co=coroutine.create(function(a,b,c) assert(a==1 and b==nil and c==3);task.wait();print("spawn continuation passed") end)
task.spawn(co,1,nil,3)
local nested={}
task.spawn(function() table.insert(nested,1);task.spawn(function() table.insert(nested,2) end);table.insert(nested,3) end)
assert(table.concat(nested,",")=="1,2,3")
local x,y,z=CFrame.new(1,2,3):GetComponents();assert(x==1 and y==2 and z==3)
local ok=pcall(function() task.cancel(coroutine.running()) end);assert(not ok)
print("stage one conformance passed")
`, 'StageOne');
  await sleep(80);
  assert.equal(engine.logs.filter(l=>l.type==='error' && l.scriptName==='StageOne').length,0);
  assert.ok(engine.logs.some(l=>l.message==='stage one conformance passed'));
  await engine.execute(`
local info=TweenInfo.new()
assert(typeof(info)=="TweenInfo")
assert(info.Time==1 and info.EasingStyle==Enum.EasingStyle.Quad)
assert(info.EasingDirection==Enum.EasingDirection.Out)
assert(typeof(info.EasingStyle)=="EnumItem")
assert(info.EasingStyle.EnumType==Enum.EasingStyle)
assert(not pcall(function() info.Time=7 end))
assert(not pcall(function() TweenInfo.new(1,"Quad") end))
assert(not pcall(function() TweenInfo.new(1,Enum.Material.Neon) end))
local p=Instance.new("Part")
local t=game:GetService("TweenService"):Create(p,TweenInfo.new(0),{Transparency=1})
assert(t.PlaybackState==Enum.PlaybackState.Begin)
t.Completed:Connect(function(state) assert(state==Enum.PlaybackState.Completed); print("typed tween completed") end)
t:Play()
print("typed tween fields passed")
`, 'TweenTypes');
  await sleep(80);
  assert.equal(engine.logs.filter(l=>l.type==='error' && l.scriptName==='TweenTypes').length,0);
  assert.ok(engine.logs.some(l=>l.message==='typed tween completed'));
  const limited = new LuaEngine({game:tree.game, maxMemoryBytes:8*1024*1024, maxQueuedTasks:8, maxLogChars:128, maxSourceBytes:2048, maxPendingEvents:4});
  try {
    await limited.initialize();
    assert.equal(limited.getResourceSnapshot().luaMemoryLimitBytes,8*1024*1024);
    await limited.execute('math.floor=nil; _G.privateValue=42','PrivateA');
    await limited.execute('assert(type(math.floor)=="function" and _G.privateValue==nil)','PrivateB');
    assert.equal(limited.logs.filter(l=>l.type==='error').length,0);
    await assert.rejects(limited.execute('x'.repeat(2049)), /source.*limit/i);
    const emitter=Instance.new('Part',tree.workspace);emitter.Name='ResourceEmitter';
    await limited.execute('workspace.ResourceEmitter.Touched:Connect(function() end)', 'EventBound');
    for(let i=0;i<20;i++)emitter.Touched.Fire(emitter);
    assert.equal(limited.getResourceSnapshot().pendingHostEvents,4);
    assert.equal(limited.getResourceSnapshot().droppedHostEvents,16);
    limited.flushEvents();
    await limited.execute(`
assert(__pump==nil and __rbx_call==nil and __clock==nil)
assert(load==nil and debug==nil and io==nil and package==nil)
assert(_G.__launch==nil)
assert(rawget(workspace,'__id')==nil)
assert(not pcall(function() rawset(workspace,'__id',1) end))
assert(not pcall(function() setmetatable(workspace,{}) end))
local ok=pcall(function() return string.rep("x",12*1024*1024) end)
assert(not ok, "Lua allocator must reject allocation beyond ceiling")
print("memory quota passed")
local accepted=0
for i=1,32 do if pcall(function() task.delay(60,function() end) end) then accepted=accepted+1 end end
assert(accepted<=8, "task queue must be bounded")
print("task quota passed")
print(string.rep("x",500))
`, 'ResourceAudit');
    await sleep(50);
    assert.ok(limited.logs.some(l=>l.message==='memory quota passed'));
    assert.ok(limited.logs.some(l=>l.message==='task quota passed'));
    assert.ok(limited.logs.every(l=>l.message.length<=128));
    assert.equal(limited.getResourceSnapshot().isolation,'main-thread-cooperative');
    assert.equal(limited.getResourceSnapshot().safeForUntrustedCode,false);
  } finally {limited.dispose();}
  const {MockRobloxApi}=await import(pathToFileURL(join(dir,'mockRobloxApi.mjs')));
  const {Signal,Vector3}=await import(pathToFileURL(join(dir,'datatypes.mjs')));
  const boundary=new MockRobloxApi(tree.game,{enqueue:()=>{},moduleSource:()=>''});
  const functions=new Map();
  boundary.install({global:{set:(name,value)=>functions.set(name,value)},doStringSync:()=>{}});
  const signal=new Signal();
  const signalId=Number(boundary.reference(signal).match(/\d+/)[0]);
  for(let i=0;i<2048;i++)functions.get('__rbx_subscribe')(signalId,i,false);
  assert.throws(()=>functions.get('__rbx_subscribe')(signalId,2049,false),/subscription resource limit/);
  const operand=new Vector3(1,2,3);let arithmeticCalls=0,getterCalls=0;
  operand.add=()=>{arithmeticCalls++;return new Vector3(2,3,4);};
  Object.defineProperty(operand,'Unit',{get(){getterCalls++;return new Vector3(1,0,0);}});
  const operandId=Number(boundary.reference(operand).match(/\d+/)[0]);
  const untouchedSignal=new Signal();
  const untouchedSignalId=Number(boundary.reference(untouchedSignal).match(/\d+/)[0]);
  let exhausted=false;
  for(let i=0;i<10001;i++) {try{boundary.reference(new Vector3(i,0,0));}catch(error){assert.match(String(error),/handle resource limit/);exhausted=true;break;}}
  assert.equal(exhausted,true);
  assert.throws(()=>functions.get('__rbx_op')('add',`@rbx:${operandId}`,`@rbx:${operandId}`),/handle resource limit/);
  assert.equal(arithmeticCalls,0,'Arithmetic must reject before invoking allocating datatype operation');
  assert.throws(()=>functions.get('__rbx_get')(operandId,'Unit'),/handle resource limit/);
  assert.equal(getterCalls,0,'Property read must reject before invoking allocating getter');
  assert.throws(()=>functions.get('__rbx_subscribe')(untouchedSignalId,9999,false),/handle resource limit/);
  assert.equal(untouchedSignal.ConnectionCount,0,'Denied subscription must not attach a listener');
  assert.equal(functions.get('__rbx_op')('eq',`@rbx:${operandId}`,`@rbx:${operandId}`),'true','Equality requires no result handle');
  boundary.dispose();
  assert.throws(()=>new LuaEngine({maxMemoryBytes:Number.NaN}), /Resource limit/);
  assert.throws(()=>new LuaEngine({maxQueuedTasks:0}), /Resource limit/);
  const allocationEngine=new LuaEngine({game:tree.game,maxScriptInstances:6,maxTweens:2,maxTagNames:2,maxTagAssociations:2});
  try {
    await allocationEngine.execute(`
local folder=Instance.new("Folder")
Instance.new("Part",folder)
Instance.new("Part",folder)
local clone=folder:Clone()
assert(clone and #clone:GetChildren()==2)
assert(not pcall(function() folder:Clone() end),"Clone must preflight whole subtree")
assert(not pcall(function() Instance.new("Part",workspace) end),"new must reject before parenting")
assert(#folder:GetChildren()==2 and #clone:GetChildren()==2)
folder.Archivable=false;assert(folder:Clone()==nil)
local tags=game:GetService("CollectionService")
local tagOk,tagError=pcall(function() tags:AddTag(workspace,string.rep("é",65)) end)
assert(not tagOk and string.find(tostring(tagError),"Tag name"))
tags:AddTag(workspace,"one");tags:AddTag(workspace,"one")
tags:AddTag(workspace,"two")
assert(not pcall(function() tags:AddTag(workspace,"three") end))
assert(not pcall(function() tags:AddTag(game,"one") end))
tags:RemoveTag(workspace,"one");tags:AddTag(game,"one")
assert(tags:HasTag(game,"one"))
local ts=game:GetService("TweenService")
local p=workspace:FindFirstChild("TouchTarget")
local t=ts:Create(p,TweenInfo.new(0),{Transparency=0})
ts:Create(p,TweenInfo.new(0),{Transparency=1})
assert(not pcall(function() ts:Create(p,TweenInfo.new(0),{Transparency=0}) end))
assert(not pcall(function() t.goals={} end))
assert(not pcall(function() return t.target end))
assert(not pcall(function() t:update(1) end))
print("allocation quotas passed")
`, 'AllocationLimits');
    await sleep(30);
    assert.ok(allocationEngine.logs.some(l=>l.message==='allocation quotas passed'),JSON.stringify(allocationEngine.logs));
    const budget=allocationEngine.getResourceSnapshot().allocations;
    assert.equal(budget.instances.used,6);assert.equal(budget.tweens.used,2);assert.equal(budget.tagNames.used,2);assert.equal(budget.tagAssociations.used,2);assert.ok(budget.limitHits>=6);
  } finally {allocationEngine.dispose();}
  const dataEngine=new LuaEngine({game:tree.game,maxScriptDataBytes:4096});
  try {
    await dataEngine.execute(`
local f=Instance.new("Folder")
f:SetAttribute("payload",{text=string.rep("x",1600),nested={answer=42}})
local before=f:GetAttribute("payload")
assert(not pcall(function() f:SetAttribute("tooBig",string.rep("x",5000)) end),"data write must fit remaining budget")
assert(f:GetAttribute("tooBig")==nil)
local c=f:Clone();assert(c:GetAttribute("payload").nested.answer==42)
assert(not pcall(function() f:Clone() end),"clone data must preflight remaining budget")
f:SetAttribute("payload",nil);assert(f:GetAttribute("payload")==nil)
local value=Instance.new("StringValue")
assert(not pcall(function() value.Value=string.rep("z",5000) end))
assert(value.Value=="")
local cycle={};cycle.self=cycle
assert(not pcall(function() f:SetAttribute("cycle",cycle) end))
local deep={};local current=deep
for i=1,30 do current.next={};current=current.next end
assert(not pcall(function() f:SetAttribute("deep",deep) end))
local wide={};for i=1,4100 do wide[i]=i end
assert(not pcall(function() f:SetAttribute("wide",wide) end))
assert(f:GetAttribute("cycle")==nil and f:GetAttribute("deep")==nil and f:GetAttribute("wide")==nil)
print("data quotas passed")
`, 'DataLimits');
    await sleep(20);
    assert.ok(dataEngine.logs.some(l=>l.message==='data quotas passed'),JSON.stringify(dataEngine.logs));
    assert.ok(dataEngine.getResourceSnapshot().allocations.data.limitHits>=3);
  } finally {dataEngine.dispose();}
  const hostWide=Instance.new('Folder',tree.workspace);hostWide.Name='HostWide';
  for(let i=0;i<4097;i++)Instance.new('Folder',hostWide);
  const queryEngine=new LuaEngine({game:tree.game});
  try {
    await queryEngine.execute(`
local f=workspace.HostWide
assert(not pcall(function() f:GetChildren() end))
assert(not pcall(function() f:GetDescendants() end))
assert(not pcall(function() f:FindFirstChild("missing",true) end))
assert(not pcall(function() f:FindFirstChildWhichIsA("Part",true) end))
assert(f:FindFirstChildOfClass("Folder")~=nil)
print("tree query limits passed")
`, 'TreeQueryLimits');
    await sleep(20);
    assert.ok(queryEngine.logs.some(l=>l.message==='tree query limits passed'),JSON.stringify(queryEngine.logs));
    assert.ok(queryEngine.getResourceSnapshot().allocations.data.limitHits>=4);
  }finally{queryEngine.dispose();hostWide.Destroy();}
  const ancestorChain=[Instance.new('Folder',tree.workspace)];
  for(let i=0;i<4200;i++)ancestorChain.push(Instance.new('Folder',ancestorChain[ancestorChain.length-1]));
  tree.workspace.SetAttribute('DeepLeaf',ancestorChain[ancestorChain.length-1]);
  const ancestorEngine=new LuaEngine({game:tree.game});
  try {
    await ancestorEngine.execute(`
local leaf=workspace:GetAttribute("DeepLeaf")
assert(leaf:FindFirstAncestorOfClass("Folder")==leaf.Parent)
assert(not pcall(function() leaf:FindFirstAncestor("missing") end))
assert(not pcall(function() leaf:FindFirstAncestorOfClass("Part") end))
assert(not pcall(function() leaf:FindFirstAncestorWhichIsA("BasePart") end))
assert(not pcall(function() leaf:IsDescendantOf(workspace) end))
assert(not pcall(function() workspace:IsAncestorOf(leaf) end))
assert(not pcall(function() leaf:GetDataModel() end))
local moving=Instance.new("Folder",workspace)
assert(not pcall(function() moving.Parent=leaf end))
assert(moving.Parent==workspace)
moving:Destroy()
print("ancestor limits passed")
`, 'AncestorLimits');
    await sleep(20);
    assert.ok(ancestorEngine.logs.some(l=>l.message==='ancestor limits passed'),JSON.stringify(ancestorEngine.logs));
    assert.ok(ancestorEngine.getResourceSnapshot().allocations.data.limitHits>=7);
  }finally{
    ancestorEngine.dispose();tree.workspace.SetAttribute('DeepLeaf',undefined);
    for(let i=ancestorChain.length-1;i>=0;i--)ancestorChain[i].Destroy();
  }
  const destroyChain=[Instance.new('Folder',tree.workspace)];
  for(let i=0;i<128;i++)destroyChain.push(Instance.new('Folder',destroyChain[destroyChain.length-1]));
  tree.workspace.SetAttribute('DestroyRoot',destroyChain[0]);
  const destroyEngine=new LuaEngine({game:tree.game});
  try{
    await destroyEngine.execute(`
local root=workspace:GetAttribute("DestroyRoot")
assert(not pcall(function()root:Destroy()end))
assert(not root:IsDestroyed() and root.Parent==workspace)
local small=Instance.new("Folder",workspace)
local child=Instance.new("Part",small)
small:Destroy()
assert(small:IsDestroyed() and child:IsDestroyed() and child.Parent==nil)
print("destroy limits passed")
`, 'DestroyLimits');
    await sleep(20);
    assert.ok(destroyEngine.logs.some(l=>l.message==='destroy limits passed'),JSON.stringify(destroyEngine.logs));
    assert.ok(destroyEngine.getResourceSnapshot().allocations.data.limitHits>=1);
  }finally{
    destroyEngine.dispose();tree.workspace.SetAttribute('DestroyRoot',undefined);
    for(let i=destroyChain.length-1;i>=0;i--)destroyChain[i].Destroy();
  }
  const eventEmitter=Instance.new('Part',tree.workspace);eventEmitter.Name='ByteEvents';
  const eventEngine=new LuaEngine({game:tree.game,frameMilliseconds:1000});
  try{
    await eventEngine.execute('workspace.ByteEvents.Touched:Connect(function(payload) assert(#payload.text==40000) end)','EventBytes');
    const payload={text:'x'.repeat(40000)};
    for(let i=0;i<100;i++)eventEmitter.Touched.Fire(payload);
    let snapshot=eventEngine.getResourceSnapshot();
    assert.ok(snapshot.pendingHostEventBytes<=2*1024*1024);
    assert.ok(snapshot.pendingHostEvents<100&&snapshot.pendingHostEvents>0);
    assert.ok(snapshot.droppedHostEvents>0);
    payload.text='mutated';
    eventEngine.flushEvents();
    snapshot=eventEngine.getResourceSnapshot();assert.equal(snapshot.pendingHostEventBytes,0);
    assert.equal(eventEngine.logs.filter(l=>l.type==='error').length,0,'Queued payload must be snapshotted before sender mutation');
    eventEmitter.Touched.Fire({text:'x'.repeat(70000)});
    assert.equal(eventEngine.getResourceSnapshot().pendingHostEvents,0,'Oversize event denied before retention');
    eventEngine.dispose();assert.equal(eventEngine.getResourceSnapshot().pendingHostEventBytes,0);
  }finally{eventEngine.dispose();eventEmitter.Destroy();}
  console.log('Lua integration tests passed, including structured data, hierarchy, Destroy and event byte bounds.');
} finally { engine?.dispose(); await rm(dir,{recursive:true,force:true}); }
