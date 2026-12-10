# Omahku (versi Appwrite)

PWA bergaya **neobrutalism** untuk urusan rumah tangga suami & istri. Tanpa build, siap di-host di GitHub Pages.
Backend: **Appwrite Cloud** (login, database, realtime, undangan pasangan lewat Teams).

👉 **Mulai dari [`TUTORIAL.md`](TUTORIAL.md)** — panduan lengkap langkah demi langkah.

## Fitur

- **Harian:** Beranda · Agenda · Tugas Rumah (berulang) · Daftar Belanja · pencarian semua menu.
- **Rumah:** Stok · Menu Dapur (bisa minta saran AI) · Pakaian · Perawatan Rumah & servis kendaraan · Aset & Dokumen.
- **Keluarga:** Target Keluarga · Kontak Darurat (112/119/110/113/115 + kontak sendiri) · Kesehatan (riwayat, pengukuran, imunisasi anak).
- **Lainnya:** undang pasangan, kunci PIN untuk Kesehatan serta Aset & Dokumen, mode gelap, cadangan JSON, bisa dipasang dan dipakai offline.

## Ringkas

1. Buat proyek Appwrite → daftarkan Platform Web (`localhost` dan `USERNAME.github.io`).
2. Buat database `omahku` → tabel `records` → kolom `kind` (varchar 32) & `data` (text) → izin **Users: Create** + **Row security ON**.
3. Isi `js/config.js` (Endpoint, Project ID).
4. Unggah ke GitHub → aktifkan Pages.
5. Undang pasangan lewat email di **Pengaturan**.

## Struktur

```
index.html · manifest.webmanifest · sw.js · .nojekyll
css/style.css          tema neobrutalism
js/config.js           Endpoint & Project ID  <-- isi ini
js/app.js              login, onboarding, tautan email, router
js/data.js             klien Appwrite, state, antrean offline, realtime, undangan
js/offline.js          penyimpanan di perangkat (IndexedDB)
js/lock.js             kunci PIN
js/modules.js          definisi modul + form & daftar generik
js/pages.js            Beranda, Pengaturan, menu
js/search.js           pencarian
js/ui.js · theme.js    helper tampilan, mode gelap
js/assets.js · assetcalc.js · documents.js     aset, kendaraan, dokumen
js/health.js · healthcalc.js · vaxcalc.js      kesehatan & imunisasi
js/kitchen.js · kitchenui.js · ai.js           belanja ↔ stok ↔ menu, saran AI
js/clothes.js          pakaian
vendor/appwrite.js     Appwrite Web SDK (self-hosted)
fonts/ icons/          Space Grotesk, ikon PWA
```
