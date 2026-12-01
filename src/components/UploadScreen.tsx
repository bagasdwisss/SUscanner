"use client";

import { useRef, useState } from "react";
import {
  Camera,
  CloudUpload,
  Crop,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Layers,
  Map as MapIcon,
  Scissors,
  Sparkles,
} from "lucide-react";
import type { PageSlot } from "@/lib/su-types";

const ACCEPT_IMAGES =
  "image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf,.jpg,.jpeg,.png,.webp,.heic,.heif,.pdf";

interface UploadScreenProps {
  onSelectSlotFiles: (slot: PageSlot, files: File[]) => void;
  onSelectBatchFiles: (files: File[]) => void;
  onOpenCamera: (slot: PageSlot) => void;
  onOpenBatchModal: () => void;
  isDecoding: boolean;
}

interface DropzoneCardProps {
  slot: PageSlot;
  numberLabel: string;
  badge: string;
  optionalCard?: boolean;
  title: string;
  footnote: string;
  icon: "doc" | "map";
  onFiles: (slot: PageSlot, files: File[]) => void;
  onOpenCamera: (slot: PageSlot) => void;
  disabled: boolean;
}

function DropzoneCard({
  slot,
  numberLabel,
  badge,
  optionalCard = false,
  title,
  footnote,
  icon,
  onFiles,
  onOpenCamera,
  disabled,
}: DropzoneCardProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [isDragging, setIsDragging] = useState(false);

  const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    if (disabled) return;
    const dropped = Array.from(e.dataTransfer.files);
    if (dropped.length > 0) {
      onFiles(slot, dropped);
    }
  };

  return (
    <div
      onDragOver={(e) => {
        e.preventDefault();
        if (!disabled) setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      className={`flex flex-col justify-between rounded-[24px] border p-5 transition-all sm:p-6 ${
        isDragging
          ? "border-[#242140] bg-[#E8E8FA]/70 shadow-[0_10px_28px_-6px_rgba(36,33,64,0.16)]"
          : optionalCard
            ? "border-[#E4E5F0] bg-white/80 backdrop-blur-xs hover:border-[#C7C8F2] hover:bg-white shadow-[0_4px_24px_-4px_rgba(36,33,64,0.05)]"
            : "border-[#E4E5F0] bg-white shadow-[0_6px_26px_-6px_rgba(36,33,64,0.08)] hover:border-[#C7C8F2]"
      }`}
    >
      <div>
        <div className="flex items-center justify-between gap-3">
          <span
            className={`inline-flex items-center gap-2 rounded-full px-3 py-1 text-[11px] font-bold tracking-wide uppercase ${
              optionalCard
                ? "border border-[#E4E5F0] bg-[#F6F6F9] text-[#5E5E6E]"
                : "border border-[#C7C8F2] bg-[#E8E8FA] text-[#242140]"
            }`}
          >
            <span
              className={`h-2 w-2 rounded-full ${
                optionalCard ? "bg-[#9E9CB5]" : "bg-[#242140]"
              }`}
              aria-hidden="true"
            />
            {badge}
          </span>
          <span className="tabular-nums font-mono text-2xl font-extrabold leading-none tracking-tight text-[#242140]/20">
            {numberLabel}
          </span>
        </div>

        <h2 className="mt-3 text-lg font-bold tracking-tight text-[#121217]">
          {title}
        </h2>

        <div
          className={`mt-4 flex flex-col items-center rounded-[18px] border border-dashed px-4 py-5 text-center transition-colors ${
            isDragging
              ? "border-[#242140] bg-white"
              : "border-[#C7C8F2] bg-[#F6F6F9]/85"
          }`}
        >
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-[#E4E5F0] bg-white text-[#242140] shadow-[0_2px_10px_-2px_rgba(36,33,64,0.08)]">
            {icon === "doc" ? (
              <FileText className="h-6 w-6" aria-hidden="true" />
            ) : (
              <MapIcon className="h-6 w-6 text-[#5E5E6E]" aria-hidden="true" />
            )}
          </div>

          <p className="mt-3 text-sm font-semibold text-[#121217]">
            Tarik &amp; lepas berkas di sini
          </p>
          <p className="mt-0.5 text-xs font-medium text-[#5E5E6E]">
            JPG, PNG, WEBP, HEIC &amp; PDF Multi-Halaman
          </p>

          <div className="mt-4 flex w-full flex-wrap items-center justify-center gap-2.5 sm:w-auto">
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPT_IMAGES}
              multiple
              disabled={disabled}
              tabIndex={-1}
              aria-hidden="true"
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                if (files.length > 0) onFiles(slot, files);
                e.target.value = "";
              }}
              className="hidden"
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => fileInputRef.current?.click()}
              className={`nb-btn inline-flex min-h-11 flex-1 items-center justify-center gap-2 px-5 py-2 text-xs font-semibold disabled:opacity-60 sm:flex-none sm:text-sm ${
                optionalCard
                  ? "border-[#E4E5F0] bg-[#E8E8FA] text-[#242140] hover:bg-[#D9DBF8]"
                  : "wollo-cta-primary"
              }`}
            >
              <FolderOpen className="h-4 w-4" aria-hidden="true" />
              Pilih File
            </button>

            <button
              type="button"
              disabled={disabled}
              onClick={() => onOpenCamera(slot)}
              className="nb-btn inline-flex min-h-11 flex-1 items-center justify-center gap-2 border-[#E4E5F0] bg-white px-4 py-2 text-xs font-semibold text-[#5E5E6E] hover:border-[#C7C8F2] hover:text-[#121217] disabled:opacity-60 sm:flex-none sm:text-sm"
            >
              <Camera className="h-4 w-4" aria-hidden="true" />
              Kamera
            </button>
          </div>
        </div>
      </div>

      <p className="mt-3.5 text-xs font-medium text-[#5E5E6E]">{footnote}</p>
    </div>
  );
}

function BentoFeatureGrid() {
  return (
    <div className="mx-auto grid w-full max-w-[1120px] grid-cols-1 gap-4 pb-8 md:grid-cols-4">
      {/* Kartu 1 (Span 2 Kolom — Soft Lavender Gradient) */}
      <div className="su-gradient-bento wollo-enter-3 flex flex-col justify-between rounded-[24px] border border-[#C7C8F2]/80 p-6 text-[#121217] shadow-[0_4px_24px_-4px_rgba(36,33,64,0.08)] md:col-span-2">
        <div>
          <div className="flex items-center justify-between gap-3">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-white/80 px-3 py-1 text-[11px] font-bold tracking-wide text-[#242140] uppercase backdrop-blur-xs">
              <Sparkles className="h-3.5 w-3.5 text-[#242140]" aria-hidden="true" />
              Mesin Ekstraksi Ganda
            </span>
            <span className="tabular-nums rounded-full bg-[#242140] px-3 py-1 font-mono text-[11px] font-semibold text-white">
              Ctrl+F Ready
            </span>
          </div>
          <h3 className="mt-4 text-xl font-bold tracking-tight text-[#121217]">
            Dual-Engine AI &amp; OCR Lokal
          </h3>
          <p className="mt-2 text-sm leading-relaxed text-[#242140]/85">
            Pembacaan presisi melalui <strong>Gemini Vision</strong> dengan
            cadangan otomatis ke <strong>OCR Lokal (Tesseract.js)</strong>{" "}
            100% offline langsung di browser, lengkap dengan layer teks{" "}
            <code className="rounded-md bg-white/65 px-1.5 py-0.5 font-mono text-xs font-semibold">
              Ctrl+F
            </code>{" "}
            pada PDF akhir.
          </p>
        </div>

        <div className="mt-5 flex flex-wrap items-center gap-2 text-xs font-semibold text-[#242140]">
          <span className="rounded-full bg-white/75 px-3 py-1">
            21 Kecamatan · 151 Kelurahan
          </span>
          <span className="tabular-nums rounded-full bg-white/75 px-3 py-1 font-mono">
            SU.00006.2007.M.02246.pdf
          </span>
        </div>
      </div>

      {/* Kartu 2 (Span 1 Kolom — Dark Indigo #242140) */}
      <div className="wollo-enter-3 flex flex-col justify-between rounded-[24px] border border-[#322E59] bg-[#242140] p-6 text-white shadow-[0_8px_28px_-6px_rgba(36,33,64,0.28)]">
        <div>
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-white/10 text-[#C7C8F2]">
            <Crop className="h-5 w-5" aria-hidden="true" />
          </div>
          <h3 className="mt-4 text-lg font-bold tracking-tight text-white">
            Auto-Crop &amp; Dewarp 8-Titik
          </h3>
          <p className="mt-2 text-xs leading-relaxed text-[#E8E8FA]/80">
            Deteksi tepi kertas otomatis dan pelurusan lengkungan jilid buku
            Daftar Isian 207 plus filter redam cap basah.
          </p>
        </div>
        <div className="mt-4 flex items-center gap-1.5 text-[11px] font-semibold text-[#C7C8F2]">
          <span className="h-1.5 w-1.5 rounded-full bg-[#C7C8F2]" />
          <span>Direct HD JPEG Passthrough</span>
        </div>
      </div>

      {/* Kartu 3 (Span 1 Kolom — Dark Indigo #242140) */}
      <div className="wollo-enter-3 flex flex-col justify-between rounded-[24px] border border-[#322E59] bg-[#242140] p-6 text-white shadow-[0_8px_28px_-6px_rgba(36,33,64,0.28)]">
        <div>
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-white/10 text-[#C7C8F2]">
            <CloudUpload className="h-5 w-5" aria-hidden="true" />
          </div>
          <h3 className="mt-4 text-lg font-bold tracking-tight text-white">
            Arsip Drive &amp; Sheets Otomatis
          </h3>
          <p className="mt-2 text-xs leading-relaxed text-[#E8E8FA]/80">
            Susun subfolder bertingkat{" "}
            <span className="font-mono text-white">Kecamatan/Kelurahan</span>{" "}
            serta rekap 14 kolom{" "}
            <span className="font-mono text-white">Rekap_Scan_SU</span>{" "}
            real-time.
          </p>
        </div>
        <div className="mt-4 inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#DCFCE7]">
          <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Anti Double-Upload &amp; Antrean Offline</span>
        </div>
      </div>
    </div>
  );
}

export function UploadScreen({
  onSelectSlotFiles,
  onSelectBatchFiles,
  onOpenCamera,
  onOpenBatchModal,
  isDecoding,
}: UploadScreenProps) {
  const multiInputRef = useRef<HTMLInputElement>(null);

  return (
    <section
      aria-labelledby="upload-hero-title"
      className="mx-auto flex w-full max-w-[1160px] flex-1 flex-col justify-between gap-6 px-4 pt-6 sm:px-8 sm:pt-9"
    >
      {/* Hidden Multi-File Input shared by Hero PDF/Batch CTA */}
      <input
        ref={multiInputRef}
        type="file"
        accept={ACCEPT_IMAGES}
        multiple
        disabled={isDecoding}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          if (files.length > 0) onSelectBatchFiles(files);
          e.target.value = "";
        }}
        className="hidden"
      />

      {/* Zone A: Hero Dropzone Container (Soft Organic Lavender Gradient, 28px Radius) */}
      <div className="su-gradient-hero wollo-enter-1 rounded-[28px] border border-dashed border-[#C7C8F2] p-5 shadow-[0_8px_32px_-8px_rgba(36,33,64,0.08)] sm:p-8 lg:p-10">
        {/* Centered Header */}
        <div className="mx-auto flex max-w-[740px] flex-col items-center text-center">
          <span className="inline-flex items-center gap-2 rounded-full border border-[#C7C8F2] bg-white/85 px-3.5 py-1 text-[11px] font-bold tracking-wide text-[#242140] uppercase backdrop-blur-xs">
            <Sparkles className="h-3.5 w-3.5 text-[#242140]" aria-hidden="true" />
            Soft Organic GovTech · Pemindai Arsip ATR/BPN
          </span>

          <h1
            id="upload-hero-title"
            className="mt-4 text-[2rem] font-extrabold leading-[1.14] tracking-[-0.03em] text-[#121217] sm:text-[2.75rem] lg:text-[3.1rem]"
          >
            Pindai &amp; Arsipkan Surat Ukur
          </h1>

          <p className="mt-3 max-w-xl text-sm font-medium leading-relaxed text-[#5E5E6E] sm:text-base">
            Mendukung <strong className="text-[#121217]">JPG, PNG, HEIC, &amp; PDF Bundel ADF</strong>{" "}
            untuk 1 lembar tunggal maupun 2 halaman lengkap Data SU &amp; Peta Bidang.
          </p>
        </div>

        {isDecoding ? (
          <div
            role="status"
            className="mx-auto mt-6 flex w-full max-w-lg flex-col items-center gap-2.5 rounded-[18px] border border-[#C7C8F2] bg-white p-4 text-sm font-semibold text-[#121217] shadow-[0_4px_20px_-4px_rgba(36,33,64,0.1)]"
          >
            <span>Memuat &amp; mendeteksi 4 sudut tepi kertas otomatis…</span>
            <progress
              aria-label="Memuat gambar dokumen"
              className="su-progress h-2.5 w-full"
            />
          </div>
        ) : null}

        {/* Grid 2 Slot Unggah (Berdampingan) */}
        <div className="mx-auto mt-7 grid w-full max-w-[1000px] grid-cols-1 gap-5 md:grid-cols-2">
          <DropzoneCard
            slot="page1"
            numberLabel="01"
            badge="Slot Hal 1 · Data SU (Wajib)"
            title="Data Surat Ukur (Teks)"
            footnote="*Untuk SU 1 lembar (mis. era 1960-an atau arsip tunggal), cukup unggah slot ini."
            icon="doc"
            onFiles={onSelectSlotFiles}
            onOpenCamera={onOpenCamera}
            disabled={isDecoding}
          />
          <DropzoneCard
            slot="page2"
            numberLabel="02"
            badge="Slot Hal 2 · Opsional"
            optionalCard
            title="Peta Bidang / Gambar Situasi"
            footnote="*Opsional — kosongkan bila Surat Ukur hanya terdiri dari 1 halaman."
            icon="map"
            onFiles={onSelectSlotFiles}
            onOpenCamera={onOpenCamera}
            disabled={isDecoding}
          />
        </div>

        {/* Baris 3 Aksi Cepat Sejajar */}
        <div className="wollo-enter-2 mt-7 flex flex-col items-center justify-center gap-3 sm:flex-row sm:flex-wrap">
          <button
            type="button"
            disabled={isDecoding}
            onClick={() => onOpenCamera("page1")}
            className="nb-btn wollo-cta-primary inline-flex min-h-12 w-full items-center justify-center gap-2 px-6 py-3 text-sm font-semibold disabled:opacity-60 sm:w-auto"
          >
            <Camera className="h-4 w-4" aria-hidden="true" />
            Kamera Live
          </button>

          <button
            type="button"
            disabled={isDecoding}
            onClick={() => multiInputRef.current?.click()}
            className="nb-btn inline-flex min-h-12 w-full items-center justify-center gap-2 border-[#E4E5F0] bg-white px-5 py-3 text-sm font-semibold text-[#121217] hover:border-[#C7C8F2] hover:bg-[#F6F6F9] disabled:opacity-60 sm:w-auto"
          >
            <Scissors className="h-4 w-4 text-[#242140]" aria-hidden="true" />
            Pecah PDF Bundel (ADF)
          </button>

          <button
            type="button"
            disabled={isDecoding}
            onClick={onOpenBatchModal}
            className="nb-btn inline-flex min-h-12 w-full items-center justify-center gap-2 border-[#C7C8F2] bg-[#E8E8FA] px-5 py-3 text-sm font-semibold text-[#242140] hover:bg-[#D9DBF8] disabled:opacity-60 sm:w-auto"
          >
            <Layers className="h-4 w-4" aria-hidden="true" />
            Buka Mode Batch Massal
          </button>
        </div>
      </div>

      {/* Zone B: Asymmetric Bento Grid Status & Keunggulan Sistem */}
      <BentoFeatureGrid />
    </section>
  );
}
