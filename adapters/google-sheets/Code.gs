/**
 * Vinisa (විනිස) — Google Sheets Apps Script Receiver (Low-Volume Setup)
 *
 * Receives "payloadFormat": "flat" POST requests from Vinisa CLI and appends
 * rows into a tab named after `r.tabName || r.project` (auto-creating tabs + headers).
 *
 * Note: Google Apps Script Web Apps do not expose custom HTTP headers in doPost(e),
 * so the API key is validated from `?apiKey=...` query param (recommended via
 * VINISA_SYNC_URL in .env) or `apiKey` in the JSON body.
 */

const API_KEY = "CHANGE_ME_TO_A_LONG_RANDOM_SECRET";

// Optional security guards:
// Leave ALLOWED_TABS empty to allow any tab (up to MAX_TABS).
const ALLOWED_TABS = [];
const MAX_TABS = 50;

const HEADERS = [
  "timestamp",
  "project",
  "branch",
  "commitSha",
  "riskLevel",
  "mode",
  "file",
  "lines",
  "symbol",
  "question",
  "answer",
  "skipped",
  "needsReview",
  "wordCount",
  "diffHash",
  "skillLevel",
];

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function escapeFormula(value) {
  var str = String(value === undefined || value === null ? "" : value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

function sanitizeTabName(name) {
  // Google Sheets forbids : \ / ? * [ ] and limits tab names to 100 chars.
  var cleaned = String(name || "default")
    .replace(/[:\\/?*\[\]]/g, "-")
    .replace(/^'+|'+$/g, "")
    .trim()
    .slice(0, 100);
  if (!cleaned || cleaned.toLowerCase() === "history") {
    return "default";
  }
  return cleaned;
}

function getOrCreateProjectSheet(ss, targetTabName) {
  var tabName = sanitizeTabName(targetTabName);

  if (ALLOWED_TABS.length > 0 && ALLOWED_TABS.indexOf(tabName) === -1) {
    throw new Error("Tab not allowed: " + tabName);
  }

  var sheet = ss.getSheetByName(tabName);
  if (!sheet) {
    if (ss.getSheets().length >= MAX_TABS) {
      throw new Error("MAX_TABS limit (" + MAX_TABS + ") reached.");
    }
    sheet = ss.insertSheet(tabName);
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight("bold");
  } else if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight("bold");
  } else {
    // Fill in any missing column headings in row 1 without overwriting existing custom labels.
    var row1 = sheet.getRange(1, 1, 1, HEADERS.length).getValues()[0];
    var changed = false;
    for (var i = 0; i < HEADERS.length; i++) {
      if (String(row1[i] || "").trim() === "") {
        row1[i] = HEADERS[i];
        changed = true;
      }
    }
    if (changed) {
      sheet.getRange(1, 1, 1, HEADERS.length).setValues([row1]).setFontWeight("bold");
      sheet.setFrozenRows(1);
    }
  }
  return sheet;
}

function doGet() {
  return jsonResponse({ ok: true, service: "vinisa-google-sheets" });
}

function doPost(e) {
  var bodyText = (e && e.postData && e.postData.contents) ? e.postData.contents : "{}";
  var payload;
  try {
    payload = JSON.parse(bodyText);
  } catch (err) {
    return jsonResponse({ ok: false, error: "Invalid JSON body" });
  }

  var providedKey = (e && e.parameter && e.parameter.apiKey) ? e.parameter.apiKey : payload.apiKey;
  if (!API_KEY || API_KEY === "CHANGE_ME_TO_A_LONG_RANDOM_SECRET" || providedKey !== API_KEY) {
    return jsonResponse({ ok: false, error: "Unauthorized: invalid apiKey" });
  }

  var rows = Array.isArray(payload.rows) ? payload.rows : [];
  if (rows.length === 0) {
    return jsonResponse({ ok: true, inserted: 0 });
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    // Group rows by explicit tabName (or project fallback) so one request can target multiple tabs.
    var byTab = {};
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i] || {};
      var proj = String(r.project || "default");
      var tab = String(r.tabName || payload.tabName || proj);
      if (!byTab[tab]) byTab[tab] = [];
      byTab[tab].push([
        escapeFormula(r.timestamp || ""),
        escapeFormula(proj),
        escapeFormula(r.branch || ""),
        escapeFormula(r.commitSha || ""),
        escapeFormula(r.riskLevel || ""),
        escapeFormula(r.mode || ""),
        escapeFormula(r.file || ""),
        escapeFormula(r.lines || ""),
        escapeFormula(r.symbol || ""),
        escapeFormula(r.question || ""),
        escapeFormula(r.answer || ""),
        Boolean(r.skipped),
        Boolean(r.needsReview),
        Number(r.wordCount || 0),
        escapeFormula(r.diffHash || ""),
        escapeFormula(r.skillLevel || ""),
      ]);
    }

    var inserted = 0;
    var tabs = [];
    for (var tabKey in byTab) {
      if (!Object.prototype.hasOwnProperty.call(byTab, tabKey)) continue;
      var sheet = getOrCreateProjectSheet(ss, tabKey);
      var values = byTab[tabKey];
      var startRow = sheet.getLastRow() + 1;
      sheet.getRange(startRow, 1, values.length, HEADERS.length).setValues(values);
      inserted += values.length;
      tabs.push(sheet.getName());
    }

    return jsonResponse({ ok: true, inserted: inserted, tabs: tabs });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err.message || err) });
  } finally {
    lock.releaseLock();
  }
}
