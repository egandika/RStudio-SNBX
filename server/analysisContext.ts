import { createHash } from "node:crypto";
import type { AnalysisNode } from "../shared/analysisContext";
export interface PreparedContext {
  definitions: string;
  edges: string;
  files: Map<string,{source:string;scriptId:string}>;
  hash?: string;
  serviceTypes?: Record<string,string>;
}
/** Validate everything before creating paths or compiling a request. */
export function prepareContext(value: unknown, source: string, definitions: string): PreparedContext {
  const files:PreparedContext['files']=new Map([['source.luau',{source,scriptId:'source'}]]);
  if(value===undefined)return {definitions,edges:'',files};
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('context must be an object');
  const input=value as {tree:unknown;scriptId:unknown};
  if(typeof input.scriptId!=='string')throw new Error('context.scriptId must be a string');
  const nodes:AnalysisNode[]=[], parents:number[]=[], indexes=new Map<string,number>();let bytes=Buffer.byteLength(source);
  const classes=new Map<string,{parent?:string;members:Set<string>}>();
  for (const match of definitions.matchAll(/declare extern type (\w+)(?: extends (\w+))? with\n([\s\S]*?)^end/gm))
    classes.set(match[1],{parent:match[2],members:new Set([...match[3].matchAll(/^\s*(?:function\s+)?(\w+)\s*[:(]/gm)].map(m=>m[1]))});
  function isInstance(name:string):boolean {
    const seen=new Set<string>();
    while(name&&!seen.has(name)){if(name==='Instance')return true;seen.add(name);name=classes.get(name)?.parent??'';}
    return false;
  }
  function hasMember(name:string,key:string):boolean {
    const seen=new Set<string>();
    while(name&&!seen.has(name)){seen.add(name);const c=classes.get(name);if(c?.members.has(key))return true;name=c?.parent??'';}
    return false;
  }
  function visit(raw:unknown,parent:number,depth:number):void {
    if(depth>32||nodes.length>=128)throw new Error('Analysis context exceeds 128 nodes or depth 32');
    if(!raw||typeof raw!=='object'||Array.isArray(raw))throw new Error('Invalid context node');
    const n=raw as AnalysisNode;
    for(const key of ['id','name','className'] as const)if(typeof n[key]!=='string'||n[key].length>128||/[\x00-\x1f\x7f]/.test(n[key]))throw new Error('Invalid context node metadata');
    if(!n.id||indexes.has(n.id))throw new Error('Context IDs must be unique and nonempty');
    if(!isInstance(n.className))throw new Error(`Unknown context class ${n.className}`);
    if(!Array.isArray(n.children))throw new Error('Context children must be an array');
    if(n.source!==undefined&&typeof n.source!=='string')throw new Error('Context source must be a string');
    if(n.source?.includes('\0'))throw new Error('Context source contains NUL');
    if(n.id!==input.scriptId){bytes+=Buffer.byteLength(n.source??'');if(bytes>512*1024)throw new Error('Total analysis source exceeds 512 KiB');}
    const index=nodes.length;indexes.set(n.id,index);nodes.push(n);parents.push(parent);
    n.children.forEach(child=>visit(child,index,depth+1));
  }
  visit(input.tree,-1,0);
  if(nodes[0].className!=='DataModel')throw new Error('Context root must be DataModel');
  const target=indexes.get(input.scriptId);if(target===undefined||!['Script','LocalScript','ModuleScript'].includes(nodes[target].className))throw new Error('Context scriptId must identify a script');
  files.set('source.luau',{source,scriptId:input.scriptId});
  const edges:string[]=[];
  const edge=(a:string|number,b:string,c:string|number)=>edges.push(`${a}\t${b}\t${c}`);
  const workspace=nodes.findIndex((n,i)=>parents[i]===0&&n.className==='Workspace');
  const keywords=new Set('and break continue do else elseif end export false for function if in local nil not or repeat return then true type until while'.split(' '));
  const declarations=nodes.map((n,index)=>{
    const children=nodes.map((child,i)=>({child,i})).filter(x=>parents[x.i]===index);
    const counts=new Map<string,number>();for(const {child} of children)counts.set(child.name,(counts.get(child.name)??0)+1);
    const fields:string[]=[];
    if(parents[index]>=0){fields.push(`Parent: SboxNode${parents[index]}`);edge(index,'Parent',parents[index]);}
    for(const {child,i}of children) {
      // A duplicate or property-shadowing child must not silently resolve.
      if(counts.get(child.name)!==1)continue;
      edge(index,'@child:'+child.name,i);
      if(hasMember(n.className,child.name))continue;
      edge(index,child.name,i);
      if(/^[A-Za-z_]\w*$/.test(child.name)&&!keywords.has(child.name))fields.push(`${child.name}: SboxNode${i}`);
    }
    return `declare extern type SboxNode${index} extends ${n.className} with\n${fields.join('\n')}\nend`;
  }).join('\n');
  function bind(file:string,index:number){edge(file,'script',index);edge(file,'game',0);if(workspace>=0)edge(file,'workspace',workspace);}
  bind('source.luau',target);
  nodes.forEach((n,i)=>{
    if(n.className!=='ModuleScript')return;
    const file=i===target?'source.luau':`module_${i}.luau`;
    if(i!==target&&n.source===undefined)return;
    if(i!==target)files.set(file,{source:n.source!,scriptId:n.id});
    edge(i,'@file',file);bind(file,i);
  });
  const services=new Map<string,number[]>();
  nodes.forEach((n,i)=>{if(parents[i]===0)services.set(n.className,[...(services.get(n.className)??[]),i]);});
  for(const [className,ids]of services)if(ids.length===1)edge(0,'@service:'+className,ids[0]);
  const serviceTypes:Record<string,string>=Object.create(null);
  for(const [name,ids]of services)if(ids.length===1)serviceTypes[name]=`SboxNode${ids[0]}`;
  const hash=createHash('sha256').update(JSON.stringify(value)).digest('hex');
  return {definitions:definitions+'\n'+declarations,edges:edges.join('\n'),files,hash,serviceTypes};
}
