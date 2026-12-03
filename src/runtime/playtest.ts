import { MultiplayerSession } from "../multiplayer/broadcast";
import type { TabSession } from "../multiplayer/session";
import { Signal, Vector3 } from "./datatypes";
import {
  DataModel,
  Instance,
  LocalScript,
  RBXInstance,
  Script,
  BasePart,
} from "./instance";
import { LuaEngine, type LuaEngineOptions, type OutputLog } from "./luaEngine";
import { game as editorGame } from "./gameTree";
import { CharacterController, setActiveCharacter } from "./character";
import { PhysicsWorld } from "../viewport/physics";

/** Clone all nodes, including non-Archivable editor objects; remap internal Instance references. */
export function cloneGameTree(source: DataModel): DataModel {
  const copies = new Map<RBXInstance, RBXInstance>();
  const walk = (node: RBXInstance): RBXInstance => {
    const copy = Instance.new(node.ClassName);
    copies.set(node, copy);
    for (const child of node.GetChildren()) walk(child).Parent = copy;
    return copy;
  };
  const root = walk(source) as DataModel;
  const remap = (v: unknown): unknown =>
    v instanceof RBXInstance ? (copies.get(v) ?? null) : v;
  for (const [original, copy] of copies) {
    const properties = new Set<string>();
    for (
      let proto = Object.getPrototypeOf(original);
      proto && proto !== Object.prototype;
      proto = Object.getPrototypeOf(proto)
    ) {
      for (const [key, d] of Object.entries(
        Object.getOwnPropertyDescriptors(proto),
      ))
        if (d.get && d.set && key !== "Parent") properties.add(key);
    }
    // MaxHealth must be set before Health to avoid clamping a custom-health rig.
    const ordered = [...properties].sort(
      (a, b) => Number(b === "MaxHealth") - Number(a === "MaxHealth"),
    );
    for (const key of ordered)
      (copy as unknown as Record<string, unknown>)[key] = remap(
        (original as unknown as Record<string, unknown>)[key],
      );
    for (const [name, value] of Object.entries(original.GetAttributes()))
      copy.SetAttribute(name, remap(value));
  }
  return root;
}
export type PlaytestState = "edit" | "starting" | "playing" | "stopping";
export class PlaytestController {
  readonly Changed = new Signal<[]>();
  readonly Output = new Signal<[OutputLog]>();
  readonly logs: OutputLog[] = [];
  state: PlaytestState = "edit";
  game: DataModel;
  engine?: LuaEngine;
  physics?: PhysicsWorld;
  character?: CharacterController;
  private session = 0;
  private network?: MultiplayerSession;
  private networkSession?: TabSession;
  configureMultiplayer(session: TabSession): void {
    if (this.state !== "edit") throw new Error("Stop before changing session");
    this.networkSession = { ...session };
  }
  constructor(
    public editor: DataModel = editorGame,
    private options: Omit<LuaEngineOptions, "game"> = {},
  ) {
    this.game = editor;
  }
  replaceEditor(game: DataModel): void {
    if (this.state !== "edit") throw new Error("Stop before loading");
    this.editor = game;
    this.game = game;
    this.Changed.Fire();
  }
  async play(): Promise<void> {
    if (this.state !== "edit") return;
    const session = ++this.session;
    this.state = "starting";
    this.logs.length = 0;
    this.Changed.Fire();
    try {
      this.game = cloneGameTree(this.editor);
      const engine = (this.engine = new LuaEngine({
        ...this.options,
        clientMode: this.networkSession?.role === "client",
        game: this.game,
      }));
      engine.Output.Connect((log) => {
        this.logs.push(log);
        if (this.logs.length > 2000) this.logs.shift();
        this.Output.Fire(log);
      });
      await engine.initialize();
      if (this.session !== session) return;
      const physics = (this.physics = new PhysicsWorld(this.game.Workspace));
      const character = (this.character = new CharacterController(
        this.game,
        physics,
      ));
      let accumulator = 0;
      engine.BeforeHeartbeat.Connect((dt) => {
        accumulator += dt;
        while (accumulator >= 1 / 120) {
          character.beforeStep(1 / 120);
          physics.step(1 / 120);
          character.syncBody();
          accumulator -= 1 / 120;
        }
      });
      // Register server listeners before publishing PlayerAdded/CharacterAdded.
      const serverScripts = [
        ...this.game.Workspace.GetDescendants(),
        ...this.game.ServerScriptService.GetDescendants(),
      ].filter(
        (p): p is Script => p instanceof Script && !(p instanceof LocalScript),
      );
      for (const script of this.networkSession?.role === "client"
        ? []
        : serverScripts) {
        if (this.session !== session) return;
        await engine.runScript(script);
      }
      if (this.session !== session) return;
      if (this.networkSession) {
        character.player.Name = this.networkSession.name;
        character.player.UserId = this.networkSession.userId;
        character.model.Name = this.networkSession.name;
      }
      character.publish(() => engine.flushEvents());
      engine.flushEvents();
      setActiveCharacter(character);
      if (this.networkSession) {
        this.network = new MultiplayerSession(
          this.game,
          character.player,
          this.networkSession,
          (message) => {
            const log: OutputLog = {
              timestamp: Date.now(),
              type: "warn",
              scriptName: "Multiplayer",
              message,
            };
            this.logs.push(log);
            this.Output.Fire(log);
          },
        );
      }
      const starter = this.game.StarterPlayer.FindFirstChild(
        "StarterPlayerScripts",
      );
      for (const script of starter?.GetDescendants() ?? [])
        if (script instanceof LocalScript) {
          if (this.session !== session) return;
          await engine.runScript(script);
        }
      if (this.session !== session) return;
      this.state = "playing";
      this.Changed.Fire();
    } catch (error) {
      if (this.session === session) {
        this.stop();
        throw error;
      }
    }
  }
  stop(): void {
    if (this.state === "edit") return;
    ++this.session;
    this.state = "stopping";
    this.Changed.Fire();
    this.engine?.dispose();
    this.engine = undefined;
    this.network?.dispose();
    this.network = undefined;
    this.physics?.dispose();
    this.physics = undefined;
    this.character?.dispose();
    this.character = undefined;
    setActiveCharacter();
    if (this.game !== this.editor) this.game.Destroy();
    this.game = this.editor;
    this.state = "edit";
    this.Changed.Fire();
  }
  botMoveTo(target: Vector3): void {
    if (!this.character) throw new Error("Playtest is not running");
    this.character.botMoveTo(target);
  }
  botJump(): boolean {
    return this.character?.botJump() ?? false;
  }
  botClickDetector(part: BasePart): boolean {
    return this.character?.botClickDetector(part) ?? false;
  }
  dispose(): void {
    this.stop();
    this.Changed.DisconnectAll();
    this.Output.DisconnectAll();
  }
}
export const playtest = new PlaytestController();
