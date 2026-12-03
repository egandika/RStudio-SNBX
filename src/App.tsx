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
import { saveProjectToIDB, loadProjectFromIDB } from "./storage/projectDb";
import { downloadRbxlx } from "./storage/rbxlx";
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
  const [busy, setBusy] = useState(false);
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
  const storage = async (action: "save" | "load") => {
    if (busy || playtest.state !== "edit") return;
    setBusy(true);
    try {
      if (action === "save") {
        await saveProjectToIDB(playtest.editor);
        info("Project tersimpan ke IndexedDB.");
      } else {
        if (
          !window.confirm(
            "Load project tersimpan? Perubahan editor yang belum disimpan akan diganti.",
          )
        )
          return;
        const loaded = await loadProjectFromIDB();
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
      playtest.stop();
      info("Playtest dihentikan. Tree editor dipulihkan.");
    },
  };
  const changeSession = (update: Parameters<typeof configureSession>[0]) =>
    setSession({ ...configureSession(update) });
  return (
    <div className="studio-shell">
      <Toolbar
        state={playtest.state}
        connected={bridgeStatus.connected}
        bridgeId={bridgeStatus.id}
        busy={busy}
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
        onExport={() => {
          try {
            downloadRbxlx(game);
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
