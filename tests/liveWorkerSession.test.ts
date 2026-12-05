import assert from 'node:assert/strict';
import {LiveWorkerSession,type LiveWorkerPort} from '../src/runtime/liveWorkerSession';
import {createDemoGameTree} from '../src/runtime/gameTree';
import {serializeProject} from '../src/storage/serialization';
import {BasePart} from '../src/runtime/instance';
import type {LiveReply,LiveRequest} from '../src/runtime/liveWorkerProtocol';
const tree=createDemoGameTree(),document=serializeProject(tree.game);
const rootId=tree.game.GetDescendants().find(n=>n instanceof BasePart)!.Id;
class Fake implements LiveWorkerPort {
 onmessage:LiveWorkerPort['onmessage']=null;onerror:LiveWorkerPort['onerror']=null;onmessageerror:LiveWorkerPort['onmessageerror']=null;
 requests:LiveRequest[]=[];terminated=0;
 postMessage(r:LiveRequest){this.requests.push(r);}terminate(){this.terminated++;}
 get session(){return this.requests[0].session;}
 frame(revision=1){this.onmessage?.({data:{type:'frame',session:this.session,revision,document,rootId,logs:[],errorCount:0,resources:{}}} as unknown as MessageEvent<LiveReply>);}
}
const workers:Fake[]=[];
const session=new LiveWorkerSession(()=>{const w=new Fake();workers.push(w);return w;},{startupMs:100,heartbeatMs:100,lifetimeMs:1000});
session.start(document);const stale=workers[0].onmessage,staleError=workers[0].onerror;
workers[0].frame();assert.equal(session.state,'playing');
assert.equal(workers[0].requests[1].type,'ack');
const pending=Array.from({length:16},()=>session.command({type:'jump'}));
const settled=Promise.allSettled(pending);
await assert.rejects(session.command({type:'jump'}),/resource limit/);
session.stop();assert.equal((await settled).filter(v=>v.status==='rejected').length,16);assert.equal(workers[0].terminated,1);
session.start(document);workers[1].frame();
stale?.({data:{type:'heartbeat',session:workers[0].session}} as unknown as MessageEvent<LiveReply>);
staleError?.({message:'old error'} as ErrorEvent);
assert.equal(session.state,'playing');
workers[1].frame(3);assert.equal(session.state,'infrastructure_error');assert.equal(workers[1].terminated,1);
session.start(document);
await new Promise(resolve=>setTimeout(resolve,200));assert.equal(session.state,'timed_out');
session.start(document);workers[3].frame();
await new Promise(resolve=>setTimeout(resolve,200));assert.equal(session.state,'timed_out');
session.dispose();tree.game.Destroy();
console.log('Live Worker supervisor audit passed: ack, command bounds, stop/rejection, stale callbacks, revision validation, startup/heartbeat watchdogs');
