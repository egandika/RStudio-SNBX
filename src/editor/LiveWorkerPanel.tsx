import {useEffect,useState} from 'react';
import {browserLiveWorkerSession} from '../runtime/liveWorkerSession';
import type {ProjectDocument} from '../storage/serialization';
import {BasePart,IntValue} from '../runtime/instance';
import type {LiveCommand} from '../runtime/liveWorkerProtocol';
import Viewport3D from '../viewport/Viewport3D';
export function LiveWorkerPanel({document,onClose}:{document:ProjectDocument;onClose:()=>void}) {
  const [session]=useState(()=>browserLiveWorkerSession);
  const [,refresh]=useState(0);
  const [commandError,setCommandError]=useState('');
  useEffect(()=>{
    const connection=session.Changed.Connect(()=>refresh(n=>n+1));
    try{if(!session.isRunning)session.start(document);}catch(error){setCommandError(String(error));}
    return ()=>{connection.Disconnect();session.dispose();};
  },[session,document]);
  const command=(value:LiveCommand)=>{void session.command(value).catch(error=>setCommandError(String(error)));};
  const coin=session.game?.GetDescendants().find(n=>n.Name==='KoinEmas'&&n instanceof BasePart) as BasePart|undefined;
  const coins=session.game?.GetDescendants().find(n=>n.Name==='Coins'&&n instanceof IntValue) as IntValue|undefined;
  return <section aria-label="Interactive Worker session" style={{position:'fixed',inset:20,zIndex:100,background:'#141c27',display:'flex',flexDirection:'column',border:'1px solid #49617a',padding:12,gap:8}}>
    <header style={{display:'flex',gap:12,alignItems:'center'}}>
      <strong>Interactive Worker · {session.state}</strong>
      <span>Coins: {coins?.Value??0}</span>
      <output data-testid="worker-position">{session.root?JSON.stringify([session.root.Position.X,session.root.Position.Y,session.root.Position.Z]):"[]"}</output>
      <button disabled={session.state!=='playing'||!session.root||!coin} onClick={()=>{if(coin)command({type:'move_to',position:[coin.Position.X,coin.Position.Y,coin.Position.Z]});}}>Walk to coin</button>
      <button disabled={session.state!=='playing'||!session.root} onClick={()=>command({type:'jump'})}>Worker Jump</button>
      <button disabled={!session.isRunning} onClick={()=>session.stop()}>Stop Worker</button>
      <button onClick={onClose}>Close Worker View</button>
    </header>
    <div role="status">{session.message||'WASD / Space · click viewport to focus · 2 minute session ceiling · gameplay not evaluated'}</div>
    {commandError&&<div role="alert">{commandError}</div>}
    <div style={{flex:1,minHeight:200}}>{session.game?<Viewport3D game={session.game} selected={null} onSelect={()=>{}} playing={session.state==='playing'} workerInput={{root:session.root,keys:keys=>command({type:'input',keys}),jump:()=>command({type:'jump'}),click:part=>command({type:'click',id:part.Id})}}/>:<p>Starting disposable world in dedicated Worker…</p>}</div>
    <small>Straight-line movement, no pathfinding · snapshot mirror 5 Hz · single-frame backpressure · no multiplayer · trusted projects only. Error count: {session.errorCount}. Worker termination never writes to editor.</small>
    <pre style={{maxHeight:90,overflow:'auto',margin:0}}>{session.logs.slice(-5).map((log,i)=><div key={i}>{log.type}: {log.message}</div>)}</pre>
  </section>;
}
