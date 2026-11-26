# QueryFlow

QueryFlow adalah Chrome Extension untuk menjalankan query SQL di FASIH SQL Lab (dibangun dari dasar Superset) dan mengunduh hasilnya sebagai file Excel.

- Integrasi: FASIH Dashboard / FASIH SQL Lab
- Contoh penggunaan parameter: SE2026 — Sensus Ekonomi 2026
- Initiated by: D.Agung Sungkono

QueryFlow adalah utilitas independen, bukan produk atau dokumentasi resmi BPS/FASIH.

## Cara Pakai

### 1. Siapkan SQL

Simpan file `.sql` di dalam folder. Jika query ingin dijalankan sebagai satu batch, kelompokkan file-file tersebut dalam subfolder yang sama. Contoh:

```text
Query/
├── Agregat/
│   ├── tabel-1.sql
│   └── tabel-2.sql
└── Mikro/
    └── tabel-3.sql
```

QueryFlow mengimpor file SQL dalam subfolder. File `.sql` yang berada langsung di root folder pilihan diabaikan.

### 2. Impor folder

1. Buka QueryFlow, lalu klik **Import Folder SQL**.
2. Pilih folder `Query` (folder induk), bukan subfolder `Agregat` atau `Mikro`.
3. Setelah daftar folder dan query muncul, pilih query yang akan dijalankan. Semua query terpilih secara default.

QueryFlow menyimpan salinan lokal (snapshot). Jika isi file SQL berubah, impor folder lagi untuk memperbarui snapshot.

### 3. Buka SQL Lab

1. Buka [FASIH SQL Lab](https://fasih-dashboard.bps.go.id/superset/sqllab/) dan login.
2. Pilih database, schema, dan LIMIT yang sesuai.
3. Buka QueryFlow dari tab SQL Lab tersebut. Jangan tutup tab atau panel selama query berjalan.

### 4. Jalankan query

- Klik **Run** di samping satu file untuk menjalankan satu query.
- Klik **Run Folder** untuk menjalankan semua query yang dipilih dalam folder secara berurutan.
- Klik **Stop** untuk menghentikan proses. Hasil yang sudah diterima tetap diunduh sebagai Excel parsial.
- Klik nama file untuk melihat SQL; gunakan **Copy** untuk menyalin SQL dengan filter wilayah yang dipilih.

Hasil setiap query menjadi satu sheet Excel. Hasil satu folder digabung dalam satu workbook; file besar dapat dipecah menjadi beberapa bagian bernomor. Jika satu query gagal, hasil yang sudah terkumpul tetap diunduh.

### Filter wilayah

Filter wilayah hanya diterapkan pada SQL yang menggunakan parameter `filter_provinsi` dan `filter_kabupaten`. Isi kode provinsi (Level 1) atau kode kabupaten/kota (Level 2); jika Level 2 diisi, Level 1 tidak digunakan. Biarkan keduanya kosong untuk tidak menerapkan filter wilayah dari QueryFlow.

Contoh parameter dalam SQL:

```sql
WITH param_wilayah AS (
    SELECT
        '' AS filter_provinsi,
        '' AS filter_kabupaten
)
```

## Run dari Excel (daftar nilai sebagai WHERE)

Selain impor folder SQL, QueryFlow bisa menjalankan query dengan daftar nilai dari file Excel sebagai filter `WHERE`:

1. Di panel, buka bagian **Run dari Excel**, klik **Pilih File Excel** (.xlsx/.xls). Sheet pertama dibaca; baris pertama dianggap header.
2. **Centang kolom** yang mau dipakai (boleh lebih dari 1). Tiap kolom mendapat placeholder dari nama header-nya, misal kolom `kode` → `{{KODE}}`, kolom `kode wilayah` → `{{KODE_WILAYAH}}`. Atur tipe tiap kolom (Teks → `'a','b'` dengan escape kutip, atau Angka → `1,2`). Nilai kosong dilewati, baris duplikat dibuang otomatis.
3. Tulis query SQL di textarea dengan placeholder kolom, contoh:
   ```sql
   SELECT * FROM t WHERE kode IN ({{KODE}}) AND tahun IN ({{TAHUN}})
   ```
   Placeholder `{{LIST}}` tetap bisa dipakai sebagai alias kolom pertama. Untuk pasangan kolom yang harus sebaris (bukan kombinasi silang), pakai tuple:
   ```sql
   SELECT * FROM t WHERE (kode, tahun) IN ({{TUPLES}})
   ```
4. Atur **baris per batch** (default 1000; satu batch = satu query, berisi baris-baris yang sama untuk semua kolom) dan **jeda antar batch** (default 3 detik, agar ritme query tidak terlalu agresif terhadap database bersama).
5. Klik **Run dari Excel**. Setiap batch mengganti placeholder lalu dijalankan di SQL Lab dengan jeda di antaranya; semua hasil digabung menjadi satu file Excel (`excel-where-list.xlsx`, dipecah bernomor bila besar).

## Mode IPAS (v0.5.0, DRAFT — belum teruji di IPAS sungguhan)

QueryFlow juga bisa berjalan di IPAS Workspace (`ipas.bps.go.id/workspace`), lewat node **SQL Agent**. Mode ini dibuat justru karena IPAS membatasi satu run maksimal **5.000 baris** (kontrol Limit maksimal 5.000).

Cara pakai:

1. Buka workspace IPAS, buka panel node **SQL Agent 1** (panel harus sudah terbuka — QueryFlow tidak bisa mengklik node di canvas flow, karena canvas-nya GoJS).
2. Buka QueryFlow dari tab IPAS tersebut. Header panel berubah menjadi "Integrasi · IPAS".
3. Isi **Run dari Excel** seperti biasa (file Excel, kolom, placeholder `{{LIST}}` / `{{TUPLES}}`, baris per batch, jeda).
4. Klik **Run dari Excel → XLS IPAS**. Per batch Excel, QueryFlow mengulang halaman offset 0, 5.000, 10.000, … — tiap halaman menjalankan SQL dengan `ORDER BY` (ditambahkan `ORDER BY 1` bila query belum punya) + `LIMIT 5000 OFFSET <offset>`, Limit IPAS diatur ke 5.000, lalu klik **Run**, tunggu status **COMPLETED** + "Data berhasil dimuat.", lalu klik tombol **XLS**-nya IPAS. Berhenti saat satu halaman mengembalikan < 5.000 baris.

Yang penting diketahui:

- **Tiap halaman = 1 file XLS dari IPAS sendiri.** File-file itu **tidak digabung** oleh QueryFlow di v0.5.0. Satu batch Excel bisa menghasilkan beberapa file XLS.
- Hasil **tidak dibaca dari tabel** di halaman (tabel IPAS 233 kolom, pagination 50 baris/halaman) — datanya diambil lewat tombol export XLS IPAS.
- Tombol export XLS di IPAS adalah tombol icon-only tanpa nama/teks di DOM. QueryFlow melokalisasinya dari posisi: tombol kedua setelah kotak "Cari data...", lalu memverifikasi dengan hover bahwa tooltip-nya "Ekspor ke Excel" sebelum mengklik. Kalau verifikasi gagal, halaman itu dibatalkan (tidak diklik) dan error ditampilkan.
- Stop: tombol panel berubah menjadi Stop; di IPAS itu mengklik **Cancel Job** yang muncul saat job berjalan.
- **Belum teruji:** tidak ada satu pun Run, klik XLS, pengisian editor Monaco, pengaturan Limit, atau unduhan yang pernah dicoba di IPAS sungguhan. Semua selector di atas berasal dari inspeksi read-only 26 Nov 2026 (tidak ada Run/Save/export yang diklik saat inspeksi). Nama file hasil export IPAS juga belum diketahui — QueryFlow hanya menunggu adanya unduhan baru di Chrome setelah klik XLS.

## Pengaturan Lanjutan

Di setiap folder, aktifkan **Advanced settings** untuk mengatur:

- **Mulai Baris**: mulai mengambil hasil dari nomor baris ini.
- **Maks Total Baris**: batas jumlah baris yang diambil; kosong berarti tanpa batas.
- **Download Excel Tiap X Baris**: unduh hasil bertahap untuk mengurangi risiko kehilangan hasil jika proses panjang terganggu.

Pengaturan disimpan per folder. Nilai default biasanya cukup untuk penggunaan biasa.

## Instalasi untuk Development

Perlu Node.js 20.19+ atau 22.12+.

```bash
npm install
npm run build
```

Di Chrome, buka `chrome://extensions`, aktifkan **Developer mode**, pilih **Load unpacked**, lalu pilih folder `dist/`. Setelah membangun ulang, klik **Reload** pada extension.

## Catatan

- SQL dijalankan melalui sesi FASIH SQL Lab yang sedang login. QueryFlow tidak meminta atau menyimpan username/password.
- File SQL sumber tidak diubah. Snapshot disimpan lokal di browser.
- QueryFlow menambahkan pengurutan default bila query belum memiliki `ORDER BY`. Untuk pagination yang konsisten, gunakan `ORDER BY` dengan kunci unik.
- Panel harus tetap terbuka selama proses berjalan. Fitur resume belum tersedia; menjalankan ulang folder akan mengulang query dari awal.
- Versi ini ditujukan untuk FASIH SQL Lab dan IPAS Workspace (mode IPAS masih draft). Perubahan pada aplikasi FASIH/Superset atau IPAS dapat memengaruhi kompatibilitas.

## Changelog

### 0.5.0

- **Mode IPAS (DRAFT)**: Run dari Excel di IPAS Workspace (`ipas.bps.go.id/workspace`, node SQL Agent, engine Spark SQL). Karena IPAS membatasi satu run maksimal 5.000 baris, tiap batch Excel diulang per halaman 5.000 baris (`LIMIT 5000 OFFSET …`, `ORDER BY` ditambahkan bila belum ada) dan tiap halaman diekspor lewat tombol XLS IPAS sendiri — 1 halaman = 1 file XLS, file tidak digabung. Editor diisi lewat Monaco (`monaco.editor.getModels()[0].setValue`, fallback insertText), Limit diatur ke 5.000, Stop = klik "Cancel Job". Belum teruji di IPAS sungguhan (lihat "Mode IPAS" di atas).
- Jalur FASIH tidak berubah.

### 0.4.2

- **Run dari Excel kini mendukung lebih dari 1 kolom**: centang beberapa kolom, masing-masing dengan placeholder dari nama header-nya (misal `{{KODE}}`, `{{TAHUN}}`) dan tipe nilai sendiri-sendiri.
- Tambah placeholder `{{TUPLES}}` untuk filter pasangan kolom yang harus sebaris: `WHERE (kode, tahun) IN ({{TUPLES}})`.
- Batch kini dihitung per baris (bukan per nilai) sehingga baris yang sama tetap sebaris di semua kolom; placeholder `{{LIST}}` tetap berfungsi sebagai alias kolom pertama.

### 0.4.1

- Tambah **jeda antar batch** di Run dari Excel (default 3 detik, bisa diubah ke 0) agar ritme query menyerupai pemakaian manual dan tidak membebani database bersama.

### 0.4.0

- Tambah **Run dari Excel**: impor file .xlsx/.xls, pilih kolom daftar nilai, dan pakai sebagai filter `WHERE … IN ({{LIST}})` di query SQL.
- Tambah batching daftar nilai (default 1000 nilai per batch) agar klausa IN tidak terlalu panjang; hasil semua batch digabung ke satu Excel.
- Tambah pesan background `RUN_SQL_TEXT` untuk menjalankan SQL mentah dari sidepanel (refactor dari `RUN_SQL_FILE`).

### 0.3.5

- Tambah pilihan query untuk menjalankan hanya file yang dipilih dari sebuah folder.
- Tambah pengaturan per folder: baris awal, batas total baris, dan unduhan Excel berkala.
- Perbaiki pengambilan hasil besar agar transfer data SQL Lab dapat dilanjutkan per bagian.
- Tangani kondisi extension diperbarui saat panel atau service worker masih aktif.

### 0.3.4

- Tambah pengambilan hasil SQL bertahap untuk mendukung query dengan hasil besar.
- Tingkatkan ekspor Excel untuk menggabungkan hasil query dan menangani hasil parsial saat dihentikan atau terjadi error.
- Perbaiki urutan pagination serta pesan status saat query berjalan.

### 0.3.3

- Rilis awal QueryFlow untuk mengimpor kumpulan file SQL lokal dan menjalankannya di FASIH SQL Lab.
- Tambah filter parameter wilayah, eksekusi query per file atau per folder, dan ekspor hasil ke Excel.
