import { browserLiveWorkerSession } from "./runtime/liveWorkerSession";
import { LiveWorkerPanel } from "./editor/LiveWorkerPanel";
import type { ProjectDocument } from "./storage/serialization";
import { browserIsolatedPlaytest } from "./runtime/browserIsolatedPlaytest";
import { FidelityError,PROJECT_LIMITS,deserializeProject,WORKER_SERIALIZATION_LIMITS, serializeProject } from "./storage/serialization";
import { RUNTIME_CAPABILITIES } from "./runtime/runtimeCapabilities";
import { lazy, Suspense, useEffect, useState, useRef } from "react";
import { AgentTools } from "./bridge/agentTools";
import { AgentWsClient } from "./bridge/wsClient";
import { Code, X, Monitor } from "lucide-react";
import {
  Instance,
  LocalScript,
  LuaSourceContainer,
  Part,
  RBXInstance,
  Script,
} from "./runtime/instance";
import { Vector3 } from "./runtime/datatypes";
import { playtest } from "./runtime/playtest";
import Viewport3D from "./viewport/Viewport3D";
import { Toolbar, type InsertClass } from "./editor/Toolbar";
import { Explorer } from "./editor/Explorer";
import { PropertiesPanel } from "./editor/PropertiesPanel";
import { OutputPanel, type StudioLog } from "./editor/OutputPanel";
import { ProjectConflictError,saveProjectToIDB, loadProjectFromIDB } from "./storage/projectDb";
import { importRbxlx,inspectRbxlx,downloadRbxlx } from "./storage/rbxlx";
import { configureSession, getTabSession } from "./multiplayer/session";
const ScriptEditor = lazy(() =>
  import("./editor/ScriptEditor").then((m) => ({ default: m.ScriptEditor })),
);
export default function App() {
  const [, refresh] = useState(0);
  const update = () => refresh((n) => n + 1);
  const [selected, setSelected] = useState<RBXInstance | null>(null);
  const [tabs, setTabs] = useState<LuaSourceContainer[]>([]);
  const [active, setActive] = useState<string>("viewport");
  const [logs, setLogs] = useState<StudioLog[]>([]);
  const logsRef = useRef<StudioLog[]>([]);
  const actionsRef = useRef<{ play: () => Promise<void>; stop: () => void }>();
  const [bridgeStatus, setBridgeStatus] = useState<{
    connected: boolean;
    id?: string;
  }>({ connected: false });
  const appendLog = (entry: StudioLog) => {
    logsRef.current = [...logsRef.current, entry];
    setLogs(logsRef.current);
  };
  const [workerDocument,setWorkerDocument]=useState<ProjectDocument|null>(null);
  const [probing,setProbing]=useState(false);
  const [busy, setBusy] = useState(false);
  const importInput=useRef<HTMLInputElement>(null);
  const downloadProject=()=>{
    try{
      const data=serializeProject(playtest.editor),url=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
      const anchor=document.createElement('a');anchor.href=url;anchor.download='rstudio.project.json';anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
      info('Lossless project JSON exported (sandbox format, not native Studio).');
    }catch(error){info(String(error),'error');}
  };
  const importProject=async(file:File)=>{
    if(busy||playtest.state!=='edit'||browserLiveWorkerSession.isRunning)return;
    setBusy(true);const original=playtest.editor;let before='';let staged:import('./runtime/instance').DataModel|undefined;
    try{
      try{before=JSON.stringify(serializeProject(original).root);}catch{before='';}
      if(file.size>PROJECT_LIMITS.bytes)throw new Error('Project file resource limit exceeded');
      const source=await file.text();
      if(/\.json$/i.test(file.name))staged=deserializeProject(JSON.parse(source));
      else if(/\.(rbxlx|rbxmx)$/i.test(file.name)){const imported=importRbxlx(source,{model:/\.rbxmx$/i.test(file.name)});staged=imported.game;for(const message of imported.report.transformations??[])info(message);}
      else throw new Error('Choose a .json, .rbxlx or .rbxmx file; binary .rbxl/.rbxm is not supported.');
      if(playtest.editor!==original||playtest.state!=='edit'||browserLiveWorkerSession.isRunning||(before!==''&&before!==JSON.stringify(serializeProject(original).root)))throw new Error('Editor changed during import; import cancelled.');
      if(!window.confirm(`Import ${file.name}? The file passed validation. Replace unsaved editor changes?`))return;
      playtest.replaceEditor(staged);staged=undefined;original.Destroy();info(`Project imported: ${file.name}. Native Studio verification has not been performed.`);
    }catch(error){info(`Import refused; editor preserved: ${String(error)}`,'error');}
    finally{staged?.Destroy();setBusy(false);}
  };
  const [panel, setPanel] = useState("scene");
  const [session, setSession] = useState(() => ({ ...getTabSession() }));
  const info = (message: string, type: StudioLog["type"] = "system") =>
    appendLog({ timestamp: Date.now(), type, scriptName: "Studio", message });
  useEffect(() => {
    const tools = new AgentTools({
      controller: playtest,
      getLogs: () => logsRef.current,
      changed: update,
      play: () => actionsRef.current!.play(),
      stop: () => actionsRef.current!.stop(),
    });
    const client = new AgentWsClient(tools, {
      onStatus: (connected, id) => setBridgeStatus({ connected, id }),
    });
    client.start();
    return () => client.dispose();
  }, []);
  useEffect(() => {
    const changed = playtest.Changed.Connect(() => {
      setSelected(null);
      setTabs([]);
      setActive("viewport");
      update();
    });
    const output = playtest.Output.Connect(appendLog);
    const timer = setInterval(() => {
      setTabs((old) =>
        old.some((t) => t.IsDestroyed())
          ? old.filter((t) => !t.IsDestroyed())
          : old,
      );
      update();
    }, 200);
    return () => {
      changed.Disconnect();
      output.Disconnect();
      clearInterval(timer);
      browserIsolatedPlaytest.cancel();
      browserLiveWorkerSession.stop();
      playtest.stop();
    };
  }, []);
  const game = playtest.game,
    playing = playtest.state === "playing";
  const open = (script: LuaSourceContainer) => {
    setTabs((old) => (old.includes(script) ? old : [...old, script]));
    setActive(script.Id);
  };
  const current = tabs.find((t) => t.Id === active && !t.IsDestroyed());
  const insert = (kind: InsertClass) => {
    let parent: RBXInstance;
    if (kind === "LocalScript")
      parent =
        game.StarterPlayer.FindFirstChild("StarterPlayerScripts") ??
        game.StarterPlayer;
    else if (kind === "Script")
      parent =
        selected && selected !== game && !selected.IsDestroyed()
          ? selected
          : game.ServerScriptService;
    else if (kind === "RemoteEvent") parent = game.ReplicatedStorage;
    else
      parent =
        selected && selected !== game && !selected.IsDestroyed()
          ? selected
          : game.Workspace;
    const node = Instance.new(kind);
    let name: string = kind,
      index = 2;
    while (parent.FindFirstChild(name)) name = `${kind}${index++}`;
    node.Name = name;
    if (node instanceof Part) {
      node.Position = new Vector3(0, 5, 0);
      node.Size = new Vector3(4, 1, 4);
      node.Anchored = true;
    }
    if (node instanceof Script || node instanceof LocalScript)
      node.Source = 'print("Hello from " .. script.Name)\n';
    node.Parent = parent;
    setSelected(node);
    if (node instanceof LuaSourceContainer) open(node);
    update();
    info(`${kind} ditambahkan ke ${parent.GetFullName()}.`);
  };
  const remove = () => {
    if (!selected || selected === game || selected.Parent === game) return;
    const target = selected;
    setSelected(null);
    setTabs((old) =>
      old.filter((t) => t !== target && !t.IsDescendantOf(target)),
    );
    target.Destroy();
    update();
    info(`Dihapus: ${target.Name}`);
  };
  const storage = async (action: "save" | "load" | "previous") => {
    if (busy || playtest.state !== "edit") return;
    setBusy(true);
    try {
      if (action === "save") {
        try{await saveProjectToIDB(playtest.editor);}catch(error){
          if(!(error instanceof ProjectConflictError)||!window.confirm(`${error.message} Overwrite the saved slot explicitly? The last valid current revision will become Previous.`))throw error;
          await saveProjectToIDB(playtest.editor,{overwrite:true});
        }
        info("Project tersimpan ke IndexedDB.");
      } else {
        if (
          !window.confirm(
            "Load project tersimpan? Perubahan editor yang belum disimpan akan diganti.",
          )
        )
          return;
        const loaded = await loadProjectFromIDB(action==='previous'?'previous':'current');
        if (!loaded) {
          info("Belum ada project tersimpan.");
          return;
        }
        const old = playtest.editor;
        playtest.replaceEditor(loaded);
        old.Destroy();
        info("Project berhasil dimuat dari IndexedDB.");
      }
    } catch (e) {
      info(`IndexedDB ${action} gagal: ${String(e)}`, "error");
    } finally {
      setBusy(false);
    }
  };
  const start = async () => {
    if(workerDocument||browserLiveWorkerSession.isRunning)throw new Error("Close Worker View before legacy Play");
    if(browserIsolatedPlaytest.isRunning)throw new Error("Wait for or cancel Worker Probe before live Play");
    logsRef.current = [];
    setLogs([]);
    try {
      playtest.configureMultiplayer(session);
      await playtest.play();
      info(`Playtest aktif · ${session.role} · room ${session.room}`);
    } catch (e) {
      info(String(e), "error");
      throw e;
    }
  };
  actionsRef.current = {
    play: start,
    stop: () => {
      browserIsolatedPlaytest.cancel();
      browserLiveWorkerSession.stop();
      playtest.stop();
      info("Playtest dihentikan. Tree editor dipulihkan.");
    },
  };
  const changeSession = (update: Parameters<typeof configureSession>[0]) =>
    setSession({ ...configureSession(update) });
  return (
    <div className="studio-shell">
      <input ref={importInput} type="file" aria-label="Import project file" style={{display:'none'}} accept=".json,.rbxlx,.rbxmx" onChange={event=>{const file=event.target.files?.[0];event.target.value='';if(file)void importProject(file);}}/>
      <Toolbar
        state={playtest.state}
        connected={bridgeStatus.connected}
        bridgeId={bridgeStatus.id}
        busy={busy||probing||!!workerDocument}
        onLiveWorker={()=>{try{setWorkerDocument(serializeProject(playtest.editor,WORKER_SERIALIZATION_LIMITS));}catch(error){info(String(error),"error");}}}
        probing={probing}
        onCancelProbe={()=>browserIsolatedPlaytest.cancel()}
        onProbe={()=>{
          setProbing(true);
          void Promise.resolve().then(()=>{if(browserLiveWorkerSession.isRunning)throw new Error("Stop Interactive Worker before probe");return browserIsolatedPlaytest.run(serializeProject(playtest.editor,WORKER_SERIALIZATION_LIMITS));}).then(result=>{
            for(const log of result.logs)appendLog(log);
            info(`Worker Probe: ${result.status} · ${Math.round(result.elapsedMs)}ms · gameplay ${result.verdict}`,result.status==='completed'?'system':'warn');
          }).catch(error=>info(String(error),'error')).finally(()=>setProbing(false));
        }}
        role={session.role}
        room={session.room}
        onRole={(role) => changeSession({ role })}
        onRoom={(room) => changeSession({ room })}
        onPlay={() => void start().catch(() => {})}
        onStop={() => {
          playtest.stop();
          info("Playtest dihentikan. Tree editor dipulihkan.");
        }}
        onInsert={insert}
        onSave={() => void storage("save")}
        onLoad={() => void storage("load")}
        onRecover={()=>void storage('previous')}
        onImport={()=>importInput.current?.click()}
        onAssetAudit={()=>{void import('./assets/assetAudit').then(async({auditProjectAssets})=>{
          const report=await auditProjectAssets(serializeProject(playtest.editor,WORKER_SERIALIZATION_LIMITS));
          const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'}));
          const anchor=document.createElement('a');anchor.href=url;anchor.download='rstudio.assets.json';anchor.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
          info(`Asset audit: ${report.summary.unique} literal candidates; loading and permissions NOT verified.`);
        }).catch(error=>info(`Asset audit refused: ${String(error)}`,'error'));}}
        onDownloadProject={downloadProject}
        onExport={() => {
          try {
            const report=inspectRbxlx(game);
            if(report.issues.some(i=>i.severity==='error'))throw new FidelityError(report);
            if(!report.lossless&&!window.confirm(`Native export has ${report.issues.length} fidelity losses:\n${report.issues.slice(0,8).map(i=>`${i.path}: ${i.message}`).join('\n')}\nContinue with this lossy XML? Use Export Project JSON for a lossless sandbox backup.`))return;
            downloadRbxlx(game,{allowLossy:!report.lossless});
            for(const issue of report.issues.slice(0,50))info(`${issue.code}: ${issue.path} — ${issue.message}`,'warn');
            if(report.issues.length>50)info(`${report.issues.length-50} additional fidelity issues omitted from the console; inspect reportOnly via the agent API.`,'warn');
            info(
              "Export Roblox XML v4 selesai. Source disimpan sebagai CDATA.",
            );
          } catch (e) {
            info(String(e), "error");
          }
        }}
        onBot={() => {
          if (playtest.character) {
            playtest.botMoveTo(
              playtest.character.root.Position.add(new Vector3(16, 0, 0)),
            );
            setActive("viewport");
            info("Bot berjalan 16 studs ke arah +X.");
          }
        }}
      />
      <div className="panel-switcher">
        <button onClick={() => setPanel("scene")}>Viewport / Code</button>
        <button onClick={() => setPanel("explorer")}>Explorer</button>
        <button onClick={() => setPanel("properties")}>Properties</button>
      </div>
      <div className="workspace-layout" data-panel={panel}>
        <Explorer
          game={game}
          selected={selected && !selected.IsDestroyed() ? selected : null}
          onSelect={setSelected}
          onOpen={open}
          onDelete={remove}
          disabled={
            busy ||
            playtest.state === "starting" ||
            playtest.state === "stopping"
          }
        />
        <main className="center-panel">
          <nav className="editor-tabs" aria-label="Editor tabs">
            <button
              className={active === "viewport" || !current ? "active" : ""}
              onClick={() => setActive("viewport")}
            >
              <Monitor size={14} />
              Viewport
            </button>
            {tabs.map((t) => (
              <div
                className={"script-tab " + (active === t.Id ? "active" : "")}
                key={t.Id}
              >
                <button onClick={() => setActive(t.Id)}>
                  <Code size={13} />
                  {t.Name}
                </button>
                <button
                  aria-label={`Close ${t.Name}`}
                  onClick={() => {
                    setTabs((old) => old.filter((x) => x !== t));
                    if (active === t.Id) setActive("viewport");
                  }}
                >
                  <X size={12} />
                </button>
              </div>
            ))}
          </nav>
          <div className="editing-surface">
            <div
              className="viewport-surface"
              style={{ display: current ? "none" : "flex" }}
            >
              <div className="viewport-toolbar">
                <span>{playing ? "PLAY SESSION" : "WORLD VIEW"}</span>
                <span title={RUNTIME_CAPABILITIES.limitations.join(". ")}>Trusted code only · cooperative runtime</span>
                <small>
                  {playing
                    ? "Klik viewport · WASD + Space"
                    : "Orbit · Zoom · Klik untuk memilih"}
                </small>
              </div>
              <Viewport3D
                game={game}
                selected={selected}
                onSelect={setSelected}
                playtest={playtest}
                playing={playing}
              />
            </div>
            {current && (
              <div className="code-surface">
                <Suspense
                  fallback={
                    <div className="editor-loading">Loading editor…</div>
                  }
                >
                  <ScriptEditor
                    key={current.Id}
                    script={current}
                    onChange={update}
                  />
                </Suspense>
              </div>
            )}
          </div>
          <OutputPanel
            logs={logs}
            onClear={() => {
              logsRef.current = [];
              setLogs([]);
              playtest.logs.length = 0;
              playtest.engine?.clearOutput();
            }}
          />
        </main>
        <PropertiesPanel
          instance={selected && !selected.IsDestroyed() ? selected : null}
          onChange={update}
        />
      </div>
      {workerDocument&&<LiveWorkerPanel document={workerDocument} onClose={()=>setWorkerDocument(null)}/>}
      <footer className="studio-footer">
        <span className="footer-dot" />
        {playing
          ? "Runtime tree · perubahan akan dibuang saat Stop"
          : "Editor tree · IndexedDB save manual"}
        <span>
          {session.role.toUpperCase()} · {session.id.slice(-8)} · {session.room}
        </span>
      </footer>
    </div>
  );
}
