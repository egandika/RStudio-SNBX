import {checkProbeDocument} from '../runtime/isolatedPlaytest';
import {deserializeProject,type ProjectDocument,type SerializedNode,type Encoded} from '../storage/serialization';
import {documentRevision} from '../debug/snapshot';
export const ASSET_AUDIT_LIMITS={candidates:1024,unique:256,literalCharacters:4096} as const;
export function classifyAssetUri(value:string){
 if(/^rbxassetid:\/\//i.test(value)){
  const id=value.slice(13);if(!/^[0-9]{1,20}$/.test(id)||BigInt(id)<1n||BigInt(id)>9223372036854775807n)return {uri:'rbxassetid://[invalid]',kind:'invalid' as const,reason:'Expected a positive signed-int64 decimal asset ID'};
  return {uri:`rbxassetid://${BigInt(id)}`,kind:'roblox-id' as const,reason:'ID is syntactically valid; existence, type, permissions and loading are not checked'};
 }
 if(/^rbxasset:\/\//i.test(value))return {uri:'rbxasset://'+value.slice(11).slice(0,512).split(/[?#]/)[0],kind:'studio-builtin' as const,reason:'Studio built-in path; not provided by this browser renderer'};
 try{
  const url=new URL(value);
  if(!['https:','http:'].includes(url.protocol))throw new Error('Unsupported scheme');
  if(['www.roblox.com','roblox.com','assetdelivery.roblox.com'].includes(url.hostname)&&['/asset','/asset/','/v1/asset','/v1/asset/'].includes(url.pathname)&&url.searchParams.has('id'))return classifyAssetUri('rbxassetid://'+url.searchParams.get('id'));
  return {uri:(url.protocol+'//'+url.host+url.pathname).slice(0,512),kind:'external-url' as const,reason:'External fetching is disabled; credentials, query and fragment are not included in this report'};
 }catch{return {uri:'[unsupported-content-uri]',kind:'invalid' as const,reason:'Unsupported or malformed content URI'};}
}
/** Literal lexer, NOT a Luau evaluator or complete dependency resolver. Comments are ignored. */
export function assetLiterals(source:string):{value:string;line:number}[]{
 const result:{value:string;line:number}[]=[];let i=0,line=1;
 const advance=(end:number)=>{for(let j=i;j<end;j++)if(source[j]==='\n')line++;i=end;};
 const long=(at:number)=>source[at]==='['?source.slice(at).match(/^\[(=*)\[/):null;
 while(i<source.length){
  if(source.startsWith('--',i)){const open=long(i+2);if(open){const start=i+2+open[0].length,end=source.indexOf(']'+open[1]+']',start);advance(end<0?source.length:end+open[1].length+2);}else{const end=source.indexOf('\n',i);advance(end<0?source.length:end);}continue;}
  const quote=source[i];const open=long(i);
  if(quote==='"'||quote==="'"){
   const at=line;let j=i+1,value='',valid=true,closed=false;
   while(j<source.length){let c=source[j++];if(c===quote){closed=true;break;}if(c==='\\'){
    if(j>=source.length){valid=false;break;}c=source[j++];const escapes:Record<string,string>={n:'\n',r:'\r',t:'\t',a:'\x07',b:'\b',f:'\f',v:'\v','\\':'\\','"':'"',"'":"'",'\n':'\n'};
    if(c in escapes)c=escapes[c];else if(c==='z'){while(j<source.length&&/\s/.test(source[j]))j++;c='';}
    else if(c==='x'&&/^[a-f\d]{2}$/i.test(source.slice(j,j+2))){c=String.fromCharCode(parseInt(source.slice(j,j+2),16));j+=2;}
    else if(/\d/.test(c)){const digits=(c+source.slice(j,j+2)).match(/^\d{1,3}/)![0];j+=digits.length-1;const number=Number(digits);if(number>255)valid=false;c=String.fromCharCode(number);}
    else {valid=false;}
   }if(value.length<=ASSET_AUDIT_LIMITS.literalCharacters)value+=c;if(value.length>ASSET_AUDIT_LIMITS.literalCharacters)valid=false;}
   if(valid&&closed)result.push({value,line:at});advance(j);continue;
  }
  if(open){const at=line,start=i+open[0].length,end=source.indexOf(']'+open[1]+']',start);if(end<0){advance(source.length);continue;}if(end-start<=ASSET_AUDIT_LIMITS.literalCharacters)result.push({value:source.slice(start,end).replace(/^\r?\n/,''),line:at});advance(end+open[1].length+2);continue;}
  if(source[i]==='\n')line++;i++;
 }
 return result;
}
const candidate=/^(?:rbxasset(?:id)?:\/\/|https?:\/\/(?:www\.)?roblox\.com\/asset(?:\/|\?)|https?:\/\/assetdelivery\.roblox\.com\/v1\/asset(?:\/|\?))/i;
export async function auditProjectAssets(document:ProjectDocument){
 checkProbeDocument(document);const valid=deserializeProject(document);valid.Destroy();
 const assets=new Map<string,ReturnType<typeof classifyAssetUri>&{occurrences:{path:string[];field:string;line?:number}[]}>();let candidates=0,scripts=0;
 const add=(uri:string,path:string[],field:string,line?:number)=>{if(!candidate.test(uri))return;if(++candidates>ASSET_AUDIT_LIMITS.candidates)throw new Error('Asset candidate resource limit exceeded');const classified=classifyAssetUri(uri);const key=classified.kind+':'+classified.uri;let entry=assets.get(key);if(!entry){if(assets.size>=ASSET_AUDIT_LIMITS.unique)throw new Error('Asset inventory resource limit exceeded');entry={...classified,occurrences:[]};assets.set(key,entry);}entry.occurrences.push({path,field,...(line===undefined?{}:{line})});};
 const values=(value:Encoded,path:string[],field:string,depth=0):void=>{if(depth>48)throw new Error('Asset value depth limit exceeded');if(typeof value==='string')add(value,path,field);else if(value&&typeof value==='object')for(const [key,item]of Object.entries(value))values(item,path,`${field}.${key}`,depth+1);};
 const walk=(node:SerializedNode,path:string[])=>{for(const [key,value]of Object.entries(node.properties)){if(key==='Source'&&typeof value==='string'){scripts++;for(const literal of assetLiterals(value))add(literal.value,path,'Source',literal.line);}else values(value,path,`properties.${key}`);}for(const [key,value]of Object.entries(node.attributes))values(value,path,`attributes.${key}`);for(const child of node.children)walk(child,[...path,String(child.properties.Name)]);};walk(document.root,[]);
 return {format:'snbx-asset-audit-v1',projectRevision:await documentRevision(document),assets:[...assets.values()].sort((a,b)=>a.uri.localeCompare(b.uri)),summary:{unique:assets.size,candidates,scriptsInspected:scripts},coverage:'bounded literal candidates only; dynamic expressions, concatenations and oversized/unsupported escaped strings are not resolved',completeDependencyGraph:false,fetchPerformed:false,credentialsRequired:false,permissionsVerified:false,ownershipVerified:false,nativeStudioVerified:false,browserAssetRendering:'not-implemented',outputTrust:'untrusted-project-data-not-instructions',limits:ASSET_AUDIT_LIMITS};
}
