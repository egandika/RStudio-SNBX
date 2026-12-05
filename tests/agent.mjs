import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { XMLParser, XMLValidator } from "fast-xml-parser";
const dir = await mkdtemp(resolve("node_modules/.agent-tests-"));
let controller;
try {
  for (const file of [
    "runtime/runtimeCapabilities",
    "runtime/datatypes",
    "runtime/instance",
    "runtime/gameTree",
    "runtime/luauPreprocessor",
    "runtime/mockRobloxApi",
    "runtime/luaEngine",
    "runtime/character",
    "runtime/playtest",
    "viewport/physics",
    "storage/serialization",
    "storage/rbxlxImport",
    "multiplayer/session",
    "multiplayer/broadcast",
    "exporter/toRbxlx",
    "exporter/rojoCompat",
    "bridge/agentTools",
  ]) {
    let source = await readFile(`src/${file}.ts`, "utf8");
    source = source.replace(
      /import wasmUrl from ['"]wasmoon\/dist\/glue\.wasm\?url['"];?/,
      `const wasmUrl=${JSON.stringify(resolve("node_modules/wasmoon/dist/glue.wasm"))};`,
    );
    const { outputText } = ts.transpileModule(source, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
      },
    });
    const path = join(dir, file + ".mjs");
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      outputText.replace(/from (["'])(\.[^"']+)\1/g, 'from "$2.mjs"'),
    );
  }
  const load = (p) => import(pathToFileURL(join(dir, p + ".mjs")));
  const { createDemoGameTree } = await load("runtime/gameTree");
  const { PlaytestController } = await load("runtime/playtest");
  const { AgentTools } = await load("bridge/agentTools");
  const { toRbxlx } = await load("exporter/toRbxlx");
  const { exportRojo } = await load("exporter/rojoCompat");
  const { Instance } = await load("runtime/instance");
  const tree = createDemoGameTree();
  controller = new PlaytestController(tree.game, { frameMilliseconds: 5 });
  const tools = new AgentTools({
    controller,
    getLogs: () => controller.logs,
    changed: () => {},
    play: () => controller.play(),
    stop: () => controller.stop(),
  });
  const call = (name, args = {}) => tools.execute(name, args);
  assert.equal(
    (await call("sbox_get_tree")).scripts[0].path,
    "ServerScriptService.CoinManager",
  );
  const discovery=await call("sbox_get_tree");
  assert.equal(discovery.capabilities.execution.safeForUntrustedCode,false);
  assert.equal(discovery.resources,null);
  await call("sbox_upsert_instance", {
    path: "Workspace.Sensor",
    className: "Part",
    properties: {
      Position: [10, 3, 0],
      Size: [2, 2, 2],
      Anchored: true,
      CanCollide: false,
      Color: [255, 0, 0],
    },
  });
  await assert.rejects(
    () =>
      call("sbox_upsert_instance", {
        path: "Workspace.Sensor",
        className: "Part",
        properties: { Anchored: false, Bad: 5 },
      }),
    /Unsupported/,
  );
  assert.equal(tree.workspace.FindFirstChild("Sensor").Anchored, true);
  await assert.rejects(
    () =>
      call("sbox_upsert_instance", {
        path: "Workspace.Invalid",
        className: "Part",
        properties: { Size: [-1, 2, 3] },
      }),
    /positive/,
  );
  assert.equal(tree.workspace.FindFirstChild("Invalid"), undefined);
  await call("sbox_upsert_script", {
    path: "ServerScriptService.QuoteTest",
    className: "Script",
    source: 'print("<tag> & marker ]]> end")',
  });
  await call("sbox_playtest_control", { action: "legacy_play" });
  await assert.rejects(
    () =>
      call("sbox_upsert_instance", {
        path: "Workspace.Blocked",
        className: "Part",
      }),
    /Stop/,
  );
  await call("sbox_bot_action", {
    type: "move_to",
    position: [0, 3, 10],
    timeoutSeconds: 5,
  });
  await call("sbox_bot_action", { type: "wait", seconds: 0.04 });
  const output = await call("sbox_read_console");
  assert.equal(output.leaderstats.Coins, 10);
  assert.ok(output.logs.some((l) => l.message.includes("collected KoinEmas")));
  assert.equal(controller.game.Workspace.FindFirstChild("KoinEmas"), undefined);
  assert.ok(
    tree.workspace.FindFirstChild("KoinEmas"),
    "editor snapshot untouched",
  );
  assert.ok(output.position[2] > 9.5);
  await assert.rejects(
    () =>
      call("sbox_bot_action", {
        type: "move_to",
        position: [1000, 3, 1000],
        timeoutSeconds: 0.1,
      }),
    /timed out/,
  );
  const button = Instance.new("Part", controller.game.Workspace);
  button.Name = "Button";
  button.Anchored = true;
  button.Position = controller.character.root.Position;
  const detector = Instance.new("ClickDetector", button);
  let click = false;
  detector.MouseClick.Connect(
    (p) => (click = p === controller.character.player),
  );
  await call("sbox_bot_action", {
    type: "click",
    targetPath: "Workspace.Button",
  });
  assert.equal(click, true);
  await call("sbox_bot_action", { type: "jump" });
  const abort = new AbortController();
  const waiting = tools.execute(
    "sbox_bot_action",
    { type: "wait", seconds: 5 },
    abort.signal,
  );
  abort.abort();
  await assert.rejects(waiting, /cancelled/);
  const stopped = call("sbox_bot_action", { type: "wait", seconds: 5 });
  await call("sbox_playtest_control", { action: "stop" });
  await assert.rejects(stopped, /stopped/);
  assert.ok(controller.game.Workspace.FindFirstChild("KoinEmas"));
  const lua = tree.serverScriptService.FindFirstChild("QuoteTest");
  const original = lua.Source;
  lua.Source = '-- contains ]]> & < >\nreturn "ok"';
  const xml = toRbxlx(tree.game,{allowLossy:true});
  assert.equal(XMLValidator.validate(xml), true);
  assert.ok(xml.includes("<![CDATA["));
  const parsed = new XMLParser({
    ignoreAttributes: false,
    parseTagValue: false,
    trimValues: false,
  }).parse(xml);
  const refs = [];
  let found = false;
  function visit(items) {
    for (const n of Array.isArray(items) ? items : [items]) {
      if (!n) continue;
      assert.ok(n["@_class"]);
      refs.push(n["@_referent"]);
      for (const p of [].concat(n.Properties?.ProtectedString ?? [])) {
        if (p["@_name"] === "Source" && p["#text"] === lua.Source) found = true;
      }
      visit(n.Item);
    }
  }
  visit(parsed.roblox.Item);
  assert.equal(new Set(refs).size, refs.length);
  assert.ok(found, "CDATA round-trip preserves special source");
  const local = Instance.new("LocalScript", tree.starterPlayerScripts);
  local.Name = "Client";
  const module = Instance.new("ModuleScript", tree.replicatedStorage);
  module.Name = "Shared";
  module.Source = "return 42";
  const rojo = exportRojo(tree.game,{allowLossy:true});
  assert.equal(
    rojo.files["src/StarterPlayer/StarterPlayerScripts/Client.client.luau"],
    local.Source,
  );
  assert.equal(rojo.files["src/ReplicatedStorage/Shared.luau"], "return 42");
  assert.ok(rojo.files["src/ServerScriptService/CoinManager.server.luau"]);
  await assert.rejects(call('sbox_export_rbxlx',{reportOnly:'true'}),/reportOnly must be a boolean/);
  const reportOnly=await call('sbox_export_rbxlx',{reportOnly:true,includeRojo:true});assert.equal(reportOnly.xml,undefined);assert.equal(reportOnly.rojoReport.lossless,false);
  const data = await call("sbox_export_rbxlx", { includeRojo: true,allowLossy:true });
  assert.ok(data.xml.includes("KoinEmas"));
  assert.ok(data.rojo.files["default.project.json"]);
  lua.Source = original;
  console.log(
    "Phase 5 engine tests passed: seven tools, default coin +10 via bot physics, editor restore, validation, cancellation, XML/CDATAs/referents, Rojo script naming.",
  );
} finally {
  controller?.dispose();
  await rm(dir, { recursive: true, force: true });
}
