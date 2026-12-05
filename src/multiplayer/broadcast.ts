import { assertWireBudget } from "../runtime/runtimeCapabilities";
import {
  attachRemoteTransport,
  DataModel,
  Instance,
  Player,
  StructuredDataBudget,
  RBXInstance,
  RemoteEvent,
  type RemoteEventTransport,
} from "../runtime/instance";
import {
  decodeValue,
  encodeValue,
  type Encoded,
} from "../storage/serialization";
import { getTabSession, validateTabSession, type TabSession } from "./session";
export const NETWORK_LIMITS = {
  bytes: 64 * 1024,
  peers: 32,
  messagesPerSecond: 120,
  pathDepth: 32,
  peerTimeoutMs: 15000,
  heartbeatMs: 2000,
} as const;
type Path = { name: string; className: string; index: number }[];
interface Message {
  protocol: 2;
  room: string;
  sender: string;
  epoch: string;
  sequence: number;
  identity: { name: string; userId: number; role: "server" | "client" };
  kind: "hello" | "welcome" | "bye" | "server" | "client" | "all";
  remote?: Path;
  args?: Encoded;
  target?: string;
}
interface Peer {
  epoch: string;
  sequence: number;
  identity: Message["identity"];
  lastSeen: number;
  window: number;
  count: number;
  player?: Player;
}
function visible(path: Path): boolean {
  return (
    path.length > 0 &&
    ["Workspace", "ReplicatedStorage"].includes(path[0].className)
  );
}
function pathFor(node: RBXInstance, root: DataModel): Path {
  const result: Path = [];
  while (node !== root) {
    const parent = node.Parent;
    if (!parent || result.length >= NETWORK_LIMITS.pathDepth)
      throw new Error(
        "Remote reference outside supported replicated tree/depth",
      );
    const siblings = parent
      .GetChildren()
      .filter((c) => c.Name === node.Name && c.ClassName === node.ClassName);
    if (siblings.length !== 1) throw new Error("Ambiguous remote reference");
    result.unshift({ name: node.Name, className: node.ClassName, index: 0 });
    node = parent;
  }
  if (!visible(result))
    throw new Error(
      "Only Workspace/ReplicatedStorage references are supported",
    );
  return result;
}
function resolvePath(root: DataModel, path: unknown): RBXInstance | null {
  if (
    !Array.isArray(path) ||
    !path.length ||
    path.length > NETWORK_LIMITS.pathDepth
  )
    return null;
  if (!visible(path)) return null;
  let node: RBXInstance = root;
  for (const step of path) {
    if (
      !step ||
      typeof step.name !== "string" ||
      step.name.length > 256 ||
      typeof step.className !== "string" ||
      step.className.length > 64 ||
      step.index !== 0
    )
      return null;
    const matches = node
      .GetChildren()
      .filter((c) => c.Name === step.name && c.ClassName === step.className);
    if (matches.length !== 1) return null;
    node = matches[0];
  }
  return node;
}
/** Cooperative same-origin emulator transport. Peer identity is bound by handshake, NOT authenticated. */
export class MultiplayerSession implements RemoteEventTransport {
  private channel: BroadcastChannel;
  private peers = new Map<string, Peer>();
  private retired = new Set<string>();
  private closed = false;
  private epoch = globalThis.crypto.randomUUID();
  private sequence = 0;
  private window = 0;
  private count = 0;
  private rejected = 0;
  private delivered = 0;
  private lastReport = -Infinity;
  private waiting = new Set<{ finish: (error?: Error) => void }>();
  private serverId: string | null = null;
  private conflict = false;
  private timer: ReturnType<typeof setInterval>;
  readonly session: TabSession;
  private onPageHide = () => this.dispose();
  constructor(
    readonly game: DataModel,
    readonly localPlayer: Player,
    session: TabSession = getTabSession(),
    private report: (message: string) => void = () => {},
    private now: () => number = () => performance.now(),
  ) {
    validateTabSession(session);
    this.session = { ...session };
    if (localPlayer.Parent !== game.Players)
      throw new Error("Network local Player must belong to this game.Players");
    localPlayer.UserId = session.userId;
    localPlayer.SetAttribute("SessionId", session.id);
    this.channel = new BroadcastChannel("rstudio-sbox-arena-v2");
    this.channel.onmessage = (event) => {
      try {
        this.receive(event.data);
      } catch {
        this.reject();
      }
    };
    if (typeof window !== "undefined")
      window.addEventListener("pagehide", this.onPageHide);
    attachRemoteTransport(game, this);
    this.send("hello");
    this.timer = setInterval(() => {
      if (this.closed) return;
      this.prune();
      try {
        this.send("hello");
      } catch {
        this.reject();
      }
    }, NETWORK_LIMITS.heartbeatMs);
    (this.timer as unknown as { unref?: () => void }).unref?.();
  }
  waitForServer(): Promise<void> {
    if (this.closed || this.conflict)
      return Promise.reject(
        new Error("Network closed or conflicting Server sessions"),
      );
    if (this.session.role === "server" || this.serverId)
      return Promise.resolve();
    if (this.waiting.size >= 8)
      return Promise.reject(new Error("Network startup waiter limit exceeded"));
    return new Promise((resolve, reject) => {
      const waiter = {
        finish: (error?: Error) => {
          clearTimeout(timer);
          this.waiting.delete(waiter);
          if (error) reject(error);
          else resolve();
        },
      };
      const timer = setTimeout(
        () =>
          waiter.finish(
            new Error(
              "No unique Server handshake within 5 seconds; start exactly one Server in this room",
            ),
          ),
        5000,
      );
      this.waiting.add(waiter);
    });
  }
  private notify() {
    if (
      this.closed ||
      this.conflict ||
      this.serverId ||
      this.session.role === "server"
    )
      for (const waiter of [...this.waiting])
        waiter.finish(
          this.closed || this.conflict
            ? new Error("Network closed or conflicting Server sessions")
            : undefined,
        );
  }
  diagnostics() {
    return {
      protocol: 2,
      transport: "same-origin-broadcast-channel",
      authenticated: false,
      propertyReplication: false,
      state: this.closed
        ? "closed"
        : this.conflict
          ? "conflict"
          : this.session.role === "server" || this.serverId
            ? "ready"
            : "awaiting-server",
      role: this.session.role,
      room: this.session.room,
      peerCount: this.peers.size,
      selectedServerId: this.serverId,
      rejected: this.rejected,
      delivered: this.delivered,
      limits: NETWORK_LIMITS,
    };
  }
  private reject() {
    this.rejected++;
    const now = this.now();
    if (now - this.lastReport > 1000) {
      this.lastReport = now;
      this.report(
        "Multiplayer message rejected by size/rate/identity/role/session/reference policy. Same-origin peers are not authenticated.",
      );
    }
  }
  private prune() {
    const now = this.now();
    for (const [id, peer] of this.peers)
      if (now - peer.lastSeen > NETWORK_LIMITS.peerTimeoutMs)
        this.remove(id, peer);
  }
  private remove(id: string, peer: Peer) {
    this.peers.delete(id);
    this.retired.add(JSON.stringify([id, peer.epoch]));
    if (this.retired.size > 64)
      this.retired.delete(this.retired.values().next().value!);
    peer.player?.Destroy();
    if (this.serverId === id) {
      this.serverId = null;
      this.conflict = true;
    }
    this.notify();
  }
  private send(
    kind: Message["kind"],
    remote?: RemoteEvent,
    args?: unknown[],
    target?: string,
  ) {
    if (this.closed) throw new Error("Multiplayer session closed");
    const now = Math.floor(this.now() / 1000);
    if (now !== this.window) {
      this.window = now;
      this.count = 0;
    }
    if (++this.count > NETWORK_LIMITS.messagesPerSecond)
      throw new Error("Remote send rate resource limit exceeded");
    const m: Message = {
      protocol: 2,
      room: this.session.room,
      sender: this.session.id,
      epoch: this.epoch,
      sequence: ++this.sequence,
      identity: {
        name: this.session.name,
        userId: this.session.userId,
        role: this.session.role,
      },
      kind,
      ...(target ? { target } : {}),
    };
    if (remote) {
      if (remote.IsDestroyed() || remote.GetDataModel() !== this.game)
        throw new Error("Remote does not belong to this session");
      m.remote = pathFor(remote, this.game);
    }
    if (args) {
      new StructuredDataBudget(NETWORK_LIMITS.bytes).measure(
        args,
        NETWORK_LIMITS.bytes,
      );
      if (args.length > 64) throw new Error("Remote argument count exceeded");
      m.args = encodeValue(
        args,
        (node) => pathFor(node, this.game) as unknown as Encoded,
      );
    }
    assertWireBudget(m, NETWORK_LIMITS.bytes, 48, 4096);
    this.channel.postMessage(m);
  }
  private receive(raw: unknown) {
    if (this.closed) return;
    assertWireBudget(raw, NETWORK_LIMITS.bytes, 48, 4096);
    const m = raw as Message;
    if (
      !m ||
      m.protocol !== 2 ||
      m.room !== this.session.room ||
      m.sender === this.session.id
    )
      return;
    if (
      typeof m.sender !== "string" ||
      !m.sender ||
      m.sender.length > 160 ||
      typeof m.epoch !== "string" ||
      !m.epoch ||
      m.epoch.length > 80 ||
      !Number.isSafeInteger(m.sequence) ||
      m.sequence < 1 ||
      !m.identity ||
      !["hello", "welcome", "bye", "server", "client", "all"].includes(
        m.kind,
      ) ||
      Object.keys(m).some(
        (k) =>
          ![
            "protocol",
            "room",
            "sender",
            "epoch",
            "sequence",
            "identity",
            "kind",
            "remote",
            "args",
            "target",
          ].includes(k),
      )
    )
      throw new Error("Malformed network envelope");
    if (
      Object.keys(m.identity).some(
        (k) => !["name", "userId", "role"].includes(k),
      )
    )
      throw new Error("Unknown identity field");
    validateTabSession({ id: m.sender, room: m.room, ...m.identity });
    if (
      m.target !== undefined &&
      (typeof m.target !== "string" || m.target !== this.session.id)
    )
      return;
    if (
      ((m.kind === "hello" || m.kind === "bye" || m.kind === "all") &&
        m.target !== undefined) ||
      (m.kind === "welcome" && m.target !== this.session.id)
    )
      throw new Error("Invalid control target");
    if (this.retired.has(JSON.stringify([m.sender, m.epoch])))
      throw new Error("Retired session");
    const now = this.now();
    let peer = this.peers.get(m.sender);
    if (peer) {
      if (
        peer.epoch !== m.epoch ||
        peer.sequence >= m.sequence ||
        JSON.stringify(peer.identity) !== JSON.stringify(m.identity)
      )
        throw new Error("Replay/identity change");
      const second = Math.floor(now / 1000);
      if (second !== peer.window) {
        peer.window = second;
        peer.count = 0;
      }
      if (++peer.count > NETWORK_LIMITS.messagesPerSecond)
        throw new Error("Peer rate limit");
    }
    if (m.kind === "hello" || m.kind === "welcome") {
      if (m.remote !== undefined || m.args !== undefined)
        throw new Error("Handshake data not allowed");
      if (!peer) {
        if (this.peers.size >= NETWORK_LIMITS.peers)
          throw new Error("Peer limit");
        peer = {
          epoch: m.epoch,
          sequence: m.sequence,
          identity: { ...m.identity },
          lastSeen: now,
          window: Math.floor(now / 1000),
          count: 1,
        };
        this.peers.set(m.sender, peer);
        if (m.identity.role === "server") {
          if (
            this.session.role === "server" ||
            (this.serverId && this.serverId !== m.sender)
          ) {
            this.conflict = true;
            this.report(
              "Multiple Server sessions detected. Remote delivery blocked; stop/restart with exactly one Server per room.",
            );
          } else if (!this.conflict) this.serverId = m.sender;
        } else if (this.session.role === "server") {
          if (
            this.game.Players.GetPlayers().some(
              (p) =>
                p.UserId === m.identity.userId || p.Name === m.identity.name,
            )
          ) {
            this.peers.delete(m.sender);
            throw new Error("Duplicate player identity");
          }
          const p = Instance.new<Player>("Player");
          p.Name = m.identity.name;
          p.UserId = m.identity.userId;
          p.SetAttribute("SessionId", m.sender);
          peer.player = p;
          p.Parent = this.game.Players;
        }
      }
      peer.sequence = m.sequence;
      peer.lastSeen = now;
      this.notify();
      if (m.kind === "hello")
        this.send("welcome", undefined, undefined, m.sender);
      return;
    }
    if (!peer) throw new Error("Handshake required");
    peer.sequence = m.sequence;
    peer.lastSeen = now;
    if (m.kind === "bye") {
      this.remove(m.sender, peer);
      return;
    }
    if (this.conflict) throw new Error("Room server conflict");
    if (
      (m.kind === "server" &&
        (this.session.role !== "server" ||
          peer.identity.role !== "client" ||
          m.target !== this.session.id)) ||
      (m.kind !== "server" &&
        (this.session.role !== "client" ||
          peer.identity.role !== "server" ||
          m.sender !== this.serverId ||
          (m.kind === "client" && m.target !== this.session.id)))
    )
      throw new Error("Wrong remote direction/target");
    const remote = resolvePath(this.game, m.remote);
    if (!(remote instanceof RemoteEvent))
      throw new Error("Unresolvable remote");
    const args = decodeValue(m.args ?? null, (ref) =>
      resolvePath(this.game, ref),
    );
    if (!Array.isArray(args) || args.length > 64)
      throw new Error("Invalid remote arguments");
    if (m.kind === "server") {
      if (
        !peer.player ||
        peer.player.IsDestroyed() ||
        peer.player.Parent !== this.game.Players
      )
        throw new Error("Sender Player unavailable");
      remote.OnServerEvent.Fire(peer.player, ...args);
    } else remote.OnClientEvent.Fire(...args);
    this.delivered++;
  }
  private localArguments(
    remote: RemoteEvent,
    args: unknown[],
    clientDelivery = false,
  ): unknown[] {
    if (this.closed) throw new Error("Multiplayer session closed");
    if (
      remote.IsDestroyed() ||
      remote.GetDataModel() !== this.game ||
      args.length > 64
    )
      throw new Error("Invalid local remote/argument count");
    pathFor(remote, this.game);
    new StructuredDataBudget(NETWORK_LIMITS.bytes).measure(
      args,
      NETWORK_LIMITS.bytes,
    );
    const encoded = encodeValue(args, (n) => {
      if (clientDelivery) {
        let parent: RBXInstance | null = n;
        while (parent) {
          if (parent.ClassName === "ServerScriptService") return null;
          parent = parent.Parent;
        }
      }
      return pathFor(n, this.game) as unknown as Encoded;
    });
    assertWireBudget(encoded, NETWORK_LIMITS.bytes);
    return decodeValue(encoded, (r) => resolvePath(this.game, r));
  }
  fireServer(remote: RemoteEvent, args: unknown[]) {
    if (this.conflict)
      throw new Error(
        "No unique Server handshake; inspect multiplayer diagnostics",
      );
    if (this.session.role === "server") {
      if (
        this.localPlayer.IsDestroyed() ||
        this.localPlayer.Parent !== this.game.Players
      )
        throw new Error("Local sender Player unavailable");
      remote.OnServerEvent.Fire(
        this.localPlayer,
        ...this.localArguments(remote, args),
      );
      return;
    }
    if (this.conflict || !this.serverId)
      throw new Error(
        "No unique Server handshake; inspect multiplayer diagnostics",
      );
    this.send("server", remote, args, this.serverId);
  }
  fireClient(remote: RemoteEvent, player: Player, args: unknown[]) {
    if (this.session.role !== "server" || this.conflict)
      throw new Error("FireClient requires a unique Server session");
    if (player === this.localPlayer) {
      remote.OnClientEvent.Fire(...this.localArguments(remote, args, true));
      return;
    }
    const target = [...this.peers].find(
      ([, p]) => p.player === player && p.identity.role === "client",
    )?.[0];
    if (!target) throw new Error("Player is not part of this session");
    this.send("client", remote, args, target);
  }
  fireAllClients(remote: RemoteEvent, args: unknown[]) {
    if (this.session.role !== "server" || this.conflict)
      throw new Error("FireAllClients requires a unique Server session");
    this.send("all", remote, args);
    remote.OnClientEvent.Fire(...this.localArguments(remote, args, true));
  }
  dispose() {
    if (this.closed) return;
    try {
      this.send("bye");
    } catch {
      /* Closing is authoritative even if send budget was exhausted. */
    }
    this.closed = true;
    this.notify();
    clearInterval(this.timer);
    if (typeof window !== "undefined")
      window.removeEventListener("pagehide", this.onPageHide);
    attachRemoteTransport(this.game);
    this.channel.close();
    for (const peer of this.peers.values()) peer.player?.Destroy();
    this.peers.clear();
  }
}
