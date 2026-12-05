import { RUNTIME_CAPABILITIES } from "../runtime/runtimeCapabilities";
import { CFrame, Color3, Enum, Vector3 } from "../runtime/datatypes";
import {
  BasePart,
  BoolValue,
  Humanoid,
  Instance,
  IntValue,
  LuaSourceContainer,
  Part,
  RBXInstance,
  Script,
  StringValue,
  isKnownClass,
} from "../runtime/instance";
import { playtest, type PlaytestController } from "../runtime/playtest";
import {
  serializeProject,
  WORKER_SERIALIZATION_LIMITS,
  writableProperties,
  encodeValue,
} from "../storage/serialization";
import { inspectRbxlx,rbxlxForAgent } from "../exporter/toRbxlx";
import { exportRojo } from "../exporter/rojoCompat";
import type { StudioLog } from "../editor/OutputPanel";
import type { AgentTool } from "../../shared/agentProtocol";
export interface AgentContext {
  controller: PlaytestController;
  getLogs: () => StudioLog[];
  changed: () => void;
  play: () => Promise<void>;
  stop: () => void;
}
function text(v: unknown, name: string): string {
  if (typeof v !== "string" || !v.trim())
    throw new Error(`${name} must be a non-empty string`);
  return v;
}
function vector(v: unknown, name: string): Vector3 {
  if (
    !Array.isArray(v) ||
    v.length !== 3 ||
    v.some((n) => typeof n !== "number" || !Number.isFinite(n))
  )
    throw new Error(`${name} must be three finite numbers`);
  return new Vector3(v[0], v[1], v[2]);
}
function components(path: unknown): string[] {
  const parts = text(path, "path").split(".");
  if (parts[0] === "game") parts.shift();
  if (
    !parts.length ||
    parts.some(
      (s) => !s || ["__proto__", "constructor", "prototype"].includes(s),
    )
  )
    throw new Error("Invalid path");
  return parts;
}
export function findPath(root: RBXInstance, path: unknown): RBXInstance {
  let node = root;
  for (const name of components(path)) {
    const matches = node.GetChildren().filter((c) => c.Name === name);
    if (matches.length !== 1)
      throw new Error(
        matches.length
          ? `Ambiguous path component: ${name}`
          : `Instance not found: ${name}`,
      );
    node = matches[0];
  }
  return node;
}
function propertyChanges(
  node: RBXInstance,
  properties: unknown,
): (() => void)[] {
  if (properties === undefined) return [];
  if (
    !properties ||
    typeof properties !== "object" ||
    Array.isArray(properties)
  )
    throw new Error("properties must be an object");
  const changes: (() => void)[] = [];
  const finite = (v: unknown, key: string) => {
    if (typeof v !== "number" || !Number.isFinite(v))
      throw new Error(`${key} must be finite`);
    return v;
  };
  const boolean = (v: unknown, key: string) => {
    if (typeof v !== "boolean") throw new Error(`${key} must be boolean`);
    return v;
  };
  for (const [key, value] of Object.entries(properties).sort(
    ([a], [b]) => Number(b === "MaxHealth") - Number(a === "MaxHealth"),
  )) {
    if (key === "Name") {
      const name = text(value, key);
      if (name.includes("."))
        throw new Error("Names set by tools cannot contain dots");
      changes.push(() => {
        node.Name = name;
      });
      continue;
    }
    if (key === "Archivable") {
      const v = boolean(value, key);
      changes.push(() => {
        node.Archivable = v;
      });
      continue;
    }
    if (node instanceof BasePart) {
      if (["Position", "Size", "Rotation"].includes(key)) {
        const v = vector(value, key);
        if (key === "Size" && Math.min(v.X, v.Y, v.Z) <= 0)
          throw new Error("Size must be positive");
        changes.push(() => {
          node[key as "Position" | "Size" | "Rotation"] = v;
        });
        continue;
      }
      if (key === "Color") {
        const v = vector(value, key);
        if (Math.min(v.X, v.Y, v.Z) < 0 || Math.max(v.X, v.Y, v.Z) > 255)
          throw new Error("Color must be RGB 0..255");
        changes.push(() => {
          node.Color = Color3.fromRGB(v.X, v.Y, v.Z);
        });
        continue;
      }
      if (
        [
          "Anchored",
          "CanCollide",
          "CanTouch",
          "CanQuery",
          "CastShadow",
        ].includes(key)
      ) {
        const v = boolean(value, key);
        changes.push(() => {
          node[key as "Anchored"] = v;
        });
        continue;
      }
      if (key === "Transparency" || key === "Reflectance") {
        const v = finite(value, key);
        if (v < 0 || v > 1) throw new Error(`${key} must be 0..1`);
        changes.push(() => {
          node[key] = v;
        });
        continue;
      }
      if (key === "CFrame") {
        if (!value || typeof value !== "object")
          throw new Error(
            "CFrame expects {position:[x,y,z],rotation:[radians]}",
          );
        const v = value as Record<string, unknown>;
        const cf = new CFrame(
          vector(v.position, "CFrame.position"),
          vector(v.rotation ?? [0, 0, 0], "CFrame.rotation"),
        );
        changes.push(() => {
          node.CFrame = cf;
        });
        continue;
      }
      if (key === "Material") {
        const item = Enum.Material.GetItem(String(value));
        if (!item) throw new Error("Unknown Material");
        changes.push(() => {
          node.Material = item;
        });
        continue;
      }
      if (key === "Shape" && node instanceof Part) {
        const item = Enum.PartType.GetItem(String(value));
        if (!item) throw new Error("Unknown Shape");
        changes.push(() => {
          node.Shape = item;
        });
        continue;
      }
    }
    if (
      key === "Value" &&
      (node instanceof IntValue ||
        node instanceof StringValue ||
        node instanceof BoolValue)
    ) {
      if (node instanceof IntValue) {
        const v = finite(value, key);
        changes.push(() => {
          node.Value = v;
        });
      } else if (node instanceof BoolValue) {
        const v = boolean(value, key);
        changes.push(() => {
          node.Value = v;
        });
      } else {
        if (typeof value !== "string") throw new Error("Value must be string");
        changes.push(() => {
          node.Value = value;
        });
      }
      continue;
    }
    if (
      node instanceof Humanoid &&
      ["Health", "MaxHealth", "WalkSpeed", "JumpPower"].includes(key)
    ) {
      const v = finite(value, key);
      if (v < 0) throw new Error(`${key} must be non-negative`);
      changes.push(() => {
        node[key as "Health"] = v;
      });
      continue;
    }
    if (key === "Enabled" && node instanceof Script) {
      const v = boolean(value, key);
      changes.push(() => {
        node.Enabled = v;
      });
      continue;
    }
    throw new Error(`Unsupported property ${node.ClassName}.${key}`);
  }
  return changes;
}
function summary(node: RBXInstance): unknown {
  return {
    id: node.Id,
    name: node.Name,
    className: node.ClassName,
    path: node.GetFullName(),
    properties: Object.fromEntries(
      writableProperties(node).map((key) => [
        key,
        encodeValue(
          (node as unknown as Record<string, unknown>)[key],
          (instance) => instance.GetFullName(),
        ),
      ]),
    ),
    children: node.GetChildren().map(summary),
  };
}
export class AgentTools {
  private liveWorker?: import("../runtime/liveWorkerSession").LiveWorkerSession;
  private probe?: import("../runtime/isolatedPlaytest").IsolatedPlaytest;
  private transactions?: import("../debug/editTransactions").EditTransactions;
  private botBusy = false;
  constructor(
    private context: AgentContext = {
      controller: playtest,
      getLogs: () => playtest.logs,
      changed: () => playtest.Changed.Fire(),
      play: () => playtest.play(),
      stop: () => playtest.stop(),
    },
  ) {}
  async execute(
    tool: AgentTool,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const { controller } = this.context;
    if (signal?.aborted) throw new Error("Request cancelled");
    if(tool==='sbox_asset_audit'){const {auditProjectAssets}=await import('../assets/assetAudit');return auditProjectAssets(serializeProject(controller.editor,WORKER_SERIALIZATION_LIMITS));}
    if(tool==='sbox_edit_transaction'){
      const {browserLiveWorkerSession}=await import('../runtime/liveWorkerSession');
      const {browserIsolatedPlaytest}=await import('../runtime/browserIsolatedPlaytest');
      const assertEditable=()=>{if(controller.state!=='edit'||browserLiveWorkerSession.isRunning||browserIsolatedPlaytest.isRunning)throw new Error('Stop Play/Worker/probe before editor transactions');};
      assertEditable();
      if(!this.transactions){
        const {EditTransactions}=await import('../debug/editTransactions');
        const {PlaytestController}=await import('../runtime/playtest');
        this.transactions??=new EditTransactions({editor:()=>controller.editor,assertEditable,replace:game=>{const old=controller.editor;controller.replaceEditor(game);try{old.Destroy();}catch{/* Swapping the accepted tree is authoritative; cleanup must not turn it into a failed commit. */}}},async(game,operation)=>{
          if(operation.tool==='delete'){const node=findPath(game,operation.args.path);if(['Workspace','Players','ReplicatedStorage','ServerScriptService','StarterGui','StarterPlayer','StarterPlayerScripts'].includes(node.ClassName))throw new Error('Cannot delete a core service/container');node.Destroy();return;}
          const detached=new PlaytestController(game);
          const tools=new AgentTools({controller:detached,getLogs:()=>[],changed:()=>{},play:async()=>{throw new Error('Execution forbidden in edit transaction');},stop:()=>{}});
          await tools.execute(operation.tool,operation.args);
        });
      }
      return this.transactions.execute(args,signal);
    }
    if(tool==='sbox_debug_snapshot'){
      const {debugSnapshot}=await import('../debug/snapshot');
      if(args.target==='editor')return debugSnapshot(controller.editor,[],'emulator-editor',{state:controller.state,executed:false});
      if(args.target==='legacy')return debugSnapshot(controller.game,controller.logs,'emulator-legacy',{state:controller.state,resources:controller.engine?.getResourceSnapshot()??null,multiplayer:controller.multiplayerDiagnostics()});
      if(args.target==='interactive-worker'){
        const {browserLiveWorkerSession}=await import('../runtime/liveWorkerSession');
        if(!browserLiveWorkerSession.game)throw new Error('Interactive Worker has no snapshot');
        return debugSnapshot(browserLiveWorkerSession.game,browserLiveWorkerSession.logs,'emulator-interactive-worker',{state:browserLiveWorkerSession.state,mirror:true,sessionId:browserLiveWorkerSession.sessionId,snapshotRevision:browserLiveWorkerSession.snapshotRevision,errorCount:browserLiveWorkerSession.errorCount,resources:browserLiveWorkerSession.resources});
      }
      throw new Error('Explicit debug target required: editor/legacy/interactive-worker; native tools use their separate backend');
    }
    if(tool==='sbox_run_scenario'){
      const {browserIsolatedPlaytest}=await import('../runtime/browserIsolatedPlaytest');this.probe=browserIsolatedPlaytest;
      if(args.action==='cancel'){browserIsolatedPlaytest.cancel();return {target:'emulator-scenario-worker',status:'cancel-requested',gameplayVerdict:'not-evaluated'};}
      const {browserLiveWorkerSession}=await import('../runtime/liveWorkerSession');
      if(controller.state!=='edit'||browserLiveWorkerSession.isRunning)throw new Error('Stop live Play/Worker before scenario');
      const {executeScenario}=await import('../debug/scenarioReplay');
      return executeScenario(browserIsolatedPlaytest,args,()=>serializeProject(controller.editor,WORKER_SERIALIZATION_LIMITS),signal);
    }
    if (tool === "sbox_native_studio") throw new Error("Native Studio requests require the host backend; emulator fallback is forbidden");
    if (tool === "sbox_analyze_script")
      throw new Error("Static analysis requires the server analyzer endpoint, not browser execution");
    if (tool === "sbox_get_tree")
      return {
        state: controller.state,
        capabilities: RUNTIME_CAPABILITIES,
        resources: controller.engine?.getResourceSnapshot() ?? null,
        multiplayer:controller.multiplayerDiagnostics(),
        tree: summary(controller.game),
        document: serializeProject(controller.game),
        scripts: controller.game
          .GetDescendants()
          .filter(
            (n): n is LuaSourceContainer => n instanceof LuaSourceContainer,
          )
          .map((n) => ({
            id: n.Id,
            path: n.GetFullName(),
            className: n.ClassName,
            source: n.Source,
          })),
      };
    if (tool === "sbox_read_console") {
      const character = controller.character;
      const stats = (character?.player??controller.game.Players.LocalPlayer)?.FindFirstChild("leaderstats");
      return {
        state: controller.state,
        capabilities: RUNTIME_CAPABILITIES,
        resources: controller.engine?.getResourceSnapshot() ?? null,
        multiplayer:controller.multiplayerDiagnostics(),
        logs: this.context.getLogs(),
        position: character
          ? [
              character.root.Position.X,
              character.root.Position.Y,
              character.root.Position.Z,
            ]
          : null,
        leaderstats: Object.fromEntries(
          (stats?.GetChildren() ?? [])
            .filter(
              (n) =>
                n instanceof IntValue ||
                n instanceof StringValue ||
                n instanceof BoolValue,
            )
            .map((n) => [n.Name, (n as IntValue).Value]),
        ),
      };
    }
    if (tool === "sbox_export_rbxlx") {
      if (
        args.mode !== undefined &&
        !["editor", "runtime"].includes(String(args.mode))
      )
        throw new Error("mode must be editor or runtime");
      for(const key of ['allowLossy','reportOnly','includeRojo','includeXml'])if(args[key]!==undefined&&typeof args[key]!=='boolean')throw new Error(`${key} must be a boolean`);
      const root =
        args.mode === "runtime" ? controller.game : controller.editor;
      if(args.reportOnly===true)return {report:inspectRbxlx(root),...(args.includeRojo?{rojoReport:exportRojo(root,{allowLossy:true}).report}:{})};
      return {
        ...rbxlxForAgent(root,{allowLossy:args.allowLossy===true}),
        ...(args.includeRojo ? { rojo: exportRojo(root,{allowLossy:args.allowLossy===true}) } : {}),
      };
    }
    if (tool === "sbox_playtest_control") {
      if(typeof args.action==='string'&&['play','worker_play','worker_stop','worker_status','worker_command'].includes(args.action)) {
        const {browserLiveWorkerSession}=await import('../runtime/liveWorkerSession');
        this.liveWorker=browserLiveWorkerSession;
        if(args.action==='worker_play'||args.action==='play') {
          const {browserIsolatedPlaytest}=await import('../runtime/browserIsolatedPlaytest');
          if(controller.state!=='edit'||browserIsolatedPlaytest.isRunning)throw new Error('Stop legacy Play/probe before Interactive Worker');
          this.liveWorker.start(serializeProject(controller.editor,WORKER_SERIALIZATION_LIMITS));
        } else if(args.action==='worker_stop')this.liveWorker.stop();
        else if(args.action==='worker_command')return this.liveWorker.command(args.command as import('../runtime/liveWorkerProtocol').LiveCommand);
        return {target:"interactive-worker",sessionId:this.liveWorker.sessionId,revision:this.liveWorker.snapshotRevision,rootId:this.liveWorker.root?.Id??null,state:this.liveWorker.state,message:this.liveWorker.message,isolation:'dedicated-worker',verdict:'not-evaluated',safeForUntrustedCode:false,errorCount:this.liveWorker.errorCount,resources:this.liveWorker.resources,logs:this.liveWorker.logs,document:this.liveWorker.game?serializeProject(this.liveWorker.game,WORKER_SERIALIZATION_LIMITS):null};
      }
      if(args.action === "probe") {
        if(controller.state!=="edit")throw new Error("Stop live Play before isolated probe");
        const {browserIsolatedPlaytest}=await import("../runtime/browserIsolatedPlaytest");
        if(controller.state!=="edit")throw new Error("Stop live Play before isolated probe");
        const {browserLiveWorkerSession}=await import("../runtime/liveWorkerSession");
        if(browserLiveWorkerSession.isRunning)throw new Error("Stop Interactive Worker before probe");
        this.probe=browserIsolatedPlaytest;
        if(args.durationMs!==undefined&&typeof args.durationMs!=="number")throw new Error("durationMs must be a number");
        if(args.deadlineMs!==undefined&&typeof args.deadlineMs!=="number")throw new Error("deadlineMs must be a number");
        return this.probe.run(serializeProject(controller.editor,WORKER_SERIALIZATION_LIMITS),{durationMs:args.durationMs as number|undefined,deadlineMs:args.deadlineMs as number|undefined,signal});
      }
      if(args.action === "cancel_probe"){const {browserIsolatedPlaytest}=await import("../runtime/browserIsolatedPlaytest");browserIsolatedPlaytest.cancel();return {status:"cancel-requested",verdict:"not-evaluated"};}
      if (args.action === "legacy_play") {
        if(this.liveWorker?.isRunning)throw new Error("Stop Interactive Worker before legacy Play");
        if(this.probe?.isRunning)throw new Error("Wait for or cancel Worker Probe before live Play");
        if (controller.state === "starting") await controller.play();
        else if (controller.state !== "playing") await this.context.play();
      } else if (args.action === "stop") {
        const stoppingWorker=this.liveWorker?.isRunning;
        this.probe?.cancel();this.liveWorker?.stop();this.context.stop();
        if(stoppingWorker)return {target:'interactive-worker',state:this.liveWorker!.state,legacyState:controller.state,isolation:'dedicated-worker',verdict:'not-evaluated',safeForUntrustedCode:false};
      }
      else throw new Error("Unknown playtest action; use play/stop, legacy_play, probe/cancel_probe, or worker_play/worker_stop/worker_status/worker_command");
      return { state: controller.state, capabilities:RUNTIME_CAPABILITIES, resources:controller.engine?.getResourceSnapshot()??null, verdict:"not-evaluated" };
    }
    if (tool === "sbox_upsert_instance" || tool === "sbox_upsert_script") {
      if (controller.state !== "edit")
        throw new Error("Stop playtest before editing the project");
      const names = components(args.path),
        name = names.pop()!;
      const parent = names.length
        ? findPath(controller.editor, names.join("."))
        : controller.editor;
      const className = text(args.className, "className");
      if (
        !isKnownClass(className) ||
        ["Instance", "DataModel"].includes(className)
      )
        throw new Error("Unsupported className");
      if (
        tool === "sbox_upsert_script" &&
        !["Script", "LocalScript", "ModuleScript"].includes(className)
      )
        throw new Error("Expected a script class");
      if (tool === "sbox_upsert_script" && typeof args.source !== "string")
        throw new Error("source must be string");
      const matches = parent.GetChildren().filter((n) => n.Name === name);
      if (matches.length > 1) throw new Error("Ambiguous target path");
      const existing = matches[0];
      if (existing && existing.ClassName !== className)
        throw new Error(`Class mismatch: target is ${existing.ClassName}`);
      const node = existing ?? Instance.new(className);
      const fresh = !existing;
      try {
        if (fresh) node.Name = name;
        const changes = propertyChanges(node, args.properties);
        if (
          args.properties &&
          typeof args.properties === "object" &&
          "Name" in args.properties
        ) {
          const renamed = (args.properties as Record<string, unknown>).Name;
          if (
            parent.GetChildren().some((n) => n !== node && n.Name === renamed)
          )
            throw new Error("Name already exists");
        }
        // Validate before applying so an invalid property cannot partially change the project.
        for (const apply of changes) apply();
        if (tool === "sbox_upsert_script")
          (node as LuaSourceContainer).Source = args.source as string;
        if (fresh) node.Parent = parent;
        this.context.changed();
        return summary(node);
      } catch (error) {
        if (fresh) node.Destroy();
        throw error;
      }
    }
    if (tool === "sbox_bot_action") return this.bot(args, signal);
    throw new Error(`Unknown tool: ${tool}`);
  }
  private async bot(
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (this.botBusy) throw new Error("Another bot action is running");
    const c = this.context.controller,
      character = c.character,
      engine = c.engine;
    if (c.state !== "playing" || !character || !engine)
      throw new Error("Start playtest first");
    if (character.humanoid.Health <= 0) throw new Error("Character is dead");
    if (args.type === "jump") return { jumped: c.botJump() };
    if (args.type === "click") {
      const target = findPath(c.game, args.targetPath);
      if (!(target instanceof BasePart))
        throw new Error("Click target must be a BasePart");
      if (!c.botClickDetector(target))
        throw new Error("No reachable ClickDetector on target");
      return { clicked: target.GetFullName() };
    }
    if (args.type !== "move_to" && args.type !== "wait")
      throw new Error("Unknown bot action type");
    const target =
      args.type === "move_to" ? vector(args.position, "position") : undefined;
    const seconds = args.type === "wait" ? args.seconds : 0;
    if (
      typeof seconds !== "number" ||
      !Number.isFinite(seconds) ||
      seconds < 0 ||
      seconds > 60
    )
      throw new Error("seconds must be 0..60");
    const timeout =
      args.timeoutSeconds ?? Math.max(20, (seconds as number) + 5);
    if (
      typeof timeout !== "number" ||
      !Number.isFinite(timeout) ||
      timeout < 0.1 ||
      timeout > 90
    )
      throw new Error("timeoutSeconds must be .1..90");
    this.botBusy = true;
    if (target) c.botMoveTo(target);
    try {
      return await new Promise((resolve, reject) => {
        let elapsed = 0,
          settled = false;
        const finish = (error?: string) => {
          if (settled) return;
          settled = true;
          connection.Disconnect();
          state.Disconnect();
          signal?.removeEventListener("abort", abort);
          clearTimeout(timer);
          if (error && target) {
            character.humanoid._finishMoveTo(false);
            character.humanoid.MoveDirection = Vector3.zero;
          }
          if (error) reject(new Error(error));
          else
            resolve({
              completed: true,
              elapsed,
              position: [
                character.root.Position.X,
                character.root.Position.Y,
                character.root.Position.Z,
              ],
            });
        };
        const abort = () => finish("Request cancelled");
        const connection = engine.BeforeHeartbeat.Connect((dt) => {
          elapsed += dt;
          if (character.root.IsDestroyed() || character.humanoid.Health <= 0) {
            finish("Character died");
            return;
          }
          const p = character.root.Position;
          if (
            target
              ? Math.hypot(p.X - target.X, p.Z - target.Z) <= 0.25
              : elapsed >= (seconds as number)
          )
            finish();
        });
        const state = c.Changed.Connect(() => {
          if (c.state !== "playing") finish("Playtest stopped");
        });
        const timer = setTimeout(
          () => finish("Bot action timed out (target may be blocked)"),
          timeout * 1000,
        );
        signal?.addEventListener("abort", abort, { once: true });
        if (signal?.aborted) abort();
      });
    } finally {
      this.botBusy = false;
    }
  }
}
