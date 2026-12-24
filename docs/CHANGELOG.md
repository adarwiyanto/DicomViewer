# 2.8.0 — Recovery workstation
- Baseline v2.7.4 HOTFIX_UI (source original tetap utuh).
- Restore charlswasm_decode.wasm dan openjpegwasm_decode.wasm dari patch v2.7.3.
- Pisahkan Patient Database, DICOM dan AI menjadi engine yang diregistrasikan secara mandiri.
- Desain workstation gelap-oranye sesuai mockup, lima nav utama, detail dan pemilih studi, empat viewport, draft laporan tersimpan per study.
- Pertahankan single/multi agent, template dan fallback; CT Urologi memakai CT Abdomen bila template sendiri tidak ada.
- Konfirmasi pengiriman ke AI; cegah perpindahan study selama analisis, simpan draft atau dikte; konfirmasi perubahan draft yang belum disimpan saat pindah study.
- Backup SQLite sebelum migrasi, satu instance aplikasi, replace file database via temp; versi dependency dikunci.
- Engine pengukuran dan algoritma cardiac dari source lama dipertahankan, tidak diberi klaim validasi klinis.
