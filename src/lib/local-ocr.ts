import { applyExtractionToForm, type PostProcessedExtraction } from "./su-formatter";
import { loadImageElement } from "./document-scanner";
import {
  ensembleMultiPassOcrResults,
  parseSuratUkurOcrText,
} from "./local-ocr-parser";
import { matchWilayahKecamatan, matchWilayahKelurahan } from "./wilayah-dict";
import type { AiExtractionResult, OcrWordBox } from "./su-types";

export interface LocalOcrOutcome {
  processed: PostProcessedExtraction;
  rawText: string;
  meanConfidence: number;
  ocrWords: OcrWordBox[];
}

function clamp(val: number, min: number, max: number): number {
  return val < min ? min : val > max ? max : val;
}

interface EnhancedCanvasMeta {
  dataUrl: string;
  workW: number;
  workH: number;
  pad: number;
  x0Frac: number;
  x1Frac: number;
  y0Frac: number;
  y1Frac: number;
}

interface OcrCanvasOptions {
  minLongSide?: number;
  maxLongSide?: number;
  suppressGridLines?: boolean;
  softKnee?: boolean;
}

/**
 * Suppresses long horizontal/vertical form grid lines & dotted template baselines
 * inside zoomed header strips so boxed BPN digits isolate cleanly for Tesseract.
 */
function suppressBoxGridLinesInPlace(
  gray: Uint8ClampedArray,
  w: number,
  h: number,
): void {
  const minHRun = Math.max(36, Math.round(w * 0.042));
  const minVRun = Math.max(18, Math.round(h * 0.055));
  const toClear = new Uint8Array(w * h);

  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    let runStart = -1;
    for (let x = 0; x <= w; x++) {
      const dark = x < w && gray[row + x] < 165;
      if (dark && runStart === -1) {
        runStart = x;
      } else if (!dark && runStart !== -1) {
        if (x - runStart >= minHRun) {
          for (let rx = runStart; rx < x; rx++) {
            const aboveDark = y >= 3 && gray[(y - 3) * w + rx] < 120;
            const belowDark = y + 3 < h && gray[(y + 3) * w + rx] < 120;
            if (!(aboveDark && belowDark)) {
              toClear[row + rx] = 1;
            }
          }
        }
        runStart = -1;
      }
    }
  }

  for (let x = 2; x < w - 2; x++) {
    let runStart = -1;
    for (let y = 0; y <= h; y++) {
      const dark = y < h && gray[y * w + x] < 165;
      if (dark && runStart === -1) {
        runStart = y;
      } else if (!dark && runStart !== -1) {
        if (y - runStart >= minVRun) {
          for (let ry = runStart; ry < y; ry++) {
            const idx = ry * w + x;
            const thinSides = gray[idx - 2] >= 180 && gray[idx + 2] >= 180;
            if (thinSides) {
              toClear[idx] = 1;
              if (gray[idx - 1] < 175) toClear[idx - 1] = 1;
              if (gray[idx + 1] < 175) toClear[idx + 1] = 1;
            }
          }
        }
        runStart = -1;
      }
    }
  }

  for (let i = 0; i < gray.length; i++) {
    if (toClear[i] === 1) gray[i] = 248;
  }
}

/**
 * Normalizes illumination and boosts crisp ink readability on an HTMLCanvas,
 * suppressing green/yellow ATR/BPN guilloche watermark microtext & cyan stamps
 * plus optional grid-line attenuation & sharpening for zoomed ROI passes.
 */
function buildEnhancedOcrCanvas(
  sourceImg: HTMLImageElement,
  cropFraction?: { x0?: number; x1?: number; y0?: number; y1?: number },
  options?: OcrCanvasOptions,
): EnhancedCanvasMeta {
  const srcW = sourceImg.naturalWidth;
  const srcH = sourceImg.naturalHeight;
  const x0Frac = cropFraction?.x0 ?? 0;
  const x1Frac = cropFraction?.x1 ?? 1;
  const y0Frac = cropFraction?.y0 ?? 0;
  const y1Frac = cropFraction?.y1 ?? 1;
  const sx = Math.round(srcW * x0Frac);
  const sw = Math.max(64, Math.round(srcW * (x1Frac - x0Frac)));
  const sy = Math.round(srcH * y0Frac);
  const sh = Math.max(64, Math.round(srcH * (y1Frac - y0Frac)));

  const minLongSide = options?.minLongSide ?? 1400;
  const maxLongSide = options?.maxLongSide ?? 2400;
  const longSide = Math.max(sw, sh);
  const scale =
    longSide < minLongSide
      ? Math.min(3.0, minLongSide / Math.max(1, longSide))
      : longSide > maxLongSide
        ? maxLongSide / longSide
        : 1;
  const workW = Math.max(64, Math.round(sw * scale));
  const workH = Math.max(64, Math.round(sh * scale));

  const workCanvas = document.createElement("canvas");
  workCanvas.width = workW;
  workCanvas.height = workH;
  const workCtx = workCanvas.getContext("2d", { willReadFrequently: true });
  if (!workCtx) {
    return {
      dataUrl: "",
      workW,
      workH,
      pad: 0,
      x0Frac,
      x1Frac,
      y0Frac,
      y1Frac,
    };
  }

  workCtx.imageSmoothingEnabled = true;
  workCtx.imageSmoothingQuality = "high";
  workCtx.fillStyle = "#ffffff";
  workCtx.fillRect(0, 0, workW, workH);
  workCtx.drawImage(sourceImg, sx, sy, sw, sh, 0, 0, workW, workH);

  const imgData = workCtx.getImageData(0, 0, workW, workH);
  const { data } = imgData;

  // Detect yellow/olive ATR/BPN guilloche security paper so green microtext & teal stamps are suppressed
  let chromaSum = 0;
  let chromaCount = 0;
  for (let y = 0; y < workH; y += 12) {
    const row = y * workW;
    for (let x = 0; x < workW; x += 12) {
      const p = (row + x) * 4;
      const rgAvg = (data[p] + data[p + 1]) * 0.5;
      chromaSum += Math.max(0, rgAvg - data[p + 2]);
      chromaCount++;
    }
  }
  const avgYellowChroma = chromaCount > 0 ? chromaSum / chromaCount : 0;
  const isSecurityPaper = avgYellowChroma > 18;

  // Color-physics ink isolation for green/olive ATR/BPN guilloche security paper:
  // Handles both warm tungsten lighting (where R >= G) and cool daylight (where G > R),
  // lifting faint green/teal microtext & stamps toward paper brightness while preserving 1px typewriter ink.
  const measureInkVal = (r: number, g: number, b: number): number => {
    if (!isSecurityPaper) {
      return 0.299 * r + 0.587 * g + 0.114 * b;
    }
    const greenExcess = Math.max(0, g - r);
    const blueExcess = Math.max(0, b - g);
    return clamp(
      0.45 * r + 0.45 * g + 0.1 * b + greenExcess * 0.42 + blueExcess * 0.7,
      0,
      255,
    );
  };

  const block = Math.max(28, Math.round(Math.min(workW, workH) * 0.045));
  const gw = Math.max(4, Math.ceil(workW / block));
  const gh = Math.max(4, Math.ceil(workH / block));
  const rawGrid = new Float32Array(gw * gh);

  for (let by = 0; by < gh; by++) {
    const y0 = by * block;
    const y1 = Math.min(workH, y0 + block);
    for (let bx = 0; bx < gw; bx++) {
      const x0 = bx * block;
      const x1 = Math.min(workW, x0 + block);
      if (isSecurityPaper) {
        const blockSamples: number[] = [];
        for (let y = y0; y < y1; y += 2) {
          const row = y * workW;
          for (let x = x0; x < x1; x += 2) {
            const p = (row + x) * 4;
            blockSamples.push(measureInkVal(data[p], data[p + 1], data[p + 2]));
          }
        }
        blockSamples.sort((a, b) => a - b);
        const p82Idx = Math.max(0, Math.floor((blockSamples.length - 1) * 0.82));
        rawGrid[by * gw + bx] =
          blockSamples.length > 0 ? Math.max(110, blockSamples[p82Idx]) : 180;
      } else {
        let maxVal = 170;
        for (let y = y0; y < y1; y += 3) {
          const row = y * workW;
          for (let x = x0; x < x1; x += 3) {
            const p = (row + x) * 4;
            const v = measureInkVal(data[p], data[p + 1], data[p + 2]);
            if (v > maxVal) maxVal = v;
          }
        }
        rawGrid[by * gw + bx] = maxVal;
      }
    }
  }

  // Smooth background grid with a 3x3 local average (never 3x3 max, which pulls bright patches
  // into darker corners and turns corner guilloche dark!) so uneven shadows stay calibrated.
  const bgGrid = new Float32Array(gw * gh);
  for (let by = 0; by < gh; by++) {
    for (let bx = 0; bx < gw; bx++) {
      if (isSecurityPaper) {
        let sum = 0;
        let count = 0;
        for (let ky = Math.max(0, by - 1); ky <= Math.min(gh - 1, by + 1); ky++) {
          for (let kx = Math.max(0, bx - 1); kx <= Math.min(gw - 1, bx + 1); kx++) {
            sum += rawGrid[ky * gw + kx];
            count++;
          }
        }
        bgGrid[by * gw + bx] = count > 0 ? sum / count : rawGrid[by * gw + bx];
      } else {
        bgGrid[by * gw + bx] = rawGrid[by * gw + bx];
      }
    }
  }

  const grayOut = new Uint8ClampedArray(workW * workH);
  for (let y = 0; y < workH; y++) {
    const fy = (y / Math.max(1, workH - 1)) * (gh - 1);
    const y0 = Math.floor(fy);
    const y1 = Math.min(gh - 1, y0 + 1);
    const ty = fy - y0;
    for (let x = 0; x < workW; x++) {
      const fx = (x / Math.max(1, workW - 1)) * (gw - 1);
      const x0 = Math.floor(fx);
      const x1 = Math.min(gw - 1, x0 + 1);
      const tx = fx - x0;

      const bg =
        bgGrid[y0 * gw + x0] * (1 - tx) * (1 - ty) +
        bgGrid[y0 * gw + x1] * tx * (1 - ty) +
        bgGrid[y1 * gw + x0] * (1 - tx) * ty +
        bgGrid[y1 * gw + x1] * tx * ty;

      const p = (y * workW + x) * 4;
      const val = measureInkVal(data[p], data[p + 1], data[p + 2]);
      let norm = (val * 255) / Math.max(isSecurityPaper ? 85 : 85, bg);
      if (isSecurityPaper) {
        if (options?.softKnee) {
          // Soft-knee stroke-darkening gamma wipes >176 guilloche while thickening faint 1px ribbon ink
          if (norm >= 176) {
            norm = 255;
          } else {
            const t = clamp((norm - 102) / 74, 0, 1);
            norm = Math.round(Math.pow(t, 2.0) * 255);
          }
        } else {
          // Clean flatbed-style guilloche removal at 160 cutoff
          norm =
            norm >= 160
              ? 255
              : norm <= 85
                ? 0
                : Math.round(((norm - 85) / 75) * 255);
        }
      } else {
        norm = norm > 208 ? 255 : clamp((norm - 138) * 1.55 + 132, 0, 255);
      }
      grayOut[y * workW + x] = norm;
    }
  }

  if (options?.suppressGridLines) {
    suppressBoxGridLinesInPlace(grayOut, workW, workH);
  }

  for (let i = 0; i < grayOut.length; i++) {
    const p = i * 4;
    const v = grayOut[i];
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
  }
  workCtx.putImageData(imgData, 0, 0);

  const pad = 28;
  const outCanvas = document.createElement("canvas");
  outCanvas.width = workW + pad * 2;
  outCanvas.height = workH + pad * 2;
  const outCtx = outCanvas.getContext("2d");
  if (!outCtx) {
    return {
      dataUrl: workCanvas.toDataURL("image/png"),
      workW,
      workH,
      pad: 0,
      x0Frac,
      x1Frac,
      y0Frac,
      y1Frac,
    };
  }
  outCtx.fillStyle = "#ffffff";
  outCtx.fillRect(0, 0, outCanvas.width, outCanvas.height);
  outCtx.drawImage(workCanvas, pad, pad);

  return {
    dataUrl: outCanvas.toDataURL("image/png"),
    workW,
    workH,
    pad,
    x0Frac,
    x1Frac,
    y0Frac,
    y1Frac,
  };
}

/**
 * Lightweight 1450px JPEG canvas builder for fast Searchable PDF word bounding box extraction
 * during Google Drive uploads (avoids slow pixel-loop illumination normalization & PNG encoding).
 */
function buildFastSearchableCanvas(
  sourceImg: HTMLImageElement,
): EnhancedCanvasMeta {
  const srcW = sourceImg.naturalWidth;
  const srcH = sourceImg.naturalHeight;
  const longSide = Math.max(srcW, srcH);
  const scale =
    longSide < 1500
      ? Math.min(1.8, 1600 / Math.max(1, longSide))
      : longSide > 1650
        ? 1650 / longSide
        : 1;
  const workW = Math.max(64, Math.round(srcW * scale));
  const workH = Math.max(64, Math.round(srcH * scale));

  const canvas = document.createElement("canvas");
  canvas.width = workW;
  canvas.height = workH;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    return {
      dataUrl: "",
      workW,
      workH,
      pad: 0,
      x0Frac: 0,
      x1Frac: 1,
      y0Frac: 0,
      y1Frac: 1,
    };
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "medium";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, workW, workH);
  if ("filter" in ctx) {
    ctx.filter = "grayscale(1) contrast(1.18)";
  }
  ctx.drawImage(sourceImg, 0, 0, workW, workH);
  if ("filter" in ctx) {
    ctx.filter = "none";
  }

  return {
    dataUrl: canvas.toDataURL("image/jpeg", 0.85),
    workW,
    workH,
    pad: 0,
    x0Frac: 0,
    x1Frac: 1,
    y0Frac: 0,
    y1Frac: 1,
  };
}

function extractNormalizedWordsFromBlocks(
  blocks: Array<{
    paragraphs?: Array<{
      lines?: Array<{
        words?: Array<{
          text: string;
          confidence: number;
          bbox: { x0: number; y0: number; x1: number; y1: number };
        }>;
      }>;
    }>;
  }> | null,
  meta: EnhancedCanvasMeta,
): OcrWordBox[] {
  if (!blocks || meta.workW <= 0 || meta.workH <= 0) return [];
  const words: OcrWordBox[] = [];
  const spanX = meta.x1Frac - meta.x0Frac;
  const spanY = meta.y1Frac - meta.y0Frac;

  for (const blk of blocks) {
    for (const para of blk.paragraphs ?? []) {
      for (const line of para.lines ?? []) {
        for (const w of line.words ?? []) {
          const text = (w.text || "").trim();
          if (!text || w.confidence < 20) continue;
          const localX0 = clamp((w.bbox.x0 - meta.pad) / meta.workW, 0, 1);
          const localX1 = clamp((w.bbox.x1 - meta.pad) / meta.workW, 0, 1);
          const localY0 = clamp((w.bbox.y0 - meta.pad) / meta.workH, 0, 1);
          const localY1 = clamp((w.bbox.y1 - meta.pad) / meta.workH, 0, 1);
          const x0 = clamp(meta.x0Frac + localX0 * spanX, 0, 1);
          const x1 = clamp(meta.x0Frac + localX1 * spanX, 0, 1);
          const y0 = clamp(meta.y0Frac + localY0 * spanY, 0, 1);
          const y1 = clamp(meta.y0Frac + localY1 * spanY, 0, 1);
          if (x1 > x0 && y1 > y0) {
            words.push({ text, x0, y0, x1, y1 });
          }
        }
      }
    }
  }
  return words;
}

/**
 * Runs deep multi-stage client-side OCR via `tesseract.js` and captures word coordinates
 * so Searchable PDF export is ready immediately.
 * Automatically isolates the right SURAT UKUR panel on 2-page open booklet spreads.
 */
export async function runLocalTesseractOcr(
  imageDataUrl: string,
  onProgress?: (percent: number) => void,
): Promise<LocalOcrOutcome> {
  const { createWorker, PSM } = await import("tesseract.js");
  onProgress?.(5);

  const img = await loadImageElement(imageDataUrl);
  const isWideSpread = img.naturalWidth / Math.max(1, img.naturalHeight) >= 1.24;

  const primaryMeta = isWideSpread
    ? buildEnhancedOcrCanvas(
        img,
        { x0: 0.49, x1: 1, y0: 0, y1: 0.88 },
        { minLongSide: 2000, maxLongSide: 2600, softKnee: true },
      )
    : buildEnhancedOcrCanvas(
        img,
        { x0: 0, x1: 1, y0: 0, y1: 0.78 },
        { minLongSide: 1600, maxLongSide: 2300 },
      );
  const fullMeta = isWideSpread
    ? buildEnhancedOcrCanvas(
        img,
        { x0: 0.49, x1: 1, y0: 0, y1: 0.88 },
        { minLongSide: 2000, maxLongSide: 2600 },
      )
    : buildEnhancedOcrCanvas(img, undefined, { softKnee: true });

  const worker = await createWorker("ind", 1, {
    logger: (msg) => {
      if (msg.status === "recognizing text" && typeof msg.progress === "number") {
        onProgress?.(Math.min(95, Math.max(15, Math.round(15 + msg.progress * 45))));
      } else if (msg.status === "loading language traineddata") {
        onProgress?.(10);
      }
    },
  });

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.AUTO,
      preserve_interword_spaces: "1",
      user_defined_dpi: "300",
    });

    const primaryRes = await worker.recognize(
      primaryMeta.dataUrl || imageDataUrl,
      undefined,
      { text: true, blocks: true },
    );
    const primaryConf =
      typeof primaryRes.data.confidence === "number"
        ? primaryRes.data.confidence
        : 70;
    const primaryParsed = parseSuratUkurOcrText(
      primaryRes.data.text || "",
      primaryConf,
    );
    let ocrWords: OcrWordBox[] = [];
    if (!isWideSpread) {
      ocrWords = extractNormalizedWordsFromBlocks(
        primaryRes.data.blocks,
        primaryMeta,
      );
    }

    const collectedPasses: Array<{
      result: AiExtractionResult;
      meanConfidence: number;
    }> = [{ result: primaryParsed, meanConfidence: primaryConf }];

    const primaryComplete = Boolean(
      primaryParsed.nomor_su_raw &&
        primaryParsed.tahun_su &&
        primaryParsed.kode_jenis_hak_huruf &&
        primaryParsed.nomor_hak_raw &&
        primaryParsed.kecamatan_raw &&
        primaryParsed.kelurahan_raw &&
        primaryParsed.confidence.nomor_su >= 0.85 &&
        primaryParsed.confidence.nomor_hak >= 0.85,
    );

    let combinedRawText = primaryRes.data.text || "";

    // Stage 2: Full-panel guilloche-cleaned pass whenever any primary field is missing or low-confidence
    if (!primaryComplete) {
      onProgress?.(50);
      const fullRes = await worker.recognize(
        fullMeta.dataUrl || imageDataUrl,
        undefined,
        { text: true, blocks: true },
      );
      const fullConf =
        typeof fullRes.data.confidence === "number"
          ? fullRes.data.confidence
          : primaryConf;
      const fullParsed = parseSuratUkurOcrText(fullRes.data.text || "", fullConf);
      collectedPasses.push({ result: fullParsed, meanConfidence: fullConf });
      combinedRawText = `${combinedRawText}\n---FULL---\n${fullRes.data.text || ""}`;
      const fullWords = extractNormalizedWordsFromBlocks(
        fullRes.data.blocks,
        fullMeta,
      );
      // Only cache full-page word coordinates when fullMeta covered the entire page (0..1 x 0..1);
      // wide spreads & top-cropped passes let extractSearchableOcrWords index 100% of the sheet on export.
      if (fullWords.length > ocrWords.length && !isWideSpread) {
        ocrWords = fullWords;
      }
    } else if (!isWideSpread) {
      // Primary pass covered y:0..0.74 only; avoid caching partial coordinates so export indexes all lines
      ocrWords = [];
    }

    let mergedOutcome = ensembleMultiPassOcrResults(collectedPasses);

    // Stage 3: High-zoom top header & BPN box grid strip (with horizontal/vertical box-line suppression + sharpen)
    const needHeaderFocus =
      !mergedOutcome.extraction.nomor_su_raw ||
      !mergedOutcome.extraction.tahun_su ||
      !mergedOutcome.extraction.kode_jenis_hak_huruf ||
      !mergedOutcome.extraction.nomor_hak_raw ||
      !mergedOutcome.extraction.nib_terdeteksi ||
      mergedOutcome.extraction.confidence.nomor_hak < 0.85 ||
      mergedOutcome.extraction.confidence.nomor_su < 0.85;
    if (needHeaderFocus) {
      onProgress?.(68);
      const panelX = isWideSpread ? { x0: 0.49, x1: 1 } : { x0: 0, x1: 1 };
      const headerStrip = buildEnhancedOcrCanvas(
        img,
        { ...panelX, y0: 0.01, y1: 0.36 },
        { minLongSide: 2100, maxLongSide: 2700, suppressGridLines: true },
      );
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SPARSE_TEXT,
        preserve_interword_spaces: "1",
        user_defined_dpi: "300",
      });
      const headerRes = await worker.recognize(
        headerStrip.dataUrl || primaryMeta.dataUrl || imageDataUrl,
        undefined,
        { text: true },
      );
      const headerConf =
        typeof headerRes.data.confidence === "number"
          ? headerRes.data.confidence
          : mergedOutcome.meanConfidence;
      const headerParsed = parseSuratUkurOcrText(
        headerRes.data.text || "",
        headerConf,
      );
      collectedPasses.push({ result: headerParsed, meanConfidence: headerConf });
      combinedRawText = `${combinedRawText}\n---HEADER-BOX---\n${headerRes.data.text || ""}`;
      mergedOutcome = ensembleMultiPassOcrResults(collectedPasses);

      // Soft-knee fallback on top box strip if Nomor Hak or NIB still eluded thresholded grid cleaning
      if (!mergedOutcome.extraction.nomor_hak_raw || !mergedOutcome.extraction.nib_terdeteksi) {
        onProgress?.(78);
        const smoothHeaderStrip = buildEnhancedOcrCanvas(
          img,
          { ...panelX, y0: 0.01, y1: 0.3 },
          { minLongSide: 2100, maxLongSide: 2600, suppressGridLines: true, softKnee: true },
        );
        const smoothRes = await worker.recognize(
          smoothHeaderStrip.dataUrl || headerStrip.dataUrl || imageDataUrl,
          undefined,
          { text: true },
        );
        const smoothConf =
          typeof smoothRes.data.confidence === "number"
            ? smoothRes.data.confidence
            : mergedOutcome.meanConfidence;
        collectedPasses.push({
          result: parseSuratUkurOcrText(smoothRes.data.text || "", smoothConf),
          meanConfidence: smoothConf,
        });
        combinedRawText = `${combinedRawText}\n---HEADER-SMOOTH---\n${smoothRes.data.text || ""}`;
        mergedOutcome = ensembleMultiPassOcrResults(collectedPasses);
      }
    }

    // Stage 4: High-zoom SU Title + Lokasi (Kecamatan/Kelurahan) block when SU/region still missing or unverified
    const kecDictOk = mergedOutcome.extraction.kecamatan_raw
      ? matchWilayahKecamatan(mergedOutcome.extraction.kecamatan_raw).similarity >= 0.88
      : false;
    const kelDictOk = mergedOutcome.extraction.kelurahan_raw
      ? matchWilayahKelurahan(
          mergedOutcome.extraction.kelurahan_raw,
          mergedOutcome.extraction.kecamatan_raw ?? undefined,
        ).similarity >= 0.88
      : false;
    const needRegionFocus =
      !mergedOutcome.extraction.nomor_su_raw ||
      !mergedOutcome.extraction.tahun_su ||
      !kecDictOk ||
      !kelDictOk;
    if (needRegionFocus) {
      onProgress?.(90);
      const panelX = isWideSpread ? { x0: 0.49, x1: 1 } : { x0: 0, x1: 1 };
      const wilayahStrip = buildEnhancedOcrCanvas(
        img,
        { ...panelX, y0: 0.14, y1: 0.56 },
        { minLongSide: 2200, maxLongSide: 2700, softKnee: true },
      );
      await worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
        preserve_interword_spaces: "1",
        user_defined_dpi: "300",
      });
      const wilayahRes = await worker.recognize(
        wilayahStrip.dataUrl || primaryMeta.dataUrl || imageDataUrl,
        undefined,
        { text: true },
      );
      const wilayahConf =
        typeof wilayahRes.data.confidence === "number"
          ? wilayahRes.data.confidence
          : mergedOutcome.meanConfidence;
      collectedPasses.push({
        result: parseSuratUkurOcrText(wilayahRes.data.text || "", wilayahConf),
        meanConfidence: wilayahConf,
      });
      combinedRawText = `${combinedRawText}\n---WILAYAH-ZOOM---\n${wilayahRes.data.text || ""}`;
      mergedOutcome = ensembleMultiPassOcrResults(collectedPasses);
    }

    onProgress?.(100);
    const { extraction, meanConfidence: rawMeanConf } = mergedOutcome;
    const processed = applyExtractionToForm(extraction);
    const extractedCount = [
      processed.fields.nomorSu,
      processed.fields.tahunSu,
      processed.fields.nomorHak,
      processed.fields.kecamatan,
      processed.fields.kelurahan,
    ].filter(Boolean).length;
    const meanConfidence =
      extractedCount === 0
        ? Math.min(rawMeanConf, 35)
        : extractedCount <= 2
          ? Math.min(rawMeanConf, 65)
          : rawMeanConf;
    return { processed, rawText: combinedRawText, meanConfidence, ocrWords };
  } finally {
    await worker.terminate();
  }
}

/**
 * Generates normalized OCR word bounding boxes on-demand for any scanned page
 * (e.g., when fields were read by Gemini Vision) so PDFs remain Ctrl+F searchable.
 */
export async function extractSearchableOcrWords(
  imageDataUrl: string,
  onProgress?: (percent: number) => void,
): Promise<OcrWordBox[]> {
  const { createWorker, PSM } = await import("tesseract.js");
  onProgress?.(10);
  const img = await loadImageElement(imageDataUrl);
  const fastMeta = buildFastSearchableCanvas(img);

  const worker = await createWorker("ind", 1, {
    logger: (msg) => {
      if (msg.status === "recognizing text" && typeof msg.progress === "number") {
        onProgress?.(Math.min(95, Math.max(20, Math.round(20 + msg.progress * 75))));
      }
    },
  });

  try {
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.AUTO,
      user_defined_dpi: "200",
    });
    const res = await worker.recognize(
      fastMeta.dataUrl || imageDataUrl,
      undefined,
      { text: true, blocks: true },
    );
    onProgress?.(100);
    return extractNormalizedWordsFromBlocks(res.data.blocks, fastMeta);
  } finally {
    await worker.terminate();
  }
}
