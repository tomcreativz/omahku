# Omahku + Supabase + GitHub Pages

Perkiraan waktu: 20–30 menit. Lakukan berurutan.

## 0. Amankan data lama (sebelum mengganti file apa pun)

1. Kalau proyek Appwrite sedang ter-pause, **Restore** dulu.
2. Buka Omahku **di setiap HP** saat online. Tunggu sampai tidak ada tulisan "Mengirim … perubahan".
3. Di HP pembuat rumah: **Pengaturan → Unduh cadangan data (JSON)**. Simpan file ini.
4. Jangan hapus proyek Appwrite sampai data di Supabase sudah Anda periksa.

## 1. Buat proyek Supabase

1. Daftar di <https://supabase.com> → **New project**. Region: Singapore. Simpan password database.
2. Paket gratis hanya boleh punya 2 proyek aktif.

## 2. Buat database

**SQL Editor → New query** → tempel seluruh isi `supabase/schema.sql` → **Run**. Harus "Success".

## 3. Atur login

1. **Authentication → Sign In / Providers → Email**: **matikan "Confirm email"**, lalu simpan.
2. **Authentication → URL Configuration**:
   - **Site URL**: `https://USERNAME.github.io/omahku/`
   - **Redirect URLs**: tambahkan alamat yang sama.

## 4. Isi js/config.js

Salin **Project URL** dan **publishable key** (atau `anon` key) dari Project Settings.

```js
SUPABASE_URL: "https://abcdefgh.supabase.co",
SUPABASE_KEY: "sb_publishable_....",
```

Keduanya aman terlihat publik. **Jangan pernah** memakai `secret` / `service_role` key.

## 5. Unggah ke GitHub

1. **Add file → Upload files** → seret isi folder (`index.html`, `sw.js`, `js`, `vendor`, `supabase`, `README.md`, `TUTORIAL.md`) → **Commit**.
2. Hapus file lama `vendor/appwrite.js` (buka file → ikon tempat sampah).
3. Folder `.github` biasanya tersembunyi dan tidak ikut terseret. **Add file → Create new file**, beri nama
   `.github/workflows/supabase-ping.yml`, tempel isinya, lalu **Commit**.

## 6. Nyalakan ping otomatis (agar tidak di-pause)

1. Tab **Actions** → **Ping Supabase** → **Run workflow**.
2. Pastikan hasilnya centang hijau. Setelah itu berjalan sendiri tiap 6 jam.

Catatan jujur: Supabase tidak menyebut batas pasti "sepi", dan GitHub tidak menjamin jadwalnya selalu tepat.
Bila Supabase mengirim email peringatan akan di-pause, cek tab **Actions**. Kalau tetap ter-pause:
dashboard Supabase → **Resume project** (data tetap ada, bisa dipulihkan sampai 1 tahun).

## 7. Daftar ulang dan pindahkan data

Akun Appwrite tidak ikut pindah, jadi:

1. Pembuat rumah: **Daftar** → **Buat rumah**.
2. **Pengaturan → Buat tautan undangan** (isi email pasangan) → kirim lewat WhatsApp.
3. Pasangan membuka tautan → **Daftar** dengan email itu → langsung bergabung.
4. Pembuat rumah: **Pengaturan → Impor cadangan (JSON)** → pilih file dari langkah 0.
5. Isi lagi **key AI keluarga** dan aktifkan lagi **PIN** di tiap HP (keduanya tidak ikut pindah).
6. Setelah berdua terdaftar, boleh matikan **Allow new users to sign up** (Authentication → Sign In / Providers)
   agar orang lain tidak bisa mendaftar. Nyalakan sebentar bila perlu mengundang lagi.

## Lupa password

Email bawaan Supabase **hanya terkirim ke anggota tim proyek** (biasanya hanya email akun Supabase Anda)
dan dibatasi beberapa email per jam. Untuk email lain, ganti password lewat **SQL Editor**:

```sql
update auth.users
set encrypted_password = extensions.crypt('PasswordBaru123', extensions.gen_salt('bf'))
where email = 'pasangan@email.com';
```

Alternatif: pasang SMTP sendiri (Authentication → Emails → SMTP Settings).

## Masalah umum

| Gejala | Solusi |
|---|---|
| Daftar tidak langsung masuk | "Confirm email" masih menyala (langkah 3) |
| "Gagal memuat data" | Cek `js/config.js`, pastikan `schema.sql` sudah dijalankan, proyek tidak di-pause |
| Tautan undangan ditolak | Email yang dipakai mendaftar harus sama dengan yang diundang; tautan berlaku 7 hari |
| Tampilan masih versi lama | Buka saat online, muat ulang dua kali |
| Lebih dari 2 anggota | `update public.households set max_members = 3;` di SQL Editor |

## Setelah mengubah file aplikasi

Naikkan `VERSION` di `sw.js` agar cache lama dibuang.
