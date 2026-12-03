import {
  attachRemoteTransport,
  DataModel,
  Instance,
  Player,
  RBXInstance,
  RemoteEvent,
  type RemoteEventTransport,
} from "../runtime/instance";
import {
  decodeValue,
  encodeValue,
  type Encoded,
} from "../storage/serialization";
import { getTabSession, type TabSession } from "./session";
type Path = { name: string; className: string; index: number }[];
interface Message {
  protocol: 1;
  room: string;
  sender: string;
  identity: { name: string; userId: number; role: "server" | "client" };
  kind: "hello" | "welcome" | "bye" | "server" | "client" | "all";
  remote?: Path;
  args?: Encoded;
  target?: string;
}
function pathFor(node: RBXInstance, root: DataModel): Path {
  const result: Path = [];
  while (node !== root) {
    const parent = node.Parent;
    if (!parent) throw new Error("Remote argument is outside this game");
    const siblings = parent
      .GetChildren()
      .filter((c) => c.Name === node.Name && c.ClassName === node.ClassName);
    result.unshift({
      name: node.Name,
      className: node.ClassName,
      index: siblings.indexOf(node),
    });
    node = parent;
  }
  return result;
}
function resolvePath(root: DataModel, path: unknown): RBXInstance | null {
  if (!Array.isArray(path) || path.length > 200) return null;
  let node: RBXInstance = root;
  for (const step of path) {
    if (
      !step ||
      typeof step.name !== "string" ||
      typeof step.className !== "string" ||
      !Number.isInteger(step.index) ||
      step.index < 0
    )
      return null;
    const next = node
      .GetChildren()
      .filter((c) => c.Name === step.name && c.ClassName === step.className)[
      step.index
    ];
    if (!next) return null;
    node = next;
  }
  return node;
}
/** Same-origin simulation, not trusted networking or automatic property replication. */
export class MultiplayerSession implements RemoteEventTransport {
  private channel: BroadcastChannel;
  private players = new Map<string, Player>();
  private peers = new Map<string, "server" | "client">();
  private closed = false;
  private onPageHide = () => this.dispose();
  constructor(
    readonly game: DataModel,
    readonly localPlayer: Player,
    readonly session: TabSession = getTabSession(),
    private report: (message: string) => void = () => {},
  ) {
    this.channel = new BroadcastChannel("rstudio-sbox-arena");
    this.players.set(session.id, localPlayer);
    localPlayer.UserId = session.userId;
    localPlayer.SetAttribute("SessionId", session.id);
    this.channel.onmessage = (event) => {
      try {
        this.receive(event.data);
      } catch (e) {
        this.report(`RemoteEvent rejected: ${String(e)}`);
      }
    };
    if (typeof window !== "undefined")
      window.addEventListener("pagehide", this.onPageHide);
    attachRemoteTransport(game, this);
    this.send("hello");
  }
  private send(
    kind: Message["kind"],
    remote?: RemoteEvent,
    args?: unknown[],
    target?: string,
  ): void {
    if (this.closed) return;
    const message: Message = {
      protocol: 1,
      room: this.session.room,
      sender: this.session.id,
      identity: {
        name: this.localPlayer.Name,
        userId: this.session.userId,
        role: this.session.role,
      },
      kind,
      target,
    };
    if (remote) message.remote = pathFor(remote, this.game);
    if (args)
      message.args = encodeValue(
        args,
        (node) => pathFor(node, this.game) as unknown as Encoded,
      );
    this.channel.postMessage(message);
  }
  private player(sender: string, identity: Message["identity"]): Player {
    const existing = this.players.get(sender);
    if (existing) return existing;
    if (this.players.size >= 64) throw new Error("Client limit reached");
    const player = Instance.new<Player>("Player");
    player.Name = identity.name;
    player.UserId = identity.userId;
    player.SetAttribute("SessionId", sender);
    this.players.set(sender, player);
    player.Parent = this.game.Players;
    return player;
  }
  private receive(raw: unknown): void {
    if (this.closed || !raw || typeof raw !== "object") return;
    const m = raw as Message;
    if (
      m.protocol !== 1 ||
      m.room !== this.session.room ||
      m.sender === this.session.id ||
      typeof m.sender !== "string" ||
      !m.identity ||
      typeof m.identity.name !== "string" ||
      !Number.isSafeInteger(m.identity.userId) ||
      !["server", "client"].includes(m.identity.role)
    )
      return;
    if (m.target && m.target !== this.session.id) return;
    if (m.kind === "hello" || m.kind === "welcome") {
      if (
        this.session.role === "server" &&
        m.identity.role === "server" &&
        !this.peers.has(m.sender)
      )
        this.report(
          "Another Server is active in this room. Use exactly one Server and Client Only in other tabs.",
        );
      this.peers.set(m.sender, m.identity.role);
      if (this.session.role === "server") this.player(m.sender, m.identity);
      if (m.kind === "hello")
        this.send("welcome", undefined, undefined, m.sender);
      return;
    }
    if (m.kind === "bye") {
      const p = this.players.get(m.sender);
      if (p && p !== this.localPlayer) {
        p.Destroy();
        this.players.delete(m.sender);
      }
      this.peers.delete(m.sender);
      return;
    }
    const remote = resolvePath(this.game, m.remote);
    if (!(remote instanceof RemoteEvent)) return;
    const args = decodeValue(m.args ?? null, (ref) =>
      resolvePath(this.game, ref),
    );
    if (!Array.isArray(args)) return;
    if (
      m.kind === "server" &&
      m.identity.role === "client" &&
      this.session.role === "server"
    )
      remote.OnServerEvent.Fire(this.player(m.sender, m.identity), ...args);
    if (
      (m.kind === "client" || m.kind === "all") &&
      this.peers.get(m.sender) === "server"
    )
      remote.OnClientEvent.Fire(...args);
  }
  fireServer(remote: RemoteEvent, args: unknown[]): void {
    if (this.session.role === "server")
      remote.OnServerEvent.Fire(this.localPlayer, ...args);
    else this.send("server", remote, args);
  }
  fireClient(remote: RemoteEvent, player: Player, args: unknown[]): void {
    if (this.session.role !== "server")
      throw new Error("FireClient can only be called by the Server session");
    const target = [...this.players].find(([, p]) => p === player)?.[0];
    if (!target) throw new Error("Player is not part of this session");
    if (target === this.session.id) remote.OnClientEvent.Fire(...args);
    else this.send("client", remote, args, target);
  }
  fireAllClients(remote: RemoteEvent, args: unknown[]): void {
    if (this.session.role !== "server")
      throw new Error(
        "FireAllClients can only be called by the Server session",
      );
    remote.OnClientEvent.Fire(...args);
    this.send("all", remote, args);
  }
  dispose(): void {
    if (this.closed) return;
    this.send("bye");
    this.closed = true;
    if (typeof window !== "undefined")
      window.removeEventListener("pagehide", this.onPageHide);
    attachRemoteTransport(this.game);
    this.channel.close();
    for (const player of this.players.values())
      if (player !== this.localPlayer) player.Destroy();
    this.players.clear();
    this.peers.clear();
  }
}
