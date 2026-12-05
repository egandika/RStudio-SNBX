import {XMLParser,XMLValidator} from 'fast-xml-parser';
import {Enum} from '../runtime/datatypes';
import {Instance,isKnownClass} from '../runtime/instance';
import {NATIVE_PERSISTENT_CLASSES,assertXmlText,nativeProperties,type NativeProperty} from '../exporter/toRbxlx';
import {deserializeProject,FidelityError,PROJECT_LIMITS,type Encoded,type FidelityIssue,type ProjectDocument,type SerializedNode,type FidelityReport} from './serialization';
type Element=Record<string,any>;
/** Bound nesting before invoking the XML parser, and prohibit entity declarations. */
function checkXml(source:string):void {
 if(source.length>PROJECT_LIMITS.bytes||new TextEncoder().encode(source).byteLength>PROJECT_LIMITS.bytes)throw new Error('XML input resource limit exceeded');
 assertXmlText(source);
 const visible=source.replace(/<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->/g,'');
 for(const match of visible.matchAll(/&([^;]*);/g)){
  const entity=match[1];if(['amp','lt','gt','quot','apos'].includes(entity))continue;
  if(!/^#(?:[0-9]+|x[0-9a-fA-F]+)$/.test(entity))throw new Error('Unsupported XML entity');
  const n=entity.startsWith('#x')?parseInt(entity.slice(2),16):Number(entity.slice(1));
  if(!([9,10,13].includes(n)||(n>=32&&n<=0xd7ff)||(n>=0xe000&&n<=0xfffd)||(n>=0x10000&&n<=0x10ffff)))throw new Error('Numeric entity contains forbidden XML character');
 }
 let position=0,depth=0,tags=0;
 while((position=source.indexOf('<',position))!==-1){
  const skip=(open:string,close:string)=>{if(!source.startsWith(open,position))return false;const end=source.indexOf(close,position+open.length);if(end<0)throw new Error('Unterminated XML section');position=end+close.length;return true;};
  if(skip('<![CDATA[',']]>')||skip('<!--','-->')||skip('<?','?>'))continue;
  if(source.startsWith('<!',position))throw new Error('DTD/entity declarations are forbidden');
  let end=position+1,quote='';
  for(;end<source.length;end++){
   const c=source[end];if(quote){if(c===quote)quote='';}else if(c==='"'||c==="'")quote=c;else if(c==='>')break;
  }
  if(end===source.length)throw new Error('Unterminated XML tag');
  if(source[position+1]==='/')depth--;else if(source[end-1]!=='/')depth++;
  if(++tags>200000||depth>300)throw new Error('XML structure resource limit exceeded');
  position=end+1;
 }
 const valid=XMLValidator.validate(source);if(valid!==true)throw new Error(`Invalid XML: ${valid.err.msg}`);
}
const name=(e:Element)=>Object.keys(e).find(key=>key!==':@')!;
const elements=(list:Element[])=>list.filter(e=>name(e)!=='#text'||String(e['#text']).trim());
function text(list:Element[]):string {
 let result='';for(const e of list){if(name(e)!=='#text')throw new Error('Unexpected element in scalar XML property');result+=String(e['#text']);}assertXmlText(result);return result;
}
export function importRbxlx(source:string,options:{model?:boolean}={}):{game:ReturnType<typeof deserializeProject>;report:FidelityReport}{
 checkXml(source);
 const parsed=new XMLParser({preserveOrder:true,ignoreAttributes:false,parseTagValue:false,parseAttributeValue:false,trimValues:false,ignoreDeclaration:true,ignorePiTags:true,processEntities:true,htmlEntities:true}).parse(source) as Element[];
 const roots=elements(parsed);if(roots.length!==1||name(roots[0])!=='roblox'||roots[0][':@']?.['@_version']!=='4')throw new Error('Expected Roblox XML version 4');
 const rootAttrs=roots[0][':@']??{};
 if(Object.keys(rootAttrs).some(key=>key!=='@_version'&&key!=='@_xmlns'&&!key.startsWith('@_xmlns:')))throw new Error('Unsupported XML root metadata');
 const issues:FidelityIssue[]=[],refs=new Map<string,string>();let count=0;
 const issue=(path:string,message:string,code='UNSUPPORTED_XML')=>issues.push({path,message,code,severity:'error'});
 const numeric=(value:string,integer=false)=>{
  if(!value.trim()||!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?$/.test(value.trim()))throw new Error('Invalid XML numeric value');
  const n=Number(value);if(!Number.isFinite(n)||(integer&&!Number.isSafeInteger(n)))throw new Error('XML numeric value is outside supported precision');return n;
 };
 const decode=(property:Element,spec:NativeProperty):Encoded=>{
  const type=name(property),children=property[type] as Element[];
  if(type!==spec.type)throw new Error(`Unexpected XML type ${type} for ${spec.name}; expected ${spec.type}`);
  const scalar=()=>text(children);
  const components=(names:string[])=>{
   const values=new Map<string,number>();
   for(const e of elements(children)){const k=name(e);if(!names.includes(k)||values.has(k)||e[':@'])throw new Error('Invalid XML numeric components');const number=Math.fround(numeric(text(e[k])));if(!Number.isFinite(number))throw new Error('Float32 numeric range exceeded');values.set(k,number);}
   if(values.size!==names.length)throw new Error('Missing XML numeric component');return names.map(k=>values.get(k)!);
  };
  switch(type){
   case 'string':case 'ProtectedString':return scalar();
   case 'bool':{const v=scalar().trim();if(!['true','false'].includes(v))throw new Error('Invalid XML boolean');return spec.key==='Enabled'?v!=='true':v==='true';}
   case 'float':{const n=Math.fround(numeric(scalar()));if(!Number.isFinite(n))throw new Error('Float32 numeric range exceeded');return n;}
   case 'double':return numeric(scalar());
   case 'int':case 'int64':return numeric(scalar(),true);
   case 'Vector3':{const [x,y,z]=components(['X','Y','Z']);return {$type:'Vector3',x,y,z};}
   case 'CoordinateFrame':return {$type:'CFrame',components:components(['X','Y','Z','R00','R01','R02','R10','R11','R12','R20','R21','R22'])};
   case 'Color3uint8':{const packed=numeric(scalar(),true);if(packed<0||packed>0xffffffff)throw new Error('Invalid packed color');return {$type:'Color3',r:((packed>>>16)&255)/255,g:((packed>>>8)&255)/255,b:(packed&255)/255};}
   case 'token':{const v=numeric(scalar(),true),enumType=Enum[spec.enumName as keyof typeof Enum];const item=enumType?.GetEnumItems().find(i=>i.Value===v);if(!item)throw new Error(`Unsupported enum token ${v}`);return {$type:'Enum',enum:spec.enumName!,name:item.Name};}
   case 'Ref':return {$type:'Instance',ref:scalar().trim()==='null'?null:scalar().trim()};
   default:throw new Error(`Unsupported XML type ${type}`);
  }
 };
 const visit=(element:Element,depth:number):SerializedNode|undefined=>{
  if(++count>PROJECT_LIMITS.nodes||depth>PROJECT_LIMITS.depth)throw new Error('XML hierarchy resource limit exceeded');
  const attrs=element[':@']??{},className=attrs['@_class'],referent=attrs['@_referent'];
  if(typeof className!=='string'||typeof referent!=='string'||!referent||referent.length>256||refs.has(referent)||['null','nil','__project_root__'].includes(referent))throw new Error('Invalid or duplicate XML referent');
  if(!isKnownClass(className)||!NATIVE_PERSISTENT_CLASSES.has(className)){issue(referent,`Unsupported native class ${className}`,'CLASS_UNSUPPORTED');return undefined;}
  refs.set(referent,referent);
  const prototype=Instance.new(className);let specs:NativeProperty[];try{specs=nativeProperties(prototype);}finally{prototype.Destroy();}
  const node:SerializedNode={id:referent,className,properties:{},attributes:{},children:[]};let propertiesSeen=false;
  for(const child of elements(element.Item)){
   const tag=name(child);
   if(tag==='Item'){const nested=visit(child,depth+1);if(nested)node.children.push(nested);continue;}
   if(tag!=='Properties'||propertiesSeen){issue(referent,`Unsupported or duplicate Item element ${tag}`);continue;}
   propertiesSeen=true;const names=new Set<string>();
   for(const prop of elements(child.Properties)){
    const key=prop[':@']?.['@_name'];if(typeof key!=='string'||names.has(key))throw new Error('Missing or duplicate XML property name');names.add(key);
    const spec=specs.find(s=>s.name===key);if(!spec){issue(`${referent}.${key}`,`Unsupported native property ${key}`,'PROPERTY_UNSUPPORTED');continue;}
    if(Object.keys(prop[':@']).some(k=>k!=='@_name')){issue(`${referent}.${key}`,'Unsupported property metadata');continue;}
    node.properties[spec.key]=decode(prop,spec);
   }
  }
  if(Object.keys(attrs).some(k=>!['@_class','@_referent'].includes(k)))issue(referent,'Unsupported Item metadata');
  return node;
 };
 const document:ProjectDocument={version:1,savedAt:Date.now(),root:{id:'__project_root__',className:'DataModel',properties:{Name:'game',Archivable:true},attributes:{},children:[]}};
 for(const element of elements(roots[0].roblox)){
  const tag=name(element);
  if(tag==='Item'){const node=visit(element,1);if(node)document.root.children.push(node);}
  else if(tag==='External'&&['null','nil'].includes(text(element.External).trim()))continue;
  else issue('roblox',`Unsupported native document element ${tag}`);
 }
 if(issues.length)throw new FidelityError({format:'rbxlx',lossless:false,issues,nativeStudioVerified:false});
 if(options.model){
  document.root.children=[{id:crypto.randomUUID(),className:'Workspace',properties:{Name:'Workspace'},attributes:{},children:document.root.children}];
 }
 const game=deserializeProject(document);
 return {game,report:{format:'rbxlx',lossless:true,issues:[],nativeStudioVerified:false,...(options.model?{transformations:['Model items wrapped in a sandbox Workspace; referents and relative child order retained.']}: {})}};
}
