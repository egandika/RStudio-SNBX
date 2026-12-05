import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
const dir=await mkdtemp(resolve('node_modules/.playtest-tests-'));
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let controller;
try{
  for(const file of ['runtime/runtimeCapabilities','runtime/datatypes','runtime/instance','runtime/gameTree','runtime/luauPreprocessor','runtime/mockRobloxApi','runtime/luaEngine','runtime/character','runtime/playtest','viewport/physics','storage/serialization','multiplayer/session','multiplayer/broadcast']){
    let source=await readFile('src/'+file+'.ts','utf8');
    source=source.replace(/import wasmUrl from ['"]wasmoon\/dist\/glue\.wasm\?url['"];?/,`const wasmUrl=${JSON.stringify(resolve('node_modules/wasmoon/dist/glue.wasm'))};`);
    let {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});
    outputText=outputText.replace(/from (["'])(\.[^"']+)\1/g,'from "$2.mjs"');
    const path=join(dir,file+'.mjs');await mkdir(dirname(path),{recursive:true});await writeFile(path,outputText);
  }
  const load=p=>import(pathToFileURL(join(dir,p+'.mjs')));
  const {Vector3}=await load('runtime/datatypes');
  const {Instance}=await load('runtime/instance');
  const {createGameTree}=await load('runtime/gameTree');
  const {PhysicsWorld}=await load('viewport/physics');
  const {PlaytestController,cloneGameTree}=await load('runtime/playtest');
  const {CharacterController}=await load('runtime/character');
  const tree=createGameTree();
  const nested={scores:[1,2],reference:tree.baseplate,table:Object.assign(Object.create(null),{value:1})};tree.game.SetAttribute('nested',nested);
  const isolated=cloneGameTree(tree.game);const isolatedValue=isolated.GetAttribute('nested');
  isolatedValue.scores.push(3);assert.deepEqual(nested.scores,[1,2]);isolatedValue.table.value=2;assert.equal(nested.table.value,1);
  assert.equal(isolatedValue.reference,isolated.Workspace.FindFirstChild('Baseplate'));isolated.Destroy();

  const staticA=Instance.new('Part',tree.workspace),staticB=Instance.new('Part',tree.workspace);
  staticA.Anchored=staticB.Anchored=true;staticA.Position=staticB.Position=new Vector3(100,100,100);
  let staticTouches=0;staticA.Touched.Connect(()=>staticTouches++);
  const staticWorld=new PhysicsWorld(tree.workspace);staticWorld.step(1/120);assert.equal(staticTouches,0);
  staticB.Position=new Vector3(101,100,100);staticWorld.step(1/120);assert.equal(staticTouches,0);
  staticA.Destroy();staticB.Destroy();staticWorld.dispose();
  const floor=tree.baseplate;
  const falling=Instance.new('Part',tree.workspace);falling.Name='Falling';falling.Size=new Vector3(2,2,2);falling.Position=new Vector3(12,12,0);
  const sensor=Instance.new('Part',tree.workspace);sensor.Name='Sensor';sensor.Size=new Vector3(4,4,4);sensor.Position=new Vector3(12,2,0);sensor.Anchored=true;sensor.CanCollide=false;
  let touched=0,ended=0;
  sensor.Touched.Connect(p=>{if(p===falling)touched++;});sensor.TouchEnded.Connect(p=>{if(p===falling)ended++;});
  const world=new PhysicsWorld(tree.workspace);
  for(let i=0;i<240;i++)world.step(1/120);
  assert.ok(Math.abs(falling.Position.Y-1)<0.01,'lands at top of baseplate');assert.ok(world.isGrounded(falling));
  assert.equal(touched,1);assert.ok(falling.GetTouchingParts().includes(sensor));
  falling.Position=new Vector3(40,1,0);world.step(1/120);assert.equal(ended,1);
  const wall=Instance.new('Part',tree.workspace);wall.Anchored=true;wall.Size=new Vector3(0.1,20,20);wall.Position=new Vector3(50,10,0);
  falling.Position=new Vector3(45,1,0);world.setVelocity(falling,new Vector3(1000,0,0));world.step(1/120);assert.ok(falling.Position.X<49.01,'swept wall test prevents tunnelling');
  wall.Destroy();
  const character=new CharacterController(tree.game,world);character.publish();
  assert.equal(character.player.Character,character.model);assert.equal(character.model.FindFirstChild('HumanoidRootPart'),character.root);
  for(let i=0;i<120;i++){character.beforeStep(1/120);world.step(1/120);character.syncBody();}
  assert.ok(world.isGrounded(character.root));assert.ok(character.root.Position.Y>=3,'rig feet do not sink into floor');
  assert.ok(character.botJump());let maxY=character.root.Position.Y;
  for(let i=0;i<150;i++){character.beforeStep(1/120);world.step(1/120);maxY=Math.max(maxY,character.root.Position.Y);}
  assert.ok(maxY>8);assert.ok(world.isGrounded(character.root));
  let sensorHit=false;sensor.Touched.Connect(p=>{if(p===character.root)sensorHit=true;});
  character.botMoveTo(new Vector3(12,3,0));
  for(let i=0;i<180;i++){character.beforeStep(1/120);world.step(1/120);character.syncBody();}
  assert.ok(sensorHit,'walking root triggers sensor, not Player');assert.ok(Math.abs(character.root.Position.X-12)<0.2);
  const detector=Instance.new('ClickDetector',sensor);let clicked;detector.MouseClick.Connect(p=>clicked=p);assert.ok(character.botClickDetector(sensor));assert.equal(clicked,character.player);
  let died=0;character.humanoid.Died.Connect(()=>died++);character.humanoid.Health=0;character.humanoid.Health=-5;assert.equal(died,1);
  character.dispose();world.dispose();
  falling.Archivable=false;const customHumanoid=Instance.new('Humanoid',tree.workspace);customHumanoid.MaxHealth=250;customHumanoid.Health=200;const clone=cloneGameTree(tree.game);assert.equal(clone.Workspace.FindFirstChildOfClass('Humanoid').Health,200);assert.ok(clone.Workspace.FindFirstChild('Falling'),'snapshot includes non-Archivable objects');assert.equal(clone.Workspace.Gravity,tree.workspace.Gravity);clone.Destroy();
  const script=Instance.new('Script',tree.game.ServerScriptService);script.Name='Lifecycle';script.Source=`
game:GetService("Players").PlayerAdded:Connect(function(player)
 print("player added",player.Name)
 player.CharacterAdded:Connect(function(character)
  print("character added",character.Name)
 end)
end)
workspace.Sensor.Touched:Connect(function(hit: BasePart)
 if hit.Name == "HumanoidRootPart" then print("sensor hit",hit.Parent.Name) end
end)
task.delay(0.3,function() workspace.Sensor.Name="RuntimeSensor";print("runtime changed") end)
`;
  const local=Instance.new('LocalScript',tree.starterPlayerScripts);local.Source='assert(game.Players.LocalPlayer.Character); print("local ready",script.Name)';
  controller=new PlaytestController(tree.game,{frameMilliseconds:5});
  const firstStart=controller.play();const concurrentStart=controller.play();assert.equal(firstStart,concurrentStart);await concurrentStart;assert.equal(controller.state,'playing');assert.notEqual(controller.game,tree.game);
  assert.ok(controller.logs.some(l=>l.message==='player added\tPlayer1'));assert.ok(controller.logs.some(l=>l.message==='character added\tPlayer1'));
  controller.botMoveTo(new Vector3(12,3,0));
  await sleep(1200);
  assert.ok(controller.logs.some(l=>l.message==='sensor hit\tPlayer1'));assert.ok(controller.logs.some(l=>l.message==='runtime changed'));
  assert.equal(controller.logs.filter(l=>l.type==='error').length,0);
  assert.ok(tree.workspace.FindFirstChild('Sensor'));assert.equal(tree.game.Players.LocalPlayer,null);
  controller.stop();assert.equal(controller.game,tree.game);assert.equal(controller.state,'edit');assert.equal(controller.engine,undefined);assert.equal(controller.character,undefined);
  const logCount=controller.logs.length;await sleep(50);assert.equal(controller.logs.length,logCount);
  await controller.play();controller.stop();
  const start=controller.play();controller.stop();await start;assert.equal(controller.state,'edit');
  console.log('Phase 3 tests passed: gravity, landing, sensor contacts, rig, jump, bot walking/clicking, death, Lua lifecycle, isolated snapshot, repeated play/stop, startup cancellation.');
}finally{controller?.dispose();await rm(dir,{recursive:true,force:true});}
