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

Returns connected browser IDs/titles and all eight tool schemas. With one browser, `browserId` can be omitted. With multiple browsers, `sbox_get_tree` without an ID returns `{ selectionRequired: true, browsers: [...] }`; pass the chosen ID to subsequent tools. Other ambiguous commands fail instead of arbitrarily controlling a tab.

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
| `sbox_analyze_script` | `source` (max 256 KiB UTF-8) | Native Luau compile/type/lint diagnostics with original locations and source hash; no browser required; Roblox API types unverified |
| `sbox_get_tree` | `browserId?` | Active hierarchy, typed properties, versioned JSON document, script paths/classes/Source |
| `sbox_upsert_instance` | `path`, `className`, `properties?` | Created/updated Instance subtree and properties |
| `sbox_upsert_script` | `path`, `className`, `source` | Script/LocalScript/ModuleScript update |
| `sbox_playtest_control` | `action: "play" \| "stop" \| "legacy_play"` | Worker state (legacy is explicit) |
| `sbox_bot_action` | See below | Completion, elapsed simulation time, position; click/jump success |
| `sbox_read_console` | `browserId?` | Output logs, state, current character position and local player's leaderstats |
| `sbox_export_rbxlx` | `filename?`, `mode?: "editor" \| "runtime"`, `includeRojo?`, `includeXml?`, `reportOnly?`, `allowLossy?` | Fidelity report, backup/report paths, saved XML path and optional Rojo bundle |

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
await tool("sbox_playtest_control", { action: "legacy_play" }); // Explicit trusted-only legacy bot workflow
await tool("sbox_bot_action", { type: "move_to", position: [0, 3, 10] });
await tool("sbox_bot_action", { type: "wait", seconds: 0.1 });
const report = await tool("sbox_read_console");
if (report.leaderstats.Coins !== 10) throw new Error(JSON.stringify(report));
await tool("sbox_playtest_control", { action: "stop" });
const fidelity = await tool("sbox_export_rbxlx", { reportOnly: true, includeRojo: true });
console.log(fidelity); // Review omissions/precision changes before explicitly accepting them.
const exported = await tool("sbox_export_rbxlx", {
  filename: "coin-place.rbxlx", includeRojo: true, allowLossy: true,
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

**Stage 4 audited contract:** [full report](docs/STAGE_4_FIDELITY_AUDIT.md). Lossy native/Rojo exports are refused by default. Use `inspectRbxlx` or agent `reportOnly:true` to inspect machine-readable issues; `allowLossy:true` is explicit acknowledgement, not a claim of lossless native fidelity. Fatal invalid data remains blocked even with acknowledgement. The UI asks before lossy XML downloads.

`src/exporter/toRbxlx.ts` exports `toRbxlx(game)`, `downloadRbxlx(game)` and `rbxlxForAgent(game)`. XML uses Roblox v4, unique Item referents, escaped names, CFrame rotation matrices, `size`, packed Color3uint8, supported part/character/value properties, and internal Model.PrimaryPart references. Script Source uses **CDATA**, safely splitting embedded `]]>` and preserving CR via character references; XML-forbidden text characters fail explicitly instead of silently changing code. Enum PartType/Material values use Roblox's numeric values for the implemented items.

The toolbar downloads a browser file. The agent tool writes **inside `<repository>/exports/`**, with `.project.json` (lossless sandbox backup) and `.fidelity.json` sidecars, defaulting to the **editor** tree so consumed coins/playtest mutations are not accidentally exported. `mode: "runtime"` explicitly exports the current runtime tree. Only safe `.rbxlx` basenames are accepted; generated UUID suffixes prevent overwrites/symlink-file collisions. The export directory is ignored by Git. `includeXml: true` also returns the full XML string to a remote agent.

`src/exporter/rojoCompat.ts` provides `exportRojo(game, {allowLossy:true})` / `toRojoJSON`: `{files, project, report}` with relative paths mapped to UTF-8 text. Script names follow `.server.luau`, `.client.luau`, `.luau`; scripts containing children use `init.*.luau` directories. Metadata restores encoded Instance names and script Disabled state. Names are path-escaped and case-insensitive collisions disambiguated. `includeRojo: true` saves this bundle as a `.rojo.json` alongside the place. Materialize its `files` mapping into a directory and run `rojo build default.project.json -o place.rbxlx` with Rojo installed separately. This is a script-oriented filesystem export, not a lossless Rojo sync of all 3D properties. The files bundle includes `rstudio.project.json` and `fidelity-report.json`; omitted sync properties/attributes are reported instead of silently discarded. Reserved `$` root keys are refused.

Tests validate XML structure, referent uniqueness, CDATA round-trip, and script filename conventions. **Native Roblox Studio round-trip has not been run in this environment.** XML covers the implemented DOM subset, not every Roblox class/property or binary metadata field (for example, AttributesSerialize). The Luau Source itself is preserved, not replaced by the Lua 5.4-preprocessed code.

## IndexedDB and two-tab simulation

Save/Load uses `idb`, database `rstudio-sbox`, store `projects`, with atomic `current` plus `previous` valid revision slots, not autosave. Typed documents are validated before writes; quota/transaction failure preserves both slots. Loaded/saved trees track optimistic revisions: stale or unrelated editing sessions cannot overwrite Current without explicit acknowledgement. Corrupt Current does not silently fall back; **Recover Previous** is explicit. Legacy raw-document slots remain readable and migrate on save. Typed JSON stores UUIDs, class/property values, attributes, references, child order, and script Source; events/coroutines/physics state are not serialized. Load confirms replacing unsaved edits and clears stale script tabs/selection. Project content is never written to localStorage/sessionStorage.

**Export Project JSON** downloads the lossless sandbox persistence format. **Import Project** accepts supported `.json`, `.rbxlx` and `.rbxmx` subsets into a detached validated tree, then asks before replacing the editor. Unknown classes/properties/types, dangling references, invalid numbers/text, cycles and malformed files are rejected; the current editor is preserved. Binary `.rbxl/.rbxm`, native attributes binary metadata, arbitrary native classes and Rojo project import are not implemented and are not silently approximated. Native Float32 and Color3uint8 precision loss is explicitly reported. Limits are 16 MiB / 20,000 nodes / depth 128 for project persistence; isolated Worker execution retains its smaller limits. Table values are structural data; unsupported alias identity, sparse arrays, accessors, symbols and undefined entries are refused. JSON CFrames use all 12 components and retain legacy Euler-document read compatibility.

For multiplayer simulation, save a shared project in tab A, load it in tab B on the **same origin/preview port**, select one **Server + Local Client** and one **Client Only**, use the same room, then explicitly choose **Legacy Play (trusted)**. Client-only tabs skip server Scripts. The transport uses `BroadcastChannel("rstudio-sbox-arena")`; tab configuration/identity lives in sessionStorage with a per-document suffix to avoid Duplicate Tab collisions. Reload creates a fresh document identity.

FireServer inserts a receiver-side proxy Player as the first OnServerEvent argument. FireClient targets that Player's tab; FireAllClients also reaches the server tab's local client. Supported datatypes, JSON tables, and matching hierarchy references travel across the channel. Stop/pagehide sends a departure and removes remote proxy Players. Exactly one Server per room is expected; another Server produces a warning.

This is event simulation, **not world/character replication or an authenticated network backend**. Hierarchy paths must match across tabs. LocalScripts on the server tab share its mock server RunService flags. Abrupt browser-process crashes do not have heartbeat-lease cleanup.

## Compatibility and security boundaries

- Wasmoon runs **Lua 5.4**, not the native Luau VM. The token-aware preprocessor handles the requested compound operators, local/parameter/return annotations, and `continue` in `for`/`while`. Comments/strings are preserved. Simple named type assertions (`:: BasePart`, for example) are erased; callers must guard runtime classes when needed. Type aliases, complex casts, generic functions, interpolation, generalized iteration, and `continue` in repeat/until are outside the supported subset; complex compound targets with function calls are rejected.
- Lua task functions use create/yield/resume and host frame scheduling. Physics uses fixed 1/120-second substeps before RunService events; excess frame backlog is capped. Contacts are conservative O(n²) world AABBs, including sensors. No mesh-accurate collision, constraints, pathfinding, automatic respawn, or angular impulse solver.
- Scripts use per-script environments in one Lua state per tab. Module require results are cached; same-coroutine cycles are rejected. Coroutine instruction budgets/function timeouts and removal of filesystem/process/debug globals are guardrails, **not a hostile-code security boundary**. Use a terminable Worker/isolation before accepting untrusted code.
- REST/MCP is privileged: it can write/execute scripts, operate the browser, and write export files. Do not expose the Vite server/preview publicly without an authenticated reverse proxy/TLS/access controls. Bearer auth and Origin checks are not a substitute for network isolation. Anyone able to access the Studio page is trusted with that browser's bridge capability. No wildcard CORS is enabled. A proxy with a deliberately different Origin can be explicitly configured with comma-separated `SBOX_ALLOWED_ORIGINS`; do not use arbitrary untrusted origins.
- Keep bearer tokens private. No GitHub credentials or other external-service secrets are needed. Browser background throttling can delay bot completion; blocked targets/closed tabs return errors. Requests are bounded (2 MB REST input, 32 MB WebSocket messages, 256 pending commands). Large worlds/log histories require additional pagination/limits before production use.


## Native Luau diagnostics (stage 2)

Run `npm run setup:luau` explicitly to download checksum-verified Luau 0.748 source and build its analyzer/compiler under ignored `.tools/` (requires `make`, `tar`, and a C++17 compiler on Linux/macOS; WSL is an option on Windows). Builds may take several minutes. No tool request downloads binaries automatically. For trusted prebuilt tools, configure both `SBOX_LUAU_ANALYZER` and `SBOX_LUAU_COMPILER` with executable paths; their version/isolation must be verified by the operator.

The setup applies a small documented CLI-driver restriction (`scripts/isolate-luau-analyzer.mjs`): no filesystem module resolution or inherited parent configuration. The upstream parser, compiler and type solver are unchanged. A bounded, inert DataModel snapshot can resolve literal Instance-path ModuleScript requires; arbitrary filesystem/package/network requires are unsupported. Custom binary overrides are privileged administrator configuration, not request arguments.

Monaco automatically requests debounced diagnostics and shows a status banner. `sbox_analyze_script` is also available via authenticated REST/MCP, without an open browser. The browser's narrower credential can access only this analysis endpoint, not agent mutation tools. Requests are bounded to 256 KiB source, two concurrent processes, a 10-second deadline per tool process, and 512 KiB output per process. Source is analyzed in a temporary directory and removed afterward; it is not executed or sent to an external service.

Results distinguish `pass`, `fail`, `unavailable`, `infrastructure_error`, `cancelled`, and `unsupported`. Locations refer to **unmodified source** (UTF-16 columns for Monaco), and a SHA-256 identifies that exact revision. Missing tools never produce a pass. `pass` means no reported language type/syntax/compiler error under the source directives; warnings can remain. `--!nocheck` disables type checking as in Luau.

**Stage 2B has a bounded audit, not a parity claim** (see `docs/STAGE_2B_AUDIT.md`). The service loads checksum-verified, MIT-licensed Roblox `None` API definitions pinned to luau-lsp commit `0de6a18a0259de9596264e925c1bb4e12ad754e8` (see `vendor/roblox`). Default analysis is strict; source directives can override it. Results identify pinned definitions and context hashes. API types do not imply gameplay correctness. Literal constructor/service specialization is bounded to 8/12 class names per analysis job. Dynamic factories, Roblox type-refinement magic, and dynamically created hierarchy are not fully modeled; the default CoinManager uses explicit annotations and runtime class guards before named casts, and passes both strict static analysis and the separate bot coin +10 regression.

The editor submits its current tree and script sources, refreshes context changes, and places only current-script diagnostics in that script's model. Other-script diagnostic counts remain visible in the banner. Snapshots are bounded to 128 nodes, depth 32, and 512 KiB aggregate source. Invalid/oversized contexts fail closed rather than silently falling back to `any`. Runtime execution still uses Wasmoon + the limited preprocessor; native-valid Luau can remain unsupported in Play. This is not a native runtime migration or Studio verification.

Run `npm run test:luau` for service tests. Native checks skip explicitly when tools are absent; use `SBOX_REQUIRE_LUAU=1 npm run test:luau` to make missing tools fail CI/audits. The normal `npm test` includes this suite. Tool paths and `.tools/` build outputs are local infrastructure, not committed artifacts.


## Execution limits and safety — Stage 3 audited closure

**Trusted projects only.** The primary **Interactive Worker** control and agent `{action:"play"}` now run the authoritative world/Lua/bridge/physics in a terminable dedicated Worker. `{action:"worker_play"}` is an alias. **Legacy Play (trusted)** / `{action:"legacy_play"}` explicitly retain the cooperative main-thread backend for compatibility and multiplayer; there is no automatic Worker-to-legacy fallback.

Stage 3's execution-isolation/resource-control contract has passed its closure audit; this does **not** mean perfect/native Roblox fidelity, a total browser-memory cap, or hostile-code safety. See [the final acceptance matrix and evidence](docs/STAGE_3_FINAL_AUDIT.md). Stages 3A–3I reports are historical checkpoints, not the current completion status. Stage 4 has not started.

`GET /api/agent` exposes a versioned capability manifest. Browser tree/console/playtest responses include the same execution capability flags and actual engine resource settings/counters where available. Play state is not a test verdict; static analysis pass is not a gameplay pass. The viewport also labels the runtime as cooperative/trusted-code-only.

Current defaults: 32 MiB tracked Lua allocator ceiling, 2,048 queued scheduler records (including records waiting in the ready list), 100 queued resumes per pump, 2,048 pending host events, 10,000 bridge handles, 2,048 total signal subscriptions per session, 256 KiB UTF-8 per script/module source, 2,000 retained log entries and 4,096 characters per log message. Engine options may lower the configurable limits, not raise them. Excess incoming/undispatchable events are counted in `droppedHostEvents`; subscriptions/handles have session-lifetime ceilings rather than active-object reclamation.

These bounds are **not** a total JS/browser-memory quota. Instance/Clone, tags/tweens, structured data, hierarchy queries, serialization, wire payloads and pending event bytes have the controls described below. Logical payload accounting is not heap measurement. Host/editor allocation and WASM reservation remain outside it. Nested/native work can evade cooperative hooks; the Worker parent watchdog provides termination for the default isolated route, not for explicit legacy execution. Source/log handling can still create bounded transient allocations.

Script/module environments now allowlist supported globals, keep `_G` private per environment, and copy standard-library/task tables. Host scheduler/bridge globals and dynamic loaders are not exposed to scripts. Bridge handles use a private weak Lua map instead of editable `__id` fields, and bridge metatables/rawset are protected. These are defense-in-depth measures, not a proof of hostile-code safety. World objects and cached module results remain shared within a play session.


### Dedicated Worker Probe (stage 3B)

Use **Worker Probe (1s)** / **Cancel Probe**, or `sbox_playtest_control({action:"probe",durationMs:1000,deadlineMs:10000})`. `cancel_probe` cancels the current probe. A snapshot runs a disposable authoritative world, Lua, bridge and physics in a **real dedicated Worker**, not on the editor thread. The parent terminates it on completion, error, cancel or external deadline. No main-thread fallback is used if Worker creation fails.

The returned snapshot is not applied to the editor. `completed` means the bounded run ended without a reported error, **not a gameplay verdict**; `verdict` remains `not-evaluated`. Other statuses are `runtime_error`, `resource_exhausted`, `timed_out`, `cancelled`, and `infrastructure_error`. `logSummary` keeps error counts across log truncation. Input/output are limited to 2 MiB / 512 nodes / depth 48; at most 256 log messages are returned. Maximum run observation is 5 seconds, maximum parent deadline 15 seconds (including startup).

This route currently has **no live visual mirror, keyboard/bot command stream or multiplayer**. Explicit Legacy Play remains cooperative on the main thread and is reported separately in the capability manifest. Worker termination, pre-copy serialization checks and allocator/logical budgets are not a hard browser-memory sandbox. `safeForUntrustedCode` remains false for both routes. See `docs/STAGE_3B_WORKER_AUDIT.md` for tests and remaining blockers.

Worker supervisor tests are part of `npm test`. Optional Chromium audit: `tests/isolatedPlaytest.browser.mjs` (same Playwright/Chromium environment variables as the diagnostics audit). For the built preview UI-only audit, set `SBOX_PRODUCTION_ONLY=1` and `SBOX_BROWSER_URL` to the preview URL.


### Interactive Worker (introduced in stage 3C; now the default)

**Interactive Worker** opens a live, standalone Worker-owned play world with a **5 Hz viewport mirror**, WASD/Space, click detectors and straight-line bot movement. The editor remains unchanged. Stop/Close terminates the Worker immediately from the parent. Startup, heartbeat and frame-progress watchdogs plus a two-minute session ceiling prevent waiting indefinitely on a frozen Worker. This is now the primary UI route and default agent play target. The old backend remains explicitly available as Legacy Play; multiplayer room/role settings apply only there.

Agent usage via `sbox_playtest_control`:

- `{action:"play"}` or `{action:"worker_play"}` starts the authoritative Worker snapshot.
- `{action:"legacy_play"}` explicitly selects trusted-only main-thread compatibility execution.
- `{action:"worker_status"}` returns target/session/revision, state, mirror document, logs, resources and error count.
- `{action:"worker_command",command:{type:"move_to",position:[0,3,10]}}` requests physics walking. The reply means **accepted**, not arrived; inspect later snapshots.
- Commands also support `{type:"input",keys:["KeyW"]}`, `{type:"input",keys:[]}`, `{type:"jump"}`, and `{type:"click",id:"<existing instance ID from mirror>"}`.
- `{action:"worker_stop"}` terminates the session. Opening the Interactive Worker view can attach to the agent-started session; closing it stops the session.

Legacy `sbox_get_tree`, `sbox_read_console`, and `sbox_bot_action` do not silently switch targets; use worker_status/worker_command for this route. Multiplayer room/role settings do not apply to the standalone Worker world.

There is one acknowledged frame in flight, at most 16 pending commands, and a 2-second command deadline. Frames are bounded to 2 MiB/512 nodes/depth48. These are not hard browser-memory quotas: pre-allocation limits below cover script Instance/Clone, tag and tween creation, but not all JS allocation paths; large-world performance remains open. Movement has no pathfinding or automatic step-up; a straight line can be blocked by the SpawnLocation pad when approaching from outside, so steer/jump around obstacles. `playing` is not a scenario pass. `safeForUntrustedCode` remains false.

Audit: `docs/STAGE_3C_LIVE_WORKER_AUDIT.md`. Optional Chromium dev/production UI audit: `tests/liveWorker.browser.mjs`, using the same Playwright variables and `SBOX_PRODUCTION_ONLY=1` mode as the probe audit. The current closure report is `docs/STAGE_3_FINAL_AUDIT.md`.


### Pre-allocation script budgets (stage 3D)

Before constructing an Instance, the bridge charges a **per-engine lifetime creation budget**: default 2,048 nodes, lowered to **384** on both Worker routes. Clone preflights its complete Archivable subtree before making the first copy. A rejected clone does not partially allocate the subtree. Root Archivable=false still returns nil. Host/editor construction is outside this script scope, and Worker input/frame node ceilings remain separate.

Tween creation is limited to 256 per engine lifetime and 32 goals each. CollectionService storage permits 128 active names, 1,024 active associations and 128 UTF-8 bytes per name. Duplicate tags do not consume new slots; removing the final association releases the name. Resource snapshots expose counters and monotonic quota-denial hits. Workers treat these hits as resource_exhausted even if Lua catches the exception with pcall. These restricted-runtime policies are not native Roblox quotas.

Destroy and tween completion do not refund lifetime creation slots. The later structured-data and wire/event budgets supplement these node ceilings; none is a total browser-heap cap. See the historical `docs/STAGE_3D_ALLOCATION_AUDIT.md` and current `docs/STAGE_3_FINAL_AUDIT.md`. All routes remain trusted-code-only.

Stage 3E adds a per-engine 4 MiB cumulative logical structured-data budget,
64 KiB value bounds, and cycle/depth/entry checks across Lua bridge transfers.
This is not heap measurement or a claim of untrusted-code safety; see
[the data-budget audit](docs/STAGE_3E_DATA_BUDGET_AUDIT.md) for exact accounting,
Clone behavior, evidence, native-attribute differences, and remaining gaps.

Stage 3F closes pre-allocation handle checks for arithmetic results, property
getters and signal connections. At handle saturation, reads fail closed;
see [the bridge preflight audit](docs/STAGE_3F_BRIDGE_PREFLIGHT_AUDIT.md).

Stage 3G bounds script-scoped child/descendant queries to 4096 inspected nodes
or results, makes their traversal iterative, and bounds full-name construction.
See [the tree-query audit](docs/STAGE_3G_TREE_QUERY_AUDIT.md) for exact scope,
regressions, host/editor exceptions and remaining traversal gaps.

Stage 3H applies the existing 4096-node script query ceiling to ancestor and
relationship scans, including pre-mutation reparent cycle checks. See
[the ancestor audit](docs/STAGE_3H_ANCESTOR_AUDIT.md) for boundary tests,
conservative reparent rejection and remaining hierarchy-mutation limitations.

Stage 3I preflights script-scoped Destroy subtrees before initial mutation:
4096 nodes and 128 levels maximum. This is not transactional rollback against
callbacks or a host/editor stack-safety guarantee; see
[the Destroy audit](docs/STAGE_3I_DESTROY_PREFLIGHT_AUDIT.md).

## Native Roblox Studio backend (Stage 5)

The separate `sbox_native_studio` REST/MCP tool connects to the official built-in Studio MCP stdio service, **not** the browser emulator. It is disabled by default. On the machine running Studio, enable Studio's MCP server and opt in with `SBOX_STUDIO_MCP_ENABLED=1` before starting Vite. Use `status → connect → catalog → list_studios`, then explicitly select a Studio ID and execution realm with the current connection/catalog identity. Live schemas define tool parameters. Mutation/execute calls need `acknowledgeMutation:true`; save also needs `acknowledgeSave:true`.

See [setup, usage, trust limits and Stage 5 audit](docs/STAGE_5_NATIVE_STUDIO_AUDIT.md). No implicit backend fallback, automatic retry or rollback is provided. A timeout after dispatch means the outcome may be unknown. Studio results are untrusted data, not agent instructions. **Automated adapter tests pass; actual Roblox Studio acceptance remains unverified because Studio is unavailable on this Linux host.** `npm run test:native-adapter` uses a mock MCP subprocess, not Studio.

## Diagnostic snapshots, transactions and scenario replay (Stage 6)

Three explicit emulator agent tools are available through the authenticated bridge:

- `sbox_debug_snapshot`: choose `editor`, `legacy`, or `interactive-worker`; receive tree/source hashes, bounded recent logs and best-effort error traces. This is not a breakpoint/locals debugger.
- `sbox_edit_transaction`: `status` → `preview` (revision + bounded edit operations) → acknowledged `commit`; conflict-checked `undo`/`redo` retain four session-memory history entries. Preparation never executes project source and never partially edits the live tree.
- `sbox_run_scenario`: run fixed-step, initially seeded scenarios with explicit actions/assertions in a disposable Worker; export/replay observation artifacts or cancel. A matched replay may reproduce a failed scenario. Neither a passing emulator assertion set nor a matched replay establishes native Roblox gameplay correctness.

See the [Stage 6 contract, runnable demo scenario, audit and limitations](docs/STAGE_6_DEBUG_TRANSACTIONS_SCENARIOS_AUDIT.md). `npm run test:stage6` runs focused regressions and is included in `npm test`. Native acceptance remains unverified; Stage 7 is separate work.

## Multiplayer protocol, script realms and respawn (Stage 7)

Legacy Play's same-origin multiplayer now uses a bounded version-2 handshake/epoch/sequence protocol, explicit remote directions/targets, a single-Server conflict policy, payload/rate/peer limits and stale-peer cleanup. Start exactly one **Server + Local Client** per room before **Client Only** tabs. Client startup waits for a bounded Server handshake. Diagnostics expose `authenticated:false` and `propertyReplication:false`: this is not authenticated Roblox networking, authoritative property/character replication or protection from malicious same-origin JavaScript.

Script/LocalScript callbacks and tasks retain Server/Client context; require caches are per realm, remote APIs enforce their direction, and ordinary scripts cannot inspect/edit Source. Combined worlds still share emulator state and are not a security boundary.

The local controlled Player now survives death/respawn with leaderstats intact. `CharacterAutoLoads`, `RespawnTime`, canonical removing events and complete lightweight rig reloads are supported, including Worker frames with no character. `LoadCharacterAsync` is a synchronous emulator subset without native avatar/UI loading. Peer characters are not replicated. A session is bounded to 64 rig spawns.

See [Stage 7 scope, research, audit evidence and native acceptance gaps](docs/STAGE_7_MULTIPLAYER_SECURITY_RESPAWN_AUDIT.md). `npm run test:stage7` is included in the full test command; `tests/stage7.browser.mjs` covers actual three-tab routing and Worker lifecycle. Native Studio acceptance remains unverified. Stage 8 local CI/performance/asset audit deliverables are documented below.

## CI, render resources and asset inspection (Stage 8)

- `npm run verify`: typecheck, 24 Node regression commands, production build, explicit artifact-size budgets and eight real production-browser audit groups. Fresh setup additionally needs `npm run setup:luau` and `npx playwright install --with-deps chromium`; set `SBOX_REQUIRE_LUAU=1` to fail closed if Luau tools are absent. The GitHub workflow enforces this and uses read-only permissions and pinned actions.
- Viewport meshes/materials now reuse stable instance IDs across immutable Worker snapshots. An explicit 2,048-part render-resource limit reports overflow. Whole-tree traversal remains; this is not a native performance or FPS guarantee.
- **Audit Assets** exports a bounded, revision-linked literal inventory; the read-only `sbox_asset_audit` tool returns the same report. No fetching, permission/ownership verification, native asset loading or complete dynamic dependency graph is claimed. Renderer support remains primitive-only.
- Build budgets and browser reports are regenerated under ignored `.cache/audit/`. Source maps and the large deferred Monaco chunk remain visible in the size report.

See the [Stage 8 research, cumulative audit, exact measurements and open gates](docs/STAGE_8_CI_PERFORMANCE_ASSETS_AUDIT.md). Remote GitHub Actions execution and real native Studio acceptance remain unverified until actually run. No automatic push, publish or cloud side effects are performed.
