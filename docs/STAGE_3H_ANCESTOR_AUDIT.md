# Stage 3H — ancestor scan and reparent cycle-check checkpoint

Date: 2026-12-02. Stage 3 remains incomplete. Stage 4 has not started.

## Research and reproduction

Reviewed official Instance:IsDescendantOf documentation via GitHub:
https://github.com/Roblox/creator-docs/blob/main/content/en-us/reference/engine/classes/Instance.yaml
It tests the ancestor relationship and is paired with IsAncestorOf. The work
ceiling here is a sandbox resource constraint, not a native Roblox limit.
This change does not claim full API argument-validation parity (including nil).

The initial reproduction used a host-owned chain of 4200 descendants. Scoped
ancestor queries did not raise the expected work-limit error. These methods were
already iterative, but could traverse an arbitrarily deep inherited host tree.
Parent assignment reused the same unbounded IsDescendantOf scan for cycle checks.

## Implementation

A shared private iterative ancestor scan now checks the existing 4096-node
script-scoped query ceiling before inspecting each node. It serves:

- FindFirstAncestor, FindFirstAncestorOfClass, FindFirstAncestorWhichIsA;
- IsDescendantOf and, through it, IsAncestorOf;
- sandbox GetDataModel (includes the receiver in its scan).

The three FindFirstAncestor methods and IsDescendantOf start at Parent, not the
receiver. Early matches remain valid, even on a deep tree. Unscoped host/editor
calls remain unrestricted. Each call has its own work ceiling; reads do not
consume the cumulative structured-data write budget. Exceeding the ceiling
increments data.limitHits and aggregate allocation hits.

Parent already runs cycle detection before removing the old parent, inserting
into the new parent or emitting property/child events. Applying the bounded scan
therefore rejects over-budget cycle checks before any hierarchy mutation. This
is conservative: even an otherwise valid reparent can be refused when proving
absence of a cycle would require more than 4096 inspected ancestors.

## Audit and verification

- Initial failing regression: missing expected exception for deep ancestor scans.
- Extended tree-query unit audit covers all six query entry points, exact
  4096/4097 ancestor boundaries, early matches, self-exclusion and unrestricted
  host traversal. Rejected deep reparent preserves the old parent/child list and
  fires no ChildRemoved/ChildAdded/Changed events. Ordinary shallow cycle
  rejection also remains atomic.
- Real Wasmoon integration obtains a deep host leaf through an Instance-valued
  sandbox attribute (an existing extension). Six oversized queries plus reparent
  are caught by pcall; at least seven data hits are recorded. Early Folder match
  succeeds and failed reparent leaves Parent unchanged. Cleanup is performed
  bottom-up outside script scope, not through a deep recursive Destroy call.
- Final `SBOX_REQUIRE_LUAU=1 npm test`: all 14 suites passed, including existing
  remote/player behavior and native diagnostics. TypeScript check and production
  build passed; existing bundle-size warning remains. `git diff --check` passed.
- Chromium development probe/live Worker regressions passed: parent responsive
  (151/296 ticks), timeout, stop/restart, caught instance/data floods rejected,
  movement about 8.13 studs, physical coin +10, editor unchanged, no page errors.
  Oversized-tree coverage is unit/real-Lua integration, not Worker input: Worker
  documents are capped at 512 nodes. No production-browser run for this checkpoint.

## Remaining work

This is not a complete hierarchy-mutation budget. Sibling-array removal, child
insertion, Destroy/Clone recursive copying, event-triggered/reentrant host work,
physics and serialization still need audit. Repeated queries have no cumulative
work counter beyond existing execution limits and Worker deadlines. No total
heap bound or untrusted-code safety guarantee is established. Legacy main-thread
Play remains cooperative; safeForUntrustedCode remains false.
