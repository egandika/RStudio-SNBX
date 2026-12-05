# Tahap 2B — audit API Roblox dan konteks editor

Tanggal: 2026-12-02. Status: **selesai untuk cakupan terbatas yang diuji**, bukan parity penuh Roblox/Studio. Tahap 3 menunggu izin pengguna. Tidak ada push/merge.

## Cakupan dan hasil

- Definisi Roblox security `None` dari luau-lsp commit `0de6a18a0259de9596264e925c1bb4e12ad754e8`; SHA256 `8aba2dc66d16a620e5dd286129c7cbe45608a5690befa2310d0b8f5b917dc7d3`. Source dan lisensi MIT disimpan di `vendor/roblox`.
- Native analyzer memuat definisi, mengirim receipt API-loaded, dan memeriksa source asli. Default strict; directive source tetap dihormati. Receipt bukan attestation executable atau bukti gameplay benar.
- Constructor dan service literal memiliki tipe kelas konkret, bukan fallback `any`. Nama kelas/service tidak dikenal gagal. Batas 8 constructor / 12 service per job eksplisit; overflow menghasilkan unsupported. Factory dinamis tetap terbatas, bukan diklaim akurat.
- Snapshot DataModel dibatasi 128 node, kedalaman 32, dan 512 KiB source agregat. ID tidak pernah dipakai sebagai filesystem path. Hanya Instance subclass diterima; metadata kontrol, ID duplikat, siklus dan overlimit ditolak.
- Resolver AST literal menangani require melalui properti/index, WaitForChild/FindFirstChild satu argumen, serta GetService untuk service unik pada root snapshot. Jalur arbitrary filesystem/package/network tidak diikuti. File ModuleScript dibuat dengan nama internal module_N.luau.
- Lookup properti, lookup anak, dan lookup service memakai edge terpisah. Anak bernama Destroy tidak menggantikan metode Destroy; FindFirstChild masih dapat mengambil anak itu. Nama anak duplikat tidak dipilih secara diam-diam. Member warisan tidak ditimpa deklarasi anak.
- GetService mengembalikan tipe node konteks bila service unik ada di root; child ModuleScript dapat dianalisis tanpa menghapus pemeriksaan tipe.
- Editor mengirim snapshot/source, menyegarkan perubahan konteks, memfilter marker berdasarkan script ID, menampilkan scope/status dan jumlah diagnostik skrip lain. Endpoint meneruskan context ke analyzer.
- File/line/script ID diagnostik ModuleScript diuji; kolom UTF-16 source asli tetap digunakan. Pesan native multiline diparse tanpa menelan output arbitrer.
- CoinManager asli sekarang lulus strict native analysis. Callback diberi anotasi Player, objek hasil lookup diperiksa dengan IsA sebelum named casts BasePart/Model/IntValue. Tidak memakai any/nocheck. Preprocessor runtime menghapus named assertions secara token-aware; complex casts ditolak, komentar/string tidak diubah.
- Runtime Enum EasingStyle/EasingDirection/PlaybackState memakai EnumItem; TweenInfo immutable, default Quad/Out, argumen enum salah ditolak, typeof dan callback Completed memakai tipe yang benar. Formula easing diperluas untuk set enum yang dideklarasikan.

## Bug yang ditemukan dan diperbaiki melalui audit

1. Overload fallback menghilangkan tipe Part sehingga Position=string lolos: fallback generic pada overload terspesialisasi dihapus; default strict diaktifkan; tes positif/negatif ditambahkan.
2. Require resolver melakukan traversal berulang walaupun RequireTracer sudah bottom-up: diperbaiki dengan node/file mapping.
3. Endpoint membuang context sehingga marker salah script ID: ditemukan Chromium; forwarding diperbaiki.
4. Diagnostik native multiline dianggap output asing: continuation yang dikenal kini diterima, output tidak dikenal tetap fail-closed.
5. CoinManager gagal strict: anotasi callback + guard kelas + explicit named casts, lalu audit native dan gameplay terpisah.
6. Child yang berbenturan dengan metode/properti dapat salah ter-resolve: edge dipisahkan dan member warisan diperiksa; negative regressions ditambahkan.
7. GetService kehilangan tipe node snapshot: return type memilih service root yang unik.
8. TweenInfo awalnya berupa mutable copied Lua table dan easing berupa string: immutable handle dan EnumItem identity dipertahankan melintasi bridge.

## Bukti audit final

- `npm run setup:luau`: berhasil; updater CLI idempotent dan native analyzer berhasil dibangun ulang.
- `SBOX_REQUIRE_LUAU=1 npm test`: sembilan suite lulus. Termasuk runtime Lua, bot coin +10 lewat physics, storage/multiplayer/bridge, native diagnostics, dan API/context.
- Suite API: wrong datatype ditolak; valid Vector3 diterima; unknown class/service gagal; ModuleScript return/error mapping; actual CoinManager pass; literal method/service require; duplicate/collision negatif; context metadata/class/cycle/size/node limits; constructor bound dan overflow.
- `npm run build`: lulus (termasuk TypeScript). Vite tetap memberi warning ukuran chunk besar, bukan disembunyikan.
- `git diff --check`: lulus.
- Chromium `tests/diagnostics.browser.mjs`: actual CoinManager pass sebelum source diganti; native fail/pass; marker Monaco; Part.Position=string ditolak; rapid correction; banner pinned API; tidak ada pageerror.
- Runtime Lua: TweenInfo typeof/default/immutability/enum validation; Completed EnumItem; string/comment-safe named cast erasure dan complex-cast rejection.

## Batas yang tetap eksplisit

- Ini bukan luau-lsp penuh: tidak ada seluruh Roblox magic/refinement, Rojo project loader, atau inference otomatis untuk hierarchy yang dibuat dinamis. Cast eksplisit tetap tanggung jawab penulis; demo memakai guard kelas sebelum cast. Nonliteral factory, overload yang tidak dipilih literal, recursive/timed lookup, nama kompleks dan project luas dapat memerlukan anotasi atau menghasilkan diagnostic/unsupported. Snapshot bukan jaminan kondisi saat runtime.
- Source directives nonstrict/nocheck memengaruhi kekuatan pemeriksaan. Pass berarti tidak ada reported error dalam konfigurasi itu, bukan semua bug pasti terdeteksi.
- Runtime tetap Wasmoon/Lua 5.4 + subset preprocessor, bukan VM Luau native. Named casts hanyalah erasure; generic functions, aliases, interpolation dan sintaks Luau lain belum dijanjikan bisa Play. Keputusan migrasi/isolation memerlukan tahap lanjutan, bukan diganti secara spekulatif.
- Tween easing tidak diverifikasi numeriknya terhadap engine Studio; timing/repeat/delay/lifecycle belum diklaim parity penuh. Live docs bisa menambah enum di luar pinned set.
- Hostile-code OS/Worker isolation dan memory quotas belum diselesaikan; itu Tahap 3. API definitions berlisensi/pinned tidak membuat eksekusi browser aman untuk kode tak tepercaya.
- Tidak ada verifikasi native Roblox Studio/import/Rojo/gameplay di mesin pengguna. Tidak ada klaim bebas seluruh bug.

## Riset

- Luau upstream 0.748 parser/compiler/analyzer dan RequireTracer (pinned source).
- JohnnyMorganz/luau-lsp pinned None definitions, metadata magic constructor/service dan lisensi MIT.
- Roblox creator-docs `content/en-us/reference/engine/classes/Instance.yaml`: FindFirstChild mengembalikan Instance atau nil, lookup anak berbeda dari akses properti; recursive lookup punya kontrak terpisah.
- Roblox creator-docs `content/en-us/reference/engine/datatypes/TweenInfo.yaml`: immutable, defaults 1/Quad/Out/0/false/0. Sumber diambil melalui GitHub API. Versi live dapat berbeda dari set enum pinned.
