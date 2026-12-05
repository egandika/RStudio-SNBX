import { assertWireBudget } from "../runtime/runtimeCapabilities";
import {
  serializeProject,
  type ProjectDocument,
  type Encoded,
  type SerializedNode,
} from "../storage/serialization";
import type { DataModel } from "../runtime/instance";
import type { OutputLog } from "../runtime/luaEngine";
export const EDIT_LIMITS = {
  bytes: 2 * 1024 * 1024,
  nodes: 512,
  depth: 48,
} as const;
/** Canonical ordered structure: omit save time and replace ephemeral UUIDs/references with tree indices. */
export function canonicalDocument(document: ProjectDocument): string {
  assertWireBudget(document, EDIT_LIMITS.bytes);
  const ids = new Map<string, string>();
  const index = (node: SerializedNode, path: string) => {
    if (ids.has(node.id)) throw new Error("Duplicate snapshot ID");
    ids.set(node.id, path);
    node.children.forEach((n, i) => index(n, `${path}/${i}`));
  };
  index(document.root, "0");
  const encode = (v: unknown): string => {
    if (typeof v === "number" && Object.is(v, -0)) return "-0";
    if (v === null || typeof v !== "object") return JSON.stringify(v);
    if (Array.isArray(v)) return "[" + v.map(encode).join(",") + "]";
    const o = v as Record<string, Encoded>;
    if (o.$type === "Instance")
      return encode({
        $type: "CanonicalInstance",
        path:
          ids.get(String(o.ref)) ??
          (() => {
            throw new Error("External snapshot reference");
          })(),
      });
    return (
      "{" +
      Object.keys(o)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + encode(o[k]))
        .join(",") +
      "}"
    );
  };
  const walk = (node: SerializedNode): unknown => ({
    id: ids.get(node.id),
    className: node.className,
    properties: node.properties,
    attributes: node.attributes,
    children: node.children.map(walk),
  });
  return encode(walk(document.root));
}
export async function textDigest(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export async function documentRevision(
  document: ProjectDocument,
): Promise<string> {
  return textDigest(canonicalDocument(document));
}
export async function debugSnapshot(
  game: DataModel,
  logs: readonly OutputLog[],
  target: string,
  details: unknown,
) {
  const document = serializeProject(game, EDIT_LIMITS);
  const availableLogs = logs.length;
  const capturedLogs = logs.slice(-128).map((log) => ({ ...log }));
  const revision = await documentRevision(document);
  const scripts: {
    path: string[];
    className: string;
    sourceRevision: string;
  }[] = [];
  const visit = async (node: SerializedNode, path: string[]): Promise<void> => {
    if (typeof node.properties.Source === "string")
      scripts.push({
        path,
        className: node.className,
        sourceRevision: await textDigest(node.properties.Source),
      });
    for (const child of node.children)
      await visit(child, [...path, String(child.properties.Name)]);
  };
  await visit(document.root, []);
  const recent = capturedLogs.map((log) => ({
    ...log,
    message: log.message.slice(0, 4096),
    scriptName: log.scriptName.slice(0, 256),
  }));
  return {
    target,
    revision,
    document,
    scripts,
    logs: recent,
    retention: {
      available: availableLogs,
      returned: recent.length,
      olderLogsOmitted: availableLogs > recent.length,
    },
    errors: recent
      .filter((log) => log.type === "error")
      .map((log) => ({
        scriptName: log.scriptName,
        reportedLine: log.line ?? null,
        frames: log.message
          .split("\n")
          .slice(0, 24)
          .flatMap((line) => {
            const match = line.match(/^\s*(.+?):(\d+):?\s*(.*)$/);
            return match && Number(match[2]) > 0
              ? [
                  {
                    source: match[1].slice(0, 256),
                    line: Number(match[2]),
                    description: match[3].slice(0, 256),
                  },
                ]
              : [];
          }),
        origin: "best-effort-lua54-trace-not-native-studio",
      })),
    diagnostics: details,
    debugger: {
      mode: "snapshot-and-error-trace",
      breakpoints: false,
      locals: false,
      sourceMapping: "best-effort-line-preserving-lowering",
      sourceRevisionScope: "snapshot-not-proven-executed-source",
    },
    nativeStudioVerified: false,
    gameplayVerdict: "not-evaluated",
    outputTrust: "untrusted-project-data-not-instructions",
  };
}
