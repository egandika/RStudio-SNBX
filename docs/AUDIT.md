# Audit and regression report

## Scope and method

Reviewed runtime datatypes/Instance hierarchy, cloning/playtest lifecycle, coroutine scheduling, Lua object bridge, typed storage, REST/MCP server and WebSocket client, physics integration, editor, and exporters. Reproduced failures with targeted regressions, repaired them, then reran the full test suite. This is a bounded engineering audit, not a proof of correctness or a penetration-test certification.

## Fixed findings

| Area | Finding | Repair / regression |
|---|---|---|
| Signal | Reentrant Fire consumed the original Wait with the nested emission's arguments; waits installed by callbacks could receive an emission already in progress. | Snapshot and detach waiters before callbacks; nested Fire regression. |
| Instance | A live child could be attached to a destroyed parent. | Reject destroyed parents. |
| Hierarchy lookup | Degenerate dotted WaitForChild paths could recurse with an undefined name. | Validate path segments before traversal; explicit error regression. |
| Clone | PrimaryPart still referenced the original model's child; service/player properties could be omitted by subclass copy hooks. | Two-pass subtree clone with writable-property copying and internal reference remapping. Preserve Archivable filtering. |
| Playtest isolation | Nested attribute arrays/tables retained references to editor data; Instance references inside tables weren't remapped. | Recursive runtime-value copy including null-prototype tables, cycle tracking, datatype copies, and nested Instance remapping. |
| Scheduler | Cancelling a coroutine already in the ready snapshot still attempted resume, causing `cannot resume dead coroutine`. | Cancelled-thread tracking and liveness check immediately before resume. |
| Signal waits in Lua | Cancelling a coroutine blocked on Signal:Wait left a subscription that later tried to resume a dead thread. | Track/disconnect the waiting connection; cancellation regression covers signal firing afterward. |
| Lua handles | A legitimate string such as `@rbx:1` was decoded as an object reference. | Escape literal @-prefixed strings on the Lua→JS boundary; nested attributes and repeated-@ strings tested. |
| Lua property bridge | Lua could overwrite private JS fields, invent missing Instance properties, replace Enum names, or assign incompatible property types. | Reject internal member names; check writable Instance accessors, property types, reference/datatype values, finite numbers, and immutable Enum/value types. This is still not a hostile-code sandbox. |
| Storage | Malformed typed JSON could set Name to a number or construct CFrame with invalid inner vectors. | Type-check decoded property values and CFrame vectors; reject non-finite primitive numbers. |
| Concurrent Play | A second Play during startup returned before initialization had completed. | Share the in-flight startup promise; agent Play awaits existing startup. |
| Browser WebSocket | Repeated start could open duplicate sockets; malformed null packets could throw; old callbacks/config fetches could outlive disposal/restart. | Idempotent start, generation checks, defensive packet parsing; dedicated mocked lifecycle test suite. |

## Re-audit verification

- `npm audit`: 0 reported vulnerabilities at audit time. Registry advisories can change.
- `npm test`: DOM, real Wasmoon Lua, playtest/physics, storage/multiplayer, seven agent tools/export, official MCP HTTP/SSE/stdio server tests, and WebSocket lifecycle regressions.
- `npm run typecheck` and `npm run build`.
- Chromium against the production preview: WebGL, local Monaco editing, real IndexedDB save, three complete REST-controlled Play → walk to coin → read 10 Coins → Stop cycles, editor restoration, disk XML/Rojo export, Clear Output, and responsive Explorer/Properties switching. No page errors occurred in this run.
- Repeated full automated suites after fixes. The intentional `BrokenScript` error in the Lua tests is expected and asserted; it is not an unfixed runtime failure.

## Known limits / not verified

- Native Roblox Studio import/round-trip and Rojo CLI execution are not available in this environment. XML/CDATAs/reference structure and Rojo file naming are tested, not full Roblox engine conformance.
- This is a Lua 5.4 compatibility subset, not all of Luau; physics is conservative AABB, not a full Roblox physics solver. See README for supported constructs and limitations.
- Browser simulation still runs on the caller's thread. Instruction budgets and bridge validation do not make arbitrary hostile code safe; a terminable Worker/resource isolation remains necessary.
- Same-origin BroadcastChannel multiplayer is a simulation, not authenticated replication. Abrupt tab/process crash cleanup and multi-server arbitration remain outside the design.
- Large-world performance, long-duration memory/handle retention, load/stress testing, and all browser/device combinations are not proven by these tests.
- Non-fatal build warnings remain for the lazy-loaded Monaco chunk and Wasmoon's conditional Node module import.

No remaining failure was observed in the final tested scenarios. That statement does not imply every possible input or behavior is bug-free.
