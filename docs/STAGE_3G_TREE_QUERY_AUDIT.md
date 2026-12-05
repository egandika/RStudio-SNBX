# Stage 3G — bounded Instance tree-query checkpoint

Date: 2026-12-02. Stage 3 remains incomplete; Stage 4 is not started.

## Research and reproduced issue

Reviewed official Instance:GetDescendants documentation via GitHub:
https://github.com/Roblox/creator-docs/blob/main/content/en-us/reference/engine/classes/Instance.yaml
It returns all descendants, unlike GetChildren which returns immediate children;
the API does not guarantee a particular descendant ordering. This implementation
preserves its existing preorder ordering and direct-child-first recursive search.
The resource ceilings below are sandbox constraints, not native Roblox limits.

Initial unit reproduction constructed a host-owned Folder with 4097 children.
A script-scoped GetChildren unexpectedly succeeded, copying the entire array
before the bridge could validate its size. Recursive GetDescendants and child
search also had no local work budget and relied on the JS call stack.

## Changes

While the existing script StructuredDataBudget scope is active:

- GetChildren checks child count <=4096 before slice allocation.
- GetDescendants checks <=4096 results before appending, and uses iterative
  preorder traversal with a depth-sized frame stack, not recursive calls or a
  width-sized work queue.
- FindFirstChild, FindFirstChildOfClass and FindFirstChildWhichIsA inspect at most
  4096 children per query. Recursive variants use iterative frames, preserving
  direct-children-first search within each subtree. Early matches still succeed.
- GetFullName allows at most 4096 path segments and 512 KiB logical UTF-8 string
  bytes (including 16-byte string accounting overhead). Checks occur before
  appending names/joining. It now pushes/reverses instead of repeated unshift.
- Denials increment data.limitHits and aggregate allocation hits, using the
  existing Worker failure detection. Read queries do not consume the cumulative
  write budget; work/output ceilings apply separately to each query.
- Capability manifest reports treeQueryNodes/treeQueryNameBytes; a regression
  asserts they match the implementation constants.

Unscoped host/editor queries retain unrestricted result sizes. Their descendant
and child-search traversal is now iterative as well. This does not retrofit a
world-size bound onto all host/editor code.

## Audit evidence

- Initial failing reproduction: missing expected exception on 4097-child query.
- Unit audit: wide queries rejected; a 4200-deep chain reports resource-limit
  errors rather than stack overflow for scoped descendant/search/full-name
  queries. Unscoped descendant/search calls complete iteratively. UTF-8 oversize
  names are denied, small-world result order/search/full names are unchanged.
- Real Wasmoon integration: an inherited host folder with 4097 children rejects
  four oversized queries inside pcall; early class lookup still succeeds;
  resource snapshot records at least four hits.
- `SBOX_REQUIRE_LUAU=1 npm test`: all 14 suites passed. Manifest equality assertions
  added afterward were rerun in the focused suite successfully.
- Final `npm run build` (including TypeScript checking) and `git diff --check`
  passed. Existing bundle-size warning remains.
- Real Chromium development probe/live Worker regressions passed: responsive
  parent (151/293 ticks), cancellation/restart, caught instance/data floods,
  movement about 8.13 studs and physical coin +10, unchanged editor, no page errors.
  These are general regression checks, not a 4097-node Worker test: Worker input
  remains capped at 512 nodes. Oversized inherited trees were tested in unit/Lua
  integration instead. No production-browser run was performed for this checkpoint.

## Remaining limitations

This is not a universal traversal/work budget. Ancestor queries, hierarchy
mutation, Clone copying, Destroy, physics, host serialization and other service
operations require further audit. Arbitrary repeated queries are bounded only
by existing execution/Worker deadlines, not a cumulative query-work counter.
No total browser heap bound or hostile-code guarantee is established. Legacy
main-thread execution remains cooperative; safeForUntrustedCode remains false.
