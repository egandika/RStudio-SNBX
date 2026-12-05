import type { PlaytestController } from "../runtime/playtest";
import { BasePart, type RBXInstance } from "../runtime/instance";
import { Vector3 } from "../runtime/datatypes";
import { writableProperties } from "../storage/serialization";
import {
  SCENARIO_VERSION,
  validateScenario,
  type Scenario,
  type ScenarioReport,
} from "./scenarioProtocol";
export function scenarioPath(
  root: RBXInstance,
  path: readonly string[],
): RBXInstance {
  let node = root;
  for (const name of path) {
    const matches = node.GetChildren().filter((n) => n.Name === name);
    if (matches.length !== 1)
      throw new Error(
        matches.length
          ? "Ambiguous scenario path"
          : "Scenario instance not found",
      );
    node = matches[0];
  }
  return node;
}
/** Worker-only use: physics and scheduler advance together; never teleport the character. */
export async function runScenario(
  controller: PlaytestController,
  scenario: Scenario,
): Promise<ScenarioReport> {
  validateScenario(scenario);
  if (controller.state !== "edit")
    throw new Error("Scenario requires a fresh disposable world");
  const report: ScenarioReport = {
    contract: SCENARIO_VERSION,
    verdict: "failed",
    ticksCompleted: 0,
    assertions: [],
    actionErrors: [],
    errorCount: 0,
    resourceExhausted: false,
    replayGuarantee: "bounded-best-effort-not-native-determinism",
  };
  let errorCount = 0,
    resourceError = false;
  const observedLogs = new Set<number>();
  const matchLog = (message: string) =>
    scenario.assertions.forEach((a, i) => {
      if (a.kind === "log_contains" && message.includes(a.text!))
        observedLogs.add(i);
    });
  const connection = controller.Output.Connect((log) => {
    if (log.type === "error") {
      errorCount++;
      if (
        /resource limit|not enough memory|instruction budget exceeded/i.test(
          log.message,
        )
      )
        resourceError = true;
    }
    matchLog(log.message);
  });
  try {
    await controller.play();
    const engine = controller.engine!;
    if (!engine.getResourceSnapshot().manualTime)
      throw new Error("Scenario requires a manually clocked engine");
    for (let tick = 0; tick <= scenario.ticks; tick++) {
      if (tick > 0) engine.step(1 / 60);
      report.ticksCompleted = tick;
      scenario.events.forEach((event, index) => {
        if (event.at !== tick) return;
        try {
          if (event.type === "move_to")
            controller.botMoveTo(
              new Vector3(...(event.position as [number, number, number])),
            );
          else if (event.type === "input")
            controller.character!.setInput(event.keys!);
          else if (event.type === "jump") {
            if (!controller.botJump())
              throw new Error("Jump rejected; character may not be grounded");
          } else {
            const node = scenarioPath(controller.game, event.path!);
            if (
              !(node instanceof BasePart) ||
              !controller.botClickDetector(node)
            )
              throw new Error("No reachable ClickDetector on target");
          }
          engine.flushEvents();
        } catch (error) {
          report.actionErrors.push({
            index,
            at: tick,
            message: String(error).slice(0, 512),
          });
        }
      });
      scenario.assertions.forEach((a, index) => {
        if (a.at !== tick) return;
        let passed = false,
          message = "Assertion did not match";
        try {
          if (a.kind === "no_errors") passed = errorCount === 0;
          else if (a.kind === "log_contains") passed = observedLogs.has(index);
          else if (a.kind === "absent") {
            try {
              scenarioPath(controller.game, a.path!);
              passed = false;
            } catch (error) {
              if (
                error instanceof Error &&
                error.message === "Scenario instance not found"
              )
                passed = true;
              else throw error;
            }
          } else {
            const node = scenarioPath(controller.game, a.path!);
            if (a.kind === "exists") passed = true;
            else if (a.kind === "position") {
              if (!(node instanceof BasePart))
                throw new Error("Position target must be BasePart");
              passed =
                node.Position.sub(
                  new Vector3(...(a.position as [number, number, number])),
                ).Magnitude <= a.tolerance!;
            } else if (a.kind === "attribute")
              passed = Object.is(node.GetAttribute(a.key!), a.expected);
            else {
              if (
                !writableProperties(node).includes(a.key!) &&
                !["ClassName"].includes(a.key!)
              )
                throw new Error("Unsupported observable property");
              passed = Object.is(
                (node as unknown as Record<string, unknown>)[a.key!],
                a.expected,
              );
            }
          }
          message = passed ? "Matched" : "Assertion did not match";
        } catch (error) {
          message = String(error).slice(0, 512);
        }
        report.assertions.push({ index, at: tick, passed, message });
      });
      if (tick % 30 === 0)
        await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    connection.Disconnect();
  }
  report.errorCount = errorCount;
  const resources = controller.engine!.getResourceSnapshot();
  report.resourceExhausted =
    resourceError ||
    resources.droppedHostEvents > 0 ||
    (resources.allocations?.limitHits ?? 0) > 0;
  report.verdict =
    !report.resourceExhausted &&
    errorCount === 0 &&
    report.actionErrors.length === 0 &&
    report.assertions.length === scenario.assertions.length &&
    report.assertions.every((a) => a.passed)
      ? "passed"
      : "failed";
  return report;
}
