/** Pinned API static analysis is not a gameplay verdict or native Studio verification. */
export interface LuauDiagnostic {
  file?: string;
  scriptId?: string;
  line: number;
  column: number;
  severity: "error" | "warning";
  code: string;
  message: string;
}
export interface LuauAnalysis {
  status:
    | "pass"
    | "fail"
    | "unavailable"
    | "infrastructure_error"
    | "cancelled"
    | "unsupported";
  sourceHash: string;
  engine: string;
  scope: "luau-language-only" | "roblox-api";
  robloxApiTypes: "unverified" | "pinned";
  definitionsCommit?: string;
  contextHash?: string;
  contextStatus?: "not-provided" | "bounded-snapshot";
  diagnostics: LuauDiagnostic[];
  message?: string;
}
