# Stage 2B — progress audit (2026-12-02)

> Historical intermediate checkpoint, superseded by [STAGE_2B_AUDIT.md](STAGE_2B_AUDIT.md). The CoinManager acceptance failure and collision issues listed here were subsequently fixed and retested.

Status: INCOMPLETE. Stage 3 is not authorized. No push/merge performed.

## Verified this pass

- Native API wrong-property-type regression in strict/default mode: valid Vector3 assignment passes, string assignment fails.
- Direct contextual `require(script.Parent.Counter)` propagates module return types; a changed module changes context hash and produces the expected caller error.
- Errors inside a ModuleScript map to its internal module file and original script ID/line.
- Editor sends inert hierarchy/source snapshots and refreshes on hierarchy/module edits. Other-module errors are not attached to the current Monaco model.
- Browser audit exposed an integration bug: server discarded context. Fixed endpoint forwarding; real Chromium fail/pass, markers, rapid correction, scope banner and page-error checks pass.
- Native multiline diagnostics previously produced infrastructure_error for valid analyzer output (`but got`, `this is because`). Parser now accepts those diagnostic continuations, without ignoring arbitrary output.
- Runtime EasingStyle/EasingDirection/PlaybackState now use EnumItem identities, including completion callback arguments. TweenInfo defaults preserve EnumItem values, use an immutable handle rather than a mutable copied Lua table, reject wrong enum/string arguments, and expose typeof TweenInfo. Added Lua regressions for these contracts. Easing formulas cover the declared styles; native numerical parity is not independently verified.
- `npm run build`: passed.
- `SBOX_REQUIRE_LUAU=1 npm test`: all nine suites passed, including new Roblox analysis suite.
- `git diff --check`: passed.
- Chromium diagnostics audit: passed after fixing context forwarding.

## Open acceptance failures / limits

- Default demo CoinManager does NOT yet pass strict native API analysis. Explicit probe yields errors for inferred setupPlayer callback signature, WaitForChild returning generic Instance, optional hit.Parent versus Model, and dynamic leaderstats Coins lookup. Gameplay regression still reports coin +10, but that is not a static-analysis pass. Do not suppress these diagnostics with any/nocheck or claim completion.
- Roblox magic refinements/literal child method lookup are not fully implemented. Generic fallback for jobs without literal specialization can lose class specificity. Dynamic factory support requires further work.
- Context class/property shadowing, duplicate names, cycles, resource stress and complete source-directive behavior need broader audit.
- Runtime remains Wasmoon/preprocessor, not a native Luau VM. Advanced Luau acceptance is not a Play guarantee. Tween scheduler repeat/delay/native parity remains bounded, not fully audited.
- Native Studio/gameplay verification not performed. API definitions are pinned, not necessarily current Roblox engine behavior.

## Reproduction

- `npx tsx tests/robloxAnalysis.test.ts`
- `SBOX_REQUIRE_LUAU=1 npm test`
- `npm run build`
- Browser: run Vite dev server on 4173; run `tests/diagnostics.browser.mjs` with PLAYWRIGHT_MODULE, CHROMIUM_EXECUTABLE and required system library paths configured locally.

Pinned definitions: luau-lsp commit 0de6a18a0259de9596264e925c1bb4e12ad754e8, SHA256 8aba2dc66d16a620e5dd286129c7cbe45608a5690befa2310d0b8f5b917dc7d3; MIT license vendored alongside definitions. Official Roblox creator-docs TweenInfo.yaml was rechecked this pass: immutable fields; defaults time 1, Quad, Out, repeat 0, reverses false, delay 0. Current docs mention additional Bezier/Spring styles rejected by TweenInfo; this mock exposes the pinned supported set rather than claiming full live enum parity.
