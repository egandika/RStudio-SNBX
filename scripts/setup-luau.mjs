import { isolateAnalyzer } from "./isolate-luau-analyzer.mjs";
// Explicit installation only: never downloads or builds during a tool request.
import { createHash } from "node:crypto";
import { mkdir, writeFile, rm, access } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
const version = "0.748";
const expected =
  "810b13d1480a7a2efa66fe356d7e551d2ba3548823a69a4df5a6597f2beb35e5";
if (process.platform === "win32")
  throw new Error(
    "Build in WSL, or configure SBOX_LUAU_ANALYZER to a trusted Windows luau-analyze executable.",
  );
const root = resolve(".tools");
await mkdir(root, { recursive: true });
const target = resolve(root, `luau-${version}`);
try {
  await access(target);
  console.log(
    `Reusing ${target}; remove that directory to reinstall from verified source.`,
  );
} catch {
  const response = await fetch(
    `https://codeload.github.com/luau-lang/luau/tar.gz/refs/tags/${version}`,
  );
  if (!response.ok) throw new Error(`Download failed: ${response.status}`);
  const archive = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(archive).digest("hex") !== expected)
    throw new Error("Luau source archive checksum mismatch");
  const file = resolve(root, "luau-source.tar.gz");
  await writeFile(file, archive);
  try {
    const result = spawnSync("tar", ["-xzf", file, "-C", root], {
      stdio: "inherit",
    });
    if (result.error || result.status !== 0)
      throw result.error ?? new Error("Source extraction failed");
  } finally {
    await rm(file, { force: true });
  }
}
await isolateAnalyzer(target);
const result = spawnSync(
  "make",
  ["config=release", "luau-analyze", "luau-compile", "-j2"],
  { cwd: target, stdio: "inherit" },
);
if (result.error || result.status !== 0)
  throw (
    result.error ??
    new Error("Luau build failed; install make and a C++17 compiler")
  );
console.log(
  `Luau ${version} analyzer/compiler ready. No game source has been executed.`,
);
