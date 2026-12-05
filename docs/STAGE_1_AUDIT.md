# Tahap 1 — perbaikan ketidaksesuaian terkonfirmasi

## Scope dan hasil

Dikerjakan hanya tahap 1 dari rencana delapan tahap. Perubahan audit lama dipertahankan; belum commit/push/merge. Research ulang: dokumentasi resmi IntValue, task, properties/attributes, dan collisions. Ini kesesuaian terhadap kontrak dokumentasi, belum differential test live Studio.

Perbaikan:
- IntValue rounding terdekat, setengah menjauh nol; normalisasi minus zero.
- ValueBase.Changed mengirim nilai baru dan tidak terpicu perubahan Name; property/attribute-specific signals tanpa argumen (termasuk tipe TypeScript).
- FindFirstChild menggunakan nama literal termasuk titik/titik ganda. Tool agent tetap memiliki resolver path sendiri; tidak memerlukan pengubahan API native untuk navigasi.
- Missing Instance member menghasilkan error; property nil tetap nil dan precedence property di atas child dipertahankan.
- Lua tidak boleh Fire/DisconnectAll atau mengganti anggota engine Signal; API internal host tetap tersedia untuk simulasi dan fixture.
- CFrame.GetComponents diteruskan sebagai 12 return values; ToEulerAnglesXYZ sebagai tiga nilai. Tuple ditentukan berdasarkan receiver/metode, bukan marker table yang dapat berbenturan dengan data pengguna.
- task.spawn menjalankan coroutine segera, nested spawn mengembalikan konteks parent, vararg nil tetap terjaga dan coroutine yang yield dapat diteruskan. task.defer menggunakan antrean akhir resume yang terpisah; drain dibatasi 1000 item per flush supaya recursive deferral tidak hang tanpa batas. Ini batas mock, bukan janji timing native.
- task.cancel menolak coroutine yang sedang berjalan; task yang sudah masuk batch/menunggu signal tetap bisa dibatalkan.
- Physics tidak membuat kontak Touched baru untuk kedua part anchored atau tanpa percobaan gerakan simulasi. Bot tetap berjalan melalui physics, dan tes default +10 coin tetap lolos.

## Audit dan verifikasi

- Tes rounding baru terbukti gagal sebelum implementasi (`1 !== 2`).
- Regression mencakup rounding positif/negatif/tie/nol, nilai event, perubahan Name ValueBase, literal dot lookup, spawn/defer/nested spawn/yield/cancel, nil varargs, missing-member, signal mutation/fire, tuple return, anchored overlap/movement.
- Tujuh suite npm test lulus berulang selama implementasi, termasuk suite agent server dan WebSocket.
- Typecheck lulus. Production build lulus; warning Wasmoon externalization dan bundle Monaco besar tetap ada, bukan temuan baru atau klaim runtime native.
- Probe ulang dicatat di `docs/STAGE_1_PROBE_RESULTS.jsonl`; hasil sebelum perbaikan tetap di `docs/RESEARCH_PROBE_RESULTS.jsonl`.
- Pemeriksaan diff whitespace lulus.

## Batas yang masih terbuka (bukan disembunyikan sebagai PASS native)

- Belum menjalankan Roblox Studio. Tidak ada klaim “seluruh game bebas bug”.
- Physics masih approximate AABB: usaha gerakan akibat gravity dapat dianggap simulasi, sentuhan terbang cepat/swept sensor belum penuh, TouchEnded akibat teleport/cleanup belum parity native. Tahap ini menutup reproduksi anchored overlap, bukan seluruh semantik physics Roblox.
- Scheduler bukan seluruh engine frame phases/parallel Luau; recursive deferral dibatasi dan task.wait/Heartbeat timing masih mock.
- Enum EasingStyle/PlaybackState, TweenInfo identity, standard library yang absen, strict/type diagnostics dan Luau VM belum diperbaiki; ditangani evaluasi kompatibilitas tahap 2, bukan dianggap sudah selesai oleh probe.
- Full int64 overflow tidak dimodelkan oleh JS number; fokus tahap ini rounding nilai representable.
- Signal wrapper masih tabel proxy Lua; security boundary lengkap dan hostile-code isolation tetap tahap 3.
- Browser E2E baru dan native import belum dijalankan pada tahap ini. Tes alur Play/bot/export yang dijalankan adalah integration suite repo.

Kesimpulan: tidak ditemukan kegagalan tambahan pada scope regression yang dijalankan. Batas di atas tetap terbuka dan harus mengikuti tahap terkait. Tunggu persetujuan sebelum tahap 2.

## Referensi resmi

- https://create.roblox.com/docs/reference/engine/classes/IntValue.md
- https://create.roblox.com/docs/reference/engine/libraries/task.md
- https://create.roblox.com/docs/scripting/attributes
- https://create.roblox.com/docs/workspace/collisions
