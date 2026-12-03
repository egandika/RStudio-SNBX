/** Shared JSON wire protocol: no Node/browser-only dependencies here. */
export const TOOL_NAMES = [
  "sbox_get_tree",
  "sbox_upsert_instance",
  "sbox_upsert_script",
  "sbox_playtest_control",
  "sbox_bot_action",
  "sbox_read_console",
  "sbox_export_rbxlx",
] as const;
export type AgentTool = (typeof TOOL_NAMES)[number];
export interface AgentRequest {
  type: "command";
  id: string;
  tool: AgentTool;
  args: Record<string, unknown>;
}
export interface AgentReply {
  type: "result";
  id: string;
  result?: unknown;
  error?: string;
}
const object = (
  properties: Record<string, unknown>,
  required: string[] = [],
) => ({
  type: "object" as const,
  properties,
  required,
  additionalProperties: false,
});
const vector = {
  type: "array",
  items: { type: "number" },
  minItems: 3,
  maxItems: 3,
};
const browserId = {
  type: "string",
  description:
    "Browser id from GET /api/agent; required when several Studio tabs are connected.",
};
export const AGENT_TOOLS = TOOL_NAMES.map((name) => {
  const common = { browserId };
  const definitions: Record<
    AgentTool,
    { description: string; inputSchema: ReturnType<typeof object> }
  > = {
    sbox_get_tree: {
      description:
        "Inspect the active game hierarchy, typed properties, scripts, and paths. paths may be ambiguous; use unique names.",
      inputSchema: object(common),
    },
    sbox_upsert_instance: {
      description:
        "Create/update an editor Instance. Vectors are [x,y,z], Color is RGB 0..255; Rotation is degrees. Stop before editing.",
      inputSchema: object(
        {
          ...common,
          path: { type: "string" },
          className: { type: "string" },
          properties: { type: "object" },
        },
        ["path", "className"],
      ),
    },
    sbox_upsert_script: {
      description:
        "Create/update Script, LocalScript, or ModuleScript Source in Edit mode.",
      inputSchema: object(
        {
          ...common,
          path: { type: "string" },
          className: { enum: ["Script", "LocalScript", "ModuleScript"] },
          source: { type: "string" },
        },
        ["path", "className", "source"],
      ),
    },
    sbox_playtest_control: {
      description:
        "Start/stop isolated playtest. Stop cancels pending bot movement/waits.",
      inputSchema: object({ ...common, action: { enum: ["play", "stop"] } }, [
        "action",
      ]),
    },
    sbox_bot_action: {
      description:
        "Walk to XZ target and await arrival; jump, click a detector, or wait in simulation time. timeoutSeconds defaults to 20 (max 90). move_to ignores height.",
      inputSchema: object(
        {
          ...common,
          type: { enum: ["move_to", "jump", "click", "wait"] },
          position: vector,
          targetPath: { type: "string" },
          seconds: { type: "number", minimum: 0, maximum: 60 },
          timeoutSeconds: { type: "number", minimum: 0.1, maximum: 90 },
        },
        ["type"],
      ),
    },
    sbox_read_console: {
      description:
        "Read playtest print/warn/error plus Studio system output, character position, and leaderstats.",
      inputSchema: object(common),
    },
    sbox_export_rbxlx: {
      description:
        "Export editor by default (or runtime) to local exports/*.rbxlx; optionally include a Rojo JSON file bundle. Returns the saved absolute path.",
      inputSchema: object({
        ...common,
        filename: { type: "string" },
        mode: { enum: ["editor", "runtime"] },
        includeRojo: { type: "boolean" },
        includeXml: {
          type: "boolean",
          description:
            "Also return the full XML string to the agent, alongside its saved path.",
        },
      }),
    },
  };
  return { name, ...definitions[name] };
});
export function isAgentTool(name: unknown): name is AgentTool {
  return (
    typeof name === "string" && (TOOL_NAMES as readonly string[]).includes(name)
  );
}
