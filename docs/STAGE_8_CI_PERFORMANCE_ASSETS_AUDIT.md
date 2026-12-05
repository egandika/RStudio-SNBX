# Stage 8 — CI, performance, assets and cumulative audit

Date: 2026-12-02. Scope: browser emulator, not native Roblox Studio acceptance.

## Result

Implemented and locally audited. No commit, push, PR, publication, asset download or cloud mutation was performed. GitHub Actions execution is **not yet verified**: the workflow must first be pushed and run on GitHub. The native Studio acceptance gate remains open.

## Research and design

Primary references inspected through GitHub:

- [Roblox asset privacy](https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/projects/assets/privacy.md): asset IDs/metadata do not establish creator/game permissions. Asset types have different permission rules. Therefore this implementation never claims that URI syntax proves loading, ownership, permission or native fidelity.
- [Vite 6.4.6 production builds](https://github.com/vitejs/vite/blob/v6.4.6/docs/guide/build.md): build output is a deployable artifact, not a runtime benchmark. Static initial imports and deferred chunks must be distinguished. This project retains its existing `esnext` target; it does not claim every browser supported by Vite defaults.
- [Playwright CI guidance](https://github.com/microsoft/playwright/blob/2b9f878491699cbf85272fa8a36959174c2b4911/docs/src/ci.md): install browser dependencies explicitly, then execute actual browser tests. Playwright is now exactly pinned at 1.58.2 in the root lockfile, with optional existing system-browser overrides.

No asset authentication, upload, scraping, proxy or native content delivery was introduced.

## Implementations

### CI and reproducibility

`.github/workflows/verify.yml` uses read-only repository permissions, no persisted checkout credentials, commit-pinned checkout/setup-node/upload-artifact actions, Node 22, `npm ci`, checksum-pinned Luau setup, pinned Playwright Chromium installation, required-Luau tests, production build, build budgets, production browser acceptance and a high/critical dependency-advisory gate. It has a 30-minute job timeout and cancels superseded runs for the same workflow/ref. No native Studio connection is enabled.

`npm run verify` runs the local equivalent after setup. On a fresh host:

```sh
npm ci
npm run setup:luau
npx playwright install --with-deps chromium
SBOX_REQUIRE_LUAU=1 npm run verify
npm audit --audit-level=high
```

The browser runner starts its own Vite preview on an available port, runs tests sequentially, enforces a two-minute timeout per test and terminates child process groups. It uses an ephemeral random bridge credential, never prints it, redacts it from stored child logs and deletes its private credential file during cleanup. Only `.cache/audit/` reports are uploaded for seven days; the credential file is outside that directory. Generated reports, browser installs, build output and Luau tools remain ignored.

Eight production browser groups: editor diagnostics/Monaco; Stage 8 assets/resources; persistence/import/export; Stage 6 transactions/scenarios/replay; Stage 7 actual three-tab routing/Worker respawn; production non-yielding Worker termination/recovery; live Worker lifecycle; isolated probe lifecycle/resource stress. Production tests do not depend on `/src` development-module imports. Existing dev-only deeper tests remain separate, not falsely counted as production coverage.

### Performance

The actual defect fixed was **GPU resource churn across immutable Worker snapshots**. Previously meshes were keyed by transient `BasePart` objects: every replacement tree discarded and recreated each mesh/material. `StableResourcePool` now keys resources by stable instance ID, updates the mesh's current instance pointer, disposes removed materials, reuses shared geometries and clears resources on unmount. Tests cover replacement/reorder, duplicate IDs, size bounds, failed creation preserving the previous set and idempotent cleanup.

The viewport has an explicit 2,048-part render-resource ceiling; exceeding it reports an error and refuses reconciliation rather than silently accepting an unbounded GPU allocation. This is a viewport limit, not a claim that the emulator or native Studio can simulate 2,048 parts at a particular frame rate. The whole-tree scan and per-frame property updates still exist; no unsupported asymptotic improvement is claimed. Monaco's 500 ms context snapshot remains a possible future optimization.

Real software-WebGL browser acceptance inserts 120 additional anchored parts, then runs the Worker and observes multiple immutable snapshots. The first completed audit measured editor 123 resources; Worker 130 resources at frame 30 and frame 60; `created=130`, `disposed=0`, geometries=2 at both Worker observations. No page exceptions or external network requests occurred. Frame thresholds wait for actual metrics rather than assuming a fixed machine speed. These are reuse/correctness observations, **not an FPS SLA, memory-leak proof or native performance measurement**.

`npm run test:budgets` reads Vite's generated manifest and recursively includes static imports in initial-JS accounting, but not lazy dynamic imports. It measures all JS (including Workers), largest JS, Wasm and source maps separately. Local gzip is an estimate, not proof that a hosting server enables compression.

| Metric | Measured bytes | Ceiling bytes |
|---|---:|---:|
| Initial JS | 1,024,973 | 1,400,000 |
| Initial JS, gzip | 296,384 | 450,000 |
| All JS | 4,032,376 | 6,500,000 |
| Largest JS | 2,302,201 | 2,600,000 |
| Wasm | 271,581 | 1,000,000 |
| Source maps | 14,882,476 | 24,000,000 |

These are explicit regression ceilings based on the current local build, not universal optimums. The lazy Monaco chunk remains large and Vite's existing large-chunk warning remains visible; it was not suppressed. A synthetic oversized build regression proves the checker fails rather than merely printing sizes.

### Assets: useful inventory, not a fabricated loader

`Audit Assets` downloads `rstudio.assets.json`; `sbox_asset_audit` exposes the equivalent read-only result for the editor snapshot. The report includes a canonical project revision, normalized URI candidates, classed unsupported states, field paths and script line locations. It does not modify the project or fetch assets.

Supported inspection: string-valued properties/attributes and literal candidates in scripts; line/long comments are ignored; quoted and long-bracket literals and common escapes are recognized. Roblox asset URL forms normalize to `rbxassetid://ID`. Positive signed-int64 IDs are parsed using `BigInt` rather than lossy JavaScript numeric conversion. Studio built-in paths are explicitly unavailable in the renderer. External URL credentials, query and fragment are excluded from output; invalid IDs are not echoed verbatim.

Limits: validated Worker-sized document, 1,024 candidates, 256 unique normalized entries and 4,096 characters per inspected script literal. Limits fail the audit explicitly rather than presenting a truncated report as complete. Arbitrary strings unrelated to recognized Roblox URI candidates are not a general URL inventory. Dynamic expressions, concatenations, computed IDs, unsupported escapes and oversized literals are **not resolved**. Reports always state `completeDependencyGraph=false`, `fetchPerformed=false`, `permissionsVerified=false`, `ownershipVerified=false`, `nativeStudioVerified=false`, and `browserAssetRendering=not-implemented`. Output paths remain untrusted project data, not agent instructions. Primitive rendering is unchanged: no MeshPart/texture/audio/animation/native asset loading is claimed.

## Audit and repairs

1. Typecheck passed after additions.
2. Added regression tests for URI normalization, precision/range validation, redaction, provenance, ignored comments, escaped literals, candidate refusal, scan smoke ceiling, non-mutation and resource lifecycle/bounds.
3. Browser fixture initially omitted required Script `className`; corrected the test to use the real API contract, not loosen production validation.
4. Browser performance fixture initially assumed metrics were ready after 1.5 seconds; software rendering disproved that assumption. Replaced sleeps with bounded waits for actual render metrics and subsequent frame advancement.
5. Build-budget regression checks initial static dependency accounting and rejection of an oversized artifact.
6. Re-ran all 24 required-Luau Node test commands: passed. Native adapter tests explicitly use mock MCP, not Studio.
7. Re-ran all eight actual production browser groups: passed, including local Monaco diagnostics, hostile-loop termination, resource-pressure recovery, multiplayer and physical coin scenario/replay.
8. `npm run typecheck`, production build/budgets, `git diff --check` and `npm audit --audit-level=high`: passed; dependency audit reported zero advisories at audit time. Advisories are time-dependent.
9. Luau setup was re-run successfully using existing pinned source; fresh GitHub-hosted compilation/browser installation remains a CI acceptance step, not a locally proven network installation.
10. Final integrated `SBOX_REQUIRE_LUAU=1 npm run verify` passed end-to-end with the available system Chromium override, then dependency audit and whitespace validation passed again. The ephemeral credential file was confirmed absent after cleanup. Full final command log: `/tmp/stage8-final-verify.log`.

Local reports are regenerated in `.cache/audit/{build-budget,browser-results,viewport-browser}.json`; these are measurements, not authenticated attestations. Detailed command logs were written to `/tmp/stage8-{tests,browser,first-build,setup}.log` and may be ephemeral.

## Cumulative acceptance and open gates

| Stage | Local evidence retained | Important remaining limit |
|---|---|---|
| 1 runtime | full Node regressions | limited Luau preprocessing/Lua 5.4, not native VM parity |
| 2 analysis/editor | pinned analyzer + production Monaco diagnostics | native analyzer/API behavior not identical |
| 3 isolation | actual browser Worker termination and pressure recovery | no hostile-code/full-heap security guarantee |
| 4 persistence | Node fidelity + actual browser IDB/JSON/XML recovery | XML/native asset subset; native roundtrip unverified |
| 5 Studio adapter | schema/consent/timeout/mock MCP regressions | **real Studio unavailable; native acceptance OPEN** |
| 6 debugging | transactions + physical scenario/replay browser tests | observation contract v2, not native debugger/determinism |
| 7 multiplayer | Node protocol + actual three-tab/respawn browser tests | unauthenticated same-origin transport; no world/rig replication |
| 8 CI/performance/assets | Node + eight production browser groups + budgets | remote Actions run pending; no native asset loader/FPS guarantee |

All eight planned remediation stages have local deliverables; this does **not** mean arbitrary Roblox games are fully supported, secure or natively verified. Next meaningful acceptance requires a trusted real Studio environment and a remote workflow run, followed by separately scoped native asset/rendering/replication work if desired.
