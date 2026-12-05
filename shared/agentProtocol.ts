/** Shared JSON wire protocol: no Node/browser-only dependencies here. */
export const TOOL_NAMES = [
  "sbox_asset_audit",
  "sbox_edit_transaction",
  "sbox_debug_snapshot",
  "sbox_run_scenario",
  "sbox_native_studio",
  "sbox_analyze_script",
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
    sbox_analyze_script: {
      description:
        "Analyze original Luau source with the native language analyzer. Does not execute code; Pinned Roblox API types are checked; gameplay remains unverified. Optional bounded context resolves direct Instance-path requires. Works without a browser.",
      inputSchema: object({ source: { type: "string", maxLength: 262144 }, context: { type: "object", description: "Bounded {tree:{id,name,className,source?,children},scriptId} snapshot; max 128 nodes, depth 32." } }, [
        "source",
      ]),
    },
    sbox_get_tree: {
      description:
        "Inspect the legacy editor/live-Play hierarchy, typed properties, scripts, and paths. Interactive Worker mirror is returned by worker_status instead; no implicit target switch. Paths may be ambiguous; use unique names.",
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
        "play defaults to the authoritative terminable Worker (alias worker_play). legacy_play explicitly opts into cooperative main-thread execution for trusted projects only. probe runs a disposable snapshot in a dedicated terminable Worker and returns a final snapshot/logs, not a gameplay verdict. stop/cancel_probe cancel a probe. No main-thread fallback for probe. worker_play starts a streaming authoritative Worker; worker_status returns its mirror/logs; worker_stop terminates it. worker_command accepts input keys, move_to position, jump, or click id; movement result is acceptance, NOT arrival. Legacy sbox_bot_action still targets legacy Play.",
      inputSchema: object({ ...common, action: { enum: ["play", "legacy_play", "stop", "probe", "cancel_probe", "worker_play", "worker_stop", "worker_status", "worker_command"] }, durationMs:{type:"integer",minimum:0,maximum:5000}, deadlineMs:{type:"integer",minimum:50,maximum:15000}, command:{type:"object",description:"Worker command: {type:input,keys:[KeyW/KeyA/KeyS/KeyD]} | {type:move_to,position:[x,y,z]} | {type:jump} | {type:click,id:string}"} }, [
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
        "Read legacy Play print/warn/error plus Studio system output, character position, and leaderstats. For Interactive Worker logs/mirror use worker_status.",
      inputSchema: object(common),
    },
    sbox_asset_audit:{description:'Inspect bounded asset URI literal candidates in the emulator editor snapshot. No network fetch, permissions/existence verification, rendering, native Studio claim, or complete dynamic dependency graph. Returns normalized IDs, locations and explicit unsupported states.',inputSchema:object(common)},
    sbox_edit_transaction:{
      description:'Emulator editor only: status returns revision; preview validates 1..32 edits on a detached tree; commit requires planId, baseRevision and acknowledgeMutation. undo/redo are bounded, conflict-checked whole-editor swaps. No scripts execute. Stop all Play/Workers first. Not a native Studio transaction.',
      inputSchema:object({...common,action:{enum:['status','preview','commit','undo','redo','discard']},baseRevision:{type:'string'},planId:{type:'string'},acknowledgeMutation:{type:'boolean'},operations:{type:'array',minItems:1,maxItems:32,items:{type:'object',properties:{tool:{enum:['sbox_upsert_instance','sbox_upsert_script','delete']},args:{type:'object'}},required:['tool','args'],additionalProperties:false}}},['action']),
    },
    sbox_debug_snapshot:{
      description:'Read a bounded emulator diagnostic snapshot with source hashes and recent error traces. Requires explicit target. Does not pause scripts or inspect locals; no native Studio claim.',
      inputSchema:object({...common,target:{enum:['editor','legacy','interactive-worker']}},['target']),
    },
    sbox_run_scenario:{
      description:'Run/replay a bounded fixed-step emulator scenario in a disposable terminable Worker; no native fallback. Scenario version1: seed uint32, ticks0..600, ordered events at ticks (move_to/input/jump/click), and 1..128 assertions (exists/absent/property/attribute/position/no_errors/log_contains). Paths are arrays of child names excluding game. Returns assertion evidence and a replay artifact; matched replay is not native gameplay verification. cancel terminates the shared isolated probe/scenario.',
      inputSchema:object({...common,action:{enum:['run','replay','cancel']},scenario:{type:'object'},artifact:{type:'object'},deadlineMs:{type:'integer',minimum:50,maximum:15000}},['action']),
    },
    sbox_native_studio: {
      description: "Explicit native Roblox Studio backend; never the browser emulator. Start with status/connect/catalog/list_studios, then call using current connectionId/catalogRevision. Tool parameters are validated against the live upstream schema. Mutation/execute and save need explicit acknowledgements. Timeout is an unknown outcome, not rollback. Host-only opt-in required.",
      inputSchema: object({
        action:{enum:['status','connect','disconnect','catalog','list_studios','call']},
        connectionId:{type:'string'},catalogRevision:{type:'string'},tool:{type:'string'},
        context:object({target:{const:'roblox-studio'},studioId:{type:'string',minLength:1,maxLength:256},datamodel:{enum:['studio','edit','server','client']}},['target','studioId','datamodel']),
        parameters:{type:'object',additionalProperties:true},
        acknowledgeMutation:{type:'boolean'},acknowledgeSave:{type:'boolean'},
      },['action']),
    },
    sbox_export_rbxlx: {
      description:
        "Export editor by default (or runtime) to local exports/*.rbxlx; optionally include a Rojo JSON file bundle. Lossy conversion is refused unless allowLossy=true. Returns fidelity reports and a lossless project JSON backup alongside the saved path.",
      inputSchema: object({
        ...common,
        filename: { type: "string" },
        mode: { enum: ["editor", "runtime"] },
        includeRojo: { type: "boolean" },
        reportOnly:{type:"boolean",description:"Inspect fidelity reports without writing any export files."},
        allowLossy: {type:"boolean",description:"Explicitly acknowledge reported native/Rojo omissions or quantization; default false."},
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
