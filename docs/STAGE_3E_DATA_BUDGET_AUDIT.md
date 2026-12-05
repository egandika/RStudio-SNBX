# Stage 3E — structured-data checkpoint

Date: 2026-12-02. Stage 3 remains incomplete; Stage 4 is not started.

## Research and scope

Reviewed Roblox creator-docs `Instance:SetAttribute` via GitHub: nil removes an
attribute and unsupported types raise errors. Existing sandbox nested-table
attributes are retained as a sandbox extension, **not** claimed as native Roblox
attribute fidelity. Native naming restrictions are not implemented by this work.

## Implemented limits

- Each LuaEngine owns a downward-configurable `maxScriptDataBytes`, default 4 MiB.
  `resources.allocations.data` exposes used, limit and monotonic limitHits.
- This is **conservative cumulative logical payload accounting**, not retained heap
  bytes. Numbers/nil/bools cost 8, strings 16 plus UTF-8 bytes, structured objects
  32 plus 32 per key and UTF-8 key bytes; known runtime references cost 64.
  Repeated writes consume budget; deletion/Destroy does not refund it.
- Attribute writes and creation of named property/attribute signals are charged
  before storage. Attribute and signal-name maps are capped at 128 entries each
  for script-scoped creation; names have a 128 UTF-8-byte ceiling. Existing names
  are reusable. Attribute deletion remains possible when budget is exhausted.
- Script property string setters are charged before mutation, including Name and
  StringValue.Value. General payloads are limited to 64 KiB logical bytes; Source
  uses its separate 256 KiB source ceiling (plus accounting overhead).
- Clone iteratively checks its Archivable subtree, then preflights attributes and
  readable/writable properties against the remaining data budget before any clone
  constructor. Successful preflight is charged conservatively before copying;
  unrelated later failures need not refund it. Oversized inherited host data is
  rejected rather than copied without bounds.
- Lua-side encode checks cycles, depth 24, 4096 entries and 512 KiB per transfer
  before Wasmoon conversion. Calls allow at most 64 arguments. JS decode also
  validates bounded structured input; reference serialization validates structured
  outputs. Shared acyclic values are accepted, cyclic values rejected. Sparse JS
  arrays with length over 4096 and accessor properties are rejected.
- Data limit hits contribute to aggregate allocation violations, so both Worker
  routes reject swallowed `pcall` violations as resource_exhausted.

## Reproduction and evidence

The initial real-Lua regression failed because a 5000-byte attribute was stored
with a requested 4096-byte budget. After implementation, tests verify atomic
attribute/StringValue denial, nil deletion, first Clone success and second Clone
budget failure, and cyclic/deep/wide table rejection.

- `SBOX_REQUIRE_LUAU=1 npm test`: all 13 suites passed, including native diagnostics,
  real Lua integration and new structured-data unit audit.
- `npm run typecheck`, `npm run build`, `git diff --check`: passed. Build retains
  existing large-chunk warning.
- Chromium dev: disposable and live Worker adversarial data-Clone floods caught
  by Lua pcall both end resource_exhausted; probe verifies data hits and fewer
  than 384 created instances. Existing runaway, restart, input, coin collection,
  editor immutability and no-page-error checks passed. Parent remained responsive
  (152 probe ticks / 296 live ticks); live movement about 8.93 studs.
- Chromium production bundle: existing isolated probe and Interactive Worker UI
  smoke checks passed. Production-only mode does **not** run the dev-import-based
  adversarial engine tests; those results above apply to development mode.

## Remaining limitations

This does not measure JS object overhead, browser heap, WASM reservation, GPU,
all service storage, every datatype allocation, physics, event transient data or
serialization buffers as one total-memory budget. Generic service methods and
arithmetic/constructor bridges still require further allocation audit. Existing
host/editor objects are not retroactively charged. Legacy Play is cooperative on
the main thread; Worker execution is opt-in. Nested attributes remain a semantic
extension; no native Studio comparison was performed. `safeForUntrustedCode=false`.
