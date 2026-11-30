/**
 * Google Apps Script (doPost Web App) untuk integrasi penuh SU-Scanner ke Google Drive & Google Sheets.
 *
 * Fitur yang didukung:
 * - Upload PDF ke subfolder bertingkat otomatis: Drive Induk / [Kecamatan] / [Kelurahan]
 * - Kebijakan konflik nama file (revision _rev2, overwrite/timpa lama, atau skip)
 * - Cek duplikasi real-time di Google Drive (action: "exists")
 * - Penjelajah Drive terpadu: daftar folder/file, rename, pindah folder (explore, rename, move)
 * - Log otomatis ke Google Sheets "Rekap_Scan_SU" di Folder Induk
 *
 * Cara pasang / update Web App:
 * 1. Buka https://script.google.com/home menggunakan akun Google pemilik folder Drive tujuan.
 * 2. Klik "New project" / buka proyek SU-Scanner Drive Uploader, lalu tempel seluruh kode ini.
 * 3. Klik "Deploy" -> "New deployment" (atau "Manage deployments" -> Edit -> New version):
 *    - Execute as: Me (email Anda)
 *    - Who has access / Yang memiliki akses: Anyone / Siapa saja (WAJIB, bukan "Anyone with Google account")
 */

var DEFAULT_ROOT_FOLDER_ID = "1D5fIBh9sa8cD1QBTL1J3NoRw6NWDudub";
var OPTIONAL_SHARED_SECRET = "";
var SHEET_NAME = "Rekap_Scan_SU";

/**
 * Jalankan fungsi ini (klik Run di editor Apps Script) untuk menyetujui izin Drive & Sheets
 * sekaligus membuat file Rekap_Scan_SU di Folder Induk secara langsung.
 */
function authorizeAndCreateSheet() {
  var rootFolder = DriveApp.getFolderById(DEFAULT_ROOT_FOLDER_ID);
  var res = ensureRekapSheet(rootFolder);
  Logger.log(JSON.stringify(res));
  return res;
}

function jsonResponse(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function normalizeKecamatanTitle(name) {
  return String(name || "")
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(/^(?:kecamatan|ketjamatan|kec\.?|ketj\.?)\s*[:.\-]?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeKelurahanTitle(name) {
  return String(name || "")
    .replace(/[<>:"/\\|?*]/g, " ")
    .replace(
      /^(?:kelurahan|kel\.?|desa|kampung|gampong|nagari|kp\.?)\s*[:.\-]?\s*/i,
      "",
    )
    .replace(/\s+/g, " ")
    .trim();
}

function findSubfolder(parentFolder, targetName, normalizeFn) {
  var cleanTarget = normalizeFn(targetName);
  if (cleanTarget && typeof parentFolder.getFoldersByName === "function") {
    var exact = parentFolder.getFoldersByName(cleanTarget);
    if (exact.hasNext()) {
      return exact.next();
    }
  }
  var targetNormalized = cleanTarget.toLowerCase();
  var folders = parentFolder.getFolders();
  while (folders.hasNext()) {
    var existing = folders.next();
    if (normalizeFn(existing.getName()).toLowerCase() === targetNormalized) {
      return existing;
    }
  }
  return null;
}

function findOrCreateSubfolder(parentFolder, targetName, normalizeFn) {
  var existing = findSubfolder(parentFolder, targetName, normalizeFn);
  if (existing) {
    return { folder: existing, created: false };
  }
  var cleanTarget = normalizeFn(targetName);
  return { folder: parentFolder.createFolder(cleanTarget), created: true };
}

function findMatchingFilesInFolder(folder, filename) {
  var matches = [];
  var cleanName = String(filename || "").trim();
  if (!cleanName) return matches;
  if (typeof folder.getFilesByName === "function") {
    var exactFiles = folder.getFilesByName(cleanName);
    while (exactFiles.hasNext()) {
      matches.push(exactFiles.next());
    }
    if (matches.length > 0) return matches;
  }
  var targetLower = cleanName.toLowerCase();
  var files = folder.getFiles();
  while (files.hasNext()) {
    var f = files.next();
    if (f.getName().toLowerCase() === targetLower) {
      matches.push(f);
    }
  }
  return matches;
}

function nextRevisionFilename(folder, filename) {
  if (typeof folder.getFilesByName === "function") {
    if (!folder.getFilesByName(filename).hasNext()) return filename;
    var r = 2;
    while (r < 500) {
      var candidate = filename.replace(/(\.pdf)$/i, "_rev" + r + "$1");
      if (candidate === filename) candidate = filename + "_rev" + r;
      if (!folder.getFilesByName(candidate).hasNext()) return candidate;
      r++;
    }
  }
  var existingNames = {};
  var files = folder.getFiles();
  while (files.hasNext()) {
    existingNames[files.next().getName().toLowerCase()] = true;
  }
  if (!existingNames[filename.toLowerCase()]) return filename;
  var rev = 2;
  while (rev < 500) {
    var cand = filename.replace(/(\.pdf)$/i, "_rev" + rev + "$1");
    if (cand === filename) cand = filename + "_rev" + rev;
    if (!existingNames[cand.toLowerCase()]) return cand;
    rev++;
  }
  return filename.replace(/(\.pdf)$/i, "_" + Date.now() + "$1");
}

var MASTER_TAB_NAME = "Rekap Semua";
var REKAP_HEADER_BG = "#1E293B";

var REKAP_COLUMNS = [
  "No",
  "Waktu Upload",
  "Nama File PDF",
  "Nomor SU",
  "Tahun SU",
  "Kode Hak",
  "Nomor Hak",
  "NIB",
  "Luas Tanah",
  "Kecamatan",
  "Kelurahan",
  "Halaman",
  "Link PDF Drive",
  "Folder Drive",
];

function sanitizeTabTitle(name) {
  var s = String(name || "")
    .replace(/[:\\\/\?\*\[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) s = "Tanpa Nama";
  return s.length > 95 ? s.slice(0, 95).trim() : s;
}

function removeLegacyOperatorColumn(sheet) {
  var numCols = REKAP_COLUMNS.length;
  try {
    if (sheet.getLastRow() >= 1 && sheet.getLastColumn() > numCols) {
      var checkMax = Math.min(sheet.getLastColumn(), numCols + 4);
      var headers = sheet.getRange(1, 1, 1, checkMax).getValues()[0] || [];
      for (var col = headers.length; col >= 1; col--) {
        if (String(headers[col - 1] || "").trim().toLowerCase() === "operator") {
          if (typeof sheet.deleteColumn === "function") {
            sheet.deleteColumn(col);
          } else {
            sheet.getRange(1, col, sheet.getLastRow(), 1).clearContent();
          }
        }
      }
    }
  } catch (ignoreLegacyCol) {}
}

function formatRekapTabHeader(sheet) {
  if (typeof sheet.setTabColor === "function") {
    sheet.setTabColor(null);
  }
  removeLegacyOperatorColumn(sheet);
  var numCols = REKAP_COLUMNS.length;
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(REKAP_COLUMNS);
  } else {
    sheet.getRange(1, 1, 1, numCols).setValues([REKAP_COLUMNS]);
  }
  sheet.setFrozenRows(1);
  sheet
    .getRange(1, 1, 1, numCols)
    .setBackground(REKAP_HEADER_BG)
    .setFontColor("#FFFFFF")
    .setFontWeight("bold")
    .setVerticalAlignment("middle");
}

function styleAppendedDataRow(sheet, rowIndex) {
  var numCols = REKAP_COLUMNS.length;
  var r = sheet.getRange(rowIndex, 1, 1, numCols);
  r.setBackground("#FFFFFF").setFontColor("#111827");
  if (typeof r.setFontWeight === "function") {
    r.setFontWeight("normal");
  }
}

function getSheetExplicitOwnerKecamatan(sheet) {
  try {
    if (typeof sheet.getDeveloperMetadata === "function") {
      var metas = sheet.getDeveloperMetadata();
      for (var i = 0; i < metas.length; i++) {
        if (metas[i].getKey() === "kecamatan") {
          var v = String(metas[i].getValue() || "").trim();
          if (v) return v;
        }
      }
    }
  } catch (ignoreMetaErr) {}
  if (sheet.getLastRow() >= 2 && sheet.getLastColumn() >= 10) {
    var colVal = String(sheet.getRange(2, 10).getValue() || "").trim();
    if (colVal) return colVal;
  }
  return "";
}

function getSheetOwnerKecamatan(sheet) {
  return getSheetExplicitOwnerKecamatan(sheet) || sheet.getName();
}

function cmpTextField(va, vb) {
  var sa = String(va || "")
    .trim()
    .toLowerCase();
  var sb = String(vb || "")
    .trim()
    .toLowerCase();
  if (!sa && !sb) return 0;
  if (!sa) return 1;
  if (!sb) return -1;
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

function cmpNumOrTextField(va, vb) {
  var sa = String(va || "").trim();
  var sb = String(vb || "").trim();
  if (/^\d+$/.test(sa) && /^\d+$/.test(sb)) {
    var na = Number(sa);
    var nb = Number(sb);
    if (na !== nb) return na - nb;
  }
  return cmpTextField(sa, sb);
}

function normalizeSheetDesignAndSort(sheet) {
  if (!sheet || typeof sheet.getLastRow !== "function") return;
  formatRekapTabHeader(sheet);
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return;

  var numRows = lastRow - 1;
  var numCols = REKAP_COLUMNS.length;
  var dataRange = sheet.getRange(2, 1, numRows, numCols);
  var values = dataRange.getValues();

  values.sort(function (a, b) {
    return (
      cmpTextField(a[9], b[9]) ||
      cmpTextField(a[10], b[10]) ||
      cmpNumOrTextField(a[4], b[4]) ||
      cmpNumOrTextField(a[3], b[3]) ||
      cmpTextField(a[2], b[2])
    );
  });

  var cleanBgs = [];
  var cleanFgs = [];
  for (var i = 0; i < numRows; i++) {
    values[i][0] = i + 1;
    var bgRow = [];
    var fgRow = [];
    for (var c = 0; c < numCols; c++) {
      bgRow.push("#FFFFFF");
      fgRow.push("#111827");
    }
    cleanBgs.push(bgRow);
    cleanFgs.push(fgRow);
  }

  dataRange.setValues(values);
  dataRange.setBackgrounds(cleanBgs);
  dataRange.setFontColors(cleanFgs);
  if (typeof dataRange.setFontWeight === "function") {
    dataRange.setFontWeight("normal");
  }
  dataRange.setBorder(false, false, false, false, false, false);
}

function getOrCreateMasterTabFast(ss) {
  var master = ss.getSheetByName(MASTER_TAB_NAME);
  if (!master) {
    var defaultSheet = ss.getSheetByName("Sheet1");
    if (defaultSheet) {
      defaultSheet.setName(MASTER_TAB_NAME);
      master = defaultSheet;
    } else {
      master = ss.insertSheet(MASTER_TAB_NAME, 0);
    }
    formatRekapTabHeader(master);
  } else if (master.getLastRow() === 0) {
    formatRekapTabHeader(master);
  }
  return master;
}

function sortTabBarByKecamatan(ss, master) {
  var allSheets = ss.getSheets();
  var tabEntries = [];
  for (var i = 0; i < allSheets.length; i++) {
    var sh = allSheets[i];
    var shName = sh.getName();
    if (shName === MASTER_TAB_NAME) continue;
    var owner = getSheetOwnerKecamatan(sh).trim().toLowerCase();
    tabEntries.push({
      sheet: sh,
      owner: owner,
      name: shName.toLowerCase(),
    });
  }

  tabEntries.sort(function (a, b) {
    if (a.owner !== b.owner) {
      return a.owner < b.owner ? -1 : 1;
    }
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  if (master.getIndex() !== 1) {
    ss.setActiveSheet(master);
    ss.moveActiveSheet(1);
  }
  for (var t = 0; t < tabEntries.length; t++) {
    var targetPos = t + 2;
    var itemSheet = tabEntries[t].sheet;
    if (itemSheet.getIndex() !== targetPos) {
      ss.setActiveSheet(itemSheet);
      ss.moveActiveSheet(targetPos);
    }
  }
}

function findOrCreateKelurahanTabFast(ss, kecName, kelName) {
  var desiredBase = sanitizeTabTitle(kelName || kecName);
  var disambiguated = sanitizeTabTitle(
    (kelName || kecName) + " (" + kecName + ")",
  );
  var kecLower = String(kecName || "")
    .trim()
    .toLowerCase();

  var directMatch = ss.getSheetByName(desiredBase);
  if (directMatch && desiredBase !== MASTER_TAB_NAME && desiredBase !== "Sheet1") {
    var directExplicitOwner = getSheetExplicitOwnerKecamatan(directMatch);
    if (!directExplicitOwner && directMatch.getLastRow() <= 1) {
      try {
        if (typeof directMatch.addDeveloperMetadata === "function") {
          directMatch.addDeveloperMetadata("kecamatan", kecName);
        }
      } catch (ignoreAdoptMeta) {}
      return { sheet: directMatch, created: false };
    }
    if (getSheetOwnerKecamatan(directMatch).toLowerCase() === kecLower) {
      return { sheet: directMatch, created: false };
    }
  }

  var directDisambig = ss.getSheetByName(disambiguated);
  if (directDisambig) {
    if (getSheetOwnerKecamatan(directDisambig).toLowerCase() === kecLower) {
      return { sheet: directDisambig, created: false };
    }
  }

  var existingSheets = ss.getSheets();
  for (var i = 0; i < existingSheets.length; i++) {
    var sh = existingSheets[i];
    var shName = sh.getName();
    if (shName === MASTER_TAB_NAME || shName === "Sheet1") continue;
    var ownerLower = getSheetOwnerKecamatan(sh).toLowerCase();
    if (
      ownerLower === kecLower &&
      (shName.toLowerCase() === desiredBase.toLowerCase() ||
        shName.toLowerCase() === disambiguated.toLowerCase())
    ) {
      return { sheet: sh, created: false };
    }
  }

  var finalTitle = directMatch ? disambiguated : desiredBase;
  if (ss.getSheetByName(finalTitle)) {
    finalTitle = sanitizeTabTitle(finalTitle + " " + Date.now().toString().slice(-3));
  }
  var newSheet = ss.insertSheet(finalTitle);
  try {
    if (typeof newSheet.addDeveloperMetadata === "function") {
      newSheet.addDeveloperMetadata("kecamatan", kecName);
    }
  } catch (ignoreAddMeta) {}
  formatRekapTabHeader(newSheet);
  return { sheet: newSheet, created: true };
}

function syncAndSortAllTabs(ss) {
  var master = getOrCreateMasterTabFast(ss);
  normalizeSheetDesignAndSort(master);

  var allSheets = ss.getSheets();
  for (var i = 0; i < allSheets.length; i++) {
    var sh = allSheets[i];
    if (sh.getName() === MASTER_TAB_NAME) continue;
    normalizeSheetDesignAndSort(sh);
  }
  sortTabBarByKecamatan(ss, master);
}

function openOrCreateRekapSpreadsheetFast(rootFolder) {
  if (typeof SpreadsheetApp === "undefined") {
    return { ok: false, error: "SpreadsheetApp tidak tersedia." };
  }
  if (!rootFolder || typeof rootFolder.getFilesByName !== "function") {
    rootFolder = DriveApp.getFolderById(DEFAULT_ROOT_FOLDER_ID);
  }
  var sheetFile = null;
  var existing = rootFolder.getFilesByName(SHEET_NAME);
  if (existing.hasNext()) {
    sheetFile = existing.next();
  }
  var ss;
  var created = false;
  if (sheetFile) {
    ss = SpreadsheetApp.openById(sheetFile.getId());
  } else {
    ss = SpreadsheetApp.create(SHEET_NAME);
    var createdFile = DriveApp.getFileById(ss.getId());
    createdFile.moveTo(rootFolder);
    created = true;
  }
  var master = getOrCreateMasterTabFast(ss);
  return {
    ok: true,
    ss: ss,
    sheet: master,
    sheetUrl: ss.getUrl(),
    sheetName: SHEET_NAME,
    created: created,
  };
}

function ensureRekapSheet(rootFolder) {
  var res = openOrCreateRekapSpreadsheetFast(rootFolder);
  if (!res.ok || !res.ss) return res;
  syncAndSortAllTabs(res.ss);
  return res;
}

function upsertScanRow(sheet, rowValues, rowObj) {
  var numCols = REKAP_COLUMNS.length;
  var lastRow = sheet.getLastRow();
  if (rowObj && rowObj.overwritten && lastRow >= 2) {
    var targetNameLower = String(rowObj.fileName || "").trim().toLowerCase();
    var targetKecLower = String(rowValues[9] || "").trim().toLowerCase();
    var targetKelLower = String(rowValues[10] || "").trim().toLowerCase();
    var oldUrls = Array.isArray(rowObj.oldFileUrls) ? rowObj.oldFileUrls : [];
    var dataRange = sheet.getRange(2, 1, lastRow - 1, numCols);
    var values = dataRange.getValues();
    for (var r = values.length - 1; r >= 0; r--) {
      var rUrl = String(values[r][12] || "").trim();
      var rNameLower = String(values[r][2] || "").trim().toLowerCase();
      var rKecLower = String(values[r][9] || "").trim().toLowerCase();
      var rKelLower = String(values[r][10] || "").trim().toLowerCase();
      var urlMatched = rUrl && oldUrls.indexOf(rUrl) !== -1;
      var pathMatched =
        targetNameLower &&
        rNameLower === targetNameLower &&
        rKecLower === targetKecLower &&
        rKelLower === targetKelLower;
      if (urlMatched || pathMatched) {
        var updated = rowValues.slice();
        updated[0] = values[r][0] || r + 1;
        var rowIndex = r + 2;
        sheet.getRange(rowIndex, 1, 1, numCols).setValues([updated]);
        styleAppendedDataRow(sheet, rowIndex);
        return;
      }
    }
  }
  sheet.appendRow(rowValues);
  styleAppendedDataRow(sheet, sheet.getLastRow());
}

function appendScanRowToSheet(rootFolder, rowObj) {
  try {
    var ensured = openOrCreateRekapSpreadsheetFast(rootFolder);
    if (!ensured.ok || !ensured.ss || !ensured.sheet) {
      return { logged: false, error: ensured.error };
    }
    var ss = ensured.ss;
    var master = ensured.sheet;
    var kecName = String(rowObj.kecamatan || "").trim() || "Tanpa Kecamatan";
    var kelName = String(rowObj.kelurahan || "").trim();

    removeLegacyOperatorColumn(master);
    if (typeof master.setTabColor === "function") {
      master.setTabColor(null);
    }

    var nextMasterNo = Math.max(1, master.getLastRow());
    var rowValues = [
      nextMasterNo,
      new Date().toLocaleString("id-ID"),
      rowObj.fileName || "",
      rowObj.nomorSu || "",
      rowObj.tahunSu || "",
      rowObj.kodeHak || "",
      rowObj.nomorHak || "",
      rowObj.nib || "",
      rowObj.luasTanah || "",
      kecName,
      kelName,
      rowObj.pageCount || 1,
      rowObj.fileUrl || "",
      rowObj.folderName || "",
    ];

    upsertScanRow(master, rowValues, rowObj);

    var kelTabRes = findOrCreateKelurahanTabFast(ss, kecName, kelName);
    var kelTab = kelTabRes.sheet;
    if (!kelTabRes.created) {
      removeLegacyOperatorColumn(kelTab);
      if (typeof kelTab.setTabColor === "function") {
        kelTab.setTabColor(null);
      }
      if (kelTab.getLastRow() === 0) {
        formatRekapTabHeader(kelTab);
      }
    }
    var kelRowValues = rowValues.slice();
    kelRowValues[0] = Math.max(1, kelTab.getLastRow());
    upsertScanRow(kelTab, kelRowValues, rowObj);

    if (kelTabRes.created || ensured.created) {
      sortTabBarByKecamatan(ss, master);
    }

    return { logged: true, sheetUrl: ensured.sheetUrl };
  } catch (err) {
    return {
      logged: false,
      error: err && err.message ? err.message : String(err),
    };
  }
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, error: "Payload kosong." });
    }
    var body = JSON.parse(e.postData.contents);
    if (OPTIONAL_SHARED_SECRET && body.secret !== OPTIONAL_SHARED_SECRET) {
      return jsonResponse({ ok: false, error: "Secret tidak cocok." });
    }

    var rootFolderId = String(body.rootFolderId || DEFAULT_ROOT_FOLDER_ID).trim();

    if (body.action === "verify") {
      var verifyFolder = DriveApp.getFolderById(rootFolderId);
      var foundSheetUrl = undefined;
      var existingSheet = verifyFolder.getFilesByName(SHEET_NAME);
      if (existingSheet.hasNext()) {
        foundSheetUrl = existingSheet.next().getUrl();
      }
      return jsonResponse({
        ok: true,
        verified: true,
        nestedSupported: true,
        explorerSupported: true,
        dedupSupported: true,
        conflictSupported: true,
        sheetSupported: true,
        service: "SU-Scanner Drive Uploader",
        folderId: verifyFolder.getId(),
        folderName: verifyFolder.getName(),
        folderUrl: verifyFolder.getUrl(),
        sheetUrl: foundSheetUrl,
      });
    }

    if (body.action === "init_sheet") {
      var initRoot = DriveApp.getFolderById(rootFolderId);
      var sheetRes = ensureRekapSheet(initRoot);
      if (!sheetRes.ok) {
        return jsonResponse({
          ok: false,
          error: sheetRes.error || "Gagal menyiapkan Google Sheets.",
        });
      }
      return jsonResponse({
        ok: true,
        supported: true,
        sheetUrl: sheetRes.sheetUrl,
        sheetName: sheetRes.sheetName,
        existed: !sheetRes.created,
        folderUrl: initRoot.getUrl(),
      });
    }

    if (body.action === "exists") {
      var kecCheck = normalizeKecamatanTitle(body.kecamatan);
      var kelCheck = normalizeKelurahanTitle(body.kelurahan);
      var fname = String(body.filename || "").trim();
      var rootCheck = DriveApp.getFolderById(rootFolderId);
      var kecFolder = kecCheck
        ? findSubfolder(rootCheck, kecCheck, normalizeKecamatanTitle)
        : null;
      var targetCheck = kecFolder
        ? kelCheck
          ? findSubfolder(kecFolder, kelCheck, normalizeKelurahanTitle)
          : kecFolder
        : null;
      if (!targetCheck || !fname) {
        return jsonResponse({
          ok: true,
          supported: true,
          exists: false,
          count: 0,
          matches: [],
        });
      }
      var found = findMatchingFilesInFolder(targetCheck, fname).map(
        function (f) {
          return {
            id: f.getId(),
            name: f.getName(),
            url: f.getUrl(),
            sizeBytes: f.getSize(),
            updatedAt: f.getLastUpdated().toISOString(),
          };
        },
      );
      return jsonResponse({
        ok: true,
        supported: true,
        exists: found.length > 0,
        count: found.length,
        matches: found,
        folderName: targetCheck.getName(),
        folderUrl: targetCheck.getUrl(),
      });
    }

    if (body.action === "explore") {
      var folderToOpen = DriveApp.getFolderById(
        String(body.folderId || rootFolderId).trim(),
      );
      var query = String(body.query || "").trim().toLowerCase();
      var items = [];
      var subfolders = folderToOpen.getFolders();
      while (subfolders.hasNext() && items.length < 180) {
        var sf = subfolders.next();
        if (!query || sf.getName().toLowerCase().indexOf(query) !== -1) {
          items.push({
            id: sf.getId(),
            name: sf.getName(),
            kind: "folder",
            mimeType: "application/vnd.google-apps.folder",
            url: sf.getUrl(),
            updatedAt: sf.getLastUpdated().toISOString(),
          });
        }
      }
      var files = folderToOpen.getFiles();
      while (files.hasNext() && items.length < 180) {
        var fl = files.next();
        if (!query || fl.getName().toLowerCase().indexOf(query) !== -1) {
          items.push({
            id: fl.getId(),
            name: fl.getName(),
            kind: "file",
            mimeType: fl.getMimeType(),
            url: fl.getUrl(),
            sizeBytes: fl.getSize(),
            updatedAt: fl.getLastUpdated().toISOString(),
          });
        }
      }
      return jsonResponse({
        ok: true,
        supported: true,
        folderId: folderToOpen.getId(),
        folderName: folderToOpen.getName(),
        folderUrl: folderToOpen.getUrl(),
        items: items,
      });
    }

    if (body.action === "rename") {
      var fileToRename = DriveApp.getFileById(String(body.fileId || "").trim());
      var nextName = String(body.newFilename || "")
        .replace(/[<>:"/\\|?*]/g, "_")
        .trim();
      if (!nextName) {
        return jsonResponse({ ok: false, error: "Nama file baru wajib diisi." });
      }
      fileToRename.setName(nextName);
      return jsonResponse({
        ok: true,
        supported: true,
        fileId: fileToRename.getId(),
        fileName: fileToRename.getName(),
        fileUrl: fileToRename.getUrl(),
      });
    }

    if (body.action === "move") {
      var fileToMove = DriveApp.getFileById(String(body.fileId || "").trim());
      var moveRoot = DriveApp.getFolderById(rootFolderId);
      var dstKec = normalizeKecamatanTitle(body.targetKecamatan);
      var dstKel = normalizeKelurahanTitle(body.targetKelurahan);
      if (!dstKec) {
        return jsonResponse({
          ok: false,
          error: "Kecamatan tujuan wajib diisi.",
        });
      }
      var dstKecRes = findOrCreateSubfolder(
        moveRoot,
        dstKec,
        normalizeKecamatanTitle,
      );
      var dstKelRes = dstKel
        ? findOrCreateSubfolder(
            dstKecRes.folder,
            dstKel,
            normalizeKelurahanTitle,
          )
        : null;
      var dstFolder = dstKelRes ? dstKelRes.folder : dstKecRes.folder;
      fileToMove.moveTo(dstFolder);
      return jsonResponse({
        ok: true,
        supported: true,
        fileId: fileToMove.getId(),
        fileName: fileToMove.getName(),
        folderId: dstFolder.getId(),
        folderName: dstKelRes
          ? dstKecRes.folder.getName() + " / " + dstKelRes.folder.getName()
          : dstKecRes.folder.getName(),
        folderUrl: dstFolder.getUrl(),
      });
    }

    var kecamatan = normalizeKecamatanTitle(body.kecamatan);
    var kelurahan = normalizeKelurahanTitle(body.kelurahan);
    var filename = String(body.filename || "")
      .replace(/[<>:"/\\|?*]/g, "_")
      .trim();
    var pdfBase64 = String(body.pdfBase64 || "");
    var conflictPolicy = String(body.conflictPolicy || "revision");

    if (!kecamatan) {
      return jsonResponse({
        ok: false,
        error: "Nama Kecamatan wajib diisi untuk menentukan subfolder Drive.",
      });
    }
    if (!filename || !pdfBase64) {
      return jsonResponse({
        ok: false,
        error: "Nama file dan isi PDF base64 wajib tersedia.",
      });
    }

    var rootFolder = DriveApp.getFolderById(rootFolderId);
    var kecResult = findOrCreateSubfolder(
      rootFolder,
      kecamatan,
      normalizeKecamatanTitle,
    );
    var kelResult = kelurahan
      ? findOrCreateSubfolder(
          kecResult.folder,
          kelurahan,
          normalizeKelurahanTitle,
        )
      : null;
    var targetFolder = kelResult ? kelResult.folder : kecResult.folder;
    var kecName = kecResult.folder.getName();
    var kelName = kelResult ? kelResult.folder.getName() : undefined;

    var existingMatches = findMatchingFilesInFolder(targetFolder, filename);
    if (existingMatches.length > 0 && conflictPolicy === "skip") {
      var kept = existingMatches[0];
      return jsonResponse({
        ok: true,
        nestedSupported: true,
        skipped: true,
        provider: "apps-script",
        fileId: kept.getId(),
        fileName: kept.getName(),
        fileUrl: kept.getUrl(),
        folderId: targetFolder.getId(),
        folderName: kelName ? kecName + " / " + kelName : kecName,
        folderUrl: targetFolder.getUrl(),
        folderCreated: false,
        kecamatanName: kecName,
        kecamatanCreated: kecResult.created,
        kelurahanName: kelName,
        kelurahanCreated: kelResult ? kelResult.created : false,
      });
    }

    var finalFilename = filename;
    var overwritten = false;
    var oldFileUrls = [];
    if (existingMatches.length > 0) {
      if (conflictPolicy === "overwrite") {
        for (var idx = 0; idx < existingMatches.length; idx++) {
          try {
            var oldUrl = existingMatches[idx].getUrl();
            if (oldUrl) oldFileUrls.push(oldUrl);
          } catch (ignoreOldUrl) {}
          existingMatches[idx].setTrashed(true);
        }
        overwritten = true;
      } else {
        finalFilename = nextRevisionFilename(targetFolder, filename);
      }
    }

    var blob = Utilities.newBlob(
      Utilities.base64Decode(pdfBase64),
      "application/pdf",
      finalFilename,
    );
    var file = targetFolder.createFile(blob);

    var sheetInfo = { logged: false };
    if (body.sheetMeta && body.sheetMeta.logToSheet !== false) {
      sheetInfo = appendScanRowToSheet(rootFolder, {
        fileName: file.getName(),
        fileUrl: file.getUrl(),
        overwritten: overwritten,
        oldFileUrls: oldFileUrls,
        folderName: kelName ? kecName + " / " + kelName : kecName,
        kecamatan: kecName,
        kelurahan: kelName || "",
        nomorSu: body.sheetMeta.nomorSu || "",
        tahunSu: body.sheetMeta.tahunSu || "",
        kodeHak: body.sheetMeta.kodeHak || "",
        nomorHak: body.sheetMeta.nomorHak || "",
        nib: body.sheetMeta.nib || "",
        luasTanah: body.sheetMeta.luasTanah || "",
        pageCount: body.sheetMeta.pageCount || 1,
      });
    }

    return jsonResponse({
      ok: true,
      nestedSupported: true,
      overwritten: overwritten,
      sheetLogged: Boolean(sheetInfo.logged),
      sheetUrl: sheetInfo.sheetUrl || undefined,
      sheetError: sheetInfo.error || undefined,
      provider: "apps-script",
      fileId: file.getId(),
      fileName: file.getName(),
      fileUrl: file.getUrl(),
      folderId: targetFolder.getId(),
      folderName: kelName ? kecName + " / " + kelName : kecName,
      folderUrl: targetFolder.getUrl(),
      folderCreated: kelResult ? kelResult.created : kecResult.created,
      kecamatanName: kecName,
      kecamatanCreated: kecResult.created,
      kelurahanName: kelName,
      kelurahanCreated: kelResult ? kelResult.created : false,
    });
  } catch (err) {
    return jsonResponse({
      ok: false,
      error: err && err.message ? err.message : String(err),
    });
  }
}

function doGet() {
  return jsonResponse({
    ok: true,
    nestedSupported: true,
    explorerSupported: true,
    dedupSupported: true,
    conflictSupported: true,
    sheetSupported: true,
    service: "SU-Scanner Drive Uploader",
    defaultRootFolderId: DEFAULT_ROOT_FOLDER_ID,
  });
}
