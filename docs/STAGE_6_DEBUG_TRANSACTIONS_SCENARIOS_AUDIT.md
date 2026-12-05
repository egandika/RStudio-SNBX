# Stage 6 — diagnostic snapshots, edit transactions, scenarios and replay

Date: 2026-12-02.

**Implementation and repeated automated acceptance audit complete for the bounded emulator features below.** Actual Roblox Studio execution and native acceptance remain **NOT VERIFIED**; this Linux host has no Studio. This is not a breakpoint debugger, native transaction system, universal deterministic replay engine, multiplayer test harness, or hostile-code security guarantee. Stage 7 has not been started. No commit, push or merge was performed.

## Research and scope

Reviewed the official Roblox [debugging guide](https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/studio/debugging.md) and [testing modes](https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/studio/testing-modes.md). Native breakpoints, call stacks and variable watches are distinct from output logs and snapshots; client/server testing modes are also distinct. The implementation therefore labels its actual capabilities rather than representing a Lua-emulator snapshot as the native Studio debugger.

Reviewed [Lua 5.4.8 math PRNG implementation](https://github.com/lua/lua/blob/v5.4.8/lmathlib.c): explicit random seeding initializes the Lua math PRNG, not every source of nondeterminism. Scenarios seed Lua math and use a manual simulation clock, but do not promise cross-engine/platform determinism, stable table-address strings, iteration order, UUIDs, or network replay.

## New agent tools

All three tools use the existing authenticated REST/MCP → selected browser bridge. Multiple browser tabs still require the intended `browserId`. Native Studio remains a separate tool/backend and is never a fallback.

### `sbox_debug_snapshot`

Requires explicit `target`: `editor`, `legacy`, or `interactive-worker`.

Returns a bounded serialized tree, SHA-256 semantic revision, per-script source hashes with path arrays, recent logs, best-effort parsed Lua error-trace frames, retention information and target-specific diagnostics. Live Worker snapshots include session/frame identity and error/resource counters. Logs are copied with the tree before asynchronous hashing so the returned log selection cannot move while source hashes are calculated.

**Interpretation:** source hashes identify source in this snapshot, not an attestation of the version that produced every earlier log. Legacy/Worker resources provide cumulative error/log counts where available; the returned recent log window is not the full execution history. Lua line extraction/lowering is best effort and is not a native call stack. No script pause, breakpoint stepping, locals/watch evaluation, arbitrary expression execution, or native Studio verification is claimed. Tree and logs are untrusted project data, not agent instructions. Inspecting a very large tree fails at bounds instead of silently truncating the hierarchy.

### `sbox_edit_transaction`

Actions:

1. `status` returns the current editor revision, preview plan ID, and undo/redo depths.
2. `preview` requires `baseRevision` and 1–32 `operations`. Each operation is `{tool,args}`, where tool is `sbox_upsert_instance`, `sbox_upsert_script`, or `delete` with an existing unambiguous `args.path`.
3. Preview runs operations against a detached validated clone, never the live editor and never by executing scripts. A failed operation discards that clone. It returns a new `planId`, proposed document and `resultRevision`; no edit has yet been committed. Returned preview data cannot mutate the stored plan.
4. `commit` requires the current `baseRevision`, `planId`, and `acknowledgeMutation:true`. The editor must still match the plan's base. Commit validates another detached replacement, then swaps the complete editor tree synchronously. There is no partially edited live tree between operations.
5. `undo` / `redo` require the current `baseRevision` and the same acknowledgement. They restore whole snapshots only when the current tree matches the corresponding history endpoint. Unrelated edits cause refusal rather than overwriting newer work.
6. `discard` clears the preview plan without editing the project.

Core service/container deletion is refused. Deleting referenced objects that would leave an invalid project is rejected by snapshot validation. Existing upsert property/class/path validation still applies. Preview validates structural/property fidelity, **not** Luau type correctness, syntax correctness or gameplay correctness; use the separate analyzer before committing source when appropriate.

Transactions require legacy Play, Interactive Worker and isolated probe/scenario to be stopped. There is one pending preview and one active transaction operation per AgentTools instance. New preview replaces the old plan. History retains at most four whole before/after pairs; redo is cleared after a new commit. History and plans exist in browser-session memory only, not IndexedDB. Each snapshot is bounded to 512 nodes, depth 48 and 2 MiB; canonical strings/history add bounded memory overhead. This is not a durable crash-recovery journal or distributed transaction. A lost acknowledgement after a pointer swap cannot imply rollback: inspect status before retrying.

Revision hashing excludes save timestamps and normalizes UUID/reference identities to ordered tree indices. Names, class, child order, source, properties, attributes, reference targets, and negative zero remain significant. This permits semantic revision comparison across independent clones/restores while preventing an unrelated content edit from being overwritten. SHA-256 uses Web Crypto, requiring a secure browser context (Arena HTTPS or localhost).

### `sbox_run_scenario`

Actions: `run` with `scenario`, `replay` with a prior `artifact`, or `cancel`. `cancel` terminates the shared isolated Worker, which may also be serving an ordinary probe. Running a scenario requires live Play/Interactive Worker to be stopped. It never edits the editor. Replay uses the artifact's disposable input snapshot, **not** the current editor, and never applies that snapshot to the editor.

Scenario grammar:

```json
{
  "version": 1,
  "seed": 42,
  "ticks": 180,
  "events": [
    { "at": 0, "type": "move_to", "position": [0, 3, 10] }
  ],
  "assertions": [
    { "at": 0, "kind": "exists", "path": ["Workspace", "KoinEmas"] },
    { "at": 1, "kind": "position", "path": ["Workspace", "Player1", "HumanoidRootPart"], "position": [0, 4.1, 0], "tolerance": 0.6 },
    { "at": 180, "kind": "property", "path": ["Players", "Player1", "leaderstats", "Coins"], "key": "Value", "expected": 10 },
    { "at": 180, "kind": "absent", "path": ["Workspace", "KoinEmas"] },
    { "at": 180, "kind": "no_errors" }
  ]
}
```

This example targets the included demo. Paths are arrays of child names, excluding the root `game`; duplicates are ambiguous and fail, not guessed. An `absent` assertion passes only for a missing path, not an ambiguous one.

- `seed` is an initial uint32 Lua-math seed; project scripts can subsequently change it.
- `ticks`: 0–600; fixed scheduler step 1/60 s with the existing lightweight physics substeps at 1/120 s. Virtual `time()` and `tick()` begin at zero; this is not a wall-clock epoch.
- Events: at most 128, ordered nondecreasing by `at`, ties preserve array order. Types: `move_to` with finite three-number position, `input` with WASD keys, `jump`, or `click` with path. No teleport operation is provided. Jump/click rejection is an action failure; movement acceptance is not arrival.
- Tick 0 observes the launched world's initial state after its tick-0 events. For each later tick, advance simulation first, apply that tick's events, flush host events, then evaluate that tick's assertions. The Worker yields periodically to its event loop; simulated duration is independent of wall-clock speed.
- Assertions: 1–128, each evaluated once at the requested tick. `exists`, `absent`, `property`, `attribute`, `position`, `no_errors`, and literal `log_contains`. Scalar property/attribute expectations are finite numbers, strings, booleans or null; no arbitrary Lua/JS expression or regex is evaluated. Position uses Euclidean distance and explicit tolerance. Property observation uses a bounded safe property allowlist.
- Startup log matches and errors are observed before scripts launch, so log-buffer eviction cannot turn a missing early record into false evidence. `log_contains` observes bounded emitted messages up to the requested tick, not unlimited untruncated stdout.
- Any observed runtime error, resource exhaustion, action failure or failed assertion prevents `scenario.verdict:"passed"`. Assertion evidence, indices, ticks, counts, status consistency and verdict consistency are validated by the parent. Empty assertion sets are rejected; successfully starting Play is not a passing scenario.
- A parent-owned watchdog terminates the disposable Worker on timeout or cancellation, including a hung nested coroutine. No main-thread or native fallback. Default deadline is 10 seconds, configurable from 50 ms to 15 seconds; high-cost scenarios may legitimately time out before all simulated ticks run.
- Existing probe input/output limits apply: 2 MiB, 512 nodes/depth 48, bounded scripts/logs and logical runtime resources. Runtime growth must still fit output bounds; this is not full JavaScript/browser heap containment.

### Replay evidence

A completed observation can return a versioned artifact containing the original input document/revision, scenario, contract identifier, and expected observation digest. This includes project source: treat artifacts as confidential when appropriate. The Stage 6 audit used `snbx-fixed-step-v1`. **Stage 7 compatibility update:** the current runtime uses `snbx-fixed-step-v2` for the revised realm/respawn semantics and rejects old v1 artifacts; regenerate baselines after reviewing those changes. Scenario grammar remains version 1.

Replay revalidates grammar, bounds, contract and input revision, then runs a fresh disposable Worker. It compares a SHA-256 digest of canonical final state, scenario evidence, emitted retained logs with virtual timestamps, and log-retention summary. Wall-clock elapsed time, Lua memory measurements and random internal node UUIDs are not compared. A replay reports `matched`, `diverged`, or `incomplete`; it does not silently update the expected baseline. A failed scenario can also replay consistently: **matched is not synonymous with passed**. Timeout/cancellation without a complete observation returns no baseline artifact.

Artifacts are caller-provided data, not cryptographically authenticated test evidence; a caller can replace its own expected digest. The contract identifier is not a pinned hash of every engine/dependency binary. Future runtime changes need re-baselining/version review; repeatability is best effort within the stated emulator contract, not universal deterministic replay. Top-level `gameplayVerdict` remains `not-evaluated` for native gameplay and `nativeStudioVerified` remains false.

## Audit findings and repairs

- Initial transaction callback captured the signal of its first request; removed that capture so later previews do not inherit a stale cancellation. Cancellation is checked by the transaction manager at asynchronous boundaries and before swap.
- Prevented callers from modifying a retained commit plan through the returned preview document.
- Added final optimistic checks around preparation/commit, one-operation locking, external-edit refusal, and bounded undo history regression coverage.
- Moved scenario observation before script startup to retain early log-match/error evidence even when subsequent output evicts the record. Removed preexisting controller logs from scenario matching so stale prior-run output cannot satisfy a new assertion. Both cases have regressions.
- Added explicit resource-exhaustion evidence and parent-side validation of assertion indices, verdicts and status/error-counter consistency; a superficially successful malformed Worker response is rejected.
- Cloned scenario specifications before Worker dispatch so later caller mutation cannot change the parent's expected assertion schema.
- Captured diagnostic logs synchronously with the document, before asynchronous hashing.
- The development audit harness initially read an old token after a Vite restart. It now uses the newest startup credential and reports discovery authentication failure explicitly. No token is stored in committed files or repeated in this report.

## Acceptance evidence

| Check | Result |
|---|---|
| TypeScript typecheck | PASS |
| Full `SBOX_REQUIRE_LUAU=1 npm test` — 20 test commands | PASS |
| Production build | PASS; existing large-chunk warning remains |
| `git diff --check` | PASS |
| Transaction preview/commit/undo/redo, conflict, failed edit, cancelled preview, returned-plan tampering, bounded history | PASS |
| Fixed-step actual Lua/physics coin collection, early-position assertion, coin removal, +10 Coins, repeatable snapshots/logs | PASS |
| Invalid grammar, negative-zero revisions, forged assertion evidence, malformed Worker result, corrupted replay input | PASS |
| Actual browser: authenticated REST → WebSocket → built Worker; matched/diverged replay; unchanged editor | PASS on development and production |
| Actual browser: UI tree swap/undo/redo, hung-Worker deadline, explicit cancellation, successful recovery, no page errors | PASS on development and production |
| Actual Roblox Studio/native gameplay | NOT VERIFIED — unavailable on this host |

Final hung-Worker responsiveness: **151 page timer ticks on production, 144 on development** during the 1.5-second watchdog case; explicit cancellation and subsequent recovery also passed.

Persistent tests: `npm run test:stage6` and `tests/stage6.browser.mjs`. Full-suite/build logs: `/tmp/stage6-tests.log`, `/tmp/stage6-build.log`. Browser logs: `/tmp/stage6-browser-dev.log`, `/tmp/stage6-browser-production.log`.

**Completion boundary:** the supported emulator Stage 6 agent workflows are implemented and audited. Native debugger breakpoints/locals, native edit rollback, durable transaction journals, arbitrary expression assertions, multiplayer/network replay and cross-platform deterministic replay are not implemented or claimed. Native acceptance remains open from Stage 5. Stage 7 requires separate approval.
