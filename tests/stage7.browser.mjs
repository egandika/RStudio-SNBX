import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE??'playwright');
const base=process.env.SBOX_BROWSER_URL??'http://127.0.0.1:4175';
const log=await readFile(process.env.SBOX_AUDIT_SERVER_LOG??'/tmp/stage7-dev.log','utf8');
const token=[...log.matchAll(/bearer token: ([^\s]+)/g)].at(-1)?.[1];if(!token)throw new Error('Audit credential unavailable');
const headers={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
const browser=await chromium.launch({headless:true,executablePath:process.env.CHROMIUM_EXECUTABLE,args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=swiftshader']});
try{
 const context=await browser.newContext();const pages=[],ids=[],errors=[];const room='browser-stage7-'+crypto.randomUUID();
 const wait=async fn=>{const start=performance.now();while(!await fn()){if(performance.now()-start>15000)throw new Error('Stage 7 browser condition timeout');await new Promise(r=>setTimeout(r,50));}};
 const call=async(i,tool,args)=>{const response=await fetch(`${base}/api/agent/${tool}`,{method:'POST',headers,body:JSON.stringify({...args,browserId:ids[i]})});const data=await response.json();if(!response.ok||data.error)throw new Error(data.error??`HTTP ${response.status}`);return data.result;};
 for(let i=0;i<3;i++){
  const page=await context.newPage();pages.push(page);page.on('pageerror',e=>errors.push(String(e)));await page.goto(base);
  await page.locator('.mcp-status.connected').waitFor();ids.push((await page.locator('.mcp-status.connected').getAttribute('title')).split(': ')[1]);
  await page.getByLabel('Simulation room').fill(room);await page.getByLabel('Simulation role').selectOption(i===0?'server':'client');
 }
 const serverSource=`
local players=game.Players
players.RespawnTime=0.1
local run=game:GetService('RunService');assert(run:IsServer() and players.LocalPlayer==nil)
local r=game.ReplicatedStorage.Stage7Remote
local seen={};local count=0
players.PlayerAdded:Connect(function(p)
 p:SetAttribute('Generations',0)
 p.CharacterAdded:Connect(function(char)
  local n=p:GetAttribute('Generations')+1;p:SetAttribute('Generations',n)
  if n==1 then task.delay(0.6,function()if char.Parent then char.Humanoid.Health=0 end end)end
 end)
end)
r.OnServerEvent:Connect(function(p,kind)
 assert(run:IsServer() and kind=='ping' and p.Parent==players)
 if seen[p] then return end;seen[p]=true;count+=1
 r:FireClient(p,'pong',p.UserId)
 if count==2 then r:FireAllClients('all') end
end)
`;
 const listener=`local run=game:GetService('RunService');assert(run:IsClient());local p=game.Players.LocalPlayer;local r=game.ReplicatedStorage.Stage7Remote
r.OnClientEvent:Connect(function(kind,id)assert(run:IsClient());if kind=='pong' then assert(id==p.UserId);print('stage7 pong')else assert(kind=='all');print('stage7 all')end end)
assert(not pcall(function()r:FireAllClients('forbidden')end))
`;
 for(let i=0;i<3;i++){
  await call(i,'sbox_upsert_instance',{path:'ReplicatedStorage.Stage7Remote',className:'RemoteEvent'});
  await call(i,'sbox_upsert_script',{path:'ServerScriptService.Stage7Lifecycle',className:'Script',source:serverSource});
  await call(i,'sbox_upsert_script',{path:'StarterPlayer.StarterPlayerScripts.Stage7Client',className:'LocalScript',source:listener+(i===0?'':`r:FireServer('ping')`)});
 }
 const editorRevision=(await call(0,'sbox_debug_snapshot',{target:'editor'})).revision;
 await call(0,'sbox_playtest_control',{action:'legacy_play'});
 const initial=(await call(0,'sbox_get_tree',{})).document;const find=(node,predicate)=>predicate(node)?node:node.children.map(n=>find(n,predicate)).find(Boolean);
 const initialPlayer=find(initial.root,n=>n.className==='Player');const initialCharacter=initialPlayer.properties.Character.ref;
 await call(1,'sbox_playtest_control',{action:'legacy_play'});await call(2,'sbox_playtest_control',{action:'legacy_play'});
 for(let i=1;i<3;i++)await wait(async()=>{const logs=(await call(i,'sbox_read_console',{})).logs;return logs.some(l=>l.message==='stage7 pong')&&logs.some(l=>l.message==='stage7 all');});
 for(let i=1;i<3;i++){const logs=(await call(i,'sbox_read_console',{})).logs;assert.equal(logs.filter(l=>l.message==='stage7 pong').length,1);assert.deepEqual(logs.filter(l=>l.type==='error'),[]);}
 await wait(async()=>{const doc=(await call(0,'sbox_get_tree',{})).document;const p=find(doc.root,n=>n.id===initialPlayer.id);return p?.attributes.Generations===2;});
 const serverState=await call(0,'sbox_get_tree',{});const respawned=find(serverState.document.root,n=>n.id===initialPlayer.id);assert.notEqual(respawned.properties.Character.ref,initialCharacter);assert.equal(serverState.multiplayer.peerCount,2);assert.equal(serverState.multiplayer.authenticated,false);
 const afterRespawn=await call(0,'sbox_read_console',{});assert.equal(afterRespawn.leaderstats.Coins,0);assert.deepEqual(afterRespawn.logs.filter(l=>l.type==='error'),[]);
 await call(2,'sbox_playtest_control',{action:'stop'});await wait(async()=>(await call(0,'sbox_get_tree',{})).multiplayer.peerCount===1);
 await call(1,'sbox_playtest_control',{action:'stop'});await call(0,'sbox_playtest_control',{action:'stop'});
 assert.equal((await call(0,'sbox_debug_snapshot',{target:'editor'})).revision,editorRevision);
 // A server script disables initial character spawn: built Worker frames must support a null root.
 const state=await call(0,'sbox_edit_transaction',{action:'status'});
 const plan=await call(0,'sbox_edit_transaction',{action:'preview',baseRevision:state.revision,operations:[{tool:'sbox_upsert_script',args:{path:'ServerScriptService.Stage7Lifecycle',className:'Script',source:'game.Players.CharacterAutoLoads=false'}},{tool:'sbox_upsert_script',args:{path:'StarterPlayer.StarterPlayerScripts.Stage7Client',className:'LocalScript',source:'assert(game.Players.LocalPlayer.Character==nil);print("stage7 no character")'}}]});
 const commit=await call(0,'sbox_edit_transaction',{action:'commit',baseRevision:state.revision,planId:plan.planId,acknowledgeMutation:true});
 await call(0,'sbox_playtest_control',{action:'worker_play'});await wait(async()=>(await call(0,'sbox_playtest_control',{action:'worker_status'})).state==='playing');
 const noCharacter=await call(0,'sbox_playtest_control',{action:'worker_status'});assert.equal(noCharacter.rootId,null);assert.ok(noCharacter.logs.some(l=>l.message==='stage7 no character'));
 await call(0,'sbox_playtest_control',{action:'worker_stop'});await call(0,'sbox_edit_transaction',{action:'undo',baseRevision:commit.revision,acknowledgeMutation:true});
 // Recovered built Worker auto-respawns a full rig and keeps its mirror healthy.
 await call(0,'sbox_playtest_control',{action:'worker_play'});let firstRoot;await wait(async()=>{const s=await call(0,'sbox_playtest_control',{action:'worker_status'});firstRoot=s.rootId;return s.state==='playing'&&firstRoot;});
 await wait(async()=>{const s=await call(0,'sbox_playtest_control',{action:'worker_status'});const p=s.document?find(s.document.root,n=>n.className==='Player'):null;return s.state==='playing'&&s.rootId&&p?.attributes.Generations>=2;});
 await call(0,'sbox_playtest_control',{action:'worker_stop'});
 assert.equal((await call(0,'sbox_debug_snapshot',{target:'editor'})).revision,editorRevision);assert.deepEqual(errors,[]);
 console.log('Stage 7 browser acceptance passed: three real tabs/one Server/two Clients; bound-sender ping/pong and broadcast, unicast isolation, automatic full-rig respawn with stable Player/stats, disconnect cleanup, editor unchanged, dedicated Worker null-root frames and respawn recovery, no page errors. Not native Roblox networking.');
}finally{await browser.close();}
