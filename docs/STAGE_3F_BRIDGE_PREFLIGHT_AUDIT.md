# Stage 3F — bridge result-handle preflight checkpoint

Date: 2026-12-02. Stage 3 is still incomplete. Stage 4 is not started.

## Research and reproduced defect

Reviewed official creator-docs `Vector3.yaml` via GitHub. `Vector3.Unit` is a
normalized copy, so property access cannot be assumed allocation-free.
Source: https://github.com/Roblox/creator-docs/blob/main/content/en-us/reference/engine/datatypes/Vector3.yaml

Existing generic method/constructor calls already checked handle capacity before
execution, but arithmetic and getter paths only rejected inside `reference()`
after computing a result. A fake bridge regression fills all 10000 handle slots
and instruments a Vector3 operand: addition invoked its allocating implementation
once before throwing. The initial regression failed with `1 !== 0`.

## Fix and semantics

- Arithmetic except equality checks result-handle capacity before dispatch.
- Property reads check capacity before getters execute. This deliberately fails
  closed at saturation, even for scalar reads and reads of existing handles.
- Signal subscription checks handle capacity before Connect/Once installs a
  listener. Existing subscription-count checks remain in force.
- Equality still works at saturation because its result is a boolean literal,
  not a registered result handle. This is not a promise of zero transient JS
  allocations inside equality implementations.
- All preflight denials increment the existing monotonic allocation limitHits,
  inspected by Worker routes even if Lua catches the exception.

The runtime retains handles until disposal. These are sandbox limits, not native
Roblox limits, and conservative saturation behavior is intentional.

## Verification

- Real-Lua integration plus instrumented fake bridge: at full capacity arithmetic
  and getter invocation counters remain zero, subscription attaches no listener,
  and equality succeeds. The fake bridge is used specifically to observe JS
  invocation order; it is not represented as a native Studio test.
- `SBOX_REQUIRE_LUAU=1 npm test`: all 13 suites passed after runtime changes.
  The extra subscription/equality assertions were then added and the affected
  real-Lua/fake-bridge suite rerun successfully.
- `npm run typecheck`, `npm run build`: passed; existing bundle-size warning remains.
- Chromium development disposable/live Worker regressions passed: parent responsive
  (151/293 ticks), runaway timeout, restart, caught instance/data floods rejected,
  movement 8 studs, physical coin +10, editor unchanged, no page errors.
- No new production-browser run for this checkpoint. The production build passed;
  previous production smoke evidence is recorded separately in Stage 3E.

## Remaining scope

This closes a result-handle preflight gap, not total-memory control. Internal
service/datatypes/physics allocations, multi-object transient arithmetic, host
serialization and inherited world data still require further audit. Main-thread
legacy Play remains cooperative, Workers remain opt-in, native Studio behavior
is unverified, and `safeForUntrustedCode=false` remains unchanged.
