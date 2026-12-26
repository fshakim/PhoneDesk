# PhoneDesk

**Bahasa Indonesia** · [English](README.en.md)

Tampilkan dan kendalikan HP Android dari laptop Linux atau Windows, lewat USB, jaringan yang sama (Wi-Fi/LAN), atau
[Tailscale](https://tailscale.com). Layar HP, notifikasi, dan tombol kendali ada dalam satu jendela.

## Fitur

- **Layar HP** tampil di laptop: klik untuk mengetuk, geser untuk mengusap, ketik dari keyboard laptop.
- **Notifikasi** HP di panel samping dan sebagai notifikasi desktop.
- **Tombol kendali:** Kembali, Beranda, Terbaru, volume, daya, media, panel notifikasi, rotasi, foto layar, layar penuh.
- **Balas, hapus, dan hapus semua notifikasi** (butuh aplikasi pendamping; berlaku di kedua mode). Di mode USB,
  HP dan laptop juga harus satu Wi-Fi atau terhubung Tailscale.
- **Panduan layar kunci:** letak tombol PIN atau titik pola saat layarnya tampil hitam di laptop.
- **Cari HP otomatis** di LAN dan Tailscale.
- Tiga pilihan kualitas video untuk menyesuaikan kecepatan jaringan.

## Dua cara menyambungkan

| | **Mode adb** ([scrcpy](https://github.com/Genymobile/scrcpy)) | **Aplikasi pendamping** |
|---|---|---|
| Pasang aplikasi di HP | Tidak perlu | Sekali |
| Tanpa kabel | Tergantung HP | Ya |
| Balas / hapus notifikasi | Bila aplikasi pendamping terpasang | Ya |
| Sentuh dan ketik | Lebih mulus | Langsung; ketikan diisikan ke kolom |
| Matikan layar HP sambil dipantau | Bisa | Tidak |
| Versi Android | 5 ke atas | 9 ke atas |

## Kebutuhan

- Linux (dikembangkan di Linux Mint 22.3) atau Windows 10/11 ([lihat di bawah](#windows))
- Node.js 20 atau lebih baru
- `adb` (Android platform-tools)
- Google Chrome atau Chromium, atau Microsoft Edge di Windows (dibutuhkan WebCodecs untuk video)
- Linux: `notify-send` untuk notifikasi desktop

## Pemasangan di Linux

```bash
git clone https://github.com/fshakim/PhoneDesk.git
cd PhoneDesk
npm install                 # sekali saja
bash phonedesk.sh           # buka aplikasinya
bash install-shortcut.sh    # opsional: masukkan ke menu aplikasi
```

## Windows

1. Pasang [Node.js](https://nodejs.org) versi LTS.
2. Unduh [Android platform-tools](https://developer.android.com/tools/releases/platform-tools), ekstrak ke
   `C:\platform-tools` (kalau Android Studio sudah terpasang, langkah ini tidak perlu).
3. Unduh proyek ini (`git clone` atau **Code → Download ZIP**), lalu klik dua kali **`phonedesk.cmd`**.
   Pertama kali, dependensinya dipasang otomatis.
4. Opsional, buat pintasan di Desktop dan menu Start:
   `powershell -ExecutionPolicy Bypass -File windows\install-shortcut.ps1`

PhoneDesk terbuka di Google Chrome, atau Microsoft Edge bila Chrome tidak ada. Sebagian HP perlu
[driver USB](https://developer.android.com/studio/run/oem-usb) agar dikenali Windows.

Pengaturan disimpan di `%APPDATA%\PhoneDesk`. Notifikasi desktop muncul atas nama *Windows PowerShell*.
Kalau pernah memasang aplikasi pendamping dari laptop lain, pasang ulang dari laptop ini.

> Di mesin Windows milik GitHub Actions, tes, peluncur, skrip notifikasi, dan pembuat pintasan sudah berjalan.
> **Belum diuji dengan HP yang tersambung ke komputer Windows.**

## Persiapan di HP (sekali saja)

1. Setelan → Tentang ponsel → ketuk **Nomor build** 7 kali.
2. Opsi pengembang → aktifkan **Proses debug USB**.
3. Xiaomi/Redmi/POCO: aktifkan juga **Debug USB (Setelan keamanan)**, supaya bisa diklik dari laptop.
4. Colok kabel USB, centang **Selalu izinkan**, lalu ketuk **Izinkan**. Layar HP langsung tampil.

## Tanpa kabel: aplikasi pendamping (disarankan)

1. Sambungkan HP lewat USB.
2. Tekan **Pasang aplikasi pendamping** pada HP di daftar perangkat. PhoneDesk memasang APK, memberi izin
   (rekam layar, akses notifikasi, aksesibilitas, ubah setelan sistem, bebas penghematan baterai, serta
   *Mulai otomatis* di Xiaomi), dan memasangkan kunci.
3. Cabut kabel. HP muncul sebagai **Aplikasi di HP** dan tersambung lewat Wi-Fi atau Tailscale.
4. Di HP, izinkan PhoneDesk berjalan di latar belakang / mulai otomatis (penting di Oppo dan Xiaomi).

Kalau ada izin yang gagal diberikan otomatis, buka aplikasi PhoneDesk di HP; yang bertanda ✗ bisa dinyalakan di sana.

**Tanpa kabel sama sekali:** pasang [`vendor/phonedesk-companion.apk`](vendor/phonedesk-companion.apk) secara manual,
nyalakan izinnya di aplikasi, lalu di laptop pakai **Tambah HP dengan kode**.

**Melepas:** tekan **Hapus** di daftar perangkat, lalu hapus aplikasi PhoneDesk di HP.

## Tanpa kabel: debug nirkabel (mode adb)

- **Jadikan nirkabel:** saat HP tersambung USB, tekan tombol ini lalu cabut kabel. Perlu diulang setelah HP di-restart.
- **Pairing (Android 11+):** Opsi pengembang → *Proses debug nirkabel* → *Pasangkan perangkat dengan kode*.
  Isi IP, port, dan kodenya di form pairing, lalu sambungkan memakai IP dan port di halaman
  *Proses debug nirkabel* (port-nya berbeda dari port pairing).

> **Sebagian HP mematikan debug begitu kabel dicabut.** Ini terlihat di Oppo CPH1923 (Android 9).
> Untuk HP seperti itu, pakai aplikasi pendamping.

## Tailscale

Pasang Tailscale di HP dan laptop dengan akun yang sama, pastikan statusnya *Connected* di keduanya, lalu tekan
**Cari HP di jaringan**. Lewat data seluler, pilih kualitas **Hemat**.

## Kendali

| Di laptop | Di HP |
|---|---|
| Klik / tahan / geser | Sentuh / tekan lama / usap |
| Roda mouse | Gulir |
| Klik kanan / Esc | Kembali |
| Klik tengah | Beranda |
| Ketik (setelah klik layar) | Mengetik |
| Ctrl+V | Tempel clipboard laptop |

Foto layar mode adb disimpan ke `~/Pictures/PhoneDesk`; mode aplikasi masuk ke folder unduhan browser.

## Layar kunci (PIN / pola)

Android melindungi layar PIN, pola, dan password, sehingga bagian itu bisa tampil hitam di laptop: di aplikasi
pendamping, dan di mode USB pada Android 11 ke atas.
PhoneDesk menampilkan **panduan posisi**: titik pola atau tombol angka di atas layar. Klik atau gambar seperti biasa.
Yang dikirim hanya letaknya, bukan isi layar atau apa yang kamu masukkan. Panduan berasal dari aplikasi pendamping,
jadi aplikasinya harus terpasang, juga untuk mode USB. Mode USB di Android 10 ke bawah menampilkan layar kuncinya
langsung.

Panduan dikenali dari layar kunci bawaan Android. Pada tampilan kunci buatan pabrik HP, panduannya bisa tidak muncul.

## Masalah umum

| Gejala | Penyebab dan solusi |
|---|---|
| HP tidak muncul saat dicolok | Coba kabel data lain; sebagian kabel hanya untuk mengisi daya. |
| Status *unauthorized* | Buka layar HP, centang **Selalu izinkan**, ketuk **Izinkan**. |
| Tampil tetapi tidak bisa diklik | Xiaomi: *Debug USB (Setelan keamanan)*. Oppo/Realme: *Nonaktifkan pemantauan izin*. |
| Tidak bisa lewat Tailscale | Pastikan VPN Tailscale di HP benar-benar *Connected*. |
| Sambungan mati saat kabel dicabut | Pakai aplikasi pendamping. |
| Notifikasi tidak muncul atau tidak bisa dihapus | Di HP, cari **Akses notifikasi**, matikan lalu nyalakan PhoneDesk. Xiaomi: nyalakan juga **Mulai otomatis**. |
| Aplikasi di HP mati sendiri | Matikan penghematan baterai dan izinkan mulai otomatis. |

## Status pengujian

- Mode adb: emulator Android 14, serta Oppo CPH1923 (Android 9) lewat USB dan Tailscale.
- Aplikasi pendamping: emulator Android 9, Oppo CPH1923 (Android 9), dan Xiaomi 2312DRA50G (Android 16, HyperOS).
- Sentuhan langsung, pengendali keterlambatan, panduan layar kunci, dan hapus semua notifikasi: diuji menyeluruh
  di emulator Android 9. Di Xiaomi, pemasangan, layanan notifikasi, dan pembacaan layar pola sudah diperiksa.

## Batasan

- Suara HP tidak diteruskan.
- Hanya Android.
- Aplikasi yang melarang tangkapan layar (mis. perbankan) tampil hitam.
- Mode adb tanpa aplikasi pendamping: notifikasi dibaca tiap ±2,5 detik; bisa dilihat dan dibuka, tidak bisa
  dibalas atau dihapus.
- Mode aplikasi: ketikan diisikan ke kolom yang sedang fokus (Enter di Android 9 tidak mengirim). Saat jaringan lambat,
  gambar diburamkan dan sebagian frame dilewati agar tetap mengikuti HP. Di Android 14 ke atas, izin rekam layar diminta setiap kali tersambung.

## Keamanan

- Server di laptop hanya mendengarkan di `127.0.0.1` dan memakai token.
- Aplikasi di HP mendengarkan di port 27185, hanya untuk alamat lokal/Tailscale. Data dienkripsi (AES-256-GCM)
  dengan kunci pasangan. Kunci disimpan di `~/.config/phonedesk/config.json` (hanya terbaca pemiliknya), atau
  `%APPDATA%\PhoneDesk\config.json` di Windows.
- Pemegang kunci pasangan bisa melihat dan mengendalikan HP. Jangan dibagikan.
- **Jadikan nirkabel** membuka port adb 5555 di HP sampai HP di-restart. Hindari di Wi-Fi publik.

## Pengembangan

```bash
npm test                  # tes unit
bash android/build.sh     # bangun ulang APK (butuh Android SDK dan JDK)
```

| Folder | Isi |
|---|---|
| `server/` | Server Node.js: adb, protokol scrcpy, aplikasi pendamping, notifikasi |
| `public/` | Antarmuka web |
| `android/` | Kode aplikasi pendamping (Java, tanpa Gradle) |
| `test/` | Tes unit |
| `windows/` | Peluncur dan pembuat pintasan untuk Windows |
| `vendor/` | APK pendamping dan `scrcpy-server` |

APK ditandatangani dengan kunci lokal yang dibuat saat membangun. Kalau kamu membangun ulang di laptop lain,
hapus dulu versi lama di HP sebelum memasang.

Pengaturan lewat variabel lingkungan: `PHONEDESK_PORT` (default 27184), `PHONEDESK_ADB` (lokasi adb),
`PHONEDESK_CONFIG` (default `~/.config/phonedesk`, di Windows `%APPDATA%\PhoneDesk`).

## Komponen pihak ketiga

- `vendor/scrcpy-server` adalah server dari [scrcpy](https://github.com/Genymobile/scrcpy) 4.0,
  lisensi [Apache 2.0](vendor/scrcpy-LICENSE).
- [ws](https://github.com/websockets/ws), lisensi MIT.
