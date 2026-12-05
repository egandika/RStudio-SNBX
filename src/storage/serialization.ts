import {assertWireBudget} from "../runtime/runtimeCapabilities";
import {
  CFrame,
  Color3,
  Enum,
  EnumItem,
  UDim2,
  Vector3,
} from "../runtime/datatypes";
import {
  StructuredDataBudget,
  BasePart,
  Model,
  Player,
  DataModel,
  Instance,
  RBXInstance,
  isKnownClass,
} from "../runtime/instance";
export type Encoded =
  | null
  | boolean
  | number
  | string
  | Encoded[]
  | { [key: string]: Encoded };
export interface SerializedNode {
  id: string;
  className: string;
  properties: Record<string, Encoded>;
  attributes: Record<string, Encoded>;
  children: SerializedNode[];
}
export interface ProjectDocument {
  version: 1;
  savedAt: number;
  root: SerializedNode;
}
export function writableProperties(instance: RBXInstance): string[] {
  const keys = new Set<string>();
  for (
    let proto = Object.getPrototypeOf(instance);
    proto && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto)
  )
    for (const [key, d] of Object.entries(
      Object.getOwnPropertyDescriptors(proto),
    ))
      if (d.get && d.set && key !== "Parent") keys.add(key);
  return [...keys].sort(
    (a, b) => Number(b === "MaxHealth") - Number(a === "MaxHealth"),
  );
}
export interface FidelityIssue {code:string;path:string;message:string;severity:'error'|'warning'}
export interface FidelityReport {format:'project-json'|'rbxlx'|'rojo';lossless:boolean;issues:FidelityIssue[];nativeStudioVerified:false;transformations?:string[]}
export class FidelityError extends Error {
  constructor(readonly report:FidelityReport){super(report.issues.slice(0,20).map(i=>`${i.path}: ${i.message}`).join('\n')+(report.issues.length>20?`\n${report.issues.length-20} more issues; inspect the structured report.`:''));this.name='FidelityError';}
}
export const PROJECT_LIMITS={nodes:20000,depth:128,bytes:16*1024*1024} as const;
const plain=(v:unknown):v is Record<string,any>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
function fields(value:Record<string,any>,allowed:string[]):void {
  for(const key of Object.keys(value))if(!allowed.includes(key))throw new Error(`Unknown encoded field ${key}`);
}
const encodedNumber=(n:number):Encoded=>Object.is(n,-0)?{$type:'Number',value:'-0'}:n;
function finite(...numbers:number[]):void {if(!numbers.every(n=>typeof n==='number'&&Number.isFinite(n)))throw new Error('Cannot persist non-finite numeric data');}
export function encodeValue(value:unknown,reference:(instance:RBXInstance)=>Encoded,seen=new Set<object>(),depth=0):Encoded {
  if(depth>32)throw new Error('Project value depth resource limit exceeded');
  if(value===null)return null;
  if(value===undefined)throw new Error('Undefined value cannot roundtrip; use null or remove the key');
  if(typeof value==='boolean'||typeof value==='string')return value;
  if(typeof value==='number'){finite(value);return encodedNumber(value);}
  if(value instanceof RBXInstance)return {$type:'Instance',ref:reference(value)};
  if(value instanceof Vector3){finite(value.X,value.Y,value.Z);return {$type:'Vector3',x:encodedNumber(value.X),y:encodedNumber(value.Y),z:encodedNumber(value.Z)};}
  if(value instanceof CFrame){const components=value.GetComponents();finite(...components);return {$type:'CFrame',components:components.map(encodedNumber)};}
  if(value instanceof Color3){finite(value.R,value.G,value.B);return {$type:'Color3',r:encodedNumber(value.R),g:encodedNumber(value.G),b:encodedNumber(value.B)};}
  if(value instanceof UDim2){finite(value.X.Scale,value.X.Offset,value.Y.Scale,value.Y.Offset);return {$type:'UDim2',sx:encodedNumber(value.X.Scale),ox:encodedNumber(value.X.Offset),sy:encodedNumber(value.Y.Scale),oy:encodedNumber(value.Y.Offset)};}
  if(value instanceof EnumItem)return {$type:'Enum',enum:value.EnumType.Name,name:value.Name};
  if(!Array.isArray(value)&&!plain(value))throw new Error('Unsupported serialized value');
  if(seen.has(value as object))throw new Error('Cyclic table cannot be serialized');
  seen.add(value as object);
  if(Reflect.ownKeys(value as object).some(key=>typeof key!=='string'||(key!=='length'||!Array.isArray(value))&&!Object.getOwnPropertyDescriptor(value,key)!.enumerable))throw new Error('Non-enumerable or symbol table keys cannot roundtrip');
  let result:Encoded;
  if(Array.isArray(value)){
    if(value.length>16384||Object.keys(value).length!==value.length)throw new Error('Sparse or oversized array cannot roundtrip');
    if(Object.keys(value).some((key,i)=>key!==String(i)))throw new Error('Custom array properties cannot roundtrip');
    result={$type:'Array',items:Array.from({length:value.length},(_,i)=>{
      const d=Object.getOwnPropertyDescriptor(value,String(i))!;if(!('value' in d))throw new Error('Accessors cannot be persisted');return encodeValue(d.value,reference,seen,depth+1);
    })};
  }else{
    const entries:Record<string,Encoded>=Object.create(null);let count=0;
    for(const key in value as object)if(Object.prototype.hasOwnProperty.call(value,key)){
      if(++count>16384)throw new Error('Project table entry resource limit exceeded');
      const d=Object.getOwnPropertyDescriptor(value,key)!;if(!('value' in d))throw new Error('Accessors cannot be persisted');
      entries[key]=encodeValue(d.value,reference,seen,depth+1);
    }
    result={$type:'Table',entries};
  }
  seen.delete(value as object);return result;
}
export function decodeValue(value:Encoded,reference:(ref:Encoded)=>RBXInstance|null,depth=0):any {
  if(depth>32)throw new Error('Project value depth resource limit exceeded');
  if(value===null||typeof value==='string'||typeof value==='boolean')return value;
  if(typeof value==='number'){finite(value);return value;}
  if(Array.isArray(value)||!plain(value))throw new Error('Invalid tagged value');
  const num=(key:string)=>{const n=decodeValue(value[key],reference,depth+1);if(typeof n!=='number')throw new Error('Invalid numeric value');finite(n);return n;};
  const exact=(...keys:string[])=>fields(value,['$type',...keys]);
  switch(value.$type){
    case 'Number':exact('value');if(value.value!=='-0')throw new Error('Invalid special number');return -0;
    case 'Instance':exact('ref');return reference(value.ref);
    case 'Vector3':exact('x','y','z');return new Vector3(num('x'),num('y'),num('z'));
    case 'CFrame':{
      if('components' in value){exact('components');if(!Array.isArray(value.components))throw new Error('Invalid CFrame components');return CFrame.fromComponents(value.components.map(v=>decodeValue(v,reference,depth+1)) as number[]);}
      exact('position','rotation');const position=decodeValue(value.position,reference,depth+1),rotation=decodeValue(value.rotation,reference,depth+1);
      if(!(position instanceof Vector3)||!(rotation instanceof Vector3))throw new Error('Invalid CFrame vectors');return new CFrame(position,rotation);
    }
    case 'Color3':exact('r','g','b');return new Color3(num('r'),num('g'),num('b'));
    case 'UDim2':exact('sx','ox','sy','oy');return new UDim2(num('sx'),num('ox'),num('sy'),num('oy'));
    case 'Enum':{
      exact('enum','name');if(typeof value.enum!=='string'||typeof value.name!=='string'||!Object.prototype.hasOwnProperty.call(Enum,value.enum))throw new Error('Invalid Enum item');
      const item=Enum[value.enum as keyof typeof Enum]?.GetItem(value.name);if(!(item instanceof EnumItem))throw new Error('Invalid Enum item');return item;
    }
    case 'Array':exact('items');if(!Array.isArray(value.items)||value.items.length>16384)throw new Error('Invalid array');return value.items.map(v=>decodeValue(v,reference,depth+1));
    case 'Table':exact('entries');if(!plain(value.entries))throw new Error('Invalid table');return Object.fromEntries(Object.entries(value.entries).map(([k,v])=>[k,decodeValue(v,reference,depth+1)]));
    default:throw new Error('Unknown serialized value type');
  }
}
/** Canonical persistence omits derived Position/Rotation aliases of CFrame. */
export function persistentProperties(node:RBXInstance):string[]{return writableProperties(node).filter(key=>!(node instanceof BasePart&&['Position','Rotation'].includes(key)));}
function equivalent(a:unknown,b:unknown):boolean {
  if(a instanceof RBXInstance||b instanceof RBXInstance)return a===b;
  if(a instanceof CFrame&&b instanceof CFrame)return a.GetComponents().every((n,i)=>Math.abs(n-b.GetComponents()[i])<1e-10);
  return JSON.stringify(encodeValue(a,()=>null))===JSON.stringify(encodeValue(b,()=>null));
}
const propertyDefaults=new Map<string,Record<string,unknown>>();
function validateProperty(node:RBXInstance,key:string,value:unknown):void {
  let defaults=propertyDefaults.get(node.ClassName);
  if(!defaults){const sample=Instance.new(node.ClassName);try{defaults=Object.fromEntries(writableProperties(sample).map(k=>[k,(sample as unknown as Record<string,unknown>)[k]]));propertyDefaults.set(node.ClassName,defaults);}finally{sample.Destroy();}}
  const expected=defaults[key];
  if(expected===null){if(value!==null&&!(value instanceof RBXInstance))throw new Error(`Invalid reference property ${key}`);}
  else if(typeof expected==='object'){
    if(!value||typeof value!=='object'||value.constructor!==expected.constructor)throw new Error(`Invalid typed property ${key}`);
    if(expected instanceof EnumItem&&(!(value instanceof EnumItem)||value.EnumType!==expected.EnumType))throw new Error(`Invalid Enum family for ${key}`);
  }else if(typeof expected!==typeof value)throw new Error(`Invalid property type ${key}`);
  if(key==='PrimaryPart'&&value!==null&&!(value instanceof BasePart))throw new Error('Invalid PrimaryPart reference');
  if(key==='Character'&&value!==null&&!(value instanceof Model))throw new Error('Invalid Character reference');
  if(key==='LocalPlayer'&&value!==null&&!(value instanceof Player))throw new Error('Invalid LocalPlayer reference');
}
export interface SerializationLimits {nodes:number;depth:number;bytes:number}
export const WORKER_SERIALIZATION_LIMITS={nodes:512,depth:48,bytes:2*1024*1024} as const;
export function serializeProject(game: DataModel,limits?:SerializationLimits): ProjectDocument {
  limits??=PROJECT_LIMITS;
  game._assertTreeLimits(limits.nodes,limits.depth);
  const payloadBudget=limits?new StructuredDataBudget(limits.bytes):undefined;
  let measured=0;
  const nodes = new Set<RBXInstance>([game, ...game.GetDescendants()]);
  if(limits)for(const node of nodes)node._assertAttributeCount(4096);
  const tableOwners=new Set<object>();
  const own=(value:unknown):void=>{
    if(!Array.isArray(value)&&!plain(value))return;
    if(tableOwners.has(value))throw new Error('Shared table identity cannot roundtrip; make an explicit independent copy');
    tableOwners.add(value);
    for(const item of Object.values(value))own(item);
  };
  const encode = (v: unknown) => {
    if(payloadBudget){measured+=payloadBudget.measure(v,limits!.bytes);payloadBudget.ensure(measured);}
    own(v);
    return encodeValue(v, (i) => {if(!nodes.has(i))throw new Error(`Instance reference outside project: ${i.Id}`);return i.Id;});
  };
  const visit = (node: RBXInstance): SerializedNode => ({
    id: node.Id,
    className: node.ClassName,
    properties: Object.fromEntries(
      persistentProperties(node).map((k) => [
        k,
        (()=>{const value=(node as unknown as Record<string,unknown>)[k];validateProperty(node,k,value);return encode(value);})(),
      ]),
    ),
    attributes: Object.fromEntries(
      Object.entries(node.GetAttributes()).map(([k, v]) => [k, encode(v)]),
    ),
    children: node.GetChildren().map(visit),
  });
  const document:ProjectDocument={version:1,savedAt:Date.now(),root:visit(game)};
  assertWireBudget(document,limits.bytes,320,1000000);return document;
}
export function deserializeProject(document: ProjectDocument): DataModel {
  if (document?.version !== 1 || document.root?.className !== "DataModel")
    throw new Error("Unsupported or invalid project document");
  assertWireBudget(document,PROJECT_LIMITS.bytes,320,1000000);
  fields(document as unknown as Record<string,any>,['version','savedAt','root']);
  if(!Number.isSafeInteger(document.savedAt)||document.savedAt<0)throw new Error('Invalid project savedAt');
  const nodes = new Map<string, RBXInstance>();
  const pairs: [SerializedNode, RBXInstance][] = [];
  let count = 0;
  const visit = (data: SerializedNode, depth = 0): RBXInstance => {
    if (depth > PROJECT_LIMITS.depth || ++count > PROJECT_LIMITS.nodes)
      throw new Error("Project hierarchy limit exceeded");
    if (
      !data ||
      typeof data.id !== "string" ||
      nodes.has(data.id) ||
      !isKnownClass(data.className) ||
      !Array.isArray(data.children)
    )
      throw new Error("Invalid instance record");
    fields(data as unknown as Record<string,any>,['id','className','properties','attributes','children']);
    if(!data.id.length||data.id.length>256||(data.className==='DataModel'&&depth!==0))throw new Error('Invalid instance record');
    if(!plain(data.properties)||!plain(data.attributes))throw new Error('Missing instance properties');
    const node = Instance.new(data.className);
    Object.defineProperty(node, "Id", { value: data.id, enumerable: true });
    nodes.set(data.id, node);
    pairs.push([data, node]);
    for (const child of data.children) visit(child, depth + 1).Parent = node;
    return node;
  };
  let root: RBXInstance | undefined;
  try {
    root = visit(document.root);
    const decode = (v: Encoded) =>
      decodeValue(v, (ref) =>
        ref===null?null:(()=>{const found=typeof ref==='string'?nodes.get(ref):undefined;if(!found)throw new Error(`Dangling Instance reference ${String(ref)}`);return found;})(),
      );
    for (const [data, node] of pairs) {
      const allowed = writableProperties(node);
      if (!data.properties || !data.attributes)
        throw new Error("Missing instance properties");
      for(const key of Object.keys(data.properties))if(!allowed.includes(key))throw new Error(`Unknown instance property ${data.className}.${key}`);
      for (const key of allowed) {
        if (!Object.prototype.hasOwnProperty.call(data.properties, key))
          continue;
        const target = node as unknown as Record<string, unknown>;
        const value = decode(data.properties[key]),
          current = target[key];
        validateProperty(node,key,value);
        if (current === null) {
          if (value !== null && !(value instanceof RBXInstance))
            throw new Error(`Invalid reference property ${key}`);
        } else if (typeof current === "object") {
          if (
            !value ||
            typeof value !== "object" ||
            value.constructor !== current.constructor
          )
            throw new Error(`Invalid typed property ${key}`);
        } else if (typeof current !== typeof value)
          throw new Error(`Invalid property type ${key}`);
        if(node instanceof BasePart&&['Position','Rotation'].includes(key)&&'CFrame' in data.properties){
          const cf=decode(data.properties.CFrame) as CFrame;
          const expected=key==='Position'?cf.Position:cf.Rotation.mul(180/Math.PI);
          if(!(value instanceof Vector3)||!value.FuzzyEquals(expected,1e-9))throw new Error(`Conflicting CFrame alias ${key}`);
          continue;
        }
        if(key==='PrimaryPart'&&value!==null&&!(value instanceof BasePart))throw new Error('Invalid PrimaryPart reference');
        if(key==='Character'&&value!==null&&!(value instanceof Model))throw new Error('Invalid Character reference');
        if(key==='LocalPlayer'&&value!==null&&!(value instanceof Player))throw new Error('Invalid LocalPlayer reference');
        target[key] = value;
        if(!equivalent(target[key],value))throw new Error(`Invalid property value ${key}: setter would lose data`);
      }
      for (const [key, value] of Object.entries(data.attributes))
        node.SetAttribute(key, decode(value));
    }
    return root as DataModel;
  } catch (error) {
    for (const node of nodes.values()) node.Destroy();
    throw error;
  }
}
