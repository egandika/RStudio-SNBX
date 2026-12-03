import { isAgentTool, type AgentRequest } from "../../shared/agentProtocol";
import type { AgentTools } from "./agentTools";
export interface BridgeOptions {
  onStatus: (connected: boolean, id?: string) => void;
  token?: string;
  url?: string;
}
/** Relative same-origin endpoint works behind the Arena preview proxy (including HTTPS/WSS). */
export class AgentWsClient {
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private stopped = false;
  private requests = new Map<string, AbortController>();
  private browserId =
    globalThis.crypto?.randomUUID?.() ??
    `browser-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  constructor(
    private tools: AgentTools,
    private options: BridgeOptions,
  ) {}
  start(): void {
    this.stopped = false;
    this.connect();
  }
  private async connect(): Promise<void> {
    if (this.stopped) return;
    let token = this.options.token;
    if (!token) {
      try {
        const response = await fetch("/api/agent/browser-config", {
          headers: { "X-Sbox-Browser": "1" },
        });
        if (!response.ok) throw new Error("Bridge unavailable");
        token = (await response.json()).token;
      } catch {
        this.options.onStatus(false);
        if (!this.stopped) this.timer = setTimeout(() => this.connect(), 1500);
        return;
      }
    }
    if (this.stopped) return;
    if (!token) {
      this.options.onStatus(false);
      return;
    }
    const url = new URL(this.options.url ?? "/sbox-ws", location.href);
    url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
    url.searchParams.set("token", token);
    const socket = (this.socket = new WebSocket(url));
    socket.onopen = () => {
      socket.send(
        JSON.stringify({
          type: "hello",
          browserId: this.browserId,
          title: document.title,
        }),
      );
      this.options.onStatus(true, this.browserId);
    };
    socket.onmessage = async (event) => {
      let command: AgentRequest;
      try {
        command = JSON.parse(event.data);
      } catch {
        return;
      }
      if ((command as { type: string }).type === "cancel") {
        this.requests.get(command.id)?.abort();
        return;
      }
      if (
        command.type !== "command" ||
        typeof command.id !== "string" ||
        !isAgentTool(command.tool) ||
        !command.args ||
        typeof command.args !== "object" ||
        Array.isArray(command.args)
      )
        return;
      if (this.requests.has(command.id)) return;
      const controller = new AbortController();
      this.requests.set(command.id, controller);
      try {
        const result = await this.tools.execute(
          command.tool,
          command.args,
          controller.signal,
        );
        if (socket.readyState === WebSocket.OPEN)
          socket.send(
            JSON.stringify({ type: "result", id: command.id, result }),
          );
      } catch (error) {
        if (socket.readyState === WebSocket.OPEN)
          socket.send(
            JSON.stringify({
              type: "result",
              id: command.id,
              error: error instanceof Error ? error.message : String(error),
            }),
          );
      } finally {
        this.requests.delete(command.id);
      }
    };
    socket.onclose = () => {
      this.options.onStatus(false);
      for (const c of this.requests.values()) c.abort();
      this.requests.clear();
      if (!this.stopped) this.timer = setTimeout(() => this.connect(), 1500);
    };
    socket.onerror = () => socket.close();
  }
  dispose(): void {
    this.stopped = true;
    clearTimeout(this.timer);
    for (const c of this.requests.values()) c.abort();
    this.requests.clear();
    if (this.socket) {
      this.socket.onclose = null;
      this.socket.close();
    }
    this.options.onStatus(false);
  }
}
