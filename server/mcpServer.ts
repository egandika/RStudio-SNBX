import { NativeStudioBackend } from "./nativeStudio";
import { deserializeProject } from "../src/storage/serialization";
import { RUNTIME_CAPABILITIES } from "../src/runtime/runtimeCapabilities";
import { analyzeLuau } from "./luauAnalysis";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, writeFile, lstat, unlink } from "node:fs/promises";
import { resolve, join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import type { Plugin, ViteDevServer, PreviewServer } from "vite";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  isInitializeRequest,
} from "@modelcontextprotocol/sdk/types.js";
import {
  AGENT_TOOLS,
  isAgentTool,
  type AgentTool,
} from "../shared/agentProtocol";
export function createMcpServer(
  call: (
    tool: AgentTool,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<unknown>,
): Server {
  const server = new Server(
    { name: "rstudio-sbox", version: "1.0.0" },
    { capabilities: { tools: {} } },
  );
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: AGENT_TOOLS,
  }));
  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    if (!isAgentTool(request.params.name)) throw new Error("Unknown tool");
    try {
      const result = await call(
        request.params.name,
        request.params.arguments ?? {},
        extra.signal,
      );
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: { result },
      };
    } catch (e) {
      return {
        isError: true,
        content: [
          { type: "text", text: e instanceof Error ? e.message : String(e) },
        ],
      };
    }
  });
  return server;
}
interface Browser {
  socket: WebSocket;
  id: string;
  title: string;
}
interface Pending {
  browser: Browser;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  cleanup: () => void;
}
const same = (a: string, b: string) => {
  const x = Buffer.from(a),
    y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};
function json(res: ServerResponse, status: number, value: unknown): void {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(value));
}
async function body(req: IncomingMessage): Promise<any> {
  let bytes = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    const chunk = Buffer.from(c);
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024)
      throw new Error("Request body too large (2 MB limit)");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
}
export function agentBridgePlugin(): Plugin {
  const browserToken = randomBytes(32).toString("hex");
  const agentToken =
    process.env.SBOX_AGENT_TOKEN || randomBytes(32).toString("hex");
  const install = (vite: ViteDevServer | PreviewServer) => {
    const http = vite.httpServer;
    if (!http) throw new Error("Agent bridge requires the Vite HTTP server");
    const browsers = new Map<string, Browser>(),
      pending = new Map<string, Pending>();
    const wss = new WebSocketServer({
      noServer: true,
      maxPayload: 32 * 1024 * 1024,
    });
    const sse = new Map<
      string,
      { transport: SSEServerTransport; server: Server }
    >();
    const stream = new Map<
      string,
      { transport: StreamableHTTPServerTransport; server: Server }
    >();
    const nativeStudio = new NativeStudioBackend();
    let closed = false;
    const allowedOrigin = (req: IncomingMessage) => {
      const origin = req.headers.origin;
      if (!origin) return true;
      try {
        const url = new URL(origin);
        const host = req.headers.host;
        return (
          url.host === host ||
          (process.env.SBOX_ALLOWED_ORIGINS ?? "").split(",").includes(origin)
        );
      } catch {
        return false;
      }
    };
    const authorized = (req: IncomingMessage) =>
      typeof req.headers.authorization === "string" &&
      same(req.headers.authorization, `Bearer ${agentToken}`);
    const call = async (
      tool: AgentTool,
      args: Record<string, unknown>,
      signal?: AbortSignal,
    ): Promise<unknown> => {
      if (signal?.aborted) throw new Error("Request cancelled");
      if (tool === "sbox_native_studio") return nativeStudio.dispatch(args, signal);
      if (tool === "sbox_analyze_script")
        return analyzeLuau(args.source, { root: vite.config.root, signal, context: args.context });
      if (pending.size >= 256)
        throw new Error("Too many pending agent commands");
      const candidates = [...browsers.values()].filter(
        (b) => b.socket.readyState === WebSocket.OPEN,
      );
      if (
        tool === "sbox_get_tree" &&
        args.browserId === undefined &&
        candidates.length > 1
      )
        return {
          selectionRequired: true,
          browsers: candidates.map(({ id, title }) => ({ id, title })),
        };
      const browser =
        typeof args.browserId === "string"
          ? browsers.get(args.browserId)
          : candidates.length === 1
            ? candidates[0]
            : undefined;
      if (!browser)
        throw new Error(
          candidates.length > 1
            ? "Multiple browsers connected; provide browserId from GET /api/agent"
            : "No matching Studio browser connected; open the Studio page",
        );
      const id = randomUUID();
      const result = await new Promise<unknown>((resolveRequest, reject) => {
        const cancel = (message: string) => {
          if (browser.socket.readyState === WebSocket.OPEN)
            browser.socket.send(JSON.stringify({ type: "cancel", id }));
          const p = pending.get(id);
          if (p) {
            p.cleanup();
            reject(new Error(message));
          }
        };
        const abort = () => cancel("Request cancelled");
        const timer = setTimeout(
          () => cancel("Browser command timed out"),
          110000,
        );
        const cleanup = () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", abort);
          pending.delete(id);
        };
        pending.set(id, { browser, resolve: resolveRequest, reject, cleanup });
        signal?.addEventListener("abort", abort, { once: true });
        browser.socket.send(
          JSON.stringify({ type: "command", id, tool, args }),
          (error) => {
            if (error) {
              cleanup();
              reject(error);
            }
          },
        );
      });
      if (tool === "sbox_export_rbxlx") {
        if(args.reportOnly===true)return result;
        const data = result as { xml?: unknown; rojo?: {report?:unknown};report?:{lossless?:boolean;issues?:unknown[]};project?:unknown };
        if(!data.report||typeof data.report.lossless!=='boolean'||!Array.isArray(data.report.issues)||!data.project)throw new Error('Browser export is missing its fidelity report or project backup');
        if(data.report.issues.some(i=>i&&typeof i==='object'&&'severity' in i&&i.severity==='error'))throw new Error('Export contains fatal fidelity errors');
        if(!data.report.lossless&&args.allowLossy!==true)throw new Error('Lossy export was not acknowledged');
        const validated=deserializeProject(data.project as import('../src/storage/serialization').ProjectDocument);validated.Destroy();
        if (typeof data?.xml !== "string" || !data.xml.startsWith("<?xml"))
          throw new Error("Browser returned invalid XML response");
        const filename = args.filename ?? "rstudio-project.rbxlx";
        if (
          typeof filename !== "string" ||
          !/^[-a-zA-Z0-9_][-.a-zA-Z0-9_]{0,119}\.rbxlx$/.test(filename)
        )
          throw new Error(
            "filename must be a safe basename ending .rbxlx (no directories)",
          );
        const directory = resolve(vite.config.root, "exports");
        await mkdir(directory, { recursive: true });
        if ((await lstat(directory)).isSymbolicLink())
          throw new Error("exports directory must not be a symlink");
        const savedName = filename.replace(
          /\.rbxlx$/,
          `-${randomUUID()}.rbxlx`,
        );
        const path = join(directory, savedName);
        const projectPath=path.replace(/\.rbxlx$/,'.project.json'),reportPath=path.replace(/\.rbxlx$/,'.fidelity.json');
        const written:string[]=[];
        const save=async(file:string,content:string)=>{await writeFile(file,content,{encoding:'utf8',flag:'wx'});written.push(file);};
        let rojoPath:string|undefined;
        try{
          await save(projectPath,JSON.stringify(data.project,null,2));
          await save(reportPath,JSON.stringify({report:data.report,rojoReport:data.rojo?.report},null,2));
          if(args.includeRojo&&data.rojo){rojoPath=path.replace(/\.rbxlx$/,'.rojo.json');await save(rojoPath,JSON.stringify(data.rojo,null,2));}
          await save(path,data.xml);
        }catch(error){await Promise.all(written.map(file=>unlink(file).catch(()=>{})));throw error;}
        return {path,projectPath,reportPath,report:data.report,bytes:Buffer.byteLength(data.xml),...(rojoPath?{rojoPath,rojoReport:data.rojo?.report}:{}),...(args.includeXml?{xml:data.xml}:{})};
      }
      return result;
    };
    wss.on("connection", (socket) => {
      let browser: Browser | undefined;
      const helloTimer = setTimeout(
        () => socket.close(1008, "hello required"),
        5000,
      );
      socket.on("message", (raw) => {
        try {
          const message = JSON.parse(raw.toString());
          if (!browser) {
            if (
              message.type !== "hello" ||
              typeof message.browserId !== "string" ||
              message.browserId.length > 100 ||
              browsers.has(message.browserId)
            ) {
              socket.close(1008, "invalid hello");
              return;
            }
            clearTimeout(helloTimer);
            browser = {
              socket,
              id: message.browserId,
              title: String(message.title ?? "Studio").slice(0, 200),
            };
            browsers.set(browser.id, browser);
            return;
          }
          if (message.type === "result" && typeof message.id === "string") {
            const request = pending.get(message.id);
            if (!request || request.browser !== browser) return;
            request.cleanup();
            if (typeof message.error === "string")
              request.reject(new Error(message.error));
            else request.resolve(message.result);
          }
        } catch {
          socket.close(1007, "invalid JSON");
        }
      });
      socket.on("error", () => socket.close());
      socket.on("close", () => {
        clearTimeout(helloTimer);
        if (browser) {
          browsers.delete(browser.id);
          for (const p of [...pending.values()])
            if (p.browser === browser) {
              p.cleanup();
              p.reject(new Error("Studio browser disconnected"));
            }
        }
      });
    });
    const upgrade = (req: IncomingMessage, socket: any, head: Buffer) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (url.pathname !== "/sbox-ws") return;
      if (
        !allowedOrigin(req) ||
        !same(url.searchParams.get("token") ?? "", browserToken)
      ) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) =>
        wss.emit("connection", ws, req),
      );
    };
    http.on("upgrade", upgrade);
    vite.middlewares.use(async (req, res, next) => {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!url.pathname.startsWith("/api/agent")) {
        next();
        return;
      }
      if (
        url.pathname === "/api/agent/browser-config" &&
        req.method === "GET"
      ) {
        if (
          !allowedOrigin(req) ||
          req.headers["x-sbox-browser"] !== "1" ||
          req.headers["sec-fetch-site"] !== "same-origin"
        ) {
          json(res, 403, { error: "Same-origin Studio fetch required" });
          return;
        }
        json(res, 200, { token: browserToken });
        return;
      }
      if (!allowedOrigin(req)) {
        json(res, 403, { error: "Origin not allowed" });
        return;
      }
      const browserAnalysis =
        url.pathname === "/api/agent/sbox_analyze_script" &&
        req.headers["x-sbox-browser"] === "1" &&
        req.headers["sec-fetch-site"] === "same-origin" &&
        typeof req.headers.authorization === "string" &&
        same(req.headers.authorization, `Bearer ${browserToken}`);
      if (!authorized(req) && !browserAnalysis) {
        res.setHeader("WWW-Authenticate", "Bearer");
        json(res, 401, {
          error:
            "Bearer token required (SBOX_AGENT_TOKEN or the Vite startup log)",
        });
        return;
      }
      try {
        if (url.pathname === "/api/agent" && req.method === "GET") {
          json(res, 200, {
            service: "rstudio-sbox",
            capabilities: RUNTIME_CAPABILITIES,
            nativeStudio: nativeStudio.status(),
            browsers: [...browsers.values()].map(({ id, title }) => ({
              id,
              title,
            })),
            tools: AGENT_TOOLS,
          });
          return;
        }
        if (url.pathname === "/api/agent/mcp/sse" && req.method === "GET") {
          const transport = new SSEServerTransport(
            "/api/agent/mcp/messages",
            res,
          );
          const server = createMcpServer(call);
          sse.set(transport.sessionId, { transport, server });
          res.on("close", () => {
            sse.delete(transport.sessionId);
            void server.close();
          });
          await server.connect(transport);
          return;
        }
        if (
          url.pathname === "/api/agent/mcp/messages" &&
          req.method === "POST"
        ) {
          const entry = sse.get(url.searchParams.get("sessionId") ?? "");
          if (!entry) {
            json(res, 404, { error: "Unknown MCP SSE session" });
            return;
          }
          await entry.transport.handlePostMessage(req, res, await body(req));
          return;
        }
        if (url.pathname === "/api/agent/mcp") {
          const sessionId = req.headers["mcp-session-id"];
          let entry =
            typeof sessionId === "string" ? stream.get(sessionId) : undefined;
          const payload = req.method === "POST" ? await body(req) : undefined;
          if (
            !entry &&
            !sessionId &&
            req.method === "POST" &&
            isInitializeRequest(payload)
          ) {
            const server = createMcpServer(call);
            const transport: StreamableHTTPServerTransport =
              new StreamableHTTPServerTransport({
                sessionIdGenerator: randomUUID,
                onsessioninitialized: (id: string): void => {
                  stream.set(id, { transport, server });
                },
              });
            entry = { transport, server };
            transport.onclose = () => {
              if (transport.sessionId) stream.delete(transport.sessionId);
            };
            await server.connect(transport);
          }
          if (!entry) {
            json(res, 400, { error: "Initialize an MCP session first" });
            return;
          }
          await entry.transport.handleRequest(req, res, payload);
          return;
        }
        const match = url.pathname.match(
          /^\/api\/agent\/(?:tools\/)?(sbox_\w+)$/,
        );
        if (req.method !== "POST") {
          json(res, 405, {
            error: "Use GET /api/agent or POST /api/agent/<tool>",
          });
          return;
        }
        if (!match && url.pathname !== "/api/agent") {
          json(res, 404, { error: "Unknown agent endpoint" });
          return;
        }
        const data = await body(req);
        const tool = match?.[1] ?? data?.tool;
        if (!isAgentTool(tool)) {
          json(res, 404, { error: "Unknown tool" });
          return;
        }
        const args = match ? data : (data.arguments ?? {});
        if (!args || typeof args !== "object" || Array.isArray(args))
          throw new Error("arguments must be an object");
        const abort = new AbortController();
        res.on("close", () => {
          if (!res.writableEnded) abort.abort();
        });
        const result = await call(tool, args, abort.signal);
        json(res, 200, { result });
      } catch (e) {
        if (!res.headersSent)
          json(res, 400, { error: e instanceof Error ? e.message : String(e) });
        else if (!res.writableEnded) res.end();
      }
    });
    const close = () => {
      if (closed) return;
      closed = true;
      void nativeStudio.disconnect();
      http.off("upgrade", upgrade);
      for (const p of [...pending.values()]) {
        p.cleanup();
        p.reject(new Error("Agent server stopped"));
      }
      for (const socket of wss.clients) socket.terminate();
      wss.close();
      for (const e of sse.values()) void e.server.close();
      for (const e of stream.values()) void e.server.close();
    };
    http.once("close", close);
    vite.config.logger.info(
      `[sbox] Agent REST/MCP bearer token: ${agentToken}\n[sbox] Open Studio, then GET /api/agent to list browser ids. Keep this token private.`,
    );
    return close;
  };
  let cleanup: (() => void) | undefined;
  return {
    name: "rstudio-agent-bridge",
    configureServer(server) {
      cleanup = install(server);
    },
    configurePreviewServer(server) {
      cleanup = install(server);
    },
    closeBundle() {
      cleanup?.();
    },
  };
}
