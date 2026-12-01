# Arsitektur & Daftar Lengkap Fitur — SU-Scanner

Dokumentasi teknis menyeluruh mengenai arsitektur, alur data, modul inti, antarmuka pengguna, integrasi Google Drive/Sheets, dan seluruh fitur yang tersedia di sistem **SU-Scanner** (Pemindai & Penamaan Otomatis Dokumen **Surat Ukur (SU) ATR/BPN**).

---

## 1. Ringkasan Sistem & Stack Teknologi

| Komponen | Teknologi / Paket | Versi / Konfigurasi Aktual |
| :--- | :--- | :--- |
| **Framework & Runtime** | Next.js (App Router, Turbopack, Cache Components, Partial Prefetching, React Compiler) | `next` `16.4.6`, `react` `19.3.0`, `react-dom` `19.3.0` |
| **Bahasa & Validasi** | TypeScript + Zod | `typescript` `^5`, `zod` `^4.6.7` |
| **Styling & Ikon UI** | Tailwind CSS (Turbopack loader) + Lucide Icons + Custom Vector SVG Icon | `tailwindcss` `4.3.3`, `lucide-react` `^1.79.0`, [`src/app/icon.svg`](src/app/icon.svg) |
| **AI Vision (Cloud)** | Google GenAI SDK (`@google/genai`) + Vercel AI SDK (`ai`) | `@google/genai` `^3.6.1`, `ai` `^7.0.181` |
| **OCR Lokal & Searchable PDF** | Tesseract.js (Bahasa Indonesia `ind`) berjalan 100% di browser | `tesseract.js` `^7.0.0` |
| **Pembuatan & Pemecahan PDF** | `pdf-lib` (ekspor HD + layer teks) & `pdfjs-dist` + worker lokal | `pdf-lib` `^1.17.1`, `pdfjs-dist` `^6.5.438` (`/pdf.worker.min.mjs`) |
| **Konversi Foto & Arsip Lokal** | `heic-to` (HEIC/HEIF kamera iPhone) & `fflate` (ZIP & OOXML `.xlsx`) | `heic-to` `^1.6.7`, `fflate` `^0.8.3` |
| **Penyimpanan Lokal Browser** | IndexedDB (`su-scanner-history`, `su-scanner-offline-sync`) & `localStorage` | Riwayat ekspor, antrean offline, memori koreksi, konfigurasi Drive, statistik kuota AI |
| **Integrasi Cloud Arsip** | Google Apps Script Web App (`docs/google-apps-script-drive.gs`), Google Drive OAuth2 / Service Account | Subfolder bertingkat `Kecamatan/Kelurahan` + Google Sheets `Rekap_Scan_SU` |
| **Testing** | Node native test runner (`node --experimental-strip-types --test`) | `src/lib/su-formatter.test.ts` (3 suite, 26 test) |

---

## 2. Diagram Arsitektur Sistem End-to-End

```mermaid
flowchart TB
    subgraph Client["Browser Client (Next.js App Router + React 19)"]
        UI["UI Utama<br/>SuScannerApp, UploadScreen, DocumentWorkspacePanel, NamingExportPanel"]
        Modals["Modals & Tools<br/>CameraCaptureModal, ManualCropModal, BatchQueueModal, DriveExplorerModal, AiUsageSidebar"]
        Ingest["Pipeline Ingesti & Dekode<br/>document-scanner.ts, pdf-splitter.ts, heic-to"]
        Scan["Pemrosesan Citra Client-Side<br/>auto-crop.ts (4-Sudut + Coons Dewarp 8-Titik), image-quality.ts"]
        OCR["OCR Lokal Cadangan & Layer Ctrl+F<br/>local-ocr.ts (tesseract.js 4-Stage ROI) + local-ocr-parser.ts"]
        Fmt["Domain Logic, Kamus & Kalibrasi<br/>su-formatter.ts, wilayah-dict.ts, correction-memory.ts"]
        PDF["Generator PDF & Cadangan<br/>pdf-generator.ts (Direct JPEG Passthrough + Landscape), pdf-layout.ts, backup-export.ts"]
        LocalDB["Penyimpanan Browser<br/>IndexedDB (session-history, offline-queue) & localStorage"]
    end

    subgraph Server["Next.js Server API Routes"]
        ApiAI["POST /api/extract-su<br/>Vercel AI Gateway / Gemini Direct Chain"]
        ApiStatus["GET /api/drive/status"]
        ApiVerify["POST /api/drive/verify"]
        ApiDup["POST /api/drive/check-duplicate"]
        ApiUpload["POST /api/drive/upload"]
        ApiExplore["POST /api/drive/explore"]
        DriveSvc["drive-service.ts & drive-config.ts"]
    end

    subgraph External["Layanan Eksternal"]
        Gemini["Google AI Studio / Vercel AI Gateway<br/>gemini-3.5-flash -> 3.5-flash-lite -> 3.7 -> 3.8 -> 3.6"]
        GAS["Google Apps Script Web App<br/>docs/google-apps-script-drive.gs"]
        DriveAPI["Google Drive API v3 & Google Sheets"]
    end

    UI --> Ingest --> Scan
    Scan -->|Gambar Penuh + Crop Header| ApiAI --> Gemini
    ApiAI -->|JSON Terstruktur| Fmt
    ApiAI -.->|Fallback Otomatis / Offline| OCR --> Fmt
    Fmt --> PDF
    Modals <--> UI
    PDF -->|Download Lokal / Arsip| UI
    PDF -->|Simpan Metadata & Antrean| LocalDB
    UI --> ApiDup & ApiUpload & ApiExplore & ApiVerify & ApiStatus --> DriveSvc
    DriveSvc -->|Webhook Mode| GAS --> DriveAPI
    DriveSvc -->|OAuth2 / Service Account Mode| DriveAPI
```

---

## 3. Struktur Direktori & Peta Modul

### A. App Router & API (`src/app/`)
- [`src/app/layout.tsx`](src/app/layout.tsx): Metadata halaman (`lang="id"`), skip-link aksesibilitas (`#main-workspace`), dan styling global.
- [`src/app/page.tsx`](src/app/page.tsx): Entry point yang me-render `SuScannerApp`.
- [`src/app/icon.svg`](src/app/icon.svg): Ikon browser vektor SVG khusus SU-Scanner (`64×64`, motif lencana pemindai optik + lembar Surat Ukur + poligon peta bidang).
- [`src/app/globals.css`](src/app/globals.css): Token tema Soft Neo-Brutalism Bento Grid, animasi transisi halaman, floating navbar & floating bottom dock.
- [`src/app/api/extract-su/route.ts`](src/app/api/extract-su/route.ts): Endpoint ekstraksi Vision AI dengan validasi Zod, dukungan multi-gambar (halaman penuh + zoom header), Vercel AI Gateway, fallback model Gemini berantai, dan batas muatan/timeout.
- [`src/app/api/drive/status/route.ts`](src/app/api/drive/status/route.ts): Status autentikasi Google Drive aktif (`apps-script-env`, `oauth-refresh-env`, `service-account-env`, `apps-script-default`, `unconfigured`), ID folder induk default, URL Apps Script, dan ketersediaan Client ID browser.
- [`src/app/api/drive/verify/route.ts`](src/app/api/drive/verify/route.ts): Menguji koneksi folder induk Google Drive / Apps Script Web App.
- [`src/app/api/drive/check-duplicate/route.ts`](src/app/api/drive/check-duplicate/route.ts): Cek eksistensi berkas PDF dengan nama yang sama di subfolder `Kecamatan/Kelurahan` sebelum unggah.
- [`src/app/api/drive/upload/route.ts`](src/app/api/drive/upload/route.ts): Menerima payload PDF Base64 (batas `MAX_PDF_BASE64_CHARS = 14_000_000`, ±10 MB PDF), mengunggah ke subfolder `Kecamatan/Kelurahan`, menerapkan kebijakan konflik (`revision`, `overwrite`, `skip`), dan menyinkronkan baris rekap ke Google Sheets.
- [`src/app/api/drive/explore/route.ts`](src/app/api/drive/explore/route.ts): Mendukung 4 aksi manajemen arsip jarak jauh: `list`, `rename`, `move`, dan `init_sheet`.

### B. Komponen Antarmuka (`src/components/`)
- [`src/components/SuScannerApp.tsx`](src/components/SuScannerApp.tsx): Orkestrator state utama aplikasi (halaman 1 & 2, pipeline AI/OCR, navbar responsif *sticky-to-floating*, pintasan keyboard, sinkronisasi offline otomatis, serta dialog modal).
- [`src/components/UploadScreen.tsx`](src/components/UploadScreen.tsx): Layar awal unggah dokumen untuk Slot **Hal 1 (Data SU)**, Slot **Hal 2 (Peta Bidang — opsional)**, tombol kamera langsung, unggah PDF bundel multi-halaman, dan tombol akses Mode Batch.
- [`src/components/DocumentWorkspacePanel.tsx`](src/components/DocumentWorkspacePanel.tsx): Panel pratinjau & pengeditan dokumen lengkap dengan tab Hal 1/Hal 2, tombol **Tukar Hal 1 & 2**, rotasi `±90°`, **Auto-Crop**, buka modal crop manual 8-titik, zoom pratinjau, 5 filter scan (`Original`, `Magic Color`, `Grayscale`, `B&W Crisp`, `Redam Cap`), slider kecerahan/kontras, indikator ketajaman/silau, status layer Ctrl+F, serta **Floating Bottom Dock** responsif di seluruh ukuran layar saat halaman digulir ke bawah.
- [`src/components/NamingExportPanel.tsx`](src/components/NamingExportPanel.tsx): Panel formulir metadata SU, indikator kepercayaan per kolom (`Tinggi`/`Sedang`/`Rendah`), *autocomplete* Kamus Kota Medan, detektor konflik nama berkas di Drive, pemilih **Estimasi Ukuran & Kualitas PDF**, pemilih **Orientasi PDF** (Landscape/Auto), kontrol sekali klik anti-*double-click* untuk **Upload Langsung ke Drive**, unduh PDF, serta ringkasan riwayat/cadangan sesi.
- [`src/components/ManualCropModal.tsx`](src/components/ManualCropModal.tsx): Modal kalibrasi 4 sudut perspektif + 4 titik tengah tepi melengkung (*Coons-patch 8-point dewarping*) dilengkapi kaca pembesar (*loupe*) presisi.
- [`src/components/CameraCaptureModal.tsx`](src/components/CameraCaptureModal.tsx): Kamera live (`getUserMedia`) dengan mode bingkai (Portrait, Landscape, Full), deteksi kesejajaran tepi kertas (*Tepi Pas*), analisis blur/silau real-time (`analyzeRgbaImageQuality`), dan fallback ke kamera sistem.
- [`src/components/BatchQueueModal.tsx`](src/components/BatchQueueModal.tsx): Antrean pemrosesan massal multi-berkas / pemecahan bundel PDF ADF otomatis menjadi pasangan `(Hal 1, Hal 2)` atau lembar tunggal, lengkap dengan ekstraksi AI/OCR beruntun, revisi tabel, unduh ZIP, dan unggah Drive massal.
- [`src/components/DriveConfigDialog.tsx`](src/components/DriveConfigDialog.tsx): Pengaturan Folder Induk Drive, URL Apps Script Web App, tombol salin template Apps Script (`GOOGLE_APPS_SCRIPT_TEMPLATE`), uji koneksi, inisialisasi Sheet `Rekap_Scan_SU`, pengaturan auto-upload & kebijakan konflik (`revision` / `overwrite` / `skip`).
- [`src/components/DriveExplorerModal.tsx`](src/components/DriveExplorerModal.tsx): Penjelajah arsip Google Drive langsung dari dalam aplikasi untuk melihat folder Kecamatan/Kelurahan, mencari PDF, mengganti nama berkas, dan memindahkan berkas antar Kecamatan/Kelurahan.
- [`src/components/AiUsageSidebar.tsx`](src/components/AiUsageSidebar.tsx): Laci pemantau kuota AI harian (`DEFAULT_DAILY_AI_QUOTA = 250`), pemisahan hitungan Gemini Vision vs OCR Lokal, statistik token (input/output/total), log permintaan terbaru, dan hitung mundur reset harian (`00:00 America/Los_Angeles` / konversi WIB).
- [`src/components/InfoModals.tsx`](src/components/InfoModals.tsx) & [`src/components/AppDialog.tsx`](src/components/AppDialog.tsx): Panduan penggunaan, daftar pintasan keyboard, riwayat sesi lokal + ekspor CSV/XLSX/ZIP, dan fondasi dialog aksesibel (`focus-trap`, `Escape`).

### C. Engine & Domain Libraries (`src/lib/`)
- [`src/lib/su-types.ts`](src/lib/su-types.ts): Definisi tipe inti (`ScannedPageState`, `AiExtractionResult`, `SuNamingFields`, `PdfQualityPreset`, `PdfOrientationMode`, `DriveConflictPolicy`, `SessionHistoryItem`, `OfflineUploadJob`, `BatchQueuePair`, dsb.).
- [`src/lib/document-scanner.ts`](src/lib/document-scanner.ts): Dekode & normalisasi EXIF, konversi HEIC/HEIF, pembatasan sisi aman (`MAX_SOURCE_SIDE = 4096`), persiapan bundel 2 gambar untuk Vision AI (`prepareAiImageBundle`: full panel + zoom header), transformasi homografi & Coons-patch 8-titik untuk meluruskan lengkungan jilid buku, serta rendering 5 filter scan + kecerahan/kontras.
- [`src/lib/auto-crop.ts`](src/lib/auto-crop.ts): Deteksi tepi dokumen 4 sudut + 4 titik tengah tepi (`edgeMidpoints`) berbasis jarak warna latar, konveks hull, kontur gradien Sobel, dan pemulihan rasio aspek ortografis dari foto miring.
- [`src/lib/image-quality.ts`](src/lib/image-quality.ts): Evaluasi kualitas foto dini (`analyzeRgbaImageQuality`) menggunakan variansi Laplacian + gradien tepi untuk deteksi foto buram (*motion blur*) dan persentase piksel putih jenuh untuk deteksi silau lampu/plastik (*glare*).
- [`src/lib/su-prompt.ts`](src/lib/su-prompt.ts): Instruksi sistem & skema JSON ketat untuk membedakan blangko 1 halaman tegak vs buku lipat 2 panel Daftar Isian 207, mengabaikan distraktor (Daftar Isian 302, stempel alih media, kode perforasi, NIP 18 digit), serta aturan kejujuran skor keyakinan AI.
- [`src/lib/local-ocr.ts`](src/lib/local-ocr.ts): Pipeline OCR lokal `tesseract.js` (`ind`) 4 tahap: isolasi panel kanan buku terbuka (`x0: 0.49`), kompensasi warna kertas guilloche BPN hijau/kuning + rata-rata latar `3×3` `p82`, soft-knee gamma untuk pita ketik tipis, pembersihan garis kotak (`suppressBoxGridLinesInPlace`), pass header `PSM.SPARSE_TEXT`, pass wilayah `PSM.SINGLE_BLOCK`, serta ekstraksi kotak kata (`OcrWordBox`) untuk Searchable PDF.
- [`src/lib/local-ocr-parser.ts`](src/lib/local-ocr-parser.ts): Parser deterministik & sistem penilaian kandidat untuk teks OCR mentah (Nomor SU/Tahun, pemisahan 14-digit Nomor Hak vs 13-digit NIB, validasi awalan provinsi NIB `01..38`, perbaikan digit dalam kotak `d->0`/`q/g->9`, *sliding-window* Kecamatan/Kelurahan Kota Medan dengan toleransi pergeseran baris ketikan & singkatan `Tanj`/`Tj.`/`Kp.`/`Sei`, pemulihan luas tanah berbasis kata `terbilang` bahasa Indonesia, penolakan noise label seperti `Anuaian`, serta konsensus multi-pass `ensembleMultiPassOcrResults`).
- [`src/lib/wilayah-dict.ts`](src/lib/wilayah-dict.ts): Kamus wilayah utama mencakup **Kota Medan (21 Kecamatan, 151 Kelurahan)** beserta kode awal Kantah (`kantahCodes`) serta kecamatan sekitar Kantah Deli Serdang & Kota Binjai; fungsi fuzzy matching `matchWilayahKecamatan`, `matchWilayahKelurahan`, dan `validateHakRegionCrossCheck`.
- [`src/lib/su-formatter.ts`](src/lib/su-formatter.ts): Format nama standar `SU.[5-Digit No SU].[4-Digit Tahun].[Kode Hak].[5-Digit No Hak].pdf`, pemetaan 6 kode hak (`1=M`, `2=U`, `3=B`, `4=P`, `5=L`, `8=W`), kalibrasi skor keyakinan (`calibrateAiExtractionConfidence`) anti-99%-palsu, normalisasi folder Kecamatan/Kelurahan (termasuk ejaan lama *Ketjamatan*), serta validasi seluruh field.
- [`src/lib/correction-memory.ts`](src/lib/correction-memory.ts): Memori pembelajaran koreksi operator di `localStorage` (`MAX_CORRECTION_RULES = 200`, `MAX_WILAYAH_CODES = 300`) agar koreksi berulang pada Kecamatan, Kelurahan, Kode Hak, dan kode 8-digit wilayah otomatis diterapkan pada pemindaian berikutnya.
- [`src/lib/pdf-generator.ts`](src/lib/pdf-generator.ts) & [`src/lib/pdf-layout.ts`](src/lib/pdf-layout.ts): Pembuat PDF multi-halaman berbasis `pdf-lib` dengan orientasi default **Landscape** (`landscape-ccw` `-90°` atau `landscape-cw` `+90°` atau `auto`), **Direct JPEG Passthrough** tanpa rekompresi untuk mode **Tinggi · HD Asli** (`maxSide: 4096`), unsharp ringan pasca-downscale (`amount = 0.24`), penanaman layer teks transparan agar PDF dapat dicari (`Ctrl+F`) termasuk transformasi koordinat kata saat halaman diputar, serta kalkulator **estimasi ukuran file** (`estimatePdfPresetSizes`).
- [`src/lib/pdf-splitter.ts`](src/lib/pdf-splitter.ts): Pemecah file PDF bundel hasil mesin pemindai ADF menjadi halaman-halaman JPEG beresolusi tinggi (target sisi panjang `2200px`, batas default `120` halaman) langsung di browser via `pdfjs-dist`.
- [`src/lib/backup-export.ts`](src/lib/backup-export.ts): Generator laporan lokal tanpa server: CSV BOM UTF-8 (kompatibel Excel Indonesia), workbook Excel OOXML `.xlsx` asli (via `fflate`), dan paket arsip ZIP terstruktur menyerupai hierarki Google Drive (`Kecamatan/Kelurahan/namafile.pdf` + `rekap-scan.csv`).
- [`src/lib/drive-service.ts`](src/lib/drive-service.ts), [`src/lib/drive-config.ts`](src/lib/drive-config.ts), & [`docs/google-apps-script-drive.gs`](docs/google-apps-script-drive.gs): Klien & jembatan server ke Google Drive + Google Sheets dengan dukungan 4 mekanisme otentikasi.
- [`src/lib/ai-usage.ts`](src/lib/ai-usage.ts), [`src/lib/session-history.ts`](src/lib/session-history.ts), & [`src/lib/offline-queue.ts`](src/lib/offline-queue.ts): Manajemen statistik pemakaian kuota AI, riwayat arsip hingga `100` entri di IndexedDB, serta antrean unggah tertunda saat offline.

---

## 4. Rincian Lengkap Fitur Sistem

### 1. Ingesti Dokumen Fleksibel (1 Halaman, 2 Halaman, PDF Bundel, & Kamera Live)
- **Dukungan 1 atau 2 Halaman:** Dapat memindai arsip **1 lembar saja** (seperti SU tunggal / arsip lama tahun 1960-an) maupun **2 halaman lengkap** (**Hal 1 · Data SU** + **Hal 2 · Peta Bidang**), serta fitur **Tukar Hal 1 & 2** jika urutan foto terbalik.
- **Beragam Format Masukan:** Menerima `JPG`, `JPEG`, `PNG`, `WEBP`, `HEIC`/`HEIF` (otomatis dikonversi client-side oleh `heic-to`), dan **PDF bundel multi-halaman** (dipecah menjadi halaman gambar di browser via `pdfjs-dist`).
- **Kamera Live Terpadu:** Pemotretan langsung via browser (`CameraCaptureModal`) dengan panduan bingkai `Portrait`, `Landscape`, dan `Full`, deteksi penjajaran tepi dokumen real-time, serta peringatan blur/silau sebelum foto diambil.

### 2. Auto-Crop Perspektif, Dewarp Jilid Buku 8-Titik, & Filter Pemindaian
- **Auto-Crop Penuh:** Deteksi 4 tepi dokumen otomatis dari beragam alas meja (gelap, kayu, biru, terang) serta perbaikan proporsi ortografis untuk foto sudut miring.
- **Kalibrasi Manual 8-Titik (`ManualCropModal`):** Pengguna dapat menarik 4 sudut maupun 4 titik tengah sisi yang melengkung (*Coons-patch dewarping* untuk lipatan tengah buku Daftar Isian 207) dengan bantuan kaca pembesar (*loupe*).
- **5 Filter Scan + Pengaturan Kecerahan/Kontras:** `Original`, `Magic Color`, `Grayscale`, `B&W Crisp` (cocok untuk Peta Bidang), dan `Redam Cap` (mengurangi gangguan tinta cap basah di atas teks ketikan), plus rotasi `±90°` dan pratinjau pembesaran (*zoom*).
- **Diagnostik Kualitas Foto Dini:** Otomatis memperingatkan jika foto buram (*motion blur*) atau terkena pantulan lampu (*glare*).

### 3. Ekstraksi Cerdas Dual-Engine (Vision AI Gemini + OCR Lokal `tesseract.js`)
- **Engine Utama — Gemini Vision (`POST /api/extract-su`):**
  - Mendukung **Vercel AI Gateway** (`AI_GATEWAY_API_KEY` / `VERCEL_OIDC_TOKEN`) dan **Google AI Studio Direct** (`GEMINI_API_KEY`) dengan rantai fallback model otomatis: `gemini-3.5-flash` -> `gemini-3.5-flash-lite` -> `gemini-3.7-flash` -> `gemini-3.8-flash` -> `gemini-3.6-flash` (dapat dioverride via `GEMINI_MODEL`).
  - Mengirim 2 gambar sekaligus ke AI (`prepareAiImageBundle`): gambar penuh + potongan zoom area header/kotak BPN agar digit kecil terbaca presisi pada `MEDIA_RESOLUTION_HIGH` dan `ThinkingLevel.MEDIUM`.
- **Engine Cadangan Otomatis — OCR Lokal (`tesseract.js`):**
  - Otomatis aktif saat API key tidak tersedia, kuota habis, atau jaringan bermasalah — berjalan 100% di browser tanpa biaya API.
  - Menggunakan pipeline prapemrosesan khusus kertas sekuriti ATR/BPN (penekanan guilloche `BADANPERTANAHANNASIONAL` & pemulihan pita ketik tipis) beserta parser berstruktur 4-zona + konsensus multi-pass.
- **Kalibrasi Kejujuran Keyakinan & Peringatan Slot Salah:**
  - Fungsi `calibrateAiExtractionConfidence` menurunkan skor terlalu tinggi palsu (`99%`) apabila ada distraktor (seperti *Daftar Isian 302*, angka tertimpa/dicoret, atau wilayah tidak cocok dengan kode Kantah 8-digit).
  - Menandai peringatan otomatis apabila Halaman 1 ternyata terdeteksi sebagai halaman **Peta Bidang** (`is_halaman_data_su === false`).
- **Memori Pembelajaran Operator:** Koreksi manual pada kolom `Kecamatan`, `Kelurahan`, `Kode Hak`, serta pemetaan kode 8-digit wilayah tersimpan secara lokal dan otomatis diterapkan pada pemindaian berikutnya.

### 4. Penamaan Standar Arsip & Kamus Wilayah ATR/BPN
- **Format Nama Berkas Standar:**
  `SU.[5-Digit No SU].[4-Digit Tahun].[Kode Hak].[5-Digit No Hak].pdf`
  *(contoh: `SU.00006.2007.M.02246.pdf`)* — tersedia pula mode nama kustom (`custom`) yang disanitasi agar aman untuk filesystem & Drive.
- **Pemisahan Ketat Nomor SU vs Nomor Hak vs NIB:** Nomor SU (`NNNNN/YYYY` atau `N/Kelurahan/YYYY` diringkas ke angka/tahun) dipisahkan dari Nomor Hak 5 digit / 14 digit kotak `PP.KK.Kec.Kel.H.NNNNN` maupun NIB (13 digit modern / 4–6 digit lama).
- **Kamus 21 Kecamatan & 151 Kelurahan Kota Medan (+ Sekitarnya):** Dilengkapi pencocokan *fuzzy* toleran typo OCR serta validasi silang dengan kode Kecamatan 2-digit pada Nomor Hak.

### 5. Ekspor PDF HD Searchable (`Ctrl+F`) & Estimasi Ukuran Berkas
- **3 Preset Kualitas dengan Estimasi Ukuran Live:**
  - `Rendah (Estimasi ~... KB/MB)` (`compact`: batas sisi `2000px`, target Drive `2.2 MB`)
  - `Sedang (Estimasi ~... KB/MB)` (`standard`: batas sisi `2800px`, target Drive `4.8 MB`)
  - `Tinggi · HD Asli (Estimasi ~... KB/MB)` (`high`: batas sisi `4096px`, jalur **Direct JPEG Passthrough** tanpa rekompresi `<canvas>`)
- **Kontrol Orientasi PDF:** Mendukung **Landscape** secara bawaan (`landscape-ccw` `-90°` atau `landscape-cw` `+90°`) agar dokumen tegak tampil mendatar seragam saat dibuka, serta mode `auto` untuk mengikuti orientasi asli.
- **Searchable PDF (Layer Teks Transparan):** Kata-kata hasil `tesseract.js` disematkan sebagai layer teks tak terlihat pada PDF sehingga file hasil pindai dapat dicari (`Ctrl+F`) dan disalin teksnya, termasuk penyesuaian rotasi koordinat kata otomatis.

### 6. Integrasi Google Drive, Subfolder Otomatis, Google Sheets Rekap, & Mode Offline
- **Struktur Subfolder Otomatis:** Membuat atau memakai ulang folder bertingkat `RootFolder/Kecamatan/Kelurahan/` secara *case-insensitive* (menghindari duplikasi folder).
- **3 Opsi Kebijakan Konflik Nama Berkas:** `revision` (tambah akhiran `_rev2`, `_rev3`), `overwrite` (timpa berkas lama + update baris Google Sheets in-place), atau `skip` (lewati unggahan jika sudah ada).
- **Penguncian Satu-Klik Anti Double Upload:** Setelah pengguna menekan tombol **Upload Langsung ke Drive** untuk PDF tertentu, tombol terkunci agar arsip dan baris spreadsheet tidak ganda akibat klik berulang.
- **Sinkronisasi Google Sheets (`Rekap_Scan_SU`):**
  - Menulis otomatis ke tab master **`Rekap Semua`** dan tab khusus **per Kelurahan** yang diurutkan berdekatan per Kecamatan dengan desain seragam (tanpa kolom Operator).
  - 14 kolom rekap: `No`, `Waktu Upload`, `Nama File PDF`, `Nomor SU`, `Tahun SU`, `Kode Hak`, `Nomor Hak`, `NIB`, `Luas Tanah`, `Kecamatan`, `Kelurahan`, `Halaman`, `Link PDF Drive`, `Folder Drive`.
- **Antrean Offline (`offline-queue.ts`):** Jika internet terputus saat unggah ke Drive, pekerjaan beserta PDF tersimpan di IndexedDB dan otomatis disinkronkan saat koneksi kembali normal.
- **Drive Explorer Bawaan (`DriveExplorerModal`):** Menelusuri, mencari, mengganti nama, memindahkan file antar Kecamatan/Kelurahan, serta menginisialisasi Spreadsheet Rekap langsung dari web.

### 7. Mode Batch Massal & Ekspor Cadangan Lokal
- **Pemrosesan Batch (`BatchQueueModal`):** Unggah banyak foto sekaligus atau bundel PDF pemindai ADF (`pdf-splitter.ts`), pilih strategi pasangan (`Auto`, `Berpasangan 2 Hal`, `Semua 1 Hal`), proses AI/OCR massal dengan progress bar, tinjau/ubah hasil dalam tabel, lalu ekspor ke Drive atau unduh ZIP massal.
- **Ekspor Laporan & Arsip Offline (`backup-export.ts`):** Unduh seluruh riwayat sesi menjadi **CSV (UTF-8 BOM)**, **Excel `.xlsx` (OOXML)**, atau **ZIP terstruktur (`/Kecamatan/Kelurahan/*.pdf` + `rekap-scan.csv`)**.

---

## 5. Daftar API Endpoints & Variabel Lingkungan

### A. API Routes Backend
| Endpoint | Method | Fungsi Utama |
| :--- | :---: | :--- |
| `/api/extract-su` | `POST` | Ekstraksi terstruktur JSON dari gambar Halaman 1 (+ optional `headerCropDataUrl`) via Vercel AI Gateway / Google Gemini API (`maxDuration = 60s`). |
| `/api/drive/status` | `GET` | Mengembalikan mode autentikasi aktif Drive, `defaultRootFolderId`, URL folder, `defaultAppsScriptUrl`, dan status client ID OAuth. |
| `/api/drive/verify` | `POST` | Menguji konektivitas & hak akses menuju Folder Induk Google Drive / Apps Script Web App. |
| `/api/drive/check-duplicate` | `POST` | Mengecek apakah berkas dengan nama target sudah ada di subfolder `Kecamatan/Kelurahan`. |
| `/api/drive/upload` | `POST` | Mengunggah PDF Base64 ke Google Drive (`conflictPolicy`: `revision` / `overwrite` / `skip`) sekaligus menulis/memperbarui baris di Spreadsheet `Rekap_Scan_SU`. |
| `/api/drive/explore` | `POST` | Menjalankan aksi `list`, `rename`, `move`, atau `init_sheet` terhadap arsip Google Drive. |

### B. Variabel Lingkungan (`.env.example`)
- **Vision AI:**
  - `GEMINI_API_KEY` (atau `GOOGLE_GENERATIVE_AI_API_KEY`) — Google AI Studio API Key.
  - `GEMINI_MODEL` *(opsional)* — Override model Gemini utama sebelum fallback chain.
  - `AI_GATEWAY_API_KEY` / `VERCEL_OIDC_TOKEN` & `AI_GATEWAY_MODEL` *(opsional)* — Jalur Vercel AI Gateway.
- **Google Drive & Sheets:**
  - `GOOGLE_DRIVE_ROOT_FOLDER_ID` — ID Folder Induk Google Drive tujuan arsip.
  - `GOOGLE_DRIVE_APPS_SCRIPT_URL` & `GOOGLE_DRIVE_APPS_SCRIPT_SECRET` — URL Web App (`/exec`) & optional secret Apps Script.
  - **Alternatif Server-to-Server:** `GOOGLE_DRIVE_CLIENT_ID` + `GOOGLE_DRIVE_CLIENT_SECRET` + `GOOGLE_DRIVE_REFRESH_TOKEN` (OAuth2) **atau** `GOOGLE_SERVICE_ACCOUNT_JSON` (Service Account).
