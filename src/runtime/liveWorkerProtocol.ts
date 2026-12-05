import {assertWireBudget} from './runtimeCapabilities';
import type { ProjectDocument } from '../storage/serialization';
import type { OutputLog } from './luaEngine';
export const LIVE_WORKER_LIMITS={startupMs:10000,heartbeatMs:2500,lifetimeMs:120000,frameMs:200,pendingCommands:16,commandBytes:2048} as const;
export type LiveCommand={type:'input';keys:string[]}|{type:'move_to';position:number[]}|{type:'jump'}|{type:'click';id:string};
export type LiveRequest={type:'start';session:string;document:ProjectDocument}|{type:'ack';session:string;revision:number}|{type:'command';session:string;seq:number;command:LiveCommand};
export type LiveReply={type:'heartbeat';session:string}|{type:'frame';session:string;revision:number;document:ProjectDocument;rootId:string|null;logs:OutputLog[];errorCount:number;resources:unknown}|{type:'reply';session:string;seq:number;result?:unknown;error?:string}|{type:'fault';session:string;status:'resource_exhausted'|'runtime_error'|'infrastructure_error';message:string};
export type LiveState='idle'|'starting'|'playing'|'stopped'|'timed_out'|'resource_exhausted'|'runtime_error'|'infrastructure_error';
export function validateLiveCommand(command:LiveCommand):void {
  if(!command||typeof command!=='object')throw new Error('Invalid worker command');
  assertWireBudget(command,LIVE_WORKER_LIMITS.commandBytes);
  switch(command.type){
    case 'jump':return;
    case 'input':if(Array.isArray(command.keys)&&command.keys.length<=4&&command.keys.every(k=>['KeyW','KeyA','KeyS','KeyD'].includes(k)))return;break;
    case 'move_to':if(Array.isArray(command.position)&&command.position.length===3&&command.position.every(n=>typeof n==='number'&&Number.isFinite(n)&&Math.abs(n)<=1000000))return;break;
    case 'click':if(typeof command.id==='string'&&command.id.length<=128)return;break;
  }
  throw new Error('Invalid worker command');
}
