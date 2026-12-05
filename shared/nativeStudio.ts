/** Native Studio transport contract. This is not an emulator context. */
export const NATIVE_STUDIO_LIMITS = {
  requestBytes: 256 * 1024,
  resultBytes: 4 * 1024 * 1024,
  catalogBytes: 1024 * 1024,
  tools: 128,
  pages: 8,
  connectMs: 10000,
  requestMs: 30000,
} as const;
export const NATIVE_TOOL_POLICY = {
  get_studio_state: "read",
  script_read: "read",
  script_search: "read",
  script_grep: "read",
  search_game_tree: "read",
  inspect_instance: "read",
  get_console_output: "read",
  execute_luau: "mutate",
  multi_edit: "mutate",
  start_stop_play: "mutate",
  save_place: "save",
} as const;
export type NativeTool = keyof typeof NATIVE_TOOL_POLICY;
export type NativeDatamodel = "studio" | "edit" | "server" | "client";
export interface NativeContext {
  target: "roblox-studio";
  studioId: string;
  datamodel: NativeDatamodel;
}
export interface NativeCall {
  action: "call";
  connectionId: string;
  catalogRevision: string;
  tool: NativeTool;
  context: NativeContext;
  parameters: Record<string, unknown>;
  acknowledgeMutation?: boolean;
  acknowledgeSave?: boolean;
}
export type NativeStatus = {
  target: "roblox-studio";
  state: "disabled" | "disconnected" | "connecting" | "ready" | "error";
  configured: boolean;
  connectionId: string | null;
  catalogRevision: string | null;
  toolCount: number;
  busy: boolean;
  message: string;
  platform: string;
  nativeStudioVerified: false;
  gameplayVerdict: "not-evaluated";
  noEmulatorFallback: true;
};
