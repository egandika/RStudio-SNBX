# Tahap 2 — audit fondasi diagnostik Luau (2A)

> Catatan historis 2A: bagian di bawah merekam kondisi saat audit 2A. Audit 2B terbaru ada di [STAGE_2B_AUDIT.md](STAGE_2B_AUDIT.md); scope current bukan lagi language-only. Tahap 2 ditutup untuk cakupan terbatas yang diuji, bukan parity penuh. Tahap 3 menunggu izin.

## Status yang jujur

**Fondasi bahasa/diagnostik telah diimplementasikan dan diaudit. Tahap 2 keseluruhan belum ditutup.** Subbagian 2B masih memerlukan definisi API Roblox, DataModel-aware type resolution, serta penutupan backlog datatype/library yang disebut pada tahap 1. Jangan lompat ke tahap 3 sebelum keputusan pengguna.

Riset menunjukkan analyzer Luau standalone tidak otomatis menjadi analyzer API Roblox. Karena itu hasil bagian ini berlabel `luau-language-only` dan `robloxApiTypes: unverified`; tidak diklaim memeriksa property engine, lifecycle, atau game benar. Roblox globals yang didaftarkan pada config diperlakukan `any`. Anotasi engine seperti BasePart belum dikenal dan dapat menghasilkan unknown-type diagnostic; itu keterbatasan environment pemeriksa, bukan bukti game salah. Membutuhkan pipeline definisi yang benar pada 2B, bukan menyembunyikan error atau membuat alias palsu.

## Implementasi

- Source Luau 0.748 dari codeload GitHub, SHA-256 archive `810b13d1480a7a2efa66fe356d7e551d2ba3548823a69a4df5a6597f2beb35e5`.
- `npm run setup:luau` membangun analyzer dan compiler secara eksplisit; tidak ada network download/build saat request. Source/binary/build outputs di `.tools/`, diabaikan Git. Build memerlukan make/C++17/tar; Windows memakai WSL atau executable tepercaya yang dikonfigurasi operator.
- Setup memverifikasi checksum pada fresh download. Direktori source existing digunakan kembali secara eksplisit, bukan diaudit integritasnya ulang. Tool response tidak mengklaim attestation versi executable. Override executable adalah konfigurasi administrator, tidak dapat dipasok pemanggil tool.
- `server/luauAnalysis.ts`: native type/lint analyzer lalu compiler `--null`; **tidak menjalankan game/source**. Tidak ada fallback ke regex/preprocessor untuk menghasilkan status pass.
- CLI driver upstream dibatasi melalui `scripts/isolate-luau-analyzer.mjs`: tidak mengikuti filesystem require, tidak mewarisi parent config. Parser, compiler, dan type solver upstream tidak diubah. Ini hardening terarah, bukan OS sandbox/memory quota lengkap.
- Delapan tool sekarang: tambahan `sbox_analyze_script({source})`, authenticated REST + Streamable HTTP/SSE/stdio MCP; tidak perlu browser terbuka. Browser AgentTools tidak mengeksekusi tool server-only secara diam-diam.
- Monaco melakukan debounce 450 ms, menampilkan status scope dan error/warning markers. Abort, model identity, source equality, dan model revision mencegah hasil source lama menimpa source baru. Berpindah model membersihkan markers.
- Diagnostik merujuk source asli yang tidak ditransformasi, SHA-256 source, line 1-based dan kolom UTF-16 untuk Monaco. Ini bukan source map lengkap untuk seluruh transformasi runtime.
- Source sementara dibersihkan pada success/failure/cancel; max source 256 KiB UTF-8, maksimal dua analisis aktif, deadline 10 detik per proses, output max 512 KiB/proses. Error/binary missing/output tak dikenal bukan pass.
- Credential browser hanya diizinkan pada endpoint analisis tertentu dengan same-origin guards; tidak dapat menggunakannya untuk tool mutasi agent.

## Research dan keputusan teknis

1. Release upstream yang ditemukan: 0.748. Prebuilt download terhalang host redirect yang tidak diizinkan lingkungan; memakai checksum-pinned source build, bukan bypass jaringan.
2. CLI `luau-analyze` menyediakan type/lint dan source directives; compiler dapat melakukan compile-only. Source `error(...)` diuji tetap pass statis dan tidak dieksekusi.
3. Standalone analyzer memiliki filesystem require resolver. Menggunakan temp directory saja tidak cukup mencegah pencarian `../`; resolver dinonaktifkan untuk single-source analysis.
4. `luau-lsp` mendukung Roblox defs dan sourcemap; strict DataModel diagnostics memerlukan konfigurasi, bukan otomatis dari syntax highlighting. Header/format definisi dan constructor/service specialization memerlukan compatibility work; file definisi terbaru bukan drop-in yang boleh diklaim sudah bekerja di standalone analyzer.
5. `luau-web` adalah kandidat VM browser, bukan pengganti Wasmoon satu baris. Perlu corpus ABI: userdata/Instance identity, vararg nil/multiple returns, yield/reentrancy/cancel, coroutine scheduling, host boundary, worker termination, browser compatibility dan upstream version. Tidak mengganti runtime pada 2A agar tidak merusak fase sebelumnya; jangan menyebut valid static Luau berarti browser Play mendukung grammar itu.

## Audit yang dijalankan

- `SBOX_REQUIRE_LUAU=1 npm test`: **delapan suite lulus**, native suite tidak di-skip.
- `npm run typecheck`: lulus.
- `npm run build`: lulus, termasuk TypeScript. Warning Wasmoon externalization dan chunk Monaco besar tetap ada.
- `git diff --check`: lulus.
- Native tests: strict annotation mismatch, syntax error, valid generics/export type/string interpolation, unknown global, source hash/baris asli, UTF-8→UTF-16 columns, require escape, compiler tanpa execution, binary hilang, malformed output, cancellation, dua slot concurrency, output flood, source size/NUL/type validation.
- Server integration: analisis tanpa browser, browser credential sempit, foreign Origin ditolak, MCP tool discovery dan native analysis melalui official MCP SDK.
- Real Chromium production preview: source salah→status fail + markers; source diperbaiki→pass dan markers hilang; edit cepat tidak meninggalkan obsolete marker; scope banner tampil; tidak ada pageerror. Dilakukan dua kali. Script tersimpan di `tests/diagnostics.browser.mjs`; Playwright dipasang terpisah di `.tools/browser`, tidak mengubah dependensi aplikasi.
- Server preview audit dihentikan setelah pengujian.

Tidak ditemukan kegagalan tambahan pada cakupan audit tersebut. Ini bukan klaim nol bug, native Roblox parity, atau security certification.

## Gate 2B sebelum tahap 2 dapat ditutup

- Definisi API Roblox dipin beserta provenance/license dan compatibility dengan analyzer; nil/type/security/API-version scope jelas.
- Test default CoinManager dengan anotasi BasePart tidak menghasilkan false diagnostic karena environment kosong.
- Test property salah dan argument datatype salah tertangkap, bukan disembunyikan oleh `any`.
- Tentukan DataModel/script hierarchy mapping dan ModuleScript require resolution tanpa host filesystem escape; unresolved context berstatus eksplisit.
- Tuntaskan evaluasi/backlog Enum/TweenInfo dan library yang dijanjikan, atau tetapkan scope dukungan dengan persetujuan pengguna.
- Audit regression ulang setelah integrasi. Jangan menandai 2B selesai berdasarkan lulusnya tes bahasa 2A.

## Referensi

- https://github.com/luau-lang/luau — CLI/compiler/analyzer dan build upstream.
- https://github.com/luau-lang/luau/releases/tag/0.748 — pinned release.
- https://github.com/JohnnyMorganz/luau-lsp — definitions/sourcemap/strict DataModel settings.
- https://github.com/xNasuni/luau-web/releases/tag/1.5 — kandidat interop VM browser, bukan validasi repo.
- Source CLI Luau 0.748 yang dibangun diperiksa untuk output format, config resolver, dan module resolver.

Perubahan belum commit/push/merge. Tetap pada branch sesi. Menunggu persetujuan untuk melanjutkan **2B**, bukan tahap 3.
