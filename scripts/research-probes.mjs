/** Read-only compatibility research. Observes current behavior, does not certify Roblox parity. */
import {mkdtemp,readFile,writeFile,mkdir,rm} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {pathToFileURL} from 'node:url';
import ts from 'typescript';
const dir=await mkdtemp(resolve('node_modules/.research-probes-'));let engine;
try{
 for(const file of ['runtime/datatypes','runtime/instance','runtime/gameTree','runtime/luauPreprocessor','runtime/mockRobloxApi','runtime/luaEngine','viewport/physics']){
  let source=await readFile(`src/${file}.ts`,'utf8');source=source.replace(/import wasmUrl from ['"]wasmoon\/dist\/glue\.wasm\?url['"];?/,`const wasmUrl=${JSON.stringify(resolve('node_modules/wasmoon/dist/glue.wasm'))};`);
  const {outputText}=ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}});const path=join(dir,file+'.mjs');await mkdir(dirname(path),{recursive:true});await writeFile(path,outputText.replace(/from (["'])(\.[^"']+)\1/g,'from "$2.mjs"'));
 }
 const load=p=>import(pathToFileURL(join(dir,p+'.mjs')));
 const {createGameTree}=await load('runtime/gameTree');const {Instance}=await load('runtime/instance');const {Vector3}=await load('runtime/datatypes');const {PhysicsWorld}=await load('viewport/physics');const {LuaEngine}=await load('runtime/luaEngine');
 const tree=createGameTree();
 const value=Instance.new('IntValue');let changed;value.Changed.Connect(v=>changed=v);value.Value=1.9;
 console.log(JSON.stringify({probe:'IntValue rounding and Changed',actual:{value:value.Value,changed},expectedRoblox:{value:2,changed:2}}));
 let signalArgs;value.GetPropertyChangedSignal('Name').Connect((...args)=>signalArgs=args);value.Name='Changed';console.log(JSON.stringify({probe:'Property signal arguments',actual:signalArgs,expectedRoblox:[]}));
 const a=Instance.new('Part',tree.workspace),b=Instance.new('Part',tree.workspace);a.Anchored=b.Anchored=true;a.Position=b.Position=new Vector3(20,10,20);let contacts=0;a.Touched.Connect(()=>contacts++);const physics=new PhysicsWorld(tree.workspace);physics.step(1/120);console.log(JSON.stringify({probe:'Initially overlapping anchored parts',actualTouches:contacts,expectedPhysicalMovement:false}));physics.dispose();
 const folder=Instance.new('Folder',tree.workspace);folder.Name='ProbeFolder';const nested=Instance.new('Part',folder);nested.Name='Nested';console.log(JSON.stringify({probe:'FindFirstChild treats dot as path',actual:tree.workspace.FindFirstChild('ProbeFolder.Nested')?.Name,expectedRoblox:null}));
 engine=new LuaEngine({game:tree.game,frameMilliseconds:5});
 const probes=[
 ['spawn-order','print("before"); task.spawn(function() print("spawned") end); print("after")'],
 ['missing-member','local ok,result=pcall(function() return workspace.DefinitelyMissingMember end); print(ok,result)'],
 ['safe-standard-library','print(type(os),type(debug),type(table.clone),type(table.freeze),type(math.clamp),type(Random),type(buffer))'],
 ['cframe-multiple-returns','print(select("#", CFrame.new():GetComponents()))'],
 ['enum-and-tweeninfo-types','print(typeof(Enum.Material.Neon),typeof(Enum.EasingStyle.Linear),typeof(TweenInfo.new()))'],
 ['signal-user-fire','local ok=pcall(function() workspace.ChildAdded:Fire(workspace) end); print(ok)'],
 ['strict-annotation-not-analyzed','--!strict\nlocal x: number = "not a number"\nprint(x)'],
 ];
 for(const [name,code]of probes){const start=engine.logs.length;await engine.execute(code,name);await new Promise(r=>setTimeout(r,35));console.log(JSON.stringify({probe:name,logs:engine.logs.slice(start).map(({type,message})=>({type,message}))}));}
}finally{engine?.dispose();await rm(dir,{recursive:true,force:true});}
