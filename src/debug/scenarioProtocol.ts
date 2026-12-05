import { assertWireBudget } from "../runtime/runtimeCapabilities";
export const SCENARIO_VERSION = "snbx-fixed-step-v2";
export interface ScenarioEvent {
  at: number;
  type: "move_to" | "jump" | "click" | "input";
  position?: number[];
  path?: string[];
  keys?: string[];
}
export interface ScenarioAssertion {
  at: number;
  kind:
    | "exists"
    | "absent"
    | "property"
    | "attribute"
    | "position"
    | "no_errors"
    | "log_contains";
  path?: string[];
  key?: string;
  expected?: string | number | boolean | null;
  position?: number[];
  tolerance?: number;
  text?: string;
}
export interface Scenario {
  version: 1;
  seed: number;
  ticks: number;
  events: ScenarioEvent[];
  assertions: ScenarioAssertion[];
}
export interface AssertionResult {
  index: number;
  at: number;
  passed: boolean;
  message: string;
}
export interface ScenarioReport {
  contract: typeof SCENARIO_VERSION;
  verdict: "passed" | "failed";
  ticksCompleted: number;
  assertions: AssertionResult[];
  actionErrors: { index: number; at: number; message: string }[];
  errorCount: number;
  resourceExhausted: boolean;
  replayGuarantee: "bounded-best-effort-not-native-determinism";
}
export const isPath = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.length <= 32 &&
  value.every(
    (k) =>
      typeof k === "string" &&
      k.length > 0 &&
      k.length <= 256 &&
      !["__proto__", "prototype", "constructor"].includes(k),
  );
const position = (v: unknown) =>
  Array.isArray(v) &&
  v.length === 3 &&
  v.every(
    (n) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1e6,
  );
export function validateScenario(value: unknown): asserts value is Scenario {
  assertWireBudget(value, 128 * 1024, 48, 10000);
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid scenario");
  const s = value as Scenario;
  if (
    Object.keys(s).some(
      (k) => !["version", "seed", "ticks", "events", "assertions"].includes(k),
    ) ||
    s.version !== 1 ||
    !Number.isSafeInteger(s.seed) ||
    s.seed < 0 ||
    s.seed > 0xffffffff ||
    !Number.isSafeInteger(s.ticks) ||
    s.ticks < 0 ||
    s.ticks > 600 ||
    !Array.isArray(s.events) ||
    s.events.length > 128 ||
    !Array.isArray(s.assertions) ||
    s.assertions.length < 1 ||
    s.assertions.length > 128
  )
    throw new Error(
      "Invalid scenario limits; require 1..128 assertions, <=128 events and 0..600 ticks",
    );
  let previous = -1;
  for (const event of s.events) {
    if (
      !event ||
      !Number.isSafeInteger(event.at) ||
      event.at < 0 ||
      event.at > s.ticks ||
      event.at < previous ||
      !["move_to", "jump", "click", "input"].includes(event.type)
    )
      throw new Error("Invalid or unsorted scenario event");
    previous = event.at;
    const allowed =
      event.type === "move_to"
        ? ["at", "type", "position"]
        : event.type === "click"
          ? ["at", "type", "path"]
          : event.type === "input"
            ? ["at", "type", "keys"]
            : ["at", "type"];
    if (
      Object.keys(event).some((k) => !allowed.includes(k)) ||
      (event.type === "move_to" && !position(event.position)) ||
      (event.type === "click" && !isPath(event.path)) ||
      (event.type === "input" &&
        (!Array.isArray(event.keys) ||
          event.keys.length > 4 ||
          event.keys.some(
            (k) => !["KeyW", "KeyA", "KeyS", "KeyD"].includes(k),
          )))
    )
      throw new Error("Invalid scenario event parameters");
  }
  for (const a of s.assertions) {
    if (
      !a ||
      !Number.isSafeInteger(a.at) ||
      a.at < 0 ||
      a.at > s.ticks ||
      ![
        "exists",
        "absent",
        "property",
        "attribute",
        "position",
        "no_errors",
        "log_contains",
      ].includes(a.kind)
    )
      throw new Error("Invalid assertion");
    const allowed = [
      "at",
      "kind",
      ...(["exists", "absent", "property", "attribute", "position"].includes(
        a.kind,
      )
        ? ["path"]
        : []),
      ...(["property", "attribute"].includes(a.kind)
        ? ["key", "expected"]
        : []),
      ...(a.kind === "position" ? ["position", "tolerance"] : []),
      ...(a.kind === "log_contains" ? ["text"] : []),
    ];
    if (Object.keys(a).some((k) => !allowed.includes(k)))
      throw new Error("Unknown assertion argument");
    if (
      ["exists", "absent", "property", "attribute", "position"].includes(
        a.kind,
      ) &&
      !isPath(a.path)
    )
      throw new Error("Invalid assertion path");
    if (
      ["property", "attribute"].includes(a.kind) &&
      (typeof a.key !== "string" ||
        !a.key.length ||
        a.key.length > 256 ||
        ["__proto__", "constructor", "prototype", "Parent", "Source"].includes(
          a.key,
        ) ||
        !(
          a.expected === null ||
          ["string", "boolean", "number"].includes(typeof a.expected)
        ) ||
        (typeof a.expected === "number" && !Number.isFinite(a.expected)))
    )
      throw new Error(
        "Assertions require a safe key and a finite scalar expected value",
      );
    if (
      a.kind === "position" &&
      (!position(a.position) ||
        typeof a.tolerance !== "number" ||
        !Number.isFinite(a.tolerance) ||
        a.tolerance < 0 ||
        a.tolerance > 1000)
    )
      throw new Error("Invalid position assertion");
    if (
      a.kind === "log_contains" &&
      (typeof a.text !== "string" || !a.text.length || a.text.length > 1024)
    )
      throw new Error("Invalid log assertion");
  }
}
export function validateScenarioReport(
  value: unknown,
  scenario: Scenario,
): asserts value is ScenarioReport {
  if (!value || typeof value !== "object")
    throw new Error("Missing scenario report");
  const r = value as ScenarioReport;
  if (
    r.contract !== SCENARIO_VERSION ||
    typeof r.resourceExhausted !== "boolean" ||
    !["passed", "failed"].includes(r.verdict) ||
    r.replayGuarantee !== "bounded-best-effort-not-native-determinism" ||
    r.ticksCompleted !== scenario.ticks ||
    !Number.isSafeInteger(r.errorCount) ||
    r.errorCount < 0 ||
    !Array.isArray(r.assertions) ||
    r.assertions.length !== scenario.assertions.length ||
    !Array.isArray(r.actionErrors) ||
    r.actionErrors.length > scenario.events.length
  )
    throw new Error("Invalid scenario report");
  const indices = new Set<number>();
  for (const a of r.assertions) {
    if (
      !a ||
      !Number.isSafeInteger(a.index) ||
      a.index < 0 ||
      a.index >= scenario.assertions.length ||
      indices.has(a.index) ||
      a.at !== scenario.assertions[a.index].at ||
      typeof a.passed !== "boolean" ||
      typeof a.message !== "string" ||
      a.message.length > 512
    )
      throw new Error("Invalid scenario assertion evidence");
    indices.add(a.index);
  }
  for (const e of r.actionErrors)
    if (
      !e ||
      !Number.isSafeInteger(e.index) ||
      e.index < 0 ||
      e.index >= scenario.events.length ||
      e.at !== scenario.events[e.index].at ||
      typeof e.message !== "string" ||
      e.message.length > 512
    )
      throw new Error("Invalid scenario action evidence");
  if (
    (r.verdict === "passed") !==
    (!r.resourceExhausted &&
      r.errorCount === 0 &&
      r.actionErrors.length === 0 &&
      r.assertions.every((a) => a.passed))
  )
    throw new Error("Inconsistent scenario verdict");
}
