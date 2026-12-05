import assert from "node:assert/strict";
import "fake-indexeddb/auto";
import { mkdtemp, readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { resolve, join, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
const dir = await mkdtemp(resolve("node_modules/.studio-tests-"));
const sessions = [],
  engines = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
try {
  for (const file of [
    "runtime/runtimeCapabilities",
    "runtime/datatypes",
    "runtime/instance",
    "runtime/gameTree",
    "runtime/luauPreprocessor",
    "runtime/mockRobloxApi",
    "runtime/luaEngine",
    "storage/serialization",
    "storage/rbxlxImport",
    "storage/projectDb",
    "storage/rbxlx",
    "exporter/toRbxlx",
    "multiplayer/session",
    "multiplayer/broadcast",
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
  const { Vector3, CFrame, Color3, UDim2, Enum } =
    await load("runtime/datatypes");
  const { Instance } = await load("runtime/instance");
  const { createGameTree } = await load("runtime/gameTree");
  const { serializeProject, deserializeProject } = await load(
    "storage/serialization",
    "storage/rbxlxImport",
  );
  const { saveProjectToIDB, loadProjectFromIDB } =
    await load("storage/projectDb");
  const { exportRbxlx } = await load("storage/rbxlx");
  const { MultiplayerSession } = await load("multiplayer/broadcast");
  const { LuaEngine } = await load("runtime/luaEngine");
  const tree = createGameTree();
  const part = tree.baseplate;
  part.Name = 'Base & "plate"';
  part.CFrame = new CFrame(new Vector3(1, 2, 3), new Vector3(0.1, 0.2, 0.3));
  part.Color = Color3.fromRGB(20, 40, 60);
  part.Material = Enum.Material.Neon;
  part.Archivable = false;
  part.SetAttribute("layout", UDim2.new(0.5, 2, 0.7, 4));
  const model = Instance.new("Model", tree.workspace);
  part.Parent = model;
  model.PrimaryPart = part;
  const code = Instance.new("ModuleScript", tree.game.ReplicatedStorage);
  code.Source = 'local x: number = 5\nreturn "<&>"';
  const humanoid = Instance.new("Humanoid", model);
  humanoid.MaxHealth = 300;
  humanoid.Health = 250;
  const value = Instance.new("IntValue", model);
  value.Value = 40;
  const doc = serializeProject(tree.game);
  const malformed=JSON.parse(JSON.stringify(doc));malformed.root.properties.Name=123;
  assert.throws(()=>deserializeProject(malformed),/Invalid property type/);
  const restored = deserializeProject(JSON.parse(JSON.stringify(doc)));
  const restoredModel = restored.Workspace.FindFirstChildOfClass("Model");
  assert.equal(restoredModel.PrimaryPart.Id, part.Id);
  assert.equal(restoredModel.PrimaryPart, restoredModel.GetChildren()[0]);
  assert.equal(restoredModel.PrimaryPart.Archivable, false);
  assert.ok(restoredModel.PrimaryPart.CFrame instanceof CFrame);
  assert.ok(restoredModel.PrimaryPart.Color instanceof Color3);
  assert.equal(restoredModel.PrimaryPart.Material, Enum.Material.Neon);
  assert.ok(restoredModel.PrimaryPart.GetAttribute("layout") instanceof UDim2);
  assert.equal(restoredModel.FindFirstChildOfClass("Humanoid").Health, 250);
  assert.equal(
    restored.ReplicatedStorage.FindFirstChildOfClass("ModuleScript").Source,
    code.Source,
  );
  assert.throws(
    () => deserializeProject({ ...doc, version: 99 }),
    /Unsupported/,
  );
  assert.equal(await loadProjectFromIDB(), null);
  await saveProjectToIDB(tree.game);
  part.Name = "Changed after save";
  const loaded = await loadProjectFromIDB();
  assert.equal(
    loaded.Workspace.FindFirstChildOfClass("Model").PrimaryPart.Name,
    'Base & "plate"',
  );
  const xml = exportRbxlx(loaded,{allowLossy:true,includeNonArchivable:true});
  assert.ok(xml.includes('version="4"'));
  assert.ok(xml.includes("Base &amp; &quot;plate&quot;"));
  assert.ok(xml.includes("ProtectedString"));
  const make = (id, role) => {
    const root = createGameTree().game;
    const remote = Instance.new("RemoteEvent", root.ReplicatedStorage);
    remote.Name = "Shared";
    const player = Instance.new("Player", root.Players);
    player.Name = id;
    root.Players.LocalPlayer = player;
    const network = new MultiplayerSession(root, player, {
      id,
      name: id,
      userId: id === "server" ? 1 : id === "a" ? 2 : 3,
      role,
      room: "test-studio",
    });
    sessions.push(network);
    return { root, remote, player, network };
  };
  const server = make("server", "server"),
    a = make("a", "client"),
    b = make("b", "client");
  await wait(50);
  assert.equal(server.root.Players.GetPlayers().length, 3);
  let sender,
    received,
    serverCount = 0;
  server.remote.OnServerEvent.Connect((player, ...args) => {
    serverCount++;
    sender = player;
    received = args;
  });
  a.remote.FireServer(
    "hello",
    new Vector3(1, 2, 3),
    a.root.Workspace.FindFirstChild("Baseplate"),
    { nested: [true, 7] },
  );
  await wait(30);
  assert.equal(serverCount, 1);
  assert.equal(sender.Name, "a");
  assert.notEqual(sender, server.player);
  assert.equal(sender.GetAttribute("SessionId"), "a");
  assert.ok(received[1] instanceof Vector3);
  assert.equal(received[2], server.root.Workspace.FindFirstChild("Baseplate"));
  assert.deepEqual(received[3], { nested: [true, 7] });
  const ac = [],
    bc = [],
    sc = [];
  a.remote.OnClientEvent.Connect((...args) => ac.push(args));
  b.remote.OnClientEvent.Connect((...args) => bc.push(args));
  server.remote.OnClientEvent.Connect((...args) => sc.push(args));
  server.remote.FireClient(sender, "private");
  await wait(30);
  assert.deepEqual(ac, [["private"]]);
  assert.deepEqual(bc, []);
  assert.deepEqual(sc, []);
  server.remote.FireAllClients("all");
  await wait(30);
  assert.deepEqual(ac.at(-1), ["all"]);
  assert.deepEqual(bc, [["all"]]);
  assert.deepEqual(sc, [["all"]]);
  assert.throws(() => a.remote.FireAllClients("bad"), /Server/);
  const se = new LuaEngine({ game: server.root, frameMilliseconds: 5 }),
    ce = new LuaEngine({
      game: a.root,
      clientMode: true,
      frameMilliseconds: 5,
    });
  engines.push(se, ce);
  await se.execute(
    'game.ReplicatedStorage.Shared.OnServerEvent:Connect(function(player, message) print(player.Name, message); game.ReplicatedStorage.Shared:FireClient(player,"pong") end)',
    "ServerRemote",
  );
  await ce.execute(
    'assert(game:GetService("RunService"):IsClient()); game.ReplicatedStorage.Shared.OnClientEvent:Connect(function(message) print(message) end);game.ReplicatedStorage.Shared:FireServer("ping")',
    "ClientRemote",
  );
  await wait(100);
  assert.ok(se.logs.some((l) => l.message === "a\tping"));
  assert.ok(ce.logs.some((l) => l.message === "pong"));
  assert.equal(se.logs.filter((l) => l.type === "error").length, 0);
  assert.equal(ce.logs.filter((l) => l.type === "error").length, 0);
  await se.execute(
    'game.ReplicatedStorage.Shared.OnServerEvent:Connect(function(player, value) if type(value)=="table" then game.ReplicatedStorage.Shared:FireClient(player,value) end end)',
    "TableEcho",
  );
  await ce.execute(
    'game.ReplicatedStorage.Shared.OnClientEvent:Connect(function(value) if type(value)=="table" then assert(value.items[2]==9); assert(value.pos==Vector3.new(1,2,3)); print("table roundtrip") end end); game.ReplicatedStorage.Shared:FireServer({items={4,9},pos=Vector3.new(1,2,3)})',
    "TableClient",
  );
  await wait(100);
  assert.ok(ce.logs.some((log) => log.message === "table roundtrip"));
  assert.equal(ce.logs.filter((log) => log.type === "error").length, 0);
  a.network.dispose();
  await wait(30);
  assert.equal(server.root.Players.GetPlayers().length, 2);
  console.log(
    "Phase 4 tests passed: typed JSON/IDB round-trip, references, scripts, XML escaping, three-session remote routing, sender Player, FireClient isolation, FireAllClients, Lua cross-session callback, disconnect cleanup.",
  );
} finally {
  for (const e of engines) e.dispose();
  for (const s of sessions) s.dispose();
  await rm(dir, { recursive: true, force: true });
}
