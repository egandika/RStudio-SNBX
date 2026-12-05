import assert from "node:assert/strict";
import { access, mkdtemp, writeFile, rm } from "node:fs/promises";
import { resolve, join } from "node:path";
import { tmpdir } from "node:os";
import { analyzeLuau, parseLuauDiagnostics } from "../server/luauAnalysis";

assert.deepEqual(
  parseLuauDiagnostics("./source.luau(2,4): TypeError: mismatch"),
  [
    {
      line: 2,
      column: 4,
      severity: "error",
      code: "TypeError",
      message: "mismatch",
    },
  ],
);
assert.throws(() => parseLuauDiagnostics("unexpected output"));
assert.equal(
  parseLuauDiagnostics(
    "./source.luau(1,1): TypeError: mismatch\n  more context",
  )[0].message,
  "mismatch\n  more context",
);
assert.equal(
  parseLuauDiagnostics("./source.luau(1,9): TypeError: x", '"😀" x')[0].column,
  7,
);
await assert.rejects(analyzeLuau(5));
await assert.rejects(analyzeLuau("a".repeat(262145)));
await assert.rejects(analyzeLuau("\0"));
assert.equal(
  (
    await analyzeLuau("print(1)", {
      binary: resolve(".tools/missing-analyzer"),
    })
  ).status,
  "unavailable",
);
const aborted = new AbortController();
aborted.abort();
assert.equal(
  (await analyzeLuau("", { signal: aborted.signal })).status,
  "cancelled",
);
const directory = await mkdtemp(join(tmpdir(), "sbox-analyzer-test-"));
try {
  const fake = join(directory, "bad-analyzer");
  await writeFile(fake, "#!/bin/sh\necho unexpected-output\n", { mode: 0o700 });
  assert.equal(
    (await analyzeLuau("", { binary: fake })).status,
    "infrastructure_error",
  );
  const hanging = join(directory, "hanging-analyzer");
  // A single exec'ed process: cancellation must not leave a shell child behind.
  await writeFile(hanging, "#!/bin/sh\nexec sleep 30\n", { mode: 0o700 });
  const cancel = new AbortController();
  const pending = analyzeLuau("", { binary: hanging, signal: cancel.signal });
  setTimeout(() => cancel.abort(), 30);
  assert.equal((await pending).status, "cancelled");
  const group = new AbortController();
  const first = analyzeLuau("", { binary: hanging, signal: group.signal });
  const second = analyzeLuau("", { binary: hanging, signal: group.signal });
  const busy = await analyzeLuau("", { binary: hanging });
  assert.equal(busy.status, "infrastructure_error");
  assert.match(busy.message!, /busy/);
  group.abort();
  await Promise.all([first, second]);
  const flood = join(directory, "flood-analyzer");
  await writeFile(flood, "#!/bin/sh\nexec yes output-flood\n", { mode: 0o700 });
  const flooded = await analyzeLuau("", { binary: flood });
  assert.equal(flooded.status, "infrastructure_error");
  assert.match(flooded.message!, /output limit/);
} finally {
  await rm(directory, { recursive: true, force: true });
}
const binary =
  process.env.SBOX_LUAU_ANALYZER ?? resolve(".tools/luau-0.748/luau-analyze");
let installed = true;
try {
  await access(binary);
} catch {
  installed = false;
}
if (!installed && process.env.SBOX_REQUIRE_LUAU === "1")
  throw new Error("Required native Luau analyzer is missing");
if (!installed)
  console.log(
    "SKIP native Luau integration: run npm run setup:luau; optional infrastructure tests passed.",
  );
else {
  const invalid = await analyzeLuau(
    '--!strict\nlocal x: number = "bad"\nprint(x)',
  );
  assert.equal(invalid.status, "fail", JSON.stringify(invalid));
  assert.ok(
    invalid.diagnostics.some((d) => d.line === 2 && d.code === "TypeError"),
  );
  const syntax = await analyzeLuau("local =");
  assert.equal(syntax.status, "fail", JSON.stringify(syntax));
  assert.ok(syntax.diagnostics.some((d) => d.code === "SyntaxError"));
  const valid = await analyzeLuau(
    "--!strict\nexport type Box<T> = {value: T}\nlocal function identity<T>(x: T): T return x end\nlocal n: number = identity(2)\nlocal message = `value {n}`\nprint(message)",
  );
  assert.equal(valid.status, "pass", JSON.stringify(valid));
  assert.equal(valid.robloxApiTypes, "pinned");
  assert.equal(valid.scope, "roblox-api");
  assert.notEqual(valid.sourceHash, invalid.sourceHash);
  const noExecution = await analyzeLuau(
    'error("must never execute during compilation")',
  );
  assert.equal(noExecution.status, "pass", JSON.stringify(noExecution));
  const typo = await analyzeLuau("--!strict\nprint(DefinitelyUnknownGlobal)");
  assert.ok(
    typo.diagnostics.some((d) => d.message.includes("DefinitelyUnknownGlobal")),
  );
  const globals = await analyzeLuau(
    'local p = Instance.new("Part")\np.Parent = workspace\nprint(game, script, Enum, task, p)',
  );
  assert.equal(globals.status, "pass", JSON.stringify(globals));
  // Single-source resolver cannot follow require paths into the host filesystem.
  const escaped = await analyzeLuau(
    '--!strict\nlocal x=require("../../etc/passwd")\nprint(x)',
  );
  assert.equal(escaped.status, "unsupported", JSON.stringify(escaped));
  console.log(
    "Native Luau analysis tests passed: strict types, syntax, generics/interpolation, original locations/hash, globals, isolated require.",
  );
}
console.log(
  "Luau analysis service tests passed: limits, cancellation, missing binary and malformed output fail closed.",
);
