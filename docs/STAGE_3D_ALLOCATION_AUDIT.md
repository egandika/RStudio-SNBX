# Tahap 3D — budget sebelum alokasi JS (audit kemajuan)

Tanggal: 2026-12-02. **Tahap 3 keseluruhan belum selesai.** Tidak ada push/merge; Tahap 4 belum dimulai.

## Repro sebelum perbaikan

Tes Lua baru menetapkan maxScriptInstances=6, membuat Folder + 2 Part, lalu Clone berisi 3 node. Clone berikutnya seharusnya ditolak sebelum menyalin. Implementasi lama tetap mengizinkannya; test gagal pada `Clone must preflight whole subtree`. Ini membuktikan ceiling handle/snapshot sebelumnya bukan budget penciptaan Instance.

## Implementasi dan kontrak

- `InstanceCreationBudget` dan scope sinkron di `instance.ts`: factory memeriksa budget **sebelum memanggil constructor**. Bridge membungkus constructor, getter, setter dan method host dalam scope milik engine. Scope dipulihkan dengan finally, termasuk nested scope dan exception; tidak memakai budget global yang tertinggal antar-engine.
- Script creation budget: default 2,048 Instance sepanjang engine session; Worker Probe dan Interactive Worker memakai **384**. Host/editor construction dan character startup tidak dihitung sebagai script creation. Input/snapshot Worker tetap dibatasi 512 node; budget ini tidak diklaim sebagai total node/browser-memory quota.
- `Clone()` menghitung subtree Archivable sebelum alokasi pertama. Root non-Archivable mengembalikan nil tanpa menghabiskan kuota. Subtree yang tidak muat ditolak tanpa partial clone atau pemanggilan constructor; traversal preflight juga membatasi ukuran stack pending sesuai sisa budget.
- Factory internal `CreateLocalPlayer`/`LoadCharacter` yang sebelumnya memakai direct new diarahkan melalui factory yang sama, sehingga pemanggilan dari Lua ikut dihitung. Tidak mengubah eksekusi host di luar scope.
- Budget Instance bersifat lifetime/cumulative, bukan jumlah node hidup; Destroy tidak mengembalikan slot. Ini mencegah create/destroy churn tak terbatas yang melewati batas handle dan mencegah klaim akurasi memory reclamation.
- Tween creation default **256 sepanjang session**, maksimal **32 goals** per tween. Validasi target Instance, TweenInfo dan tipe/nilai goals sebelum menyimpan tween. Replay tween yang sudah dibuat tidak menghabiskan slot creation baru.
- Tag storage default maksimal **128 nama aktif**, **1,024 asosiasi aktif**, **128 byte UTF-8 per nama**. Duplicate AddTag idempotent. RemoveTag melepas asosiasi dan membuang nama kosong agar slot dapat digunakan ulang. Target harus Instance hidup.
- Bridge guard mengecek ceiling handle sebelum generic method dipanggil, bukan hanya setelah method membuat objek/menambah storage.
- Resource snapshot mengungkap used/limit Instance, tween, tag names/associations serta limitHits monotonic. Worker Probe/Interactive Worker memeriksa counter tersebut; pcall tidak dapat menyembunyikan quota denial sehingga hasil palsu completed/playing terus-menerus tidak dihasilkan setelah pelanggaran itu.
- Ceiling yang dapat dikonfigurasi hanya bisa diturunkan; NaN, nol, noninteger dan nilai di atas maksimum ditolak. Manifest memperlihatkan defaults.

## Bug tambahan yang ditemukan saat audit

- Field privat TypeScript pada Tween (`target`, `goals`, dll.) sebenarnya masih merupakan properti JS runtime. Bridge sebelumnya mengizinkan akses/mutasi dari Lua. Ini dapat melewati validasi/retention limits dan merusak tween state. Getter Tween kini hanya mengekspos Play/Pause/Cancel/Completed/PlaybackState; setter non-Instance ditolak. Internal update/target/goals tidak dapat dipakai skrip. Test positif lifecycle/Completed tetap lulus.
- Resource snapshot yang disisipkan oleh Worker masih membawa label isolation main-thread dari engine lokal. Worker replies kini melabelinya dedicated-worker sesuai jalur eksekusi sebenarnya; top-level capability legacy tetap dibedakan.
- Wasmoon pcall untuk exception host mengembalikan js_error, bukan string Lua biasa. Test pesan quota memakai tostring(error) sebelum string.find; bukan mengubah error menjadi pass.

## Riset

Roblox creator-docs `content/en-us/reference/engine/classes/Instance.yaml` melalui GitHub API: Clone menyalin root dan descendants yang Archivable; root non-Archivable menghasilkan nil; Parent clone nil; referensi antar node salinan harus dipetakan ke salinan. Karena itu budget preflight mengikuti subtree yang benar, bukan semua descendants atau perkiraan satu handle per Clone.

Scope budget sengaja sinkron karena method bridge saat ini sinkron. Ini bukan AsyncLocalStorage, Worker-isolation pengganti, atau budget untuk arbitrary async host API.

## Bukti audit

- `tests/allocationBudget.test.ts`: constructor counter tidak bertambah ketika kuota ditolak; Clone preflight atomic (used tetap 0 pada penolakan), non-Archivable descendants dilewati, root non-Archivable nil, nested scopes serta restoration setelah exception. Lulus.
- Lua integration: budget 6 dipakai tepat 6 untuk Folder/Part/Clone; Clone berikut/new ditolak; root asli tidak berubah. Batas tag names/associations, idempotency, removal/reuse, nama UTF-8 oversized, tween creation cap, internal tween fields/methods ditolak. Snapshot counters diverifikasi.
- `SBOX_REQUIRE_LUAU=1 npm test`: **12 suite lulus**, mencakup seluruh regresi tahap sebelumnya, coin+10 physics, storage, multiplayer legacy, REST/MCP, native analyzer, Worker supervisors.
- `npm run build` termasuk TypeScript: lulus. Warning ukuran chunk Monaco tetap ada dan tidak disembunyikan.
- `git diff --check`: lulus.
- Chromium dev Worker Probe audit: source yang menangkap 500 percobaan Instance.new unparented dengan pcall tetap menghasilkan resource_exhausted; counter used tepat **384**, limitHits > 0. Resource isolation label dedicated-worker. Tidak perlu menunggu snapshot 512 nodes terlampaui.
- Chromium dev Interactive Worker: allocation-flood dengan pcall -> resource_exhausted; normal keyboard/bot physics masih menghasilkan coin+10, runaway timeout, parent sekitar 306 ticks, restart dan editor unchanged. Tidak ada pageerror.
- Chromium produksi UI: Interactive Worker keyboard/viewport/coin+10/stop/close lulus; bundled Worker Probe + WASM lulus. Tidak ada pageerror.

## Batas yang masih terbuka

- Belum total byte budget untuk attributes, nested table/value retention, seluruh bentuk string property dan transient Wasmoon/JS conversion. Counting Instance/tag/tween bukan bukti total heap terbatas.
- Host-created/editor/imported nodes di luar script scope tidak dibatasi oleh counter ini; deserialization/input punya batas terpisah, bukan satu allocator global.
- Clone dengan attributes/table besar masih dapat menyalin data besar walaupun jumlah node dibatasi. Ini memerlukan structured-data budget terpisah dan audit sebelum klaim hostile-input safety.
- Lifetime counters konservatif: failed construction setelah constructor mulai dapat tetap memakan slot; Destroy/tween completion tidak memulihkan kuota lifetime. Tidak ada klaim ini perilaku quota native Roblox.
- Worker fault resource classification masih sebagian berbasis pesan error; counter memperbaiki hidden quota denial, bukan menggantikan semua diagnostic code typed.
- Default Play/multiplayer legacy belum dimigrasi; Worker interaktif tetap opt-in dan tidak memiliki multiplayer. Jangan menyebut seluruh aplikasi sudah terisolasi.
- Browser/background/load/large-world performance dan native Studio belum diaudit menyeluruh. safeForUntrustedCode tetap false.

Tahap 3 belum ditutup dan tidak lanjut Tahap 4.

Follow-up: [Stage 3E structured-data checkpoint](STAGE_3E_DATA_BUDGET_AUDIT.md)
adds conservative cumulative payload accounting and bounded bridge traversal;
it does not establish a total browser-memory bound.
