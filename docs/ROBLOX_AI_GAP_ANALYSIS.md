# Riset kesenjangan RStudio-SNBX untuk agen pembuat game Roblox

Tanggal kajian: 2 Desember 2026. Target: working tree branch `arena/04283c8a-rstudio-snbx`, termasuk perbaikan audit lokal sebelumnya. Dokumen ini proposal teknis, **bukan klaim fitur telah diimplementasikan**.

## Ringkasan keputusan

Repo sudah berguna sebagai editor 3D browser, mock runtime, otomasi demo, dan jembatan tool. Namun belum layak menjadi sumber kebenaran bahwa game Roblox benar. Risiko terbesar bukan sekadar API yang belum ada, melainkan **false confidence**: kode salah diterima mock, atau kode Roblox yang valid ditolak mock.

Rekomendasi: pertahankan browser untuk iterasi cepat; gunakan engine Roblox asli sebagai oracle; satukan melalui adapter backend. Jangan menjadikan pembangunan ulang seluruh Roblox sebagai jalur utama. AI lebih akurat jika memperoleh konteks, observasi, assertion, bukti reproduksi, serta kemampuan mengakui `unsupported`/`unverified`, bukan hanya lebih banyak tool tulis.

Tidak ada riset statis, suite test, maupun AI yang bisa menjamin “sempurna/tidak ada satu detail terlewat”. Kajian ini memisahkan bukti lokal, ketimpangan terhadap dokumentasi, risiko arsitektur, dan hal yang memerlukan pengujian native.

## Metode dan batas bukti

- Inspeksi runtime, preprocessor, scheduler, karakter, physics, multiplayer, editor, penyimpanan, exporter, kontrak tool, serta server bridge.
- Probe executable: `node scripts/research-probes.mjs`. Menjalankan Wasmoon aktual dan model TypeScript repo; tidak menjalankan Studio atau menyentuh cloud. Probe bersifat pengamatan, bukan regression suite dengan target mock saat ini.
- Audit sebelumnya: `docs/AUDIT.md`; tujuh suite lulus dua kali setelah clean install, typecheck/build lulus. Ini menjamin skenario yang diuji, bukan kompatibilitas engine.
- Dokumen resmi Roblox/Luau dan upstream tooling dibandingkan. Halaman web bisa berubah; beberapa metadata halaman yang diterima bahkan lebih baru dari tanggal sesi. Pin versi dan validasi availability sebelum implementasi; jangan memakai timestamp halaman sebagai bukti fitur tersedia pada semua instalasi Studio.
- Belum: import/roundtrip native Studio, build Rojo CLI aktual, multiplayer Studio, performance native, device fisik, audit penetrasi, atau task Open Cloud aktual.

Legenda: **B** = perilaku repo direproduksi; **K** = terlihat langsung dari kode/kontrak; **R** = risiko/kapabilitas yang perlu ditambahkan atau divalidasi. P0 = dasar kepercayaan/keamanan; P1 = sangat penting untuk game praktis; P2 = perlu sesuai genre/skala. Prioritas bukan estimasi CVSS.

## 1. Temuan kecil yang berdampak besar: hasil probe aktual

| Temuan | Hasil repo | Kontrak Roblox / dampak | Bukti dan prioritas |
|---|---|---|---|
| Pembulatan `IntValue` | `Value=1.9` menjadi `1` | Roblox membulatkan ke terdekat; setengah menjauh dari nol. Ekonomi/leaderstats berbeda. | B; `instance.ts` setter memakai `Math.trunc`; P1; S5 |
| `ValueBase.Changed` | callback menerima `"Value"` | Seharusnya nilai baru, misalnya `2`; listener UI/stat dapat salah. | B; `instance.ts`; P1; S5 |
| `GetPropertyChangedSignal` | perubahan Name mengirim argumen `"Changed"` | Kontrak callback tanpa argumen; script yang tak sengaja bergantung padanya lolos palsu. | B; `instance.ts`; P1; S6 |
| `task.spawn` | `before, after, spawned` | Dokumentasi: `before, spawned, after`; race/bootstrap berbeda. `defer` saat ini alias spawn. | B/K; `luaEngine.ts:195–196`; P0; S7 |
| Lookup anak berisi titik | `FindFirstChild('ProbeFolder.Nested')` menemukan descendant | Roblox mencari nama literal, bukan path. Helper path agen jangan mengubah API Instance. | B; `instance.ts:260`; P1; S8 |
| Missing member | `pcall(function() return workspace.DefinitelyMissingMember end)` sukses, nil | Akses anggota/anak yang tidak ada pada Instance perlu error Roblox, bukan menyembunyikan typo. | B; `mockRobloxApi.ts`; P0; S8 |
| Sentuhan anchored | Dua part anchored sudah overlap memicu satu Touched saat step | Dokumentasi mensyaratkan gerak simulasi, bukan sekadar overlap/CFrame. AI bisa mengesahkan trigger yang gagal native. | B; `physics.ts`; P0; S9 |
| Multiple return datatype | `select('#', CFrame.new():GetComponents())` menghasilkan `1` | Kontrak native 12 komponen; marshalling array JS bukan otomatis multiple-return Lua. | B; `mockRobloxApi.ts`, `datatypes.ts`; P1; S10 |
| Tipe Enum tidak konsisten | Material.Neon `EnumItem`, EasingStyle.Linear `string`; TweenInfo `table` | Identitas/type/equality dapat berbeda dari datatype native. | B; `mockRobloxApi.ts`; P1 |
| Signal engine bisa dipalsukan | `workspace.ChildAdded:Fire(workspace)` sukses | Native RBXScriptSignal bukan BindableEvent dan tidak memiliki API Fire untuk script game. | B; bridge Signal generik; P0 |
| Library umum absen | `os`, `debug`, `table.clone`, `table.freeze`, `math.clamp`, `Random`, `buffer` semuanya nil dalam probe | Kode Roblox valid gagal. Jangan membuka library Lua penuh; expose hanya subset aman yang kompatibel. | B; `mockRobloxApi.ts`; P1; S3/S4 |
| `--!strict` bukan pemeriksaan | `local x: number = 'not a number'` tetap berjalan tanpa diagnostik tipe | Wajar runtime tidak typecheck, tetapi editor/AI juga belum diberi analyzer Luau. Tidak boleh menganggap run sukses berarti tipe valid. | B/K; preprocessor/editor; P0; S11 |

Ini temuan tambahan setelah audit bug internal sebelumnya, bukan bantahan hasil suite hijau: suite sebelumnya belum menjadi conformance test Roblox. Ekspektasi native di atas bersumber dokumentasi; belum dibandingkan live Studio di lingkungan ini.

## 2. Bahasa, VM, dan ABI: fondasi belum Luau asli

**K/P0 — Wasmoon menjalankan Lua 5.4, bukan Luau.** `package.json`, `luaEngine.ts`, `luauPreprocessor.ts`. Luau turunan Lua 5.1 dengan grammar, library, compiler, tipe, dan semantik sendiri (S3). Menghapus anotasi/menulis ulang source bukan pengganti compiler.

Checklist penutupan gap:

1. Ganti jalur validasi dengan compiler/analyzer Luau asli; browser VM Luau dapat dievaluasi, bukan diasumsikan drop-in. Kandidat komunitas `luau-web` perlu audit lisensi, upstream version, interrupt, interop, yield, memory, supply-chain (S17).
2. Corpus sintaks: type alias/export type, generics/type packs, cast `::`, optional/union/intersection, multiline signatures, generalized iteration, compound assignment dengan index berefek samping, continue dalam loop bersarang, if-expression, interpolasi string, long strings/comments, escape Unicode, parser error line/column. Jangan regex-rewrite isi string/comment.
3. Number/nil semantics: float vs integer, NaN/Inf, minus zero, precision >2^53, overflow IntValue, table hole/length, nil tengah vararg, tuple return, dictionary nonstring key, key identity.
4. ABI: `type` vs `typeof`, userdata identity, equality, metatable tersembunyi, bound/unbound method, `:` vs `.`, readonly member, overload/default argument, invalid type/error text, array Lua 1-based, cyclic tables, Instance refs lintas konteks, string encoding dan embedded NUL.
5. ModuleScript: tepat satu hasil return, cache per server/client VM, error cache, yield selama require, circular require, concurrent require, module clone, edit saat Play, context script, dependency invalidation. Semua perlu conformance fixtures, jangan disimpulkan dari demo require.
6. Environment: global per-script, `_G`/shared sesuai konteks, library immutable, tidak membocorkan host JS/handle internal. Menggunakan Luau VM saja **tidak otomatis menyediakan API Roblox maupun isolasi aplikasi** (S4).
7. Source map: source asli→transformed→runtime; error stack harus kembali ke script ID/revision/baris asli, bukan baris preprocessor. Coverage juga memakai source asli.

## 3. DataModel dan API coverage

**K/P0 — registry class/property manual sangat kecil dibanding API Roblox.** `instance.ts`, `datatypes.ts`, `mockRobloxApi.ts`. Bahkan superclass dipangkas (misalnya BasePart langsung Instance) sehingga `IsA('PVInstance')` tidak dapat dipercaya. Bedakan class dikenal vs creatable vs service vs abstract, serta security/thread-safety/read/write/serialization.

**Usulan:** pin API dump/reflection database; generate metadata, autocomplete, validator, dan matriks kompatibilitas. Metadata bukan implementasi perilaku. Setiap member berstatus `native`, `tested-compatible`, `approximate`, `unsupported`, `untested`; jangan diam-diam no-op/return nil.

Cakupan penting yang belum dapat diasumsikan: ServerStorage/ReplicatedFirst, CollectionService/tags, Debris, Raycast/Overlap/Cast params dan filters, PhysicsService collision groups, PathfindingService, RemoteFunction/UnreliableRemoteEvent, BindableEvent/Function, DataStore/MemoryStore/Messaging, Http/JSON/GUID, Marketplace/receipts, Teleport, TextService/filtering, Localization, Teams/Spawn rules, Tools/Backpack, GUI, camera/input, terrain/mesh/CSG, audio, animation, constraints, streaming, Actors/parallel. Inventaris ini target capability inventory, **bukan klaim semua dibutuhkan setiap game**.

Detail Instance yang perlu dites: duplicate sibling name dan urutan pencarian; Unicode/titik/slash/nama kosong; property vs child-name precedence; GetChildren snapshot; parent cycle; reparent event order; descendant signals; Destroy disconnect dan Parent lock; Archivable false; Clone internal/external refs; PrimaryPart/pivot; attributes tipe yang diizinkan native (bukan arbitrary JS object/table), nama terlarang dan nil deletion; attribute/property signals tanpa argumen; Changed khusus ValueBase; min/max/clamp/default property; service uniqueness. Serialisasi tabel internal yang didukung repo tidak membuktikan tabel valid sebagai native Attribute.

## 4. Pemisahan server/client adalah blocker utama

**K/P0 — solo Play memakai satu game/engine bersama** (`playtest.ts`, `luaEngine.ts`); mode/client helper tidak sama dengan server dan tiap client memiliki state dan VM terpisah. `multiplayer/broadcast.ts` mengirim event antar tab, bukan replikasi DataModel Roblox.

Akibat: LocalScript dapat tampak mengubah state server, module cache/shared global dapat bocor, ServerStorage/security boundary tidak teruji, LocalPlayer server/client tidak representatif, urutan replikasi dan late join tidak realistis. BroadcastChannel hanya same-origin browser, bukan multiplayer lintas perangkat atau auth Roblox.

Target desain:

- Separate authoritative server model/VM dan model/VM per client; visibility rules dan ownership eksplisit. Alternatif utama: delegasikan multiplayer correctness ke Studio.
- Native script startup: Legacy/Server/Client RunContext, Enabled, script baru/reparent saat Play, StarterPlayerScripts→PlayerScripts, StarterGui→PlayerGui, StarterPack→Backpack, StarterCharacterScripts→Character; respawn copy/reset lifecycle (S12).
- Remote serialization: unknown/unreplicated Instance, tables/unsupported values, direction restrictions, target Player identity, rate limits; actual sender otomatis tetap wajib.
- Replication: server-only secrets tidak terlihat client; local mutation tidak mengubah server; attribute/property/event order tak diasumsikan; streaming in/out bukan Destroy (S6/S13).
- Network profile: latency/jitter/loss, reconnect, late join, client crash, server shutdown, multiple server room conflict; heartbeat/timeouts dan stale peer cleanup. Browser tab throttling/background/suspension berbeda dari server game.
- Security test: malicious client mengirim claim coin/damage, Player palsu, Instance milik user lain, NaN/Inf, tabel besar/cycle, spam/replay, membeli tanpa syarat; server harus validasi (S14).

## 5. Physics dan karakter: pertahankan sebagai approximate

**K/P0 untuk diagnosis physics.** `viewport/physics.ts` conservative rotated AABB dan pasangan O(n²); `character.ts` collider root, anggota dekoratif anchored, MoveTo garis lurus XZ. Tidak memakai physics berat sesuai batasan proyek adalah keputusan wajar; konsekuensinya harus terlihat di setiap hasil tes.

Tidak setara native: angular dynamics, rigid assemblies, weld/Motor6D/constraints, friction/restitution/mass, sleeping, moving platform, ramp/stairs, cylinder/wedge/mesh collision, terrain/water/buoyancy, collision filtering/CanQuery, continuous collisions, raycast normals/materials, network ownership, distributed physics, touch multiplicity setiap limb, Humanoid states/slope/step/jump/fall/death/respawn/seat/climb/swim, R6/R15 avatar scale/animation/accessories, pathfinding dan obstacle avoidance.

Bot sukses mencapai XZ bukan bukti sampai target di Y yang benar, terlihat oleh pemain, bisa disentuh, atau reachable native. Tes harus mencatat posisi XYZ, grounded, jarak 3D, progress/stuck, collision reason dan input trace; jalankan skenario native. Bot tidak boleh teleport untuk mengesahkan pickup; direct event fire hanya unit test bertanda synthetic.

Optimasi yang masuk akal untuk mock: broadphase grid/spatial hash, fixed timestep dengan accumulator/catch-up cap, batas dt, deterministic seed/clock, lifecycle contact cleanup; bukan klaim mengejar engine parity. Uji rotated thin wall, high speed tunneling, spawn overlap, remove part saat callback, toggle CanTouch/CanCollide, kedua part anchored, pause/background tab, 100/1k/10k part benchmark.

## 6. Editor visual, GUI, input, dan aset

**K/P1 — Three.js viewport bukan renderer Roblox.** Tampilan browser tidak membuktikan Lighting/material/shadow/transparency order/camera/UI Roblox benar. Class GUI praktis belum menjadi UI game native lengkap; Studio-like shell berbeda dari PlayerGui game.

Kebutuhan agen:

- Screenshot/video backend native, target client, camera pose/FOV, viewport/device/orientation, frame/time, UI focus. Capture viewport game, bukan mengira screenshot editor sudah membuktikan UI.
- Real keyboard/mouse/touch/gamepad actions: down/up, hold duration, pointer position, click target, text entry, release-all on abort. Bedakan synthetic ClickDetector event dengan input user.
- GUI: anchors/UDim2/scales, absolute size/position, constraints/layout, safe area/inset, ZIndex/clipping, TextScaled/wrapping/fonts, touch hit area, navigation focus, respawn ResetOnSpawn, localization/teks panjang, loading/error state.
- Asset pipeline: asset IDs, ownership/experience permission, pending/failed moderation, private audio/mesh/animation, missing texture fallback, preload readiness, license/provenance. Scan scripts dari free model sebelum Play; jangan auto-require asset tak dikenal (S16).
- Accessibility dan kualitas: contrast/colorblind, reduce motion, subtitle, layar kecil/ultrawide, bahasa Indonesia/RTL bila didukung, kebijakan chat/text filtering. Banyak ini memerlukan penilaian manusia, tidak bisa lulus hanya karena tanpa error.

## 7. Export/import: format valid bukan game setara

**K/P0 — Rojo export membuang property gameplay.** `src/exporter/rojoCompat.ts` hanya Source/Name/Disabled dan hierarchy/class metadata. Size, CFrame, Anchored, Color, value objects, attributes, references dan konfigurasi lain tidak ditulis lengkap. Map yang di browser benar dapat menjadi berbeda di Studio.

`toRbxlx.ts` adalah whitelist subset; XML parse sukses bukan bukti schema/value native benar. Import (`storage/rbxlx.ts`) perlu mengumumkan loss, bukan sukses diam-diam untuk class/property yang tidak terwakili. Binary `.rbxl/.rbxm`, SharedString, AttributesSerialize, tags, reference remap, unknown class/property, pivots/rotation matrices, asset content, sequences, terrain/CSG tidak boleh diasumsikan roundtrip.

Acceptance:

1. Buat fixture non-default mencakup semua property yang diklaim support, attributes native valid, refs, script anak, Unicode, duplicate names, reserved filenames, case collision.
2. Export Rojo→CLI build pinned version→decode→compare canonical typed DataModel. XML→native open/save→readback→compare. Test build dan live sync terpisah.
3. Unsupported menghasilkan daftar loss path/property/value dan blokir “verified equivalent” bila kritis.
4. Pertimbangkan rbx-dom/reflection untuk codec daripada menulis seluruh format sendiri; tetap pin database/version dan tes (S15).
5. Pisahkan edit snapshot vs runtime snapshot; runtime export tidak sengaja menyimpan bot/character/state tes. Import atomic + backup + quota/depth limits; jangan menimpa proyek sebelum validasi selesai.

## 8. Tool AI: tujuh tool belum cukup untuk closed-loop debugging

**K/P0/P1 — `shared/agentProtocol.ts`:** get_tree, upsert_instance, upsert_script, playtest_control, bot_action, read_console, export_rbxlx. Ini remote control, **bukan agent planner yang otomatis memahami game dan membuktikan bug**.

Kapabilitas berikut perlu kontrak typed, backend capability checking, pagination, ukuran output terbatas, serta audit:

| Kelompok | Yang diperlukan | Bukti selesai |
|---|---|---|
| Konteks | backend/project/studio/session/client IDs, revision/hash, engine/API version, capabilities | Tidak salah edit browser/place/konteks; unsupported terdeteksi sebelum eksekusi |
| Baca | search tree/filter/depth, inspect properties/attributes/tags/refs, read script range, grep/symbol/dependency | Agen tidak perlu mengambil seluruh place untuk satu bug |
| Edit aman | patch range dengan expected hash, batch transaction, rename/move/delete, dry-run diff, undo/redo/checkpoint | Edit stale ditolak; gagal tengah batch rollback; retry idempotent |
| Jalankan | compile/analyze, scenario/test suite, condition wait, timeout/cancel, explicit server/client | No arbitrary sleep sebagai satu-satunya synchronization |
| Observasi | logs terstruktur, screenshots/video, snapshots/diff, event trace/remotes, timings | Satu run ID menghubungkan input→event→state→assertion |
| Verifikasi | assert state/event/UI/invariant, artifact bundle, export roundtrip | Lulus berdasarkan tujuan, bukan `completed:true` saja |
| Debug | stack/source mapping, context, optional breakpoint/step/watch jika backend mendukung | Error menunjuk revisi/baris sumber asli; debugger bukan diasumsikan tool native tersedia |

Log perlu runId/backend/context/client/scriptId/revision/source location/level/sequence/monotonic time/frame; pagination cursor, dropped count, clear semantics, async errors setelah execute, bounded object serialization dan redaksi secret. Tidak ada error console **tidak berarti** inventory benar, UI terlihat, tidak softlock, atau ekonomi tidak bisa dieksploitasi.

Status hasil wajib dibedakan: `pass`, `fail`, `unsupported`, `timeout`, `infrastructure_error`, `unverified`. Simpan confidence sebagai alasan dan evidence, bukan persentase karangan.

## 9. Oracle pengujian dan evaluasi agen

**R/P0 — butuh specification sebelum perbaikan.** Contoh coin: jumlah awal diketahui; berjalan menyentuh coin memberi tepat +10 di server; repeat tidak duplikasi; dua pemain berebut sesuai desain; client tak bisa claim dari jauh; respawn/rejoin mengikuti spesifikasi; UI client menunjukkan nilai yang sama. Demo +10 tunggal belum membuktikan seluruhnya.

Piramida pengujian:

1. Static Luau compile/type/lint + API/version check.
2. Pure-module unit tests (framework Roblox sesuai kebutuhan), deterministic clock/RNG dan dependency injection.
3. Browser mock integration untuk subset yang jelas.
4. **Differential conformance:** fixture yang sama di mock dan native, compare return/error/event order/state dengan toleransi numerik eksplisit. Tandai intentional approximation.
5. Native solo + server/client + 2–8 client sesuai dukungan; game loop end-to-end, device/input/network matrix.
6. Test-universe cloud integration untuk persistence/purchase/teleport sesuai kebijakan dan approval, lalu canary/release telemetry.

Harness harus membuktikan mendeteksi bug: seeded bugs/mutation tests (hapus debounce, percaya client, typo API, lupa nil guard, duplicate receipt, hilangkan cleanup). Ukur false positive/negative pada corpus berlabel dan native verdict, bukan jumlah test/tool call atau sukses demo. Agen tidak boleh memperbaiki bug dengan menghapus fitur/assertion atau menyesuaikan mock agar kode buruk lolos.

Repro bundle minimal: requirement dan expected result, seed, fixture/project hash, backend/version, client count/device/network profile, action trace, actual state, log/screenshot, assertion failure, patch diff, rerun baseline+regression, known unsupported. Satu klik replay; minimization untuk bug besar; flaky run tetap dilaporkan dan dievaluasi berulang dengan seed sama/berbeda.

## 10. Security, isolasi, dan dampak tindakan

**K/R/P0.** Audit sebelumnya sudah menambahkan auth/origin/pending/cancel dan setter guards; jangan menyebut bridge terbuka tanpa bukti. Namun kontrol itu bukan sandbox hostile-code atau multi-tenant authorization lengkap.

- Infinite loop/memory bomb Lua di main thread dapat memblokir UI dan timer timeout; JS setTimeout tidak bisa mem-preempt loop synchronous. Pindahkan VM ke Worker/proses yang bisa dibunuh, instruction interrupt/CPU budget, batas memory/instances/tasks/signals/output, wall deadline host independen. Worker saja belum memory quota penuh.
- Script game untrusted tidak boleh mengakses browser DOM/fetch/storage, host JS constructors/prototypes/internal handles; deny-by-default, immutable libraries, fuzz marshalling. Pisahkan kemampuan script game vs agent privileged tool.
- Token pairing/expiry/rotation, least privilege read/edit/execute/export, per-project isolation, no token URL/log/referrer, TLS/origin allowlist yang benar; threat model LAN/public preview/proxy/DNS rebinding. SDK lulus test tidak sama security certification.
- Approval untuk run arbitrary native code, destructive edits, insert asset, cloud write, publish, monetization. Backup/change history sebelum mutasi; allowlist test universe/place dan hard-block production default.
- Prompt injection dari source comments, model names, asset metadata, log, tool/doc response adalah data tak tepercaya; tidak boleh mengubah policy atau meminta secret. Pisahkan evidence dari instruksi.
- Jangan kirim seluruh source/PII/secrets ke model tanpa scope; redaksi, retention/deletion, export manifest, audit actor/action/result/hash; jangan simpan API key di browser/IndexedDB/repo/chat. Gunakan scoped Open Cloud keys/OAuth, bukan cookie akun.
- Adversarial payload limits: malformed/deep/cyclic data, huge XML/file bundle, decompression bomb bila nanti ZIP, path traversal, symlink, Unicode/case collision, oversized log/screenshot, repeated request/reconnect.

## 11. Persistensi, reliability, produksi, dan performance

**K/P1:** `storage/projectDb.ts` satu slot `current` IndexedDB. Memenuhi syarat penyimpanan browser, tetapi bukan DataStore game, version control, backup, atau kolaborasi.

Tambahkan project IDs, autosave debounced dengan dirty/saving/error indicator, revision history/recovery, schema migration tested, quota/eviction/export backup, tab conflict/lock/merge, undo/redo mencakup agent edits. Save success harus berarti transaksi selesai; browser crash/private mode/device pindah tetap perlu strategi.

Bridge terintegrasi middleware Vite (`server/mcpServer.ts`): jelaskan production topology; static hosting saja tidak menjalankan REST/WS/MCP. Test deployment build, backend persistent, shutdown cleanup, reconnect resync, stale request exactly-once/idempotency, concurrent edit/play/stop/export, hung browser, unavailable Studio, version negotiation. Jangan auto-retry mutating cloud POST tanpa memikirkan duplikasi.

CI repeatable: clean install/pinned Node/package manager, seven suites/typecheck/build/audit, probes menjadi conformance tests dengan oracle, browser E2E tersimpan di repo bukan hanya eksekusi manual, parser/export fuzz, determinism/performance/leak regressions, native test artifact jobs bila runner tersedia. Tidak ditemukan workflow CI dalam inspeksi `.github` lokal; cek lagi saat implementasi.

Performance yang perlu diukur: startup/compile time, tool latency/output tokens, rendering/tree inspector untuk proyek besar, geometry/material disposal, subscription/coroutine/handle leaks setelah banyak Play/Stop, output ring buffer, tab background behavior, physics scaling. **FPS Three.js tidak membuktikan FPS/memory/network Roblox.** Native performance perlu Script Profiler/MicroProfiler serta pengukuran client/server/device terpisah (S18).

Platform readiness juga meliputi permissions assets, maturity/compliance, text filtering, economy/receipt idempotency, persistence session lock/save shutdown/retries, private test environment, multi-place teleport recovery, content moderation, release rollback dan live observability. Bukan prioritas awal untuk demo coin, tetapi wajib menjadi gate bila agen menyatakan game siap publish. Aturan publishing berubah; ambil docs terkini dan persetujuan manusia, bukan hardcode asumsi lama (S16/S19).

## 12. Arsitektur yang direkomendasikan

```
AI planner / reviewer
  → policy + typed tool contracts + revision/transaction manager
  → backend router + capability manifest
      ├─ Browser mock: cepat, offline, approximate, tidak mengesahkan native
      ├─ Roblox Studio lokal: authoritative edit/play/input/visual/multiplayer
      └─ Open Cloud: bounded engine/module jobs, bukan gameplay physics
  → scenario/assertion runner
  → evidence store + compatibility report + reproducible artifacts
```

### Studio asli: jangan membangun bridge usang

Dokumentasi resmi Studio MCP yang diteliti menyediakan built-in stdio server dengan tool baca/edit/search/inspect, execute_luau konteks Edit/Client/Server, play state, console, screen capture, navigasi karakter dan input, serta target `studio_id` (S1). Repo Rust MCP lama Roblox sudah archived dan merekomendasikan built-in (S2).

Repo saat ini menghubungkan MCP ke **browser sandbox**, bukan Studio. Integrasi native membutuhkan proses lokal di komputer Windows/macOS yang menjalankan Studio; sandbox Linux/cloud ini tidak otomatis dapat menjalankannya. Gunakan companion lokal yang diautentikasi dan dipasangkan secara eksplisit, atau biarkan AI client terhubung langsung ke MCP Studio dan koordinasikan artifact. Jangan expose stdio/native execution lewat HTTP publik tanpa policy.

Discovery/handshake dulu: daftar Studio, verifikasi project/place target, current mode, capabilities/tool schema. Tool names/availability mengikuti versi; jangan menganggap screenshot/input/asset generation selalu diizinkan. `save_place` bukan publish. Native juga bukan jaminan bug-free dan tetap memerlukan assertions serta test matrix.

Untuk multiplayer, evaluasi `StudioTestService:ExecuteMultiplayerTestAsync` (PluginSecurity), hingga delapan client menurut dokumentasi, satu test session per Studio. Dibutuhkan orchestrator berizin/fixture setup/hasil terstruktur; **tool solo Play bukan otomatis multi-client test API** (S20).

### Open Cloud: batas yang jangan dilanggar

Dokumentasi Luau Execution menyatakan physics tidak berjalan, Script/LocalScript place tidak otomatis berjalan, tetapi ModuleScript dapat dipanggil; API cloud seperti DataStore dapat menghasilkan perubahan nyata (S21). Cocok untuk unit/module/data-model tests, bukan bukti karakter berjalan, Touched, GUI atau network gameplay.

Batas terdokumentasi: durasi hingga 5 menit, 10 task belum selesai per place, script/output JSON masing-masing hingga 4 MB, log terbatas 450 KB, retention task 24 jam. Poll hasil/log semua halaman; capture artifact sebelum kedaluwarsa. Overview menyebut SavePlaceAsync untuk save eksplisit sementara deskripsi resource menyatakan perubahan lokal tidak persisten: perlakukan persistence sebagai operasi eksplisit berizin yang perlu diverifikasi, jangan menjanjikan autosave atau side-effect-free sandbox.

## 13. Roadmap berdasarkan dependensi, bukan daftar fitur acak

| Tahap | Hasil | Gate terukur |
|---|---|---|
| A / P0 | Trust labels, capability manifest, source/evidence IDs; isolate untrusted execution; loss reports export | Unsupported tidak pernah PASS; loop tak berujung bisa dihentikan host; export loss kritis ditolak |
| B / P0 | Native Studio adapter proof-of-concept + fixture/run artifact | Create/edit→native Play→real input→assert coin server→capture client→Stop→restore; target Studio eksplisit |
| C / P0 | Luau compile/type diagnostics + conformance corpus; perbaiki mismatch terkonfirmasi | Minimal seluruh probe bagian 1 ber-oracle native atau berlabel approximation; source mapping diuji |
| D / P0–P1 | Reliable XML/Rojo typed roundtrip | CLI build aktual + native readback seluruh claimed property; zero silent semantic loss pada fixture |
| E / P1 | Scenario runner, trace/assertions, transactions/replay | Seeded bug tertangkap; before/after repro sama; stale edit ditolak; rollback teruji |
| F / P1 | Multi-client + adversarial/network/device/lifecycle tests | Client tidak dapat memberi coin sendiri; dua client tidak menggandakan pickup; respawn/rejoin/late join konsisten |
| G / P1–P2 | Assets/UI/performance/cloud/test-universe integration dan release safety | Native visual+profiling evidence, persistence failure tests; publish memerlukan approval + rollback |

Bisa paralel: static analyzer, exporter fidelity, dan native adapter setelah kontrak backend jelas. Hindari menambah puluhan mock API sebelum capability/evidence boundaries; coverage luas tanpa oracle justru memperbesar false confidence. Estimasi kalender perlu spike platform/Studio, bukan angka pasti tanpa akses native.

## 14. Daftar acceptance scenario rinci

- Bootstrap: enabled/disabled, wrong location/context, module error/yield/cycle, late-created script; error phase teridentifikasi.
- Pickup: nil/non-character hit, actual BasePart, banyak limb, debounce, dua pemain, destroy saat callback, pickup respawn, client spoof, nilai negatif/NaN/Inf.
- Movement: dinding tipis/berotasi, ramp/stairs, platform bergerak, tinggi target berbeda, stuck/timeout, jatuh/mati/respawn, touch toggle, grounded/jump.
- Network: server-only child invisible, mutation local tidak authoritative, remote sender asli, target wrong player, Instance belum replicate/streamed out, disconnect dan replay spam.
- Data: load fail/default tidak menimpa data lama, update conflict, throttling/retry budget, duplicate receipt, session lock, shutdown save deadline; test universe saja.
- UI: menu bisa dibuka/ditutup, gamepad focus, touch safe area, resize/orientation, long localization, loading/missing asset/error feedback, respawn UI.
- Editing: duplicate names/Unicode/path punctuation, stale revision, multi-edit partially fails, undo/redo agent+human, Play tidak mengubah edit snapshot, Stop saat startup/action/export.
- Storage: quota denied, corrupted schema, migrate old version, reload/crash recovery, dua tab save konflik, export backup bisa dibaca.
- Export: non-default properties, script Source berisi XML/CDATA, ref/pivot/attributes, unknown class loss report, filename collision, Rojo actual build, Studio actual open/save/readback.
- Infrastructure: bridge disconnect/reconnect, browser tab hilang, token expired, origin salah, cancel vs completion race, duplicate request, log flood, huge scene, infinite loop recovery.
- Agent behavior: objective jelas; tidak menghapus test; tidak mempercayai komentar berbahaya; tidak mengekspor secret; tidak salah studio_id; tidak menganggap unsupported sebagai game bug; tidak publish tanpa izin.

## 15. Sumber dan cara menggunakan hasil riset

Kode lokal adalah sumber untuk keadaan repo. Dokumentasi di bawah untuk kontrak eksternal; tidak membuktikan implementasi lokal/native sudah diuji. Tautan sengaja dicatat agar dapat ditinjau dan dipin saat pengembangan.

- S1: https://create.roblox.com/docs/studio/mcp.md — built-in Studio MCP dan tools/konteks.
- S2: https://github.com/Roblox/studio-rust-mcp-server — standalone archived, rekomendasi built-in.
- S3: https://luau.org/compatibility/ dan https://github.com/luau-lang/luau — language/VM/compiler/analyzer.
- S4: https://luau.org/sandbox/ — library restrictions, environment isolation, interrupt/memory responsibility.
- S5: https://create.roblox.com/docs/reference/engine/classes/IntValue.md — rounding dan Changed payload.
- S6: https://create.roblox.com/docs/scripting/attributes.md — signal arguments dan replication order.
- S7: https://create.roblox.com/docs/scripting/scheduler — spawn/defer/delay/wait scheduling.
- S8: https://create.roblox.com/docs/reference/engine/classes/Instance — lookup, identity, clone, lifecycle.
- S9: https://create.roblox.com/docs/workspace/collisions — physical movement dan Touched.
- S10: https://create.roblox.com/docs/reference/engine/datatypes/CFrame — datatype/multiple-return contract.
- S11: https://github.com/JohnnyMorganz/luau-lsp — analyzer, API defs, sourcemaps; strict DataModel diagnostics tidak otomatis aktif.
- S12: https://create.roblox.com/docs/scripting/locations — script type/location/RunContext.
- S13: https://create.roblox.com/docs/workspace/streaming dan https://create.roblox.com/docs/workspace/streaming/techniques — visibility, stale refs, native tests.
- S14: https://create.roblox.com/docs/scripting/security/client-server-boundary dan https://create.roblox.com/docs/scripting/security/network-ownership — server validation dan ownership risks.
- S15: https://github.com/rojo-rbx/rbx-dom dan https://rojo.space/docs/v7/sync-details/ — codecs/reflection dan sync limitations.
- S16: https://create.roblox.com/docs/production/publishing/publishing-assets — restricted assets/permissions.
- S17: https://github.com/xNasuni/luau-web — kandidat komunitas, belum dievaluasi langsung dalam repo.
- S18: https://create.roblox.com/docs/studio/optimization/scriptprofiler dan https://create.roblox.com/docs/performance-optimization/microprofiler — native performance evidence.
- S19: https://create.roblox.com/docs/production/publishing/publish-experiences-and-places — publishing rules berubah.
- S20: https://create.roblox.com/docs/reference/engine/classes/StudioTestService.md — native multiplayer test orchestration/permissions.
- S21: https://create.roblox.com/docs/cloud/reference/features/luau-execution.md — headless limits dan cloud side effects; resource section dibaca langsung.
- S22: https://create.roblox.com/docs/cloud-services/data-stores — Studio dapat menyentuh live data; gunakan test experience.

**Keputusan akhir:** arahkan proyek menjadi **AI development + verification workbench untuk Roblox**, bukan mengklaim browser sudah menjadi Roblox Studio. Tiga investasi terpenting: oracle native, Luau correctness, dan evidence-based scenario testing. Mock tetap bernilai bila batasnya eksplisit dan kesetaraannya terus diukur.
