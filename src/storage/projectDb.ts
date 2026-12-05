import {openDB,type DBSchema} from 'idb';
import {DataModel} from '../runtime/instance';
import {deserializeProject,serializeProject,type ProjectDocument} from './serialization';
interface StoredProject {storageVersion:2;revision:string;document:ProjectDocument}
interface StudioDb extends DBSchema {projects:{key:string;value:ProjectDocument|StoredProject}}
const revisions=new WeakMap<DataModel,string|null>();
export class ProjectConflictError extends Error {constructor(){super('Saved project changed or belongs to another editing session. Reload, recover, or explicitly confirm overwrite.');this.name='ProjectConflictError';}}
function database(){return openDB<StudioDb>('rstudio-sbox',1,{upgrade(db){db.createObjectStore('projects');},blocked(){console.warn('Close other Studio tabs to upgrade the project database.');}});}
function unpack(value:ProjectDocument|StoredProject|undefined):StoredProject|undefined {
 if(!value)return undefined;
 if('storageVersion' in value){
  if(value.storageVersion!==2||typeof value.revision!=='string'||!value.revision||value.revision.length>256||Object.keys(value).some(k=>!['storageVersion','revision','document'].includes(k)))throw new Error('Invalid stored project envelope');
  return value;
 }
 return {storageVersion:2,revision:`legacy:${value.savedAt}`,document:value};
}
/** Validated save plus previous valid revision in one atomic IndexedDB transaction. */
export async function saveProjectToIDB(gameTree:DataModel|{game:DataModel},options:{overwrite?:boolean}={}):Promise<{revision:string;savedAt:number}> {
 const game=gameTree instanceof DataModel?gameTree:gameTree.game,expectedRevision=revisions.get(game)??null,document=serializeProject(game);
 // Exercise the load validator before touching either durable slot.
 const checked=deserializeProject(document);checked.Destroy();
 const db=await database();
 try{
  const tx=db.transaction('projects','readwrite');
  try{
   const raw=await tx.store.get('current');let old:StoredProject|undefined;
   try{old=unpack(raw);}catch{if(!options.overwrite)throw new ProjectConflictError();}
   if(!options.overwrite&&expectedRevision!==(old?.revision??null))throw new ProjectConflictError();
   if(old){
    // Never rotate a corrupted current slot over the last valid recovery slot.
    let valid=false;try{const previous=deserializeProject(old.document);previous.Destroy();valid=true;}catch{ /* Retain the existing previous slot. */ }
    if(valid)await tx.store.put(old,'previous');
   }
   const record:StoredProject={storageVersion:2,revision:crypto.randomUUID(),document};
   await tx.store.put(record,'current');await tx.done;revisions.set(game,record.revision);
   return {revision:record.revision,savedAt:document.savedAt};
  }catch(error){try{tx.abort();}catch{ /* A failed/complete transaction is already settled. */ }await tx.done.catch(()=>{});throw error;}
 }finally{db.close();}
}
/** Recovery is explicit; a corrupt current slot never silently selects previous. */
export async function loadProjectFromIDB(slot:'current'|'previous'='current'):Promise<DataModel|null> {
 const db=await database();
 try{
  const tx=db.transaction('projects','readonly');
  const raw=await tx.store.get(slot),current=slot==='current'?raw:await tx.store.get('current');await tx.done;
  const record=unpack(raw);if(!record)return null;
  const game=deserializeProject(record.document);
  let revision:string|null=null;try{revision=unpack(current)?.revision??null;}catch{ /* Explicit overwrite required to repair a corrupt envelope. */ }
  revisions.set(game,revision);return game;
 }finally{db.close();}
}
