# Stage 4 — persistence fidelity and data-protection audit

Date: 2026-12-02. **Implementation and acceptance audit complete for the supported
formats below. Stage 5 is not started and requires approval.** No commit, push or
merge was performed. This is not a claim of perfect/native Studio roundtripping.

## Research and scope decisions

Reviewed:

- Roblox Instance.Archivable: native save/publish omits non-Archivable objects;
  cloning/editor backup and native save are not the same operation.
  https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/reference/engine/classes/Instance.yaml
- Roblox CFrame: translation plus a 3x3 orientation matrix, not merely three Euler
  angles. The native backend has not been executed here.
  https://github.com/Roblox/creator-docs/blob/14fd62529dd4ede439a75978804e9f0704465c2a/content/en-us/reference/engine/datatypes/CFrame.yaml
- rbx-dom XML v4 documentation (**community/unofficial**, not native verification):
  CoordinateFrame has 12 Float32 components; Vector3/float precision matters;
  Color3uint8 packs RGB bytes; Ref targets referents; ProtectedString whitespace
  must remain exact. Attribute binary blobs are a separate format, not XML tables.
  https://github.com/rojo-rbx/rbx-dom/blob/3cc6d4bbd5adf27eb9d508741878248873bff2c7/docs/xml.md
  https://github.com/rojo-rbx/rbx-dom/blob/3cc6d4bbd5adf27eb9d508741878248873bff2c7/docs/attributes.md

The safe response to an unsupported native class/property/blob is **refusal with
an explicit diagnostic**, not substituting Folder/default values or silently
removing data. Binary .rbxl/.rbxm, arbitrary native classes, native attribute blob
encoding and Rojo import are not implemented. The original file is untouched and
an unsuccessful import does not replace the editor. A real Studio comparison is
part of Stage 5, not invented evidence for this stage.

## Acceptance matrix

| Requirement | Implementation | Evidence |
| --- | --- | --- |
| Typed project roundtrip | Canonical tagged values, full CFrame components, typed enums, Instance graph references, -0, child order, Source/attributes | Exact serialized-root comparison across stringify/parse/load/save; reference identity assertions |
| No silent JSON loss | Reject unknown fields/properties/tags, dangling/external refs, invalid values, unsupported object/table shape and setter coercion | Reproductions and adversarial persistence unit tests |
| Explicit native/Rojo loss | Machine reports; strict default; explicit allowLossy; fatal data never bypassed | Native omission/quantization/precision tests; agent report-only and exported sidecar assertions |
| Safe import | Bounded plain JSON / bounded XML subset into detached staging; confirm before editor replacement | Unknown native content rejected; actual UI invalid-import preservation and supported reimport tests |
| Save/recovery protection | Validate first; atomic Current+Previous; revisions captured at snapshot time; no automatic corrupt fallback | Stale-tab and concurrent same-tree saves; quota-abort rollback; corrupt Current recovery; legacy migration |
| Integration/regressions | Actual browser files, IndexedDB, imported game play; existing Stage 1–3 and agent/server tests retained | All 17 suites, dev/production persistence browser audits, Worker/watchdog and native diagnostics regressions |

No reproduced failure remains open in this matrix. Unsupported native features
are deliberately refused, not described as successfully supported.

## Project JSON contract

`serialization.ts` persists writable implemented properties, attributes, child
order and Instance IDs/references. Event connections, coroutine/module execution
state, physics contact caches and arbitrary JavaScript fields are not project
persistence state. Nested tables are an existing sandbox extension, not native
Roblox attributes.

- Version-1 envelope remains readable. New output uses tagged CFrame `components`
  with all 12 numbers; the legacy position/rotation CFrame encoding is still read.
  New special-number tags preserve negative zero, including datatype components.
  Older clients lacking these additive tags must not be used to rewrite new files.
- Position/Rotation are derived aliases of BasePart.CFrame and are not redundantly
  written. If a legacy document supplies aliases, conflicting values are refused.
- CFrame retains an exact internal basis rather than reconstructing it from Euler
  angles; clone and translation preserve that basis. This supports finite matrix
  data transport, not a proof that any arbitrary matrix is physically meaningful
  or that every native CFrame operation is implemented.
- Missing old properties can use factory defaults. Unknown properties/fields are
  refused. Instance IDs must be unique; references must resolve. External runtime
  references cannot silently turn into null. Reference targets are type-checked
  for PrimaryPart/Character/LocalPlayer. Property families, including the specific
  Enum family, are checked on both save and load; a malformed in-memory property
  cannot be downloaded as a supposedly valid project.
- Non-finite scalar/datatype numbers and setter coercion/clamping that would alter
  persisted values are refused. Native int64 export outside exact JS integer
  precision is refused; this runtime does not gain a full 64-bit integer type.
- Arrays must be dense and tables plain structural data. Undefined entries,
  accessors, symbols/non-enumerable fields, unsupported objects, cycles and shared
  table alias identity are refused rather than stripped or duplicated silently.
  Instance reference identity is preserved; arbitrary JS prototypes/descriptors
  are not a supported table-identity format.
- Default project limits: 16 MiB, 20,000 nodes, hierarchy depth 128; typed nested
  values also obey structured traversal bounds. The smaller Stage 3 Worker limits
  still apply when executing a saved project. Passing persistence validation does
  not imply a document fits Worker execution or passes gameplay scenarios.

The initial regression demonstrated an unknown JSON property disappearing without
error. Code audit also found external references mapped to null and missing
finite checks in datatype fields. Tests now cover those cases explicitly.

## Native XML and Rojo reports

`inspectRbxlx`, `exportRbxlxWithReport`, and successful agent exports return a
report with format, lossless, issues (code/path/message/severity), and
nativeStudioVerified=false. For XML, lossless refers to the implemented persisted
subset under its declared wire types, **not** a verified native Studio roundtrip.
`FidelityError` retains the report; human messages show a bounded summary.

- Float64 to native Float32 reduction is reported, and output is actually rounded
  to Float32 for float/Vector3/CFrame fields. Even ordinary Gravity=196.2 can
  therefore require acknowledgement. Values overflowing finite Float32 are fatal.
- Color3uint8 channel quantization/clamping is reported. Invalid XML 1.0 characters
  in names, values or Source are fatal, never silently removed.
- Source CDATA safely splits `]]>`; CR is represented with numeric character
  references so whitespace/line endings survive the supported importer.
- Default native save policy omits non-Archivable subtrees, with issues; references
  to omitted targets get a separate issue before an acknowledged null conversion.
  Direct API includeNonArchivable preserves them explicitly. Project JSON always
  retains them. Runtime Player subtrees are omitted/reported, not emitted as a
  misleading persistable native object. Unsupported non-default runtime properties
  are reported; implemented defaults may be reconstructed by the subset importer.
- Native attribute binary encoding is not implemented: each omitted attribute is
  reported. Workspace.Gravity and implemented Humanoid persistence settings now
  have mappings instead of disappearing.
- Rojo remains scripts-oriented. Omitted sync properties/attributes and Archivable
  state are reported. A bundle includes rstudio.project.json and
  fidelity-report.json, with safe relative script paths/collision handling.
  Reserved $ root names are rejected rather than injected as Rojo directives.
- Strict export is the default. allowLossy=true acknowledges warnings, not errors.
  The UI asks before lossy XML downloads; Export Project JSON is the lossless
  sandbox alternative. Console summaries are bounded; structured reports remain
  available through agent reportOnly=true.
- Agent export saves UUID-named XML plus .project.json and .fidelity.json sidecars;
  optional Rojo remains a .rojo.json bundle. If a later write fails, files created
  by that operation are removed on a best-effort basis. Existing files are never
  overwritten. This is not a filesystem-wide atomic transaction across crashes.

## XML import behavior

`importRbxlx` reads the explicit implemented class/property/type mappings shared
with the exporter. It preserves referent references and sibling order, script
Disabled/Enabled, Source, packed color and numeric matrix fields. Float32 values
are interpreted as Float32. .rbxmx model import explicitly wraps items in a sandbox
Workspace and records that transformation in the report.

Inputs are byte/nesting/tag-count checked before parsing. DTD/entity declarations
are forbidden; only XML built-in/numeric entities are accepted outside CDATA.
Forbidden numeric character references (including NUL/surrogates) are rejected
before the parser can erase them. Duplicate referents/properties, unresolved
references, unknown classes/properties/metadata/SharedStrings and unsupported
value types fail closed. No scripts are executed during import.

This is intentionally **not a general native place importer**. Real Studio files
commonly contain classes/metadata outside this subset and will be refused with
explicit diagnostics. There is no unsupported-field passthrough masquerading as
an editable faithful native scene. Native backend integration is the next stage.

## IndexedDB protections

Database rstudio-sbox / store projects continues using `idb`, not localStorage.
Records now have storageVersion=2, a revision UUID and typed document. Old raw
version-1 documents load and migrate on the next successful save.

- A detached load-validation pass completes before opening a write transaction.
- Expected revision is captured with the save snapshot, before async DB access.
  Concurrent same-root calls and stale tabs cannot both overwrite the same base.
- A valid Current is copied to Previous, and new Current written, in one readwrite
  transaction. Revision ownership updates only after commit. A corrupted Current
  is never rotated over the last valid Previous.
- Quota/transaction errors leave both slots unchanged. Current validation failure
  does not silently select Previous; recovery is explicit. Unrelated/new editing
  sessions must confirm overwrite through the UI (or pass explicit overwrite).
- There is one previous revision, not unlimited history, cloud backup, a checksum
  authenticity system, or protection against deliberate valid same-origin edits.

## Final validation

- `SBOX_REQUIRE_LUAU=1 npm test`: all **17 suites passed**, including real Wasmoon,
  native Luau diagnostics, legacy multiplayer/remote behavior, agent/server export
  sidecars/reportOnly, Stage 3 resource controls and new persistence tests.
- `npm run typecheck`, `npm run build`, `git diff --check`: passed. Existing bundle
  warning remains; no all-browser or arbitrary-large-world performance claim.
- Unit persistence audit: exact typed/negative-zero/raw matrix project roundtrip;
  Source CR/Unicode/CDATA roundtrip; refs/duplicates/unknowns/coercion rejection;
  XML precision and omission reports; unsupported native input refusal; Rojo
  backup; stale/concurrent saves, simulated QuotaExceededError rollback, corrupt
  Current explicit recovery and old-record migration.
- Chromium development and final production bundle: actual JSON/XML downloads,
  file imports and confirmations, rejected JSON import leaves editor unchanged,
  real IndexedDB overwrite/Previous recovery; imported XML game plays in Worker
  and awards physical coin +10; editor remains unchanged and no page errors.
- Stage 3 expanded probe/live regression passed: caught instance/data/Clone/
  Destroy/event-byte/output-depth violations remain resource_exhausted; movement
  8 studs, coin +10, stop/timeout/restart/editor preservation pass.
- Concurrent Worker stress on final dev source passed: runaway probe terminated,
  live movement about 8.13 studs / 11 frames, command split 16 accepted / 48
  rejected, 263 parent ticks, successful recovery and unchanged editor.
- Final production nested-coroutine runaway/correction/restart test passed with
  334 responsive-parent ticks (285 on the final rebuilt-source rerun). Native/Monaco fail/correct/pass diagnostics reran
  successfully against final source; no page errors.

One development audit hit Vite 504 Outdated Optimize Dep after repeated server
restarts while another Vite process remained on 5173. A restart/reoptimization
initially recovered it; a later audit again timed out before rendering. Final
source audits used a separate ignored audit config/cache for 4173 and passed
persistence, diagnostics and concurrent stress. This is recorded rather than
counted as an initial pass. Production bundle tests did not have this dependency
optimizer issue. The unrelated 5173 process was not stopped.

Browser evidence is in tests/persistence.browser.mjs (same script runs against dev
or production via SBOX_BROWSER_URL), existing Worker browser tests,
tests/stage3.production.browser.mjs and tests/diagnostics.browser.mjs. Browser
dependencies/executables and audit caches are local ignored infrastructure.

## Handoff

Within the supported format contract, no reproduced fidelity/protection failure
remains unresolved. Unsupported native formats/classes/blobs remain explicit
refusals, not an assertion that they have been implemented. Native Studio, real
Rojo build verification, arbitrary project compatibility and security proofs have
not been performed. safeForUntrustedCode and studioVerified remain false.

Next: request approval for **Stage 5 — native Roblox Studio backend adapter and
explicit execution context**. Do not start Stage 5 automatically.
