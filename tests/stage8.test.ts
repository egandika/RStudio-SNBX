import assert from 'node:assert/strict';
import {Instance,Script} from '../src/runtime/instance';
import {createGameTree} from '../src/runtime/gameTree';
import {serializeProject} from '../src/storage/serialization';
import {auditProjectAssets,classifyAssetUri,assetLiterals} from '../src/assets/assetAudit';
import {StableResourcePool} from '../src/performance/stableResourcePool';
assert.equal(classifyAssetUri('rbxassetid://000123').uri,'rbxassetid://123');
for(const id of ['0','-1','1e3','9223372036854775808','123?token=private'])assert.equal(classifyAssetUri('rbxassetid://'+id).kind,'invalid');
assert.equal(classifyAssetUri('https://www.roblox.com/asset/?id=123&secret=hidden').uri,'rbxassetid://123');
assert.ok(!JSON.stringify(classifyAssetUri('https://name:password@example.com/file?secret=value#hidden')).match(/password|value|hidden/));
const literals=assetLiterals(`-- "rbxassetid://999"\n--[=[ 'rbxassetid://888' ]=]\nlocal a="rbxassetid://123"\nlocal b=[==[rbxasset://textures/test.png]==]\nlocal c='rbxassetid:\\x2f\\047456'`);
assert.deepEqual(literals.map(v=>v.value),['rbxassetid://123','rbxasset://textures/test.png','rbxassetid://456']);assert.equal(literals[0].line,3);
const tree=createGameTree();try{
 const code=Instance.new<Script>('Script',tree.game.ServerScriptService);code.Name='Assets';code.Source=`-- 'rbxassetid://999'\nlocal uri='rbxassetid://123'\nlocal duplicate='https://www.roblox.com/asset/?id=123&token=PRIVATE'\nlocal builtin='rbxasset://textures/test.png'\nlocal unknown='rbxassetid://bad'\nlocal external='https://www.roblox.com/asset/?credential=PRIVATE'`;
 tree.game.SetAttribute('Texture','rbxassetid://456');const before=serializeProject(tree.game);const report=await auditProjectAssets(before);
 assert.equal(report.fetchPerformed,false);assert.equal(report.permissionsVerified,false);assert.equal(report.completeDependencyGraph,false);assert.equal(report.summary.unique,5);
 assert.equal(report.assets.find(a=>a.uri==='rbxassetid://123')?.occurrences.length,2);assert.ok(!JSON.stringify(report).includes('PRIVATE'));assert.ok(!report.assets.some(a=>a.uri.includes('999')));
 assert.equal(code.Source,(before.root.children.find(n=>n.className==='ServerScriptService')!.children[0].properties.Source));
 code.Source=Array.from({length:1025},()=>`local a='rbxassetid://123'`).join('\n');await assert.rejects(()=>auditProjectAssets(serializeProject(tree.game)),/candidate resource/);
 const start=performance.now();assetLiterals(' '.repeat(1000000));assert.ok(performance.now()-start<3000,'Literal scan exceeded conservative smoke ceiling');
}finally{tree.game.Destroy();}
let next=0;const disposed:number[]=[];const pool=new StableResourcePool(()=>({id:++next}),r=>disposed.push(r.id),400);
const ids=Array.from({length:300},(_,i)=>String(i));for(let i=0;i<100;i++)pool.reconcile([...ids]);assert.equal(pool.snapshot().created,300);assert.equal(pool.snapshot().disposed,0);
const old=pool.get('1');pool.reconcile([...ids].reverse());assert.equal(pool.get('1'),old);assert.throws(()=>pool.reconcile(['1','1']),/Duplicate/);assert.equal(pool.snapshot().active,300);assert.throws(()=>pool.reconcile(Array.from({length:401},(_,i)=>String(i))),/resource limit/);
pool.reconcile(['1']);assert.equal(disposed.length,299);pool.clear();pool.clear();assert.equal(disposed.length,300);
let failing=false;let cleanups=0;const atomic=new StableResourcePool(()=>{if(failing)throw new Error('creation failed');return {};},()=>cleanups++);atomic.reconcile(['old']);failing=true;assert.throws(()=>atomic.reconcile(['new']),/creation failed/);assert.equal(atomic.snapshot().active,1);assert.ok(atomic.get('old'));atomic.clear();assert.equal(cleanups,1);
console.log('Stage 8 audit passed: asset IDs/redaction/literal provenance/comments/limits/no-fetch; stable render resource reuse, bounds, failed creation preserves old resources and cleanup.');
