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
  const {createDemoGameTree}=await load('runtime/gameTree');
  const {PlaytestController}=await load('runtime/playtest');
  const {AgentTools}=await load('bridge/agentTools');
  const {serializeProject,deserializeProject}=await load('storage/serialization');
  const {canonicalDocument,documentRevision}=await load('debug/snapshot');
  const {runScenario}=await load('debug/runScenario');
  const {validateScenario,validateScenarioReport}=await load('debug/scenarioProtocol');
  const {Instance}=await load('runtime/instance');
  const {EditTransactions}=await load('debug/editTransactions');
  const tree=createDemoGameTree();owned.push(tree.game);
  controller=new PlaytestController(tree.game,{manualTime:true,randomSeed:42});
  const tools=new AgentTools({controller,getLogs:()=>controller.logs,changed:()=>{},play:()=>controller.play(),stop:()=>controller.stop()});
  const edit=args=>tools.execute('sbox_edit_transaction',args);
  const original=canonicalDocument(serializeProject(controller.editor));
  const firstRequest=new AbortController();
  const {revision}=await tools.execute('sbox_edit_transaction',{action:'status'},firstRequest.signal);firstRequest.abort();
  await assert.rejects(()=>edit({action:'preview',baseRevision:'stale',operations:[]}),/revision conflict/);
  const edits=[{tool:'sbox_upsert_instance',args:{path:'Workspace.TransactionPart',className:'Part',properties:{Anchored:true,Position:[4,8,0]}}},{tool:'sbox_upsert_script',args:{path:'ServerScriptService.TransactionScript',className:'Script',source:'print("transaction never executes during preview")'}}];
  const preview=await edit({action:'preview',baseRevision:revision,operations:edits});
  assert.equal(canonicalDocument(serializeProject(controller.editor)),original);assert.equal(controller.logs.length,0);
  // Mutating a returned preview object must not alter the stored commit plan.
  preview.document.root.properties.Name='tampered';
  await assert.rejects(()=>edit({action:'commit',baseRevision:revision,planId:preview.planId}),/acknowledge/);
  const committed=await edit({action:'commit',baseRevision:revision,planId:preview.planId,acknowledgeMutation:true});owned.push(controller.editor);
  assert.equal(committed.revision,preview.resultRevision);assert.notEqual(controller.editor.Name,'tampered');
  assert.ok(controller.editor.Workspace.FindFirstChild('TransactionPart'));
  const undone=await edit({action:'undo',baseRevision:committed.revision,acknowledgeMutation:true});owned.push(controller.editor);
  assert.equal(undone.revision,revision);assert.equal(canonicalDocument(serializeProject(controller.editor)),original);
  const redone=await edit({action:'redo',baseRevision:undone.revision,acknowledgeMutation:true});owned.push(controller.editor);assert.equal(redone.revision,committed.revision);
  const prior=canonicalDocument(serializeProject(controller.editor));
  await assert.rejects(()=>edit({action:'preview',baseRevision:redone.revision,operations:[...edits,{tool:'sbox_upsert_instance',args:{path:'Workspace.Bad',className:'Part',properties:{Bogus:true}}}]}),/Unsupported property/);
  assert.equal(canonicalDocument(serializeProject(controller.editor)),prior);
  const plan=await edit({action:'preview',baseRevision:redone.revision,operations:[{tool:'delete',args:{path:'Workspace.TransactionPart'}}]});
  controller.editor.Name='external edit';const changed=(await edit({action:'status'})).revision;
  await assert.rejects(()=>edit({action:'commit',baseRevision:changed,planId:plan.planId,acknowledgeMutation:true}),/outside transaction/);
  await assert.rejects(()=>edit({action:'undo',baseRevision:changed,acknowledgeMutation:true}),/outside transaction/);
  const cancelled=new AbortController();cancelled.abort();await assert.rejects(()=>tools.execute('sbox_edit_transaction',{action:'status'},cancelled.signal),/cancelled/);
  const debug=await tools.execute('sbox_debug_snapshot',{target:'editor'});assert.equal(debug.revision,changed);assert.ok(debug.scripts.length>0);assert.equal(debug.debugger.breakpoints,false);
  await assert.rejects(()=>tools.execute('sbox_debug_snapshot',{}),/Explicit/);
  // Isolate subsequent scenario checks from transaction fixture modifications.
  const fresh=createDemoGameTree();owned.push(fresh.game);
  const source=serializeProject(fresh.game);
  const scenario={version:1,seed:42,ticks:180,events:[{at:0,type:'move_to',position:[0,3,10]}],assertions:[{at:0,kind:'exists',path:['Workspace','KoinEmas']},{at:180,kind:'property',path:['Players','Player1','leaderstats','Coins'],key:'Value',expected:10},{at:180,kind:'no_errors'},{at:180,kind:'absent',path:['Workspace','KoinEmas']},{at:1,kind:'position',path:['Workspace','Player1','HumanoidRootPart'],position:[0,4.1,0],tolerance:0.6}]};
  validateScenario(scenario);
  const execute=async(spec=scenario)=>{
    const editor=deserializeProject(source);const c=new PlaytestController(editor,{manualTime:true,randomSeed:spec.seed,maxLogs:256,maxLogChars:1024});
    try{const result=await runScenario(c,spec);validateScenarioReport(result,spec);return {report:result,key:canonicalDocument(serializeProject(c.game)),logs:c.logs};}
    finally{c.dispose();editor.Destroy();}
  };
  const first=await execute();assert.equal(first.report.verdict,'passed',JSON.stringify(first.report));
  const second=await execute();assert.equal(second.key,first.key);assert.deepEqual(second.logs,first.logs);assert.deepEqual(second.report,first.report);
  const failing=structuredClone(scenario);failing.assertions[1].expected=999;assert.equal((await execute(failing)).report.verdict,'failed');
  const noisy=deserializeProject(source);const noisyScript=Instance.new('Script',noisy.ServerScriptService);noisyScript.Name='Noisy';noisyScript.Source='print("early evidence"); for i=1,300 do print(i) end; error("late failure")';
  const noisyController=new PlaytestController(noisy,{manualTime:true,randomSeed:42,maxLogs:16});
  noisyController.logs.push({type:'print',message:'stale evidence',timestamp:0,scriptName:'PriorRun'});
  try{
    const noisyReport=await runScenario(noisyController,{version:1,seed:42,ticks:0,events:[],assertions:[{at:0,kind:'log_contains',text:'early evidence'},{at:0,kind:'log_contains',text:'stale evidence'}]});
    assert.equal(noisyReport.assertions[0].passed,true);assert.equal(noisyReport.assertions[1].passed,false);assert.equal(noisyReport.verdict,'failed');assert.ok(noisyReport.errorCount>0);assert.ok(noisyController.engine.getResourceSnapshot().totalLogs>16);
  }finally{noisyController.dispose();noisy.Destroy();}
  const bad=structuredClone(scenario);bad.events[0].type='teleport';assert.throws(()=>validateScenario(bad),/event/);
  const noAssertions=structuredClone(scenario);noAssertions.assertions=[];assert.throws(()=>validateScenario(noAssertions),/assertions/);
  const forged=structuredClone(first.report);forged.assertions[0].passed=false;assert.throws(()=>validateScenarioReport(forged,scenario),/Inconsistent/);
  // Failed/cancelled previews never publish detached changes; concurrent operations cannot interleave.
  let editor=deserializeProject(source);owned.push(editor);let release;const gate=new Promise(r=>{release=r;});
  const manager=new EditTransactions({editor:()=>editor,assertEditable:()=>{},replace:g=>{editor=g;owned.push(g);}},async(g)=>{g.Name='detached';await gate;});
  const baseline=await documentRevision(serializeProject(editor));const abort=new AbortController();
  const pending=manager.execute({action:'preview',baseRevision:baseline,operations:[{tool:'delete',args:{path:'Workspace.Coin'}}]},abort.signal);
  await new Promise(r=>setTimeout(r,0));await assert.rejects(()=>manager.execute({action:'status'}),/busy/);abort.abort();release();await assert.rejects(()=>pending,/cancelled/);assert.equal(await documentRevision(serializeProject(editor)),baseline);
  const bounded=new EditTransactions({editor:()=>editor,assertEditable:()=>{},replace:g=>{const old=editor;editor=g;old.Destroy();owned.push(g);}},async(g,op)=>{g.Name=op.args.name;});
  for(let i=0;i<6;i++){
    const state=await bounded.execute({action:'status'});const plan=await bounded.execute({action:'preview',baseRevision:state.revision,operations:[{tool:'sbox_upsert_instance',args:{name:'revision-'+i}}]});
    await bounded.execute({action:'commit',baseRevision:state.revision,planId:plan.planId,acknowledgeMutation:true});
  }
  assert.equal((await bounded.execute({action:'status'})).undoDepth,4);
  for(let i=0;i<4;i++){const state=await bounded.execute({action:'status'});await bounded.execute({action:'undo',baseRevision:state.revision,acknowledgeMutation:true});}
  const empty=await bounded.execute({action:'status'});await assert.rejects(()=>bounded.execute({action:'undo',baseRevision:empty.revision,acknowledgeMutation:true}),/No transaction/);
  console.log('Stage 6 core audit passed: atomic/conflict-safe edit preview/commit/undo/redo; source snapshots; fixed-step physical coin collection+10; repeatable observations; assertion failure and forged evidence rejection. Emulator only.');
}finally{controller?.dispose();for(const g of owned)if(!g.IsDestroyed())g.Destroy();await rm(dir,{recursive:true,force:true});}
