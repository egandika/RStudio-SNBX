import { createHash, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import type {
  JsonSchemaValidator,
  JsonSchemaType,
} from "@modelcontextprotocol/sdk/validation";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { assertWireBudget } from "../src/runtime/runtimeCapabilities";
import {
  NATIVE_STUDIO_LIMITS as LIMITS,
  NATIVE_TOOL_POLICY,
  type NativeCall,
  type NativeStatus,
  type NativeTool,
} from "../shared/nativeStudio";
export interface NativeConfig {
  enabled: boolean;
  command?: string;
  args?: string[];
  reason: string;
}
/** Trusted host configuration only. No command/arguments can be supplied over REST/MCP. */
export function nativeConfig(
  env: NodeJS.ProcessEnv = process.env,
  platform = process.platform,
): NativeConfig {
  if (env.SBOX_STUDIO_MCP_ENABLED !== "1")
    return {
      enabled: false,
      reason:
        "Native Studio backend disabled; explicit local-host opt-in required.",
    };
  let command: string | undefined,
    args: string[] = [];
  if (env.SBOX_STUDIO_MCP_CONFIG) {
    if (env.SBOX_STUDIO_MCP_CONFIG.length > 16384)
      throw new Error("Native Studio configuration too large");
    const config = JSON.parse(env.SBOX_STUDIO_MCP_CONFIG);
    if (
      !config ||
      typeof config !== "object" ||
      Array.isArray(config) ||
      Object.keys(config).some((k) => !["command", "args"].includes(k))
    )
      throw new Error("Native Studio config requires only command and args");
    command = config.command;
    args = config.args ?? [];
  } else if (platform === "win32") {
    command = "cmd.exe";
    args = ["/c", "%LOCALAPPDATA%\\Roblox\\mcp.bat"];
  } else if (platform === "darwin")
    command = "/Applications/RobloxStudio.app/Contents/MacOS/StudioMCP";
  else
    return {
      enabled: false,
      reason:
        "Studio is not available on this host platform. Run the backend beside Studio on Windows/macOS, or explicitly configure a trusted local stdio command.",
    };
  if (
    typeof command !== "string" ||
    !command ||
    command.length > 4096 ||
    command.includes("\0") ||
    !Array.isArray(args) ||
    args.length > 32 ||
    args.some(
      (a) => typeof a !== "string" || a.length > 4096 || a.includes("\0"),
    )
  )
    throw new Error("Invalid native Studio command configuration");
  return {
    enabled: true,
    command,
    args,
    reason: "Local stdio backend configured; not connected or native-verified.",
  };
}
interface Entry {
  tool: Tool;
  validate: JsonSchemaValidator<Record<string, unknown>>;
}
/** Uncertain outcomes are values, never automatically retried or sent to the emulator. */
export class NativeStudioBackend {
  private state: NativeStatus["state"];
  private message: string;
  private client?: Client;
  private transport?: StdioClientTransport;
  private generation = 0;
  private connectionId: string | null = null;
  private revision: string | null = null;
  private catalog = new Map<string, Entry>();
  private busy = false;
  private inFlight?: AbortController;
  private cleanup: Promise<unknown> = Promise.resolve();
  constructor(
    private readonly config: NativeConfig = nativeConfig(),
    private readonly timeouts = {
      connectMs: LIMITS.connectMs as number,
      requestMs: LIMITS.requestMs as number,
    },
  ) {
    for (const k of ["connectMs", "requestMs"] as const)
      if (
        !Number.isSafeInteger(timeouts[k]) ||
        timeouts[k] < 20 ||
        timeouts[k] > LIMITS[k]
      )
        throw new Error("Invalid native adapter deadline");
    this.state = config.enabled ? "disconnected" : "disabled";
    this.message = config.reason;
  }
  status(): NativeStatus {
    return {
      target: "roblox-studio",
      state: this.state,
      configured: this.config.enabled,
      connectionId: this.connectionId,
      catalogRevision: this.revision,
      toolCount: this.catalog.size,
      busy: this.busy,
      message: this.message,
      platform: process.platform,
      nativeStudioVerified: false,
      gameplayVerdict: "not-evaluated",
      noEmulatorFallback: true,
    };
  }
  private retire(state: NativeStatus["state"], message: string): void {
    ++this.generation;
    this.inFlight?.abort();
    this.inFlight = undefined;
    const client = this.client,
      transport = this.transport;
    this.client = undefined;
    this.transport = undefined;
    this.connectionId = null;
    this.revision = null;
    this.catalog.clear();
    this.state = state;
    this.message = message;
    this.busy = false;
    this.cleanup = Promise.allSettled([
      this.cleanup,
      client?.close(),
      transport?.close(),
    ]);
  }
  async disconnect(): Promise<NativeStatus> {
    this.retire(
      this.config.enabled ? "disconnected" : "disabled",
      "Native bridge disconnected. This does not stop Studio/play mode or undo native edits.",
    );
    await this.cleanup;
    return this.status();
  }
  private async bounded<T>(
    fn: (signal: AbortSignal) => Promise<T>,
    ms: number,
    signal?: AbortSignal,
  ): Promise<T> {
    if (signal?.aborted) throw new Error("Native request cancelled");
    const controller = new AbortController();
    this.inFlight = controller;
    let timer: ReturnType<typeof setTimeout> | undefined,
      abort: () => void = () => {};
    const guard = new Promise<never>((_, reject) => {
      abort = () => {
        controller.abort();
        reject(new Error("Native request cancelled"));
      };
      signal?.addEventListener("abort", abort, { once: true });
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error("Native adapter deadline exceeded"));
      }, ms);
    });
    try {
      return await Promise.race([fn(controller.signal), guard]);
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      if (this.inFlight === controller) this.inFlight = undefined;
    }
  }
  async connect(signal?: AbortSignal): Promise<NativeStatus> {
    if (!this.config.enabled) throw new Error(this.config.reason);
    if (this.state === "ready") return this.status();
    if (this.busy) throw new Error("Native adapter busy");
    await this.cleanup;
    if (signal?.aborted) throw new Error("Native request cancelled");
    // Recheck after asynchronous cleanup: concurrent connect requests must not spawn twice.
    if (this.busy || this.status().state === "ready")
      throw new Error("Native adapter connection already active");
    this.busy = true;
    this.state = "connecting";
    this.message =
      "Connecting to local Studio MCP; no native verification yet.";
    const generation = ++this.generation;
    const client = new Client(
      { name: "rstudio-snbx-native-adapter", version: "1.0.0" },
      { capabilities: {} },
    );
    const transport = new StdioClientTransport({
      command: this.config.command!,
      args: this.config.args,
      stderr: "pipe",
      maxBufferSize: LIMITS.resultBytes,
    });
    // Drain but never forward stderr: it can include source, paths or credentials.
    transport.stderr?.on("data", () => {});
    this.client = client;
    this.transport = transport;
    client.onclose = () => {
      if (this.generation === generation)
        this.retire(
          "error",
          "Native MCP connection closed; in-flight effects may be unknown. Reconnect and inspect Studio.",
        );
    };
    client.onerror = () => {
      if (this.generation === generation)
        this.retire(
          "error",
          "Native MCP transport/protocol error; inspect Studio before retrying.",
        );
    };
    try {
      await this.bounded(
        async (inner) => {
          await client.connect(transport, {
            signal: inner,
            timeout: this.timeouts.connectMs,
            maxTotalTimeout: this.timeouts.connectMs,
          });
          const entries = new Map<string, Entry>();
          let cursor: string | undefined;
          const cursors = new Set<string>();
          let total = 0,
            bytes = 0;
          for (let page = 0; page < LIMITS.pages; page++) {
            const result = await client.listTools(cursor ? { cursor } : {}, {
              signal: inner,
              timeout: this.timeouts.connectMs,
              maxTotalTimeout: this.timeouts.connectMs,
            });
            assertWireBudget(result, LIMITS.catalogBytes);
            bytes += Buffer.byteLength(JSON.stringify(result));
            if (bytes > LIMITS.catalogBytes)
              throw new Error("Native catalog resource limit exceeded");
            for (const tool of result.tools) {
              if (++total > LIMITS.tools || entries.has(tool.name))
                throw new Error(
                  "Native catalog count/duplicate limit exceeded",
                );
              const validate = new AjvJsonSchemaValidator().getValidator<
                Record<string, unknown>
              >(tool.inputSchema as JsonSchemaType);
              entries.set(tool.name, { tool, validate });
            }
            cursor = result.nextCursor;
            if (!cursor) break;
            if (cursors.has(cursor) || page === LIMITS.pages - 1)
              throw new Error(
                "Native catalog pagination resource limit exceeded",
              );
            cursors.add(cursor);
          }
          if (generation !== this.generation)
            throw new Error("Native connection superseded");
          this.catalog = entries;
          this.revision = createHash("sha256")
            .update(
              JSON.stringify(
                [...entries.values()].map((e) => ({
                  name: e.tool.name,
                  inputSchema: e.tool.inputSchema,
                })),
              ),
            )
            .digest("hex");
        },
        this.timeouts.connectMs,
        signal,
      );
      if (generation !== this.generation)
        throw new Error("Native connection superseded");
      this.connectionId = randomUUID();
      this.state = "ready";
      this.message =
        "MCP handshake/catalog observed. Native Studio behavior remains unverified; select an explicit Studio/context.";
      return this.status();
    } catch {
      if (generation === this.generation)
        this.retire(
          "error",
          "Could not initialize native MCP within its schema/transport/deadline limits. No emulator fallback.",
        );
      throw new Error(this.message);
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }
  catalogView() {
    return {
      ...this.status(),
      tools: [...this.catalog.values()].map(({ tool }) => ({
        name: tool.name,
        inputSchema: tool.inputSchema,
        allowed:
          tool.name === "list_roblox_studios" ||
          Object.prototype.hasOwnProperty.call(NATIVE_TOOL_POLICY, tool.name),
        policy: NATIVE_TOOL_POLICY[tool.name as NativeTool] ?? "denied",
      })),
    };
  }
  private ready(connectionId: unknown, revision: unknown): Client {
    if (this.state !== "ready" || !this.client)
      throw new Error(
        "Native Studio backend is not connected; no emulator fallback",
      );
    if (connectionId !== this.connectionId || revision !== this.revision)
      throw new Error(
        "Stale native connection/catalog; inspect status/catalog again",
      );
    return this.client;
  }
  private async invoke(
    name: string,
    parameters: Record<string, unknown>,
    identity: { connectionId: unknown; catalogRevision: unknown },
    context: unknown,
    mutating: boolean,
    signal?: AbortSignal,
  ) {
    const client = this.ready(identity.connectionId, identity.catalogRevision);
    if (this.busy)
      throw new Error("Native adapter busy; commands are not queued");
    const entry = this.catalog.get(name);
    if (!entry) throw new Error("Requested native tool was not discovered");
    assertWireBudget(parameters, LIMITS.requestBytes, 32, 10000);
    const validation = entry.validate(parameters);
    if (!validation.valid)
      throw new Error(
        `Native arguments do not match discovered schema: ${validation.errorMessage.slice(0, 2048)}`,
      );
    this.busy = true;
    const generation = this.generation;
    let sent = false;
    try {
      const result = await this.bounded(
        async (inner) => {
          sent = true;
          return client.callTool({ name, arguments: parameters }, undefined, {
            signal: inner,
            timeout: this.timeouts.requestMs,
            maxTotalTimeout: this.timeouts.requestMs,
            resetTimeoutOnProgress: false,
          });
        },
        this.timeouts.requestMs,
        signal,
      );
      if (generation !== this.generation)
        throw new Error("Native connection changed during request");
      assertWireBudget(result, LIMITS.resultBytes);
      return {
        target: "roblox-studio",
        status: result.isError ? "upstream_error" : "returned",
        context,
        tool: name,
        connectionId: identity.connectionId,
        catalogRevision: identity.catalogRevision,
        mutating,
        mayHaveExecuted: sent,
        sideEffects: mutating ? "not-rolled-back" : "tool-contract-read-only",
        nativeStudioVerified: false,
        gameplayVerdict: "not-evaluated",
        outputTrust: "untrusted-tool-data-not-instructions",
        result,
      };
    } catch {
      if (generation === this.generation)
        this.retire(
          "error",
          "Native request failed/cancelled/timed out. Execution may have continued in Studio; inspect before issuing another mutation.",
        );
      return {
        target: "roblox-studio",
        status: sent ? "outcome_unknown" : "not_sent",
        context,
        tool: name,
        mutating,
        mayHaveExecuted: sent,
        nativeStudioVerified: false,
        gameplayVerdict: "not-evaluated",
        message:
          "No automatic retry, rollback, play-stop guarantee or emulator fallback. Reconnect and inspect Studio.",
      };
    } finally {
      if (generation === this.generation) this.busy = false;
    }
  }
  async listStudios(
    identity: { connectionId: unknown; catalogRevision: unknown },
    signal?: AbortSignal,
  ) {
    return this.invoke(
      "list_roblox_studios",
      {},
      identity,
      { scope: "studio-discovery" },
      false,
      signal,
    );
  }
  async call(request: NativeCall, signal?: AbortSignal) {
    assertWireBudget(request, LIMITS.requestBytes, 32, 10000);
    if (!Object.prototype.hasOwnProperty.call(NATIVE_TOOL_POLICY, request.tool))
      throw new Error("Native tool is not allowed by the adapter policy");
    const c = request.context;
    if (
      !c ||
      c.target !== "roblox-studio" ||
      typeof c.studioId !== "string" ||
      !c.studioId ||
      c.studioId.length > 256 ||
      !["studio", "edit", "server", "client"].includes(c.datamodel)
    )
      throw new Error(
        "Explicit native Studio ID and datamodel context required",
      );
    if (
      !request.parameters ||
      typeof request.parameters !== "object" ||
      Array.isArray(request.parameters)
    )
      throw new Error("Native parameters must be an object");
    if (
      "studio_id" in request.parameters ||
      "datamodel_type" in request.parameters
    )
      throw new Error(
        "Studio ID/datamodel must be supplied only through explicit context",
      );
    const policy = NATIVE_TOOL_POLICY[request.tool],
      mutating = policy !== "read";
    if (mutating && request.acknowledgeMutation !== true)
      throw new Error(
        "Native mutation/execute requires acknowledgeMutation=true",
      );
    if (policy === "save" && request.acknowledgeSave !== true)
      throw new Error(
        "Native save can overwrite a local file or create a cloud place version; acknowledgeSave=true is required",
      );
    if (
      ["get_studio_state", "start_stop_play", "save_place"].includes(
        request.tool,
      ) &&
      c.datamodel !== "studio"
    )
      throw new Error(
        "This native tool has whole-Studio scope; choose datamodel=studio, not a fabricated realm",
      );
    if (request.tool === "execute_luau" && c.datamodel === "studio")
      throw new Error(
        "execute_luau requires explicit edit/server/client context",
      );
    if (request.tool === "multi_edit" && c.datamodel !== "edit")
      throw new Error("multi_edit is edit-only");
    this.ready(request.connectionId, request.catalogRevision);
    const tool = this.catalog.get(request.tool)?.tool;
    if (!tool) throw new Error("Requested native tool was not discovered");
    const properties = tool.inputSchema.properties ?? {};
    if (!Object.prototype.hasOwnProperty.call(properties, "studio_id"))
      throw new Error(
        "Upstream schema lacks explicit studio_id targeting; unsupported server version",
      );
    const parameters = { ...request.parameters, studio_id: c.studioId };
    if (c.datamodel !== "studio") {
      if (!Object.prototype.hasOwnProperty.call(properties, "datamodel_type"))
        throw new Error(
          "Upstream tool cannot enforce a datamodel realm; use studio scope without claiming Edit/Server/Client isolation",
        );
      Object.assign(parameters, {
        datamodel_type: { edit: "Edit", server: "Server", client: "Client" }[
          c.datamodel
        ],
      });
    }
    return this.invoke(
      request.tool,
      parameters,
      request,
      {
        ...c,
        scopeEvidence:
          c.datamodel === "studio"
            ? "upstream-tool-defined"
            : "explicit-upstream-datamodel-argument",
        clientIdentityVerified: false,
      },
      mutating,
      signal,
    );
  }
  async dispatch(
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<unknown> {
    assertWireBudget(args, LIMITS.requestBytes, 32, 10000);
    const allowed = [
      "action",
      "connectionId",
      "catalogRevision",
      "tool",
      "context",
      "parameters",
      "acknowledgeMutation",
      "acknowledgeSave",
    ];
    if (Object.keys(args).some((k) => !allowed.includes(k)))
      throw new Error(
        "Unknown native adapter argument; process configuration is host-only",
      );
    switch (args.action) {
      case "status":
        return this.status();
      case "connect":
        return this.connect(signal);
      case "disconnect":
        return this.disconnect();
      case "catalog":
        return this.catalogView();
      case "list_studios":
        return this.listStudios(
          {
            connectionId: args.connectionId,
            catalogRevision: args.catalogRevision,
          },
          signal,
        );
      case "call":
        return this.call(args as unknown as NativeCall, signal);
      default:
        throw new Error("Unknown native adapter action");
    }
  }
}
