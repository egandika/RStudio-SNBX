# Stage 3I — Destroy subtree preflight checkpoint

Date: 2026-12-02. Stage 3 remains incomplete; Stage 4 has not started.

## Research and reproduction

Reviewed official Instance:Destroy documentation via GitHub:
https://github.com/Roblox/creator-docs/blob/main/content/en-us/reference/engine/classes/Instance.yaml
Destroy removes/locks Parent, disconnects connections and destroys children.
The resource limits here are sandbox constraints, not native Roblox quotas.

Initial regression built a host-owned root with 4096 children (4097 nodes total).
Script-scoped Destroy proceeded instead of rejecting before mutation. Existing
code marked the root destroyed and emitted Destroying before examining children.
The same recursive implementation had no subtree-depth guard.

## Implementation and exact scope

Before the first destroyed flag or Destroying event, script-scoped Destroy now
iteratively preflights its current subtree with a depth-sized traversal stack:

- At most 4096 nodes including the receiver.
- At most 128 levels including the receiver (root-only depth is 1).
- Failure uses the existing structured-data resource error and monotonic hit
  counters, so Worker supervisors detect even pcall-swallowed violations.
- Already-destroyed receivers remain no-ops and do not scan descendants.
- The normal recursive destruction implementation and synchronous event order
  remain unchanged. Each nested Destroy invocation rechecks its subtree; there
  is no global bypass flag that a reentrant callback could inherit. Worst-case
  repeated preflight work is bounded by node count times depth for a static tree.
- The capability manifest exposes destroyTreeDepth=128; node limit reuses the
  existing treeQueryNodes ceiling. Tests assert depth-manifest consistency.

Host/editor unscoped Destroy remains unrestricted and recursive. This change is
not an iterative rewrite of all destruction and does not solve host stack safety.

## Audit evidence

- Initial expected failure: missing exception for 4097-node scoped destruction.
- Unit audit: oversized node/depth trees rejected before flags, parent changes or
  Destroying/ChildRemoved events; exact 4096-node and 128-level trees succeed.
  Normal preorder Destroying events, reentrant self-Destroy, idempotence and
  final parent removal remain intact. Failed-tree host cleanup runs outside scope;
  deep chain cleanup is explicitly bottom-up.
- Real Wasmoon test: inherited 129-level subtree is refused via pcall, Parent and
  destroyed flag remain unchanged; normal small subtree destruction succeeds;
  resource snapshot records the denial.
- `SBOX_REQUIRE_LUAU=1 npm test`: all 15 suites passed. TypeScript check and build
  passed; existing bundle-size warning remains. `git diff --check` passed.
- Chromium development: both disposable and Interactive Worker tests create an
  unparented 129-level subtree, catch Destroy failure with pcall, and still end
  resource_exhausted. Probe also asserts data.limitHits>0. General regressions
  passed: parent responsive (151/291 ticks), runaway timeout, stop/restart,
  instance/data floods, movement 8 studs, physical coin +10, editor unchanged,
  no page errors. No production-browser run for this checkpoint.

## Limitations and remaining work

Preflight is not a transaction against arbitrary callbacks. Native host callbacks
can mutate a subtree during Destroying; a later nested preflight or other error
can then occur after earlier destruction. This work guarantees quota rejection
before mutation for the initially inspected static subtree, not rollback of
callback side effects or every possible exception. Lua callbacks are dispatched
through the existing scheduler; no new callback isolation guarantee is claimed.

Sibling-array scans/removal, recursive Clone copying, hierarchy event work,
physics and serialization still need audit. Host/editor destruction can still
be expensive or overflow on very deep trees. There is no total browser heap
bound; legacy Play remains cooperative and safeForUntrustedCode remains false.
