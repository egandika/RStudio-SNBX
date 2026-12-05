import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { XMLParser, XMLValidator } from "fast-xml-parser";
const dir = await mkdtemp(resolve("node_modules/.agent-tests-"));
let controller;
const owned=[];
try {
  for (const file of [
    "runtime/runtimeCapabilities",
    "runtime/datatypes",
    "runtime/instance",
    "runtime/gameTree",
    "runtime/luauPreprocessor",
    "runtime/mockRobloxApi",
    "runtime/luaEngine",
    "runtime/character",
    "runtime/playtest",
    "viewport/physics",
    "storage/serialization",
    "storage/rbxlxImport",
    "multiplayer/session",
    "multiplayer/broadcast",
    "exporter/toRbxlx",
    "exporter/rojoCompat",
    "bridge/agentTools",
    "debug/snapshot",
    "debug/editTransactions",
    "debug/scenarioProtocol",
    "debug/runScenario",
    "debug/scenarioReplay",
    "runtime/liveWorkerSession",
    "runtime/liveWorkerProtocol",
    "runtime/isolatedPlaytest",
    "runtime/browserIsolatedPlaytest",
  ]) {
    let source = await readFile(`src/${file}.ts`, "utf8");
    source = source.replace(
      /import wasmUrl from ['"]wasmoon\/dist\/glue\.wasm\?url['"];?/,
      `const wasmUrl=${JSON.stringify(resolve("node_modules/wasmoon/dist/glue.wasm"))};`,
    );
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    });
    const path = join(dir, file + ".mjs");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      outputText.replace(/from (["'])(\.[^"']+)\1/g, 'from "$2.mjs"').replace(/import\((["'])(\.[^"']+)\1\)/g, 'import("$2.mjs")'),
    );
  }
  const load = (p) => import(pathToFileURL(join(dir, p + ".mjs")));
  const {createGameTree}=await load('runtime/gameTree');
  const {PlaytestController}=await load('runtime/playtest');
  const {Instance}=await load('runtime/instance');
  const {serializeProject,deserializeProject}=await load('storage/serialization');
  const {exportRbxlx}=await load('exporter/toRbxlx');
  const tree=createGameTree();owned.push(tree.game);
  const remote=Instance.new('RemoteEvent',tree.game.ReplicatedStorage);remote.Name='Shared';
  const module=Instance.new('ModuleScript',tree.game.ReplicatedStorage);module.Name='Realm';module.Source='return {client=game:GetService("RunService"):IsClient(),value=0}';
  const secret=Instance.new('ModuleScript',tree.game.ServerScriptService);secret.Name='Secret';secret.Source='return "private"';
  const server=Instance.new('Script',tree.game.ServerScriptService);server.Name='Lifecycle';server.Source=`
local players=game:GetService('Players')
local run=game:GetService('RunService')
assert(run:IsServer() and not run:IsClient() and players.LocalPlayer==nil)
players.RespawnTime=0.05
local module=require(game.ReplicatedStorage.Realm);assert(not module.client);module.value=99
local r=game.ReplicatedStorage.Shared
assert(not pcall(function()r:FireServer('bad')end))
assert(not pcall(function()return r.OnClientEvent end))
players.PlayerAdded:Connect(function(player)
 assert(run:IsServer());player:SetAttribute('Spawns',0)
 local stats=Instance.new('Folder',player);stats.Name='leaderstats';local score=Instance.new('IntValue',stats);score.Name='Score';score.Value=7
 player.CharacterAdded:Connect(function(char)
  assert(run:IsServer());assert(char:FindFirstChild('HumanoidRootPart') and char:FindFirstChild('Humanoid'))
  player:SetAttribute('Spawns',player:GetAttribute('Spawns')+1)
 end)
end)
r.OnServerEvent:Connect(function(player,claim)
 assert(run:IsServer() and players.LocalPlayer==nil)
 assert(player==players:GetPlayers()[1]);assert(claim=='payload-not-identity')
 r:FireClient(player,'reply');r:FireClient(player,'hidden',script.Parent.Secret)
end)
`;
  const local=Instance.new('LocalScript',tree.game.StarterPlayer.FindFirstChild('StarterPlayerScripts'));local.Name='RealmClient';local.Source=`
local run=game:GetService('RunService');local p=game.Players.LocalPlayer;assert(run:IsClient() and p)
local module=require(game.ReplicatedStorage.Realm);assert(module.client and module.value==0)
assert(not pcall(function()return game.ServerScriptService.Secret.Source end))
assert(not pcall(function()return game:GetService('ServerScriptService') end))
for _,node in ipairs(game:GetDescendants())do assert(node.ClassName~='ServerScriptService' and node.Name~='Secret')end
assert(not pcall(function()p.UserId=99 end));assert(not pcall(function()game.Players.LocalPlayer=p end))
assert(not pcall(function()p:LoadCharacter()end));assert(not pcall(function()return script.Source end));assert(not pcall(function()script.Source='print(1)' end))
local r=game.ReplicatedStorage.Shared
assert(not pcall(function()return r.OnServerEvent end));assert(not pcall(function()r:FireAllClients('bad')end))
r.OnClientEvent:Connect(function(kind,value)
 assert(run:IsClient());if kind=='hidden' then assert(value==nil);print('private reference filtered')else task.wait(0.01);assert(run:IsClient());print('client callback preserved')end
end)
task.spawn(function()assert(run:IsClient());print('spawn client')end)
task.defer(function()assert(run:IsClient());print('defer client')end)
task.delay(0.02,function()assert(run:IsClient());print('delay client')end)
r:FireServer('payload-not-identity')
`;
  controller=new PlaytestController(tree.game,{manualTime:true});controller.configureMultiplayer({id:'combined',name:'Player1',userId:1,role:'server',room:'stage7-combined-'+crypto.randomUUID()});await controller.play();
  const player=controller.character.player,first=controller.character;
  for(let i=0;i<12;i++)controller.engine.step(1/60);
  assert.deepEqual(controller.logs.filter(l=>l.type==='error'),[],JSON.stringify(controller.logs));
  for(const text of ['private reference filtered','client callback preserved','spawn client','defer client','delay client'])assert.ok(controller.logs.some(l=>l.message===text),text);
  assert.equal(player.GetAttribute('Spawns'),1);
  let removing=0,added=0;player.CharacterRemoving.Connect(char=>{removing++;assert.equal(char,player.Character);assert.equal(char.IsDestroyed(),false);});player.CharacterAdded.Connect(()=>added++);
  first.humanoid.Health=0;
  for(let i=0;i<10;i++)controller.engine.step(1/60);
  assert.notEqual(controller.character,first);assert.equal(first.model.IsDestroyed(),true);assert.equal(controller.character.player,player);assert.equal(player.FindFirstChild('leaderstats').FindFirstChild('Score').Value,7);
  assert.equal(removing,1);assert.equal(added,1);assert.equal(player.GetAttribute('Spawns'),2);
  controller.game.Players.CharacterAutoLoads=false;const dead=controller.character;dead.humanoid.Health=0;
  for(let i=0;i<30;i++)controller.engine.step(1/60);assert.equal(controller.character,dead);
  await controller.engine.execute('local p=game.Players:GetPlayers()[1];local c=p:LoadCharacterAsync();assert(c.HumanoidRootPart and c.Humanoid);print("manual load full rig")','ManualSpawn');
  controller.engine.step(1/60);assert.notEqual(controller.character,dead);assert.equal(controller.character.player,player);assert.equal(player.GetAttribute('Spawns'),3);
  controller.character.root.Destroy();controller.engine.step(1/60);assert.equal(controller.character.model.PrimaryPart,null);serializeProject(controller.game);
  controller.character.model.Destroy();controller.engine.step(1/60);assert.equal(player.Character,null);serializeProject(controller.game);
  await controller.engine.execute('game.Players:GetPlayers()[1]:LoadCharacter()');controller.engine.step(1/60);assert.ok(controller.character.root);assert.equal(player.GetAttribute('Spawns'),4);
  let removingPlayer=0,removedChild=0;controller.game.Players.PlayerRemoving.Connect(p=>{if(p===player){removingPlayer++;assert.equal(p.Parent,controller.game.Players);assert.equal(removedChild,0);}});controller.game.Players.ChildRemoved.Connect(p=>{if(p===player)removedChild++;});
  const engine=controller.engine;controller.stop();assert.equal(removingPlayer,1);assert.equal(removedChild,1);assert.equal(player.IsDestroyed(),true);assert.throws(()=>player.LoadCharacter(),/active/);assert.throws(()=>engine.step(1/60),/not ready/);
  const manual=createGameTree();owned.push(manual.game);manual.game.Players.CharacterAutoLoads=false;manual.game.Players.RespawnTime=0;
  const noCharacter=new PlaytestController(manual.game,{manualTime:true});
  try{await noCharacter.play();assert.equal(noCharacter.character,undefined);assert.equal(noCharacter.game.Players.GetPlayers().length,1);await noCharacter.engine.execute('game.Players:GetPlayers()[1]:LoadCharacter()');assert.ok(noCharacter.character.root);for(let i=0;i<70;i++)noCharacter.character.humanoid.Health=0,noCharacter.engine.step(1/60);assert.deepEqual(noCharacter.logs.filter(l=>l.type==='error'),[]);}finally{noCharacter.dispose();}
  const rapid=new PlaytestController(manual.game,{manualTime:true});
  try{await rapid.play();await rapid.engine.execute('game.Players:GetPlayers()[1]:LoadCharacter();game.Players.CharacterAutoLoads=true');for(let i=0;i<70;i++){rapid.character.humanoid.Health=0;rapid.engine.step(1/60);}assert.equal(rapid.logs.filter(l=>l.type==='error'&&l.message.includes('resource limit')).length,1);assert.ok(rapid.game.Workspace.GetDescendants().length<30);}finally{rapid.dispose();}
  const roundtrip=deserializeProject(serializeProject(manual.game));assert.equal(roundtrip.Players.CharacterAutoLoads,false);assert.equal(roundtrip.Players.RespawnTime,0);roundtrip.Destroy();assert.ok(exportRbxlx(manual.game,{allowLossy:true}).includes('name="CharacterAutoLoads">false'));
  console.log('Stage 7 runtime audit passed: Script/LocalScript realms, callback/task context, per-realm require cache, private service/ref filtering, remote direction and sender, full-rig auto/manual respawn, stable Player/stats, lifecycle ordering, AutoLoads=false, stop cleanup and persistence. Emulator only.');
}finally{controller?.dispose();for(const g of owned)if(!g.IsDestroyed())g.Destroy();await rm(dir,{recursive:true,force:true});}
