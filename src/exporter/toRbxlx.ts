import {CFrame,Color3,EnumItem,Vector3} from '../runtime/datatypes';
import {DataModel,RBXInstance,Instance} from '../runtime/instance';
import {FidelityError,persistentProperties,serializeProject,type FidelityIssue,type FidelityReport,PROJECT_LIMITS} from '../storage/serialization';
export const NATIVE_PERSISTENT_CLASSES=new Set(['Workspace','Players','Model','Folder','Part','SpawnLocation','Humanoid','Script','LocalScript','ModuleScript','RemoteEvent','IntValue','StringValue','BoolValue','ClickDetector','ReplicatedStorage','ServerScriptService','StarterPlayer','StarterPlayerScripts','StarterGui','StarterPack','Lighting','SoundService','Teams']);
export interface ExportOptions {allowLossy?:boolean;includeNonArchivable?:boolean}
export interface NativeProperty {key:string;name:string;type:string;enumName?:string}
/** Explicit format schema, shared with the subset XML importer. */
export function nativeProperties(node:RBXInstance):NativeProperty[]{
 const result:NativeProperty[]=[];
 const add=(key:string,type:string,name=key,enumName?:string)=>result.push({key,type,name,enumName});
 add('Name','string');add('Archivable','bool');
 if(node.IsA('BasePart')){
  add('Size','Vector3','size');add('CFrame','CoordinateFrame');add('Color','Color3uint8','Color3uint8');
  for(const key of ['Anchored','CanCollide','CanTouch','CanQuery','CastShadow'])add(key,'bool');
  for(const key of ['Transparency','Reflectance'])add(key,'float');
  add('Material','token','Material','Material');
 }
 if(node.IsA('Part'))add('Shape','token','shape','PartType');
 if(node.IsA('SpawnLocation')){add('Neutral','bool');add('Duration','int');}
 if(node.IsA('Workspace'))add('Gravity','float');
 if(node.IsA('Players')){add('CharacterAutoLoads','bool');add('RespawnTime','float');}
 if(node.IsA('LuaSourceContainer'))add('Source','ProtectedString');
 if(node.ClassName==='Script'||node.ClassName==='LocalScript')add('Enabled','bool','Disabled');
 if(node.IsA('Humanoid')){
  for(const key of ['MaxHealth','Health','WalkSpeed','JumpPower','JumpHeight','HipHeight'])add(key,'float');
  add('AutoRotate','bool');
 }
 if(node.IsA('ClickDetector'))add('MaxActivationDistance','float');
 if(node.IsA('Model'))add('PrimaryPart','Ref');
 if(node.IsA('IntValue'))add('Value','int64');
 if(node.IsA('StringValue'))add('Value','string');
 if(node.IsA('BoolValue'))add('Value','bool');
 return result;
}
export function assertXmlText(value:string):void {
 if(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(value))throw new Error('Text contains characters forbidden by XML 1.0');
}
export const xmlText=(value:string):string=>{
 assertXmlText(value);return value.replace(/[<>&"'\r]/g,c=>({'<':'&lt;','>':'&gt;','&':'&amp;','"':'&quot;',"'":'&apos;','\r':'&#13;'})[c]!);
};
function cdata(value:string):string {
 assertXmlText(value);return '<![CDATA['+value.replace(/\]\]>/g,']]]]><![CDATA[>').replace(/\r/g,']]>&#13;<![CDATA[')+']]>';
}
export function inspectRbxlx(game:DataModel,options:ExportOptions={}):FidelityReport {
 // Validate the lossless backup representation first; bad data never produces a download.
 serializeProject(game);
 const issues:FidelityIssue[]=[];
 const issue=(code:string,node:RBXInstance,key:string,message:string,severity:'error'|'warning'='warning')=>issues.push({code,path:`${node.Id}.${key}`,message,severity});
 if(game.Name!=='game'||!game.Archivable)issue('ROOT_METADATA',game,'properties','Native place XML has no explicit DataModel item; root metadata is omitted.');
 const included=new Set<RBXInstance>();
 const visit=(node:RBXInstance)=>{
  if(!node.Archivable&&!options.includeNonArchivable){issue('NON_ARCHIVABLE_SUBTREE',node,'Archivable','Native save policy omits this non-Archivable subtree.');return;}
  if(node.ClassName==='Player'){issue('RUNTIME_CLASS',node,'ClassName','Player is runtime state; this subtree is omitted from the native place.');return;}
  if(!NATIVE_PERSISTENT_CLASSES.has(node.ClassName)){issue('CLASS_UNSUPPORTED',node,'ClassName','Class has no supported native persistence mapping.','error');return;}
  included.add(node);
  const attrs=Object.keys(node.GetAttributes());
  for(const key of attrs)issue('ATTRIBUTES_UNSUPPORTED',node,`attributes.${key}`,'Native AttributesSerialize binary encoding is not implemented; attribute is omitted. Use the lossless project JSON backup.');
  const specs=nativeProperties(node),keys=new Set(specs.map(spec=>spec.key));
  for(const spec of specs){
   const value=(node as unknown as Record<string,unknown>)[spec.key];
   const numbers=spec.type==='float'?[value as number]:spec.type==='Vector3'?[(value as Vector3).X,(value as Vector3).Y,(value as Vector3).Z]:spec.type==='CoordinateFrame'?(value as CFrame).GetComponents():[];
   if(['string','ProtectedString'].includes(spec.type)){try{assertXmlText(value as string);}catch{issue('INVALID_XML_TEXT',node,spec.key,'Characters forbidden by XML 1.0 cannot be exported without corruption.','error');}}
   if(['int','int64'].includes(spec.type)&&!Number.isSafeInteger(value))issue('INTEGER_PRECISION',node,spec.key,'Integer is outside supported exact JavaScript precision.','error');
   if(numbers.some(n=>!Number.isFinite(Math.fround(n))))issue('FLOAT32_RANGE',node,spec.key,'Numeric value exceeds native finite Float32 range.','error');
   if(numbers.some(n=>!Object.is(n,Math.fround(n))))issue('FLOAT32_PRECISION',node,spec.key,'Native XML stores these components as Float32; precision is reduced from sandbox Float64.');
  }
  const defaultNode=Instance.new(node.ClassName);
  try{for(const key of persistentProperties(node))if(!keys.has(key)){
   const current=(node as unknown as Record<string,unknown>)[key],fallback=(defaultNode as unknown as Record<string,unknown>)[key];
   const equal=current===fallback||(current instanceof Vector3&&fallback instanceof Vector3&&current.FuzzyEquals(fallback,0));
   if(!equal)issue('PROPERTY_UNSUPPORTED',node,key,'Non-default property has no native export mapping and is omitted.');
  }}finally{defaultNode.Destroy();}
  const color=(node as unknown as {Color?:Color3}).Color;
  if(color&&[color.R,color.G,color.B].some(n=>Object.is(n,-0)||n<0||n>1||Math.abs(n*255-Math.round(n*255))>1e-10))issue('COLOR_QUANTIZATION',node,'Color','Color3uint8 quantizes/clamps channels to 8 bits.');
  for(const child of node.GetChildren())visit(child);
 };
 for(const child of game.GetChildren())visit(child);
 for(const node of included)for(const spec of nativeProperties(node))if(spec.type==='Ref'){
  const target=(node as unknown as Record<string,unknown>)[spec.key];if(target&&!included.has(target as RBXInstance))issue('REFERENCE_OMITTED',node,spec.key,'Reference target is excluded by native save policy; native reference becomes null.');
 }
 return {format:'rbxlx',lossless:issues.length===0,issues,nativeStudioVerified:false};
}
export function exportRbxlxWithReport(game:DataModel,options:ExportOptions={}){
 const report=inspectRbxlx(game,options);if(report.issues.some(i=>i.severity==='error')||(!report.lossless&&!options.allowLossy))throw new FidelityError(report);
 const included:RBXInstance[]=[];
 const collect=(node:RBXInstance)=>{if(node.ClassName==='Player'||(!node.Archivable&&!options.includeNonArchivable))return;included.push(node);node.GetChildren().forEach(collect);};
 game.GetChildren().forEach(collect);
 const refs=new Map(included.map((node,i)=>[node,`RBX${(i+1).toString(16).padStart(32,'0')}`]));
 const ref=(node:RBXInstance|null)=>node?refs.get(node)??'null':'null';
 const num=(n:number)=>Object.is(n,-0)?'-0':String(n);
 const float=(n:number)=>num(Math.fround(n));
 const property=(node:RBXInstance,spec:NativeProperty):string=>{
  let value=(node as unknown as Record<string,unknown>)[spec.key];if(spec.key==='Enabled')value=!value;
  let body:string;
  if(spec.type==='ProtectedString')body=cdata(value as string);
  else if(spec.type==='Vector3'){const v=value as Vector3;body=`<X>${float(v.X)}</X><Y>${float(v.Y)}</Y><Z>${float(v.Z)}</Z>`;}
  else if(spec.type==='CoordinateFrame'){
   const v=(value as CFrame).GetComponents(),names=['X','Y','Z','R00','R01','R02','R10','R11','R12','R20','R21','R22'];
   body=names.map((name,i)=>`<${name}>${float(v[i])}</${name}>`).join('');
  }else if(spec.type==='Color3uint8'){
   const c=value as Color3,channel=(n:number)=>Math.round(Math.max(0,Math.min(1,n))*255);
   body=String(0xff000000+channel(c.R)*65536+channel(c.G)*256+channel(c.B));
  }else if(spec.type==='Ref'){
   if(value&&!refs.has(value as RBXInstance)){
    // Reference to a skipped non-Archivable target must never silently become null.
    if(!options.allowLossy)throw new Error(`Reference target excluded by export policy: ${node.Id}.${spec.key}`);
   }
   body=ref(value as RBXInstance|null);
  }else if(spec.type==='token')body=String((value as EnumItem).Value);
  else if(typeof value==='number'){
   if(!Number.isFinite(value)||(['int','int64'].includes(spec.type)&&!Number.isSafeInteger(value)))throw new Error(`Invalid numeric ${spec.key}`);
   body=spec.type==='float'?float(value):num(value);
  }else body=xmlText(String(value));
  return `<${spec.type} name="${spec.name}">${body}</${spec.type}>`;
 };
 const item=(node:RBXInstance):string=>`<Item class="${xmlText(node.ClassName)}" referent="${ref(node)}"><Properties>${nativeProperties(node).map(spec=>property(node,spec)).join('')}</Properties>${node.GetChildren().filter(child=>refs.has(child)).map(item).join('')}</Item>`;
 const xml=`<?xml version="1.0" encoding="utf-8"?><roblox xmlns:xmime="http://www.w3.org/2005/05/xmlmime" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" version="4"><External>null</External><External>nil</External>${game.GetChildren().filter(child=>refs.has(child)).map(item).join('')}</roblox>`;
 if(new TextEncoder().encode(xml).byteLength>PROJECT_LIMITS.bytes)throw new Error('XML output resource limit exceeded');
 return {xml,report};
}
export function toRbxlx(game:DataModel,options:ExportOptions={}):string{return exportRbxlxWithReport(game,options).xml;}
export const exportRbxlx=toRbxlx;
export function downloadRbxlx(game:DataModel,options:ExportOptions={}):void {
 const url=URL.createObjectURL(new Blob([toRbxlx(game,options)],{type:'application/xml'}));
 const anchor=document.createElement('a');anchor.href=url;anchor.download='rstudio-project.rbxlx';anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
export function rbxlxForAgent(game:DataModel,options:ExportOptions={}){
 const {xml,report}=exportRbxlxWithReport(game,options);
 return {filename:'rstudio-project.rbxlx',xml,bytes:new TextEncoder().encode(xml).byteLength,report,project:serializeProject(game)};
}
