import assert from 'node:assert/strict';
import { IsolatedPlaytest, type WorkerPort, type ProbeRequest, type ProbeResult } from '../src/runtime/isolatedPlaytest';
import type {ProjectDocument} from '../src/storage/serialization';
const document:ProjectDocument={version:1,savedAt:0,root:{id:'root',className:'DataModel',properties:{},attributes:{},children:[]}};
class FakeWorker implements WorkerPort {
  onmessage:WorkerPort['onmessage']=null;onerror:WorkerPort['onerror']=null;onmessageerror:WorkerPort['onmessageerror']=null;
  terminated=0;request?:ProbeRequest;
  postMessage(request:ProbeRequest){this.request=request;}
  terminate(){this.terminated++;}
  reply(result:Partial<ProbeResult>={}){this.onmessage?.({data:{id:this.request!.id,result:{status:'completed',isolation:'dedicated-worker',verdict:'not-evaluated',safeForUntrustedCode:false,elapsedMs:0,logs:[],document,...result}}} as MessageEvent);}
}
const workers:FakeWorker[]=[];
const runner=new IsolatedPlaytest(()=>{const worker=new FakeWorker();workers.push(worker);return worker;});
let pending=runner.run(document,{deadlineMs:50});
assert.equal((await runner.run(document)).status,'infrastructure_error');
const stale=workers[0].onmessage;
assert.equal((await pending).status,'timed_out');
assert.equal(workers[0].terminated,1);
pending=runner.run(document);
workers[1].reply();
assert.equal((await pending).status,'completed');
assert.equal(workers[1].terminated,1);
pending=runner.run(document);
stale?.({data:{id:'probe-1',result:{status:'completed'}}} as MessageEvent);
assert.equal(runner.isRunning,true);
runner.cancel();
assert.equal((await pending).status,'cancelled');
assert.equal(runner.isRunning,false);
assert.equal(workers[2].terminated,1);
const signal=new AbortController();
pending=runner.run(document,{signal:signal.signal});signal.abort();
assert.equal((await pending).status,'cancelled');
const before=workers.length;
assert.equal((await runner.run(document,{signal:signal.signal})).status,'cancelled');
assert.equal(workers.length,before);
pending=runner.run(document);workers[workers.length-1].reply({safeForUntrustedCode:true as false});
assert.equal((await pending).status,'infrastructure_error');
pending=runner.run(document);workers[workers.length-1].onmessageerror?.({} as MessageEvent);
assert.equal((await pending).status,'infrastructure_error');
assert.equal((await runner.run(document,{deadlineMs:NaN})).status,'infrastructure_error');
assert.equal((await new IsolatedPlaytest(()=>{throw new Error('unavailable');}).run(document)).status,'infrastructure_error');
const large=structuredClone(document);large.root.properties.Source='x'.repeat(2*1024*1024+1);
assert.equal((await runner.run(large)).status,'resource_exhausted');
console.log('Worker supervisor regressions passed: external deadline, termination, cancellation, stale replies, validation, recovery, no fallback');

let abortWorker:FakeWorker|undefined;
const duringFactory=new AbortController();
const factoryAbort=new IsolatedPlaytest(()=>{duringFactory.abort();return abortWorker=new FakeWorker();});
assert.equal((await factoryAbort.run(document,{signal:duringFactory.signal})).status,'cancelled');
assert.equal(abortWorker?.terminated,1);
pending=runner.run(document);workers[workers.length-1].reply({logs:[{type:'print',message:5} as never]});
assert.equal((await pending).status,'infrastructure_error');
