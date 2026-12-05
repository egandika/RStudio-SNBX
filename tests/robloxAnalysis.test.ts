import assert from 'node:assert/strict';
import { analyzeLuau } from '../server/luauAnalysis';

const {access}=await import('node:fs/promises');
const {resolve}=await import('node:path');
const installed=await access(process.env.SBOX_LUAU_ANALYZER??resolve('.tools/luau-0.748/luau-analyze')).then(()=>true,()=>false);
if(!installed) {
  if(process.env.SBOX_REQUIRE_LUAU==='1')throw new Error('Required native Luau analyzer is missing');
  console.log('SKIP Roblox API integrations: run npm run setup:luau');
} else {

for (const prefix of ['', '--!strict\n']) {
  const good=await analyzeLuau(prefix+'local p=Instance.new("Part");p.Position=Vector3.zero');
  assert.equal(good.status,'pass',JSON.stringify(good));
  const bad=await analyzeLuau(prefix+'local p=Instance.new("Part");p.Position="bad"');
  assert.equal(bad.status,'fail',JSON.stringify(bad));
  assert.ok(bad.diagnostics.some(d=>d.message.includes('Vector3')));
}
const source='--!strict\nlocal m=require(script.Parent.Counter)\nlocal value:number=m.value\nprint(value)';
const module={id:'counter',name:'Counter',className:'ModuleScript',source:'return {value=42}',children:[]};
const context={scriptId:'main',tree:{id:'game',name:'game',className:'DataModel',children:[{id:'ss',name:'ServerScriptService',className:'ServerScriptService',children:[{id:'main',name:'Main',className:'Script',children:[]},module]}]}};
const good=await analyzeLuau(source,{context});
assert.equal(good.status,'pass',JSON.stringify(good));
module.source='return {value="bad"}';
const bad=await analyzeLuau(source,{context});
assert.equal(bad.status,'fail',JSON.stringify(bad));
assert.notEqual(good.contextHash,bad.contextHash);
assert.ok(bad.diagnostics.some(d=>d.scriptId==='main'&&d.line===3));
module.source='--!strict\nlocal value:number="bad"\nreturn {value=value}';
const moduleError=await analyzeLuau(source,{context});
assert.equal(moduleError.status,'fail',JSON.stringify(moduleError));
assert.ok(moduleError.diagnostics.some(d=>d.scriptId==='counter'&&d.file?.startsWith('module_')&&d.line===2));
await assert.rejects(async()=>{const {prepareContext}=await import('../server/analysisContext');const {robloxDefinitions}=await import('../server/robloxDefinitions');prepareContext({...context,scriptId:'absent'},source,await robloxDefinitions());});
console.log('Roblox API/context focused regressions passed');

// Real shipped demo, not a rewritten test copy: strict API + gameplay have separate tests.
const {createDemoGameTree}=await import('../src/runtime/gameTree');
const {LuaSourceContainer}=await import('../src/runtime/instance');
const {game}=createDemoGameTree();
const demo=game.GetDescendants().find(v=>v.Name==='CoinManager') as InstanceType<typeof LuaSourceContainer>;
function snapshot(v:import('../src/runtime/instance').RBXInstance):import('../shared/analysisContext').AnalysisNode {
  return {id:v.Id,name:v.Name,className:v.ClassName,...(v instanceof LuaSourceContainer?{source:v.Source}:{}),children:v.GetChildren().map(snapshot)};
}
const demoResult=await analyzeLuau(demo.Source,{context:{tree:snapshot(game),scriptId:demo.Id}});
assert.equal(demoResult.status,'pass',JSON.stringify(demoResult));
module.source='return {value=42}';
for(const path of ['script.Parent:WaitForChild("Counter")','script.Parent:FindFirstChild("Counter")','game:GetService("ServerScriptService").Counter']) {
 const r=await analyzeLuau(`--!strict\nlocal m=require(${path})\nlocal n:number=m.value\nprint(n)`,{context});
 assert.equal(r.status,'pass',JSON.stringify(r));
}
const collision=structuredClone(context);
collision.tree.children[0].children[1].name='Destroy';
const collidingMethod=await analyzeLuau('local m=require(script.Parent:FindFirstChild("Destroy")); print(m.value)',{context:collision});
assert.equal(collidingMethod.status,'pass',JSON.stringify(collidingMethod));
const collidingProperty=await analyzeLuau('local m=require(script.Parent.Destroy); print(m.value)',{context:collision});
assert.notEqual(collidingProperty.status,'pass',JSON.stringify(collidingProperty));
const duplicate=structuredClone(context);
duplicate.tree.children[0].children.push({...module,id:'duplicate'});
const ambiguous=await analyzeLuau('local m=require(script.Parent.Counter);print(m)',{context:duplicate});
assert.notEqual(ambiguous.status,'pass',JSON.stringify(ambiguous));
const {prepareContext}=await import('../server/analysisContext');
const {robloxDefinitions}=await import('../server/robloxDefinitions');
const definitions=await robloxDefinitions();
const wrongClass=structuredClone(context);
wrongClass.tree.children[0].children[1].className='Vector3';
assert.throws(()=>prepareContext(wrongClass,source,definitions),/Unknown context class/);
const cycle:import('../shared/analysisContext').AnalysisContext=structuredClone(context);
cycle.tree.children.push(cycle.tree);
assert.throws(()=>prepareContext(cycle,source,definitions),/unique|depth/);
assert.throws(()=>prepareContext({...context,tree:{...context.tree,name:'bad\tname'}},source,definitions),/metadata/);
console.log('Demo, literal lookup, collision, ambiguity and invalid context regressions passed');

for(const invalid of ['local p=Instance.new("NotARealClass")','local s=game:GetService("NotARealService")']) {
 const result=await analyzeLuau(invalid);
 assert.equal(result.status,'fail',JSON.stringify(result));
}
const classes=['Part','Folder','IntValue','BoolValue','StringValue','NumberValue','Model','Attachment'];
const bound=await analyzeLuau(classes.map((name,i)=>`local p${i}=Instance.new("${name}");print(p${i}.Name)`).join('\n'));
assert.equal(bound.status,'pass',JSON.stringify(bound));
const overflow=await analyzeLuau([...classes,'WeldConstraint'].map(name=>`print(Instance.new("${name}"))`).join('\n'));
assert.equal(overflow.status,'unsupported',JSON.stringify(overflow));
const large:import('../shared/analysisContext').AnalysisContext=structuredClone(context);
large.tree.children[0].children[1].source='x'.repeat(512*1024+1);
assert.throws(()=>prepareContext(large,source,definitions),/512 KiB/);
const tooMany:import('../shared/analysisContext').AnalysisContext=structuredClone(context);
for(let i=0;i<128;i++)tooMany.tree.children.push({id:`extra${i}`,name:`Extra${i}`,className:'Folder',children:[]});
assert.throws(()=>prepareContext(tooMany,source,definitions),/128 nodes/);
console.log('Constructor specialization and context resource bounds passed');

}
