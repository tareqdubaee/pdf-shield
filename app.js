(function () {
  "use strict";

  // Multi-CDN fallback list (Cloudflare cdnjs first, then jsDelivr, then unpkg)
  // Once loaded once, Service Worker caches them locally so no VPN or internet is needed again.
  const ENGINE_SOURCES = {
    pdfLib: [
      "https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js",
      "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.min.js",
      "https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js"
    ],
    pdfJs: [
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js",
      "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js",
      "https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.min.js"
    ],
    pdfWorker: [
      "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js",
      "https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js",
      "https://unpkg.com/pdfjs-dist@3.11.174/build/pdf.worker.min.js"
    ],
    jsZip: [
      "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js",
      "https://cdn.jsdelivr.net/npm/jszip@3.10.1/dist/jszip.min.js",
      "https://unpkg.com/jszip@3.10.1/dist/jszip.min.js"
    ],
    mammoth: [
      "https://cdn.jsdelivr.net/npm/mammoth@1.8.0/mammoth.browser.min.js",
      "https://unpkg.com/mammoth@1.8.0/mammoth.browser.min.js",
      "https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.6.0/mammoth.browser.min.js"
    ],
    html2canvas: [
      "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js",
      "https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js",
      "https://unpkg.com/html2canvas@1.4.1/dist/html2canvas.min.js"
    ],
    jspdf: [
      "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js",
      "https://cdn.jsdelivr.net/npm/jspdf@2.5.1/dist/jspdf.umd.min.js",
      "https://unpkg.com/jspdf@2.5.1/dist/jspdf.umd.min.js"
    ],
    docx: [
      "https://cdn.jsdelivr.net/npm/docx@9.5.1/dist/index.iife.js",
      "https://unpkg.com/docx@9.5.1/dist/index.iife.js"
    ]
  };

  let engineReadyPromise = null;

  function loadScriptWithFallback(urls) {
    return new Promise((resolve, reject) => {
      let idx = 0;
      function tryNext() {
        if (idx >= urls.length) {
          reject(new Error("Could not fetch engine libraries. Connect once (with VPN if GitHub/CDN is blocked), then use offline."));
          return;
        }
        const script = document.createElement("script");
        script.src = urls[idx++];
        script.async = true;
        script.onload = () => resolve();
        script.onerror = () => {
          script.remove();
          tryNext();
        };
        document.head.appendChild(script);
      }
      tryNext();
    });
  }

  async function resolveWorkerBlobUrl(urls) {
    for (const url of urls) {
      try {
        const res = await fetch(url, { mode: "cors" });
        if (res && res.ok) {
          const text = await res.text();
          const blob = new Blob([text], { type: "application/javascript" });
          return URL.createObjectURL(blob);
        }
      } catch {
        // Try next mirror
      }
    }
    return urls[0];
  }

  async function ensureEngineReady() {
    if (window.PDFLib && window.pdfjsLib && window.JSZip) {
      return;
    }
    if (!engineReadyPromise) {
      engineReadyPromise = (async () => {
        if (!window.PDFLib) await loadScriptWithFallback(ENGINE_SOURCES.pdfLib);
        if (!window.pdfjsLib) await loadScriptWithFallback(ENGINE_SOURCES.pdfJs);
        if (!window.JSZip) await loadScriptWithFallback(ENGINE_SOURCES.jsZip);
        if (window.pdfjsLib) {
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = await resolveWorkerBlobUrl(ENGINE_SOURCES.pdfWorker);
        }
      })();
    }
    return engineReadyPromise;
  }

  let wordToPdfReadyPromise = null;
  async function ensureWordToPdfEngine() {
    if (window.mammoth && window.html2canvas && window.jspdf) return;
    if (!wordToPdfReadyPromise) {
      wordToPdfReadyPromise = (async () => {
        if (!window.mammoth) await loadScriptWithFallback(ENGINE_SOURCES.mammoth);
        if (!window.html2canvas) await loadScriptWithFallback(ENGINE_SOURCES.html2canvas);
        if (!window.jspdf) await loadScriptWithFallback(ENGINE_SOURCES.jspdf);
      })().catch((e) => { wordToPdfReadyPromise = null; throw e; });
    }
    return wordToPdfReadyPromise;
  }

  let pdfToWordReadyPromise = null;
  async function ensurePdfToWordEngine() {
    if (window.docx) return;
    if (!pdfToWordReadyPromise) {
      pdfToWordReadyPromise = (async () => {
        if (!window.docx) await loadScriptWithFallback(ENGINE_SOURCES.docx);
      })().catch((e) => { pdfToWordReadyPromise = null; throw e; });
    }
    return pdfToWordReadyPromise;
  }

  const state = {
    mode: "merge",
    files: [],
    queues: { merge: [], split: [], compress: [], images: [], word: [] },
    wordDir: "docx2pdf",
    wordPreviewForId: null,
    wordPreviewHtml: null,
    vault: [],
    latestOutput: null,
    compression: { dpi: 100, quality: 0.58 },
    defaultPrefix: "pdf_shield",
    busy: false
  };

  const MODE_META = {
    merge: {
      label: "Merge PDF",
      cta: "Run Merge PDF",
      settingsTitle: "Merge Settings",
      accept: "application/pdf,.pdf",
      dropTitle: "Tap to Select PDF Files",
      dropDesc: "Select 2 or more PDFs and order them with Up/Down buttons."
    },
    split: {
      label: "Split Pages",
      cta: "Run Split PDF",
      settingsTitle: "Split Settings",
      accept: "application/pdf,.pdf",
      dropTitle: "Tap to Select a PDF File",
      dropDesc: "Extract page ranges or split every page into a ZIP archive."
    },
    compress: {
      label: "Compress",
      cta: "Run Compress PDF",
      settingsTitle: "Compression Settings",
      accept: "application/pdf,.pdf",
      dropTitle: "Tap to Select PDF to Compress",
      dropDesc: "Smart structural + downsample compression (never increases size)."
    },
    images: {
      label: "Images to PDF",
      cta: "Create PDF from Images",
      settingsTitle: "Images to PDF Settings",
      accept: "image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp",
      dropTitle: "Tap to Select Images or Scan",
      dropDesc: "Choose JPG, PNG, or WebP images or use your camera. Add more batches any time — all convert into one PDF."
    },
    word: {
      label: "Word \u21c4 PDF",
      cta: "Convert Word to PDF",
      settingsTitle: "Word \u21c4 PDF Settings",
      accept: ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      dropTitle: "Tap to Select a Word Document",
      dropDesc: "Choose a .docx file to convert to PDF, locally on this device."
    }
  };

  const els = {
    engineBadgeText: document.getElementById("engineBadgeText"),
    offlineReadyPill: document.getElementById("offlineReadyPill"),
    activeModeLabel: document.getElementById("activeModeLabel"),
    btnPrimaryLabel: document.getElementById("btnPrimaryLabel"),
    btnPrimaryRun: document.getElementById("btnPrimaryRun"),
    settingsTitle: document.getElementById("settingsTitle"),
    dropTitle: document.getElementById("dropTitle"),
    dropDesc: document.getElementById("dropDesc"),
    fileInput: document.getElementById("fileInput"),
    cameraInput: document.getElementById("cameraInput"),
    btnBrowseFiles: document.getElementById("btnBrowseFiles"),
    btnCameraScan: document.getElementById("btnCameraScan"),
    btnClearQueue: document.getElementById("btnClearQueue"),
    queueList: document.getElementById("queueList"),
    queueSummary: document.getElementById("queueSummary"),
    outputNameInput: document.getElementById("outputNameInput"),
    splitModeSelect: document.getElementById("splitModeSelect"),
    rangeInputWrap: document.getElementById("rangeInputWrap"),
    pageRangeInput: document.getElementById("pageRangeInput"),
    pageSizeSelect: document.getElementById("pageSizeSelect"),
    statusBox: document.getElementById("statusBox"),
    statusTitle: document.getElementById("statusTitle"),
    statusMeta: document.getElementById("statusMeta"),
    statusMessage: document.getElementById("statusMessage"),
    progressBar: document.getElementById("progressBar"),
    btnDownloadLatest: document.getElementById("btnDownloadLatest"),
    btnShareLatest: document.getElementById("btnShareLatest"),
    vaultList: document.getElementById("vaultList"),
    btnClearVault: document.getElementById("btnClearVault"),
    btnPurgeAll: document.getElementById("btnPurgeAll"),
    defaultPrefixInput: document.getElementById("defaultPrefixInput"),
    btnSavePrefs: document.getElementById("btnSavePrefs"),
    secConnStatus: document.getElementById("secConnStatus"),
    secCacheStatus: document.getElementById("secCacheStatus"),
    stickyActionBar: document.getElementById("stickyActionBar"),
    browseLabel: document.getElementById("browseLabel"),
    btnAddMoreImages: document.getElementById("btnAddMoreImages"),
    wordLimitDocx: document.getElementById("wordLimitDocx"),
    wordLimitPdf: document.getElementById("wordLimitPdf"),
    wordPreviewWrap: document.getElementById("wordPreviewWrap"),
    wordPreview: document.getElementById("wordPreview")
  };

  function formatBytes(bytes) {
    if (!bytes) return "0 B";
    const mb = bytes / (1024 * 1024);
    if (mb >= 1) return `${mb.toFixed(2)} MB`;
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }

  function sanitizeFilename(raw, ext) {
    // Keep Unicode (e.g. Arabic) names; only strip characters illegal in filenames.
    let base = (raw || `${state.defaultPrefix}_${Date.now()}`)
      .trim()
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_")
      .replace(/^[._\s]+|[._\s]+$/g, "") || "output";
    if (ext && base.toLowerCase().endsWith(ext)) base = base.slice(0, -ext.length);
    return ext ? `${base}${ext}` : base;
  }

  function currentOutputBase() {
    if (state.mode === "word") {
      return `${state.defaultPrefix}_${state.wordDir === "docx2pdf" ? "word_to_pdf" : "pdf_to_word"}`;
    }
    return `${state.defaultPrefix}_${state.mode}`;
  }

  function setStatus(title, message, pct = 0, meta = "", isError = false) {
    els.statusBox.classList.remove("hidden");
    els.statusTitle.textContent = title;
    els.statusTitle.className = `font-label-md font-semibold ${isError ? "text-error" : "text-tertiary"}`;
    els.statusMeta.textContent = meta;
    els.statusMessage.textContent = message;
    els.progressBar.style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }

  function updateConnectionStatus() {
    if (els.secConnStatus) {
      els.secConnStatus.textContent = navigator.onLine
        ? "Online (No user files ever leave your phone)"
        : "Offline / Airplane Mode (100% Local)";
    }
  }

  function setMode(newMode) {
    if (!MODE_META[newMode]) return;
    state.mode = newMode;
    const meta = MODE_META[newMode];

    document.querySelectorAll(".tool-tab").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.mode === newMode);
    });

    document.querySelectorAll(".tool-panel").forEach((panel) => {
      panel.classList.add("hidden");
    });
    const activePanel = document.getElementById(`panel-${newMode}`);
    if (activePanel) activePanel.classList.remove("hidden");

    els.activeModeLabel.textContent = `Mode: ${meta.label}`;
    els.btnPrimaryLabel.textContent = meta.cta;
    els.settingsTitle.textContent = meta.settingsTitle;
    els.fileInput.accept = meta.accept;
    els.dropTitle.textContent = meta.dropTitle;
    els.dropDesc.textContent = meta.dropDesc;
    state.files = state.queues[newMode];
    els.outputNameInput.value = currentOutputBase();
    if (newMode === "word") updateWordDirectionUI();
    renderQueue();
  }

  function updateWordDirectionUI() {
    const toPdf = state.wordDir === "docx2pdf";
    document.querySelectorAll(".dir-btn").forEach((btn) => {
      const active = btn.dataset.wordDir === state.wordDir;
      btn.classList.toggle("active", active);
      btn.classList.toggle("text-on-surface-variant", !active);
    });
    els.wordLimitDocx.classList.toggle("hidden", !toPdf);
    els.wordLimitPdf.classList.toggle("hidden", toPdf);
    if (state.mode === "word") {
      els.btnPrimaryLabel.textContent = toPdf ? "Convert Word to PDF" : "Convert PDF to Word";
      els.fileInput.accept = toPdf
        ? ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        : "application/pdf,.pdf";
      els.dropTitle.textContent = toPdf ? "Tap to Select a Word Document" : "Tap to Select a PDF File";
      els.dropDesc.textContent = toPdf
        ? "Choose a .docx file to convert to PDF, locally on this device."
        : "Choose a text-based PDF to convert to a Word (.docx) file, locally on this device.";
      els.outputNameInput.value = currentOutputBase();
    }
    if (!toPdf) els.wordPreviewWrap.classList.add("hidden");
    else if (state.wordPreviewHtml) els.wordPreviewWrap.classList.remove("hidden");
  }

  function setWordDirection(dir) {
    if (dir !== "docx2pdf" && dir !== "pdf2docx") return;
    if (state.wordDir !== dir) {
      state.wordDir = dir;
      // The queued file type differs per direction; start that queue fresh.
      state.queues.word = [];
      state.files = state.queues.word;
      state.wordPreviewHtml = null;
      state.wordPreviewForId = null;
      els.wordPreview.innerHTML = "";
    }
    updateWordDirectionUI();
    renderQueue();
  }

  function setNav(viewName) {
    document.querySelectorAll(".nav-btn").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.nav === viewName);
    });
    ["tools", "vault", "security", "settings"].forEach((v) => {
      const el = document.getElementById(`view-${v}`);
      if (el) el.classList.toggle("hidden", v !== viewName);
    });
    els.stickyActionBar.classList.toggle("hidden", viewName !== "tools");
    if (viewName === "vault") renderVault();
    if (viewName === "security") updateConnectionStatus();
  }

  async function inspectPdfPageCount(file) {
    try {
      await ensureEngineReady();
      const buf = await file.arrayBuffer();
      const doc = await window.pdfjsLib.getDocument({ data: buf }).promise;
      const count = doc.numPages;
      await doc.destroy();
      return count;
    } catch {
      return null;
    }
  }

  async function addFiles(fileList) {
    const incoming = Array.from(fileList || []);
    if (!incoming.length) return;
    let added = 0;

    for (const f of incoming) {
      const lower = f.name.toLowerCase();
      const isPdf = f.type === "application/pdf" || lower.endsWith(".pdf");
      const isImg = (f.type.startsWith("image/") || /\.(jpe?g|png|webp)$/i.test(f.name)) &&
        !/\.(gif|bmp|tiff?|svg|heic|heif)$/i.test(f.name);
      const isDocx = lower.endsWith(".docx") ||
        f.type === "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
      const isLegacyDoc = lower.endsWith(".doc") && !isDocx;

      if (state.mode === "images" && !isImg) {
        setStatus("Unsupported File", `"${f.name}" is not a supported image (JPG, PNG, WebP). Your queued images were kept.`, 0, "", true);
        continue;
      }
      if (state.mode === "word" && state.wordDir === "docx2pdf") {
        if (isLegacyDoc) {
          setStatus("Legacy .doc Not Supported", `"${f.name}" is an old binary Word file. Open it in Word and re-save as .docx, then try again.`, 0, "", true);
          continue;
        }
        if (!isDocx) {
          setStatus("Unsupported File", `"${f.name}" is not a .docx Word document.`, 0, "", true);
          continue;
        }
      } else if (state.mode === "word" && state.wordDir === "pdf2docx" && !isPdf) {
        setStatus("Unsupported File", `"${f.name}" is not a PDF file.`, 0, "", true);
        continue;
      } else if (state.mode !== "images" && state.mode !== "word" && !isPdf) {
        setStatus("Unsupported File", `"${f.name}" is not a PDF file.`, 0, "", true);
        continue;
      }

      // Word tool converts one document at a time: a new selection replaces the old.
      if (state.mode === "word") {
        state.queues.word = [];
        state.files = state.queues.word;
        state.wordPreviewHtml = null;
        state.wordPreviewForId = null;
      }

      const pageCount = isPdf ? await inspectPdfPageCount(f) : null;
      state.files.push({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        file: f,
        name: f.name,
        size: f.size,
        pageCount,
        kind: isDocx ? "DOCX" : isPdf ? "PDF" : "IMG",
        thumbUrl: state.mode === "images" ? URL.createObjectURL(f) : null
      });
      added++;
    }

    els.fileInput.value = "";
    els.cameraInput.value = "";
    renderQueue();

    if (added && state.mode === "images") {
      setStatus("Images Queued", `${state.files.length} image(s) queued = ${state.files.length} page(s). Use "Add More Images" or Camera to append more, reorder if needed, then create one PDF.`, 0);
    }
    if (added && state.mode === "word" && state.wordDir === "docx2pdf" && state.files.length) {
      previewWordDocument(state.files[0]).catch((err) => {
        setStatus("Preview Failed", err && err.message ? err.message : "Could not read this .docx file.", 0, "", true);
      });
    }
  }

  function moveFile(index, delta) {
    const target = index + delta;
    if (target < 0 || target >= state.files.length) return;
    const copy = state.files.slice();
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    state.files = copy;
    state.queues[state.mode] = copy;
    renderQueue();
  }

  function removeFile(index) {
    const [removed] = state.files.splice(index, 1);
    if (removed && removed.thumbUrl) URL.revokeObjectURL(removed.thumbUrl);
    renderQueue();
  }

  function clearQueue(mode) {
    (state.queues[mode] || []).forEach((item) => {
      if (item.thumbUrl) URL.revokeObjectURL(item.thumbUrl);
    });
    state.queues[mode] = [];
    if (state.mode === mode) state.files = state.queues[mode];
    if (mode === "word") {
      state.wordPreviewHtml = null;
      state.wordPreviewForId = null;
      els.wordPreview.innerHTML = "";
      els.wordPreviewWrap.classList.add("hidden");
    }
  }

  function renderQueue() {
    const totalBytes = state.files.reduce((acc, item) => acc + item.size, 0);
    if (state.mode === "images") {
      els.queueSummary.textContent = `${state.files.length} image${state.files.length === 1 ? "" : "s"} = ${state.files.length} page${state.files.length === 1 ? "" : "s"} \u2022 ${formatBytes(totalBytes)}`;
    } else {
      els.queueSummary.textContent = `${state.files.length} ${state.files.length === 1 ? "file" : "files"} \u2022 ${formatBytes(totalBytes)}`;
    }
    if (els.btnAddMoreImages) {
      els.btnAddMoreImages.classList.toggle("hidden", !(state.mode === "images" && state.files.length > 0));
    }
    if (els.browseLabel) {
      els.browseLabel.textContent = state.mode === "images" && state.files.length > 0 ? "Add More Images" : "Browse Files";
    }

    if (!state.files.length) {
      els.queueList.innerHTML = `<div class="rounded-xl bg-surface-container p-4 text-center font-body-sm text-on-surface-variant">No files queued yet. Tap "Browse Files" or "Camera" above.</div>`;
      return;
    }

    els.queueList.innerHTML = state.files
      .map((item, idx) => {
        const pageBadge = item.pageCount ? ` \u2022 ${item.pageCount}p` : "";
        const upDisabled = idx === 0 ? "disabled" : "";
        const downDisabled = idx === state.files.length - 1 ? "disabled" : "";
        const thumb = item.thumbUrl
          ? `<img class="queue-thumb" src="${item.thumbUrl}" alt="" />`
          : `<div class="w-11 h-11 rounded-lg bg-surface-high flex items-center justify-center shrink-0 font-label-sm text-primary-container">${item.kind}</div>`;
        const pageTag = state.mode === "images" ? `<span class="page-badge">Page ${idx + 1}</span>` : "";
        return `
          <div class="flex flex-col rounded-xl bg-surface-container p-3 shadow-sm gap-2">
            <div class="flex items-center justify-between gap-2 min-w-0">
              ${thumb}
              <div class="flex flex-col min-w-0 flex-1">
                <span class="font-label-md text-on-surface font-semibold truncate">${escapeHtml(item.name)}</span>
                <span class="font-label-sm text-on-surface-variant">${formatBytes(item.size)}${pageBadge}</span>
              </div>
              ${pageTag}
            </div>
            <div class="flex items-center justify-end gap-2">
              <button type="button" data-action="up" data-idx="${idx}" ${upDisabled} class="w-11 h-11 rounded-lg bg-surface-high text-on-surface font-label-md disabled:opacity-40" aria-label="Move Up">\u2191</button>
              <button type="button" data-action="down" data-idx="${idx}" ${downDisabled} class="w-11 h-11 rounded-lg bg-surface-high text-on-surface font-label-md disabled:opacity-40" aria-label="Move Down">\u2193</button>
              <button type="button" data-action="del" data-idx="${idx}" class="w-11 h-11 rounded-lg bg-error-container text-on-error-container font-label-md" aria-label="Remove File">\u2715</button>
            </div>
          </div>
        `;
      })
      .join("");
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function parsePageRanges(rangeStr, totalPages) {
    const pages = new Set();
    const parts = rangeStr.split(",").map((s) => s.trim()).filter(Boolean);
    if (!parts.length) throw new Error("Enter at least one page number or range (e.g. 1-3, 5).");

    for (const part of parts) {
      if (/^\d+$/.test(part)) {
        const p = Number(part);
        if (p < 1 || p > totalPages) throw new Error(`Page ${p} is out of range (1–${totalPages}).`);
        pages.add(p - 1);
      } else if (/^(\d+)\s*-\s*(\d+)$/.test(part)) {
        const [, aStr, bStr] = part.match(/^(\d+)\s*-\s*(\d+)$/);
        const a = Number(aStr);
        const b = Number(bStr);
        if (a < 1 || b < 1 || a > b || b > totalPages) {
          throw new Error(`Invalid range "${part}" for a ${totalPages}-page PDF.`);
        }
        for (let p = a; p <= b; p++) pages.add(p - 1);
      } else {
        throw new Error(`Invalid range syntax: "${part}". Use numbers or ranges like 1-3.`);
      }
    }
    return Array.from(pages).sort((x, y) => x - y);
  }

  async function runMerge() {
    if (state.files.length < 2) {
      throw new Error("Select at least 2 PDF files to merge.");
    }
    const { PDFDocument } = window.PDFLib;
    const merged = await PDFDocument.create();

    for (let i = 0; i < state.files.length; i++) {
      const entry = state.files[i];
      setStatus("Merging PDFs", `Copying pages from ${entry.name}...`, Math.round(((i + 1) / state.files.length) * 90), `${i + 1}/${state.files.length}`);
      const bytes = await entry.file.arrayBuffer();
      const src = await PDFDocument.load(bytes);
      const copied = await merged.copyPages(src, src.getPageIndices());
      copied.forEach((pg) => merged.addPage(pg));
    }

    const outBytes = await merged.save({ useObjectStreams: true });
    return {
      blob: new Blob([outBytes], { type: "application/pdf" }),
      filename: sanitizeFilename(els.outputNameInput.value, ".pdf"),
      summary: `Merged ${state.files.length} PDFs (${formatBytes(outBytes.byteLength)}).`
    };
  }

  async function runSplit() {
    if (state.files.length !== 1) {
      throw new Error("Select exactly 1 PDF file to split.");
    }
    const { PDFDocument } = window.PDFLib;
    const srcBytes = await state.files[0].file.arrayBuffer();
    const src = await PDFDocument.load(srcBytes);
    const total = src.getPageCount();
    const splitMode = els.splitModeSelect.value;

    if (splitMode === "range") {
      const indices = parsePageRanges(els.pageRangeInput.value, total);
      const outDoc = await PDFDocument.create();
      setStatus("Splitting PDF", `Extracting ${indices.length} selected page(s)...`, 60);
      const pages = await outDoc.copyPages(src, indices);
      pages.forEach((p) => outDoc.addPage(p));
      const outBytes = await outDoc.save({ useObjectStreams: true });
      return {
        blob: new Blob([outBytes], { type: "application/pdf" }),
        filename: sanitizeFilename(els.outputNameInput.value, ".pdf"),
        summary: `Extracted ${indices.length} page(s) from ${total} total pages (${formatBytes(outBytes.byteLength)}).`
      };
    }

    const zip = new window.JSZip();
    const baseName = sanitizeFilename(els.outputNameInput.value, "").replace(/\.pdf$/i, "");

    for (let i = 0; i < total; i++) {
      setStatus("Splitting Every Page", `Creating page ${i + 1} of ${total}...`, Math.round(((i + 1) / total) * 85), `${i + 1}/${total}`);
      const single = await PDFDocument.create();
      const [pg] = await single.copyPages(src, [i]);
      single.addPage(pg);
      const bytes = await single.save({ useObjectStreams: true });
      zip.file(`${baseName}_page_${i + 1}.pdf`, bytes);
    }

    setStatus("Packaging ZIP", "Building ZIP archive locally...", 95);
    const zipBlob = await zip.generateAsync({ type: "blob" });
    return {
      blob: zipBlob,
      filename: sanitizeFilename(els.outputNameInput.value, ".zip"),
      summary: `Split ${total} pages into ZIP (${formatBytes(zipBlob.size)}).`
    };
  }

  async function runCompress() {
    if (state.files.length !== 1) {
      throw new Error("Select 1 PDF file to compress.");
    }
    const { PDFDocument } = window.PDFLib;
    const srcFile = state.files[0];
    const origBytes = await srcFile.file.arrayBuffer();
    const origSize = origBytes.byteLength;

    // Stage 1: Lossless structural stream & object compaction (preserves selectable vector text!)
    setStatus("Optimizing Structure", "Compacting PDF object streams losslessly...", 12);
    let structuralBytes = origBytes;
    try {
      const cleanDoc = await PDFDocument.load(origBytes, { updateMetadata: false });
      cleanDoc.setTitle("");
      cleanDoc.setAuthor("");
      cleanDoc.setSubject("");
      cleanDoc.setKeywords([]);
      cleanDoc.setProducer("");
      cleanDoc.setCreator("");
      structuralBytes = await cleanDoc.save({
        useObjectStreams: true,
        addDefaultPage: false,
        objectsPerTick: 100
      });
    } catch {
      structuralBytes = origBytes;
    }

    // Stage 2: Smart adaptive rasterization at target DPI & JPEG quality (with pixel cap for mobile RAM)
    const pdfDoc = await window.pdfjsLib.getDocument({ data: origBytes.slice(0) }).promise;
    const totalPages = pdfDoc.numPages;

    const outPdf = await PDFDocument.create();
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { alpha: false });
    const targetDpi = state.compression.dpi;
    const jpegQuality = state.compression.quality;
    const MAX_PIXELS = 1_600_000; // Cap ~1.6 MP per page so mobile Canvas stays crisp & compact

    try {
      for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
        setStatus(
          "Compressing PDF",
          `Optimizing page ${pageNum} of ${totalPages} (${targetDpi} DPI, Q${Math.round(jpegQuality * 100)})...`,
          15 + Math.round((pageNum / totalPages) * 75),
          `${pageNum}/${totalPages}`
        );

        const page = await pdfDoc.getPage(pageNum);
        const origViewport = page.getViewport({ scale: 1 });
        let scale = targetDpi / 72;

        // Prevent oversized dimensions on large architectural/poster pages
        const estPixels = (origViewport.width * scale) * (origViewport.height * scale);
        if (estPixels > MAX_PIXELS) {
          scale = scale * Math.sqrt(MAX_PIXELS / estPixels);
        }

        const viewport = page.getViewport({ scale });
        canvas.width = Math.max(1, Math.floor(viewport.width));
        canvas.height = Math.max(1, Math.floor(viewport.height));

        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport }).promise;

        const jpegDataUrl = canvas.toDataURL("image/jpeg", jpegQuality);
        const base64 = jpegDataUrl.split(",")[1];
        const imgBytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
        const embeddedImg = await outPdf.embedJpg(imgBytes);

        const pdfPage = outPdf.addPage([origViewport.width, origViewport.height]);
        pdfPage.drawImage(embeddedImg, {
          x: 0,
          y: 0,
          width: origViewport.width,
          height: origViewport.height
        });

        page.cleanup();
        canvas.width = 0;
        canvas.height = 0;
      }
    } finally {
      await pdfDoc.destroy();
    }

    const rasterBytes = await outPdf.save({ useObjectStreams: true });

    // Pick the smallest candidate among Original, Structural Optimization, and Raster Downsample
    let bestBytes = origBytes;
    let methodUsed = "Already optimal (kept original)";

    if (structuralBytes.byteLength < bestBytes.byteLength) {
      bestBytes = structuralBytes;
      methodUsed = "Lossless stream compaction (selectable text preserved)";
    }
    if (rasterBytes.byteLength < bestBytes.byteLength) {
      bestBytes = rasterBytes;
      methodUsed = `Image downsample (${targetDpi} DPI, Q${Math.round(jpegQuality * 100)})`;
    }

    const pctSaved = origSize > 0 ? Math.max(0, Math.round((1 - bestBytes.byteLength / origSize) * 100)) : 0;
    const summaryText =
      bestBytes === origBytes
        ? `File is already compact (${formatBytes(origSize)}). Kept original so size never increases.`
        : `${formatBytes(origSize)} → ${formatBytes(bestBytes.byteLength)} (${pctSaved}% smaller • ${methodUsed}).`;

    return {
      blob: new Blob([bestBytes], { type: "application/pdf" }),
      filename: sanitizeFilename(els.outputNameInput.value, ".pdf"),
      summary: summaryText
    };
  }

  async function loadImageElement(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error(`Could not decode image "${file.name}".`));
      };
      img.src = url;
    });
  }

  async function runImagesToPdf() {
    if (!state.files.length) {
      throw new Error("Select at least 1 image or capture a scan.");
    }
    const { PDFDocument } = window.PDFLib;
    const pdfDoc = await PDFDocument.create();
    const pageSize = els.pageSizeSelect.value;

    for (let i = 0; i < state.files.length; i++) {
      const item = state.files[i];
      setStatus("Building PDF", `Embedding image ${i + 1} of ${state.files.length}...`, Math.round(((i + 1) / state.files.length) * 90), `${i + 1}/${state.files.length}`);

      const imgEl = await loadImageElement(item.file);
      // Downscale ultra-high-res phone photos (>2200px) so resulting PDF stays compact & fast
      const maxDim = 2200;
      let w = imgEl.naturalWidth || 1;
      let h = imgEl.naturalHeight || 1;
      if (Math.max(w, h) > maxDim) {
        const s = maxDim / Math.max(w, h);
        w = Math.round(w * s);
        h = Math.round(h * s);
      }

      const c = document.createElement("canvas");
      c.width = w;
      c.height = h;
      const ctx = c.getContext("2d");
      ctx.drawImage(imgEl, 0, 0, w, h);

      const dataUrl = c.toDataURL("image/jpeg", 0.80);
      const b64 = dataUrl.split(",")[1];
      const jpgBytes = Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0));
      const embedded = await pdfDoc.embedJpg(jpgBytes);

      c.width = 0;
      c.height = 0;

      const iw = embedded.width;
      const ih = embedded.height;

      if (pageSize === "FIT") {
        const pg = pdfDoc.addPage([iw, ih]);
        pg.drawImage(embedded, { x: 0, y: 0, width: iw, height: ih });
      } else {
        let [pw, ph] = pageSize === "LETTER" ? [612, 792] : [595.28, 841.89];
        if (iw > ih) [pw, ph] = [ph, pw]; // landscape image -> landscape page
        const margin = 24;
        const maxW = pw - margin * 2;
        const maxH = ph - margin * 2;
        const ratio = Math.min(maxW / iw, maxH / ih);
        const drawW = iw * ratio;
        const drawH = ih * ratio;
        const x = (pw - drawW) / 2;
        const y = (ph - drawH) / 2;

        const pg = pdfDoc.addPage([pw, ph]);
        pg.drawImage(embedded, { x, y, width: drawW, height: drawH });
      }
    }

    const outBytes = await pdfDoc.save({ useObjectStreams: true });
    return {
      blob: new Blob([outBytes], { type: "application/pdf" }),
      filename: sanitizeFilename(els.outputNameInput.value, ".pdf"),
      summary: `Created PDF from ${state.files.length} image(s) (${formatBytes(outBytes.byteLength)}).`
    };
  }

  // ---------- Word <-> PDF ----------
  function sanitizeWordHtml(html) {
    const doc = new DOMParser().parseFromString(html || "", "text/html");
    doc.querySelectorAll("script,style,iframe,object,embed,link,meta,form,input,button,video,audio,source").forEach((el) => el.remove());
    doc.querySelectorAll("*").forEach((el) => {
      Array.from(el.attributes).forEach((attr) => {
        const name = attr.name.toLowerCase();
        const value = (attr.value || "").trim().toLowerCase();
        if (name.startsWith("on") || name === "style") el.removeAttribute(attr.name);
        else if ((name === "href" || name === "src") && value.startsWith("javascript:")) el.removeAttribute(attr.name);
        else if (el.tagName === "IMG" && name === "src" && !value.startsWith("data:image/")) el.removeAttribute(attr.name);
        else if (el.tagName === "A" && name === "href" && !/^(https?:|mailto:|#)/.test(value)) el.removeAttribute(attr.name);
      });
    });
    return doc.body.innerHTML;
  }

  async function convertDocxToHtml(entry) {
    await ensureWordToPdfEngine();
    const buf = await entry.file.arrayBuffer();
    const result = await window.mammoth.convertToHtml({ arrayBuffer: buf });
    return sanitizeWordHtml(result.value || "");
  }

  async function previewWordDocument(entry) {
    setStatus("Reading Word Document", `Converting "${entry.name}" for preview...`, 30);
    const html = await convertDocxToHtml(entry);
    state.wordPreviewHtml = html;
    state.wordPreviewForId = entry.id;
    els.wordPreview.innerHTML = html || "<p>(Empty document)</p>";
    els.wordPreviewWrap.classList.remove("hidden");
    setStatus("Preview Ready", "Check the simplified layout below, then Convert Word to PDF.", 0);
    return html;
  }

  async function runWordToPdf() {
    if (state.files.length !== 1) {
      throw new Error("Select exactly 1 .docx Word document.");
    }
    const entry = state.files[0];
    setStatus("Converting Word to PDF", "Reading document locally...", 15);
    let html = state.wordPreviewForId === entry.id && state.wordPreviewHtml
      ? state.wordPreviewHtml
      : await previewWordDocument(entry);
    if (!html || !html.replace(/<[^>]+>/g, "").trim()) {
      throw new Error("This .docx appears to contain no readable content.");
    }

    // Render at A4 width off-screen so output resolution does not depend on phone screen width.
    const stage = document.createElement("div");
    stage.className = "word-preview";
    stage.setAttribute("dir", "auto");
    stage.style.cssText = "position:absolute;left:-10000px;top:0;width:794px;max-height:none;overflow:visible;padding:56px 64px;";
    stage.innerHTML = html;
    document.body.appendChild(stage);
    try {
      await Promise.all(Array.from(stage.querySelectorAll("img")).map((img) =>
        img.complete ? Promise.resolve() : new Promise((res) => { img.onload = res; img.onerror = res; })
      ));
      setStatus("Converting Word to PDF", "Rendering pages...", 45);
      const canvas = await window.html2canvas(stage, { scale: 2, backgroundColor: "#ffffff", logging: false });
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" });
      const margin = 10;
      const contentW = 210 - margin * 2;
      const contentH = 297 - margin * 2;
      const slicePx = Math.floor(canvas.width * (contentH / contentW));
      const totalPages = Math.max(1, Math.ceil(canvas.height / slicePx));
      const slice = document.createElement("canvas");
      const sctx = slice.getContext("2d");
      for (let page = 0; page < totalPages; page++) {
        setStatus("Converting Word to PDF", `Building page ${page + 1} of ${totalPages}...`,
          55 + Math.round(((page + 1) / totalPages) * 40), `${page + 1}/${totalPages}`);
        const y = page * slicePx;
        const h = Math.min(slicePx, canvas.height - y);
        slice.width = canvas.width;
        slice.height = h;
        sctx.fillStyle = "#ffffff";
        sctx.fillRect(0, 0, slice.width, slice.height);
        sctx.drawImage(canvas, 0, y, canvas.width, h, 0, 0, canvas.width, h);
        if (page > 0) pdf.addPage();
        pdf.addImage(slice.toDataURL("image/jpeg", 0.92), "JPEG", margin, margin, contentW, contentW * (h / canvas.width));
      }
      const blob = pdf.output("blob");
      return {
        blob,
        filename: sanitizeFilename(els.outputNameInput.value, ".pdf"),
        summary: `Converted "${entry.name}" to a ${totalPages}-page PDF (${formatBytes(blob.size)}). Layout simplified; PDF text is not selectable.`
      };
    } finally {
      stage.remove();
    }
  }

  async function runPdfToWord() {
    if (state.files.length !== 1) {
      throw new Error("Select exactly 1 PDF file to convert to Word.");
    }
    await ensurePdfToWordEngine();
    const entry = state.files[0];
    const bytes = await entry.file.arrayBuffer();
    const pdfDoc = await window.pdfjsLib.getDocument({ data: bytes }).promise;
    const pagesLines = [];
    let totalChars = 0;
    try {
      for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
        setStatus("Converting PDF to Word", `Extracting text from page ${pageNum} of ${pdfDoc.numPages}...`,
          Math.round((pageNum / pdfDoc.numPages) * 70), `${pageNum}/${pdfDoc.numPages}`);
        const page = await pdfDoc.getPage(pageNum);
        const tc = await page.getTextContent();
        const items = tc.items
          .filter((it) => it.str && it.str.trim())
          .map((it) => ({
            str: it.str,
            x: it.transform[4],
            y: it.transform[5],
            size: Math.hypot(it.transform[2], it.transform[3]) || it.height || 12,
            width: it.width || 0
          }))
          .sort((a, b) => (Math.abs(b.y - a.y) > 2 ? b.y - a.y : a.x - b.x));
        const lines = [];
        for (const it of items) {
          const line = lines.find((l) => Math.abs(l.y - it.y) <= Math.max(2, it.size * 0.5));
          if (line) line.items.push(it);
          else lines.push({ y: it.y, size: it.size, items: [it] });
        }
        const textLines = lines
          .sort((a, b) => b.y - a.y)
          .map((l) => {
            const parts = l.items.sort((a, b) => a.x - b.x);
            let text = "";
            let prevEnd = null;
            for (const part of parts) {
              if (prevEnd !== null && part.x - prevEnd > part.size * 0.25 && !text.endsWith(" ")) text += " ";
              text += part.str;
              prevEnd = part.x + part.width;
            }
            return { text: text.replace(/\s+/g, " ").trim(), y: l.y, size: Math.max(...parts.map((p) => p.size)) };
          })
          .filter((l) => l.text);
        textLines.forEach((l) => { totalChars += l.text.length; });
        pagesLines.push(textLines);
        page.cleanup();
      }
    } finally {
      await pdfDoc.destroy();
    }

    if (totalChars < 20) {
      throw new Error("No extractable text found in this PDF. It looks scanned or image-based; OCR is not included in this version, so no Word file was created.");
    }

    const allSizes = pagesLines.flat().map((l) => l.size).sort((a, b) => a - b);
    const bodySize = allSizes.length ? allSizes[Math.floor(allSizes.length / 2)] : 12;
    const { Document, Packer, Paragraph, TextRun, HeadingLevel, PageBreak } = window.docx;
    const children = [];

    pagesLines.forEach((lines, pageIdx) => {
      if (pageIdx > 0) children.push(new Paragraph({ children: [new PageBreak()] }));
      let para = null;
      const flush = () => { if (para) { children.push(para); para = null; } };
      lines.forEach((line, i) => {
        const ratio = bodySize ? line.size / bodySize : 1;
        const heading = ratio >= 1.45 ? HeadingLevel.HEADING_1
          : ratio >= 1.22 ? HeadingLevel.HEADING_2
          : ratio >= 1.1 && line.text.length <= 90 ? HeadingLevel.HEADING_3 : null;
        if (heading) {
          flush();
          children.push(new Paragraph({ heading, children: [new TextRun(line.text)] }));
          return;
        }
        const prev = lines[i - 1];
        const gap = prev ? prev.y - line.y : 0;
        const newPara = !para || gap > line.size * 1.9;
        if (newPara) {
          flush();
          para = new Paragraph({ children: [new TextRun(line.text)] });
        } else {
          para.addChildElement(new TextRun(" " + line.text));
        }
      });
      flush();
      if (!lines.length) children.push(new Paragraph({ children: [new TextRun("")] }));
    });

    setStatus("Converting PDF to Word", "Building .docx file...", 90);
    const doc = new Document({ sections: [{ children }] });
    const rawBlob = await Packer.toBlob(doc);
    const blob = new Blob([rawBlob], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    });
    return {
      blob,
      filename: sanitizeFilename(els.outputNameInput.value, ".docx"),
      summary: `Converted "${entry.name}" (${pagesLines.length} page(s)) to Word (${formatBytes(blob.size)}). Complex layout/tables/images may not be preserved.`
    };
  }

  function recordOutput(result) {
    state.latestOutput = result;
    state.vault.unshift({
      id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      filename: result.filename,
      blob: result.blob,
      size: result.blob.size,
      createdAt: new Date().toLocaleTimeString(),
      modeLabel: MODE_META[state.mode].label
    });
    els.btnDownloadLatest.disabled = false;
    els.btnShareLatest.disabled = false;
  }

  function triggerDownload(item) {
    if (!item || !item.blob) return;
    const url = URL.createObjectURL(item.blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = item.filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function triggerAndroidShare(item) {
    if (!item || !item.blob) return;
    const fileObj = new File([item.blob], item.filename, { type: item.blob.type || "application/pdf" });
    if (navigator.canShare && navigator.canShare({ files: [fileObj] }) && navigator.share) {
      try {
        await navigator.share({
          title: item.filename,
          files: [fileObj]
        });
        return;
      } catch (err) {
        if (err && err.name === "AbortError") return;
      }
    }
    triggerDownload(item);
  }

  function renderVault() {
    if (!state.vault.length) {
      els.vaultList.innerHTML = `<div class="rounded-xl bg-surface-container p-4 text-center font-body-sm text-on-surface-variant">No processed files in this session yet.</div>`;
      return;
    }
    els.vaultList.innerHTML = state.vault
      .map(
        (v, idx) => `
          <div class="rounded-xl bg-surface-container p-3 flex flex-col gap-2">
            <div class="flex flex-col min-w-0">
              <span class="font-label-md text-on-surface font-semibold truncate">${escapeHtml(v.filename)}</span>
              <span class="font-label-sm text-on-surface-variant">${v.modeLabel} • ${formatBytes(v.size)} • ${v.createdAt}</span>
            </div>
            <div class="grid grid-cols-2 gap-2">
              <button type="button" data-vault-dl="${idx}" class="h-11 rounded-lg bg-surface-high text-primary font-label-md">Download</button>
              <button type="button" data-vault-sh="${idx}" class="h-11 rounded-lg bg-surface-high text-tertiary font-label-md">Share</button>
            </div>
          </div>
        `
      )
      .join("");
  }

  async function handlePrimaryRun() {
    if (state.busy) return;

    state.busy = true;
    els.btnPrimaryRun.disabled = true;
    setStatus("Starting", "Initializing local document engine...", 10);

    try {
      await ensureEngineReady();
      let result;
      if (state.mode === "merge") result = await runMerge();
      else if (state.mode === "split") result = await runSplit();
      else if (state.mode === "compress") result = await runCompress();
      else if (state.mode === "images") result = await runImagesToPdf();
      else if (state.mode === "word") result = state.wordDir === "docx2pdf" ? await runWordToPdf() : await runPdfToWord();

      recordOutput(result);
      setStatus("Complete", `${result.summary} Ready to Download or Share.`, 100, result.filename, false);
    } catch (err) {
      setStatus("Processing Error", err && err.message ? err.message : "Failed to process file.", 0, "", true);
    } finally {
      state.busy = false;
      els.btnPrimaryRun.disabled = false;
    }
  }

  document.querySelectorAll(".tool-tab").forEach((btn) => {
    btn.addEventListener("click", () => setMode(btn.dataset.mode));
  });

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => setNav(btn.dataset.nav));
  });

  document.querySelectorAll(".dpi-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".dpi-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.compression.dpi = Number(btn.dataset.dpi);
      state.compression.quality = Number(btn.dataset.q);
    });
  });

  els.splitModeSelect.addEventListener("change", () => {
    els.rangeInputWrap.classList.toggle("hidden", els.splitModeSelect.value !== "range");
  });

  document.querySelectorAll(".dir-btn").forEach((btn) => {
    btn.addEventListener("click", () => setWordDirection(btn.dataset.wordDir));
  });

  els.btnBrowseFiles.addEventListener("click", () => els.fileInput.click());
  if (els.btnAddMoreImages) {
    els.btnAddMoreImages.addEventListener("click", () => els.fileInput.click());
  }
  els.btnCameraScan.addEventListener("click", () => {
    if (state.mode !== "images") setMode("images");
    els.cameraInput.click();
  });

  els.fileInput.addEventListener("change", (e) => addFiles(e.target.files));
  els.cameraInput.addEventListener("change", (e) => addFiles(e.target.files));

  els.btnClearQueue.addEventListener("click", () => {
    clearQueue(state.mode);
    renderQueue();
  });

  els.queueList.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn) return;
    const idx = Number(btn.dataset.idx);
    const action = btn.dataset.action;
    if (action === "up") moveFile(idx, -1);
    else if (action === "down") moveFile(idx, 1);
    else if (action === "del") removeFile(idx);
  });

  els.btnPrimaryRun.addEventListener("click", handlePrimaryRun);
  els.btnDownloadLatest.addEventListener("click", () => triggerDownload(state.latestOutput));
  els.btnShareLatest.addEventListener("click", () => triggerAndroidShare(state.latestOutput));

  els.btnClearVault.addEventListener("click", () => {
    state.vault = [];
    renderVault();
  });

  els.vaultList.addEventListener("click", (e) => {
    const dlBtn = e.target.closest("[data-vault-dl]");
    const shBtn = e.target.closest("[data-vault-sh]");
    if (dlBtn) triggerDownload(state.vault[Number(dlBtn.dataset.vaultDl)]);
    if (shBtn) triggerAndroidShare(state.vault[Number(shBtn.dataset.vaultSh)]);
  });

  els.btnPurgeAll.addEventListener("click", () => {
    Object.keys(state.queues).forEach((mode) => clearQueue(mode));
    state.files = state.queues[state.mode];
    state.vault = [];
    state.latestOutput = null;
    els.btnDownloadLatest.disabled = true;
    els.btnShareLatest.disabled = true;
    renderQueue();
    renderVault();
    setStatus("Sandbox Purged", "Cleared queued files and session vault from memory.", 0);
  });

  els.btnSavePrefs.addEventListener("click", () => {
    const cleaned = (els.defaultPrefixInput.value || "pdf_shield").trim().replace(/[^a-zA-Z0-9_-]+/g, "_") || "pdf_shield";
    state.defaultPrefix = cleaned;
    els.defaultPrefixInput.value = cleaned;
    els.outputNameInput.value = currentOutputBase();
    setStatus("Preferences Saved", `Default output prefix set to "${cleaned}".`, 0);
    setNav("tools");
  });

  window.addEventListener("online", updateConnectionStatus);
  window.addEventListener("offline", updateConnectionStatus);

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  ensureEngineReady()
    .then(() => {
      if (els.engineBadgeText) els.engineBadgeText.textContent = "Offline Engine Ready";
      if (els.offlineReadyPill) els.offlineReadyPill.textContent = "Air-Gap Ready";
      if (els.secCacheStatus) els.secCacheStatus.textContent = "Cached & Ready Offline";
    })
    .catch(() => {
      if (els.engineBadgeText) els.engineBadgeText.textContent = "Connect Once to Cache";
      if (els.offlineReadyPill) els.offlineReadyPill.textContent = "Needs 1st Sync";
      if (els.secCacheStatus) els.secCacheStatus.textContent = "Not cached yet (open once while online)";
    });

  setMode("merge");
  renderQueue();
  updateConnectionStatus();
})();
