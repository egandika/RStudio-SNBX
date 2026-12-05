import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "vite";
import { WebSocket } from "ws";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { agentBridgePlugin } from "../server/mcpServer";
process.env.SBOX_AGENT_TOKEN = "test-only-ephemeral-agent-token";
process.env.SBOX_STUDIO_MCP_ENABLED = "1";
process.env.SBOX_STUDIO_MCP_CONFIG = JSON.stringify({command:process.execPath,args:[resolve('tests/fixtures/nativeMcp.mjs')]});
const vite = await createServer({
  configFile: false,
  root: process.cwd(),
  plugins: [agentBridgePlugin()],
  logLevel: "silent",
  server: { host: "127.0.0.1", port: 0 },
});
const sockets: WebSocket[] = [],
  clients: Client[] = [],
  files: string[] = [];
try {
  await vite.listen();
  const address = vite.httpServer!.address();
  assert.ok(address && typeof address === "object");
  const base = `http://127.0.0.1:${address.port}`;
  const headers = {
    Authorization: `Bearer ${process.env.SBOX_AGENT_TOKEN}`,
    "Content-Type": "application/json",
  };
  assert.equal((await fetch(`${base}/api/agent`)).status, 401);
  assert.equal(
    (
      await fetch(`${base}/api/agent`, {
        headers: { ...headers, Origin: "https://evil.example" },
      })
    ).status,
    403,
  );
  const discovery=await (await fetch(`${base}/api/agent`,{headers})).json();
  assert.equal(discovery.nativeStudio.state,'disconnected');
  const native = async (args:Record<string,unknown>) => {
    const response=await fetch(`${base}/api/agent/sbox_native_studio`,{method:'POST',headers,body:JSON.stringify(args)});
    return {status:response.status,data:await response.json()};
  };
  // No browser is connected yet: native requests must not enter browser routing.
  assert.equal((await native({action:'status'})).data.result.target,'roblox-studio');
  assert.equal((await native({action:'call'})).status,400);
  const connectedNative=(await native({action:'connect'})).data.result;
  assert.equal(connectedNative.state,'ready');
  const nativeIdentity={connectionId:connectedNative.connectionId,catalogRevision:connectedNative.catalogRevision};
  const nativeResult=await native({action:'call',...nativeIdentity,tool:'execute_luau',context:{target:'roblox-studio',studioId:'studio-A',datamodel:'edit'},parameters:{code:'print(1)'},acknowledgeMutation:true});
  assert.equal(nativeResult.data.result.status,'returned');
  assert.equal(nativeResult.data.result.nativeStudioVerified,false);
  await native({action:'disconnect'});
  assert.equal(discovery.capabilities.execution.safeForUntrustedCode,false);
  assert.equal(discovery.capabilities.execution.terminableWorker,false);
  assert.equal(discovery.capabilities.verification.staticPassImpliesGameplayPass,false);
  assert.equal(discovery.capabilities.limits.luaMemoryBytes,32*1024*1024);
  assert.equal((await fetch(`${base}/api/agent/browser-config`)).status, 403);
  const config = await (
    await fetch(`${base}/api/agent/browser-config`, {
      headers: { "X-Sbox-Browser": "1", "Sec-Fetch-Site": "same-origin" },
    })
  ).json();
  const analyzeResponse = await fetch(`${base}/api/agent/sbox_analyze_script`, {
    method: "POST", headers, body: JSON.stringify({ source: '--!strict\nlocal x: number = "bad"\nprint(x)' }),
  });
  assert.equal(analyzeResponse.status, 200);
  const analyzed = (await analyzeResponse.json()).result;
  assert.ok(["fail", "unavailable"].includes(analyzed.status), JSON.stringify(analyzed));
  assert.equal(analyzed.robloxApiTypes, analyzed.status === "unavailable" ? "unverified" : "pinned");
  const browserHeaders = { "X-Sbox-Browser": "1", "Sec-Fetch-Site": "same-origin", Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" };
  assert.equal((await fetch(`${base}/api/agent/sbox_analyze_script`, { method: "POST", headers: browserHeaders, body: JSON.stringify({ source: "print(1)" }) })).status, 200);
  assert.equal((await fetch(`${base}/api/agent/sbox_get_tree`, { method: "POST", headers: browserHeaders, body: "{}" })).status, 401);
  assert.equal((await fetch(`${base}/api/agent/sbox_native_studio`,{method:'POST',headers:browserHeaders,body:JSON.stringify({action:'connect'})})).status,401);
  assert.equal((await fetch(`${base}/api/agent/sbox_analyze_script`, { method: "POST", headers: { ...browserHeaders, Origin: "https://evil.example" }, body: "{}" })).status, 403);
  const browser = async (id: string) => {
    const socket = new WebSocket(
      `${base.replace("http", "ws")}/sbox-ws?token=${config.token}`,
      { origin: base },
    );
    sockets.push(socket);
    await once(socket, "open");
    socket.send(
      JSON.stringify({ type: "hello", browserId: id, title: "Test Browser" }),
    );
    socket.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type !== "command") return;
      if (m.args?.hang) return;
      socket.send(
        JSON.stringify({
          type: "result",
          id: m.id,
          result:
            m.tool === "sbox_export_rbxlx"
              ? {
                  xml: '<?xml version="1.0"?><roblox version="4"/>',
                  rojo: { files: {},report:{lossless:true,issues:[]} },
                  report:{format:'rbxlx',lossless:true,issues:[],nativeStudioVerified:false},
                  project:{version:1,savedAt:0,root:{id:'r',className:'DataModel',properties:{Name:'game',Archivable:true},attributes:{},children:[]}},
                }
              : { browser: id, tool: m.tool },
        }),
      );
    });
    await new Promise((r) => setTimeout(r, 25));
    return socket;
  };
  const first = await browser("first");
  const call = async (tool: string, args: Record<string, unknown> = {}) => {
    const response = await fetch(`${base}/api/agent/${tool}`, {
      method: "POST",
      headers,
      body: JSON.stringify(args),
    });
    return { status: response.status, data: await response.json() };
  };
  assert.equal((await call("sbox_get_tree")).data.result.browser, "first");
  const reportOnly=await call('sbox_export_rbxlx',{reportOnly:true});assert.equal(reportOnly.status,200);assert.equal(reportOnly.data.result.path,undefined);assert.equal(reportOnly.data.result.report.lossless,true);
  const exported = await call("sbox_export_rbxlx", {
    filename: "test-agent.rbxlx",
    includeRojo: true,
    includeXml: true,
  });
  assert.equal(exported.status, 200);
  files.push(exported.data.result.path, exported.data.result.rojoPath,exported.data.result.projectPath,exported.data.result.reportPath);
  assert.equal(JSON.parse(await readFile(exported.data.result.projectPath,'utf8')).version,1);
  assert.equal(JSON.parse(await readFile(exported.data.result.reportPath,'utf8')).report.lossless,true);
  assert.ok(
    (await readFile(exported.data.result.path, "utf8")).includes("<roblox"),
  );
  assert.ok(exported.data.result.path.startsWith(resolve("exports") + "/"));
  assert.equal(
    (await call("sbox_export_rbxlx", { filename: "../../evil.rbxlx" })).status,
    400,
  );
  const second = await browser("second");
  assert.equal(
    (await call("sbox_get_tree")).data.result.selectionRequired,
    true,
  );
  assert.equal((await call("sbox_read_console")).status, 400);
  assert.equal(
    (await call("sbox_get_tree", { browserId: "first" })).status,
    200,
  );
  second.close();
  await once(second, "close");
  const modern = new Client({ name: "test-modern", version: "1" });
  clients.push(modern);
  await modern.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/api/agent/mcp`), {
      requestInit: { headers },
    }),
  );
  assert.equal((await modern.listTools()).tools.length, 13);
  const nativeMcp=await modern.callTool({name:'sbox_native_studio',arguments:{action:'status'}});
  assert.ok(JSON.stringify(nativeMcp).includes('roblox-studio'));
  const analysisTool = await modern.callTool({ name: "sbox_analyze_script", arguments: { source: "print(1)" } });
  assert.ok(!analysisTool.isError);
  assert.equal((analysisTool.structuredContent as { result: { scope: string } }).result.scope, "roblox-api");
  assert.ok(
    !(await modern.callTool({ name: "sbox_get_tree", arguments: {} })).isError,
  );
  const authFetch: typeof fetch = (input, init) => {
    const h = new Headers(init?.headers);
    h.set("Authorization", headers.Authorization);
    return fetch(input, { ...init, headers: h });
  };
  const legacy = new Client({ name: "test-sse", version: "1" });
  clients.push(legacy);
  await legacy.connect(
    new SSEClientTransport(new URL(`${base}/api/agent/mcp/sse`), {
      fetch: authFetch,
      eventSourceInit: { fetch: authFetch },
      requestInit: { headers },
    }),
  );
  assert.equal((await legacy.listTools()).tools.length, 13);
  assert.ok(
    !(await legacy.callTool({ name: "sbox_get_tree", arguments: {} })).isError,
  );
  const stdio = new Client({ name: "test-stdio", version: "1" });
  clients.push(stdio);
  await stdio.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--import", "tsx", "server/stdio.ts"],
      cwd: process.cwd(),
      env: {
        ...(Object.fromEntries(
          Object.entries(process.env).filter(([, v]) => v !== undefined),
        ) as Record<string, string>),
        SBOX_AGENT_TOKEN: process.env.SBOX_AGENT_TOKEN!,
        SBOX_AGENT_URL: `${base}/api/agent`,
        SBOX_BROWSER_ID: "first",
      },
    }),
  );
  assert.equal((await stdio.listTools()).tools.length, 13);
  assert.ok(!(await stdio.callTool({name:'sbox_native_studio',arguments:{action:'status'}})).isError);
  assert.ok(
    !(await stdio.callTool({ name: "sbox_get_tree", arguments: {} })).isError,
  );
  const pending = call("sbox_get_tree", { hang: true });
  await new Promise((r) => setTimeout(r, 20));
  first.close();
  assert.match((await pending).data.error, /disconnected/);
  console.log(
    "Agent server tests passed: bearer/origin guards, WS routing, multi-browser selection, safe disk export, disconnect cleanup, official SDK Streamable HTTP/SSE/stdio tool calls.",
  );
} finally {
  for (const client of clients) await client.close();
  for (const socket of sockets) socket.terminate();
  await vite.close();
  for (const file of files) await rm(file, { force: true });
}
