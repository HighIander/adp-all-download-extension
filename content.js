(() => {
  "use strict";

  const CFG = {
    uiBottomPx: 16,
    waitAfterClickMs: 250,
    waitAfterPageMs: 900,
    tableWaitMs: 20000,
    captureTimeoutMs: 10000,
    maxPages: 1000,
    rowPauseMs: 120,
    pendingResumeKey: "adpBulkDownloaderPendingResume",
    pendingResumeMaxAgeMs: 2 * 60 * 1000
  };

  const state = {
    running: false,
    abortRequested: false,
    ui: null,
    usedNames: new Set(),
    diagnostics: [],
    lastDiagnosticReport: ""
  };

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function readPendingResume() {
    try {
      const raw = window.sessionStorage.getItem(CFG.pendingResumeKey);
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw);
      const createdAt = Number(parsed.createdAt || 0);
      if (!createdAt || Date.now() - createdAt > CFG.pendingResumeMaxAgeMs) {
        window.sessionStorage.removeItem(CFG.pendingResumeKey);
        return null;
      }
      return {
        createdAt,
        fromDateIso: typeof parsed.fromDateIso === "string" ? parsed.fromDateIso : "",
        toDateIso: typeof parsed.toDateIso === "string" ? parsed.toDateIso : "",
        attempts: Number.isFinite(Number(parsed.attempts)) ? Number(parsed.attempts) : 0
      };
    } catch (_error) {
      return null;
    }
  }

  function writePendingResume(fromDate, toDate) {
    try {
      const existing = readPendingResume();
      const payload = {
        createdAt: Date.now(),
        fromDateIso: fromDate && fromDate.iso ? fromDate.iso : "",
        toDateIso: toDate && toDate.iso ? toDate.iso : "",
        attempts: existing ? existing.attempts + 1 : 1
      };
      window.sessionStorage.setItem(CFG.pendingResumeKey, JSON.stringify(payload));
    } catch (_error) {
      // Session storage may be unavailable in hardened browser configurations.
    }
  }

  function clearPendingResume() {
    try {
      window.sessionStorage.removeItem(CFG.pendingResumeKey);
    } catch (_error) {
      // Session storage may be unavailable in hardened browser configurations.
    }
  }

  function cleanText(value) {
    return String(value || "")
      .replace(/[\u2191\u2193\u2195\u25b2\u25bc]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function normalizeHeader(value) {
    return cleanText(value)
      .toLowerCase()
      .replace(/[.:]/g, "")
      .replace(/\s+/g, " ");
  }

  function isVisible(element) {
    if (!element || !(element instanceof Element)) {
      return false;
    }
    const style = window.getComputedStyle(element);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function isDisabled(element) {
    if (!element) {
      return true;
    }
    const disabledAttr = element.getAttribute("disabled");
    const ariaDisabled = element.getAttribute("aria-disabled");
    const className = String(element.className || "").toLowerCase();
    const style = window.getComputedStyle(element);
    return Boolean(
      element.disabled ||
      disabledAttr !== null ||
      ariaDisabled === "true" ||
      className.includes("disabled") ||
      style.pointerEvents === "none"
    );
  }

  function parseGermanDate(text) {
    const match = String(text || "").match(/(\d{1,2})\.(\d{1,2})\.(\d{4})/);
    if (!match) {
      return null;
    }
    const day = Number(match[1]);
    const month = Number(match[2]);
    const year = Number(match[3]);
    if (!Number.isInteger(day) || !Number.isInteger(month) || !Number.isInteger(year)) {
      return null;
    }
    if (year < 1900 || month < 1 || month > 12 || day < 1 || day > 31) {
      return null;
    }
    return {
      day,
      month,
      year,
      key: year * 10000 + month * 100 + day,
      iso: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
    };
  }

  function parseIsoDate(value) {
    const match = String(value || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) {
      return null;
    }
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    return {
      day,
      month,
      year,
      key: year * 10000 + month * 100 + day,
      iso: `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`
    };
  }

  function safeFilePart(value, fallback = "unnamed") {
    const cleaned = cleanText(value)
      .replace(/[\\/:*?"<>|]+/g, "_")
      .replace(/[\u0000-\u001f\u007f]+/g, "_")
      .replace(/\s+/g, "_")
      .replace(/_+/g, "_")
      .replace(/^_+|_+$/g, "");
    return cleaned || fallback;
  }

  function stripExtension(fileName) {
    return String(fileName || "").replace(/\.[A-Za-z0-9]{1,8}$/u, "");
  }

  function getExtensionFromContentType(contentType) {
    const type = String(contentType || "").toLowerCase();
    if (type.includes("pdf")) return "pdf";
    if (type.includes("zip")) return "zip";
    if (type.includes("json")) return "json";
    if (type.includes("xml")) return "xml";
    if (type.includes("msword")) return "doc";
    if (type.includes("wordprocessingml")) return "docx";
    if (type.includes("spreadsheetml")) return "xlsx";
    if (type.includes("excel")) return "xls";
    if (type.includes("text/plain")) return "txt";
    return "pdf";
  }

  function getExtensionFromUrl(url) {
    try {
      const path = new URL(url, location.href).pathname;
      const match = path.match(/\.([A-Za-z0-9]{1,8})$/);
      if (match) {
        return match[1].toLowerCase();
      }
    } catch (_error) {
      // Fall through to default.
    }
    return "pdf";
  }

  function parseContentDispositionFilename(header) {
    const value = String(header || "");
    const encoded = value.match(/filename\*\s*=\s*(?:UTF-8''|)([^;]+)/i);
    if (encoded) {
      try {
        return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, ""));
      } catch (_error) {
        return encoded[1].trim().replace(/^"|"$/g, "");
      }
    }
    const plain = value.match(/filename\s*=\s*("[^"]+"|[^;]+)/i);
    if (plain) {
      return plain[1].trim().replace(/^"|"$/g, "");
    }
    return "";
  }

  function makeUniqueName(name) {
    const cleaned = safeFilePart(stripExtension(name), "adp_document");
    const extensionMatch = String(name || "").match(/\.([A-Za-z0-9]{1,8})$/u);
    const extension = extensionMatch ? extensionMatch[1].toLowerCase() : "pdf";
    let candidate = `${cleaned}.${extension}`;
    let counter = 2;
    while (state.usedNames.has(candidate.toLowerCase())) {
      candidate = `${cleaned}_${counter}.${extension}`;
      counter += 1;
    }
    state.usedNames.add(candidate.toLowerCase());
    return candidate;
  }

  function buildFallbackFileName(rowInfo, ext) {
    const parts = [
      rowInfo.date ? rowInfo.date.iso : "no_date",
      rowInfo.subject || "Document",
      rowInfo.docType || "Type",
      rowInfo.company || "Company",
      rowInfo.personNo || "PersNr"
    ].map((part) => safeFilePart(part, "x"));
    return `${parts.join("_")}.${ext || "pdf"}`;
  }

  function log(message, level = "info") {
    const text = `[${new Date().toLocaleTimeString()}] ${message}`;
    state.diagnostics.push({
      time: new Date().toISOString(),
      level,
      message: String(message || "")
    });

    if (!state.ui || !state.ui.logBox) {
      return;
    }
    const line = document.createElement("div");
    line.textContent = text;
    line.className = `line ${level}`;
    state.ui.logBox.appendChild(line);
    state.ui.logBox.scrollTop = state.ui.logBox.scrollHeight;
    updateDetailsButton();
  }

  function setStatus(message) {
    if (state.ui && state.ui.status) {
      const text = String(message || "");
      state.ui.status.textContent = text.length > 120 ? `${text.slice(0, 117)}…` : text;
      state.ui.status.title = text;
    }
  }

  function updateDetailsButton() {
    if (!state.ui || !state.ui.detailsButton) {
      return;
    }
    const isVisible = state.ui.root.host.classList.contains("adpzip-showlog");
    const shouldShow = state.running || state.diagnostics.length > 0 || Boolean(state.lastDiagnosticReport);
    state.ui.detailsButton.style.display = shouldShow ? "inline-block" : "none";
    state.ui.detailsButton.textContent = isVisible ? "hide details" : "show details";
    state.ui.detailsButton.title = isVisible ? "Hide processing log" : "Show processing log";
  }

  function setBusy(busy) {
    if (!state.ui) {
      return;
    }
    state.ui.button.disabled = busy;
    state.ui.fromDateInput.disabled = busy;
    state.ui.toDateInput.disabled = busy;
    state.ui.cancelButton.style.display = busy ? "inline-block" : "none";
    state.ui.root.host.classList.toggle("adpzip-busy", busy);
    updateDetailsButton();
  }

  async function handleStartError(error) {
    const message = errorMessage(error);
    clearPendingResume();
    state.ui.root.host.classList.add("adpzip-showlog");
    updateDetailsButton();
    log(`Aborted with error: ${message}`, "error");
    setStatus(`Error: ${message}`);
    try {
      await downloadDiagnosticZip("Aborted with error", { error });
    } catch (reportError) {
      log(`Could not create the diagnostic ZIP either: ${errorMessage(reportError)}`, "error");
    }
    setBusy(false);
    state.running = false;
  }

  function installUi() {
    if (document.getElementById("adp-zip-ui-host")) {
      return;
    }

    const host = document.createElement("div");
    host.id = "adp-zip-ui-host";
    host.style.position = "fixed";
    host.style.bottom = `${CFG.uiBottomPx}px`;
    host.style.left = "50%";
    host.style.transform = "translateX(-50%)";
    host.style.zIndex = "2147483647";
    host.style.fontFamily = "Arial, Helvetica, sans-serif";
    const uiParent = document.body || document.documentElement;
    if (!uiParent) {
      return;
    }
    uiParent.appendChild(host);

    const root = host.attachShadow({ mode: "open" });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        .panel {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 8px 10px;
          border: 1px solid rgba(0,0,0,0.25);
          border-radius: 8px;
          background: rgba(255,255,255,0.97);
          box-shadow: 0 4px 16px rgba(0,0,0,0.20);
          color: #111;
          font: 13px/1.35 Arial, Helvetica, sans-serif;
        }
        button {
          border: 1px solid #635b54;
          border-radius: 6px;
          background: #6b625b;
          color: white;
          padding: 7px 10px;
          cursor: pointer;
          font-weight: 700;
          white-space: nowrap;
        }
        #download { background: #4267d5; border-color: #4267d5; }
        button:hover:not(:disabled) { filter: brightness(1.08); }
        button:disabled { opacity: 0.55; cursor: default; }
        input[type="date"] {
          border: 1px solid rgba(0,0,0,0.25);
          border-radius: 6px;
          padding: 6px 7px;
          font: 13px Arial, Helvetica, sans-serif;
        }
        .hint { white-space: nowrap; color: #333; }
        .cancel { display: none; background: #8b1d1d; border-color: #8b1d1d; }
        .secondary {
          background: #f7f7f7;
          border-color: rgba(0,0,0,0.25);
          color: #222;
          font-weight: 600;
        }
        .status { min-width: 190px; max-width: 520px; overflow: hidden; text-overflow: ellipsis; color: #222; white-space: nowrap; }
        .status:empty { display: none; }
        .log {
          display: none;
          position: absolute;
          bottom: calc(100% + 6px);
          left: 50%;
          transform: translateX(-50%);
          width: 560px;
          max-width: calc(100vw - 32px);
          max-height: 240px;
          overflow: auto;
          padding: 8px;
          border: 1px solid rgba(0,0,0,0.25);
          border-radius: 8px;
          background: rgba(255,255,255,0.98);
          box-shadow: 0 4px 16px rgba(0,0,0,0.20);
          font: 12px/1.35 ui-monospace, SFMono-Regular, Consolas, "Liberation Mono", Menlo, monospace;
          color: #111;
        }
        :host(.adpzip-showlog) .log { display: block; }
        .line { margin: 0 0 3px 0; }
        .warn { color: #8a5a00; }
        .error { color: #a00000; }
        .ok { color: #0b6b21; }
      </style>
      <div class="panel">
        <button id="download" type="button">Download all</button>
        <span class="hint">from</span>
        <input id="fromDate" type="date" title="Only include documents dated on or after this date. Leave empty to leave the start open." />
        <span class="hint">to</span>
        <input id="toDate" type="date" title="Only include documents dated on or before this date. Leave empty to leave the end open." />
        <button id="cancel" class="cancel" type="button">Cancel</button>
        <button id="details" class="secondary" type="button" title="Show processing log" style="display:none">show details</button>
        <span id="status" class="status"></span>
      </div>
      <div id="log" class="log"></div>
    `;

    const button = root.getElementById("download");
    const fromDateInput = root.getElementById("fromDate");
    const toDateInput = root.getElementById("toDate");
    const cancelButton = root.getElementById("cancel");
    const detailsButton = root.getElementById("details");
    const status = root.getElementById("status");
    const logBox = root.getElementById("log");

    button.addEventListener("click", () => {
      if (!state.running) {
        startDownload().catch(handleStartError);
      }
    });

    cancelButton.addEventListener("click", () => {
      state.abortRequested = true;
      log("Cancel requested. The current download will finish first.", "warn");
      setStatus("Canceling …");
    });

    detailsButton.addEventListener("click", () => {
      root.host.classList.toggle("adpzip-showlog");
      updateDetailsButton();
    });


    state.ui = { host, root, button, fromDateInput, toDateInput, cancelButton, detailsButton, status, logBox };
    updateDetailsButton();
  }

  function getTextContent(element) {
    return cleanText(element ? element.textContent : "");
  }

  function findBestTable() {
    const candidates = Array.from(document.querySelectorAll("table, [role='table'], [role='grid'], .mat-table, mat-table, .p-datatable-table, .MuiTable-root"));
    let best = null;
    let bestScore = -Infinity;

    for (const candidate of candidates) {
      if (!isVisible(candidate)) {
        continue;
      }
      const text = normalizeHeader(candidate.textContent || "");
      let score = 0;
      if (text.includes("firma")) score += 4;
      if (text.includes("pers")) score += 4;
      if (text.includes("dok")) score += 4;
      if (text.includes("betreff")) score += 4;
      if (text.includes("datum")) score += 5;
      if (text.includes("archivierung")) score += 2;
      if (text.includes("seiten")) score += 2;
      score += Math.min(20, getCandidateRows(candidate).length);
      const rect = candidate.getBoundingClientRect();
      score += Math.min(10, rect.height / 100);
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }

    return bestScore >= 12 ? best : null;
  }

  function getCandidateRows(table) {
    const selectors = [
      "tbody tr",
      "tr[role='row']",
      "mat-row",
      ".mat-row",
      ".mat-mdc-row",
      "[role='row']"
    ];
    const rows = [];
    const seen = new Set();
    for (const selector of selectors) {
      for (const row of table.querySelectorAll(selector)) {
        if (!seen.has(row)) {
          seen.add(row);
          rows.push(row);
        }
      }
    }
    return rows.filter((row) => {
      if (!isVisible(row)) return false;
      if (row.querySelector("th, [role='columnheader']")) return false;
      const text = normalizeHeader(row.textContent || "");
      if (!text || text.includes("zeilen pro seite")) return false;
      return /\d{1,2}\.\d{1,2}\.\d{4}/.test(text);
    });
  }

  function getCells(row) {
    const cells = Array.from(row.querySelectorAll("td, [role='cell'], mat-cell, .mat-cell, .mat-mdc-cell"))
      .filter((cell) => isVisible(cell));
    if (cells.length > 0) {
      return cells;
    }
    return Array.from(row.children).filter((child) => isVisible(child));
  }

  function getHeaderCells(table) {
    const selectors = [
      "thead th",
      "th[role='columnheader']",
      "[role='columnheader']",
      "mat-header-cell",
      ".mat-header-cell",
      ".mat-mdc-header-cell"
    ];
    const headers = [];
    const seen = new Set();
    for (const selector of selectors) {
      for (const header of table.querySelectorAll(selector)) {
        if (!seen.has(header) && isVisible(header)) {
          seen.add(header);
          headers.push(header);
        }
      }
    }
    return headers;
  }

  function getHeaderMap(table) {
    const headers = getHeaderCells(table);
    const map = new Map();
    headers.forEach((header, index) => {
      const normalized = normalizeHeader(header.textContent || "");
      if (normalized.includes("firma")) map.set("company", index);
      if (normalized.includes("pers")) map.set("personNo", index);
      if (normalized.includes("dok")) map.set("docType", index);
      if (normalized.includes("betreff")) map.set("subject", index);
      if (normalized === "datum" || normalized.includes("datum")) map.set("date", index);
      if (normalized.includes("archivierung")) map.set("archiveDate", index);
      if (normalized.includes("seiten")) map.set("pages", index);
    });

    // Fallback for the table layout shown in the screenshot: first column is an expand arrow.
    if (!map.has("company")) map.set("company", 1);
    if (!map.has("personNo")) map.set("personNo", 2);
    if (!map.has("docType")) map.set("docType", 3);
    if (!map.has("subject")) map.set("subject", 4);
    if (!map.has("date")) map.set("date", 5);
    if (!map.has("archiveDate")) map.set("archiveDate", 6);
    if (!map.has("pages")) map.set("pages", 7);
    return map;
  }

  function getCellText(cells, map, key) {
    const index = map.get(key);
    if (typeof index === "number" && cells[index]) {
      return getTextContent(cells[index]);
    }
    return "";
  }

  function extractRows(table) {
    const map = getHeaderMap(table);
    const rows = getCandidateRows(table);
    return rows.map((row, index) => {
      const cells = getCells(row);
      const dateText = getCellText(cells, map, "date") || getTextContent(row);
      const parsedDate = parseGermanDate(dateText);
      return {
        element: row,
        index,
        cells,
        company: getCellText(cells, map, "company"),
        personNo: getCellText(cells, map, "personNo"),
        docType: getCellText(cells, map, "docType"),
        subject: getCellText(cells, map, "subject"),
        date: parsedDate,
        pages: getCellText(cells, map, "pages")
      };
    });
  }

  function hasUsableDocumentList() {
    const table = findBestTable();
    if (!table) {
      return false;
    }
    const rows = extractRows(table);
    const urls = collectOrderedDownloadUrlsFromElement(table);
    return rows.length > 0 || urls.length > 0;
  }

  function findAllDocumentsEntryButton() {
    const candidates = [];
    for (const element of Array.from(document.querySelectorAll("button, [role='button'], a[href]"))) {
      if (!isVisible(element) || isDisabled(element)) {
        continue;
      }
      const visibleText = normalizeHeader(element.textContent || "");
      const semanticText = getButtonSemanticText(element);
      const text = `${visibleText} ${semanticText}`;
      const matchesAllDocuments = /\balle\s+dokumente\b/i.test(text) || /\ball\s+documents\b/i.test(text);
      if (!matchesAllDocuments) {
        continue;
      }

      const rect = element.getBoundingClientRect();
      let score = 0;
      if (/\balle\s+dokumente\b/i.test(visibleText) || /\ball\s+documents\b/i.test(visibleText)) score += 20;
      if (/\(\s*\d+\s*\)|\b\d+\b/.test(visibleText)) score += 5;
      if (rect.width >= 80 && rect.height >= 24) score += 3;
      score -= Math.min(10, Math.abs((rect.top + rect.height / 2) - (window.innerHeight / 2)) / 120);
      candidates.push({ element, score });
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates.length ? candidates[0].element : null;
  }

  async function maybeOpenAllDocumentsView(fromDate, toDate) {
    if (hasUsableDocumentList()) {
      return;
    }

    const allDocumentsButton = findAllDocumentsEntryButton();
    if (!allDocumentsButton) {
      return;
    }

    log("Opening the all-documents view …");
    writePendingResume(fromDate, toDate);
    allDocumentsButton.scrollIntoView({ block: "center", inline: "center" });
    allDocumentsButton.click();

    const deadline = Date.now() + CFG.tableWaitMs;
    while (Date.now() < deadline) {
      if (hasUsableDocumentList()) {
        clearPendingResume();
        await sleep(CFG.waitAfterPageMs);
        return;
      }
      await sleep(250);
    }
  }

  async function waitForTable() {
    const deadline = Date.now() + CFG.tableWaitMs;
    while (Date.now() < deadline) {
      const table = findBestTable();
      if (table) {
        const rows = extractRows(table);
        const urls = collectOrderedDownloadUrlsFromElement(table);
        if (rows.length > 0 || urls.length > 0) {
          return table;
        }
      }
      await sleep(250);
    }
    throw new Error("No matching ADP document list found. Neither table rows nor DocDownload links were detected.");
  }

  function tableSignature() {
    const table = findBestTable();
    const rows = table ? extractRows(table) : [];
    const urls = table ? collectOrderedDownloadUrlsFromElement(table) : [];
    const rowText = rows.length
      ? rows.slice(0, 3).map((row) => getTextContent(row.element)).join(" | ")
      : urls.slice(0, 5).map((url) => {
        try {
          const parsed = new URL(url, location.href);
          return `${parsed.pathname}?docid=${parsed.searchParams.get("docid") || ""}`;
        } catch (_error) {
          return String(url).slice(0, 160);
        }
      }).join(" | ");
    const range = getPaginatorRange(findPaginator());
    const rangeText = range ? `${range.start}-${range.end}/${range.total}` : "";
    return `${rows.length}/${urls.length}::${rowText}::${rangeText}`;
  }

  async function waitForTableChange(previousSignature) {
    const deadline = Date.now() + CFG.tableWaitMs;
    while (Date.now() < deadline) {
      await sleep(250);
      const signature = tableSignature();
      if (signature && signature !== previousSignature) {
        await sleep(CFG.waitAfterPageMs);
        return true;
      }
    }
    return false;
  }

  function findSmallestRangeElement(root = document) {
    const rangePattern = /(\d+)\s*[-–]\s*(\d+)\s*(?:von|of)\s*(\d+)/i;
    const candidates = Array.from(root.querySelectorAll("*"))
      .filter((element) => {
        if (!isVisible(element)) return false;
        const text = cleanText(element.textContent || "");
        if (!rangePattern.test(text)) return false;
        // Very large wrapper nodes usually also contain the whole application text.
        // They are useful as a fallback but should not win over the real paginator label.
        return text.length < 2500;
      })
      .map((element) => {
        const rect = element.getBoundingClientRect();
        const text = cleanText(element.textContent || "");
        return { element, text, area: Math.max(1, rect.width * rect.height), textLength: text.length };
      })
      .sort((a, b) => (a.textLength - b.textLength) || (a.area - b.area));

    return candidates.length ? candidates[0].element : null;
  }

  function findPaginator() {
    const rangeElement = findSmallestRangeElement(document);
    if (rangeElement) {
      let current = rangeElement;
      while (current && current !== document.body && current !== document.documentElement) {
        const buttons = Array.from(current.querySelectorAll("button, [role='button'], a[href]"))
          .filter((button) => isVisible(button));
        if (buttons.length >= 2) {
          return current;
        }
        current = current.parentElement;
      }
      return rangeElement.parentElement || rangeElement;
    }

    const selector = [
      "mat-paginator",
      ".mat-paginator",
      ".mat-mdc-paginator",
      "[class*='paginator' i]",
      "[class*='pagination' i]",
      "[aria-label*='pagination' i]",
      "[aria-label*='pagin' i]",
      "[aria-label*='seite' i]",
      "nav",
      "footer"
    ].join(",");

    const candidates = Array.from(document.querySelectorAll(selector));
    let best = null;
    let bestScore = -Infinity;
    for (const candidate of candidates) {
      if (!isVisible(candidate)) continue;
      const rawText = candidate.textContent || "";
      const text = normalizeHeader(rawText);
      const buttons = Array.from(candidate.querySelectorAll("button, [role='button'], a[href]")).filter(isVisible);
      let score = 0;
      if (text.includes("zeilen pro seite")) score += 10;
      if (/\d+\s*[-–]\s*\d+\s*(von|of)\s*\d+/i.test(rawText)) score += 20;
      if (text.includes("rows per page")) score += 8;
      score += Math.min(8, buttons.length);
      const rect = candidate.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.45) score += 2;
      if (cleanText(rawText).length > 1500) score -= 25;
      score -= Math.min(20, rect.height / 200);
      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
    return bestScore >= 10 ? best : null;
  }

  function getPaginatorRange(paginator) {
    const rangePattern = /(\d+)\s*[-–]\s*(\d+)\s*(?:von|of)\s*(\d+)/i;
    const text = paginator ? cleanText(paginator.textContent) : "";
    let match = text.match(rangePattern);
    if (!match) {
      const rangeElement = findSmallestRangeElement(document);
      match = rangeElement ? cleanText(rangeElement.textContent).match(rangePattern) : null;
    }
    if (!match) {
      return null;
    }
    return {
      start: Number(match[1]),
      end: Number(match[2]),
      total: Number(match[3])
    };
  }

  function getButtonSemanticText(button) {
    const values = [
      button.getAttribute("aria-label"),
      button.getAttribute("title"),
      button.getAttribute("data-testid"),
      button.getAttribute("class"),
      button.id,
      button.textContent
    ];
    for (const svg of button.querySelectorAll("svg, mat-icon, i")) {
      values.push(svg.getAttribute("aria-label"), svg.getAttribute("title"), svg.getAttribute("class"), svg.textContent);
    }
    return normalizeHeader(values.filter(Boolean).join(" "));
  }

  function visiblePaginatorButtons(paginator) {
    const roots = [];
    if (paginator) roots.push(paginator);
    const rangeElement = findSmallestRangeElement(document);
    if (rangeElement) {
      let current = rangeElement;
      while (current && current !== document.body && current !== document.documentElement && roots.length < 4) {
        roots.push(current);
        current = current.parentElement;
      }
    }

    const seen = new Set();
    const buttons = [];
    for (const root of roots) {
      for (const button of Array.from(root.querySelectorAll("button, [role='button'], a[href]"))) {
        if (!seen.has(button) && isVisible(button) && !isDisabled(button)) {
          seen.add(button);
          buttons.push(button);
        }
      }
    }
    return buttons.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return (ra.top - rb.top) || (ra.left - rb.left);
    });
  }

  function findPaginatorButton(kind) {
    const paginator = findPaginator();
    if (!paginator) {
      return null;
    }

    const range = getPaginatorRange(paginator);
    if (kind === "next" && range && range.end >= range.total) {
      return null;
    }
    if (kind === "first" && range && range.start <= 1) {
      return null;
    }

    const buttons = visiblePaginatorButtons(paginator);
    if (buttons.length === 0) {
      return null;
    }

    const matchesFirst = (text) => /first|erste|anfang|first_page|skip_previous|\|\s*</i.test(text);
    const matchesLast = (text) => /last|letzte|ende|last_page|skip_next|>\s*\|/i.test(text);
    const matchesNext = (text) => /next|nächste|naechste|weiter|chevron_right|keyboard_arrow_right|navigate_next|arrow_forward|>/i.test(text) && !matchesLast(text);

    if (kind === "first") {
      const direct = buttons.find((button) => matchesFirst(getButtonSemanticText(button)));
      if (direct) return direct;
    }

    if (kind === "next") {
      const direct = buttons.find((button) => matchesNext(getButtonSemanticText(button)));
      if (direct) return direct;
    }

    const rangeElement = findSmallestRangeElement(document);
    const rangeRect = rangeElement ? rangeElement.getBoundingClientRect() : null;
    if (rangeRect) {
      const sameLine = buttons.filter((button) => {
        const rect = button.getBoundingClientRect();
        const centerY = rect.top + rect.height / 2;
        const rangeCenterY = rangeRect.top + rangeRect.height / 2;
        return Math.abs(centerY - rangeCenterY) < 80;
      });
      if (kind === "next") {
        const afterRange = sameLine
          .filter((button) => button.getBoundingClientRect().left >= rangeRect.right - 6)
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
        return afterRange[0] || null;
      }
      if (kind === "first") {
        const beforeRange = sameLine
          .filter((button) => button.getBoundingClientRect().right <= rangeRect.left + 6)
          .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
        return beforeRange[0] || null;
      }
    }

    return null;
  }

  async function maybeGoToFirstPage() {
    const paginator = findPaginator();
    if (!paginator) {
      log("No pagination detected; only the current table will be processed.", "warn");
      return;
    }
    const range = getPaginatorRange(paginator);
    if (!range || range.start <= 1) {
      return;
    }
    const firstButton = findPaginatorButton("first");
    if (!firstButton) {
      log("The first page could not be identified safely; processing starts on the current page.", "warn");
      return;
    }
    const before = tableSignature();
    firstButton.click();
    await waitForTableChange(before);
    await sleep(CFG.waitAfterPageMs);
  }

  function directUrlFromElement(element) {
    const urlAttributes = ["href", "data-href", "data-url", "data-download-url", "data-link", "formaction", "ng-reflect-href"];
    for (const attr of urlAttributes) {
      const value = element.getAttribute && element.getAttribute(attr);
      if (value && !/^\s*(#|javascript:)/i.test(value)) {
        try {
          return new URL(value, location.href).href;
        } catch (_error) {
          return value;
        }
      }
    }
    return "";
  }

  function clickableDescriptor(element) {
    const values = [
      element.tagName,
      element.id,
      element.className,
      element.getAttribute("aria-label"),
      element.getAttribute("title"),
      element.getAttribute("alt"),
      element.getAttribute("download"),
      element.getAttribute("href"),
      element.textContent
    ];
    for (const child of element.querySelectorAll("svg, mat-icon, i, path, use")) {
      values.push(child.id, child.className, child.getAttribute("aria-label"), child.getAttribute("title"), child.getAttribute("href"), child.getAttribute("xlink:href"), child.textContent);
    }
    return normalizeHeader(values.filter(Boolean).join(" "));
  }

  function scoreDownloadElement(element, rowInfo) {
    const text = clickableDescriptor(element);
    const rect = element.getBoundingClientRect();
    const rowRect = rowInfo.element.getBoundingClientRect();
    let score = 0;
    if (/download|herunterladen|file_download|get_app|save_alt|cloud_download|download_for_offline|attachment|pdf|dokument|abrechnung|bescheinigung/.test(text)) score += 20;
    if (directUrlFromElement(element) && /download|document|pdf|attachment|archive|statement|dokument/i.test(directUrlFromElement(element))) score += 8;
    if (element.matches("a[href]")) score += 4;
    if (element.matches("button, [role='button']")) score += 3;
    if (rect.left > rowRect.left + rowRect.width * 0.78) score += 10;
    if (rect.left < rowRect.left + rowRect.width * 0.15) score -= 20;
    if (/expand|chevron_left|chevron_down|keyboard_arrow_down|details|mehr|more|arrow_right/.test(text) && !/download|herunterladen/.test(text)) score -= 15;
    return score;
  }

  function findDownloadCandidate(rowInfo) {
    const clickablesRaw = Array.from(rowInfo.element.querySelectorAll("a[href], button, [role='button'], [onclick], [class*='download' i], mat-icon, svg, i"));
    const clickables = [];
    const seen = new Set();
    for (const raw of clickablesRaw) {
      const resolved = raw.closest("a[href], button, [role='button'], [onclick]") || raw;
      if (!seen.has(resolved) && isVisible(resolved) && !isDisabled(resolved)) {
        seen.add(resolved);
        clickables.push(resolved);
      }
    }

    const scored = clickables
      .map((element) => ({ element, score: scoreDownloadElement(element, rowInfo), url: directUrlFromElement(element) }))
      .sort((a, b) => b.score - a.score);

    const best = scored.find((item) => item.score >= 5);
    if (best) {
      return best.url ? { type: "url", url: best.url, element: best.element } : { type: "click", element: best.element };
    }

    // Last-resort fallback: in the ADP table the download icon is in the far-right cell.
    const lastCells = rowInfo.cells.slice(-2);
    const fallback = [];
    for (const cell of lastCells) {
      for (const raw of cell.querySelectorAll("a[href], button, [role='button'], [onclick], mat-icon, svg, i")) {
        const resolved = raw.closest("a[href], button, [role='button'], [onclick]") || raw;
        if (!seen.has(resolved) && isVisible(resolved) && !isDisabled(resolved)) {
          fallback.push(resolved);
        }
      }
    }
    if (fallback.length > 0) {
      const element = fallback[fallback.length - 1];
      const url = directUrlFromElement(element);
      return url ? { type: "url", url, element } : { type: "click", element };
    }

    return null;
  }

  function extractUrlFromMaybeEncodedText(value) {
    const text = String(value || "");
    const urls = [];

    // Direct ADP download links are usually visible as href attributes, but may also
    // occur inside framework-generated attributes or inline event handlers.
    const absolutePattern = /https?:\/\/[^\s"'<>]+(?:DocDownload|docdownload)[^\s"'<>]*/g;
    const relativePattern = /(?:\/[^\s"'<>]*)?(?:DocDownload|docdownload)\?[^\s"'<>]+/g;

    for (const pattern of [absolutePattern, relativePattern]) {
      let match;
      while ((match = pattern.exec(text)) !== null) {
        const raw = match[0]
          .replace(/&amp;/g, "&")
          .replace(/\\u0026/g, "&")
          .replace(/%25/g, "%");
        try {
          urls.push(new URL(raw, location.href).href);
        } catch (_error) {
          // Ignore malformed candidate URLs.
        }
      }
    }

    return urls;
  }

  function looksLikeAdpDownloadUrl(url) {
    const text = String(url || "").toLowerCase();
    return (
      text.includes("docdownload") ||
      (text.includes("download") && (text.includes("docid") || text.includes("token"))) ||
      /\bdocid=/.test(text)
    );
  }

  function scoreDownloadUrl(url) {
    const text = String(url || "").toLowerCase();
    let score = 0;
    if (text.includes("docdownload")) score += 100;
    if (text.includes("/adpwadpaweb/")) score += 20;
    if (text.includes("token=")) score += 20;
    if (text.includes("docid=")) score += 20;
    if (text.includes("download")) score += 10;
    if (text.includes(".pdf")) score += 5;
    return score;
  }

  function collectDownloadUrls(rootElement) {
    const urls = [];
    const seen = new Set();

    function addUrl(rawValue) {
      for (const url of extractUrlFromMaybeEncodedText(rawValue)) {
        if (!seen.has(url) && looksLikeAdpDownloadUrl(url)) {
          seen.add(url);
          urls.push(url);
        }
      }
      if (typeof rawValue === "string" && rawValue && !/^\s*(#|javascript:)/i.test(rawValue)) {
        try {
          const direct = new URL(rawValue.replace(/&amp;/g, "&"), location.href).href;
          if (!seen.has(direct) && looksLikeAdpDownloadUrl(direct)) {
            seen.add(direct);
            urls.push(direct);
          }
        } catch (_error) {
          // The value is not a standalone URL.
        }
      }
    }

    if (!rootElement) {
      return urls;
    }

    const elements = [rootElement, ...Array.from(rootElement.querySelectorAll("*"))];
    for (const element of elements) {
      for (const attribute of Array.from(element.attributes || [])) {
        addUrl(attribute.value);
      }
    }

    // As a fallback, scan the row markup. This catches framework attributes that
    // may not be selected by explicit attribute names.
    addUrl(rootElement.outerHTML || "");

    return urls.sort((a, b) => scoreDownloadUrl(b) - scoreDownloadUrl(a));
  }



  function collectOwnDownloadUrls(element) {
    const urls = [];
    const seen = new Set();
    function add(rawValue) {
      for (const url of extractUrlFromMaybeEncodedText(rawValue)) {
        if (!seen.has(url) && looksLikeAdpDownloadUrl(url)) {
          seen.add(url);
          urls.push(url);
        }
      }
      if (typeof rawValue === "string" && rawValue && !/^\s*(#|javascript:)/i.test(rawValue)) {
        try {
          const direct = new URL(rawValue.replace(/&amp;/g, "&"), location.href).href;
          if (!seen.has(direct) && looksLikeAdpDownloadUrl(direct)) {
            seen.add(direct);
            urls.push(direct);
          }
        } catch (_error) {
          // Not a standalone URL.
        }
      }
    }
    if (!element) {
      return urls;
    }
    for (const attribute of Array.from(element.attributes || [])) {
      add(attribute.value);
    }
    add(directUrlFromElement(element));
    return urls.sort((a, b) => scoreDownloadUrl(b) - scoreDownloadUrl(a));
  }

  function redactSensitiveUrl(value) {
    try {
      const url = new URL(String(value || ""), location.href);
      for (const key of Array.from(url.searchParams.keys())) {
        if (/token|session|sid|auth|docid/i.test(key)) {
          const original = url.searchParams.get(key) || "";
          url.searchParams.set(key, original ? `<redacted:${original.length}>` : "<redacted>");
        }
      }
      return url.href;
    } catch (_error) {
      return String(value || "").replace(/(Token=)[^&\s]+/ig, "$1<redacted>").replace(/(docid=)[^&\s]+/ig, "$1<redacted>");
    }
  }

  function errorMessage(error) {
    if (!error) {
      return "unknown error";
    }
    if (error instanceof Error) {
      return error.message || String(error);
    }
    return String(error);
  }

  function describeElement(element) {
    if (!element) {
      return "<no element>";
    }
    const parts = [];
    parts.push(element.tagName ? element.tagName.toLowerCase() : "element");
    if (element.id) parts.push(`#${element.id}`);
    const cls = String(element.className || "").replace(/\s+/g, ".").slice(0, 120);
    if (cls) parts.push(`.${cls}`);
    const label = cleanText(element.getAttribute && (element.getAttribute("aria-label") || element.getAttribute("title") || element.getAttribute("alt") || ""));
    if (label) parts.push(`label="${label.slice(0, 120)}"`);
    const text = cleanText(element.textContent || "");
    if (text) parts.push(`text="${text.slice(0, 120)}"`);
    const href = directUrlFromElement(element);
    if (href) parts.push(`url="${redactSensitiveUrl(href)}"`);
    return parts.join(" ");
  }

  function getDownloadCandidatesForDiagnostics(rowInfo) {
    const clickablesRaw = Array.from(rowInfo.element.querySelectorAll("a[href], button, [role='button'], [onclick], [class*='download' i], mat-icon, svg, i"));
    const clickables = [];
    const seen = new Set();
    for (const raw of clickablesRaw) {
      const resolved = raw.closest("a[href], button, [role='button'], [onclick]") || raw;
      if (!seen.has(resolved) && isVisible(resolved)) {
        seen.add(resolved);
        clickables.push(resolved);
      }
    }
    return clickables
      .map((element) => ({
        score: scoreDownloadElement(element, rowInfo),
        disabled: isDisabled(element),
        url: directUrlFromElement(element),
        description: describeElement(element)
      }))
      .sort((a, b) => b.score - a.score);
  }

  function describeDownloadProblem(rowInfo) {
    const rowUrls = collectDownloadUrls(rowInfo.element).map(redactSensitiveUrl);
    const candidates = getDownloadCandidatesForDiagnostics(rowInfo).slice(0, 6);
    const candidateText = candidates.length
      ? candidates.map((candidate) => `score=${candidate.score}, disabled=${candidate.disabled}, ${candidate.description}`).join(" || ")
      : "no clickable elements detected in the row";
    const urlsText = rowUrls.length ? rowUrls.join(" | ") : "no DocDownload URL detected in the row";
    return `${urlsText}; click candidates: ${candidateText}`;
  }

  function collectOrderedDownloadUrlItemsFromElement(rootElement) {
    if (!rootElement) {
      return [];
    }
    const items = [];
    const seen = new Set();
    const elements = [rootElement, ...Array.from(rootElement.querySelectorAll("*"))];
    for (const element of elements) {
      const urls = collectOwnDownloadUrls(element);
      if (urls.length === 0) {
        continue;
      }
      const rect = element.getBoundingClientRect();
      for (const url of urls) {
        if (!seen.has(url)) {
          seen.add(url);
          items.push({
            url,
            element,
            top: rect.top || 0,
            left: rect.left || 0,
            score: scoreDownloadUrl(url)
          });
        }
      }
    }
    return items.sort((a, b) => (a.top - b.top) || (a.left - b.left) || (b.score - a.score));
  }

  function collectOrderedDownloadUrlsFromElement(rootElement) {
    return collectOrderedDownloadUrlItemsFromElement(rootElement).map((item) => item.url);
  }

  function findDocumentContainerForUrlElement(element, rootElement) {
    if (!element) {
      return rootElement || null;
    }

    const explicitRow = element.closest("tr, [role='row'], mat-row, .mat-row, .mat-mdc-row, li, [class*='row' i]");
    if (explicitRow && isVisible(explicitRow)) {
      const text = cleanText(explicitRow.textContent || "");
      if (parseGermanDate(text) || collectDownloadUrls(explicitRow).length <= 2) {
        return explicitRow;
      }
    }

    let current = element;
    let best = element;
    while (current && current !== document.body && current !== document.documentElement) {
      if (rootElement && current === rootElement.parentElement) {
        break;
      }
      const text = cleanText(current.textContent || "");
      const rect = current.getBoundingClientRect();
      const urlCount = collectDownloadUrls(current).length;
      if (urlCount === 1 && rect.width > 80 && rect.height > 15) {
        best = current;
      }
      if (urlCount === 1 && parseGermanDate(text) && text.length < 1200) {
        return current;
      }
      current = current.parentElement;
    }
    return best || element;
  }

  function inferPseudoRowFromContainer(container, directUrl, index) {
    const text = cleanText(container ? container.textContent : "");
    const date = parseGermanDate(text);
    const docTypeMatch = text.match(/\b(VERD|SV)\b/);
    const personMatch = text.match(/\b\d{5,}\b/);
    const companyMatch = text.match(/\bR\d+\b/);
    const knownSubjects = [
      "Verdienstabrechnung",
      "Bescheinigungen f. Mitarbeiter",
      "DEÜV-SV-Bescheinigungen",
      "DEUEV-SV-Bescheinigungen",
      "Elster-Lohn"
    ];
    const subject = knownSubjects.find((candidate) => text.toLowerCase().includes(candidate.toLowerCase())) || "Document";
    const cells = container ? getCells(container) : [];

    return {
      element: container || document.body,
      index,
      cells,
      company: companyMatch ? companyMatch[0] : "",
      personNo: personMatch ? personMatch[0] : "",
      docType: docTypeMatch ? docTypeMatch[1] : "",
      subject,
      date,
      pages: "",
      directUrl,
      urlOnly: true,
      rawText: text.slice(0, 500)
    };
  }

  function extractDownloadItems(table) {
    const rows = extractRows(table);
    if (rows.length > 0) {
      return rows.map((rowInfo) => {
        const directUrl = findDirectDownloadUrl(rowInfo);
        return directUrl ? { ...rowInfo, directUrl } : rowInfo;
      });
    }

    const urlItems = collectOrderedDownloadUrlItemsFromElement(table);
    return urlItems.map((item, index) => {
      const container = findDocumentContainerForUrlElement(item.element, table);
      return inferPseudoRowFromContainer(container, item.url, index);
    });
  }

  function buildDiagnosticReport(reason, extra = {}) {
    const lines = [];
    const table = findBestTable();
    const rows = table ? extractRows(table) : [];
    const downloadItems = table ? extractDownloadItems(table) : [];
    const paginator = findPaginator();
    const pageUrls = table ? collectOrderedDownloadUrlsFromElement(table) : [];

    lines.push("ADP Download Diagnostics");
    lines.push(`Created: ${new Date().toISOString()}`);
    lines.push(`Reason: ${reason || "not specified"}`);
    lines.push(`Page: ${location.origin}${location.pathname}`);
    lines.push(`Page title: ${document.title || ""}`);
    lines.push(`Browser: ${navigator.userAgent}`);
    lines.push(`Content-Script-Version: 1.7.1`);
    lines.push("");

    if (extra.error) {
      lines.push("Error");
      lines.push(`- Message: ${errorMessage(extra.error)}`);
      if (extra.error && extra.error.stack) {
        lines.push(`- Stack: ${String(extra.error.stack).slice(0, 4000)}`);
      }
      lines.push("");
    }

    if (extra.summary) {
      lines.push("Summary");
      for (const [key, value] of Object.entries(extra.summary)) {
        lines.push(`- ${key}: ${value}`);
      }
      lines.push("");
    }

    lines.push("Detected table");
    lines.push(`- Table found: ${table ? "yes" : "no"}`);
    lines.push(`- Detected rows: ${rows.length}`);
    lines.push(`- Paginator: ${paginator ? cleanText(paginator.textContent).slice(0, 500) : "not detected"}`);
    lines.push(`- DocDownload URLs in detected table: ${pageUrls.length}`);
    pageUrls.slice(0, 20).forEach((url, index) => lines.push(`  ${index + 1}. ${redactSensitiveUrl(url)}`));
    lines.push("");

    lines.push("First detected rows");
    rows.slice(0, 10).forEach((rowInfo, index) => {
      lines.push(`${index + 1}. Date=${rowInfo.date ? rowInfo.date.iso : "not detected"}; Company=${rowInfo.company || ""}; PersonNo=${rowInfo.personNo || ""}; Type=${rowInfo.docType || ""}; Subject=${rowInfo.subject || ""}; Pages=${rowInfo.pages || ""}`);
      const rowUrls = collectDownloadUrls(rowInfo.element).map(redactSensitiveUrl);
      lines.push(`   URLs: ${rowUrls.length ? rowUrls.join(" | ") : "none"}`);
      const candidates = getDownloadCandidatesForDiagnostics(rowInfo).slice(0, 4);
      if (candidates.length) {
        lines.push("   Click candidates:");
        candidates.forEach((candidate) => {
          lines.push(`   - score=${candidate.score}, disabled=${candidate.disabled}, ${candidate.description}`);
        });
      }
    });
    if (rows.length === 0 && downloadItems.length > 0) {
      lines.push("");
      lines.push("First URL-only entries");
      downloadItems.slice(0, 10).forEach((rowInfo, index) => {
        lines.push(`${index + 1}. Date=${rowInfo.date ? rowInfo.date.iso : "not detected"}; Type=${rowInfo.docType || ""}; Subject=${rowInfo.subject || ""}; URL=${redactSensitiveUrl(rowInfo.directUrl || "")}`);
        if (rowInfo.rawText) {
          lines.push(`   Context: ${rowInfo.rawText.slice(0, 300)}`);
        }
      });
    }
    lines.push("");

    if (extra.failures && extra.failures.length) {
      lines.push("Download errors");
      extra.failures.forEach((failure, index) => {
        const row = failure.rowInfo || {};
        lines.push(`${index + 1}. ${row.date ? row.date.iso : "no date"} | ${row.subject || row.docType || "Row"}: ${errorMessage(failure.error)}`);
        if (row.element) {
          lines.push(`   Diagnosis: ${describeDownloadProblem(row)}`);
        }
      });
      lines.push("");
    }

    lines.push("Log");
    for (const entry of state.diagnostics) {
      lines.push(`[${entry.time}] ${entry.level.toUpperCase()}: ${entry.message}`);
    }

    lines.push("");
    lines.push("Note: Token and docid values in URLs are redacted in diagnostic reports. The ZIP is created locally in the browser.");
    return lines.join("\n");
  }

  function makeTextReportFileName() {
    const stamp = new Date();
    const dateStamp = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, "0")}${String(stamp.getDate()).padStart(2, "0")}_${String(stamp.getHours()).padStart(2, "0")}${String(stamp.getMinutes()).padStart(2, "0")}${String(stamp.getSeconds()).padStart(2, "0")}`;
    return `ADP_Download_Diagnostics_${dateStamp}.txt`;
  }

  function makeDiagnosticZipFileName() {
    return makeTextReportFileName().replace(/\.txt$/i, ".zip");
  }

  async function downloadDiagnosticZip(reason, extra = {}) {
    const report = buildDiagnosticReport(reason, extra);
    state.lastDiagnosticReport = report;
    const zip = new ZipStore();
    zip.addFile("ADP_Download_Diagnostics.txt", new TextEncoder().encode(report));
    downloadBlob(zip.build(), makeDiagnosticZipFileName());
  }

  function findDirectDownloadUrl(rowInfo) {
    if (rowInfo && rowInfo.directUrl && looksLikeAdpDownloadUrl(rowInfo.directUrl)) {
      return rowInfo.directUrl;
    }
    const rowUrls = collectDownloadUrls(rowInfo.element);
    if (rowUrls.length > 0) {
      return rowUrls[0];
    }

    // Prefer the far-right cells because the ADP table places the download icon there.
    for (const cell of rowInfo.cells.slice(-3).reverse()) {
      const urls = collectDownloadUrls(cell);
      if (urls.length > 0) {
        return urls[0];
      }
    }

    const candidate = findDownloadCandidate(rowInfo);
    if (candidate && candidate.type === "url" && looksLikeAdpDownloadUrl(candidate.url)) {
      return candidate.url;
    }

    // Some component libraries render action buttons outside the logical row.
    // If the table contains exactly one DocDownload URL per row, use the visual row order.
    const table = findBestTable();
    if (table) {
      const rows = extractRows(table);
      const pageUrls = collectOrderedDownloadUrlsFromElement(table);
      if (pageUrls.length === rows.length && rowInfo.index >= 0 && rowInfo.index < pageUrls.length) {
        return pageUrls[rowInfo.index];
      }
    }

    return "";
  }

  async function fetchBytesFromUrl(url) {
    let response;
    try {
      response = await fetch(url, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
        headers: {
          "Accept": "application/pdf,application/octet-stream,application/zip,*/*"
        }
      });
    } catch (error) {
      throw new Error(`fetch() failed for ${redactSensitiveUrl(url)}: ${errorMessage(error)}`);
    }

    const contentType = response.headers.get("content-type") || "application/octet-stream";
    const contentDisposition = response.headers.get("content-disposition") || "";
    let bytes;
    try {
      bytes = new Uint8Array(await response.arrayBuffer());
    } catch (error) {
      throw new Error(`Response could not be read: ${errorMessage(error)}; HTTP ${response.status} ${response.statusText}; Content-Type=${contentType}`);
    }

    const sampleText = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(0, Math.min(bytes.length, 800))).replace(/\s+/g, " ").trim();
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} ${response.statusText}; Content-Type=${contentType}; URL=${redactSensitiveUrl(response.url || url)}; Response start="${sampleText.slice(0, 300)}"`);
    }
    if (bytes.length === 0) {
      throw new Error(`Empty file received; Content-Type=${contentType}; URL=${redactSensitiveUrl(response.url || url)}`);
    }

    // A common failure mode is that the session expired and ADP returns an HTML
    // login or error page instead of the requested PDF. Do not silently zip that.
    const lowerType = contentType.toLowerCase();
    if (lowerType.includes("text/html")) {
      const lowerSample = sampleText.toLowerCase();
      if (lowerSample.includes("<html") || lowerSample.includes("<!doctype") || lowerSample.includes("login") || lowerSample.includes("signin")) {
        throw new Error(`ADP returned HTML instead of a document; the session may have expired, permission may be missing, or the token may be invalid. Content-Type=${contentType}; Response start="${sampleText.slice(0, 300)}"`);
      }
    }

    return { bytes, contentType, contentDisposition, url: response.url || url };
  }

  async function loadDocumentForRow(rowInfo) {
    const url = findDirectDownloadUrl(rowInfo);
    if (!url) {
      throw new Error(`no usable direct DocDownload link. ${describeDownloadProblem(rowInfo)}`);
    }

    log(`URL detected: ${redactSensitiveUrl(url)}`);
    const result = await fetchBytesFromUrl(url);
    const dispositionName = parseContentDispositionFilename(result.contentDisposition);
    const ext = dispositionName
      ? (dispositionName.match(/\.([A-Za-z0-9]{1,8})$/)?.[1] || getExtensionFromContentType(result.contentType))
      : getExtensionFromContentType(result.contentType) || getExtensionFromUrl(result.url);
    const name = makeUniqueName(dispositionName || buildFallbackFileName(rowInfo, ext));
    return { name, bytes: result.bytes };
  }

  function makeZipFileName(fromDate, toDate) {
    const stamp = new Date();
    const dateStamp = `${stamp.getFullYear()}${String(stamp.getMonth() + 1).padStart(2, "0")}${String(stamp.getDate()).padStart(2, "0")}_${String(stamp.getHours()).padStart(2, "0")}${String(stamp.getMinutes()).padStart(2, "0")}`;
    if (fromDate && toDate) {
      return `ADP_Documents_${fromDate.iso}_to_${toDate.iso}_${dateStamp}.zip`;
    }
    if (fromDate) {
      return `ADP_Documents_from_${fromDate.iso}_${dateStamp}.zip`;
    }
    if (toDate) {
      return `ADP_Documents_until_${toDate.iso}_${dateStamp}.zip`;
    }
    return `ADP_Documents_all_${dateStamp}.zip`;
  }

  function downloadBlob(blob, fileName) {
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = fileName;
    link.style.display = "none";
    const downloadParent = document.body || document.documentElement;
    if (!downloadParent) {
      throw new Error("Document is not ready yet; ZIP download could not be started.");
    }
    downloadParent.appendChild(link);
    link.click();
    setTimeout(() => {
      URL.revokeObjectURL(objectUrl);
      link.remove();
    }, 30000);
  }

  async function startDownload() {
    state.running = true;
    state.abortRequested = false;
    state.usedNames = new Set();
    state.diagnostics = [];
    state.lastDiagnosticReport = "";
    state.ui.logBox.textContent = "";
    state.ui.root.host.classList.remove("adpzip-showlog");
    updateDetailsButton();
    setBusy(true);
    setStatus("running …");

    const fromDate = parseIsoDate(state.ui.fromDateInput.value);
    const toDate = parseIsoDate(state.ui.toDateInput.value);
    if (state.ui.fromDateInput.value && !fromDate) {
      throw new Error("Invalid start date.");
    }
    if (state.ui.toDateInput.value && !toDate) {
      throw new Error("Invalid end date.");
    }
    if (fromDate && toDate && fromDate.key > toDate.key) {
      throw new Error("The start date must not be later than the end date.");
    }

    const docs = [];
    const failures = [];
    let skippedBeforeDate = 0;
    let skippedAfterDate = 0;
    let skippedNoDate = 0;
    let includedWithoutDateDespiteFilter = 0;
    let inspectedRows = 0;

    const filterText = fromDate && toDate
      ? `Filter: document date from ${fromDate.iso} to ${toDate.iso}`
      : fromDate
        ? `Filter: document date from ${fromDate.iso}`
        : toDate
          ? `Filter: document date until ${toDate.iso}`
          : "Filter: no date set; all detectable documents will be downloaded.";
    log(filterText);
    await maybeOpenAllDocumentsView(fromDate, toDate);
    await waitForTable();
    clearPendingResume();
    await maybeGoToFirstPage();

    const seenPageSignatures = new Set();
    for (let pageIndex = 1; pageIndex <= CFG.maxPages; pageIndex += 1) {
      if (state.abortRequested) {
        break;
      }

      const table = await waitForTable();
      const signature = tableSignature();
      if (seenPageSignatures.has(signature)) {
        log("Page signature repeated; stopping to avoid an endless loop.", "warn");
        break;
      }
      seenPageSignatures.add(signature);

      const rows = extractRows(table);
      const pageUrls = collectOrderedDownloadUrlsFromElement(table);
      const items = extractDownloadItems(table);
      const range = getPaginatorRange(findPaginator());
      const pageSummary = `${rows.length} table row(s), ${pageUrls.length} DocDownload link(s), ${items.length} download item(s)`;
      log(range ? `Page ${pageIndex} (${range.start}-${range.end} of ${range.total}): ${pageSummary}.` : `Page ${pageIndex}: ${pageSummary}.`);

      for (const rowInfo of items) {
        if (state.abortRequested) {
          break;
        }
        inspectedRows += 1;
        if (fromDate || toDate) {
          if (!rowInfo.date) {
            if (rowInfo.urlOnly && rowInfo.directUrl) {
              includedWithoutDateDespiteFilter += 1;
              log(`No date detected for link ${inspectedRows}; included despite the date filter because URL-only mode is active.`, "warn");
            } else {
              skippedNoDate += 1;
              continue;
            }
          } else if (fromDate && rowInfo.date.key < fromDate.key) {
            skippedBeforeDate += 1;
            continue;
          } else if (toDate && rowInfo.date.key > toDate.key) {
            skippedAfterDate += 1;
            continue;
          }
        }

        const label = `${rowInfo.date ? rowInfo.date.iso : "no date"} / ${rowInfo.subject || rowInfo.docType || `Row ${rowInfo.index + 1}`}`;
        try {
          setStatus(`downloading ${docs.length + 1} …`);
          const doc = await loadDocumentForRow(rowInfo);
          docs.push(doc);
          log(`OK: ${label} -> ${doc.name} (${Math.round(doc.bytes.length / 1024)} KiB)`, "ok");
        } catch (error) {
          failures.push({ rowInfo, error });
          log(`Error: ${label}: ${error && error.message ? error.message : error}`, "error");
        }
        await sleep(CFG.rowPauseMs);
      }

      if (state.abortRequested) {
        break;
      }

      const nextButton = findPaginatorButton("next");
      const currentRange = getPaginatorRange(findPaginator());
      if (!nextButton || (currentRange && currentRange.end >= currentRange.total)) {
        break;
      }
      const before = tableSignature();
      nextButton.click();
      const changed = await waitForTableChange(before);
      if (!changed) {
        log("The next-page button was clicked, but the table did not change reliably. Processing stops.", "warn");
        break;
      }
    }

    if (docs.length === 0) {
      const details = failures.length > 0 ? ` ${failures.length} download attempt(s) failed.` : "";
      const summary = {
        "Inspected rows": inspectedRows,
        "Files in ZIP": docs.length,
        "Skipped before start date": skippedBeforeDate,
        "Skipped after end date": skippedAfterDate,
        "Skipped without detectable date": skippedNoDate,
        "Included without date despite filter": includedWithoutDateDespiteFilter,
        "Download errors": failures.length,
        "Cancel requested": state.abortRequested ? "yes" : "no"
      };
      setStatus(failures.length ? `no files: ${failures.length} error(s)` : "no matching files");
      log(`No documents included. Inspected rows: ${inspectedRows}, skipped before start date: ${skippedBeforeDate}, skipped after end date: ${skippedAfterDate}, skipped without date: ${skippedNoDate}.${details}`, failures.length ? "error" : "warn");
      await downloadDiagnosticZip("No documents could be downloaded", { summary, failures });
      log("Diagnostic ZIP was created. It contains the detailed error list and detected table/download elements.", "warn");
      setBusy(false);
      state.running = false;
      return;
    }

    setStatus("creating ZIP …");
    const zip = new ZipStore();
    for (const doc of docs) {
      zip.addFile(doc.name, doc.bytes);
    }
    if (failures.length > 0 || skippedBeforeDate > 0 || skippedAfterDate > 0 || skippedNoDate > 0 || includedWithoutDateDespiteFilter > 0 || state.abortRequested) {
      const summary = {
        "Date filter from": fromDate ? fromDate.iso : "no start filter",
        "Date filter to": toDate ? toDate.iso : "no end filter",
        "Inspected rows": inspectedRows,
        "Files in ZIP": docs.length,
        "Skipped before start date": skippedBeforeDate,
        "Skipped after end date": skippedAfterDate,
        "Skipped without detectable date": skippedNoDate,
        "Included without date despite filter": includedWithoutDateDespiteFilter,
        "Download errors": failures.length,
        "Cancel requested": state.abortRequested ? "yes" : "no"
      };
      const report = buildDiagnosticReport("Partial download with report", { summary, failures });
      state.lastDiagnosticReport = report;
      zip.addFile("ADP_Download_Report.txt", new TextEncoder().encode(report));
    }
    const blob = zip.build();
    const zipName = makeZipFileName(fromDate, toDate);
    downloadBlob(blob, zipName);
    setStatus(state.abortRequested ? `canceled: ${docs.length} file(s)` : `done: ${docs.length} file(s)`);
    log(`ZIP created: ${zipName} (${docs.length} file(s)).`, "ok");
    if (failures.length > 0) {
      log(`${failures.length} document(s) could not be downloaded; details are in the report inside the ZIP.`, "warn");
    }
    setBusy(false);
    state.running = false;
  }

  function makeCrc32Table() {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
      }
      table[n] = c >>> 0;
    }
    return table;
  }

  const CRC32_TABLE = makeCrc32Table();

  function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i += 1) {
      crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
  }

  function dosDateTime(date) {
    const year = Math.max(1980, date.getFullYear());
    const month = date.getMonth() + 1;
    const day = date.getDate();
    const hours = date.getHours();
    const minutes = date.getMinutes();
    const seconds = Math.floor(date.getSeconds() / 2);
    return {
      time: ((hours << 11) | (minutes << 5) | seconds) & 0xffff,
      date: (((year - 1980) << 9) | (month << 5) | day) & 0xffff
    };
  }

  function makeHeader(size) {
    const buffer = new ArrayBuffer(size);
    return new DataView(buffer);
  }

  function viewToUint8(view) {
    return new Uint8Array(view.buffer);
  }

  class ZipStore {
    constructor() {
      this.files = [];
      this.encoder = new TextEncoder();
    }

    addFile(name, bytes, modifiedAt = new Date()) {
      const normalizedName = String(name || "file.bin").replace(/^\/+/, "");
      const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      this.files.push({
        name: normalizedName,
        nameBytes: this.encoder.encode(normalizedName),
        data,
        crc: crc32(data),
        modifiedAt
      });
    }

    build() {
      const chunks = [];
      const centralEntries = [];
      let offset = 0;

      for (const file of this.files) {
        const stamp = dosDateTime(file.modifiedAt);
        const local = makeHeader(30);
        local.setUint32(0, 0x04034b50, true);
        local.setUint16(4, 20, true);
        local.setUint16(6, 0x0800, true); // UTF-8 file name flag.
        local.setUint16(8, 0, true); // Store method, no compression.
        local.setUint16(10, stamp.time, true);
        local.setUint16(12, stamp.date, true);
        local.setUint32(14, file.crc, true);
        local.setUint32(18, file.data.length, true);
        local.setUint32(22, file.data.length, true);
        local.setUint16(26, file.nameBytes.length, true);
        local.setUint16(28, 0, true);
        chunks.push(viewToUint8(local), file.nameBytes, file.data);
        centralEntries.push({ file, localOffset: offset });
        offset += 30 + file.nameBytes.length + file.data.length;
      }

      const centralOffset = offset;
      for (const entry of centralEntries) {
        const file = entry.file;
        const stamp = dosDateTime(file.modifiedAt);
        const central = makeHeader(46);
        central.setUint32(0, 0x02014b50, true);
        central.setUint16(4, 20, true);
        central.setUint16(6, 20, true);
        central.setUint16(8, 0x0800, true);
        central.setUint16(10, 0, true);
        central.setUint16(12, stamp.time, true);
        central.setUint16(14, stamp.date, true);
        central.setUint32(16, file.crc, true);
        central.setUint32(20, file.data.length, true);
        central.setUint32(24, file.data.length, true);
        central.setUint16(28, file.nameBytes.length, true);
        central.setUint16(30, 0, true);
        central.setUint16(32, 0, true);
        central.setUint16(34, 0, true);
        central.setUint16(36, 0, true);
        central.setUint32(38, 0, true);
        central.setUint32(42, entry.localOffset, true);
        chunks.push(viewToUint8(central), file.nameBytes);
        offset += 46 + file.nameBytes.length;
      }
      const centralSize = offset - centralOffset;

      const end = makeHeader(22);
      end.setUint32(0, 0x06054b50, true);
      end.setUint16(4, 0, true);
      end.setUint16(6, 0, true);
      end.setUint16(8, centralEntries.length, true);
      end.setUint16(10, centralEntries.length, true);
      end.setUint32(12, centralSize, true);
      end.setUint32(16, centralOffset, true);
      end.setUint16(20, 0, true);
      chunks.push(viewToUint8(end));

      return new Blob(chunks, { type: "application/zip" });
    }
  }

  function resumePendingDownloadIfNeeded() {
    const pending = readPendingResume();
    if (!pending || state.running || !state.ui) {
      return;
    }
    if (pending.fromDateIso) {
      state.ui.fromDateInput.value = pending.fromDateIso;
    }
    if (pending.toDateIso) {
      state.ui.toDateInput.value = pending.toDateIso;
    }
    setStatus("resuming after opening all-documents view …");
    window.setTimeout(() => {
      if (!state.running && readPendingResume()) {
        startDownload().catch(handleStartError);
      }
    }, 800);
  }

  function boot() {
    if (!document.documentElement) {
      setTimeout(boot, 100);
      return;
    }
    installUi();

    const observer = new MutationObserver(() => {
    if (!document.getElementById("adp-zip-ui-host")) {
      installUi();
    }
  });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    resumePendingDownloadIfNeeded();
  }

  boot();
})();
