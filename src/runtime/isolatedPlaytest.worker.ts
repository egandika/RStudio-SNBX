import {runScenario} from '../debug/runScenario';
import {validateScenario} from '../debug/scenarioProtocol';
import {assertWireBudget,RUNTIME_CAPABILITIES} from './runtimeCapabilities';
import { PlaytestController } from './playtest';
import { deserializeProject, serializeProject } from '../storage/serialization';
import { checkProbeDocument, PROBE_LIMITS, type ProbeRequest, type ProbeResult } from './isolatedPlaytest';

// One worker = one disposable world + Lua state. Never receives editor objects.
const port=globalThis as unknown as {onmessage:((event:MessageEvent<ProbeRequest>)=>void)|null;postMessage:(value:unknown)=>void};
let accepted=false;
port.onmessage=async event=>{
  if(accepted)return;
  accepted=true;
  const request=event.data;
  let controller:PlaytestController|undefined;
  let editor:ReturnType<typeof deserializeProject>|undefined;
  let result:ProbeResult={status:'infrastructure_error',isolation:'dedicated-worker',safeForUntrustedCode:false,verdict:'not-evaluated',elapsedMs:0,logs:[]};
  try {
    if(!request||typeof request.id!=='string'||!Number.isSafeInteger(request.durationMs)||request.durationMs<0||request.durationMs>PROBE_LIMITS.durationMs)throw new Error('Invalid worker request');
    checkProbeDocument(request.document);
    if(request.scenario)validateScenario(request.scenario);
    editor=deserializeProject(request.document);
    controller=new PlaytestController(editor,{manualTime:!!request.scenario,randomSeed:request.scenario?.seed,maxLogs:PROBE_LIMITS.logs,maxLogChars:1024,maxScriptInstances:RUNTIME_CAPABILITIES.limits.workerScriptInstances});
    let totalLogs=0,errorCount=0,resourceError=false;
    controller.Output.Connect(log=>{
      totalLogs++;
      if(log.type==='error') {
        errorCount++;
        if(/resource limit|not enough memory|instruction budget exceeded/i.test(log.message))resourceError=true;
      }
    });
    const scenario=request.scenario?await runScenario(controller,request.scenario):undefined;
    if(!request.scenario)await controller.play();
    if(!scenario)await new Promise(resolve=>setTimeout(resolve,request.durationMs));
    const resources={...controller.engine!.getResourceSnapshot(),isolation:'dedicated-worker' as const};
    const document=serializeProject(controller.game,PROBE_LIMITS);
    checkProbeDocument(document);
    const logs=controller.logs.slice(-PROBE_LIMITS.logs).map(log=>({...log,message:log.message.slice(0,1024),scriptName:log.scriptName.slice(0,256)}));
    const exhausted=(resources?.droppedHostEvents??0)>0||(resources?.allocations?.limitHits??0)>0||resourceError;
    result={...result,...(scenario?{scenario}:{}),status:exhausted?'resource_exhausted':errorCount>0?'runtime_error':'completed',logs,document,resources,logSummary:{total:totalLogs,returned:logs.length,truncated:totalLogs>logs.length,errorCount}};
    assertWireBudget(result,PROBE_LIMITS.bytes);
  }catch(error){result={...result,status:/resource limit|not enough memory/i.test(String(error))?'resource_exhausted':'infrastructure_error',message:String(error).slice(0,1024),logs:[]};}
  // The parent always terminates after a reply; cleanup is only best effort here.
  try{controller?.dispose();editor?.Destroy();}catch{ /* Parent termination is authoritative. */ }
  port.postMessage({id:request?.id,result});
};
