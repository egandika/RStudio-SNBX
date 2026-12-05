# Tahap 3C — sesi Worker interaktif (audit kemajuan)

> Checkpoint historis 3C. Budget script Instance/Clone/tag/tween sebelum alokasi telah ditambahkan dan diuji pada [STAGE_3D_ALLOCATION_AUDIT.md](STAGE_3D_ALLOCATION_AUDIT.md). Pernyataan belum ada budget JS di bawah berlaku saat checkpoint ini; total byte/heap budget masih belum selesai.

Tanggal: 2026-12-02. **Tahap 3 keseluruhan belum selesai.** Jalur interaktif baru berjalan dan diaudit; default Play lama belum diganti. Tahap 4 tidak dimulai. Tidak ada push/merge.

## Implementasi

- `livePlaytest.worker.ts` memiliki authoritative clone world, Wasmoon, bridge, physics, character, script/module cache dan scheduler. Input/bot tidak mengeksekusi source pada main thread.
- `liveWorkerProtocol.ts` mendefinisikan message start/command/ack dan heartbeat/frame/reply/fault. Target command: WASD input set, move_to, jump, click by stable instance ID. Semua command divalidasi (jenis, finite coordinates, ukuran input, key whitelist).
- `liveWorkerSession.ts` menjaga lifetime dan mirror main-thread. Startup watchdog 10s, heartbeat watchdog 2.5s, frame-progress watchdog 5s, hard session ceiling 120s. Stop/timeout/error melakukan terminate tanpa menunggu Worker.
- Snapshot penuh maksimal 5 Hz, 512 node/depth48/2MiB. **Hanya satu frame in-flight**: Worker menunggu ack dengan revision yang sesuai sebelum frame berikutnya. Ini bukan queue snapshot yang tumbuh tanpa batas.
- Frame wajib memiliki session/revision berurutan, root BasePart yang valid, payload/log counters yang bounded. Mirror lama dibuang setelah pengganti berhasil dideserialisasi; editor tidak disentuh.
- Maksimal 16 command pending dan 2 KiB command/reply; command deadline parent 2s. Semua promise pending ditolak saat session berakhir; handler lama tidak dapat mengubah sesi baru.
- Live logs dibatasi 64 per frame, 128 retained pada parent; errorCount monotonic sehingga error tidak dianggap hilang setelah truncation. Playing bukan verdict sukses.
- UI **Interactive Worker** membuka viewport mirror dengan WASD/Space, click detector, tombol Walk to coin/Jump/Stop/Close. Ini world standalone server+local character, tidak mengikuti room/role multiplayer.
- Viewport menerima root/input Worker secara eksplisit; tidak diberi CharacterController utama sebagai pengganti palsu.
- Singleton session yang sama dipakai UI dan facade agent. Membuka view dapat attach sesi agent yang sedang berjalan; Close menghentikan sesi. Legacy Play tetap jalur terpisah.
- `sbox_playtest_control` mendukung worker_play/worker_stop/worker_status/worker_command. Status menyertakan target interactive-worker, sessionId, revision, mirror, errorCount/resources/logs, verdict not-evaluated dan safeForUntrustedCode=false. move_to reply adalah **accepted**, bukan arrived.
- `sbox_bot_action`, `sbox_get_tree` dan `sbox_read_console` tetap target legacy; deskripsi tool diperjelas agar tidak diam-diam berpindah target. Gunakan worker_status untuk mirror/log Worker.

## Temuan audit dan koreksi

1. **Race mirror retirement:** renderer kadang memanggil Workspace pada DataModel mirror yang baru dihancurkan sebelum React commit props baru. Akibatnya `Cannot parent to a destroyed Instance`. Ditemukan audit Chromium dengan stack; guard IsDestroyed pada render memperbaikinya. Audit ulang tanpa pageerror.
2. Stale onerror/onmessageerror dari Worker lama dapat menutup sesi baru bila hanya onmessage yang memeriksa session. Semua handler sekarang session-scoped; unit regression mengirim callback lama setelah restart.
3. Command yang tidak dijawab tetapi heartbeat masih hidup berpotensi menunggu selamanya. Ada deadline individual 2s, pending cap dan rejection saat stop.
4. Heartbeat saja tidak membuktikan mirror bergerak: frame-progress watchdog terpisah ditambahkan.
5. Uji keyboard W lalu bot lurus ke coin menemukan batas physics yang sudah ada: kembali dari sisi negatif Z dapat terhalang sisi SpawnLocation setinggi 1 stud. Ini bukan timeout Worker atau teleport; AABB tidak punya automatic step/pathfinding. UI kini menyatakan straight-line/no pathfinding. Uji jalur terbuka menggunakan D, dan tidak mengklaim semua target otomatis terjangkau. Pathfinding/step behavior tetap batas eksplisit, bukan disembunyikan sebagai keberhasilan arrival.

## Bukti

- `tests/liveWorkerSession.test.ts`: ack/revision, 16-command cap, stop menolak seluruh pending promise, stale callbacks, invalid revision, startup/heartbeat watchdog, restart. Lulus.
- `SBOX_REQUIRE_LUAU=1 npm test`: **11 suite lulus** termasuk seluruh runtime/coin+10/storage/multiplayer/REST/MCP/native diagnostics/probe sebelumnya.
- `npm run build`: lulus, termasuk TypeScript dan bundled live Worker asset. Warning chunk Monaco besar tetap ada.
- `git diff --check`: lulus.
- Chromium dev `tests/liveWorker.browser.mjs`:
  - Input command berjalan sekitar 7.8–8.8 studs dalam 0.5s melalui physics, tidak teleport.
  - move_to lalu snapshot menunjukkan Coins=10 dan coin terhapus.
  - Stop -> stopped; editor root identik sebelum/sesudah.
  - Lua runaway yang dimulai setelah sesi ready -> heartbeat watchdog timed_out; main thread tetap sekitar 294–298 ticks responsif.
  - Restart -> playing dengan world baru.
  - Facade agent worker_play/status/command/stop diuji dengan Worker nyata; legacy controller tetap edit.
  - UI keyboard D, viewport/canvas mirror, Walk to coin +10, Stop, Close kembali ke editor, tanpa pageerror.
- Chromium **produksi** `SBOX_PRODUCTION_ONLY=1 SBOX_BROWSER_URL=http://127.0.0.1:4174 ... node tests/liveWorker.browser.mjs`: bundled Worker/WASM, keyboard, mirror, coin+10, stop/close, tanpa pageerror.
- Browser probe dan native diagnostics audit sebelumnya dijalankan ulang setelah perubahan live UI; keduanya lulus (probe runaway timed_out, sekitar 148 ticks parent).

## Research

MDN `files/en-us/web/api/web_workers_api/using_web_workers/index.md`, diambil melalui GitHub API: komunikasi memakai postMessage/onmessage; data disalin, bukan shared. Karena itu world authoritative tetap di Worker dan editor/mirror berbeda objek. Custom acknowledgement/revision dipakai untuk membatasi frame in-flight, bukan mengandalkan postMessage menyediakan backpressure otomatis. Worker masih bisa memiliki network APIs; Worker saja bukan security proof.

## Batas dan pekerjaan tersisa

- Default Play/main multiplayer route belum dipindah ke Worker. Tidak ada klaim seluruh eksekusi aplikasi sudah terisolasi. Execution manifest masih menyatakan main-thread-cooperative untuk legacy, dan interactiveWorker dicatat terpisah.
- Worker interaktif belum mendukung multiplayer/RemoteEvent antar Worker/tab; jangan mengganti default diam-diam sehingga fase lama kehilangan fungsi.
- Hard session ceiling 2 menit dan 5 Hz full-snapshot mirror adalah batas saat ini, bukan viewport replication production-ready. Mirror rebuild mempertahankan bounded memory, tetapi churn object/material perlu performance audit pada batas 512 node.
- JS world allocation (Instance.new/Clone/tags/tweens) masih perlu budget sebelum alokasi; node ceiling diperiksa pada serialisasi frame. Lua 32MiB quota + external watchdog tidak membatasi total browser-process memory.
- Main-thread serialization/deserialization snapshot dan hostile nested attribute payload belum menjadi boundary keamanan yang terbukti.
- Resource faults masih sebagian diklasifikasikan dari pesan error; belum seluruh API memakai kode typed.
- Belum audit browser background throttling/load concurrency/large-world stress lengkap, native Studio, atau parity penuh gameplay.

**safeForUntrustedCode tetap false. Tahap 3 tidak ditutup dan tidak lanjut Tahap 4.**
