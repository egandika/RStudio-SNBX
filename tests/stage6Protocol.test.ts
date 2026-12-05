import assert from 'node:assert/strict';
import {canonicalDocument,documentRevision,debugSnapshot} from '../src/debug/snapshot';
import {validateScenario,validateScenarioReport,SCENARIO_VERSION,type Scenario,type ScenarioReport} from '../src/debug/scenarioProtocol';
import {IsolatedPlaytest,type WorkerPort,type ProbeRequest} from '../src/runtime/isolatedPlaytest';
import {executeScenario} from '../src/debug/scenarioReplay';
import {deserializeProject,type ProjectDocument} from '../src/storage/serialization';
const document:ProjectDocument={version:1,savedAt:0,root:{id:'root',className:'DataModel',properties:{Name:'game',Archivable:true},attributes:{},children:[]}};
const same=structuredClone(document);same.savedAt=99;same.root.id='new-session-uuid';assert.equal(await documentRevision(document),await documentRevision(same));
const changed=structuredClone(document);changed.root.attributes.value=-0;const positive=structuredClone(changed);positive.root.attributes.value=0;assert.notEqual(canonicalDocument(changed),canonicalDocument(positive));
const scenario:Scenario={version:1,seed:0,ticks:0,events:[],assertions:[{at:0,kind:'no_errors'}]};
const report:ScenarioReport={contract:SCENARIO_VERSION,verdict:'passed',ticksCompleted:0,assertions:[{index:0,at:0,passed:true,message:'Matched'}],actionErrors:[],errorCount:0,resourceExhausted:false,replayGuarantee:'bounded-best-effort-not-native-determinism'};
validateScenario(scenario);validateScenarioReport(report,scenario);
for(const bad of [{...scenario,ticks:601},{...scenario,assertions:[]},{...scenario,seed:NaN},{...scenario,events:[{at:0,type:'teleport'}]},{...scenario,assertions:[{at:0,kind:'property',path:['Workspace'],key:'constructor',expected:null}]},{...scenario,assertions:[{at:0,kind:'exists',path:['Workspace'],extra:true}]},{...scenario,events:[{at:0,type:'move_to',position:[0,Infinity,0]}]}])assert.throws(()=>validateScenario(bad));
for(const bad of [{...report,resourceExhausted:true},{...report,errorCount:1},{...report,assertions:[]},{...report,assertions:[{index:0,at:1,passed:true,message:'Matched'}]}])assert.throws(()=>validateScenarioReport(bad,scenario));
class FakeWorker implements WorkerPort {
 onmessage:WorkerPort['onmessage']=null;onerror:WorkerPort['onerror']=null;onmessageerror:WorkerPort['onmessageerror']=null;terminated=false;
 constructor(private bad=false){}
 postMessage(request:ProbeRequest){queueMicrotask(()=>this.onmessage?.({data:{id:request.id,result:{status:'completed',isolation:'dedicated-worker',safeForUntrustedCode:false,verdict:'not-evaluated',elapsedMs:0,logs:[],logSummary:{total:0,returned:0,truncated:false,errorCount:0},document,scenario:this.bad?{...report,errorCount:1}:report}}} as MessageEvent));}
 terminate(){this.terminated=true;}
}
const malformedWorker=new FakeWorker(true);const invalid=await new IsolatedPlaytest(()=>malformedWorker).run(document,{scenario});assert.equal(invalid.status,'infrastructure_error');assert.equal(malformedWorker.terminated,true);
const runner=new IsolatedPlaytest(()=>new FakeWorker());
const run=await executeScenario(runner,{action:'run',scenario},()=>structuredClone(document));assert.equal(run.result.status,'completed');assert.ok(run.artifact);
assert.equal((await executeScenario(runner,{action:'replay',artifact:run.artifact},()=>{throw new Error('Replay must not read or mutate current editor');})).replay?.status,'matched');
await assert.rejects(()=>executeScenario(runner,{action:'replay',artifact:{...run.artifact,contract:'snbx-fixed-step-v1'}},()=>document),/incompatible/);
const altered=structuredClone(run.artifact!);altered.document.root.properties.Name='altered';await assert.rejects(()=>executeScenario(runner,{action:'replay',artifact:altered},()=>document),/input revision/);
await assert.rejects(()=>executeScenario(runner,{action:'run',scenario,deadlineMs:'bad'},()=>document),/deadline/);
const abort=new AbortController();abort.abort();const cancelled=await executeScenario(runner,{action:'run',scenario},()=>document,abort.signal);assert.equal(cancelled.result.status,'cancelled');assert.equal(cancelled.artifact,null);
const root=deserializeProject(document);
try{
 const logs=[{type:'error' as const,message:'ServerScriptService.Broken:3: failure\nServerScriptService.Broken:2: in function test',timestamp:0,scriptName:'ServerScriptService.Broken',line:3}];
 const capture=debugSnapshot(root,logs,'emulator-editor',{});logs.push({...logs[0],message:'newer event'});
 const snapshot=await capture;assert.equal(snapshot.logs.length,1);assert.equal(snapshot.retention.available,1);assert.equal(snapshot.errors[0].frames[0].line,3);
}finally{root.Destroy();}
console.log('Stage 6 protocol audit passed: canonical revisions/negative zero, bounded scenario grammar, evidence validation, malformed Worker rejection, replay input validation, pre-cancellation.');
