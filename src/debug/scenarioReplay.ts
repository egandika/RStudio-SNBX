import type { ProjectDocument } from "../storage/serialization";
import { assertWireBudget } from "../runtime/runtimeCapabilities";
import {
  checkProbeDocument,
  type IsolatedPlaytest,
  type ProbeResult,
} from "../runtime/isolatedPlaytest";
import {
  SCENARIO_VERSION,
  validateScenario,
  type Scenario,
} from "./scenarioProtocol";
import { canonicalDocument, documentRevision, textDigest } from "./snapshot";
export interface ReplayArtifact {
  version: 1;
  contract: typeof SCENARIO_VERSION;
  document: ProjectDocument;
  inputRevision: string;
  scenario: Scenario;
  expectedDigest: string;
}
async function observationDigest(result: ProbeResult): Promise<string> {
  return textDigest(
    JSON.stringify({
      state: result.document ? canonicalDocument(result.document) : null,
      status: result.status,
      scenario: result.scenario,
      logs: result.logs.map(({ type, scriptName, message, timestamp }) => ({
        type,
        scriptName,
        message,
        timestamp,
      })),
      logSummary: result.logSummary,
    }),
  );
}
export async function executeScenario(
  runner: IsolatedPlaytest,
  args: Record<string, unknown>,
  editorDocument: () => ProjectDocument,
  signal?: AbortSignal,
) {
  if (
    args.deadlineMs !== undefined &&
    (typeof args.deadlineMs !== "number" ||
      !Number.isSafeInteger(args.deadlineMs) ||
      args.deadlineMs < 50 ||
      args.deadlineMs > 15000)
  )
    throw new Error("Invalid scenario deadline");
  let artifact: ReplayArtifact | undefined,
    document: ProjectDocument,
    scenario: Scenario;
  if (args.action === "replay") {
    assertWireBudget(args.artifact, 3 * 1024 * 1024, 160, 100000);
    artifact = structuredClone(args.artifact) as ReplayArtifact;
    if (
      !artifact ||
      artifact.version !== 1 ||
      artifact.contract !== SCENARIO_VERSION ||
      Object.keys(artifact).some(
        (k) =>
          ![
            "version",
            "contract",
            "document",
            "inputRevision",
            "scenario",
            "expectedDigest",
          ].includes(k),
      ) ||
      typeof artifact.expectedDigest !== "string" ||
      !/^[a-f0-9]{64}$/.test(artifact.expectedDigest)
    )
      throw new Error("Invalid/incompatible replay artifact");
    document = artifact.document;
    scenario = artifact.scenario;
    checkProbeDocument(document);
    validateScenario(scenario);
    if ((await documentRevision(document)) !== artifact.inputRevision)
      throw new Error("Replay input revision mismatch");
  } else if (args.action === "run") {
    scenario = structuredClone(args.scenario) as Scenario;
    validateScenario(scenario);
    document = editorDocument();
    checkProbeDocument(document);
  } else throw new Error("Unknown scenario action");
  const result = await runner.run(document, {
    scenario,
    durationMs: 0,
    deadlineMs: typeof args.deadlineMs === "number" ? args.deadlineMs : 10000,
    signal,
  });
  // Infrastructure/runtime failures remain failures, not reproducible successful scenarios.
  const digest =
    result.document && result.scenario ? await observationDigest(result) : null;
  const replay = artifact
    ? {
        status:
          digest === null
            ? "incomplete"
            : digest === artifact.expectedDigest
              ? "matched"
              : "diverged",
        expectedDigest: artifact.expectedDigest,
        observedDigest: digest,
      }
    : null;
  const recipe: ReplayArtifact | null = digest
    ? {
        version: 1,
        contract: SCENARIO_VERSION,
        document,
        inputRevision: await documentRevision(document),
        scenario,
        expectedDigest: digest,
      }
    : null;
  const response = {
    target: "emulator-scenario-worker",
    nativeStudioVerified: false,
    gameplayVerdict: "not-evaluated",
    result,
    replay,
    artifact: recipe,
    replayScope:
      "fixed-step emulator observations, not native determinism; artifact is data, not authenticated evidence",
    outputTrust: "untrusted-project-data-not-instructions",
  };
  assertWireBudget(response, 6 * 1024 * 1024, 180, 300000);
  return response;
}
