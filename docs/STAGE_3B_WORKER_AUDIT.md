# Tahap 3B — Worker Probe: audit kemajuan

> Checkpoint 3B. Jalur Worker interaktif kini tersedia secara opt-in; lihat [STAGE_3C_LIVE_WORKER_AUDIT.md](STAGE_3C_LIVE_WORKER_AUDIT.md). Pernyataan belum ada live mirror di bawah merekam kondisi checkpoint probe. Default legacy Play belum diganti, dan Tahap 3 tetap belum selesai.

Tanggal: 2026-12-02. **Tahap 3 keseluruhan BELUM SELESAI.** Worker Probe nyata telah diimplementasikan; live Play interaktif belum dimigrasi. Tahap 4 tidak dimulai. Tidak ada push/merge.

## Jalur eksekusi baru

- `src/runtime/isolatedPlaytest.ts`: supervisor main-thread, deadline eksternal, abort/cancel, session identity, busy guard, response validation dan termination tanpa menunggu acknowledgement.
- `src/runtime/isolatedPlaytest.worker.ts`: satu disposable Worker memuat snapshot, membuat world/Lua/bridge/physics/character sendiri melalui PlaytestController, menjalankan Script/LocalScript/ModuleScript, lalu mengembalikan snapshot final/logs/resources. Ini bukan Worker kosmetik atau sekadar analyzer.
- `src/runtime/browserIsolatedPlaytest.ts`: factory Worker modul Vite. Jika Worker tidak tersedia, hasil infrastructure_error; **tidak ada fallback eksekusi main-thread**.
- Editor tree tidak dikirim sebagai instance JS; serialized document dikirim lewat structured clone. Hasil tidak diaplikasikan kembali ke editor/live viewport.
- Worker selalu diterminasi parent setelah selesai, error, timeout, cancel, atau message failure. Dispose di dalam Worker hanya best effort; parent tidak bergantung padanya.
- Input/output bounded 2 MiB, 512 node, depth 48; duration 0–5,000 ms, deadline parent 50–15,000 ms termasuk startup. Defaults duration 1,000 ms dan deadline 10,000 ms.
- Logs dikembalikan maksimal 256 x 1,024 karakter; logSummary mengungkap truncation dan jumlah error total sepanjang run. Error yang telah ter-evict tidak boleh berubah menjadi completed.
- Status terminal: completed, runtime_error, resource_exhausted, timed_out, cancelled, infrastructure_error. completed tetap verdict not-evaluated, bukan game/scenario benar. safeForUntrustedCode tetap false.

## Integrasi

- UI: tombol **Worker Probe (1s)** dan **Cancel Probe** terpisah dari live Play. Busy UI mencegah start/save/load melalui toolbar ketika probe aktif. Editor tetap milik main thread.
- Tool `sbox_playtest_control`: action probe/cancel_probe, durationMs/deadlineMs; hasil final structured. stop juga membatalkan probe yang diketahui dan jalur UI stop membatalkan singleton probe.
- Manifest mempertahankan execution main-thread-cooperative/terminableWorker=false untuk **live Play**. isolatedProbe dideklarasikan terpisah dengan dedicated-worker/parentDeadline=true/liveViewport=false/multiplayer=false. Tidak menyamakan dua jalur.

## Temuan audit dan perbaikan

1. Risiko reply usang dan settle dua kali: session ID, settled guard, handler cleanup, timeout/abort cleanup; setiap penyelesaian melakukan termination.
2. Abort ketika factory sedang membuat Worker bisa meninggalkan Worker setelah promise selesai: guard tambahan setelah factory dan test regresi.
3. Worker result tidak cukup dicek: whitelist terminal status, payload bytes, node limits, log field types/length, completed wajib memiliki snapshot.
4. UI serialization exception dapat meninggalkan probing=true: serialization ditempatkan dalam promise chain dengan catch/finally.
5. **Bug status log-eviction:** status awalnya dihitung dari 256 log terakhir. Error awal diikuti 400 print dapat hilang. Fixed melalui monotonic error/resource counters; logSummary melaporkan error total meski detailnya terpotong.
6. Fake stale-reply test semula mengambil handler setelah cleanup sehingga bernilai null: test diperbaiki agar menangkap handler sebelum timeout, lalu memanggil handler lama saat run baru aktif.

## Bukti audit

- `npx tsx tests/isolatedPlaytest.test.ts`: external deadline, exactly-once termination, cancellation sebelum/during run/factory, busy guard, stale reply, recovery, unavailable factory, malformed result/log, payload bounds. Lulus.
- `SBOX_REQUIRE_LUAU=1 npm test`: **10 suite lulus**, termasuk semua regresi runtime/coin+10/storage/multiplayer/REST/MCP/native diagnostics dari tahap sebelumnya.
- `npm run build`: lulus TypeScript dan produksi Vite; Worker ter-bundle sebagai asset terpisah. Warning ukuran chunk Monaco yang sudah ada tetap terlihat.
- `git diff --check`: lulus.
- Chromium dev audit `tests/isolatedPlaytest.browser.mjs`:
  - Actual demo snapshot completed; Player/leaderstats muncul di world hasil Worker, editor root tetap identik.
  - error WorkerIntentional -> runtime_error dan error log.
  - Error awal + 400 print -> runtime_error, errorCount=1, truncated=true meskipun detail error ter-evict.
  - **Coroutine Lua tak berujung** di Worker -> timed_out oleh watchdog parent 1,500 ms; main UI tetap berjalan **150–151 interval ticks**. Tidak menjalankan runaway itu pada main-thread Play.
  - string.rep 64 MiB ditolak oleh Lua ceiling 32 MiB -> resource_exhausted.
  - World bertambah 600 Part -> output snapshot ditolak pada batas node -> resource_exhausted.
  - Abort saat startup -> cancelled; run berikutnya completed.
  - Tool action probe actual browser -> completed; tombol UI probe -> completed; tidak ada pageerror.
- Chromium produksi: `SBOX_PRODUCTION_ONLY=1 SBOX_BROWSER_URL=http://127.0.0.1:4174 ... node tests/isolatedPlaytest.browser.mjs` -> tombol menjalankan bundled Worker + WASM, completed, tanpa pageerror. Bukan hanya pengujian dev import.

## Riset

- MDN content `files/en-us/web/api/worker/postmessage/index.md` via GitHub API: postMessage menerima data structured-cloneable dan menjadwalkan task di event loop penerima. Karena itu DataModel methods tidak diperlakukan sebagai objek yang dapat dipindahkan; digunakan typed serialized document.
- MDN Worker terminate dari riset 3A: termination segera, tanpa cleanup opportunity. Watchdog dimiliki parent, bukan timer di Worker.
- Wasmoon allocator API tetap dipakai hanya untuk Lua allocation quota; Worker termination tidak otomatis menjadi hard browser/process memory sandbox.

## Sisa pekerjaan sebelum menutup Tahap 3

- Migrasikan **live Play interaktif** ke authoritative Worker dengan bounded visual mirror, input/bot command transport, revision/session-safe replies, dan async agent facade. Worker Probe belum mendukung live viewport, keyboard/bot commands atau multiplayer.
- Batas JS allocations perlu diterapkan sebelum pembuatan world/Clone/tag/tween; saat ini node snapshot checked setelah run dan parent deadline dapat memutus CPU runaway, tetapi burst alokasi JS masih dapat menekan browser sebelum deadline. Bukan hard browser-memory quota.
- Serialisasi editor/input dilakukan main-thread dan input yang sangat patologis belum merupakan hostile-input boundary yang teruji.
- Resource status dari pesan runtime tertentu masih memakai klasifikasi pola string (fail-closed); belum semua API memberi kode error typed.
- Live main-thread Play tetap tidak punya hard external termination. UI dan manifest sengaja tidak menaikkan klaim keamanan live Play.
- Audit load/concurrency, forced-stop recovery pada visual mirror dan multiplayer boundary masih belum dilakukan. Native Roblox Studio verification juga belum dilakukan.

Tidak ada klaim bebas semua bug atau aman untuk kode tak tepercaya.
