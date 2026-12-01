import {
  MIN_VALID_SU_YEAR,
  mapHakCode,
  normalizeKecamatanName,
  normalizeKelurahanName,
  parseNomorHakEvidence,
} from "./su-formatter.ts";
import {
  findKecamatanByKelurahanAndCode,
  getKecamatanOptions,
  getKelurahanOptions,
  matchWilayahKecamatan,
  matchWilayahKelurahan,
} from "./wilayah-dict.ts";
import type { AiExtractionResult, StandardHakCode } from "./su-types.ts";

const NOISE_SU_LINE_RE =
  /\b(d\.?\s*i\.?\s*30\d|daftar\s+isian(?:\s*\d+)?|30[27]\s*(?:tgl|\.|no)|207\b|hal\s+lain|peta\s+bidang|gambar\s+ukur|n\.?\s*i\.?\s*p\.?|nrp|skala|luas\s+tanah|tanggal|tgl\.?|ditanda|kepala\s+(?:kantor|seksi)|kutipan|terdaftar|penunjuk|lembaran|berlaku|telah\s+dialihmediakan|dialihmediakan|berkat\s+cahaya|tangg\.?\s*up|sp[\-\.]up|lembar\s*:|nomor\s+pendaftaran|kotak\s*:|pemisahan|penggabungan|dikeluarkan)\b/i;

const KECAMATAN_LABEL_RE =
  /(?:kec[ae](?:m|rn)[ae][tl][ae][nm]|ketj[ae](?:m|rn)[ae][tl][ae][nm]|(?:k[eo]c|ketj)\.?(?![a-z]))\s*[:.\-]?\s*(.+)$/i;

const KELURAHAN_LABEL_RE =
  /(?:des[ae]\s*\/\s*kel(?:urahan)?|kel[uw]r[ae][hb][ae][nm]\s*\/\s*des[ae]|kel[uw]r[ae][hb][ae][nm]|ke[il][uw]r[ae][hb][ae][nm]|d[eo]s[ae](?![a-z])|kampung|gampong|nagari|(?:k[eo]l|ds|kp)\.?(?![a-z]))\s*[:.\-]?\s*(.+)$/i;

const NIP_18_RE = /\b(?:19|20)\d{6}[\s.\-]?\d{6}[\s.\-]?\d[\s.\-]?\d{3}\b/g;

function repairNumericToken(raw: string): string {
  return raw
    .replace(/[OoQD]/g, "0")
    .replace(/[Il|!\]]/g, "1")
    .replace(/Z/g, "2")
    .replace(/[S$§]/g, "5")
    .replace(/G/g, "6")
    .replace(/B/g, "8")
    .replace(/\D/g, "");
}

/**
 * Repairs OCR digit glyphs inside BPN 13/14-digit grid boxes without turning
 * vertical box walls ('|', '[', ']', '/') into spurious '1' digits.
 */
function repairBoxDigitToken(raw: string): string {
  const digitCount = (raw.match(/\d/g) || []).length;
  let cleaned = raw
    .replace(/[OoQD]/g, "0")
    .replace(/[Il!]/g, "1")
    .replace(/Z/g, "2")
    .replace(/[S$§]/g, "5")
    .replace(/G/g, "6")
    .replace(/B/g, "8");
  if (digitCount >= 6) {
    cleaned = cleaned.replace(/d/g, "0").replace(/[qg]/g, "9");
  }
  return cleaned.replace(/\D/g, "");
}

function formatGroupedBpnDigits(digits: string): string {
  if (digits.length === 14) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4, 6)}.${digits.slice(6, 8)}.${digits[8]}.${digits.slice(9, 14)}`;
  }
  if (digits.length === 13) {
    return `${digits.slice(0, 2)}.${digits.slice(2, 4)}.${digits.slice(4, 6)}.${digits.slice(6, 8)}.${digits.slice(8, 13)}`;
  }
  return digits;
}

function parseSuYearToken(rawTok: string, allowTwoDigitLegacy: boolean): string | null {
  const digits = repairNumericToken(rawTok);
  const maxYear = new Date().getFullYear() + 1;
  if (digits.length === 4) {
    const num = Number(digits);
    if (num >= MIN_VALID_SU_YEAR && num <= maxYear) {
      return digits;
    }
    return null;
  }
  if (allowTwoDigitLegacy && digits.length === 2) {
    const yy = Number(digits);
    if (yy >= 60 && yy <= 99) {
      return `19${digits}`;
    }
  }
  return null;
}

function cleanRegionSegment(rawSegment: string): string {
  const withoutLeadingPunct = rawSegment.replace(/^[\s:.\-_·•,/]+/, "");
  return withoutLeadingPunct
    .split(
      /\s*(?:\||,|;|\/|\s{3,}|\bkec[ae]m|\bketj|\bkec\.|\bkel[uw]r|\bkel\.|\bdesa\b|\bds\.|\bkabupaten\b|\bkotamadya\b|\bkota\b|\bpropinsi\b|\bprovinsi\b|\bluas\b|\brt\.?\b|\brw\.?\b)/i,
    )[0]
    .replace(/^[\s:.\-_·•,]+/, "")
    .replace(/[\s:.\-_·•,0-9]+$/, "")
    .trim();
}

function extractKecamatanFromText(rawText: string): {
  kecamatan: string | null;
  evidence: string | null;
} {
  const lines = rawText.split(/\r?\n/);
  let weakCandidate: { kecamatan: string; evidence: string } | null = null;

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    // Never confuse Kota / Kotamadya / Kabupaten / Propinsi with Kecamatan
    if (/^\s*(?:kota(?:madya)?|kabupaten|propinsi|provinsi)\b/i.test(line) && !/kec|ketj/i.test(line)) {
      continue;
    }

    const match = line.match(KECAMATAN_LABEL_RE);
    if (!match) continue;

    const segment = cleanRegionSegment(match[1]);
    if (!segment || segment.length < 3 || /^\d+$/.test(segment)) continue;
    // Ignore split-label tail artifacts when OCR breaks "Kecamatan" into "Kec amatan" / "Kec anuatan" / "Kec anuaian"
    if (/^(?:a[mnr]?[au][il1t]?[aeo]?[mn]|a?matan|anu[aei]{1,3}n|matan)$/i.test(segment)) continue;
    const normalized = normalizeKecamatanName(segment);
    if (!normalized) continue;

    const dict = matchWilayahKecamatan(normalized);
    if (dict.matched && dict.similarity >= 0.8) {
      return {
        kecamatan: dict.matched,
        evidence: line.slice(0, 100),
      };
    }
    // Reject digit-polluted watermark noise like "0 Io Oi" unless dictionary-verified
    if (/\d/.test(normalized) || normalized.length < 5) {
      continue;
    }
    if (!weakCandidate) {
      weakCandidate = { kecamatan: normalized, evidence: line.slice(0, 100) };
    }
  }

  // Fallback dictionary line + sliding-window scan (handles typist half-line drift onto Kotamadya row)
  const knownKec = getKecamatanOptions();
  let bestSlide: { kecamatan: string; evidence: string; sim: number } | null = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (
      !line ||
      NOISE_SU_LINE_RE.test(line) ||
      /^\s*(?:propinsi|provinsi|surat\s+ukur|kelurahan|desa)\b/i.test(line)
    ) {
      continue;
    }
    const clean = cleanRegionSegment(line.replace(/^[^A-Za-z]+/, ""));
    const words = line
      .replace(/[^A-Za-z\s]/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 2);
    if (clean && clean.length >= 6) {
      for (const k of knownKec) {
        if (line.toLowerCase().includes(k.toLowerCase())) {
          return { kecamatan: k, evidence: line.slice(0, 100) };
        }
      }
      const fuzzy = matchWilayahKecamatan(clean);
      if (fuzzy.matched && fuzzy.similarity >= 0.82) {
        return { kecamatan: fuzzy.matched, evidence: line.slice(0, 100) };
      }
    }
    for (let wi = 0; wi < words.length; wi++) {
      for (const len of [2, 3, 1]) {
        if (wi + len > words.length) continue;
        const phrase = words.slice(wi, wi + len).join(" ");
        if (phrase.length < 7 || /^(?:kota|kotamadya|kabupaten|propinsi)\b/i.test(phrase)) {
          continue;
        }
        const m = matchWilayahKecamatan(normalizeKecamatanName(phrase));
        if (m.matched && m.similarity >= 0.8 && (!bestSlide || m.similarity > bestSlide.sim)) {
          bestSlide = {
            kecamatan: m.matched,
            evidence: phrase,
            sim: m.similarity,
          };
        }
      }
    }
  }
  if (bestSlide) {
    return { kecamatan: bestSlide.kecamatan, evidence: bestSlide.evidence };
  }
  return weakCandidate ?? { kecamatan: null, evidence: null };
}

function extractKelurahanFromText(
  rawText: string,
  suMiddleKelurahan: string | null,
  matchedKecamatan?: string | null,
): string | null {
  const lines = rawText.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    const match = line.match(KELURAHAN_LABEL_RE);
    if (!match) continue;

    const segment = cleanRegionSegment(match[1]);
    if (!segment || segment.length < 3 || /^\d+$/.test(segment)) continue;
    const normalized = normalizeKelurahanName(segment);
    if (!normalized) continue;

    const dictMatch = matchWilayahKelurahan(normalized, matchedKecamatan ?? undefined);
    if (dictMatch.matched && dictMatch.similarity >= 0.8) {
      return dictMatch.matched;
    }
    // Reject digit-polluted watermark noise ("5 Tamu") and tiny junk fragments ("Ahan") unless dictionary-confirmed
    if (/\d/.test(normalized) || normalized.length < 5) {
      continue;
    }
    // Reject tiny fragment junk when SU middle segment gives a verified dictionary kelurahan
    if (normalized.length < 5 && suMiddleKelurahan) {
      const suDict = matchWilayahKelurahan(
        normalizeKelurahanName(suMiddleKelurahan),
        matchedKecamatan ?? undefined,
      );
      if (suDict.matched && suDict.similarity >= 0.8) {
        return suDict.matched;
      }
    }
    return normalized;
  }

  if (suMiddleKelurahan) {
    const fallback = normalizeKelurahanName(suMiddleKelurahan);
    if (fallback) {
      const dictMatch = matchWilayahKelurahan(fallback, matchedKecamatan ?? undefined);
      if (dictMatch.matched && dictMatch.similarity >= 0.78) {
        return dictMatch.matched;
      }
      if (!/\d/.test(fallback)) {
        return fallback;
      }
    }
  }

  // Expand common Indonesian kelurahan shorthand prefixes (Tj./Tanj -> Tanjung, Kp. -> Kampung, Sei -> Sungai)
  const expandKelShorthand = (phrase: string): string =>
    phrase
      .replace(/^(?:tanj|tj)\.?(?=\s)/i, "Tanjung")
      .replace(/^kp\.?(?=\s)/i, "Kampung")
      .replace(/^sei\.?(?=\s)/i, "Sungai")
      .replace(/^pd\.?(?=\s)/i, "Padang");

  // Fallback dictionary line + sliding-window n-gram scan (handles typist half-line drift onto Kecamatan row)
  const kelPool = getKelurahanOptions(matchedKecamatan ?? undefined);
  let bestSlideKel: { kelurahan: string; sim: number } | null = null;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (
      !line ||
      NOISE_SU_LINE_RE.test(line) ||
      /\b(?:propinsi|provinsi|kotamadya|surat\s+ukur|daftar\s+isian)\b/i.test(line)
    ) {
      continue;
    }
    for (const kel of kelPool) {
      if (kel.length >= 6 && new RegExp(`\\b${kel.replace(/\s+/g, "\\s+")}\\b`, "i").test(line)) {
        return kel;
      }
    }
    const words = line
      .replace(/[^A-Za-z\s]/g, " ")
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 2);
    for (let wi = 0; wi < words.length; wi++) {
      for (const len of [2, 3, 1]) {
        if (wi + len > words.length) continue;
        const rawPhrase = words.slice(wi, wi + len).join(" ");
        if (rawPhrase.length < 6) continue;
        const expanded = normalizeKelurahanName(expandKelShorthand(rawPhrase));
        const m = matchWilayahKelurahan(expanded, matchedKecamatan ?? undefined);
        if (
          m.matched &&
          m.similarity >= 0.82 &&
          (!bestSlideKel || m.similarity > bestSlideKel.sim)
        ) {
          bestSlideKel = { kelurahan: m.matched, sim: m.similarity };
        }
      }
    }
  }
  return bestSlideKel ? bestSlideKel.kelurahan : null;
}

interface SuCandidate {
  nomorSu: string;
  tahunSu: string;
  kelurahanFromSu: string | null;
  evidence: string;
  score: number;
}

function extractSuNumberAndYear(rawText: string): {
  nomorSu: string | null;
  tahunSu: string | null;
  kelurahanFromSu: string | null;
  evidence: string | null;
  confidenceBonus: number;
} {
  const lines = rawText.split(/\r?\n/).map((l) => l.trim());
  const numTok = "([0-9OoQDIl|!]{1,5})";
  const year4Tok = "((?:19|20|1[9O]|2[0O])[0-9OoQDIl|!]{2})";
  const sepTok = "[\\/|\\\\\\-,]";

  let suHeaderIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/\b(?:SURAT\s+UK[UV]R|SURA[TF]\s+UKUR|GAMBAR\s+SITUASI)\b/i.test(lines[i])) {
      suHeaderIdx = i;
      break;
    }
  }

  const candidates: SuCandidate[] = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    if (!rawLine) continue;
    // Strip full dd/mm/yyyy dates, blank serial codes (AL 014904), and dotted template lines ("Nomor : ..... / 19...")
    const line = rawLine
      .replace(/\b\d{1,2}\s*[\/|\-]\s*\d{1,2}\s*[\/|\-]\s*(?:19|20)\d{2}\b/g, " ")
      .replace(/\b[A-Z]{2}\s*0\d{5}\b/g, " ")
      .replace(/\b(?:nomor|nomer|no\.?)\s*[:.]?\s*[._\- ]*\s*\/\s*19[._\- ]*(?!\d)/gi, " ");

    const nearHeader = suHeaderIdx >= 0 && Math.abs(i - suHeaderIdx) <= 7;
    const rightBelowHeader =
      suHeaderIdx >= 0 && i >= suHeaderIdx && i - suHeaderIdx <= 8;
    const hasExplicitSuKeyword = /\b(?:surat\s+ukur|sura[tf]\s+ukur|gambar\s+situasi|no\.?\s*su|nomor\s+su)\b/i.test(
      line,
    );
    const hasExplicitHakOnly =
      /\b(?:no\.?\s*hak|nomor\s+hak|hak\s+milik|hak\s+guna|hak\s+pakai|hak\s+pengelolaan|wakaf|h\.?\s*g\.?\s*b\.?|h\.?\s*g\.?\s*u\.?|h\.?\s*p\.?\s*l\.?|h\.?\s*m\.?|nib)\b/i.test(
        line,
      ) && !hasExplicitSuKeyword;
    const isNoise = NOISE_SU_LINE_RE.test(line) && !hasExplicitSuKeyword;
    if (isNoise) continue;

    const headerBoost = rightBelowHeader ? 26 : nearHeader ? 18 : 0;

    // Candidate 1: Labeled "Nomor: 616/TANJUNG SARI/1998" -> extracts compact "616/1998" + kelurahan "TANJUNG SARI"
    const labeledModern = line.match(
      new RegExp(
        `(?:nomor|nornor|nomer|no\\.?)\\s*[:.\\-]?\\s*${numTok}\\s*(?:${sepTok}|\\s+[Il|]\\s+)\\s*([A-Za-z][A-Za-z0-9\\s.'-]{1,42}?)\\s*(?:${sepTok}|\\s+[Il|]\\s+)\\s*${year4Tok}\\b`,
        "i",
      ),
    );
    if (labeledModern) {
      const no = repairNumericToken(labeledModern[1]);
      const yr = parseSuYearToken(labeledModern[3], false);
      const mid = cleanRegionSegment(labeledModern[2]);
      if (no && yr && /[A-Za-z]{2,}/.test(mid)) {
        candidates.push({
          nomorSu: no,
          tahunSu: yr,
          kelurahanFromSu: mid,
          evidence: `${no}/${yr}`,
          score: 100 + headerBoost,
        });
        continue;
      }
    }

    // Candidate 2: Unlabeled 3-part "616/TANJUNG SARI/1998" or OCR slash-garble "616 I TANJUNG SARI I 1998"
    const plainModern = line.match(
      new RegExp(
        `\\b${numTok}\\s*(?:${sepTok}|\\s+[Il|]\\s+|\\s+)\\s*([A-Za-z][A-Za-z\\s.'-]{2,42}?)\\s*(?:${sepTok}|\\s+[Il|]\\s+|\\s+)\\s*${year4Tok}\\b`,
      ),
    );
    if (plainModern && !hasExplicitHakOnly) {
      const no = repairNumericToken(plainModern[1]);
      const yr = parseSuYearToken(plainModern[3], false);
      const mid = cleanRegionSegment(
        plainModern[2].replace(/^(?:nomor|nomer|no\.?)\s*[:.\-]?\s*/i, ""),
      );
      if (no && yr && /[A-Za-z]{2,}/.test(mid) && !/\d{3,}/.test(mid)) {
        const hasRealSeparator =
          /[\/|\\]/.test(line) && new RegExp(`${sepTok}`).test(plainModern[0]);
        const kelDict = matchWilayahKelurahan(normalizeKelurahanName(mid));
        const kelValid = kelDict.matched && kelDict.similarity >= 0.78;
        if (hasRealSeparator || kelValid) {
          const normalizedMid = kelValid ? kelDict.matched! : mid;
          candidates.push({
            nomorSu: no,
            tahunSu: yr,
            kelurahanFromSu: normalizedMid,
            evidence: `${no}/${yr}`,
            score:
              (hasRealSeparator ? 90 : 82) +
              headerBoost +
              (kelValid ? 14 : 0),
          });
          continue;
        }
      }
    }

    // Candidate 3: Labeled "Nomor : 00001 / 2009", "No. SU 00001/2009", "No. 45 tahun 1962", or "No. 12/64"
    const labeledLegacy = line.match(
      new RegExp(
        `(?:surat\\s+ukur\\s*(?:no\\.?|nomor)?|no\\.?\\s*su|nomor\\s*su|nomor|nornor|nomer|no\\.?)\\s*[:.\\-]?\\s*${numTok}\\s*(?:${sepTok}|\\btahun\\b|\\bthn\\.?\\b|\\bth\\.?\\b)\\s*([0-9OoQDIl|!]{2,4})\\b`,
        "i",
      ),
    );
    if (labeledLegacy && !hasExplicitHakOnly) {
      const no = repairNumericToken(labeledLegacy[1]);
      const yr = parseSuYearToken(labeledLegacy[2], nearHeader || hasExplicitSuKeyword);
      if (no && yr && no.length <= 5) {
        candidates.push({
          nomorSu: no,
          tahunSu: yr,
          kelurahanFromSu: null,
          evidence: `${no}/${yr}`,
          score: 84 + headerBoost + (no.length === 5 ? 6 : 0),
        });
        continue;
      }
    }

    // Candidate 4: Adjacent NNNNN/YYYY (e.g. "00001/2009" or "00001 | 2009") outside date & Hak-only lines
    if (!hasExplicitHakOnly) {
      const bareSlashYear = line.match(
        new RegExp(`(?:^|[^\\d.\\/])${numTok}\\s*[\\/|\\\\]\\s*${year4Tok}(?![\\d.\\/])`),
      );
      if (bareSlashYear) {
        const no = repairNumericToken(bareSlashYear[1]);
        const yr = parseSuYearToken(bareSlashYear[2], false);
        if (no && yr && no.length <= 5) {
          const looksZeroPaddedSu = no.length >= 4 && /^0/.test(no);
          if (nearHeader || looksZeroPaddedSu || hasExplicitSuKeyword || no.length === 5) {
            candidates.push({
              nomorSu: no,
              tahunSu: yr,
              kelurahanFromSu: null,
              evidence: `${no}/${yr}`,
              score:
                72 +
                headerBoost +
                (hasExplicitSuKeyword ? 14 : 0) +
                (looksZeroPaddedSu ? 12 : 0),
            });
          }
        }
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (best) {
    return {
      nomorSu: best.nomorSu,
      tahunSu: best.tahunSu,
      kelurahanFromSu: best.kelurahanFromSu,
      evidence: best.evidence,
      confidenceBonus: best.score >= 100 ? 0.1 : 0,
    };
  }

  return {
    nomorSu: null,
    tahunSu: null,
    kelurahanFromSu: null,
    evidence: null,
    confidenceBonus: 0,
  };
}

function extractHakAndNib(rawText: string): {
  kodeAngka: string | null;
  kodeHuruf: StandardHakCode | null;
  nomorHak: string | null;
  nib: string | null;
  evidence: string | null;
  explicitContext: boolean;
} {
  // Mask out 18-digit NIPs, alihmedia stamps, dates, and blank form serials before scanning Hak/NIB
  const scrubbedLines = rawText
    .split(/\r?\n/)
    .map((line) => {
      if (
        /\b(?:n\.?\s*i\.?\s*p\.?|nrp|telah\s+dialihmediakan|dialihmediakan|berkat\s+cahaya|tangg\.?\s*up)\b/i.test(
          line,
        )
      ) {
        return "";
      }
      return line
        .replace(NIP_18_RE, " ")
        .replace(/\b\d{1,2}\s*[\/\-]\s*\d{1,2}\s*[\/\-]\s*(?:19|20)\d{2}\b/g, " ")
        .replace(/\b[A-Z]{2}\s*0\d{5}\b/g, " ");
    });

  let detectedNib: string | null = null;
  const boxChar = "[0-9OoQDIZS$§GBIl!dq]";
  const boxSeqRe = new RegExp(
    `(?:^|[^\\dA-Za-z])((?:${boxChar}[\\s.\\-·_,:;|\\/\\[\\]]{0,4}){12,13}${boxChar})(?![0-9])`,
    "g",
  );

  const nibLabeled = scrubbedLines
    .join(" ")
    .match(
      new RegExp(
        `\\b(?:N|M)\\s*[I1l|]?\\s*B\\b[\\s.\\-:|]*((?:${boxChar}[\\s.\\-·_,:;|\\/\\[\\]]{0,4}){12}${boxChar})`,
        "i",
      ),
    );
  if (nibLabeled) {
    const digits = repairBoxDigitToken(nibLabeled[1]);
    if (digits.length === 13) {
      detectedNib = formatGroupedBpnDigits(digits);
    }
  }
  if (!detectedNib) {
    // Also detect shorter 4-6 digit NIB on Daftar Isian 207 (~2000) blangko (e.g. "NIB : 02374")
    const shortNibLabeled = scrubbedLines
      .join(" ")
      .match(
        /\b(?:N|M)\s*[I1l|]?\s*B\b[\s.\-:|]*([0-9OoQDIZS$§GBIl!]{4,6})\b/,
      );
    if (shortNibLabeled) {
      const shortDigits = repairBoxDigitToken(shortNibLabeled[1]);
      if (shortDigits.length >= 4 && shortDigits.length <= 6) {
        detectedNib = shortDigits;
      }
    }
  }

  // Scored 14-digit Nomor Hak candidates (top-left BPN boxes) and unlabelled 13-digit NIBs (below Nomor hak)
  let best14: {
    score: number;
    kodeAngka: string;
    kodeHuruf: StandardHakCode;
    nomorHak: string;
    evidence: string;
  } | null = null;

  for (let i = 0; i < scrubbedLines.length; i++) {
    const line = scrubbedLines[i].trim();
    if (!line) continue;

    const hasHakKeyword = /\b(?:hak|milik|guna|pakai|pengelolaan|wakaf|hm|hgb|hgu|hp|hpl|penunjuk)\b/i.test(
      line,
    );
    const hasNibKeyword = /\b(?:N|M)\s*[I1l|]?\s*B\b/i.test(line);
    const lineIsOnlyNoiseDoc =
      /\b(?:n\.?\s*i\.?\s*p\.?|telah\s+dialihmediakan|dialihmediakan|berkat\s+cahaya)\b/i.test(
        line,
      );
    if (lineIsOnlyNoiseDoc) continue;

    const cands = line.matchAll(boxSeqRe);
    for (const m of cands) {
      const rawSeg = m[1].trim();
      if (/[A-Za-z]{3,}/.test(rawSeg)) continue;
      const digits = repairBoxDigitToken(rawSeg);

      if (digits.length === 13) {
        const hasValidProv = /^(?:0[1-9]|[12]\d|3[0-8])/.test(digits);
        if (!detectedNib && (hasValidProv || hasNibKeyword)) {
          detectedNib = formatGroupedBpnDigits(digits);
        }
        continue;
      }

      if (digits.length === 14) {
        const parsed = parseNomorHakEvidence(digits);
        if (parsed.kind === "nomor_hak_14" && parsed.kodeHak && parsed.nomorHak5) {
          const score =
            70 +
            (hasHakKeyword ? 25 : 0) +
            (hasNibKeyword && !hasHakKeyword ? -5 : 0) +
            (i <= Math.floor(scrubbedLines.length * 0.45) ? 10 : 0);
          if (!best14 || score > best14.score) {
            best14 = {
              score,
              kodeAngka: digits[8] ?? "",
              kodeHuruf: parsed.kodeHak,
              nomorHak: parsed.nomorHak5,
              evidence: /[|\[\]]/.test(rawSeg)
                ? formatGroupedBpnDigits(digits)
                : rawSeg,
            };
          }
        }
      }
    }
  }

  if (best14) {
    return {
      kodeAngka: best14.kodeAngka,
      kodeHuruf: best14.kodeHuruf,
      nomorHak: best14.nomorHak,
      nib: detectedNib,
      evidence: best14.evidence,
      explicitContext: best14.score >= 85,
    };
  }

  // Explicit "Nomor Hak : 00246" / "No. Hak : M. 00246" format (separate from SU NNNNN/YYYY)
  let inferredJenisHak: StandardHakCode | null = null;
  for (const rawLine of scrubbedLines) {
    const line = rawLine.trim();
    if (!line || NOISE_SU_LINE_RE.test(line)) continue;
    const typeMatch = line.match(
      /\b(HAK\s+MILIK|HAK\s+GUNA\s+USAHA|HAK\s+GUNA\s+BANGUNAN|HAK\s+PAKAI|HAK\s+PENGELOLAAN|H\.?\s*G\.?\s*B\.?|H\.?\s*G\.?\s*U\.?|H\.?\s*P\.?\s*L\.?|H\.?\s*M\.?|H\.?\s*P\.?|WAKAF)\b/i,
    );
    if (typeMatch && !inferredJenisHak) {
      inferredJenisHak = mapHakCode(typeMatch[1]);
    }
  }

  for (let i = 0; i < scrubbedLines.length; i++) {
    const line = scrubbedLines[i].trim();
    if (!line || NOISE_SU_LINE_RE.test(line)) continue;

    // Handle both single-line ("Nomor hak : 1488") and split-line stamps ("HAK MILIK\nNomor hak : 1488")
    const nextLine = (scrubbedLines[i + 1] || "").trim();
    const pairCandidate =
      nextLine && !NOISE_SU_LINE_RE.test(nextLine)
        ? `${line} ${nextLine}`
        : line;

    for (const candidateLine of [line, pairCandidate]) {
      const explicitNoHakMatch = candidateLine.match(
        /\b(?:(HAK\s+MILIK|HAK\s+GUNA\s+USAHA|HAK\s+GUNA\s+BANGUNAN|HAK\s+PAKAI|HAK\s+PENGELOLAAN|H\.?\s*G\.?\s*B\.?|H\.?\s*G\.?\s*U\.?|H\.?\s*P\.?\s*L\.?|H\.?\s*M\.?|H\.?\s*P\.?|WAKAF)[\s.,_\-:—~]*)?(?:no\.?|nom[eo]r|nornor)\s*h[ae]k\b[\s.,_\-:—~]*([A-Za-z]{1,4}[\s.\-/]*)?(?:(?:no\.?|nom[eo]r)\.?\s*[:.\-]?\s*)?([0-9OoQDIl|!]{1,5})\b(?!\s*[\/|\\]\s*(?:19|20)\d{2}\b)(?!\s*(?:m2|m²|meter)\b)/i,
      );
      if (explicitNoHakMatch) {
        const no = repairNumericToken(explicitNoHakMatch[3]);
        const code =
          (explicitNoHakMatch[1] ? mapHakCode(explicitNoHakMatch[1]) : null) ||
          (explicitNoHakMatch[2]
            ? mapHakCode(explicitNoHakMatch[2].replace(/[.\-/]/g, " "))
            : null) ||
          inferredJenisHak;
        if (no && no.length <= 5) {
          return {
            kodeAngka: null,
            kodeHuruf: code,
            nomorHak: no,
            nib: detectedNib,
            evidence: explicitNoHakMatch[0].trim(),
            explicitContext: true,
          };
        }
      }
    }
  }

  // Legacy short & dotted formats: "H.M. 145", "HM. 2246", "H.G.B. 105", "Hak Milik No. 145"
  for (const rawLine of scrubbedLines) {
    const line = rawLine.trim();
    if (!line || NOISE_SU_LINE_RE.test(line)) continue;
    const lineWithoutSu = line.replace(
      /\b(?:surat\s+ukur|gambar\s+situasi|no\.?\s*su|nomor\s+su)\s*(?:no\.?|nomor)?\s*[:.\-]?\s*[0-9OoQDIl|!]{1,5}(?:\s*[\/|\\]\s*(?:19|20)\d{2})?\b/gi,
      " ",
    );

    const legacyHakMatch = lineWithoutSu.match(
      /\b(HAK\s+MILIK|HAK\s+GUNA\s+USAHA|HAK\s+GUNA\s+BANGUNAN|HAK\s+PAKAI|HAK\s+PENGELOLAAN|H\.?\s*G\.?\s*B\.?|H\.?\s*G\.?\s*U\.?|H\.?\s*P\.?\s*L\.?|H\.?\s*M\.?|H\.?\s*P\.?|WAKAF)\b[\s.\-:/]*(?:(?:NO|NOMOR)\.?\s*[:.\-]?\s*)?([0-9OoQDIl|!]{1,5})\b(?!\s*[\/|\\]\s*(?:19|20)\d{2}\b)(?!\s*(?:m2|m²|meter)\b)/i,
    );
    if (legacyHakMatch) {
      const code = mapHakCode(legacyHakMatch[1]);
      const no = repairNumericToken(legacyHakMatch[2]);
      if (code && no) {
        return {
          kodeAngka: null,
          kodeHuruf: code,
          nomorHak: no,
          nib: detectedNib,
          evidence: legacyHakMatch[0].trim(),
          explicitContext: true,
        };
      }
    }
  }

  return {
    kodeAngka: null,
    kodeHuruf: null,
    nomorHak: null,
    nib: detectedNib,
    evidence: detectedNib,
    explicitContext: false,
  };
}

function levenshteinShort(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp = new Array<number>((m + 1) * (n + 1)).fill(0);
  for (let i = 0; i <= m; i++) dp[i * (n + 1)] = i;
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i * (n + 1) + j] = Math.min(
        dp[(i - 1) * (n + 1) + j] + 1,
        dp[i * (n + 1) + (j - 1)] + 1,
        dp[(i - 1) * (n + 1) + (j - 1)] + cost,
      );
    }
  }
  return dp[m * (n + 1) + n];
}

function parseIndonesianSpokenAreaM2(rawText: string): string | null {
  const phraseMatch = rawText.match(
    /([a-z][a-z\s\-]{5,75})\s+m[ea]t[ea]r\s+p[ea]rs[ea]g[il1]/i,
  );
  if (!phraseMatch) return null;

  const spaced = phraseMatch[1]
    .toLowerCase()
    .replace(
      /(ratus|ratas|puluh|pulun|palun|belas|ribu|seribu|seratus)/g,
      " $1 ",
    )
    .replace(/[^a-z\s]/g, " ")
    .trim();
  const tokens = spaced.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return null;

  const units: Array<[string, number]> = [
    ["satu", 1],
    ["dua", 2],
    ["tiga", 3],
    ["empat", 4],
    ["lima", 5],
    ["enam", 6],
    ["tujuh", 7],
    ["delapan", 8],
    ["sembilan", 9],
    ["sepuluh", 10],
    ["sebelas", 11],
  ];
  const scales: Array<[string, number]> = [
    ["ribu", 1000],
    ["ratus", 100],
    ["puluh", 10],
    ["belas", 1],
  ];

  const matchUnit = (tok: string): number | null => {
    for (const [word, val] of units) {
      const maxDist = word.length >= 7 ? 2 : word.length >= 4 ? 1 : 0;
      if (levenshteinShort(tok, word) <= maxDist) return val;
    }
    return null;
  };

  let total = 0;
  let current = 0;
  let matchedScale = false;

  for (const tok of tokens) {
    if (tok.startsWith("s") && levenshteinShort(tok, "seratus") <= 1) {
      total += 100;
      current = 0;
      matchedScale = true;
      continue;
    }
    if (tok.startsWith("s") && levenshteinShort(tok, "seribu") <= 1) {
      total += 1000;
      current = 0;
      matchedScale = true;
      continue;
    }
    let scaleVal: number | null = null;
    for (const [sw, sv] of scales) {
      if (levenshteinShort(tok, sw) <= 1) {
        scaleVal = sv;
        break;
      }
    }
    if (scaleVal !== null) {
      matchedScale = true;
      if (scaleVal === 1) {
        total += (current || 1) + 10;
        current = 0;
      } else {
        total += (current || 1) * scaleVal;
        current = 0;
      }
      continue;
    }
    const unitVal = matchUnit(tok);
    if (unitVal !== null) {
      current = unitVal;
    }
  }
  total += current;
  return matchedScale && total >= 10 && total <= 500000 ? `${total} m2` : null;
}

function extractLuasTanahFromText(rawText: string): string | null {
  const m = rawText.match(
    /\b(?:luas(?:\s+tanah|\s+bidang)?|l\s*=)\s*[:.=]?\s*(\d[\d.,]{0,9})(?:\s*[.\-]*)\s*(?:m\s*2|m²|meter\s+persegi)\b/i,
  );
  if (m && m[1]) {
    return `${m[1].replace(/[\s.\-]+$/g, "").replace(/\s+/g, "")} m2`;
  }
  const compact = rawText.match(/\b(\d{1,5}(?:[.,]\d{1,3})?)(?:\s*[.\-]*)\s*(?:m²|m2)\b/i);
  if (compact && compact[1]) {
    return `${compact[1].replace(/[\s.\-]+$/g, "")} m2`;
  }
  return parseIndonesianSpokenAreaM2(rawText);
}

/**
 * Deterministic scored ATR/BPN Surat Ukur text parser used by the built-in
 * offline OCR engine (`tesseract.js`).
 */
export function parseSuratUkurOcrText(
  rawText: string,
  ocrMeanConfidence = 75,
): AiExtractionResult {
  const normalizedConfidence = Math.max(
    0.45,
    Math.min(0.86, ocrMeanConfidence / 100),
  );
  const su = extractSuNumberAndYear(rawText);
  const hak = extractHakAndNib(rawText);
  const kec = extractKecamatanFromText(rawText);
  let kelurahan = extractKelurahanFromText(
    rawText,
    su.kelurahanFromSu,
    kec.kecamatan,
  );
  // If Kelurahan wasn't found under Desa/Kelurahan label but SU pattern contained it, try global dictionary match
  if (!kelurahan && su.kelurahanFromSu) {
    const kelFromSuMatch = matchWilayahKelurahan(
      normalizeKelurahanName(su.kelurahanFromSu),
    );
    if (kelFromSuMatch.matched && kelFromSuMatch.similarity >= 0.8) {
      kelurahan = kelFromSuMatch.matched;
    }
  }

  let resolvedKecamatan = kec.kecamatan;
  let inferredKecFromKel = false;
  if (!resolvedKecamatan && kelurahan) {
    const evDigits = (hak.evidence || "").replace(/\D/g, "");
    const kecCode = evDigits.length === 14 ? evDigits.slice(4, 6) : null;
    const owner = findKecamatanByKelurahanAndCode(kelurahan, kecCode);
    if (owner && (owner.uniqueOwner || Boolean(kecCode))) {
      resolvedKecamatan = owner.kecamatan;
      inferredKecFromKel = true;
    }
  }

  const luasTanah = extractLuasTanahFromText(rawText);

  const hasSuHeader = /\b(?:SURAT\s+UK[UV]R|SURA[TF]\s+UKUR|GAMBAR\s+SITUASI|SEBIDANG\s+TANAH)\b/i.test(
    rawText,
  );
  const hasMapSignals =
    /\bPETA\s+BIDANG\b/i.test(rawText) ||
    (/\bSKALA\s*1\s*:/i.test(rawText) && /\bPENJELASAN\b/i.test(rawText));
  const hasOnlyMapWords =
    hasMapSignals &&
    !hasSuHeader &&
    !su.nomorSu &&
    !hak.nomorHak &&
    !resolvedKecamatan;

  const isDataSu = !hasOnlyMapWords;

  const kecDict = resolvedKecamatan
    ? matchWilayahKecamatan(resolvedKecamatan)
    : null;
  const kelDict = kelurahan
    ? matchWilayahKelurahan(kelurahan, resolvedKecamatan ?? undefined)
    : null;

  const suScore = su.nomorSu
    ? Math.min(
        su.kelurahanFromSu && kelDict?.matched ? 0.89 : 0.84,
        normalizedConfidence + su.confidenceBonus,
      )
    : 0;
  const hakScore = hak.nomorHak
    ? Math.min(
        hak.explicitContext ? 0.88 : 0.74,
        normalizedConfidence + (hak.explicitContext ? 0.08 : 0),
      )
    : 0;
  const kecScore = resolvedKecamatan
    ? inferredKecFromKel
      ? 0.76
      : Math.min(
          kecDict?.matched && kecDict.similarity >= 0.9 ? 0.86 : 0.65,
          normalizedConfidence + (kecDict?.matched ? 0.08 : -0.05),
        )
    : 0;
  const kelScore = kelurahan
    ? Math.min(
        kelDict?.matched && kelDict.similarity >= 0.9 ? 0.86 : 0.64,
        normalizedConfidence + (kelDict?.matched ? 0.08 : -0.06),
      )
    : 0;

  return {
    is_halaman_data_su: isDataSu,
    nomor_su_raw: su.nomorSu || null,
    tahun_su: su.tahunSu || null,
    kode_jenis_hak_angka: hak.kodeAngka,
    kode_jenis_hak_huruf: hak.kodeHuruf,
    nomor_hak_raw: hak.nomorHak || null,
    kecamatan_raw: resolvedKecamatan,
    kelurahan_raw: kelurahan,
    nib_terdeteksi: hak.nib,
    luas_tanah: luasTanah,
    raw_evidence: {
      teks_nomor_su: su.evidence,
      teks_nomor_hak: hak.evidence,
      teks_lokasi: kec.evidence,
    },
    confidence: {
      nomor_su: suScore,
      tahun_su: su.tahunSu ? suScore : 0,
      jenis_hak: hak.kodeHuruf ? Math.min(0.88, hakScore || normalizedConfidence) : 0,
      nomor_hak: hakScore,
      kecamatan: kecScore,
      kelurahan: kelScore,
    },
    catatan_peringatan:
      "Diekstrak oleh OCR Lokal multi-zona terstruktur (header, kotak BPN, wilayah & kamus). Harap verifikasi angka & tulisan tangan sebelum ekspor.",
  };
}

/**
 * Consensus ensemble across multiple anatomical OCR passes (panel, full-sheet,
 * grid-suppressed header box strip, and zoomed region block).
 */
export function ensembleMultiPassOcrResults(
  passes: ReadonlyArray<{ result: AiExtractionResult; meanConfidence: number }>,
): { extraction: AiExtractionResult; meanConfidence: number } {
  const validPasses = passes.filter(
    (p) =>
      p.result.nomor_su_raw ||
      p.result.tahun_su ||
      p.result.nomor_hak_raw ||
      p.result.kecamatan_raw ||
      p.result.kelurahan_raw ||
      p.result.nib_terdeteksi ||
      !p.result.is_halaman_data_su,
  );
  if (validPasses.length === 0) {
    const first = passes[0];
    return first
      ? { extraction: first.result, meanConfidence: first.meanConfidence }
      : {
          extraction: parseSuratUkurOcrText("", 35),
          meanConfidence: 35,
        };
  }
  if (validPasses.length === 1) {
    return {
      extraction: validPasses[0].result,
      meanConfidence: validPasses[0].meanConfidence,
    };
  }

  const pickWeightedValue = <T extends string>(
    getValue: (r: AiExtractionResult) => T | null,
    scoreCandidate: (val: T, r: AiExtractionResult) => number,
  ): { value: T | null; bestPass: AiExtractionResult | null } => {
    const totals = new Map<
      string,
      { value: T; score: number; count: number; bestPass: AiExtractionResult; bestSingle: number }
    >();
    for (const { result } of validPasses) {
      const val = getValue(result);
      if (!val) continue;
      const key = val.trim().toLowerCase();
      const s = scoreCandidate(val, result);
      const prev = totals.get(key);
      if (prev) {
        prev.score += s + 12; // Agreement bonus across independent ROI passes
        prev.count++;
        if (s > prev.bestSingle) {
          prev.bestSingle = s;
          prev.value = val;
          prev.bestPass = result;
        }
      } else {
        totals.set(key, { value: val, score: s, count: 1, bestPass: result, bestSingle: s });
      }
    }
    let winner: { value: T; score: number; bestPass: AiExtractionResult } | null = null;
    for (const entry of totals.values()) {
      if (!winner || entry.score > winner.score) {
        winner = entry;
      }
    }
    return { value: winner?.value ?? null, bestPass: winner?.bestPass ?? null };
  };

  const suWinner = pickWeightedValue(
    (r) =>
      r.nomor_su_raw && r.tahun_su ? `${r.nomor_su_raw}::${r.tahun_su}` : null,
    (_, r) =>
      Math.round(r.confidence.nomor_su * 40) +
      (r.kelurahan_raw ? 15 : 0) +
      (/^\d{1,5}\/\d{4}$/.test(r.raw_evidence.teks_nomor_su || "") ? 15 : 0),
  );
  const [winNoSu, winTahunSu] = suWinner.value
    ? suWinner.value.split("::")
    : [null, null];
  const fallbackNoSu =
    winNoSu ?? validPasses.find((p) => p.result.nomor_su_raw)?.result.nomor_su_raw ?? null;
  const fallbackTahunSu =
    winTahunSu ?? validPasses.find((p) => p.result.tahun_su)?.result.tahun_su ?? null;

  const hakWinner = pickWeightedValue(
    (r) => r.nomor_hak_raw,
    (val, r) => {
      const ev = r.raw_evidence.teks_nomor_hak || "";
      const has14 = ev.replace(/\D/g, "").length === 14;
      const explicitHak = /\bhak\b|02\.\d{2}/i.test(ev);
      return (
        Math.round(r.confidence.nomor_hak * 40) +
        (has14 ? 30 : explicitHak ? 18 : 0) +
        (val.length >= 4 ? 5 : 0)
      );
    },
  );
  const kodeHurufWinner = pickWeightedValue(
    (r) => r.kode_jenis_hak_huruf,
    (_, r) =>
      Math.round(r.confidence.jenis_hak * 40) +
      (r.raw_evidence.teks_nomor_hak?.replace(/\D/g, "").length === 14 ? 25 : 10),
  );
  const kecWinner = pickWeightedValue(
    (r) => r.kecamatan_raw,
    (val, r) => {
      const sim = matchWilayahKecamatan(val).similarity;
      return (
        Math.round(r.confidence.kecamatan * 30) +
        (sim >= 0.9 ? 40 : sim >= 0.8 ? 25 : 0) +
        (r.raw_evidence.teks_lokasi ? 12 : 0)
      );
    },
  );
  const kelWinner = pickWeightedValue(
    (r) => r.kelurahan_raw,
    (val, r) => {
      const sim = matchWilayahKelurahan(val, kecWinner.value ?? undefined).similarity;
      return (
        Math.round(r.confidence.kelurahan * 30) +
        (sim >= 0.9 ? 40 : sim >= 0.8 ? 25 : 0)
      );
    },
  );
  const nibWinner = pickWeightedValue(
    (r) => r.nib_terdeteksi,
    (val) => (val.replace(/\D/g, "").length === 13 ? 45 : 30),
  );
  const luasWinner = pickWeightedValue(
    (r) => r.luas_tanah ?? null,
    () => 25,
  );

  const anyDataSu = validPasses.some(
    (p) =>
      p.result.is_halaman_data_su &&
      Boolean(
        p.result.nomor_su_raw ||
          p.result.nomor_hak_raw ||
          p.result.kecamatan_raw,
      ),
  );
  const allFlagMap = validPasses.every((p) => !p.result.is_halaman_data_su);

  const merged: AiExtractionResult = {
    is_halaman_data_su: allFlagMap ? false : anyDataSu || validPasses[0].result.is_halaman_data_su,
    nomor_su_raw: fallbackNoSu,
    tahun_su: fallbackTahunSu,
    kode_jenis_hak_angka:
      hakWinner.bestPass?.kode_jenis_hak_angka ??
      validPasses.find((p) => p.result.kode_jenis_hak_angka)?.result.kode_jenis_hak_angka ??
      null,
    kode_jenis_hak_huruf: kodeHurufWinner.value,
    nomor_hak_raw: hakWinner.value,
    kecamatan_raw: kecWinner.value,
    kelurahan_raw: kelWinner.value,
    nib_terdeteksi: nibWinner.value,
    luas_tanah: luasWinner.value,
    raw_evidence: {
      teks_nomor_su:
        suWinner.bestPass?.raw_evidence.teks_nomor_su ??
        validPasses.find((p) => p.result.raw_evidence.teks_nomor_su)?.result.raw_evidence.teks_nomor_su ??
        null,
      teks_nomor_hak:
        hakWinner.bestPass?.raw_evidence.teks_nomor_hak ??
        validPasses.find((p) => p.result.raw_evidence.teks_nomor_hak)?.result.raw_evidence.teks_nomor_hak ??
        null,
      teks_lokasi:
        kecWinner.bestPass?.raw_evidence.teks_lokasi ??
        validPasses.find((p) => p.result.raw_evidence.teks_lokasi)?.result.raw_evidence.teks_lokasi ??
        null,
    },
    confidence: {
      nomor_su: Math.max(...validPasses.map((p) => p.result.confidence.nomor_su)),
      tahun_su: Math.max(...validPasses.map((p) => p.result.confidence.tahun_su)),
      jenis_hak: Math.max(...validPasses.map((p) => p.result.confidence.jenis_hak)),
      nomor_hak: Math.max(...validPasses.map((p) => p.result.confidence.nomor_hak)),
      kecamatan: Math.max(...validPasses.map((p) => p.result.confidence.kecamatan)),
      kelurahan: Math.max(...validPasses.map((p) => p.result.confidence.kelurahan)),
    },
    catatan_peringatan: validPasses[0].result.catatan_peringatan,
  };

  const passesWithFields = validPasses.filter(
    (p) =>
      p.result.nomor_su_raw ||
      p.result.tahun_su ||
      p.result.nomor_hak_raw ||
      p.result.kecamatan_raw ||
      p.result.kelurahan_raw,
  );
  const safeMeanConfidence =
    passesWithFields.length > 0
      ? Math.max(...passesWithFields.map((p) => p.meanConfidence))
      : Math.min(...validPasses.map((p) => p.meanConfidence), 45);

  return {
    extraction: merged,
    meanConfidence: safeMeanConfidence,
  };
}

/**
 * Merges Header-ROI pass and optional Full-Sheet pass cleanly via consensus ensemble
 * so clean header fields win over noisy map diagram text while missing fields are recovered.
 */
export function mergeMultiPassOcrResults(
  headerPass: { result: AiExtractionResult; meanConfidence: number },
  fullPass?: { result: AiExtractionResult; meanConfidence: number } | null,
): { extraction: AiExtractionResult; meanConfidence: number } {
  if (!fullPass) {
    return {
      extraction: headerPass.result,
      meanConfidence: headerPass.meanConfidence,
    };
  }
  return ensembleMultiPassOcrResults([headerPass, fullPass]);
}
