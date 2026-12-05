import {assertWireBudget,RUNTIME_CAPABILITIES} from './runtimeCapabilities';
import {PlaytestController} from './playtest';
import {BasePart} from './instance';
import {Vector3} from './datatypes';
import {deserializeProject,serializeProject} from '../storage/serialization';
import {checkProbeDocument,PROBE_LIMITS} from './isolatedPlaytest';
import {LIVE_WORKER_LIMITS,validateLiveCommand,type LiveRequest,type LiveReply} from './liveWorkerProtocol';
import type {OutputLog} from './luaEngine';
const port=globalThis as unknown as {onmessage:((event:MessageEvent<LiveRequest>)=>void)|null;postMessage:(reply:LiveReply)=>void};
let session='',controller:PlaytestController|undefined,starting=false,failed=false,revision=0,awaitingAck=0,errorCount=0;
let logs:OutputLog[]=[];
const send=(reply:LiveReply)=>port.postMessage(reply);
function fault(error:unknown):void {
  if(failed)return;failed=true;
  send({type:'fault',session,status:/resource limit|not enough memory|instruction budget exceeded/i.test(String(error))?'resource_exhausted':'runtime_error',message:String(error).slice(0,1024)});
}
function frame():void {
  if(failed||!controller||controller.state!=='playing'||awaitingAck)return;
  try {
    const document=serializeProject(controller.game,PROBE_LIMITS);checkProbeDocument(document);
    const resources={...controller.engine!.getResourceSnapshot(),isolation:'dedicated-worker' as const};
    if(resources?.allocations?.limitHits)throw new Error('Script allocation resource limit exceeded');
    if(resources?.droppedHostEvents)throw new Error('Host event resource limit exceeded');
    const reply:LiveReply={type:'frame',session,revision:++revision,document,rootId:controller.character&&!controller.character.root.IsDestroyed()?controller.character.root.Id:null,logs,errorCount,resources};
    assertWireBudget(reply,PROBE_LIMITS.bytes);
    awaitingAck=revision;logs=[];send(reply);
  }catch(error){fault(error);}
}
port.onmessage=async event=>{
  const request=event.data;
  if(!request||typeof request!=='object')return;
  if(request.type==='start') {
    if(starting)return;starting=true;session=request.session;
    try {
      checkProbeDocument(request.document);
      const editor=deserializeProject(request.document);
      controller=new PlaytestController(editor,{maxLogs:128,maxLogChars:1024,maxScriptInstances:RUNTIME_CAPABILITIES.limits.workerScriptInstances});
      controller.Output.Connect(log=>{
        logs.push({...log,message:log.message.slice(0,1024),scriptName:log.scriptName.slice(0,256)});
        if(logs.length>64)logs.shift();
        if(log.type==='error'){errorCount++;if(/resource limit|not enough memory|instruction budget exceeded/i.test(log.message))fault(log.message);}
      });
      await controller.play();if(failed)return;
      frame();
      setInterval(()=>{if(!failed)send({type:'heartbeat',session});},250);
      setInterval(frame,LIVE_WORKER_LIMITS.frameMs);
    }catch(error){fault(error);}
    return;
  }
  if(request.session!==session||failed)return;
  if(request.type==='ack'){if(request.revision===awaitingAck)awaitingAck=0;return;}
  if(request.type==='command') {
    try {
      if(!controller||controller.state!=='playing')throw new Error('Worker is not playing');
      validateLiveCommand(request.command);
      if(!controller.character||controller.character.humanoid.Health<=0)throw new Error('No living character; wait for respawn');
      const c=request.command;
      let result:unknown={accepted:true};
      if(c.type==='input')controller.character!.setInput(c.keys);
      else if(c.type==='move_to')controller.botMoveTo(new Vector3(...c.position as [number,number,number]));
      else if(c.type==='jump')result={jumped:controller.botJump()};
      else if(c.type==='click') {
        const target=controller.game.GetDescendants().find(n=>n.Id===c.id);
        if(!(target instanceof BasePart)||!controller.botClickDetector(target))throw new Error('No reachable ClickDetector on target');
        result={clicked:target.Id};
      }
      send({type:'reply',session,seq:request.seq,result});
    }catch(error){send({type:'reply',session,seq:request.seq,error:String(error).slice(0,1024)});}
  }
};
