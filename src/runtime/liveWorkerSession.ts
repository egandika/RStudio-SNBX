import {assertWireBudget} from './runtimeCapabilities';
import {Signal} from './datatypes';
import {BasePart,type DataModel} from './instance';
import {deserializeProject,type ProjectDocument} from '../storage/serialization';
import {checkProbeDocument,PROBE_LIMITS} from './isolatedPlaytest';
import {LIVE_WORKER_LIMITS,validateLiveCommand,type LiveCommand,type LiveRequest,type LiveReply,type LiveState} from './liveWorkerProtocol';
import type {OutputLog} from './luaEngine';
export interface LiveWorkerPort {
  onmessage:((event:MessageEvent<LiveReply>)=>void)|null;
  onerror:((event:ErrorEvent)=>void)|null;
  onmessageerror:((event:MessageEvent)=>void)|null;
  postMessage(request:LiveRequest):void;
  terminate():void;
}
export class LiveWorkerSession {
  readonly Changed=new Signal<[]>();
  state:LiveState='idle';message='';game?:DataModel;root?:BasePart;logs:OutputLog[]=[];errorCount=0;resources:unknown;
  private worker?:LiveWorkerPort;private generation=0;private session='';private revision=0;private seq=0;
  private timer?:ReturnType<typeof setInterval>;private started=0;private lastMessage=0;private lastFrame=0;
  private pending=new Map<number,{resolve:(value:unknown)=>void;reject:(reason:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  constructor(private readonly factory:()=>LiveWorkerPort,private readonly limits:{startupMs:number;heartbeatMs:number;lifetimeMs:number}=LIVE_WORKER_LIMITS) {
    for(const key of ['startupMs','heartbeatMs','lifetimeMs'] as const)if(!Number.isSafeInteger(limits[key])||limits[key]<50||limits[key]>LIVE_WORKER_LIMITS[key])throw new Error('Invalid live Worker deadline');
  }
  get sessionId():string{return this.session;}
  get snapshotRevision():number{return this.revision;}
  get isRunning():boolean{return this.state==='starting'||this.state==='playing';}
  start(document:ProjectDocument):void {
    if(this.isRunning)throw new Error('Live Worker session already running');
    checkProbeDocument(document);
    this.release();this.game?.Destroy();this.game=undefined;this.root=undefined;
    this.logs=[];this.errorCount=0;this.revision=0;this.message='';this.state='starting';
    this.session=`live-${++this.generation}`;const session=this.session;
    this.started=this.lastMessage=this.lastFrame=performance.now();
    this.timer=setInterval(()=>{
      const now=performance.now();
      if(now-this.started>this.limits.lifetimeMs)this.finish('timed_out','Live Worker session lifetime reached');
      else if(this.state==='starting'&&now-this.started>this.limits.startupMs)this.finish('timed_out','Live Worker startup watchdog expired');
      else if(this.state==='playing'&&now-this.lastFrame>5000)this.finish('timed_out','Live Worker frame progress watchdog expired');
      else if(this.state==='playing'&&now-this.lastMessage>this.limits.heartbeatMs)this.finish('timed_out','Live Worker heartbeat watchdog expired');
    },50);
    try {
      this.worker=this.factory();
      this.worker.onmessage=event=>{if(this.session===session&&this.isRunning)this.receive(event.data);};
      this.worker.onerror=event=>{if(this.session!==session||!this.isRunning)return;this.finish('infrastructure_error',event.message.slice(0,1024));};
      this.worker.onmessageerror=()=>{if(this.session===session&&this.isRunning)this.finish('infrastructure_error','Worker message decode failure');};
      this.worker.postMessage({type:'start',session,document});
    }catch(error){this.finish('infrastructure_error',String(error));}
    this.Changed.Fire();
  }
  private receive(reply:LiveReply):void {
    if(!reply||reply.session!==this.session)return;
    try {
      if(reply.type==='heartbeat'){this.lastMessage=performance.now();return;}
      if(reply.type==='fault'){
        if(!['resource_exhausted','runtime_error','infrastructure_error'].includes(reply.status)||typeof reply.message!=='string')throw new Error('Invalid Worker fault');
        this.finish(reply.status,reply.message.slice(0,1024));return;
      }
      if(reply.type==='reply') {
        const pending=this.pending.get(reply.seq);if(!pending)return;
        assertWireBudget(reply,LIVE_WORKER_LIMITS.commandBytes);
        this.pending.delete(reply.seq);clearTimeout(pending.timer);
        if(reply.error)pending.reject(new Error(String(reply.error)));else pending.resolve(reply.result);
        return;
      }
      if(reply.type!=='frame')throw new Error('Unknown Worker response');
      if(!Number.isSafeInteger(reply.revision)||reply.revision!==this.revision+1)throw new Error('Unexpected Worker frame revision');
      assertWireBudget(reply,PROBE_LIMITS.bytes);
      checkProbeDocument(reply.document);
      if(!Array.isArray(reply.logs)||reply.logs.length>64||!Number.isSafeInteger(reply.errorCount)||reply.errorCount<this.errorCount)throw new Error('Invalid Worker log counters');
      for(const log of reply.logs)if(!log||!['print','warn','error'].includes(log.type)||typeof log.message!=='string'||log.message.length>1024||typeof log.scriptName!=='string'||log.scriptName.length>256||!Number.isFinite(log.timestamp))throw new Error('Invalid Worker logs');
      const next=deserializeProject(reply.document);
      const root=next.GetDescendants().find(n=>n.Id===reply.rootId);
      if(reply.rootId!==null&&!(root instanceof BasePart)){next.Destroy();throw new Error('Worker frame is missing character root');}
      const old=this.game;this.game=next;this.root=root instanceof BasePart?root:undefined;old?.Destroy();
      this.revision=reply.revision;this.errorCount=reply.errorCount;this.resources=reply.resources;
      this.logs.push(...reply.logs);if(this.logs.length>128)this.logs.splice(0,this.logs.length-128);
      this.state='playing';this.lastMessage=this.lastFrame=performance.now();
      this.worker!.postMessage({type:'ack',session:this.session,revision:this.revision});
      this.Changed.Fire();
    }catch(error){this.finish('infrastructure_error',String(error));}
  }
  command(command:LiveCommand):Promise<unknown> {
    try{validateLiveCommand(command);}catch(error){return Promise.reject(error);}
    if(this.state!=='playing'||!this.worker)return Promise.reject(new Error('Live Worker is not playing'));
    if(this.pending.size>=LIVE_WORKER_LIMITS.pendingCommands)return Promise.reject(new Error('Worker pending command resource limit exceeded'));
    const seq=++this.seq;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{this.pending.delete(seq);reject(new Error("Worker command deadline exceeded"));},2000);
      this.pending.set(seq,{resolve,reject,timer});
      try{this.worker!.postMessage({type:'command',session:this.session,seq,command});}
      catch(error){clearTimeout(timer);this.pending.delete(seq);reject(new Error(String(error)));}
    });
  }
  stop():void{if(this.isRunning)this.finish('stopped','Live Worker terminated by parent');}
  private release():void {
    if(this.timer!==undefined)clearInterval(this.timer);this.timer=undefined;
    if(this.worker){this.worker.onmessage=null;this.worker.onerror=null;this.worker.onmessageerror=null;try{this.worker.terminate();}catch{ /* Parent owns lifecycle regardless of cleanup failure. */ }this.worker=undefined;}
    for(const pending of this.pending.values()){clearTimeout(pending.timer);pending.reject(new Error('Worker session ended'));}
    this.pending.clear();
  }
  private finish(state:LiveState,message:string):void {
    if(!this.isRunning)return;
    this.release();this.state=state;this.message=message.slice(0,1024);this.Changed.Fire();
  }
  dispose():void{this.stop();this.release();this.game?.Destroy();this.game=undefined;this.root=undefined;this.Changed.DisconnectAll();}
}
export function createLiveWorkerSession():LiveWorkerSession {
  return new LiveWorkerSession(()=>new Worker(new URL('./livePlaytest.worker.ts',import.meta.url),{type:'module',name:'Interactive Worker playtest'}));
}
/** Shared by the interactive view and browser-agent facade; construction does not start a Worker. */
export const browserLiveWorkerSession=createLiveWorkerSession();
