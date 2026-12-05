import {readFile,readdir,stat,mkdir,writeFile} from 'node:fs/promises';
import {resolve,relative,sep} from 'node:path';
import {gzipSync} from 'node:zlib';
import {pathToFileURL} from 'node:url';
export const BUILD_BUDGETS={initialJsBytes:1400000,initialJsGzipBytes:450000,allJsBytes:6500000,largestJsBytes:2600000,wasmBytes:1000000,sourceMapBytes:24000000};
export async function checkBuildBudget(root='dist',output='.cache/audit/build-budget.json'){
 root=resolve(root);const manifest=JSON.parse(await readFile(resolve(root,'.vite/manifest.json'),'utf8'));const rows=[];
 const walk=async dir=>{for(const name of await readdir(dir)){const path=resolve(dir,name),info=await stat(path);if(info.isDirectory())await walk(path);else {const data=await readFile(path);rows.push({file:relative(root,path).split(sep).join('/'),bytes:data.length,gzipBytes:gzipSync(data).length});}}};await walk(root);
 const entry=Object.entries(manifest).find(([,m])=>m.isEntry);if(!entry)throw new Error('Build manifest entry missing');const initial=new Set();
 const visit=key=>{const node=manifest[key];if(!node)throw new Error('Broken build import');if(initial.has(node.file))return;initial.add(node.file);for(const name of node.imports??[])visit(name);};visit(entry[0]);
 const sum=(filter,key='bytes')=>rows.filter(filter).reduce((n,r)=>n+r[key],0);
 const actual={initialJsBytes:sum(r=>initial.has(r.file)&&r.file.endsWith('.js')),initialJsGzipBytes:sum(r=>initial.has(r.file)&&r.file.endsWith('.js'),'gzipBytes'),allJsBytes:sum(r=>r.file.endsWith('.js')),largestJsBytes:Math.max(0,...rows.filter(r=>r.file.endsWith('.js')).map(r=>r.bytes)),wasmBytes:sum(r=>r.file.endsWith('.wasm')),sourceMapBytes:sum(r=>r.file.endsWith('.map'))};
 const failures=Object.keys(BUILD_BUDGETS).filter(key=>actual[key]>BUILD_BUDGETS[key]);const result={format:'snbx-build-budget-v1',status:failures.length?'failed':'passed',scope:'artifact bytes, not load time/native performance; gzip computed locally, not proof of HTTP compression',budgets:BUILD_BUDGETS,actual,failures,initialFiles:[...initial].sort(),files:rows.sort((a,b)=>a.file.localeCompare(b.file))};
 await mkdir(resolve(output,'..'),{recursive:true});await writeFile(output,JSON.stringify(result,null,2)+'\n');return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){const report=await checkBuildBudget();console.log(JSON.stringify({status:report.status,actual:report.actual,budgets:report.budgets}));if(report.failures.length)process.exitCode=1;}
