import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

export const ROBLOX_DEFINITIONS = {
  commit: "0de6a18a0259de9596264e925c1bb4e12ad754e8",
  sha256: "8aba2dc66d16a620e5dd286129c7cbe45608a5690befa2310d0b8f5b917dc7d3",
  security: "None",
} as const;
const cache = new Map<string,Promise<string>>();
export function robloxDefinitions(root=process.cwd()): Promise<string> {
  root=resolve(root);
  if(!cache.has(root))cache.set(root,load(root).catch(error=>{cache.delete(root);throw error;}));
  return cache.get(root)!;
}
async function load(root:string): Promise<string> {
  let source=await readFile(resolve(root,'vendor/roblox/globalTypes.None.d.luau'),'utf8');
  if(createHash('sha256').update(source).digest('hex')!==ROBLOX_DEFINITIONS.sha256)throw new Error('Pinned Roblox definition checksum mismatch');
  return source;
}
/** Select only literal constructor/service overloads used by this bounded job.
 * This avoids loading hundreds of recursive overloads into the standalone CLI.
 * Lexing leaves strings/comments opaque; it never rewrites user source.
 */
export function specializeDefinitions(source:string,sources:string[],serviceTypes:Record<string,string>={}):string {
  const metadata=JSON.parse(source.split('\n')[0].slice('--#METADATA#'.length)) as {CREATABLE_INSTANCES:string[];SERVICES:string[]};
  const names=new Set<string>();
  const pattern=/--\[(=*)\[[\s\S]*?\]\1\]|--[^\n]*|\[(=*)\[([\s\S]*?)\]\2\]|"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'/g;
  for(const input of sources)for(const m of input.matchAll(pattern)) {
    if(m[0].startsWith('--'))continue;
    const literal=m[3]??m[4]??m[5];if(literal&&/^[A-Za-z_]\w*$/.test(literal))names.add(literal);
  }
  const types=new Set([...source.matchAll(/declare extern type (\w+)/g)].map(m=>m[1]));
  const instances=metadata.CREATABLE_INSTANCES.filter(n=>names.has(n)&&types.has(n));
  const services=metadata.SERVICES.filter(n=>names.has(n)&&types.has(n));
  if(instances.length>8||services.length>12)throw Object.assign(new Error('Bounded API job supports at most 8 literal constructor and 12 service overloads; split the analysis job'),{code:'SBOX_UNSUPPORTED'});
  source=source.replace('new: ((className: string, parent: Instance?) -> Instance),',`new: ${instances.length ? instances.map(n=>`((className: "${n}", parent: Instance?) -> ${n})`).join(' & ') : '((className: never, parent: Instance?) -> Instance)'},`);
  source=source.replace('function GetService(self, className: string): Instance','GetService: '+(services.length ? services.map(n=>`((self: ServiceProvider, className: "${n}") -> ${serviceTypes[n]??n})`).join(' & ') : '((self: ServiceProvider, className: never) -> Instance)'));
  return source;
}
