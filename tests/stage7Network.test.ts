import assert from 'node:assert/strict';
import {MultiplayerSession,NETWORK_LIMITS} from '../src/multiplayer/broadcast';
import {createGameTree} from '../src/runtime/gameTree';
import {Instance,Player,RemoteEvent,Model} from '../src/runtime/instance';
import {validateTabSession,getTabSession} from '../src/multiplayer/session';
const wait=(ms=30)=>new Promise(r=>setTimeout(r,ms));
const room='stage7-'+crypto.randomUUID();const sessions:MultiplayerSession[]=[];const roots:ReturnType<typeof createGameTree>['game'][]=[];
const wire=new BroadcastChannel('rstudio-sbox-arena-v2');const messages:Record<string,any>[]=[];wire.onmessage=e=>messages.push(e.data);
function make(id:string,role:'server'|'client',r=room,clock=()=>performance.now()){const game=createGameTree().game;roots.push(game);const remote=Instance.new<RemoteEvent>('RemoteEvent',game.ReplicatedStorage);remote.Name='Shared';const player=Instance.new<Player>('Player');player.Name=id;player.Parent=game.Players;game.Players.LocalPlayer=player;const network=new MultiplayerSession(game,player,{id,role,room:r,name:id,userId:id==='server'?1:id==='a'?2:id==='b'?3:4},()=>{},clock);sessions.push(network);return {game,remote,player,network};}
try{
 const server=make('server','server'),a=make('a','client'),b=make('b','client'),other=make('other','client',room+'-other');await wait(60);
 assert.equal(server.game.Players.GetPlayers().length,3);assert.equal(a.network.diagnostics().selectedServerId,'server');
 let sender:Player|undefined,count=0;server.remote.OnServerEvent.Connect(p=>{sender=p!;count++;});a.remote.FireServer('payload',a.player.UserId);await wait();assert.equal(count,1);assert.equal(sender?.GetAttribute('SessionId'),'a');assert.notEqual(sender,a.player);
 const ac:unknown[][]=[],bc:unknown[][]=[];a.remote.OnClientEvent.Connect((...args)=>ac.push(args));b.remote.OnClientEvent.Connect((...args)=>bc.push(args));server.remote.FireClient(sender!,'private');await wait();assert.deepEqual(ac,[['private']]);assert.deepEqual(bc,[]);
 server.remote.FireAllClients('all');await wait();assert.deepEqual(ac.at(-1),['all']);assert.deepEqual(bc,[['all']]);assert.throws(()=>a.remote.FireClient(a.player),/Server/);const localRemote=Instance.new<RemoteEvent>('RemoteEvent',server.game.ReplicatedStorage);localRemote.Name='LocalLoop';let localSender:Player|null=null;localRemote.OnServerEvent.Connect(p=>{localSender=p;});localRemote.FireServer('local client');assert.equal(localSender,server.player);assert.throws(()=>other.remote.FireServer('no server'),/unique Server/);
 const sent=messages.find(m=>m.sender==='a'&&m.kind==='server');assert.ok(sent);wire.postMessage(sent);await wait();assert.equal(count,1);assert.ok(server.network.diagnostics().rejected>0);
 wire.postMessage({...sent,sequence:sent.sequence+1,identity:{...sent.identity,userId:99}});await wait();assert.equal(count,1);
 wire.postMessage({...sent,sender:'unknown-client',sequence:1});await wait();assert.equal(count,1);assert.equal(server.game.Players.GetPlayers().length,3);
 wire.postMessage({...sent,sequence:sent.sequence+1,kind:'all'});await wait();assert.deepEqual(bc,[['all']]);
 assert.throws(()=>a.remote.FireServer('x'.repeat(NETWORK_LIMITS.bytes)),/resource limit/);
 const secret=Instance.new('ModuleScript',a.game.ServerScriptService);assert.throws(()=>a.remote.FireServer(secret),/supported/);
 const dup=Instance.new('RemoteEvent',a.game.ReplicatedStorage);dup.Name='Shared';assert.throws(()=>a.remote.FireServer('ambiguous'),/Ambiguous/);dup.Destroy();
 // A sender cannot change its handshake identity, and unknown traffic cannot add Players.
 assert.equal(server.game.Players.GetPlayers().length,3);
 const peer=server.game.Players.GetPlayers().find(p=>p.Name==='b')!;const peerModel=Instance.new<Model>('Model',server.game.Workspace);peer.Character=peerModel;let leaving=0;server.game.Players.PlayerRemoving.Connect(p=>{if(p===peer){leaving++;assert.equal(p.Parent,server.game.Players);p.Parent=null;}});b.network.dispose();await wait();assert.equal(leaving,1);assert.equal(peer.IsDestroyed(),true);assert.equal(peerModel.IsDestroyed(),true);
 const retiredHello=messages.find(m=>m.sender==='b'&&m.kind==='hello');wire.postMessage(retiredHello);await wait();assert.equal(server.game.Players.GetPlayers().length,2);
 let limited=false;for(let i=0;i<1000;i++){try{a.remote.FireServer('burst');}catch(error){assert.match(String(error),/rate/);limited=true;break;}}assert.equal(limited,true);await wait();
 // Room conflict is sticky/fail-closed until a fresh session; it is not an authentication mechanism.
 const duplicateServer=make('second-server','server');await wait(60);assert.equal(server.network.diagnostics().state,'conflict');assert.equal(a.network.diagnostics().state,'conflict');assert.throws(()=>a.remote.FireServer('blocked'),/unique Server/);duplicateServer.network.dispose();
 assert.throws(()=>validateTabSession({id:'x',name:'x',room:'r'.repeat(65),userId:1,role:'client'}),/Invalid/);
 let clock=0;const ttlServer=make('server','server',room+'-ttl',()=>clock),ttlClient=make('a','client',room+'-ttl',()=>clock);await wait(60);assert.equal(ttlServer.game.Players.GetPlayers().length,2);clock=20000;await wait(2200);assert.equal(ttlServer.game.Players.GetPlayers().length,1);assert.equal(ttlClient.network.diagnostics().state,'conflict');
 const startup=other.network.waitForServer();other.network.dispose();await assert.rejects(()=>startup,/closed/);
 const storage=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:()=> 'null',setItem:()=>{}}});
 try{validateTabSession(getTabSession());}finally{if(storage)Object.defineProperty(globalThis,'sessionStorage',storage);else Reflect.deleteProperty(globalThis,'sessionStorage');}
 console.log('Stage 7 network audit passed: real BroadcastChannel routing, bound sender Player, unicast/all isolation, handshake/sequence/identity/role guards, room separation, bounded payload/references, disconnect ordering and duplicate-Server fail-closed. Same-origin protocol checks, NOT authenticated networking.');
}finally{wire.close();for(const session of sessions)session.dispose();for(const root of roots)root.Destroy();}
