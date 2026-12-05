/** Reuse render resources across immutable snapshots. Identity is a stable node ID, not object address. */
export class StableResourcePool<T> {
 private entries=new Map<string,T>();private created=0;private disposed=0;
 constructor(private create:()=>T,private dispose:(resource:T)=>void,readonly limit=2048){}
 get(id:string):T|undefined{return this.entries.get(id);}
 values():IterableIterator<T>{return this.entries.values();}
 snapshot(){return {active:this.entries.size,created:this.created,disposed:this.disposed,limit:this.limit};}
 reconcile(ids:readonly string[]):void {
  if(ids.length>this.limit)throw new Error(`Viewport resource limit exceeded (${this.limit} parts)`);
  const next=new Set(ids);if(next.size!==ids.length||ids.some(id=>typeof id!=='string'||!id))throw new Error('Duplicate/invalid render identity');
  const additions=new Map<string,T>();
  try{for(const id of ids)if(!this.entries.has(id))additions.set(id,this.create());}
  catch(error){for(const value of additions.values())this.dispose(value);throw error;}
  for(const [id,value]of this.entries)if(!next.has(id)){this.dispose(value);this.entries.delete(id);this.disposed++;}
  for(const [id,value]of additions){this.entries.set(id,value);this.created++;}
 }
 clear():void{for(const value of this.entries.values()){this.dispose(value);this.disposed++;}this.entries.clear();}
}
