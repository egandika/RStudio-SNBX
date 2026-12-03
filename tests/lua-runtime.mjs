import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import ts from 'typescript';
const dir = await mkdtemp(resolve('node_modules/.lua-tests-'));
let engine;
const sleep = ms => new Promise(r => setTimeout(r, ms));
try {
  for (const name of ['datatypes', 'instance', 'gameTree', 'luauPreprocessor', 'mockRobloxApi', 'luaEngine']) {
    let source = await readFile(`src/runtime/${name}.ts`, 'utf8');
    source = source.replace(/import wasmUrl from ['"]wasmoon\/dist\/glue\.wasm\?url['"];?/, `const wasmUrl = ${JSON.stringify(resolve('node_modules/wasmoon/dist/glue.wasm'))};`);
    const { outputText } = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
    await writeFile(join(dir, name+'.mjs'), outputText.replace(/from (["'])\.\/(\w+)\1/g, 'from "./$2.mjs"'));
  }
  const { LuaEngine } = await import(pathToFileURL(join(dir, 'luaEngine.mjs')));
  const { preprocessLuau } = await import(pathToFileURL(join(dir, 'luauPreprocessor.mjs')));
  assert.equal(preprocessLuau('-- x += 2\nlocal text = \"a: number += continue\"'), '-- x += 2\nlocal text = \"a: number += continue\"');
  assert.throws(() => preprocessLuau('continue'), /outside a loop/);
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
  console.log('Lua integration tests passed.');
} finally { engine?.dispose(); await rm(dir,{recursive:true,force:true}); }
