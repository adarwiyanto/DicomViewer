# Adena DICOM Viewer 2.8.0 — Windows x64

Build recovery dari source v2.7.4 HOTFIX_UI, dengan dua codec WASM dipulihkan dari patch v2.7.3. Versi 2.8.0 merupakan baseline update minor recovery; source original tidak diubah.

## Cara menjalankan
### Paket siap jalan
Ekstrak seluruh ZIP Windows x64 ke folder lokal (misalnya D:\Github\DicomViewer\release-2.8.0). Buka **Adena Dicom Viewer.exe** dari folder tersebut. Jangan jalankan EXE sendirian tanpa DLL, locales, resources dan file pendamping. Paket tidak memerlukan Node.js. Aplikasi/paket belum ditandatangani digital oleh Adena dan belum diuji pada mesin Windows fisik. Jika kebijakan keamanan Windows melarangnya, hubungi admin IT; jangan menonaktifkan perlindungan sistem.

### Source untuk development
Ekstrak ZIP source ke D:\Github\DicomViewer (disarankan folder baru/back up dulu jika sudah berisi source lama). Instal Node.js LTS x64 20/22 beserta npm. Jalankan START_WINDOWS.cmd. Pertama kali memerlukan internet untuk mengunduh dependency yang dikunci pada package-lock.json. Untuk menghasilkan installer NSIS/portable sendiri di Windows, jalankan BUILD_WINDOWS.cmd; hasil di dist. Jika butuh paket folder tanpa installer, jalankan npm ci lalu npx electron-builder --win --x64 --dir.

## Arsitektur dan kepemilikan
- **Patient Database Engine** — src/engines/patientDatabaseEngine.js, src/database: SQLite lokal, migrasi, repositori pasien/studi/series/instance, status, pengukuran, draft, AutoText dan export database. Satu pemilik koneksi database. Penulisan menggunakan file sementara lalu replace agar lebih aman terhadap interupsi. Backup database lama sekali sebelum migrasi: viewer.sqlite.pre-v2.8.0.bak.
- **DICOM Engine** — src/engines/dicomEngine.js, src/dicom, src/codecs, src/services/importService.js: import folder/ZIP, parsing dan decode DICOM, cache pixel, thumbnail/preview, geometri dan MPR cardiac. Viewer Canvas di renderer. Tidak tergantung provider AI. Database/persistence diakses melalui koneksi/repositori yang diinjeksi.
- **AI Engine** — src/engines/aiEngine.js dan src/services/aiOrchestrator.js: konfigurasi provider/model, fallback, percakapan per study, pemilihan template, single/multi agent, draft dan transkripsi. Preview diambil melalui antarmuka DICOM, tidak membaca decoder langsung. Penggunaan offline viewer tidak membutuhkan provider AI.
- **Main shell** — src/main/main.js: lifecycle Electron dan pengaturan path; src/main/preload.js: IPC bridge; src/renderer: UI workstation. Ketiga engine modul terpisah dengan kontrak/injeksi dependensi; tidak menggunakan tiga database fisik atau tiga proses Windows terpisah.
- IPC lama dipertahankan agar kompatibel dengan fungsi viewer yang dipulihkan.

## Data dan kerahasiaan
Program terpaket: %APPDATA%\Adena Dicom Viewer\viewer.sqlite. Development: %APPDATA%\Adena Dicom Viewer Dev\viewer.sqlite. Cache Chromium di %LOCALAPPDATA%. Lokasi import folder asli tetap direferensikan, sehingga jangan memindahkan/menghapus folder DICOM setelah diindeks. Import ZIP diekstrak ke ruang data aplikasi. Export DB hanya mengekspor indeks/metadata SQLite dan bukan backup lengkap gambar DICOM. Backup folder data dan file DICOM sebelum uji migrasi; jangan gunakan database produksi sebagai uji pertama.
Database belum dienkripsi penuh. File DICOM/metadata, draft, dan chat bersifat sensitif. Konfigurasi AI tersedia di Pengaturan; tidak ada API key pasien/dokter dalam paket. AI external memerlukan koneksi internet dan konfirmasi sebelum pengiriman. Jangan mengirim PHI tanpa izin/kebijakan yang sesuai; nama/ID pasien tidak dimasukkan otomatis dalam prompt chat utama, tetapi teks pengguna, metadata lain, riwayat, dan burned-in text gambar bisa tetap mengandung identitas. Jangan anggap proses tersebut sebagai anonimisasi. Aktifkan provider hanya jika sah menurut kebijakan tempat kerja.
Semua jawaban AI tetap draft/second reader. Pengukuran, decoder dan workflow belum divalidasi sebagai alat diagnostik klinis.

## Fitur dan status
- Worklist, import folder/ZIP, filter periode/RS/modalitas/status, pemilihan dan detail studi, export DB.
- Viewport 2x2 default, series, W/L, pan, zoom, scroll, invert, capture, export, pengukuran length/Cobb/ROI HU, ellipsoid/ratio, layout picker, fullscreen. Image asli hanya muncul setelah import.
- Mode cardiac mempertahankan workflow dan true MPR yang sudah ada. Calcium scoring, centerline, CPR, cross section dan stenosis yang sebelumnya nonaktif **tidak diimplementasikan baru**.
- AI Chat dengan mode single/multi dan scope chat/image/series/study, second opinion, template otomatis, laporan, AutoText. Analisis series/study mengikuti batas sampling profil AI, bukan jaminan semua slice dianalisis. Provider/model nyata membutuhkan konfigurasi dan verifikasi.
- Navigasi utama, pemilihan study pasien, draft laporan per study, UI gelap oranye merujuk mockup.
- Foto screenshot aktual: docs/workstation-actual-preview.png (database kosong, bukan gambar diagnostik).

## Pengujian
npm test: 4 pengujian engine — decoding/preview explicit little endian, import/index database SQLite dan isolasi draft study, validasi mapping IPC dan penolakan consent AI, template CT Urologi/Abdomen, instansiasi WASM JPEG-LS dan JPEG 2000. Uji tampilan dengan Chromium dan API stub: startup, empat viewport terlihat, navigasi Worklist/AI/Laporan/Pengaturan tanpa error console. Tidak ada data pasien nyata yang digunakan. Belum dilakukan end-to-end Windows, tes DICOM terkompresi klinis, akurasi pengukuran, panggilan API AI nyata, atau uji beban study besar.
