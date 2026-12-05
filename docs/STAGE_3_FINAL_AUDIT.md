# Stage 3 — final execution-isolation and resource-control audit

Date: 2026-12-02. **Stage 3 implementation and acceptance audit are complete for
this documented contract. Stage 4 has not started and requires approval.**
No commit, push or merge was performed for this checkpoint.

This is not a claim of perfection, hostile-code safety, a total browser-memory
quota, native Luau execution or native Roblox Studio fidelity. Those claims are
explicitly false/unverified in the capability manifest. Reports 3A–3I are
historical checkpoints; their then-current incomplete/opt-in statements are
superseded here, not retroactively represented as having passed final criteria.

## Accepted execution contract

- Primary UI **Interactive Worker** and agent `sbox_playtest_control` action
  **play** execute the authoritative world, Lua state, bridge, module cache,
  scheduler, physics and character controller in a real dedicated Worker.
  `worker_play` is an alias. There is no automatic main-thread fallback.
- **Legacy Play (trusted)** / **legacy_play** is an explicit compatibility option,
  including existing multiplayer functionality. Its `LuaEngine` resources remain
  labeled main-thread-cooperative, not independently terminable. Existing legacy
  inspection/bot tools are labeled accordingly; Worker users inspect status and
  issue typed commands instead of receiving a fake synchronous world proxy.
- Capability contract version **2** records defaultPlayTarget and explicit legacy
  opt-in. The execution subsection describes LuaEngine/legacy behavior; dedicated
  Worker sections and each session's resources describe the actual isolation.
  The `play` default is an intentional API behavior change: old automation using
  legacy bot/console tools must explicitly request `legacy_play`.
- Default standalone Worker mode remains trusted-project-only and single-world;
  it does not implement native Studio or multiplayer isolation. `playing`,
  `completed`, compiler success and command acceptance are not scenario verdicts.
  `safeForUntrustedCode=false`, `studioVerified=false`, `verdict=not-evaluated`.

## Closure against the original Stage 3 blockers

| Original criterion | Implementation and evidence | Outcome |
| --- | --- | --- |
| Real execution outside editor main thread | Authoritative disposable/live Workers; UI/agent default routed there; real browser movement/coin execution; legacy never substituted on failure | Passed |
| External deadlines and explicit outcomes | Probe deadline/cancel; live startup/heartbeat/frame-progress/lifetime watchdogs; parent terminate independent of a hung nested coroutine | Passed |
| JS world/payload/queue controls beyond Lua memory | Pre-constructor Instance quota, Clone/data preflight, bounded tag/tween/handle/subscription storage, structured data/query/destruction controls, pre-copy serialization/wire limits, event byte queue, ACK/command backpressure | Passed as logical/count/work controls, not total heap measurement |
| Recovery/stale sessions/floods | Supervisor unit regressions; immediate startup stop/restart; pcall-hidden instance/data/Clone/Destroy violations; event byte flood; malformed/deep/cyclic payloads; command flood | Passed |
| Isolated and concurrent browser stress, responsive editor | Probe/live Chromium tests, concurrent probe runaway + moving live world, diagnostics running in parallel, production bundled runaway/correction/restart | Passed in tested Chromium environment |

There are no outstanding reproduced failures in this acceptance matrix. Passing
finite tests is evidence, not a proof that no bugs exist on all browsers/projects.

## Additional fixes made during final closure

1. **Before-JSON validation.** `assertWireBudget` bounds plain wire payload bytes,
   depth (160) and visited entries (100000) before stringify/structured clone.
   It counts UTF-8 and escaping conservatively without allocating an unbounded
   encoded copy, rejects cycles, accessors, unsupported objects, sparse oversized
   arrays and custom array toJSON. Shared acyclic data is accepted. This protects
   parent input, Worker replies, frame/result checks and typed commands; the
   tighter 2 MiB/2 KiB protocol ceilings still apply. It is not a universal safe
   serializer for arbitrary proxies or hostile JavaScript in the editor realm.
2. **Pre-copy Worker snapshots.** Optional serialization limits check the live
   tree before GetDescendants/recursive serialization, check attribute-map counts
   before copying, and measure runtime property/attribute values before encoding
   nested tables. UI/agent Worker entrypoints and Worker frame/final snapshots use
   512-node, depth-48, 2 MiB limits. Existing unbounded editor save/export entrypoints
   retain their behavior; their fidelity/hardening belongs to Stage 4, not this
   Worker execution guarantee. Final wire validation also checks encoded overhead.
3. **Clone depth/work.** Script Clone adds a 128-level ceiling before construction;
   inspected children are bounded even if non-Archivable. Accepted copies preserve
   existing semantics. The recursive copy implementation is guarded for script
   use, not rewritten into a general host/editor stack-safe clone service.
4. **Sibling-array operations.** Reparent checks old/new sibling-list ceilings
   before removal/insertion. Destroy also checks the receiver's external sibling
   list before setting its flag. This avoids a quota error after the first flag
   when removing from an oversized inherited host parent. Exact query and static
   Destroy/Clone guarantees are in earlier audits. Callback side effects do not
   acquire transactional rollback semantics.
5. **Host event bytes and ownership.** Pending events have a 2 MiB cumulative
   logical-payload cap in addition to 2048 records. Each event is checked against
   64 KiB/depth/entry bounds before retaining a cloned structured payload; later
   sender mutation cannot grow/change that queued payload. Instance identities
   remain references. Queue bytes are released on drain/dispose. Drop counters are
   inspected by both Workers. Snapshot exposes pendingHostEventBytes and its cap.
6. **Pre-result bridge inspection.** Plain-value detection no longer allocates an
   unbounded Object.values array before measurement. Legitimate accessor-based
   connection objects remain handles instead of being traversed as value tables.
7. **Default target and stop reporting.** Agent play now selects the Worker;
   explicit legacy_play preserves compatibility. Generic stop reports stopped
   Worker state when stopping that target, not a misleading legacy edit state.

## Resource summary

| Area | Current policy |
| --- | --- |
| Lua allocator | 32 MiB tracked; excludes JS/WASM reservation |
| Script instances | 2048 lifetime engine creations; 384 in both Worker routes |
| Script structured writes | 4 MiB cumulative conservative logical bytes; no refund |
| Values/transfers | 64 KiB logical value; 512 KiB bridge transfer; depth 24 / 4096 entries |
| Hierarchy queries | 4096 inspected nodes/results; full-name 512 KiB logical output |
| Destroy / Clone | 128 levels for script operations; subtree preflight before initial mutation/allocation |
| Tags / tweens | 128 active tag names, 1024 associations, 128 UTF-8 bytes/name; 256 lifetime tweens, 32 goals |
| Handles / subscriptions | 10000 / 2048 lifetime session ceilings |
| Scheduler / host events | 2048 scheduler records; 100 queued resumes/pump; 2048 events and 2 MiB pending logical payload |
| Worker documents | 2 MiB / 512 nodes / depth 48 |
| Interactive transport | 5 Hz; one ACK-controlled frame in flight; 16 pending commands; 2 KiB command/reply; 2s command deadline |
| Deadlines | Probe <=15s including startup; live startup 10s, heartbeat 2.5s, frame progress 5s, session 120s |
| Logs/source | Engine 2000 logs x4096 chars, source 256 KiB; Worker paths use tighter log/frame bounds |

These controls have distinct accounting semantics, not one additive measurement
of retained process memory. Conservative rejections are intentional and do not
represent native Roblox quotas. The manifest/source remains authoritative for
individual limits and downward-configurable options.

## Final test evidence

- `SBOX_REQUIRE_LUAU=1 npm test`: **all 16 suites passed**, including the pinned
  native diagnostics tests (not skipped), real Wasmoon, multiplayer/remote legacy
  regressions, supervisor races, and new Stage 3 closure regressions.
- `npm run typecheck`, final `npm run build`, `git diff --check`: passed. The build
  retains its existing large-bundle warning; no claim that bundle optimization
  or all-browser performance has been completed.
- Development Chromium expanded probe/live audits: caught Instance/data/Destroy/
  Clone quota failures, output-depth growth and event-byte flood all classify
  resource_exhausted. Parent remains responsive; stop/runaway/recovery succeed;
  physical movement about 8 studs and coin +10; editor unchanged, no page errors.
  The real agent default play/stop route also leaves the legacy controller in edit.
- Concurrent browser stress: a runaway probe times out while the live world moves
  about 7.87 studs and advances 11 frames; 64 simultaneous commands produce
  16 accepted / 48 rejected. Immediate startup cancellation/restart and probe
  recovery pass, editor remains unchanged. Repeated while native/Monaco diagnostics
  run in another Chromium test: about 8.4 studs, 11 frames, same 16/48 split,
  329 parent timer ticks; diagnostics fail/correct/pass and no page errors pass.
- Production build: bundled Worker/WASM probe and live UI smoke pass. Additional
  **UI-only adversarial production test** edits a real Monaco script to start a
  runaway nested coroutine, observes parent termination and 286 responsive-parent
  ticks (333 on the final rebuilt-bundle rerun), corrects source, restarts successfully, sees the printed recovery marker,
  stops/closes, and reports no page errors. This test imports no dev source modules.

Tests are `tests/isolatedPlaytest.browser.mjs`, `tests/liveWorker.browser.mjs`,
`tests/stage3.browser.mjs`, `tests/stage3.production.browser.mjs`, and
`tests/diagnostics.browser.mjs`. Set PLAYWRIGHT_MODULE, CHROMIUM_EXECUTABLE and
LD_LIBRARY_PATH for the local Chromium installation. Source-import tests use the
dev server on 4173; production tests use SBOX_BROWSER_URL pointing to the built
preview (4174 in this audit). SBOX_PRODUCTION_ONLY=1 selects the UI-only branches
of the existing probe/live tests; the separate adversarial production test has
no dev-import branch.

## Research informing the implementation

- Roblox creator-docs Instance: Clone/Archivable/internal references, Destroy
  lifecycle, descendant and ancestor query contracts; native attribute restrictions
  versus the existing sandbox nested-attribute extension.
  https://github.com/Roblox/creator-docs/blob/main/content/en-us/reference/engine/classes/Instance.yaml
- MDN structured clone: postMessage copies data and must not be treated as a
  shared bounded reference. Validation should precede the copying boundary.
  https://github.com/mdn/content/blob/main/files/en-us/web/api/web_workers_api/structured_clone_algorithm/index.md
- MDN terminate: immediate stop offers no cleanup opportunity. Parent recovery
  therefore does not depend on the Worker running finally/dispose callbacks.
  https://github.com/mdn/content/blob/main/files/en-us/web/api/worker/terminate/index.md
- Earlier checkpoint audits document Wasmoon allocator/hook research and the
  difference between Lua memoryMax and JS/browser/WASM reserved capacity.

## Explicit non-guarantees / handoff

- Not an OS process/cgroup memory sandbox, network sandbox, security proof or
  promise that a Worker cannot exhaust the browser process. These require a
  stronger execution service/browser-origin policy and separate security review.
- No total JS/browser heap accounting; transient native/serialization/physics/GPU
  work is controlled by inputs/counts/termination, not measured as heap bytes.
- Explicit legacy execution and host/editor code are trusted; their arbitrary
  synchronous operations cannot be terminated by the Worker supervisor.
- Callback-induced mutations/exceptions are not rolled back atomically. No new
  multiplayer/server-client security or native Studio equivalence is claimed.
- Save/import/export fidelity and loss reporting are **Stage 4**, native backend
  verification **Stage 5**, richer scenario debugging **Stage 6**, multiplayer
  semantics **Stage 7**, and broader CI/performance hardening **Stage 8**.

Approval to start Stage 4 is the next decision. Do not interpret this closure as
permission to silently start that stage or as a change to safeForUntrustedCode.
