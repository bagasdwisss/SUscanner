import { PDFDocument, StandardFonts, degrees, rgb } from "pdf-lib";
import { loadImageElement } from "./document-scanner";
import {
  computeOcrWordPdfPlacement,
  computePdfPageMetrics,
  type PdfPageRotationDeg,
} from "./pdf-layout";
import type {
  OcrWordBox,
  PdfOrientationMode,
  PdfQualityPreset,
} from "./su-types";

export interface PdfPageInput {
  dataUrl: string;
  width: number;
  height: number;
  ocrWords?: OcrWordBox[];
}

export interface PdfGenerationMetadata {
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string[];
}

export interface PdfGenerationResult {
  bytes: Uint8Array;
  blob: Blob;
  sizeBytes: number;
  pageCount: number;
  qualityUsed: number;
  searchableWordCount: number;
}

const PRESET_CONFIG: Record<
  PdfQualityPreset,
  { maxSide: number; startQuality: number; targetMaxBytes: number }
> = {
  high: { maxSide: 4096, startQuality: 0.96, targetMaxBytes: 15_000_000 },
  standard: { maxSide: 2800, startQuality: 0.93, targetMaxBytes: 4_800_000 },
  compact: { maxSide: 2000, startQuality: 0.87, targetMaxBytes: 2_200_000 },
};

/**
 * Computes live estimated PDF byte sizes for Rendah / Sedang / Tinggi presets
 * from actual scanned page dimensions and encoded JPEG footprint.
 */
export function estimatePdfPresetSizes(
  pages: ReadonlyArray<{ dataUrl?: string; width: number; height: number }>,
): Record<PdfQualityPreset, number> {
  if (pages.length === 0) {
    return {
      compact: 340_000,
      standard: 780_000,
      high: 1_850_000,
    };
  }

  const estimateFor = (preset: PdfQualityPreset): number => {
    const cfg = PRESET_CONFIG[preset];
    const qualityRatio =
      preset === "high" ? 1.0 : preset === "standard" ? 0.62 : 0.38;
    let total = 18_000;
    for (const p of pages) {
      const longSide = Math.max(1, p.width, p.height);
      const scale = Math.min(1, cfg.maxSide / longSide);
      const areaRatio = scale * scale;
      let baseImgBytes = Math.round(p.width * p.height * 0.14);
      if (p.dataUrl) {
        const commaIdx = p.dataUrl.indexOf(",");
        if (commaIdx !== -1) {
          baseImgBytes = Math.floor(((p.dataUrl.length - commaIdx - 1) * 3) / 4);
        }
      }
      const pageEstimate = Math.max(
        95_000,
        Math.round(baseImgBytes * Math.pow(areaRatio, 0.85) * qualityRatio),
      );
      total += pageEstimate + 6_500;
    }
    return Math.min(cfg.targetMaxBytes, total);
  };

  return {
    compact: estimateFor("compact"),
    standard: estimateFor("standard"),
    high: estimateFor("high"),
  };
}

function decodeJpegDataUrlBytes(dataUrl: string): Uint8Array | null {
  const prefix = "data:image/jpeg;base64,";
  const altPrefix = "data:image/jpg;base64,";
  const start = dataUrl.startsWith(prefix)
    ? prefix.length
    : dataUrl.startsWith(altPrefix)
      ? altPrefix.length
      : -1;
  if (start === -1) return null;
  try {
    const bin = atob(dataUrl.slice(start));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Applies a subtle 3x3 unsharp filter after downscaling so fine Surat Ukur ink
 * strokes remain sharp even in Sedang / Rendah PDF size presets.
 */
function applyLightPostDownscaleSharpen(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  amount = 0.24,
): void {
  if (w < 64 || h < 64 || w * h > 9_500_000) return;
  const imgData = ctx.getImageData(0, 0, w, h);
  const src = imgData.data;
  const copy = new Uint8ClampedArray(src);
  const rowStride = w * 4;
  for (let y = 1; y < h - 1; y++) {
    const rOff = y * rowStride;
    for (let x = 1; x < w - 1; x++) {
      const p = rOff + x * 4;
      for (let c = 0; c < 3; c++) {
        const center = copy[p + c];
        const avgNeighbors =
          (copy[p - 4 + c] +
            copy[p + 4 + c] +
            copy[p - rowStride + c] +
            copy[p + rowStride + c]) *
          0.25;
        const val = center + (center - avgNeighbors) * amount;
        src[p + c] = val < 0 ? 0 : val > 255 ? 255 : Math.round(val);
      }
    }
  }
  ctx.putImageData(imgData, 0, 0);
}

/**
 * Strips non-WinAnsi characters so PDF StandardFonts.Helvetica never fails
 * while preserving readable alphanumeric letters, punctuation, and Indonesian characters.
 */
function sanitizeWinAnsiText(raw: string): string {
  return raw
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function encodeSinglePageForPdf(
  sourceDataUrl: string,
  img: HTMLImageElement,
  maxSide: number,
  quality: number,
  orientationMode: PdfOrientationMode,
  allowDirectPassthrough: boolean,
): Promise<{
  bytes: Uint8Array;
  width: number;
  height: number;
  pageWidth: number;
  pageHeight: number;
  rotationDeg: PdfPageRotationDeg;
  isPassthrough: boolean;
}> {
  const metrics = computePdfPageMetrics(
    img.naturalWidth,
    img.naturalHeight,
    maxSide,
    orientationMode,
  );

  // Preserve 100% original HD sharpness when no downscaling is needed (0 recompression loss!),
  // using native PDF page draw rotation for landscape placement when appropriate.
  const canPassthrough =
    allowDirectPassthrough &&
    quality >= 0.94 &&
    Math.max(img.naturalWidth, img.naturalHeight) <= maxSide;
  if (canPassthrough) {
    const rawJpeg = decodeJpegDataUrlBytes(sourceDataUrl);
    if (rawJpeg && rawJpeg.byteLength > 0) {
      return {
        bytes: rawJpeg,
        width: metrics.outW,
        height: metrics.outH,
        pageWidth: metrics.pageWidth,
        pageHeight: metrics.pageHeight,
        rotationDeg: metrics.rotationDeg,
        isPassthrough: true,
      };
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = metrics.outW;
  canvas.height = metrics.outH;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) {
    throw new Error("Kanvas 2D tidak tersedia untuk kompresi PDF.");
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, metrics.outW, metrics.outH);

  if (metrics.rotationDeg === -90) {
    ctx.save();
    ctx.translate(0, metrics.srcScaledW);
    ctx.rotate(-Math.PI / 2);
    ctx.drawImage(img, 0, 0, metrics.srcScaledW, metrics.srcScaledH);
    ctx.restore();
  } else if (metrics.rotationDeg === 90) {
    ctx.save();
    ctx.translate(metrics.srcScaledH, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(img, 0, 0, metrics.srcScaledW, metrics.srcScaledH);
    ctx.restore();
  } else {
    ctx.drawImage(img, 0, 0, metrics.srcScaledW, metrics.srcScaledH);
  }

  const downscaleFactor =
    metrics.srcScaledW / Math.max(1, img.naturalWidth);
  if (downscaleFactor < 0.92) {
    applyLightPostDownscaleSharpen(ctx, metrics.outW, metrics.outH, 0.24);
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (b) =>
        b ? resolve(b) : reject(new Error("Gagal mengompresi gambar PDF.")),
      "image/jpeg",
      quality,
    );
  });

  const buffer = await blob.arrayBuffer();
  return {
    bytes: new Uint8Array(buffer),
    width: metrics.outW,
    height: metrics.outH,
    pageWidth: metrics.pageWidth,
    pageHeight: metrics.pageHeight,
    rotationDeg: metrics.rotationDeg,
    isPassthrough: false,
  };
}

async function encodePdfDocument(
  pages: PdfPageInput[],
  loadedImages: HTMLImageElement[],
  maxSide: number,
  quality: number,
  metadata?: PdfGenerationMetadata,
  orientationMode: PdfOrientationMode = "landscape-ccw",
  allowDirectPassthrough = true,
): Promise<{ bytes: Uint8Array; searchableWordCount: number }> {
  const encodedPages = await Promise.all(
    loadedImages.map((img, i) =>
      encodeSinglePageForPdf(
        pages[i].dataUrl,
        img,
        maxSide,
        quality,
        orientationMode,
        allowDirectPassthrough,
      ),
    ),
  );

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(metadata?.title || "Surat Ukur (SU) - Arsip Digital");
  pdfDoc.setProducer("SU-Scanner");
  pdfDoc.setCreator("SU-Scanner ATR/BPN");
  if (metadata?.author) pdfDoc.setAuthor(metadata.author);
  if (metadata?.subject) pdfDoc.setSubject(metadata.subject);
  if (metadata?.keywords?.length) pdfDoc.setKeywords(metadata.keywords);

  const hasWords = pages.some((p) => (p.ocrWords?.length ?? 0) > 0);
  const hiddenFont = hasWords
    ? await pdfDoc.embedFont(StandardFonts.Helvetica)
    : null;
  let searchableWordCount = 0;

  for (let i = 0; i < encodedPages.length; i++) {
    const ep = encodedPages[i];
    const sourceWords = pages[i].ocrWords;
    const embedded = await pdfDoc.embedJpg(ep.bytes);
    const { pageWidth, pageHeight } = ep;

    const page = pdfDoc.addPage([pageWidth, pageHeight]);
    if (ep.isPassthrough && ep.rotationDeg === -90) {
      page.drawImage(embedded, {
        x: pageWidth,
        y: 0,
        width: pageHeight,
        height: pageWidth,
        rotate: degrees(90),
      });
    } else if (ep.isPassthrough && ep.rotationDeg === 90) {
      page.drawImage(embedded, {
        x: 0,
        y: pageHeight,
        width: pageHeight,
        height: pageWidth,
        rotate: degrees(-90),
      });
    } else {
      page.drawImage(embedded, {
        x: 0,
        y: 0,
        width: pageWidth,
        height: pageHeight,
      });
    }

    // Embed invisible selectable & Ctrl+F searchable OCR text overlay aligned to rotated/landscape coordinates
    if (hiddenFont && sourceWords && sourceWords.length > 0) {
      for (const word of sourceWords) {
        const clean = sanitizeWinAnsiText(word.text);
        if (!clean) continue;
        const placement = computeOcrWordPdfPlacement(
          word,
          pageWidth,
          pageHeight,
          ep.rotationDeg,
        );
        try {
          page.drawText(clean, {
            x: placement.x,
            y: placement.y,
            size: placement.fontSize,
            font: hiddenFont,
            color: rgb(0, 0, 0),
            opacity: 0,
            ...(placement.rotateDeg !== 0
              ? { rotate: degrees(placement.rotateDeg) }
              : {}),
          });
          searchableWordCount++;
        } catch {
          // Skip unencodable glyphs cleanly
        }
      }
    }
  }

  return {
    bytes: await pdfDoc.save({ useObjectStreams: true }),
    searchableWordCount,
  };
}

/**
 * Generates a multi-page PDF with always-landscape orientation by default (auto-rotating
 * portrait scans 90° to fill the landscape sheet) and optional invisible Ctrl+F OCR layer.
 */
export async function generateSuPdf(
  pages: PdfPageInput[],
  preset: PdfQualityPreset,
  maxBytesOverride?: number,
  metadata?: PdfGenerationMetadata,
  orientationMode: PdfOrientationMode = "landscape-ccw",
): Promise<PdfGenerationResult> {
  if (pages.length === 0) {
    throw new Error("Minimal 1 halaman diperlukan untuk membuat PDF.");
  }

  const config = PRESET_CONFIG[preset];
  const targetMaxBytes = maxBytesOverride
    ? Math.min(config.targetMaxBytes, maxBytesOverride)
    : config.targetMaxBytes;
  // Preserve HD resolution first even for Drive uploads; only step down if PDF truly exceeds 2.85 MB
  const isDriveCap = Boolean(maxBytesOverride && maxBytesOverride <= 3_000_000);
  const effectiveMaxSide = isDriveCap
    ? Math.min(config.maxSide, pages.length >= 2 ? 2800 : 3400)
    : config.maxSide;
  const qualitySteps =
    preset === "high"
      ? isDriveCap
        ? pages.length >= 2
          ? [0.94, 0.88, 0.82]
          : [0.95, 0.9, 0.84]
        : [0.96, 0.92, 0.88]
      : preset === "standard"
        ? isDriveCap && pages.length >= 2
          ? [0.89, 0.82]
          : [0.93, 0.88, 0.83]
        : [0.87, 0.83, 0.78];

  const loadedImages = await Promise.all(
    pages.map((p) => loadImageElement(p.dataUrl)),
  );

  let lastBytes: Uint8Array = new Uint8Array();
  let lastQuality = qualitySteps[0] ?? config.startQuality;
  let lastWordCount = 0;

  for (let s = 0; s < qualitySteps.length; s++) {
    const q = Math.max(0.55, Math.min(0.96, qualitySteps[s]));
    const allowPassthrough = s === 0 && preset === "high";
    const encoded = await encodePdfDocument(
      pages,
      loadedImages,
      effectiveMaxSide,
      q,
      metadata,
      orientationMode,
      allowPassthrough,
    );
    lastBytes = encoded.bytes;
    lastQuality = q;
    lastWordCount = encoded.searchableWordCount;

    if (lastBytes.byteLength <= targetMaxBytes) {
      break;
    }
  }

  // Ensure Vercel Serverless 4.5 MB JSON body limit (~3.0 MB binary PDF) is never exceeded
  if (maxBytesOverride && lastBytes.byteLength > maxBytesOverride) {
    const fallback = await encodePdfDocument(
      pages,
      loadedImages,
      2100,
      0.79,
      metadata,
      orientationMode,
      false,
    );
    lastBytes = fallback.bytes;
    lastQuality = 0.79;
    lastWordCount = fallback.searchableWordCount;
    if (lastBytes.byteLength > maxBytesOverride) {
      const compactFallback = await encodePdfDocument(
        pages,
        loadedImages,
        1650,
        0.74,
        metadata,
        orientationMode,
        false,
      );
      lastBytes = compactFallback.bytes;
      lastQuality = 0.74;
      lastWordCount = compactFallback.searchableWordCount;
    }
  }

  const normalizedBuffer = new Uint8Array(lastBytes).buffer;
  const blob = new Blob([normalizedBuffer], { type: "application/pdf" });

  return {
    bytes: lastBytes,
    blob,
    sizeBytes: lastBytes.byteLength,
    pageCount: pages.length,
    qualityUsed: lastQuality,
    searchableWordCount: lastWordCount,
  };
}

export function triggerPdfDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    link.remove();
  }, 1500);
}
