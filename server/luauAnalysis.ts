import { robloxDefinitions, specializeDefinitions, ROBLOX_DEFINITIONS } from "./robloxDefinitions";
import { prepareContext, type PreparedContext } from "./analysisContext";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { LuauAnalysis, LuauDiagnostic } from "../shared/luauDiagnostics";

export const LUAU_VERSION = "0.748";
const MAX_SOURCE_BYTES = 256 * 1024;
let active = 0;
export function parseLuauDiagnostics(
  output: string,
  source?: string,
  files?: PreparedContext["files"],
): LuauDiagnostic[] {
  const diagnostics: LuauDiagnostic[] = [];
  const lines = source?.split("\n");
  const lineBuffers = new Map<string, Buffer>();
  for (const line of output.split(/\r?\n/).filter(Boolean)) {
    const match = line.match(
      /^(?:\.\/)?(source\.luau|module_\d+\.luau)\((\d+),(\d+)\):\s*(.+?):\s*(.*)$/,
    );
    if (!match) {
      if ((/^\s/.test(line) || /^(?:but got|Expected (?:the |this )|this is because)/.test(line)) && diagnostics.length) {
        diagnostics[diagnostics.length - 1].message += `\n${line}`;
        continue;
      }
      throw new Error("Unrecognized analyzer output; refusing a false pass");
    }
    const code = match[4];
    const lineNumber = Number(match[2]);
    let column = Number(match[3]);
    const fileLines=files?.get(match[1])?.source.split("\n") ?? lines;
    if (fileLines) {
      let buffer = lineBuffers.get(`${match[1]}:${lineNumber}`);
      if (!buffer) {
        buffer = Buffer.from(fileLines[lineNumber - 1] ?? "", "utf8");
        lineBuffers.set(`${match[1]}:${lineNumber}`, buffer);
      }
      column = buffer.subarray(0, column - 1).toString("utf8").length + 1;
    }
    diagnostics.push({
      ...(files ? { file: match[1], scriptId: files.get(match[1])?.scriptId } : {}),
      line: lineNumber,
      column,
      code,
      severity:
        code === "SyntaxError" || code === "TypeError" ? "error" : "warning",
      message: match[5],
    });
  }
  return diagnostics;
}

function run(
  binary: string,
  args: string[],
  cwd: string,
  signal?: AbortSignal,
): Promise<{ code: number; output: string }> {
  return new Promise((resolveResult, reject) => {
    if (signal?.aborted) {
      reject(new Error("Analysis cancelled"));
      return;
    }
    const child = spawn(binary, args, {
      cwd,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "",
      bytes = 0,
      failure: Error | undefined;
    const stop = (error: Error) => {
      failure ??= error;
      child.kill("SIGKILL");
    };
    const abort = () => stop(new Error("Analysis cancelled"));
    const timer = setTimeout(
      () => stop(new Error("Analyzer exceeded 10 second deadline")),
      10_000,
    );
    signal?.addEventListener("abort", abort, { once: true });
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    };
    for (const stream of [child.stdout, child.stderr])
      stream.setEncoding("utf8").on("data", (chunk: string) => {
        bytes += Buffer.byteLength(chunk, "utf8");
        if (bytes > 512 * 1024)
          stop(new Error("Analyzer output limit exceeded"));
        else output += chunk;
      });
    child.on("error", (error) => {
      cleanup();
      reject(error);
    });
    child.on("close", (code) => {
      cleanup();
      if (failure) reject(failure);
      else if (code === null)
        reject(new Error("Analyzer terminated without an exit code"));
      else resolveResult({ code, output });
    });
    // Abort can arrive between the initial check and listener registration.
    if (signal?.aborted) abort();
  });
}

export async function analyzeLuau(
  source: unknown,
  options: {
    root?: string;
    signal?: AbortSignal;
    binary?: string;
    compiler?: string;
    context?: unknown;
  } = {},
): Promise<LuauAnalysis> {
  if (typeof source !== "string") throw new Error("source must be a string");
  if (Buffer.byteLength(source, "utf8") > MAX_SOURCE_BYTES)
    throw new Error("source exceeds 256 KiB limit");
  if (source.includes("\0"))
    throw new Error("source must not contain NUL bytes");
  let base: Omit<LuauAnalysis, "status"> = {
    sourceHash: createHash("sha256").update(source).digest("hex"),
    engine: `luau-analyze (setup target ${LUAU_VERSION}; executable version not independently attested)`,
    scope: "roblox-api" as const,
    robloxApiTypes: "unverified" as const,
    diagnostics: [] as LuauDiagnostic[],
  };
  if (options.signal?.aborted) return { ...base, status: "cancelled" };
  if (active >= 2)
    return {
      ...base,
      status: "infrastructure_error",
      message: "Analyzer busy; at most two concurrent analyses",
    };
  active++;
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), "sbox-luau-"));
    const prepared=prepareContext(options.context,source,await robloxDefinitions(options.root));
    for(const [file,data]of prepared.files)await writeFile(join(directory,file),data.source,"utf8");
    await writeFile(join(directory,"roblox.d.luau"),specializeDefinitions(prepared.definitions,[...prepared.files.values()].map(f=>f.source),prepared.serviceTypes),"utf8");
    await writeFile(join(directory,"sbox-context.tsv"),prepared.edges,"utf8");
    await writeFile(join(directory,".luaurc"),JSON.stringify({languageMode:"strict"}));
    base={...base,contextHash:prepared.hash,contextStatus:prepared.hash?"bounded-snapshot":"not-provided",definitionsCommit:ROBLOX_DEFINITIONS.commit};
    const binary =
      options.binary ??
      process.env.SBOX_LUAU_ANALYZER ??
      resolve(
        options.root ?? process.cwd(),
        `.tools/luau-${LUAU_VERSION}/luau-analyze`,
      );
    const result = await run(
      binary,
      ["--mode=strict", "source.luau"],
      directory,
      options.signal,
    );
    if(!result.output.split(/\r?\n/).includes("SBOX_API_V1"))throw new Error("Analyzer did not confirm API definitions loaded; rerun npm run setup:luau");
    base={...base,robloxApiTypes:"pinned"};
    const diagnostics = parseLuauDiagnostics(result.output.replace(/^SBOX_API_V1\r?\n/m,""), source,prepared.files);
    if (
      ![0, 1].includes(result.code) ||
      (result.code !== 0 && !diagnostics.some((d) => d.severity === "error"))
    )
      return {
        ...base,
        diagnostics,
        status: "infrastructure_error",
        message: `Unexpected analyzer exit ${result.code}`,
      };
    if (diagnostics.some((d) => d.severity === "error"))
      return { ...base, diagnostics, status: diagnostics.filter(d=>d.severity==="error").every(d=>/Unknown require|unsupported path/.test(d.message))?"unsupported":"fail" };
    const compiler =
      options.compiler ??
      process.env.SBOX_LUAU_COMPILER ??
      resolve(
        options.root ?? process.cwd(),
        `.tools/luau-${LUAU_VERSION}/luau-compile`,
      );
    const compiled = await run(
      compiler,
      ["--null", "source.luau"],
      directory,
      options.signal,
    );
    const compilerOutput = compiled.output
      .split(/\r?\n/)
      .filter(
        (line) =>
          line && !/^Compiled \d+ KLOC into \d+ KB bytecode \(.*\)$/.test(line),
      )
      .join("\n");
    const compileDiagnostics = parseLuauDiagnostics(compilerOutput, source,prepared.files);
    if (
      ![0, 1].includes(compiled.code) ||
      (compiled.code !== 0 &&
        !compileDiagnostics.some((d) => d.severity === "error"))
    )
      return {
        ...base,
        diagnostics,
        status: "infrastructure_error",
        message: `Unexpected compiler exit ${compiled.code}`,
      };
    return {
      ...base,
      diagnostics: [...diagnostics, ...compileDiagnostics],
      status: compileDiagnostics.some((d) => d.severity === "error")
        ? "fail"
        : "pass",
    };
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
    return {
      ...base,
      status: (error as NodeJS.ErrnoException).code === "SBOX_UNSUPPORTED" ? "unsupported" : options.signal?.aborted
        ? "cancelled"
        : missing
          ? "unavailable"
          : "infrastructure_error",
      message: missing
        ? "Luau analyzer/compiler not installed. Run npm run setup:luau or configure SBOX_LUAU_ANALYZER and SBOX_LUAU_COMPILER."
        : error instanceof Error
          ? error.message
          : String(error),
    };
  } finally {
    try {
      if (directory) await rm(directory, { recursive: true, force: true });
    } finally {
      active--;
    }
  }
}
