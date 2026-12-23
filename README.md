# Music Metadata Extractor

Aplikasi frontend untuk membaca metadata file audio, menampilkan native tags, memutar audio, dan mengekstrak embedded artwork.

## Menjalankan aplikasi

Persyaratan: Node.js 18 atau lebih baru.

1. Ekstrak ZIP.
2. Buka folder `music-metadata-extractor` di terminal.
3. Jalankan:

```bash
npm install
npm run dev
```

4. Buka alamat lokal yang ditampilkan Vite (biasanya `http://localhost:5173`).

Untuk membuat versi produksi:

```bash
npm run build
npm run preview
```

## Fitur

- Upload banyak file sekaligus dan drag & drop.
- Membaca common metadata, format/audio properties, serta native tags yang tersedia dari parser.
- Menampilkan dan mengunduh semua embedded artwork yang ditemukan.
- Preview dan pemutaran audio.
- Export metadata JSON per lagu atau seluruh library.
- Export ringkasan metadata ke CSV.
- Pencarian daftar lagu.
- Pemrosesan dilakukan di browser; file audio tidak dikirim ke server aplikasi.

## Format

Aplikasi menerima MP3, FLAC, M4A/MP4, WAV, OGG/OGA, Opus, AAC, WMA, AIFF, APE, WavPack, Musepack, DSF, dan DFF. Keberhasilan pembacaan bergantung pada dukungan parser `music-metadata-browser`, varian codec/container, dan struktur tag file. Format yang tidak didukung atau rusak akan ditampilkan dengan pesan kesalahan.

## Catatan penting

- Metadata hanya dapat diekstrak jika informasinya memang tersimpan di dalam file.
- Cover yang dapat diunduh adalah gambar yang tertanam di metadata audio. Aplikasi tidak mencari cover dari internet.
- Tombol "Download semua cover" memicu unduhan gambar satu per satu. Browser mungkin meminta izin beberapa unduhan.
- Untuk format yang punya banyak varian, tidak semua tag khusus akan selalu dikenali.
- Google Fonts digunakan untuk tampilan; aplikasi tetap berfungsi jika font eksternal tidak tersedia.

## Jika drag & drop belum bekerja

Versi ini menangani drop di seluruh halaman. Setelah mengganti file, jalankan ulang `npm run dev` atau refresh browser dengan Ctrl+F5. Pastikan Anda menarik file dari File Explorer ke tab browser yang menjalankan aplikasi, bukan ke terminal. Alternatifnya gunakan tombol **Pilih file audio**.
