import {validateScenarioReport,validateScenario,type Scenario,type ScenarioReport} from '../debug/scenarioProtocol';
import {assertWireBudget} from './runtimeCapabilities';
import type { ProjectDocument } from '../storage/serialization';
import type { OutputLog } from './luaEngine';

export const PROBE_LIMITS = { bytes: 2 * 1024 * 1024, nodes: 512, depth: 48, logs: 256, durationMs: 5000, deadlineMs: 15000 } as const;
export type ProbeStatus = 'completed' | 'runtime_error' | 'resource_exhausted' | 'timed_out' | 'cancelled' | 'infrastructure_error';
export interface ProbeResult {
  scenario?: ScenarioReport;
  status: ProbeStatus;
  isolation: 'dedicated-worker';
  verdict: 'not-evaluated';
  safeForUntrustedCode: false;
  elapsedMs: number;
  logs: OutputLog[];
  document?: ProjectDocument;
  message?: string;
  resources?: unknown;
  logSummary?: {total:number;returned:number;truncated:boolean;errorCount:number};
}
export interface ProbeRequest { id:string; document:ProjectDocument; durationMs:number; scenario?:Scenario }
export interface WorkerPort {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(message:ProbeRequest):void;
  terminate():void;
}
export function checkProbeDocument(document:ProjectDocument):void {
  assertWireBudget(document,PROBE_LIMITS.bytes);
  let count=0;
  const seen=new Set<object>();
  const walk=(node:ProjectDocument['root'],depth:number):void=>{
    if(!node||typeof node!=='object'||seen.has(node)||depth>PROBE_LIMITS.depth||++count>PROBE_LIMITS.nodes)throw new Error('Probe hierarchy resource limit exceeded');
    seen.add(node);
    if(!Array.isArray(node.children))throw new Error('Invalid probe children');
    for(const child of node.children)walk(child,depth+1);
  };
  if(document?.version!==1)throw new Error('Invalid probe document');
  walk(document.root,0);
  if(new TextEncoder().encode(JSON.stringify(document)).byteLength>PROBE_LIMITS.bytes)throw new Error('Probe payload resource limit exceeded');
}
/** Parent-side deadline owns termination. No cooperative acknowledgement is needed. */
export class IsolatedPlaytest {
  private active?: {id:string;finish:(result:ProbeResult)=>void};
  private revision=0;
  constructor(private readonly createWorker:()=>WorkerPort) {}
  get isRunning():boolean {return this.active!==undefined;}
  cancel():void {
    const run=this.active;
    if(run)run.finish(this.result('cancelled',0,'Probe cancelled'));
  }
  private result(status:ProbeStatus,elapsedMs:number,message?:string):ProbeResult {
    return {status,isolation:'dedicated-worker',verdict:'not-evaluated',safeForUntrustedCode:false,elapsedMs,logs:[],...(message?{message}:{})};
  }
  run(document:ProjectDocument,options:{durationMs?:number;deadlineMs?:number;signal?:AbortSignal;scenario?:Scenario}={}):Promise<ProbeResult> {
    if(this.active)return Promise.resolve(this.result('infrastructure_error',0,'Another isolated probe is running'));
    const durationMs=options.durationMs??1000, deadlineMs=options.deadlineMs??10000;
    if(!Number.isSafeInteger(durationMs)||durationMs<0||durationMs>PROBE_LIMITS.durationMs||!Number.isSafeInteger(deadlineMs)||deadlineMs<50||deadlineMs>PROBE_LIMITS.deadlineMs)
      return Promise.resolve(this.result('infrastructure_error',0,'Invalid probe duration/deadline'));
    let scenario:Scenario|undefined;
    try{checkProbeDocument(document);if(options.scenario!==undefined){validateScenario(options.scenario);scenario=structuredClone(options.scenario);}}catch(error){return Promise.resolve(this.result('resource_exhausted',0,String(error)));}
    if(options.signal?.aborted)return Promise.resolve(this.result('cancelled',0,'Probe cancelled before startup'));
    const started=performance.now(), id=`probe-${++this.revision}`;
    return new Promise(resolve=>{
      let worker:WorkerPort|undefined, timer:ReturnType<typeof setTimeout>|undefined, settled=false;
      const abort=()=>finish(this.result('cancelled',0,'Probe cancelled'));
      const finish=(result:ProbeResult)=>{
        if(settled)return;
        settled=true;
        if(timer!==undefined)clearTimeout(timer);
        options.signal?.removeEventListener('abort',abort);
        if(worker){worker.onmessage=null;worker.onerror=null;worker.onmessageerror=null;try{worker.terminate();}catch{ /* Result settlement must not depend on Worker cleanup. */ }}
        if(this.active?.id===id)this.active=undefined;
        resolve({...result,elapsedMs:performance.now()-started});
      };
      this.active={id,finish};
      options.signal?.addEventListener('abort',abort,{once:true});
      timer=setTimeout(()=>finish(this.result('timed_out',0,'Parent watchdog terminated the worker')),deadlineMs);
      try {
        worker=this.createWorker();
        if(settled){worker.terminate();return;}
        worker.onerror=event=>finish(this.result('infrastructure_error',0,event.message.slice(0,1024)));
        worker.onmessageerror=()=>finish(this.result('infrastructure_error',0,'Worker message could not be decoded'));
        worker.onmessage=event=>{
          if(settled||this.active?.id!==id||event.data?.id!==id)return;
          try {
            const result=event.data.result as ProbeResult;
            const statuses:ProbeStatus[]=['completed','runtime_error','resource_exhausted','infrastructure_error'];
            if(!result||!statuses.includes(result.status)||!Array.isArray(result.logs)||result.logs.length>PROBE_LIMITS.logs||result.isolation!=='dedicated-worker'||result.safeForUntrustedCode!==false||result.verdict!=='not-evaluated')throw new Error('Invalid worker result');
            assertWireBudget(result,PROBE_LIMITS.bytes);
            for(const log of result.logs)if(!log||!['print','warn','error'].includes(log.type)||typeof log.message!=='string'||log.message.length>1024||typeof log.scriptName!=='string'||log.scriptName.length>256||!Number.isFinite(log.timestamp))throw new Error('Invalid worker log');
            if(scenario&&(result.status==='completed'||result.scenario)){
              validateScenarioReport(result.scenario,scenario);
              if(!result.logSummary||result.logSummary.errorCount!==result.scenario!.errorCount||result.scenario!.errorCount<result.logs.filter(log=>log.type==='error').length||result.status==='completed'&&(result.scenario!.errorCount!==0||result.scenario!.resourceExhausted)||result.status==='runtime_error'&&result.scenario!.errorCount===0||result.status==='resource_exhausted'&&!result.scenario!.resourceExhausted)throw new Error('Inconsistent scenario status/log counters');
            }
            if(result.status==='completed'&&!result.document)throw new Error('Completed probe is missing its snapshot');
            if(result.document)checkProbeDocument(result.document);
            finish(result);
          }catch(error){finish(this.result('infrastructure_error',0,String(error)));}
        };
        worker.postMessage({id,document,durationMs,...(scenario?{scenario}:{})});
      }catch(error){finish(this.result('infrastructure_error',0,String(error)));}
    });
  }
}
