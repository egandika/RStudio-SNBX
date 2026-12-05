import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkBuildBudget} from '../scripts/check-build-budget.mjs';
const root=await mkdtemp(join(tmpdir(),'snbx-budget-'));
try{await mkdir(join(root,'.vite'));await writeFile(join(root,'.vite/manifest.json'),JSON.stringify({'index.html':{isEntry:true,file:'index.js',imports:['dep']},dep:{file:'dep.js'}}));await writeFile(join(root,'index.js'),'export const ok=true;');await writeFile(join(root,'dep.js'),'export const dependency=true;');let r=await checkBuildBudget(root,join(root,'report.json'));assert.equal(r.status,'passed');assert.equal(r.initialFiles.length,2);await writeFile(join(root,'index.js'),'x'.repeat(2700000));r=await checkBuildBudget(root,join(root,'report.json'));assert.equal(r.status,'failed');assert.ok(r.failures.includes('largestJsBytes'));assert.ok(r.failures.includes('initialJsBytes'));console.log('Build budget regression: manifest imports included; oversized artifact rejected.');}finally{await rm(root,{recursive:true,force:true});}
