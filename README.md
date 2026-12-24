# Omahku

PWA untuk urusan rumah tangga suami & istri: agenda, tugas, belanja, stok, menu, pakaian, perawatan, aset,
dokumen, target, kontak darurat, dan kesehatan. Tanpa build, di-host di GitHub Pages.
Backend: **Supabase** (login, PostgreSQL dengan RLS, realtime).

Panduan pemasangan dan pindah dari versi Appwrite: [`TUTORIAL.md`](TUTORIAL.md).

```
index.html · sw.js · manifest.webmanifest
js/config.js                 URL & publishable key Supabase  <-- isi ini
js/data.js                   data, akun, undangan, antrean offline, realtime, impor cadangan
js/app.js · pages.js         login, router, Beranda, Pengaturan
supabase/schema.sql          tabel, aturan keamanan (RLS), fungsi
.github/workflows/supabase-ping.yml   ping berkala agar proyek gratis tidak di-pause
vendor/supabase.js           supabase-js 2.121.0 (self-hosted)
```
