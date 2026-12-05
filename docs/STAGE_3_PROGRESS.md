> Historical Stage 3A progress snapshot. The original blockers below are now
> resolved for the default standalone Worker execution contract; see
> [STAGE_3_FINAL_AUDIT.md](STAGE_3_FINAL_AUDIT.md) for the current acceptance matrix,
> evidence and explicit legacy/security exclusions. Stage 4 requires approval.

# Tahap 3 — isolasi eksekusi/resource/status (berjalan)

> Checkpoint historis 3A. Lihat [STAGE_3B_WORKER_AUDIT.md](STAGE_3B_WORKER_AUDIT.md) untuk Worker Probe yang sudah nyata dan diuji. Pernyataan belum ada Worker di bawah berlaku saat checkpoint 3A; live Play masih belum dimigrasi. Tahap 3 keseluruhan tetap belum selesai.

Tanggal: 2026-12-02. **BELUM SELESAI.** Belum ada Worker eksekusi yang bisa diterminasi. Tahap 4 tidak dimulai. Tidak ada push/merge.

## Riset dan temuan

- Wasmoon installed implementation (`dist/index.js`, Global allocator): memory quota membutuhkan `traceAllocations: true` lalu `global.setMemoryMax()`. Allocator mengembalikan null bila pertumbuhan melewati ceiling. Ceiling hanya mencakup alokasi Lua, bukan JS/world objects atau kapasitas WASM yang dicadangkan.
- Upstream source diperiksa melalui https://github.com/ceifa/wasmoon/blob/main/src/global.ts dan README. Local installed API/implementation menjadi dasar integrasi agar tidak mengasumsikan API versi lain.
- MDN Worker terminate: https://github.com/mdn/content/blob/main/files/en-us/web/api/worker/terminate/index.md — terminate menghentikan Worker segera tanpa kesempatan cleanup. Karena itu editor snapshot harus tetap dimiliki main thread, dan seluruh state play harus bisa dibuang.
- Runtime saat mulai tahap ini menjalankan `doStringSync` di main thread. Task hook dan function timeout bukan watchdog independen. Menjalankan kode hostile yang dapat memblokir UI untuk membuktikan freeze sengaja tidak dilakukan pada preview pengguna.
- Environment sebelumnya memakai fallback langsung ke host `_G`, mengekspos fungsi scheduler/bridge dan field handle `__id`. Standard-library tables juga dapat dimutasi silang skrip.

## Implementasi awal (3A)

- Traced Lua allocator, default ceiling 32 MiB; opsi hanya boleh menurunkan limit (validasi finite safe integer dan range).
- Source UTF-8 dibatasi per script dan ModuleScript sebelum transformasi/launch.
- Scheduler queue dibatasi 2,048 record. Counter mencakup ready list dan deferred list, bukan hanya panjang array tasks. Cancel mengurangi slot yang benar; requeue failure dilaporkan dan coroutine ditutup.
- Satu budget bersama 100 queued resumes per pump; bukan budget deferred baru untuk setiap ready task. Immediate spawn masih mengikuti semantik immediate dan belum merupakan isolasi keras.
- Pending host events dibatasi 2,048. Overflow dan dispatch rejection masuk counter droppedHostEvents; dispatch failure menghasilkan error log berisi penyebab awal. Counter/settings tersedia di resource snapshot.
- Handle bridge 10,000 dan total subscriptions 2,048 per session. Ini lifetime ceiling, bukan reclamation semua objek/connection aktif.
- Log message dipotong ke 4,096 karakter, retained logs 2,000, scriptName 256 karakter. Input/output tetap dapat menimbulkan alokasi sementara sebelum truncation.
- Allowlist global script/module: tidak mengekspos host __pump/__launch/__rbx_call/load/debug/io/package. `_G` private per environment; library/task tables disalin. World objects dan cached module result tetap shared.
- Bridge handle ID disimpan dalam weak map Lua private, bukan field wrapper. Metatable dikunci dan rawset pada wrapper ditolak. Ini defense-in-depth, bukan security proof.
- Manifest versi 1 di `src/runtime/runtimeCapabilities.ts`: engine Lua 5.4/subset preprocessor, main-thread-cooperative, terminableWorker=false, safeForUntrustedCode=false, static-pass/gameplay-pass dan playing/scenario-pass dibedakan.
- REST discovery, browser tree/console/play control mengembalikan capabilities dan resource settings/counters. Play control verdict tetap not-evaluated.
- UI viewport menyatakan trusted-code-only/cooperative runtime.

## Repro dan audit

- Regression ditulis sebelum implementasi: resource snapshot tidak ada (TypeError); limit sebelumnya tidak tersedia.
- Lua test allocator 8 MiB: string.rep 12 MiB ditolak dalam pcall; runtime tetap dapat mencetak marker setelahnya.
- Queue cap 8: 32 scheduling attempts tidak dapat menerima lebih dari 8.
- Host event cap 4: 20 fire tanpa pumping menghasilkan pending=4, dropped=16.
- Source overflow ditolak, message 500 karakter dipotong ke limit 128.
- Environments: host functions/loader tidak terlihat, private `_G` dan mutasi math.floor tidak menyeberang antar script, handle ID tidak terlihat, rawset dan setmetatable pada wrapper ditolak.
- Bridge guard unit test mencapai 2,048 subscriptions dan 10,000 handles lalu penambahan ditolak; disposal dilakukan.
- Manifest REST dan agent tree diuji agar tidak mengklaim safeForUntrustedCode/terminableWorker.
- Full regression sembilan suite, build/typecheck dan diff-check telah lulus pada implementasi 3A; perubahan dispatch-accounting terakhir diuji ulang pada final run yang dicatat dalam respons.
- Audit Chromium pertama timeout menunggu initial native pass ketika dijalankan bersamaan full regression/build. Penyebab pasti tidak diinstrumentasi saat kegagalan itu; jangan menganggap terbukti hanya CPU contention. Rerun terpisah dengan logging response menunjukkan actual CoinManager pass, fail/pass markers, invalid Position error, correction pass, tanpa pageerror. Stabilitas load/concurrency perlu audit lanjutan.
- Audit juga menemukan satu anotasi tipe test context berukuran besar dari 2B tidak cocok union inference TypeScript; diperbaiki menjadi AnalysisContext, lalu typecheck lulus.

## Blocker sebelum menutup Tahap 3

1. Migrasi eksekusi ke Worker/proses yang dapat diterminasi dari luar main thread. Jangan sekadar memindahkan analyzer atau membuat Worker kosmetik: Lua, bridge, scheduler dan world runtime harus benar-benar di boundary itu.
2. Deadline/watchdog luar boundary dan status terminal yang eksplisit: timeout/resource-exhausted/cancelled/runtime-error, tanpa menganggap state playing sebagai keberhasilan.
3. Batasi/batasi ulang alokasi JS world (Instance.new/Clone subtrees/tags/tweens), payload snapshot/diff/input, serta antrean kedua arah Worker. Lua ceiling tidak mencakup ini.
4. Audit recovery setelah forced termination, stale-session reply, restart/stop saat initialization, dan input/log flood.
5. Browser stress audit yang terisolasi dan bersamaan, termasuk memastikan UI masih responsif saat Worker macet. Tidak ada klaim hostile-code safe sampai audit tersebut benar-benar dilakukan.

## Rancangan migrasi berikutnya

Worker menjadi pemilik authoritative clone world, Lua/bridge, physics, character, module cache, dan scheduler. Main thread menyimpan editor tree yang tidak dieksekusi dan mirror visual play. Komunikasi memakai snapshot/diff typed yang bounded, session/revision IDs dan async commands; bukan sinkron RPC per-property dengan SharedArrayBuffer/COOP/COEP. Main watchdog dapat terminate tanpa menunggu acknowledgement lalu membuang mirror/restore edit. Agent facade perlu asynchronous worker commands, bukan akses langsung controller.engine/world. Forced termination tidak menjalankan cleanup di Worker, jadi editor/recovery tidak boleh bergantung pada callback dispose dari Worker.
