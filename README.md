# RStudio-SBOX

Browser-based Roblox Studio sandbox for AI-assisted game creation: inspect/edit a TypeScript Roblox DOM, run a supported subset of Luau in Lua 5.4 WASM, playtest with a controllable character, read errors/scores, and export Roblox XML or Rojo scripts.

## Run

Use **Node.js 22 LTS** and a modern WebGL-capable browser.

```sh
npm ci
# Optional but recommended: keep the same private token across server restarts/MCP processes.
export SBOX_AGENT_TOKEN="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))")"
npm run dev
```

Open **http://localhost:5173** and keep the Studio tab open. The server binds `0.0.0.0`; port 5173 is strict, so stop any conflicting process first. In a hosted preview, use the provided HTTPS preview address. Browser WebSocket/fetch URLs are same-origin (`wss` on HTTPS), never browser-facing localhost URLs.

The default editor project includes a Baseplate, SpawnLocation, **KoinEmas at (0, 3, 10)**, and **ServerScriptService.CoinManager**. Play creates `leaderstats.Coins = 0`; walking into the coin awards **10 Coins**, prints the result, and destroys only the runtime coin. Stop restores the untouched editor project.

```sh
npm test                # DOM, actual WASM Lua, physics, storage, tools, REST/WS, official MCP transports
npm run typecheck
npm run build
npm run preview         # Build first. Includes the Node bridge on port 4173.
```

`dist/` on a purely static host supports the editor/runtime but **not** REST/MCP: use the Vite development/preview Node process for the bridge. Monaco, its worker, and Wasmoon WASM are local assets; there is no CDN runtime dependency. Build warnings about Wasmoon's conditional Node `module` import and Monaco's lazy chunk size are non-fatal.

## Studio UI

- Toolbar: Play/Stop, add Part/Script/LocalScript/RemoteEvent/Folder, Save/Load, XML download, Test Bot Walk.
- Explorer: select, expand/collapse, double-click scripts to open tabs, delete non-service objects.
- Properties: Name, Position, Size, Color, Transparency, Anchored, CanCollide, Value objects, Humanoid Health/WalkSpeed.
- Monaco: Lua highlighting, vs-dark, immediate `.Source` updates. Host-side Source edits also refresh the active editor. Changing Source during Play does not restart a running script.
- Viewport: orbit/zoom in Edit; third-person follow during Play. Click to focus, then WASD + Space. Narrow screens have an Explorer/Properties panel switcher.
- Output: white print, yellow warn, red error with script/line, blue system messages, Clear Output.
- **MCP / REST Connected** means the browser's bridge WebSocket is connected to the Vite broker. It does not imply that a particular external AI agent is currently attached.

Play uses a deep clone, including non-Archivable editor objects and remapped references. Stop disposes Lua coroutines, physics, multiplayer transport, input listeners, and the clone. Runtime changes are intentionally not saved back. `playtest.game` / `playtest.editor` are the active project references after Load; the Phase 1 `gameTree` exports refer to the initial default project.

## Agent architecture

```text
AI / curl / MCP client
   → authenticated Node REST or official MCP transport
   → Vite WebSocket /sbox-ws (request id + selected browser)
   → browser AgentTools → live DOM / Playtest / Lua / bot
   ← JSON result/error
   ← Node writes exports/*.rbxlx when exporting
```

Keep the browser running and foregrounded for reliable simulation timing. REST calls need `Authorization: Bearer $SBOX_AGENT_TOKEN`. If unset, Vite generates a private token and prints it at startup. Set the environment variable explicitly to avoid changing it on each restart. The browser uses a **separate** WebSocket capability; the REST bearer is not embedded in browser HTML. A same-origin, custom-header browser-config fetch provisions that capability, and the client reconnects after server restarts.

### REST

Base URL: **http://localhost:5173/api/agent**. Use the actual preview origin when the agent is outside the sandbox; remote agents cannot access your machine's localhost.

```sh
curl -H "Authorization: Bearer $SBOX_AGENT_TOKEN" http://localhost:5173/api/agent
```

Returns connected browser IDs/titles and all seven tool schemas. With one browser, `browserId` can be omitted. With multiple browsers, `sbox_get_tree` without an ID returns `{ selectionRequired: true, browsers: [...] }`; pass the chosen ID to subsequent tools. Other ambiguous commands fail instead of arbitrarily controlling a tab.

Invoke tools using either form:

```sh
curl http://localhost:5173/api/agent/sbox_get_tree \
  -H "Authorization: Bearer $SBOX_AGENT_TOKEN" -H 'Content-Type: application/json' -d '{}'

curl http://localhost:5173/api/agent \
  -H "Authorization: Bearer $SBOX_AGENT_TOKEN" -H 'Content-Type: application/json' \
  -d '{"tool":"sbox_get_tree","arguments":{}}'
```

`POST /api/agent/tools/<tool>` is also accepted. Success is `{ "result": ... }`, failure `{ "error": "..." }`. Missing auth is 401, forbidden Origin 403, invalid commands 400/404. Commands expire after 110 seconds; browser disconnect/HTTP cancellation rejects pending requests and cancels active bot waits/movement.

| Tool | Arguments | Result |
|---|---|---|
| `sbox_get_tree` | `browserId?` | Active hierarchy, typed properties, versioned JSON document, script paths/classes/Source |
| `sbox_upsert_instance` | `path`, `className`, `properties?` | Created/updated Instance subtree and properties |
| `sbox_upsert_script` | `path`, `className`, `source` | Script/LocalScript/ModuleScript update |
| `sbox_playtest_control` | `action: "play" \| "stop"` | Current state |
| `sbox_bot_action` | See below | Completion, elapsed simulation time, position; click/jump success |
| `sbox_read_console` | `browserId?` | Output logs, state, current character position and local player's leaderstats |
| `sbox_export_rbxlx` | `filename?`, `mode?: "editor" \| "runtime"`, `includeRojo?`, `includeXml?` | Absolute saved path, UTF-8 byte count, optional Rojo bundle path / XML string |

All tools accept `browserId`. Paths are dot-separated, with optional `game.` prefix. Parents must exist; create a Folder/Model explicitly first. Duplicate sibling names are rejected as ambiguous. Names containing literal dots cannot be addressed through this lightweight path API.

Upsert requires **Edit mode** and refuses class mismatches rather than silently replacing objects. Allowed properties include Name/Archivable; BasePart Position/Size/Rotation/Color/Anchored/CanCollide/CanTouch/CanQuery/CastShadow/Transparency/Reflectance/Material; Part Shape; Value; Humanoid Health/MaxHealth/WalkSpeed/JumpPower; and Script Enabled. Vectors use `[x,y,z]`, Rotation is **degrees**, Color is **RGB 0–255**, Material/Shape are enum names. CFrame accepts `{position:[x,y,z], rotation:[rx,ry,rz]}` with rotation in **radians**. Invalid properties are validated before mutation. Returned document datatype values are explicitly tagged JSON records.

Bot actions:

```json
{"type":"move_to","position":[0,3,10],"timeoutSeconds":20}
{"type":"jump"}
{"type":"click","targetPath":"Workspace.Tombol"}
{"type":"wait","seconds":2}
```

`move_to` walks through physics and waits for XZ arrival (0.25-stud tolerance); it does not teleport or pathfind, and target Y is not an elevation controller. One bot action at a time; blocked paths fail on timeout. Wait advances with simulation frames, not just a JavaScript sleep. Bot timeouts default to 20 seconds (wait can extend that default), maximum 90; wait duration maximum 60. Stop, death, disconnection, and request cancellation terminate pending actions. Jump requires being grounded; click obeys ClickDetector activation distance and sends the local Player.

### MCP: Streamable HTTP (recommended)

Use an MCP client supporting custom bearer headers:

- Endpoint: `http://localhost:5173/api/agent/mcp`
- Header: `Authorization: Bearer <your configured token>`
- Initialize normally; the SDK manages the `Mcp-Session-Id` on subsequent POST/GET/DELETE requests.

Configure your MCP client request timeout above 110 seconds for long bot actions (some clients default to 60). The server uses the official `@modelcontextprotocol/sdk` and exposes `tools/list` and `tools/call`. Tool results have text JSON and structured content; execution failures are MCP `isError` results. `sbox_get_tree` also lets an MCP-only agent discover browser IDs when multiple tabs are connected.

Legacy MCP SSE is available at **GET `/api/agent/mcp/sse`**, with the server-provided POST endpoint `/api/agent/mcp/messages?sessionId=...`. Send the bearer header on **both** SSE and POST requests. Prefer Streamable HTTP for new clients.

### MCP: stdio adapter

Start Vite separately, then configure your MCP host to launch this adapter with the same token:

```json
{
  "mcpServers": {
    "rstudio-sbox": {
      "command": "node",
      "args": ["--import", "tsx", "/absolute/path/to/RStudio-SNBX/server/stdio.ts"],
      "cwd": "/absolute/path/to/RStudio-SNBX",
      "env": {
        "SBOX_AGENT_URL": "http://localhost:5173/api/agent",
        "SBOX_AGENT_TOKEN": "your-locally-configured-token"
      }
    }
  }
}
```

Use your actual checkout path/token; keep tokens out of committed files. Optional `SBOX_BROWSER_ID` selects a default browser. You can also run `npm run --silent mcp` from the repository; `--silent` avoids npm banner text on MCP stdout. Only protocol JSON-RPC is written to the adapter's stdout; it forwards calls to the running Vite server rather than launching a second browser/game.

## End-to-end AI workflow

A minimal REST client (Node 22, no extra packages) can test the default coin:

```js
const base = process.env.SBOX_AGENT_URL ?? "http://localhost:5173/api/agent";
async function tool(name, args = {}) {
  const response = await fetch(`${base}/${name}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.SBOX_AGENT_TOKEN}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data.result;
}
const tree = await tool("sbox_get_tree");
console.log(tree.scripts);
await tool("sbox_playtest_control", { action: "play" });
await tool("sbox_bot_action", { type: "move_to", position: [0, 3, 10] });
await tool("sbox_bot_action", { type: "wait", seconds: 0.1 });
const report = await tool("sbox_read_console");
if (report.leaderstats.Coins !== 10) throw new Error(JSON.stringify(report));
await tool("sbox_playtest_control", { action: "stop" });
const exported = await tool("sbox_export_rbxlx", {
  filename: "coin-place.rbxlx", includeRojo: true,
});
console.log(exported.path, exported.rojoPath);
```

For self-healing: inspect the tree/scripts → stop → upsert geometry or Luau → play → move/jump/click/wait → read console + score → stop → edit again if errors → export. Example creation payloads:

```json
{"path":"Workspace.Koin","className":"Part","properties":{"Position":[0,5,10],"Size":[2,2,2],"Anchored":true,"CanCollide":false,"Color":[255,215,0]}}
```

```json
{"path":"ServerScriptService.Hello","className":"Script","source":"print(\"Hello from AI\")"}
```

## Roblox XML and Rojo export

`src/exporter/toRbxlx.ts` exports `toRbxlx(game)`, `downloadRbxlx(game)` and `rbxlxForAgent(game)`. XML uses Roblox v4, unique Item referents, escaped names, CFrame rotation matrices, `size`, packed Color3uint8, supported part/character/value properties, and internal Model.PrimaryPart references. Script Source uses **CDATA**, safely splitting embedded `]]>`; XML-forbidden Source characters fail explicitly instead of silently changing code. Enum PartType/Material values use Roblox's numeric values for the implemented items.

The toolbar downloads a browser file. The agent tool writes **inside `<repository>/exports/`**, defaulting to the **editor** tree so consumed coins/playtest mutations are not accidentally exported. `mode: "runtime"` explicitly exports the current runtime tree. Only safe `.rbxlx` basenames are accepted; generated UUID suffixes prevent overwrites/symlink-file collisions. The export directory is ignored by Git. `includeXml: true` also returns the full XML string to a remote agent.

`src/exporter/rojoCompat.ts` provides `exportRojo(game)` / `toRojoJSON(game)`: `{files, project}` with relative paths mapped to UTF-8 text. Script names follow `.server.luau`, `.client.luau`, `.luau`; scripts containing children use `init.*.luau` directories. Metadata restores encoded Instance names and script Disabled state. Names are path-escaped and case-insensitive collisions disambiguated. `includeRojo: true` saves this bundle as a `.rojo.json` alongside the place. Materialize its `files` mapping into a directory and run `rojo build default.project.json -o place.rbxlx` with Rojo installed separately. This is a script-oriented filesystem export, not a lossless export of all 3D properties.

Tests validate XML structure, referent uniqueness, CDATA round-trip, and script filename conventions. **Native Roblox Studio round-trip has not been run in this environment.** XML covers the implemented DOM subset, not every Roblox class/property or binary metadata field (for example, AttributesSerialize). The Luau Source itself is preserved, not replaced by the Lua 5.4-preprocessed code.

## IndexedDB and two-tab simulation

Save/Load uses `idb`, database `rstudio-sbox`, store `projects`, key `current`. It is one explicit atomic save slot, not autosave. Typed JSON stores UUIDs, class/property values, attributes, references, child order, and script Source; events/coroutines/physics state are not serialized. Load confirms replacing unsaved edits and clears stale script tabs/selection. Project content is never written to localStorage/sessionStorage.

For multiplayer simulation, save a shared project in tab A, load it in tab B on the **same origin/preview port**, select one **Server + Local Client** and one **Client Only**, use the same room, then Play. Client-only tabs skip server Scripts. The transport uses `BroadcastChannel("rstudio-sbox-arena")`; tab configuration/identity lives in sessionStorage with a per-document suffix to avoid Duplicate Tab collisions. Reload creates a fresh document identity.

FireServer inserts a receiver-side proxy Player as the first OnServerEvent argument. FireClient targets that Player's tab; FireAllClients also reaches the server tab's local client. Supported datatypes, JSON tables, and matching hierarchy references travel across the channel. Stop/pagehide sends a departure and removes remote proxy Players. Exactly one Server per room is expected; another Server produces a warning.

This is event simulation, **not world/character replication or an authenticated network backend**. Hierarchy paths must match across tabs. LocalScripts on the server tab share its mock server RunService flags. Abrupt browser-process crashes do not have heartbeat-lease cleanup.

## Compatibility and security boundaries

- Wasmoon runs **Lua 5.4**, not the native Luau VM. The token-aware preprocessor handles the requested compound operators, local/parameter/return annotations, and `continue` in `for`/`while`. Comments/strings are preserved. Type aliases, casts, generic functions, interpolation, generalized iteration, and `continue` in repeat/until are outside the supported subset; complex compound targets with function calls are rejected.
- Lua task functions use create/yield/resume and host frame scheduling. Physics uses fixed 1/120-second substeps before RunService events; excess frame backlog is capped. Contacts are conservative O(n²) world AABBs, including sensors. No mesh-accurate collision, constraints, pathfinding, automatic respawn, or angular impulse solver.
- Scripts use per-script environments in one Lua state per tab. Module require results are cached; same-coroutine cycles are rejected. Coroutine instruction budgets/function timeouts and removal of filesystem/process/debug globals are guardrails, **not a hostile-code security boundary**. Use a terminable Worker/isolation before accepting untrusted code.
- REST/MCP is privileged: it can write/execute scripts, operate the browser, and write export files. Do not expose the Vite server/preview publicly without an authenticated reverse proxy/TLS/access controls. Bearer auth and Origin checks are not a substitute for network isolation. Anyone able to access the Studio page is trusted with that browser's bridge capability. No wildcard CORS is enabled. A proxy with a deliberately different Origin can be explicitly configured with comma-separated `SBOX_ALLOWED_ORIGINS`; do not use arbitrary untrusted origins.
- Keep bearer tokens private. No GitHub credentials or other external-service secrets are needed. Browser background throttling can delay bot completion; blocked targets/closed tabs return errors. Requests are bounded (2 MB REST input, 32 MB WebSocket messages, 256 pending commands). Large worlds/log histories require additional pagination/limits before production use.
