import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { unzipSync, strFromU8 } from "fflate";
import { GOOGLE_APPS_SCRIPT_TEMPLATE } from "./drive-config.ts";
import {
  applyExtractionToForm,
  buildStandardFilename,
  extractDriveFolderId,
  findMatchingKecamatanFolder,
  findMatchingKelurahanFolder,
  mapHakCode,
  normalizeKecamatanName,
  normalizeKelurahanName,
  padFiveDigits,
  parseNomorHakEvidence,
  sanitizeCustomFilename,
  validateStandardFields,
} from "./su-formatter.ts";
import { suExtractionZodSchema } from "./su-prompt.ts";
import {
  ensembleMultiPassOcrResults,
  mergeMultiPassOcrResults,
  parseSuratUkurOcrText,
} from "./local-ocr-parser.ts";
import { detectPaperCornersFromRgba } from "./auto-crop.ts";
import {
  computeNextAiQuotaReset,
  createInitialAiUsageStats,
  recordAiUsageEvent,
} from "./ai-usage.ts";
import {
  matchWilayahKecamatan,
  matchWilayahKelurahan,
  validateHakRegionCrossCheck,
} from "./wilayah-dict.ts";
import { applyCorrectionMemoryToFields } from "./correction-memory.ts";
import { analyzeRgbaImageQuality } from "./image-quality.ts";
import {
  buildReportCsvBlob,
  buildReportXlsxBlob,
  buildStructuredBackupZipBlob,
} from "./backup-export.ts";
import type { AiExtractionResult, SessionHistoryItem } from "./su-types.ts";

describe("SU-Scanner formatter & domain rules", () => {
  it("formats PRD Section 10.5 reference output to SU.00006.2007.M.02246.pdf", () => {
    const sample: AiExtractionResult = {
      is_halaman_data_su: true,
      nomor_su_raw: "06",
      tahun_su: "2007",
      kode_jenis_hak_angka: "1",
      kode_jenis_hak_huruf: "M",
      nomor_hak_raw: "02246",
      kecamatan_raw: "Kecamatan Medan Helvetia",
      kelurahan_raw: "Kelurahan Helvetia Timur",
      nib_terdeteksi: "02.01.05.04.03043",
      raw_evidence: {
        teks_nomor_su: "06/Helvetia Timur/2007",
        teks_nomor_hak: "02 01·05·04·1 02246-",
        teks_lokasi: "Kecamatan: Medan Helvetia",
      },
      confidence: {
        nomor_su: 0.98,
        tahun_su: 0.99,
        jenis_hak: 0.95,
        nomor_hak: 0.96,
        kecamatan: 0.94,
        kelurahan: 0.93,
      },
      catatan_peringatan: null,
    };

    const parsedZod = suExtractionZodSchema.parse(sample);
    const processed = applyExtractionToForm(parsedZod, 2026);

    assert.equal(processed.isWrongPageSlot, false);
    assert.equal(processed.fields.nomorSu, "00006");
    assert.equal(processed.fields.tahunSu, "2007");
    assert.equal(processed.fields.kodeHak, "M");
    assert.equal(processed.fields.nomorHak, "02246");
    assert.equal(processed.fields.kecamatan, "Medan Helvetia");
    assert.equal(processed.fields.kelurahan, "Helvetia Timur");
    assert.equal(processed.confidences.nomorSu.level, "high");
    assert.equal(processed.confidences.nomorHak.level, "high");
    assert.equal(processed.confidences.kecamatan.level, "high");
    assert.equal(processed.confidences.kelurahan.level, "high");
    assert.equal(
      buildStandardFilename(processed.fields),
      "SU.00006.2007.M.02246.pdf",
    );
  });

  it("handles 1960s 1-sheet legacy Surat Ukur with old spelling Ketjamatan", () => {
    const legacy1960s: AiExtractionResult = {
      is_halaman_data_su: true,
      nomor_su_raw: "12",
      tahun_su: "1964",
      kode_jenis_hak_angka: null,
      kode_jenis_hak_huruf: null,
      nomor_hak_raw: "HM. 145",
      kecamatan_raw: "Ketjamatan Medan Baru",
      kelurahan_raw: null,
      nib_terdeteksi: null,
      raw_evidence: {
        teks_nomor_su: "No. 12/1964",
        teks_nomor_hak: "HM. 145",
        teks_lokasi: "Ketjamatan : Medan Baru",
      },
      confidence: {
        nomor_su: 0.92,
        tahun_su: 0.91,
        jenis_hak: 0.89,
        nomor_hak: 0.88,
        kecamatan: 0.9,
        kelurahan: 0,
      },
      catatan_peringatan: null,
    };

    const parsed = suExtractionZodSchema.parse(legacy1960s);
    const processed = applyExtractionToForm(parsed, 2026);
    assert.equal(buildStandardFilename(processed.fields), "SU.00012.1964.M.00145.pdf");
    assert.equal(processed.fields.kecamatan, "Medan Baru");
    assert.equal(validateStandardFields(processed.fields, 2026).valid, true);
  });

  it("normalizes Kecamatan names consistently and extracts Drive folder IDs", () => {
    assert.equal(normalizeKecamatanName("Kec. MEDAN HELVETIA"), "Medan Helvetia");
    assert.equal(normalizeKecamatanName("Ketjamatan: Sunggal"), "Sunggal");
    assert.equal(normalizeKecamatanName("kecamatan   medan johor/"), "Medan Johor");
    assert.equal(normalizeKecamatanName("   "), "");

    assert.equal(
      extractDriveFolderId(
        "https://drive.google.com/drive/folders/1D5fIBh9sa8cD1QBTL1J3NoRw6NWDudub?usp=sharing",
      ),
      "1D5fIBh9sa8cD1QBTL1J3NoRw6NWDudub",
    );
    assert.equal(
      extractDriveFolderId("1D5fIBh9sa8cD1QBTL1J3NoRw6NWDudub"),
      "1D5fIBh9sa8cD1QBTL1J3NoRw6NWDudub",
    );
    assert.equal(extractDriveFolderId("https://example.com/bad"), null);

    const existingFolders = [
      { id: "f1", name: "Kecamatan Medan Baru" },
      { id: "f2", name: "MEDAN HELVETIA" },
    ];
    assert.equal(
      findMatchingKecamatanFolder(existingFolders, "Medan Baru")?.id,
      "f1",
    );
    assert.equal(
      findMatchingKecamatanFolder(existingFolders, "Kec. Medan Helvetia")?.id,
      "f2",
    );
    assert.equal(
      findMatchingKecamatanFolder(existingFolders, "Medan Johor"),
      undefined,
    );

    assert.equal(normalizeKelurahanName("Kel. HELVETIA TIMUR"), "Helvetia Timur");
    assert.equal(normalizeKelurahanName("Desa Sei Rotan"), "Sei Rotan");
    const kelFolders = [
      { id: "k1", name: "Kelurahan Helvetia Timur" },
      { id: "k2", name: "SEI SIKAMBING C II" },
    ];
    assert.equal(
      findMatchingKelurahanFolder(kelFolders, "Helvetia Timur")?.id,
      "k1",
    );
    assert.equal(
      findMatchingKelurahanFolder(kelFolders, "Sei Sikambing C Ii")?.id,
      "k2",
    );
  });

  it("maps all 6 ATR/BPN hak codes (digit & abbreviation)", () => {
    assert.equal(mapHakCode("1"), "M");
    assert.equal(mapHakCode("2"), "U");
    assert.equal(mapHakCode("3"), "B");
    assert.equal(mapHakCode("4"), "P");
    assert.equal(mapHakCode("5"), "L");
    assert.equal(mapHakCode("8"), "W");
    assert.equal(mapHakCode("HM"), "M");
    assert.equal(mapHakCode("HGU"), "U");
    assert.equal(mapHakCode("HGB"), "B");
    assert.equal(mapHakCode("HP"), "P");
    assert.equal(mapHakCode("HPL"), "L");
    assert.equal(mapHakCode("WAKAF"), "W");
    assert.equal(mapHakCode("9"), null);
  });

  it("distinguishes 14-digit Nomor Hak from 13-digit NIB", () => {
    const hak14 = parseNomorHakEvidence("02.01.05.04.1.02246-");
    assert.equal(hak14.kind, "nomor_hak_14");
    assert.equal(hak14.kodeHak, "M");
    assert.equal(hak14.nomorHak5, "02246");

    const nib13 = parseNomorHakEvidence("02.01.05.04.03043");
    assert.equal(nib13.kind, "nib_13");
    assert.equal(nib13.kodeHak, null);
    assert.equal(nib13.nomorHak5, null);

    // Guard against AI accidentally putting 13-digit NIB into nomor_hak_raw
    const leakedNib: AiExtractionResult = {
      is_halaman_data_su: true,
      nomor_su_raw: "125",
      tahun_su: "2018",
      kode_jenis_hak_angka: null,
      kode_jenis_hak_huruf: null,
      nomor_hak_raw: "02.01.05.04.03043",
      kecamatan_raw: null,
      kelurahan_raw: null,
      nib_terdeteksi: "02.01.05.04.03043",
      raw_evidence: {
        teks_nomor_su: "125/2018",
        teks_nomor_hak: "02.01.05.04.03043",
        teks_lokasi: null,
      },
      confidence: {
        nomor_su: 0.95,
        tahun_su: 0.95,
        jenis_hak: 0.2,
        nomor_hak: 0.4,
        kecamatan: 0,
        kelurahan: 0,
      },
      catatan_peringatan: null,
    };

    const res = applyExtractionToForm(leakedNib, 2026);
    assert.equal(res.fields.nomorHak, "");
    assert.equal(res.confidences.nomorHak.level, "low");
    assert.ok(res.warnings.some((w) => w.includes("NIB")));
  });

  it("handles legacy short hak formats and embedded 14-digit noisy evidence", () => {
    const hm = parseNomorHakEvidence("HM. 2246");
    assert.equal(hm.kind, "short_hak");
    assert.equal(hm.kodeHak, "M");
    assert.equal(hm.nomorHak5, "02246");

    const hgb = parseNomorHakEvidence("HGB 105");
    assert.equal(hgb.kind, "short_hak");
    assert.equal(hgb.kodeHak, "B");
    assert.equal(hgb.nomorHak5, "00105");

    const legacyWord = parseNomorHakEvidence("Hak Milik No. 145");
    assert.equal(legacyWord.kind, "short_hak");
    assert.equal(legacyWord.kodeHak, "M");
    assert.equal(legacyWord.nomorHak5, "00145");

    const noisy14 = parseNomorHakEvidence("Penunjuk Hak: 02.01.05.04.1.02246- / Medan");
    assert.equal(noisy14.kind, "nomor_hak_14");
    assert.equal(noisy14.kodeHak, "M");
    assert.equal(noisy14.nomorHak5, "02246");

    // Cross-validation recovers kelurahan/nomorHak from raw_evidence if AI omitted them
    const partialAi: AiExtractionResult = {
      is_halaman_data_su: true,
      nomor_su_raw: null,
      tahun_su: null,
      kode_jenis_hak_angka: null,
      kode_jenis_hak_huruf: null,
      nomor_hak_raw: null,
      kecamatan_raw: null,
      kelurahan_raw: null,
      nib_terdeteksi: null,
      raw_evidence: {
        teks_nomor_su: "06/Helvetia Timur/2007",
        teks_nomor_hak: "02.01.05.04.1.02246-",
        teks_lokasi: "Kelurahan: Helvetia Timur, Kecamatan: Medan Helvetia",
      },
      confidence: {
        nomor_su: 0.9,
        tahun_su: 0.9,
        jenis_hak: 0.9,
        nomor_hak: 0.9,
        kecamatan: 0.9,
        kelurahan: 0.85,
      },
      catatan_peringatan: null,
    };
    const crossChecked = applyExtractionToForm(partialAi, 2026);
    assert.equal(
      buildStandardFilename(crossChecked.fields),
      "SU.00006.2007.M.02246.pdf",
    );
    assert.equal(crossChecked.fields.kecamatan, "Medan Helvetia");
    assert.equal(crossChecked.fields.kelurahan, "Helvetia Timur");
  });

  it("zero-pads 5 digits and validates year boundaries", () => {
    assert.equal(padFiveDigits("6"), "00006");
    assert.equal(padFiveDigits("00125"), "00125");
    assert.equal(padFiveDigits(""), "");

    const badYear = validateStandardFields(
      {
        nomorSu: "6",
        tahunSu: "1945",
        kodeHak: "M",
        nomorHak: "2246",
        isCustomHak: false,
        customHak: "",
        kecamatan: "",
        kelurahan: "",
      },
      2026,
    );
    assert.equal(badYear.valid, false);
    assert.ok(badYear.errors.tahunSu);

    const year1960 = validateStandardFields(
      {
        nomorSu: "6",
        tahunSu: "1960",
        kodeHak: "M",
        nomorHak: "2246",
        isCustomHak: false,
        customHak: "",
        kecamatan: "",
        kelurahan: "",
      },
      2026,
    );
    assert.equal(year1960.valid, true);

    const goodYear = validateStandardFields(
      {
        nomorSu: "6",
        tahunSu: "2007",
        kodeHak: "M",
        nomorHak: "2246",
        isCustomHak: false,
        customHak: "",
        kecamatan: "Medan Timur",
        kelurahan: "Durian",
      },
      2026,
    );
    assert.equal(goodYear.valid, true);
  });

  it("flags wrong page slot when Page 1 is a Peta Bidang", () => {
    const page2UploadedToSlot1: AiExtractionResult = {
      is_halaman_data_su: false,
      nomor_su_raw: null,
      tahun_su: null,
      kode_jenis_hak_angka: null,
      kode_jenis_hak_huruf: null,
      nomor_hak_raw: null,
      kecamatan_raw: null,
      kelurahan_raw: null,
      nib_terdeteksi: null,
      raw_evidence: {
        teks_nomor_su: null,
        teks_nomor_hak: null,
        teks_lokasi: null,
      },
      confidence: {
        nomor_su: 0,
        tahun_su: 0,
        jenis_hak: 0,
        nomor_hak: 0,
        kecamatan: 0,
        kelurahan: 0,
      },
      catatan_peringatan: "Gambar hanya berisi peta bidang tanah.",
    };
    const processed = applyExtractionToForm(page2UploadedToSlot1, 2026);
    assert.equal(processed.isWrongPageSlot, true);
    assert.equal(processed.confidences.nomorSu.level, "low");
  });

  it("sanitizes custom filenames safely", () => {
    assert.equal(
      sanitizeCustomFilename('SU:06/2007*?"<>|'),
      "SU062007.pdf",
    );
    assert.equal(sanitizeCustomFilename("SU.00006.2007.M.02246"), "SU.00006.2007.M.02246.pdf");
    assert.equal(sanitizeCustomFilename("   "), "SU.dokumen.pdf");
  });

  it("parses modern and 1960s Surat Ukur text via built-in OCR parser fallback", () => {
    const noisyTesseractText = `
      SURAT UKT?" Hak: 02.01.05.04.1.02246-
      Nomor: O6/Helvetia Timur/2007
      NIB: 02.01.05.04.03043
      Kecamatan : Medan Helvetia
    `;
    const parsedModern = parseSuratUkurOcrText(noisyTesseractText, 75);
    const modernForm = applyExtractionToForm(parsedModern, 2026);
    assert.equal(modernForm.isWrongPageSlot, false);
    assert.equal(
      buildStandardFilename(modernForm.fields),
      "SU.00006.2007.M.02246.pdf",
    );
    assert.equal(modernForm.fields.kecamatan, "Medan Helvetia");
    assert.equal(modernForm.fields.kelurahan, "Helvetia Timur");
    assert.equal(modernForm.rawEvidence.nibTerdeteksi, "02.01.05.04.03043");

    const legacy1960Text = `
      SURAT UKUR Hak Milik : HM. 145
      Nomor : 12/1964
      Propinsi : Sumatera Utara
      Ketjamatan : Medan Baru
    `;
    const parsedLegacy = parseSuratUkurOcrText(legacy1960Text, 92);
    const legacyForm = applyExtractionToForm(parsedLegacy, 2026);
    assert.equal(
      buildStandardFilename(legacyForm.fields),
      "SU.00012.1964.M.00145.pdf",
    );
    assert.equal(legacyForm.fields.kecamatan, "Medan Baru");

    const mapOnlyText = "PETA BIDANG TANAH SKALA 1 : 1000";
    const parsedMap = parseSuratUkurOcrText(mapOnlyText, 70);
    assert.equal(parsedMap.is_halaman_data_su, false);

    // Rejects NIP 18-digit, D.I. 302, and dates rather than making wrong guesses; handles garbled OCR separators
    const noisyWithNipAndDi = `
      SURAT UKUR
      D.I. 302 No. 889/2018
      Nornor: O6 | Helvetia Timur | 2OO7
      NIB: 02.01.05.04.03043
      Kota : Medan
      Kecarnatan : Medan Helvetia
      NIP. 19750412 199903 1 002
      H.G.B. No. 105
    `;
    const parsedNoisy = parseSuratUkurOcrText(noisyWithNipAndDi, 78);
    const noisyForm = applyExtractionToForm(parsedNoisy, 2026);
    assert.equal(
      buildStandardFilename(noisyForm.fields),
      "SU.00006.2007.B.00105.pdf",
    );
    assert.equal(noisyForm.fields.kecamatan, "Medan Helvetia");
    assert.equal(noisyForm.fields.kelurahan, "Helvetia Timur");

    // Multi-pass merge: clean header pass wins on SU/Hak while full-sheet pass recovers missing Kecamatan
    const headerOnly = parseSuratUkurOcrText(
      `SURAT UKUR\nHak: 02.01.05.04.1.02246-\nNomor: 06/Helvetia Timur/2007`,
      85,
    );
    const fullSheet = parseSuratUkurOcrText(
      `SURAT UKUR\nKecamatan : Medan Helvetia\nTanggal : 14/2012`,
      75,
    );
    const merged = mergeMultiPassOcrResults(
      { result: headerOnly, meanConfidence: 85 },
      { result: fullSheet, meanConfidence: 75 },
    );
    const mergedForm = applyExtractionToForm(merged.extraction, 2026);
    assert.equal(
      buildStandardFilename(mergedForm.fields),
      "SU.00006.2007.M.02246.pdf",
    );
    assert.equal(mergedForm.fields.kecamatan, "Medan Helvetia");
  });

  it("auto-crops paper edges across dark desks, wood desks, light desks, skewed traps, and keeps clean flat scans intact", () => {
    const makeImage = (
      w: number,
      h: number,
      paint: (x: number, y: number) => [number, number, number],
    ) => {
      const rgba = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const idx = (y * w + x) * 4;
          const [r, g, b] = paint(x, y);
          rgba[idx] = r;
          rgba[idx + 1] = g;
          rgba[idx + 2] = b;
          rgba[idx + 3] = 255;
        }
      }
      return rgba;
    };

    // 1. Wooden desk with dark inner SU box frame
    const wood = makeImage(120, 120, (x, y) => {
      const insidePaper = x >= 18 && x <= 101 && y >= 14 && y <= 105;
      if (insidePaper) {
        const isInk = x === 30 || x === 88 || y === 26 || y === 94;
        return isInk ? [20, 20, 20] : [246, 244, 236];
      }
      return [165, 132, 98];
    });
    const woodRes = detectPaperCornersFromRgba(wood, 120, 120);
    assert.equal(woodRes.detected, true);
    assert.ok(woodRes.corners[0].x >= 0.12 && woodRes.corners[0].x <= 0.18);
    assert.ok(woodRes.corners[0].y >= 0.09 && woodRes.corners[0].y <= 0.15);
    assert.ok(woodRes.corners[2].x >= 0.81 && woodRes.corners[2].x <= 0.88);
    assert.ok(woodRes.corners[2].y >= 0.84 && woodRes.corners[2].y <= 0.91);

    // 2. Dark charcoal desk (regression test for old lum < 105 dark background bug)
    const darkDesk = makeImage(120, 120, (x, y) => {
      const insidePaper = x >= 14 && x <= 105 && y >= 12 && y <= 107;
      if (insidePaper) {
        const isInk = (x === 60 && y > 30 && y < 90) || y === 45;
        return isInk ? [18, 18, 18] : [242, 240, 234];
      }
      return [28, 28, 32];
    });
    const darkRes = detectPaperCornersFromRgba(darkDesk, 120, 120);
    assert.equal(darkRes.detected, true);
    assert.ok(darkRes.corners[0].x >= 0.09 && darkRes.corners[0].x <= 0.15);
    assert.ok(darkRes.corners[0].y >= 0.07 && darkRes.corners[0].y <= 0.14);
    assert.ok(darkRes.corners[2].x >= 0.84 && darkRes.corners[2].x <= 0.91);
    assert.ok(darkRes.corners[2].y >= 0.86 && darkRes.corners[2].y <= 0.93);

    // 3. Skewed/tilted trapezoid document on dark granite table
    const skewed = makeImage(120, 120, (x, y) => {
      const nx = x / 119;
      const ny = y / 119;
      const leftBound = 0.18 - ny * 0.06;
      const rightBound = 0.84 + ny * 0.06;
      const topBound = 0.1 + nx * 0.04;
      const botBound = 0.86 + nx * 0.03;
      const insidePaper =
        nx >= leftBound && nx <= rightBound && ny >= topBound && ny <= botBound;
      if (insidePaper) {
        const isInk = Math.abs(nx - 0.5) < 0.02 && ny > 0.3 && ny < 0.7;
        return isInk ? [15, 15, 15] : [248, 246, 240];
      }
      return [55, 58, 62];
    });
    const skewedRes = detectPaperCornersFromRgba(skewed, 120, 120);
    assert.equal(skewedRes.detected, true);
    assert.ok(skewedRes.corners[0].x >= 0.14 && skewedRes.corners[0].x <= 0.21);
    assert.ok(skewedRes.corners[2].x >= 0.86 && skewedRes.corners[2].x <= 0.93);

    // 4. Light beige desk vs white paper with sharp black text inside
    const lightDesk = makeImage(120, 120, (x, y) => {
      const insidePaper = x >= 15 && x <= 104 && y >= 15 && y <= 104;
      if (insidePaper) {
        const isDarkRule = y === 35 && x > 28 && x < 92;
        return isDarkRule ? [10, 10, 10] : [252, 252, 250];
      }
      return [205, 196, 178];
    });
    const lightRes = detectPaperCornersFromRgba(lightDesk, 120, 120);
    assert.equal(lightRes.detected, true);
    assert.ok(lightRes.corners[0].x >= 0.1 && lightRes.corners[0].x <= 0.16);

    // 5. Already full-frame clean paper scan with an interior printed border must NOT over-crop
    const flatFullFrame = makeImage(120, 120, (x, y) => {
      const isBorder =
        ((x === 10 || x === 109) && y >= 10 && y <= 109) ||
        ((y === 10 || y === 109) && x >= 10 && x <= 109);
      return isBorder ? [15, 15, 15] : [245, 239, 224];
    });
    const flatRes = detectPaperCornersFromRgba(flatFullFrame, 120, 120);
    assert.equal(flatRes.detected, false);
  });

  it("tracks AI usage counts, token totals, and daily Pacific-Time reset rollover", () => {
    const day1 = new Date("2026-11-25T10:00:00Z"); // 02:00 PST Nov 25
    let stats = createInitialAiUsageStats(day1);
    assert.equal(stats.dailyQuotaLimit, 250);

    stats = recordAiUsageEvent(stats, {
      engine: "gemini",
      model: "gemini-3.5-flash",
      status: 200,
      ok: true,
      promptTokens: 320,
      outputTokens: 90,
      totalTokens: 410,
      now: day1,
    });
    assert.equal(stats.usedTodayRequests, 1);
    assert.equal(stats.totalTokensToday, 410);

    stats = recordAiUsageEvent(stats, {
      engine: "local-ocr",
      model: "tesseract-ind",
      status: 200,
      ok: true,
      now: day1,
    });
    // Local OCR does not consume Gemini quota count
    assert.equal(stats.usedTodayRequests, 1);
    assert.equal(stats.localOcrToday, 1);

    const nextDay = new Date("2026-11-26T09:00:00Z"); // 01:00 PST Nov 26 (past 00:00 PT reset)
    stats = recordAiUsageEvent(stats, {
      engine: "gemini",
      model: "gemini-3.6-flash",
      status: 200,
      ok: true,
      promptTokens: 200,
      outputTokens: 50,
      totalTokens: 250,
      now: nextDay,
    });
    assert.equal(stats.usedTodayRequests, 1);
    assert.equal(stats.totalRequestsAllTime, 2);
    assert.equal(stats.totalTokensToday, 250);
    assert.equal(stats.totalTokensAllTime, 660);

    const resetInfo = computeNextAiQuotaReset(day1);
    assert.ok(resetInfo.wibTimeLabel.includes("WIB"));
    assert.ok(resetInfo.remainingMs > 0);
  });

  it("matches official Kota Medan Kecamatan/Kelurahan dictionary typos & cross-validates 8-digit Nomor Hak codes", () => {
    assert.equal(matchWilayahKecamatan("Medn Helvetia").matched, "Medan Helvetia");
    assert.equal(matchWilayahKecamatan("medan timnr").matched, "Medan Timur");
    assert.equal(
      matchWilayahKelurahan("Helvetia Timnr", "Medan Helvetia").matched,
      "Helvetia Timur",
    );
    assert.equal(
      matchWilayahKelurahan("Pulo Brayan Darat I", "Medan Timur").matched,
      "Pulo Brayan Darat I",
    );

    const okCross = validateHakRegionCrossCheck({
      rawNomorHak: "02.01.05.04.1.02246",
      kecamatan: "Medan Helvetia",
      kelurahan: "Helvetia Timur",
    });
    assert.equal(okCross.hasPrefix8, true);
    assert.equal(okCross.prefix8, "02.01.05.04");
    assert.equal(okCross.status, "match");

    const wrongCity = validateHakRegionCrossCheck({
      rawNomorHak: "09.99.01.02.1.00010",
      kecamatan: "Medan Baru",
      kelurahan: "Babura",
    });
    assert.equal(wrongCity.status, "mismatch");

    const learnedMismatch = validateHakRegionCrossCheck({
      rawNomorHak: "02.01.05.04.1.02246",
      kecamatan: "Medan Johor",
      kelurahan: "Pangkalan Masyhur",
      learnedCodes: [
        {
          prefix8: "02.01.05.04",
          kecPrefix6: "02.01.05",
          kecamatan: "Medan Helvetia",
          kelurahan: "Helvetia Timur",
          confirmedCount: 3,
        },
      ],
    });
    assert.equal(learnedMismatch.status, "mismatch");
    assert.equal(learnedMismatch.suggestedKecamatan, "Medan Helvetia");
  });

  it("detects sharp documents vs motion blur and lamp glare", () => {
    const makeRgba = (
      w: number,
      h: number,
      fn: (x: number, y: number) => [number, number, number],
    ): Uint8ClampedArray => {
      const out = new Uint8ClampedArray(w * h * 4);
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const [r, g, b] = fn(x, y);
          const idx = (y * w + x) * 4;
          out[idx] = r;
          out[idx + 1] = g;
          out[idx + 2] = b;
          out[idx + 3] = 255;
        }
      }
      return out;
    };

    const sharp = makeRgba(100, 100, (x, y) => {
      const isLine = y >= 25 && y <= 75 && x % 4 === 0 && y % 3 === 0;
      return isLine ? [20, 20, 20] : [235, 232, 226];
    });
    const sharpRes = analyzeRgbaImageQuality(sharp, 100, 100);
    assert.equal(sharpRes.status, "good");
    assert.ok(sharpRes.sharpnessScore > 25);

    const blurry = makeRgba(100, 100, (x, y) => {
      const band = Math.round(210 + 4 * Math.sin(x * 0.1) + 4 * Math.cos(y * 0.1));
      return [band, band, band];
    });
    const blurRes = analyzeRgbaImageQuality(blurry, 100, 100);
    assert.ok(blurRes.sharpnessScore < sharpRes.sharpnessScore);

    const glare = makeRgba(100, 100, (x, y) => {
      if (x >= 20 && x <= 75 && y >= 20 && y <= 75) {
        return [255, 255, 255];
      }
      return x % 3 === 0 && y % 3 === 0 ? [25, 25, 25] : [235, 235, 235];
    });
    const glareRes = analyzeRgbaImageQuality(glare, 100, 100);
    assert.ok(glareRes.glarePercent >= 12);
    assert.ok(
      glareRes.status === "warn_glare" || glareRes.status === "warn_both",
    );
  });

  it("extracts luas tanah and keeps 5-digit Nomor SU (00001/2009) separate from 5-digit Nomor Hak", () => {
    const parsed = parseSuratUkurOcrText(
      "SURAT UKUR\n00001/2009\nHak Milik\nNomor Hak : 00246\nLuas tanah: 145 m2\nKecamatan: Medan Helvetia\nKelurahan: Helvetia Timur",
      88,
    );
    assert.ok(parsed.luas_tanah?.includes("145"));
    assert.equal(parsed.nomor_su_raw, "00001");
    assert.equal(parsed.tahun_su, "2009");
    assert.equal(parsed.kode_jenis_hak_huruf, "M");
    assert.equal(parsed.nomor_hak_raw, "00246");

    const applied = applyExtractionToForm(parsed);
    assert.equal(applied.fields.nomorSu, "00001");
    assert.equal(applied.fields.tahunSu, "2009");
    assert.equal(applied.fields.nomorHak, "00246");

    // Guard against AI copying Nomor SU into Nomor Hak without independent Hak evidence
    const copiedSuIntoHak = applyExtractionToForm({
      ...parsed,
      nomor_hak_raw: "00001",
      raw_evidence: {
        teks_nomor_su: "00001/2009",
        teks_nomor_hak: "00001/2009",
        teks_lokasi: "Kecamatan Medan Helvetia",
      },
    });
    assert.equal(copiedSuIntoHak.fields.nomorSu, "00001");
    assert.equal(copiedSuIntoHak.fields.nomorHak, "");
    assert.ok(
      copiedSuIntoHak.warnings.some((w) => w.includes("identik") || w.includes("sama")),
    );
  });

  it("handles real physical ATR/BPN blangko layout (top-left boxed Hak, boxed/right NIB, compact 616/1998, stamps)", () => {
    const boxedYellowBlank = `
|0|2|.|0|1|.|1|0|.|0|2|.|1|.|0|1|4|8|8|   HAK MILIK
AL 014904                                Nomor hak : 1488
SURAT UKUR
GAMBAR SITUASI
NIB. |0|2|.|0|1|.|1|6|.|0|6|.|0|0|6|7|6|
Nomor : ............ / 19............
616/TANJUNG SARI/1998
SEBIDANG TANAH TERLETAK DALAM
Propinsi : SUMATERA UTARA
Kabupaten/Kotamadya : MEDAN       Telah Dialihmediakan
Kecamatan : MEDAN SELAYANG        07/12/2023 CV. BERKAT CAHAYA ABADI
Desa/Kelurahan : TANJUNG SARI     TANGG. UP.02.01.12.31/08/2023
Lembar : 1 / 1  Kotak : C23/A
Luas : 872.- m2 (delapanratus tujuhpuluh dua meter persegi).
    `;
    const parsedReal = parseSuratUkurOcrText(boxedYellowBlank, 84);
    assert.equal(parsedReal.nomor_su_raw, "616");
    assert.equal(parsedReal.tahun_su, "1998");
    assert.equal(parsedReal.raw_evidence.teks_nomor_su, "616/1998");
    assert.equal(parsedReal.kode_jenis_hak_huruf, "M");
    assert.equal(parsedReal.nomor_hak_raw, "01488");
    assert.equal(parsedReal.nib_terdeteksi, "02.01.16.06.00676");

    const applied = applyExtractionToForm(parsedReal, 2026);
    assert.equal(applied.rawEvidence.teksNomorSu, "616/1998");
    assert.equal(applied.fields.nomorSu, "00616");
    assert.equal(applied.fields.tahunSu, "1998");
    assert.equal(applied.fields.kodeHak, "M");
    assert.equal(applied.fields.nomorHak, "01488");
    assert.equal(applied.fields.nib, "02.01.16.06.00676");
    assert.equal(applied.fields.luasTanah, "872 m2");
    assert.equal(applied.fields.kecamatan, "Medan Selayang");
    assert.equal(applied.fields.kelurahan, "Tanjung Sari");
    assert.equal(
      buildStandardFilename(applied.fields),
      "SU.00616.1998.M.01488.pdf",
    );

    // Variant where NIB appears underneath right-side Nomor hak (no top-left 14-digit boxes)
    const nibUnderRightHak = `
      HAK MILIK
      Nomor hak : 1488
      02.01.16.06.00676
      SURAT UKUR
      616/TANJUNG SARI/1998
      Kecamatan : Medan Selayang
      Desa/Kelurahan : Tanjung Sari
    `;
    const parsedRight = parseSuratUkurOcrText(nibUnderRightHak, 85);
    const appliedRight = applyExtractionToForm(parsedRight, 2026);
    assert.equal(appliedRight.rawEvidence.teksNomorSu, "616/1998");
    assert.equal(appliedRight.fields.kodeHak, "M");
    assert.equal(appliedRight.fields.nomorHak, "01488");
    assert.equal(appliedRight.fields.nib, "02.01.16.06.00676");
    assert.equal(appliedRight.fields.kecamatan, "Medan Selayang");
    assert.equal(appliedRight.fields.kelurahan, "Tanjung Sari");

    // Handles dotted guide lines around Kecamatan / Desa/Kelurahan & filters out garbled digit fallback
    const dottedForm = `
      SURAT UKUR
      Nomor hak : ........... 1488
      610/Anguk9 3a/1995
      Kecamatan : ......... MEDAN SELAYANG .........
      Desa/Kelurahan : ...... TANJUNG SARI ......
    `;
    const parsedDotted = parseSuratUkurOcrText(dottedForm, 76);
    assert.equal(parsedDotted.kecamatan_raw, "Medan Selayang");
    assert.equal(parsedDotted.kelurahan_raw, "Tanjung Sari");
    assert.equal(parsedDotted.nomor_hak_raw, "1488");

    const garbledOnly = parseSuratUkurOcrText("SURAT UKUR\n610/Anguk9 3a/1995", 60);
    assert.equal(garbledOnly.kelurahan_raw, null);
  });

  it("builds valid CSV, OOXML XLSX, and hierarchical Kecamatan/Kelurahan ZIP backup packages without Operator column", async () => {
    const dummyPdf = new TextEncoder().encode("%PDF-1.4\n%%EOF").buffer;
    const sampleItems: SessionHistoryItem[] = [
      {
        id: "item-1",
        filename: "SU.00006.2007.M.02246.pdf",
        createdAt: 1700000000000,
        pageCount: 2,
        sizeBytes: dummyPdf.byteLength,
        nomorSu: "00006",
        tahunSu: "2007",
        kodeHak: "M",
        nomorHak: "02246",
        nib: "02.01.05.04.03043",
        luasTanah: "145 m2",
        kecamatan: "Medan Helvetia",
        kelurahan: "Helvetia Timur",
        pdfBytes: dummyPdf,
      },
      {
        id: "item-2",
        filename: "SU.00006.2007.M.02246.pdf",
        createdAt: 1700000005000,
        pageCount: 1,
        sizeBytes: dummyPdf.byteLength,
        nomorSu: "00006",
        tahunSu: "2007",
        kodeHak: "M",
        nomorHak: "02246",
        kecamatan: "Medan Helvetia",
        kelurahan: "Helvetia Timur",
        pdfBytes: dummyPdf,
      },
    ];

    const csvText = await buildReportCsvBlob(sampleItems).text();
    assert.ok(csvText.includes("SU.00006.2007.M.02246.pdf"));
    assert.ok(csvText.includes("Medan Helvetia"));
    assert.equal(csvText.includes("Operator"), false);

    const xlsxBytes = new Uint8Array(await buildReportXlsxBlob(sampleItems).arrayBuffer());
    const xlsxFiles = unzipSync(xlsxBytes);
    assert.ok("xl/workbook.xml" in xlsxFiles);
    assert.ok("xl/worksheets/sheet1.xml" in xlsxFiles);
    const sheetXml = strFromU8(xlsxFiles["xl/worksheets/sheet1.xml"]);
    assert.ok(sheetXml.includes("SU.00006.2007.M.02246.pdf"));
    assert.ok(sheetXml.includes("Helvetia Timur"));

    const { blob: zipBlob, includedPdfCount } =
      await buildStructuredBackupZipBlob(sampleItems);
    assert.equal(includedPdfCount, 2);
    const zipEntries = unzipSync(new Uint8Array(await zipBlob.arrayBuffer()));
    assert.ok(
      "Medan Helvetia/Helvetia Timur/SU.00006.2007.M.02246.pdf" in zipEntries,
    );
    assert.ok(
      "Medan Helvetia/Helvetia Timur/SU.00006.2007.M.02246_rev2.pdf" in zipEntries,
    );
    assert.ok("rekap-scan.csv" in zipEntries);
  });

  it("creates per-Kelurahan sheet tabs grouped adjacent by Kecamatan with uniform Rekap Semua styling and no Operator column", () => {
    const createAppsScriptEnv = () => {
      type SheetState = {
        name: string;
        tabColor: string | null;
        rows: unknown[][];
        metas: Array<{ key: string; value: string }>;
        bgs: string[][];
      };
      const sheets: SheetState[] = [
        { name: "Sheet1", tabColor: null, rows: [], metas: [], bgs: [] },
      ];
      let activeIdx = 0;

      const wrapSheet = (st: SheetState) => {
        const makeRange = (r0: number, c0: number, nr: number, nc: number) => ({
          getValue: () => st.rows[r0 - 1]?.[c0 - 1] ?? "",
          getValues: () =>
            Array.from({ length: nr }, (_, ri) =>
              Array.from({ length: nc }, (_, ci) => st.rows[r0 - 1 + ri]?.[c0 - 1 + ci] ?? ""),
            ),
          setValues: (vals: unknown[][]) => {
            for (let ri = 0; ri < nr; ri++) {
              while (st.rows.length < r0 + ri) st.rows.push([]);
              st.rows[r0 - 1 + ri] = [...vals[ri]];
            }
          },
          setBackgrounds: (bgs: string[][]) => {
            for (let ri = 0; ri < nr; ri++) st.bgs[r0 - 1 + ri] = [...bgs[ri]];
          },
          setBackground(hex: string) {
            for (let ri = 0; ri < nr; ri++) {
              st.bgs[r0 - 1 + ri] = Array.from({ length: nc }, () => hex);
            }
            return this;
          },
          setFontColor() { return this; },
          setFontColors() { return this; },
          setFontWeight() { return this; },
          setFontSize() { return this; },
          setHorizontalAlignment() { return this; },
          setVerticalAlignment() { return this; },
          setWrap() { return this; },
          setBorder() { return this; },
        });

        const api = {
          getName: () => st.name,
          setName: (n: string) => { st.name = n; },
          getIndex: () => sheets.indexOf(st) + 1,
          getTabColor: () => st.tabColor,
          setTabColor: (hex: string | null) => { st.tabColor = hex; },
          getLastRow: () => st.rows.length,
          getLastColumn: () =>
            st.rows.reduce((m, r) => Math.max(m, r.length), 0) || 14,
          appendRow: (row: unknown[]) => {
            st.rows.push([...row]);
          },
          deleteColumn: (colOneBased: number) => {
            for (const row of st.rows) {
              if (row.length >= colOneBased) {
                row.splice(colOneBased - 1, 1);
              }
            }
          },
          getFrozenRows: () => 1,
          setFrozenRows: () => {},
          getRange: (r0: number, c0: number, nr = 1, nc = 1) =>
            makeRange(r0, c0, nr, nc),
          addDeveloperMetadata: (key: string, value: string) => {
            st.metas.push({ key, value });
          },
          getDeveloperMetadata: () =>
            st.metas.map((m) => ({
              getKey: () => m.key,
              getValue: () => m.value,
            })),
        };
        return api;
      };

      let sheetFileCreated = false;
      const ssObj = {
        getId: () => "ss-id-1",
        getUrl: () => "https://docs.google.com/spreadsheets/d/ss-id-1",
        getSheets: () => sheets.map(wrapSheet),
        getSheetByName: (name: string) => {
          const found = sheets.find((s) => s.name === name);
          return found ? wrapSheet(found) : null;
        },
        insertSheet: (name: string, index?: number) => {
          const st: SheetState = {
            name,
            tabColor: null,
            rows: [],
            metas: [],
            bgs: [],
          };
          if (typeof index === "number") sheets.splice(index, 0, st);
          else sheets.push(st);
          return wrapSheet(st);
        },
        setActiveSheet: (sh: ReturnType<typeof wrapSheet>) => {
          activeIdx = sheets.findIndex((s) => s.name === sh.getName());
        },
        moveActiveSheet: (posOneBased: number) => {
          const [moved] = sheets.splice(activeIdx, 1);
          sheets.splice(posOneBased - 1, 0, moved);
        },
      };

      const rootFolder = {
        getFilesByName: () => ({
          hasNext: () => sheetFileCreated,
          next: () => ({ getId: () => "ss-id-1" }),
        }),
      };

      const sandbox: Record<string, unknown> = {
        Logger: { log: () => {} },
        DriveApp: {
          getFolderById: () => rootFolder,
          getFileById: () => ({ moveTo: () => {} }),
        },
        SpreadsheetApp: {
          BorderStyle: { SOLID: "SOLID" },
          openById: () => ssObj,
          create: () => {
            sheetFileCreated = true;
            return ssObj;
          },
        },
      };
      return { sandbox, sheets, rootFolder };
    };

    for (const source of [
      readFileSync(
        new URL("../../docs/google-apps-script-drive.gs", import.meta.url),
        "utf8",
      ),
      GOOGLE_APPS_SCRIPT_TEMPLATE,
    ]) {
      const { sandbox, sheets, rootFolder } = createAppsScriptEnv();
      const ctx = vm.createContext(sandbox);
      vm.runInContext(source, ctx);

      // Zero-arg calls in Apps Script Editor must succeed cleanly
      const authRes = (ctx.authorizeAndCreateSheet as () => { ok: boolean })();
      assert.equal(authRes.ok, true);
      assert.equal(sheets[0].name, "Rekap Semua");

      const noArgEnsure = (ctx.ensureRekapSheet as () => { ok: boolean })();
      assert.equal(noArgEnsure.ok, true);

      const append = ctx.appendScanRowToSheet as (
        rf: unknown,
        row: Record<string, unknown>,
      ) => { logged: boolean };

      // Out-of-order upload across Medan Helvetia (2 kelurahan), Medan Baru (Babura), Medan Sunggal (Babura clash)
      assert.equal(
        append(rootFolder, {
          fileName: "SU.00006.2007.M.02246.pdf",
          kecamatan: "Medan Helvetia",
          kelurahan: "Helvetia Timur",
          nomorSu: "00006",
          tahunSu: "2007",
        }).logged,
        true,
      );
      assert.equal(
        append(rootFolder, {
          fileName: "SU.00010.2011.M.01001.pdf",
          kecamatan: "Medan Sunggal",
          kelurahan: "Babura",
          nomorSu: "00010",
          tahunSu: "2011",
        }).logged,
        true,
      );
      assert.equal(
        append(rootFolder, {
          fileName: "SU.00002.2005.M.00555.pdf",
          kecamatan: "Medan Helvetia",
          kelurahan: "Helvetia Tengah",
          nomorSu: "00002",
          tahunSu: "2005",
        }).logged,
        true,
      );
      assert.equal(
        append(rootFolder, {
          fileName: "SU.00001.2010.M.00111.pdf",
          kecamatan: "Medan Baru",
          kelurahan: "Babura",
          nomorSu: "00001",
          tahunSu: "2010",
        }).logged,
        true,
      );

      const tabNames = sheets.map((s) => s.name);
      assert.equal(tabNames[0], "Rekap Semua");
      assert.equal(tabNames.length, 5);

      const rekapSemua = sheets[0];
      const helTengah = sheets.find((s) => s.name === "Helvetia Tengah")!;
      const helTimur = sheets.find((s) => s.name === "Helvetia Timur")!;
      const babSunggal = sheets.find((s) => s.name === "Babura")!;
      const babBaru = sheets.find((s) => s.name === "Babura (Medan Baru)")!;

      // Uniform Rekap Semua design: 14 headers, NO "Operator" column, NO tab colors, clean white rows
      const headerRow = rekapSemua.rows[0] as string[];
      assert.equal(headerRow.length, 14);
      assert.equal(headerRow.includes("Operator"), false);
      for (const sh of sheets) {
        assert.equal(sh.tabColor, null);
        assert.equal((sh.rows[0] as string[]).length, 14);
        assert.equal((sh.rows[0] as string[]).includes("Operator"), false);
        assert.equal(sh.bgs[0]?.[0]?.toUpperCase(), "#1E293B");
        assert.equal(sh.bgs[1]?.[0]?.toUpperCase(), "#FFFFFF");
      }

      assert.equal(babSunggal.rows.length, 2);
      assert.equal(babBaru.rows.length, 2);
      assert.equal(rekapSemua.rows.length, 5);

      // Tabs remain grouped adjacent by Kecamatan
      assert.equal(Math.abs(sheets.indexOf(helTengah) - sheets.indexOf(helTimur)), 1);
      assert.deepEqual(
        sheets.map((s) => s.name),
        ["Rekap Semua", "Babura (Medan Baru)", "Helvetia Tengah", "Helvetia Timur", "Babura"],
      );
    }
  });
});

describe("PDF Landscape Orientation & OCR Coordinate Layout", () => {
  it("rotates portrait pages 90 degrees into landscape dimensions by default", async () => {
    const { resolvePageRotationForOrientation, computePdfPageMetrics } =
      await import("./pdf-layout.ts");

    assert.equal(resolvePageRotationForOrientation(768, 1024, "landscape-ccw"), -90);
    assert.equal(resolvePageRotationForOrientation(768, 1024, "landscape-cw"), 90);
    assert.equal(resolvePageRotationForOrientation(768, 1024, "auto"), 0);
    assert.equal(resolvePageRotationForOrientation(1200, 800, "landscape-ccw"), 0);
    assert.equal(resolvePageRotationForOrientation(1200, 800, "landscape-cw"), 0);

    const portraitToLandscapeCcw = computePdfPageMetrics(
      768,
      1024,
      2800,
      "landscape-ccw",
    );
    assert.equal(portraitToLandscapeCcw.rotationDeg, -90);
    assert.equal(portraitToLandscapeCcw.outW > portraitToLandscapeCcw.outH, true);
    assert.equal(portraitToLandscapeCcw.outW, 1024);
    assert.equal(portraitToLandscapeCcw.outH, 768);
    assert.equal(
      portraitToLandscapeCcw.pageWidth > portraitToLandscapeCcw.pageHeight,
      true,
    );
    assert.equal(Math.round(portraitToLandscapeCcw.pageWidth), 842);

    const portraitToLandscapeCw = computePdfPageMetrics(
      768,
      1024,
      2800,
      "landscape-cw",
    );
    assert.equal(portraitToLandscapeCw.rotationDeg, 90);
    assert.equal(portraitToLandscapeCw.outW > portraitToLandscapeCw.outH, true);
    assert.equal(
      portraitToLandscapeCw.pageWidth > portraitToLandscapeCw.pageHeight,
      true,
    );

    const autoPortrait = computePdfPageMetrics(768, 1024, 2800, "auto");
    assert.equal(autoPortrait.rotationDeg, 0);
    assert.equal(autoPortrait.outH > autoPortrait.outW, true);
    assert.equal(autoPortrait.pageHeight > autoPortrait.pageWidth, true);
  });

  it("transforms normalized OCR word coordinates accurately when rotating portrait to landscape", async () => {
    const { computeOcrWordPdfPlacement } = await import("./pdf-layout.ts");
    const sampleWord = {
      text: "SURAT",
      x0: 0.2,
      y0: 0.1,
      x1: 0.4,
      y1: 0.15,
    };

    const placementZero = computeOcrWordPdfPlacement(sampleWord, 842, 600, 0);
    assert.equal(placementZero.rotateDeg, 0);
    assert.ok(Math.abs(placementZero.x - 0.2 * 842) < 0.01);
    assert.ok(Math.abs(placementZero.y - (1 - 0.15) * 600) < 0.01);

    const placementCcw = computeOcrWordPdfPlacement(sampleWord, 842, 600, -90);
    assert.equal(placementCcw.rotateDeg, 90);
    assert.ok(Math.abs(placementCcw.x - 0.15 * 842) < 0.01);
    assert.ok(Math.abs(placementCcw.y - 0.2 * 600) < 0.01);

    const placementCw = computeOcrWordPdfPlacement(sampleWord, 842, 600, 90);
    assert.equal(placementCw.rotateDeg, -90);
    assert.ok(Math.abs(placementCw.x - (1 - 0.15) * 842) < 0.01);
    assert.ok(Math.abs(placementCw.y - (1 - 0.2) * 600) < 0.01);
  });
});

describe("Confidence Calibration, 2-Panel Daftar Isian 207 OCR, and Overhead Rectification", () => {
  it("downgrades overconfident 99% LLM guesses on distractor evidence, overwrite ambiguity, or missing corroboration", () => {
    const overconfidentOverwritten: AiExtractionResult = {
      is_halaman_data_su: true,
      nomor_su_raw: "671",
      tahun_su: "2000",
      kode_jenis_hak_angka: "1",
      kode_jenis_hak_huruf: "M",
      nomor_hak_raw: "02098",
      kecamatan_raw: "Medan Baru",
      kelurahan_raw: "5 Tamu",
      nib_terdeteksi: "02374",
      raw_evidence: {
        teks_nomor_su: "Daftar Isian 302 tgl. 15-05-2000 No. 671/2000",
        teks_nomor_hak: "02.01.10.02.1.02095",
        teks_lokasi: "Kecamatan MEDAN BARU",
      },
      confidence: {
        nomor_su: 0.99,
        tahun_su: 0.99,
        jenis_hak: 0.99,
        nomor_hak: 0.99,
        kecamatan: 0.99,
        kelurahan: 0.99,
      },
      catatan_peringatan: "Digit ke-14 Nomor Hak (5 tertimpa 8) agak meragukan.",
    };

    const form = applyExtractionToForm(overconfidentOverwritten, 2026);
    assert.ok((form.confidences.nomorSu.score ?? 1) <= 0.65);
    assert.notEqual(form.confidences.nomorSu.level, "high");
    assert.ok((form.confidences.nomorHak.score ?? 1) <= 0.72);
    assert.notEqual(form.confidences.nomorHak.level, "high");
    // Digit-garbled "5 Tamu" is rejected cleanly instead of leaking into folder structure
    assert.equal(form.fields.kelurahan, "");
    assert.equal(form.confidences.kelurahan.level, "low");
    assert.ok(form.warnings.some((w) => w.includes("distraktor") || w.includes("Daftar Isian")));
  });

  it("extracts real 2-panel Daftar Isian 207 blangko cleanly and rejects Daftar Isian 302 distractors & digit garbage", () => {
    const realSpreadText = `
      Hal lain - lain : Tanah Negara
      Daftar Isian 302 tgl. 15 - 05 - 2000 No. 671/2000
      AM 750746                         DAFTAR ISIAN 207
      02 · 01 · 10 · 02 · 1 · 02095     NIB : 02374
                  SURAT UKUR
                  71/Tanjung Sari/2000
      Nomor : .............. / 19.......
      SEBIDANG TANAH TERLETAK DALAM
      Propinsi : SUMATERA UTARA
      Kabupaten / Kotamadya : MEDAN
      Kecamatan : MEDAN SELAYANG
      Desa / Kelurahan : 5 Tamu
      Telah Dialihmediakan 01/12/2023 CV. BERKAT CAHAYA ABADI
      Luas : 138.- m2 ( seratus tigapuluh delapan meter persegi )
    `;

    const parsed = parseSuratUkurOcrText(realSpreadText, 76);
    const form = applyExtractionToForm(parsed, 2026);

    assert.equal(form.isWrongPageSlot, false);
    assert.equal(form.fields.nomorSu, "00071");
    assert.equal(form.fields.tahunSu, "2000");
    assert.equal(form.fields.kodeHak, "M");
    assert.equal(form.fields.nomorHak, "02095");
    assert.equal(form.fields.kecamatan, "Medan Selayang");
    assert.equal(form.fields.kelurahan, "Tanjung Sari");
    assert.equal(form.fields.nib, "02374");
    assert.equal(form.fields.luasTanah, "138 m2");
    assert.equal(buildStandardFilename(form.fields), "SU.00071.2000.M.02095.pdf");

    // Rejects digit-polluted Kecamatan noise like "0 Io Oi" and recovers "MEMAN BELAYANG" -> "Medan Selayang"
    const noiseKecOcr = parseSuratUkurOcrText(
      `SURAT UKUR\n0 . MEMAN BELAYANG\njae Kecamatan 0 io oi Ma ea\nDesa/Kelurahan Ahan\nNomor: 71/Tanjung Sari/2000`,
      68,
    );
    assert.equal(noiseKecOcr.kecamatan_raw, "Medan Selayang");
    assert.equal(noiseKecOcr.kelurahan_raw, "Tanjung Sari");

    // Reconciles misread Kecamatan ("Medan Belawan") when Kelurahan ("Tanjung Sari") & 02.01.10.02 disagree
    const mismatchedRegionAi: AiExtractionResult = {
      is_halaman_data_su: true,
      nomor_su_raw: "71",
      tahun_su: "2000",
      kode_jenis_hak_angka: "1",
      kode_jenis_hak_huruf: "M",
      nomor_hak_raw: "02095",
      kecamatan_raw: "Medan Belawan",
      kelurahan_raw: "Tanjung Sari",
      nib_terdeteksi: "02374",
      raw_evidence: {
        teks_nomor_su: "71/2000",
        teks_nomor_hak: "02.01.10.02.1.02095",
        teks_lokasi: "Kecamatan MEDAN BELAWAN",
      },
      confidence: {
        nomor_su: 0.99,
        tahun_su: 0.99,
        jenis_hak: 0.99,
        nomor_hak: 0.99,
        kecamatan: 0.99,
        kelurahan: 0.99,
      },
      catatan_peringatan: null,
    };
    const reconciled = applyExtractionToForm(mismatchedRegionAi, 2026);
    assert.equal(reconciled.fields.kecamatan, "Medan Selayang");
    assert.equal(reconciled.confidences.kecamatan.level, "medium");
    assert.ok(reconciled.warnings.some((w) => w.includes("Medan Selayang")));

    // Empty secondary pass reporting fake 95% confidence must NEVER inflate merged OCR confidence
    const passWithData = parseSuratUkurOcrText("SURAT UKUR\nKecamatan : Medan Selayang", 55);
    const emptyPassFakeHigh = parseSuratUkurOcrText("", 95);
    const mergedSafe = mergeMultiPassOcrResults(
      { result: passWithData, meanConfidence: 55 },
      { result: emptyPassFakeHigh, meanConfidence: 95 },
    );
    assert.equal(mergedSafe.meanConfidence, 55);
  });

  it("recovers overhead orthographic aspect ratio for tilted camera views and trims thin blue edges with edgeMidpoints", async () => {
    const { estimateOrthographicOutputSize } = await import("./auto-crop.ts");

    // Simulate a flat 400x280 landscape rectangle tilted ~40 deg backward from camera
    const tiltedCorners = [
      { x: 260, y: 170 },
      { x: 540, y: 170 },
      { x: 640, y: 310 },
      { x: 160, y: 310 },
    ] as const;
    const ortho = estimateOrthographicOutputSize(tiltedCorners, 800, 500);
    // Perspective foreshortening compressed apparent height (~140px); orthographic recovery expands height
    assert.ok(ortho.estH > 180, `Expected un-foreshortened height > 180, got ${ortho.estH}`);
    assert.ok(ortho.estW >= ortho.estH);

    // Flat parallel rectangle preserves base dimensions untouched
    const flatCorners = [
      { x: 100, y: 100 },
      { x: 500, y: 100 },
      { x: 500, y: 380 },
      { x: 100, y: 380 },
    ] as const;
    const flatOrtho = estimateOrthographicOutputSize(flatCorners, 600, 480);
    assert.equal(Math.round(flatOrtho.estW), 400);
    assert.equal(Math.round(flatOrtho.estH), 280);

    // Thin blue edge strip (~1.5% on right) + bowed bottom fold must NOT snap right edge to 1.0
    const w = 160;
    const h = 120;
    const rgba = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const idx = (y * w + x) * 4;
        const nx = x / (w - 1);
        const ny = y / (h - 1);
        const topEdge = 0.08 + 0.015 * Math.sin(Math.PI * nx);
        const botEdge = 0.93 - 0.02 * Math.sin(Math.PI * nx);
        const inside = nx >= 0.04 && nx <= 0.98 && ny >= topEdge && ny <= botEdge;
        if (inside) {
          rgba[idx] = 205;
          rgba[idx + 1] = 212;
          rgba[idx + 2] = 165;
        } else {
          // Bright blue plastic tray border
          rgba[idx] = 24;
          rgba[idx + 1] = 135;
          rgba[idx + 2] = 220;
        }
        rgba[idx + 3] = 255;
      }
    }
    const cropRes = detectPaperCornersFromRgba(rgba, w, h);
    assert.equal(cropRes.detected, true);
    assert.ok(cropRes.corners[1].x < 0.992, `Right-top x should stay inside paper, got ${cropRes.corners[1].x}`);
    assert.ok(cropRes.corners[2].x < 0.992, `Right-bot x should stay inside paper, got ${cropRes.corners[2].x}`);
    assert.ok(cropRes.edgeMidpoints, "Expected curved edgeMidpoints on bowed booklet edges");
  });

  it("handles exact Sungai/Sunggal district disambiguation, Kantah cross-check without kelurahan, whole-digit corroboration, kodeHak memory, and sheet overwrite upsert", () => {
    // 1. Exact "Sunggal" must beat "Medan Sunggal" shorthand while "Helvetia" still maps to "Medan Helvetia"
    const exactSunggal = matchWilayahKecamatan("Sunggal");
    assert.equal(exactSunggal.matched, "Sunggal");
    assert.equal(exactSunggal.corrected, false);
    assert.equal(exactSunggal.similarity, 1);

    const shorthandHelvetia = matchWilayahKecamatan("Helvetia");
    assert.equal(shorthandHelvetia.matched, "Medan Helvetia");
    assert.equal(shorthandHelvetia.corrected, true);

    // 2. Kantah code mismatch even when Kelurahan is blank must flag mismatch, not match
    const emptyKelMismatch = validateHakRegionCrossCheck({
      rawNomorHak: "02.01.10.02.1.01488",
      kecamatan: "Medan Johor",
      kelurahan: "",
    });
    assert.equal(emptyKelMismatch.status, "mismatch");

    // 3. Partial digit substring ("1" in "00012/2009") must NOT falsely corroborate confidence
    const partialSu: AiExtractionResult = {
      is_halaman_data_su: true,
      nomor_su_raw: "1",
      tahun_su: "2009",
      kode_jenis_hak_angka: "1",
      kode_jenis_hak_huruf: "M",
      nomor_hak_raw: "00015",
      kecamatan_raw: "Medan Baru",
      kelurahan_raw: "Babura",
      nib_terdeteksi: null,
      raw_evidence: {
        teks_nomor_su: "00012/2009",
        teks_nomor_hak: "02.01.04.01.1.00015",
        teks_lokasi: "Kecamatan Medan Baru",
      },
      confidence: {
        nomor_su: 0.99,
        tahun_su: 0.99,
        jenis_hak: 0.99,
        nomor_hak: 0.99,
        kecamatan: 0.99,
        kelurahan: 0.99,
      },
      catatan_peringatan: null,
    };
    const partialRes = applyExtractionToForm(partialSu, 2026);
    assert.notEqual(partialRes.confidences.nomorSu.level, "high");

    // 4. applyCorrectionMemoryToFields applies learned kodeHak rules as well as kecamatan/kelurahan
    const memApplied = applyCorrectionMemoryToFields(
      partialRes.fields,
      { teksLokasi: "Kecamatan Medan Baru", teksNomorHak: "02.01.04.01.1.00015" },
      {
        rules: [
          {
            id: "kodeHak::m",
            field: "kodeHak",
            fromRaw: "M",
            toValue: "B",
            hits: 2,
            updatedAt: Date.now(),
          },
        ],
        wilayahCodes: [],
      },
    );
    assert.equal(memApplied.fields.kodeHak, "B");
    assert.ok(memApplied.appliedNotes.some((n) => n.includes("Jenis Hak")));
  });

  it("updates existing spreadsheet rows on overwrite and adopts unowned empty kelurahan tabs cleanly", () => {
    for (const source of [
      readFileSync(
        new URL("../../docs/google-apps-script-drive.gs", import.meta.url),
        "utf8",
      ),
      GOOGLE_APPS_SCRIPT_TEMPLATE,
    ]) {
      type SheetState = {
        name: string;
        tabColor: string | null;
        rows: unknown[][];
        metas: Array<{ key: string; value: string }>;
        bgs: string[][];
      };
      const sheets: SheetState[] = [
        { name: "Sheet1", tabColor: null, rows: [], metas: [], bgs: [] },
      ];
      let sheetFileCreated = false;
      const wrapSheet = (st: SheetState) => ({
        getName: () => st.name,
        setName: (n: string) => {
          st.name = n;
        },
        getIndex: () => sheets.indexOf(st) + 1,
        setTabColor: (hex: string | null) => {
          st.tabColor = hex;
        },
        getLastRow: () => st.rows.length,
        getLastColumn: () => st.rows.reduce((m, r) => Math.max(m, r.length), 0) || 14,
        appendRow: (row: unknown[]) => {
          st.rows.push([...row]);
        },
        getFrozenRows: () => 1,
        setFrozenRows: () => {},
        getRange: (r0: number, c0: number, nr = 1, nc = 1) => ({
          getValue: () => st.rows[r0 - 1]?.[c0 - 1] ?? "",
          getValues: () =>
            Array.from({ length: nr }, (_, ri) =>
              Array.from({ length: nc }, (_, ci) => st.rows[r0 - 1 + ri]?.[c0 - 1 + ci] ?? ""),
            ),
          setValues: (vals: unknown[][]) => {
            for (let ri = 0; ri < nr; ri++) {
              while (st.rows.length < r0 + ri) st.rows.push([]);
              st.rows[r0 - 1 + ri] = [...vals[ri]];
            }
          },
          setBackgrounds: (bgs: string[][]) => {
            for (let ri = 0; ri < nr; ri++) st.bgs[r0 - 1 + ri] = [...bgs[ri]];
          },
          setBackground(hex: string) {
            for (let ri = 0; ri < nr; ri++) {
              st.bgs[r0 - 1 + ri] = Array.from({ length: nc }, () => hex);
            }
            return this;
          },
          setFontColor() { return this; },
          setFontColors() { return this; },
          setFontWeight() { return this; },
          setFontSize() { return this; },
          setHorizontalAlignment() { return this; },
          setVerticalAlignment() { return this; },
          setWrap() { return this; },
          setBorder() { return this; },
        }),
        addDeveloperMetadata: (key: string, value: string) => {
          st.metas.push({ key, value });
        },
        getDeveloperMetadata: () =>
          st.metas.map((m) => ({ getKey: () => m.key, getValue: () => m.value })),
      });

      let activeIdx = 0;
      const ssObj = {
        getId: () => "ss-id-2",
        getUrl: () => "https://docs.google.com/spreadsheets/d/ss-id-2",
        getSheets: () => sheets.map(wrapSheet),
        getSheetByName: (name: string) => {
          const found = sheets.find((s) => s.name === name);
          return found ? wrapSheet(found) : null;
        },
        insertSheet: (name: string, index?: number) => {
          const st: SheetState = { name, tabColor: null, rows: [], metas: [], bgs: [] };
          if (typeof index === "number") sheets.splice(index, 0, st);
          else sheets.push(st);
          return wrapSheet(st);
        },
        setActiveSheet: (sh: { getName: () => string }) => {
          activeIdx = sheets.findIndex((s) => s.name === sh.getName());
        },
        moveActiveSheet: (posOneBased: number) => {
          const [moved] = sheets.splice(activeIdx, 1);
          sheets.splice(posOneBased - 1, 0, moved);
        },
      };
      const rootFolder = {
        getFilesByName: () => ({
          hasNext: () => sheetFileCreated,
          next: () => ({ getId: () => "ss-id-2" }),
        }),
      };
      const ctx = vm.createContext({
        Logger: { log: () => {} },
        DriveApp: {
          getFolderById: () => rootFolder,
          getFileById: () => ({ moveTo: () => {} }),
        },
        SpreadsheetApp: {
          openById: () => ssObj,
          create: () => {
            sheetFileCreated = true;
            return ssObj;
          },
        },
      });
      vm.runInContext(source, ctx);

      const append = ctx.appendScanRowToSheet as (
        rf: unknown,
        row: Record<string, unknown>,
      ) => { logged: boolean };

      // Pre-create an empty header-only Kelurahan tab with NO metadata
      ssObj.insertSheet("Sei Sikambing B");
      const emptyTab = sheets.find((s) => s.name === "Sei Sikambing B")!;
      emptyTab.rows.push([
        "No", "Waktu Upload", "Nama File PDF", "Nomor SU", "Tahun SU",
        "Kode Hak", "Nomor Hak", "NIB", "Luas Tanah", "Kecamatan",
        "Kelurahan", "Halaman", "Link PDF Drive", "Folder Drive",
      ]);

      // First upload adopts the empty tab rather than creating "Sei Sikambing B (Medan Sunggal)"
      assert.equal(
        append(rootFolder, {
          fileName: "SU.00010.2011.M.01001.pdf",
          fileUrl: "https://drive.google.com/file/d/v1/view",
          kecamatan: "Medan Sunggal",
          kelurahan: "Sei Sikambing B",
          nomorSu: "00010",
          tahunSu: "2011",
        }).logged,
        true,
      );
      assert.equal(
        sheets.some((s) => s.name === "Sei Sikambing B (Medan Sunggal)"),
        false,
      );
      assert.equal(emptyTab.rows.length, 2);

      // Overwrite upload updates the matching row in place rather than appending a duplicate row
      assert.equal(
        append(rootFolder, {
          fileName: "SU.00010.2011.M.01001.pdf",
          fileUrl: "https://drive.google.com/file/d/v2/view",
          overwritten: true,
          oldFileUrls: ["https://drive.google.com/file/d/v1/view"],
          kecamatan: "Medan Sunggal",
          kelurahan: "Sei Sikambing B",
          nomorSu: "00010",
          tahunSu: "2011",
        }).logged,
        true,
      );
      assert.equal(emptyTab.rows.length, 2);
      assert.equal(emptyTab.rows[1][12], "https://drive.google.com/file/d/v2/view");
      const rekapSemua = sheets.find((s) => s.name === "Rekap Semua")!;
      assert.equal(rekapSemua.rows.length, 2);
      assert.equal(rekapSemua.rows[1][12], "https://drive.google.com/file/d/v2/view");
    }
  });

  it("deepens local OCR recovery (split-line stamp Hak, boxed d->0 repair, slash-garble SU, cross-inferred Kecamatan, and multi-pass consensus)", () => {
    // 1. Split-line HAK MILIK above Nomor hak, boxed 'd'->'0' repair, slash-garble SU, and missing Kecamatan inferred from Tanjung Sari + 02.01.10.02
    const trickyText = `
      02.01.1d.02.1.01488
      HAK MILIK
      Nomor hak : 1488
      SURAT UKUR
      616 I TANJUNG SARI | 1998
      Telah Dialihmediakan 07/12/2023 100/SP-UP/2023
      Desa / Kelurahan : TANJUNG SARI
      Luas : 872.- m2
    `;
    const parsed = parseSuratUkurOcrText(trickyText, 78);
    assert.equal(parsed.nomor_su_raw, "616");
    assert.equal(parsed.tahun_su, "1998");
    assert.equal(parsed.kode_jenis_hak_huruf, "M");
    assert.equal(parsed.nomor_hak_raw, "01488");
    assert.equal(parsed.kelurahan_raw, "Tanjung Sari");
    assert.equal(parsed.kecamatan_raw, "Medan Selayang");

    // 2. Consensus ensemble across 4 anatomical ROI passes rejects 1 noisy hallucination
    const p1 = parseSuratUkurOcrText("SURAT UKUR\nNomor: 71/Tanjung Sari/2000\nKecamatan: Medan Johor", 72);
    const p2 = parseSuratUkurOcrText("SURAT UKUR\n02.01.10.02.1.02095\nNIB : 02374", 75);
    const p3 = parseSuratUkurOcrText("SURAT UKUR\nNomor: 71/Tanjung Sari/2000\nKecamatan: Medan Selayang\nDesa/Kelurahan: Tanjung Sari", 81);
    const p4 = parseSuratUkurOcrText("02.01.10.02.1.02095\nKecamatan: Medan Selayang\nNomor: 71/Tanjung Sari/2000", 80);

    const ensemble = ensembleMultiPassOcrResults([
      { result: p1, meanConfidence: 72 },
      { result: p2, meanConfidence: 75 },
      { result: p3, meanConfidence: 81 },
      { result: p4, meanConfidence: 80 },
    ]);
    assert.equal(ensemble.extraction.nomor_su_raw, "71");
    assert.equal(ensemble.extraction.tahun_su, "2000");
    assert.equal(ensemble.extraction.nomor_hak_raw, "02095");
    assert.equal(ensemble.extraction.nib_terdeteksi, "02374");
    assert.equal(ensemble.extraction.kecamatan_raw, "Medan Selayang");
    assert.equal(ensemble.extraction.kelurahan_raw, "Tanjung Sari");

    // 3. Half-line drifted wilayah (Kotamadya row holding Medan Selayang, Kecamatan row holding Tanj Sari),
    //    split-label noise rejection ("Kec. anuaian"), dot-noise NIB ("00.10.10.91.00700") rejection,
    //    and Indonesian written-out ("terbilang") area fallback.
    const driftedRealOcr = `
      SURAT UKUR
      Nomor hak : 1488
      kebupatean/ Kotamadya : MEDAN. SELAKANGu...
      Kecamatan : ... TANJ SARI.
      Luas : B7Ze- G4 (delapanratus tujuhpuluh dua meter persegi)
      00raner0.eern0ae0 0010109100 700
    `;
    const driftedParsed = parseSuratUkurOcrText(driftedRealOcr, 72);
    assert.equal(driftedParsed.kecamatan_raw, "Medan Selayang");
    assert.equal(driftedParsed.kelurahan_raw, "Tanjung Sari");
    assert.equal(driftedParsed.luas_tanah, "872 m2");
    assert.equal(driftedParsed.nib_terdeteksi, null);

    const anuaianNoise = parseSuratUkurOcrText("Kec. anuaian\nLuas : seratus tigapuluh delapan meter persegi", 60);
    assert.equal(anuaianNoise.kecamatan_raw, null);
    assert.equal(anuaianNoise.luas_tanah, "138 m2");

    // 4. Verify custom SVG browser icon exists & is valid vector SVG
    const iconSvg = readFileSync(new URL("../app/icon.svg", import.meta.url), "utf8");
    assert.ok(iconSvg.includes("<svg") && iconSvg.includes("</svg>"));
  });
});
