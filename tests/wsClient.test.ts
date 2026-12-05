import assert from "node:assert/strict";
import { AgentWsClient } from "../src/bridge/wsClient";
import type { AgentTools } from "../src/bridge/agentTools";
class FakeSocket {
  static OPEN = 1;
  static sockets: FakeSocket[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: string }) => unknown) | null = null;
  sent: string[] = [];
  constructor(readonly url: string) {
    FakeSocket.sockets.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}
Object.assign(globalThis, {
  WebSocket: FakeSocket,
  location: { href: "https://studio.example/", protocol: "https:" },
  document: { title: "Studio" },
});
const statuses: boolean[] = [];
const tools = { execute: async () => ({ ok: true }) } as unknown as AgentTools;
const ws = new AgentWsClient(tools, {
  token: "test",
  onStatus: (value) => statuses.push(value),
});
ws.start();
ws.start();
assert.equal(FakeSocket.sockets.length, 1, "start must be idempotent");
const socket = FakeSocket.sockets[0];
socket.onopen?.();
assert.equal(statuses.at(-1), true);
for (const message of ["null", "[]", "1", '{"type":"command","args":null}'])
  await socket.onmessage?.({ data: message });
await socket.onmessage?.({
  data: JSON.stringify({
    type: "command",
    id: "1",
    tool: "sbox_get_tree",
    args: {},
  }),
});
assert.ok(socket.sent.some((s) => JSON.parse(s).id === "1"));
const staleOpen = socket.onopen;
ws.dispose();
ws.start();
const replacement = FakeSocket.sockets[1];
replacement.onopen?.();
staleOpen?.();
assert.equal(
  statuses.at(-1),
  true,
  "old socket cannot flip new session status",
);
ws.dispose();
let resolveFetch!: (response: Response) => void;
Object.assign(globalThis, {
  fetch: () =>
    new Promise<Response>((r) => {
      resolveFetch = r;
    }),
});
const pending = new AgentWsClient(tools, { onStatus: () => {} });
pending.start();
pending.dispose();
resolveFetch(new Response(JSON.stringify({ token: "late" }), { status: 200 }));
await new Promise((r) => setTimeout(r, 0));
assert.equal(
  FakeSocket.sockets.length,
  2,
  "disposed config fetch must not create socket",
);
console.log(
  "WebSocket lifecycle audit passed: duplicate starts, malformed packets, stale callbacks, disposal during capability fetch.",
);
