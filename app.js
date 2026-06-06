'use strict';

document.addEventListener('DOMContentLoaded', function () {

/**
 * Unstructured.io Document Analyzer
 * Processes documents, renders JSON output and masked layout images
 */


/* ─── State ─────────────────────────────────────────────────────── */
const state = {
  files: [],
  objectURLs: new Map(), // filename → objectURL for uploaded image files
  pageImages: new Map(), // "filename|||pageNum" → base64 data URL (for PDF/PPT/DOCX rendered pages)
  results: null,
  activeTab: 'elements',
};

/* ─── Segment color map ─────────────────────────────────────────── */
const SEG = {
  Title:             { bg: '#EEEDFE', border: '#534AB7', text: '#3C3489' },
  Header:            { bg: '#E6F1FB', border: '#185FA5', text: '#042C53' },
  Footer:            { bg: '#FBEAF0', border: '#993556', text: '#4B1528' },
  Text:              { bg: '#E1F5EE', border: '#1D9E75', text: '#085041' },
  NarrativeText:     { bg: '#E1F5EE', border: '#1D9E75', text: '#085041' },
  UncategorizedText: { bg: '#E1F5EE', border: '#1D9E75', text: '#085041' },
  ListItem:          { bg: '#EAF3DE', border: '#3B6D11', text: '#173404' },
  BulletedText:      { bg: '#EAF3DE', border: '#3B6D11', text: '#173404' },
  Table:             { bg: '#FAEEDA', border: '#BA7517', text: '#633806' },
  Image:             { bg: '#FAECE7', border: '#993C1D', text: '#4A1B0C' },
  FigureCaption:     { bg: '#FAECE7', border: '#993C1D', text: '#4A1B0C' },
  Figure:            { bg: '#FAECE7', border: '#993C1D', text: '#4A1B0C' },
  Formula:           { bg: '#F1EFE8', border: '#5F5E5A', text: '#2C2C2A' },
  CodeSnippet:       { bg: '#F1EFE8', border: '#5F5E5A', text: '#2C2C2A' },
  PageBreak:         { bg: '#F1EFE8', border: '#888780', text: '#444441' },
  default:           { bg: '#F1EFE8', border: '#888780', text: '#444441' },
};

function segColor(type) {
  return SEG[type] || SEG.default;
}

/* ─── Visual element types that get AI descriptions ─────────────── */
const IMAGE_ELEMENT_TYPES = new Set(['Image', 'Figure', 'FigureCaption']);

/* ─── DOM helpers ───────────────────────────────────────────────── */
const $ = (id) => document.getElementById(id);
const el = (tag, attrs = {}, ...children) => {
  const e = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => {
    if (k === 'className') e.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else e.setAttribute(k, v);
  });
  children.forEach(c => {
    if (typeof c === 'string') e.appendChild(document.createTextNode(c));
    else if (c) e.appendChild(c);
  });
  return e;
};

/* ─── File handling ─────────────────────────────────────────────── */
const dropZone = $('dropZone');
const fileInput = $('fileInput');

dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('drag-over'); });
dropZone.addEventListener('dragleave', () => dropZone.classList.remove('drag-over'));
dropZone.addEventListener('drop', (e) => {
  e.preventDefault();
  dropZone.classList.remove('drag-over');
  addFiles([...e.dataTransfer.files]);
});
dropZone.addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', (e) => addFiles([...e.target.files]));

const ALLOWED_EXT = ['pdf', 'ppt', 'pptx', 'docx', 'png', 'jpg', 'jpeg'];
const IMAGE_EXT   = ['png', 'jpg', 'jpeg'];

function addFiles(newFiles) {
  newFiles.forEach((f) => {
    const ext = f.name.split('.').pop().toLowerCase();
    if (!ALLOWED_EXT.includes(ext)) return;
    if (state.files.find((x) => x.name === f.name && x.size === f.size)) return;
    if (IMAGE_EXT.includes(ext)) {
      state.objectURLs.set(f.name, URL.createObjectURL(f));
    }
    state.files.push(f);
  });
  renderFileList();
  updateAnalyzeBtn();
}

function removeFile(index) {
  const f = state.files[index];
  if (f) {
    const url = state.objectURLs.get(f.name);
    if (url) { URL.revokeObjectURL(url); state.objectURLs.delete(f.name); }
  }
  state.files.splice(index, 1);
  renderFileList();
  updateAnalyzeBtn();
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes / 1024).toFixed(0) + ' KB';
  return (bytes / 1048576).toFixed(1) + ' MB';
}

function getFileIcon(name) {
  const ext = name.split('.').pop().toLowerCase();
  const icons = {
    pdf:  `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="file-icon" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/><line x1="9" y1="15" x2="15" y2="15"/></svg>`,
    ppt:  `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="file-icon" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
    pptx: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="file-icon" aria-hidden="true"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>`,
    docx: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="file-icon" aria-hidden="true"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/></svg>`,
    png:  `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="file-icon" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
    jpg:  `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="file-icon" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
    jpeg: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" class="file-icon" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>`,
  };
  return icons[ext] || icons.pdf;
}

function renderFileList() {
  const list = $('fileList');
  list.innerHTML = state.files.map((f, i) => `
    <div class="file-item">
      ${getFileIcon(f.name)}
      <span class="file-name" title="${f.name}">${f.name}</span>
      <span class="file-size">${formatBytes(f.size)}</span>
      <span class="file-remove" onclick="removeFile(${i})" title="Remove" role="button" tabindex="0" aria-label="Remove ${f.name}">
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
      </span>
    </div>
  `).join('');
}

function updateAnalyzeBtn() {
  // Key is always provided via .env on the server side; only require files
  const hasFiles = state.files.length > 0;
  $('analyzeBtn').disabled = !hasFiles;
}

$('apiKey').addEventListener('input', updateAnalyzeBtn);

/* ─── Progress helpers ──────────────────────────────────────────── */
function setProgress(pct, msg) {
  $('progressFill').style.width = pct + '%';
  $('statusMsg').textContent = msg;
}

/* ─── Page renderer (PDF / PPT / DOCX → PNG via proxy) ─────────── */
const NON_IMAGE_EXT = ['pdf', 'ppt', 'pptx', 'docx'];

async function renderPages(file) {
  const ext = file.name.split('.').pop().toLowerCase();
  if (!NON_IMAGE_EXT.includes(ext)) return;
  try {
    const fd = new FormData();
    fd.append('file', file, file.name);
    const res = await fetch('/render-pages', { method: 'POST', body: fd });
    if (!res.ok) return;
    const json = await res.json();

    // Support multiple response shapes:
    // { pages: [{page,dataUrl}, ...] }  or  { pages: [{pageNumber,data}, ...] }  or  just an array
    const arr = Array.isArray(json) ? json : (Array.isArray(json.pages) ? json.pages : null);
    if (!arr) return;

    arr.forEach((item, idx) => {
      // Normalise: page number may be 1-based int, or 0-based idx
      const dataUrl = item.dataUrl || item.data || item.image || item.png;
      if (!dataUrl) return;
      const pageNum1 = item.page ?? item.pageNumber ?? item.page_number ?? (idx + 1);
      // Store under both the 1-based number AND the 0-based index+1 so lookups always hit
      const key = `${file.name}|||${Number(pageNum1)}`;
      state.pageImages.set(key, dataUrl);
      if (!state.pageImages.has(key)) {
        state.pageImages.set(key, dataUrl);
      }
      
    });
  } catch (err) {
    console.warn('renderPages failed for', file.name, err);
  }
}

/* ─── Document processing ──────────────────────────────────────── */
async function analyzeFile(file) {
  const fd = new FormData();
  fd.append('files', file, file.name);
  fd.append('strategy', $('hiRes').checked ? 'hi_res' : 'fast');
  fd.append('infer_table_structure', $('inferTables').checked ? 'true' : 'false');
  fd.append('coordinates', $('includeCoords').checked ? 'true' : 'false');
  fd.append('include_page_breaks', 'true');
  fd.append('ocr_languages', JSON.stringify(['eng']));

  if ($('extractImages').checked) {
    fd.append('extract_image_block_types', JSON.stringify(['Image', 'Table']));
  }

  const chunking = $('chunkingStrategy').value;
  if (chunking !== 'none') {
    fd.append('chunking_strategy', chunking);
  }

  // Server handles authentication internally
  const headers = {};

  // POST to local proxy — browser sets content-type/boundary automatically for FormData
  // Do NOT manually set content-type or it breaks the multipart boundary
  const res = await fetch('/proxy', {
    method: 'POST',
    headers,
    body: fd,
  });

  if (!res.ok) {
    let detail = '';
    try { detail = await res.text(); } catch (_) {}
    throw new Error(`HTTP ${res.status} — ${detail.slice(0, 300) || res.statusText}`);
  }

  const data = await res.json();
  return Array.isArray(data) ? data : [];
}

async function runAnalysis() {
  if (state.files.length === 0) return;

  const btn = $('analyzeBtn');
  btn.disabled = true;
  btn.classList.add('loading');
  btn.textContent = 'PROCESSING…';

  hideAllViews();
  state.results = null;
  state.pageImages.clear();

  const allElements = [];

  for (let i = 0; i < state.files.length; i++) {
    const f = state.files[i];
    setProgress(5 + (i / state.files.length) * 85, `Analyzing ${f.name} (${i + 1}/${state.files.length})…`);
    try {
      const [elements] = await Promise.all([
        analyzeFile(f),
        renderPages(f),
      ]);
      // Tag each element with its source filename
      elements.forEach((e) => { e._source = f.name; });
      allElements.push(...elements);
    } catch (err) {
      setProgress(0, '');
      showError(`Error on "${f.name}":\n\n${err.message}`);
      btn.disabled = false;
      btn.classList.remove('loading');
      btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="1"/><rect x="14" y="2" width="8" height="8" rx="1"/><rect x="2" y="14" width="8" height="8" rx="1"/><rect x="14" y="14" width="8" height="8" rx="1"/></svg> ANALYZE DOCUMENTS`;
      updateAnalyzeBtn();
      return;
    }
  }

  setProgress(95, 'Rendering results…');
  state.results = allElements;
  renderResults();

  setProgress(100, `Done — ${allElements.length} elements extracted.`);
  setTimeout(() => setProgress(0, ''), 3000);

  btn.classList.remove('loading');
  btn.innerHTML = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="1"/><rect x="14" y="2" width="8" height="8" rx="1"/><rect x="2" y="14" width="8" height="8" rx="1"/><rect x="14" y="14" width="8" height="8" rx="1"/></svg> ANALYZE DOCUMENTS`;
  updateAnalyzeBtn();

  // Enrich visual elements (Image, Figure, FigureCaption) with AI descriptions
  // This runs in the background after results are already shown
  await enrichWithImageDescriptions();
}

$('analyzeBtn').addEventListener('click', runAnalysis);

/* ─── View management ───────────────────────────────────────────── */
function hideAllViews() {
  ['placeholder', 'elementsView', 'jsonView', 'layoutView', 'errorView'].forEach((id) => {
    $(id).style.display = 'none';
  });
}

function showView(id) {
  hideAllViews();
  $(id).style.display = 'block';
}

function showError(msg) {
  $('errorMsg').textContent = msg;
  showView('errorView');
}

/* ─── Tab switching ─────────────────────────────────────────────── */
document.querySelectorAll('.tab').forEach((tab) => {
  tab.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((t) => {
      t.classList.remove('active');
      t.setAttribute('aria-selected', 'false');
    });
    tab.classList.add('active');
    tab.setAttribute('aria-selected', 'true');
    state.activeTab = tab.dataset.tab;

    if (state.results) {
      showView(state.activeTab + 'View');
    } else {
      showView('placeholder');
    }
  });
});

/* ─── Render results ────────────────────────────────────────────── */
function renderResults() {
  renderElements();
  renderJson();
  renderLayoutMaps();
  saveOutputs();
  showView(state.activeTab + 'View');
}

/* ─── Elements view ─────────────────────────────────────────────── */
function renderElements() {
  const els = state.results;

  // Stats
  const typeCounts = {};
  els.forEach((e) => { const t = e.type || 'Unknown'; typeCounts[t] = (typeCounts[t] || 0) + 1; });
  const pages = new Set(els.map((e) => e.metadata?.page_number).filter(Boolean)).size;
  const sources = new Set(els.map((e) => e._source)).size;

  $('statsRow').innerHTML = `
    <div class="stat-card"><div class="stat-num">${els.length}</div><div class="stat-label">Total elements</div></div>
    <div class="stat-card"><div class="stat-num">${Object.keys(typeCounts).length}</div><div class="stat-label">Element types</div></div>
    <div class="stat-card"><div class="stat-num">${pages || '—'}</div><div class="stat-label">Pages found</div></div>
    <div class="stat-card"><div class="stat-num">${sources}</div><div class="stat-label">Source files</div></div>
  `;

  // List (cap at 200 for perf)
  const LIMIT = 200;
  const shown = els.slice(0, LIMIT);

  $('elementList').innerHTML = shown.map((e) => {
    const c = segColor(e.type);
    const page = e.metadata?.page_number ? ` · p.${e.metadata.page_number}` : '';
    const src = (e._source || '').slice(0, 36);

    let contentHtml;
    if (e.type === 'Table') {
      const grid = parseTableToGrid(e);
      const structured = gridToJson(grid);
      if (structured) {
        const jsonStr = JSON.stringify(structured, null, 2);
        contentHtml = `<pre class="element-table-json">${escapeHtml(jsonStr)}</pre>`;
      } else {
        const text = (e.text || '').slice(0, 220) + ((e.text || '').length > 220 ? '…' : '');
        contentHtml = `<div class="element-text">${text ? escapeHtml(text) : '<em>[no text content]</em>'}</div>`;
      }
    } else {
      const text = (e.text || '').slice(0, 220) + ((e.text || '').length > 220 ? '…' : '');
      contentHtml = `<div class="element-text">${text ? escapeHtml(text) : '<em>[no text content]</em>'}</div>`;
    }

    return `
      <div class="element-row">
        <span class="element-type-badge" style="background:${c.bg};border-color:${c.border};color:${c.text}">${e.type || 'Unknown'}</span>
        <div class="element-body">
          <div class="element-meta">${src}${page}</div>
          ${contentHtml}
        </div>
      </div>
    `;
  }).join('');

  if (els.length > LIMIT) {
    $('elementList').insertAdjacentHTML('beforeend',
      `<div class="more-indicator">+ ${els.length - LIMIT} more elements — view all in the JSON tab</div>`
    );
  }
}

/* ─── Table HTML → structured rows/cols ─────────────────────────── */
function parseTableToGrid(e) {
  // Unstructured puts HTML table in metadata.text_as_html, else fall back to tab/newline parsing
  const html = e.metadata?.text_as_html || '';
  if (html) {
    try {
      const tmp = document.createElement('div');
      tmp.innerHTML = html;
      const rows = [...tmp.querySelectorAll('tr')];
      if (rows.length) {
        return rows.map(tr =>
          [...tr.querySelectorAll('th,td')].map(td => td.textContent.trim())
        );
      }
    } catch (_) {}
  }
  // Fallback: split plain text by newlines → rows, tabs/pipes → cols
  const raw = (e.text || '').trim();
  if (!raw) return null;
  return raw.split(/\n+/).map(row =>
    row.split(/\t|(?<!\d)\s*\|\s*(?!\d)/).map(c => c.trim()).filter((c, i, a) => c || i < a.length - 1)
  );
}

function cleanCell(value) {
  if (value == null) return '';

  return String(value)
    .replace(/\s+/g, ' ')
    .replace(/\n/g, ' ')
    .trim();
}

function makeUniqueHeaders(headers) {
  const seen = {};

  return headers.map((h, i) => {
    let key = cleanCell(h) || `column_${i + 1}`;

    // normalize header names
    key = key
      .toLowerCase()
      .replace(/[^\w\s]/g, '')
      .replace(/\s+/g, '_');

    if (!seen[key]) {
      seen[key] = 1;
      return key;
    }

    seen[key]++;
    return `${key}_${seen[key]}`;
  });
}

function detectKeyValueTable(grid) {
  if (!grid || grid.length < 2) return false;

  // detect 2-column metadata tables
  const colCounts = grid.map(r => r.length);
  const avgCols = colCounts.reduce((a, b) => a + b, 0) / colCounts.length;

  return avgCols <= 2;
}

function gridToJson(grid) {
  if (!grid || !grid.length) return null;

  // remove fully empty rows
  grid = grid.filter(row =>
    row.some(cell => cleanCell(cell) !== '')
  );

  if (!grid.length) return null;

  // normalize row lengths
  const maxCols = Math.max(...grid.map(r => r.length));

  grid = grid.map(row => {
    const normalized = [...row];

    while (normalized.length < maxCols) {
      normalized.push('');
    }

    return normalized.map(cleanCell);
  });

  // detect key-value tables
  if (detectKeyValueTable(grid)) {
    const kv = {};

    grid.forEach(row => {
      const key = cleanCell(row[0]);
      const value = cleanCell(row[1]);

      if (key) {
        kv[key] = value;
      }
    });

    return {
      table_type: 'key_value',
      data: kv
    };
  }

  // assume first row is header
  const rawHeaders = grid[0];
  const headers = makeUniqueHeaders(rawHeaders);

  const rows = grid.slice(1);

  const structuredRows = rows.map((row, rowIndex) => {
    const obj = {
      _row: rowIndex + 1
    };

    headers.forEach((header, colIndex) => {
      obj[header] = row[colIndex] ?? '';
    });

    return obj;
  });

  return {
    table_type: 'relational',
    columns: headers,
    row_count: structuredRows.length,
    data: structuredRows
  };
}

/* ─── AI image description via Anthropic API ─────────────────────── */
/**
 * Crops the element's bounding box from the page canvas and sends it
 * to Claude to generate a natural-language image_description.
 * Returns a description string, or null if the crop/API call fails.
 */
async function describeImageElement(element) {
  // Locate background image for this element's page
  const imgMap = buildImgMap();
  const pageNum = element.metadata?.page_number;
  const source  = element._source;
  const objectURL =
    imgMap.get(`${source}|||${Number(pageNum)}`) ||
    imgMap.get(`${source}|||unknown`) ||
    imgMap.get(source);

  // Build a temporary canvas at full resolution to crop from
  const RENDER_W = 1200;
  let canvasW = RENDER_W;
  let canvasH = Math.round(RENDER_W * (11 / 8.5)); // default portrait

  const tmpCanvas = document.createElement('canvas');
  const ctx = tmpCanvas.getContext('2d');

  try {
    if (objectURL) {
      const img = await loadImage(objectURL);
      const aspect = img.naturalWidth / img.naturalHeight;
      canvasW = aspect > 1 ? RENDER_W : Math.round(RENDER_W * aspect);
      canvasH = aspect > 1 ? Math.round(RENDER_W / aspect) : RENDER_W;
      tmpCanvas.width  = canvasW;
      tmpCanvas.height = canvasH;
      ctx.drawImage(img, 0, 0, canvasW, canvasH);
    } else {
      const aspect = inferPageAspect([element]);
      canvasW = aspect > 1 ? RENDER_W : Math.round(RENDER_W * aspect);
      canvasH = aspect > 1 ? Math.round(RENDER_W / aspect) : RENDER_W;
      tmpCanvas.width  = canvasW;
      tmpCanvas.height = canvasH;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvasW, canvasH);
    }
  } catch (_) {
    tmpCanvas.width  = canvasW;
    tmpCanvas.height = canvasH;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasW, canvasH);
  }

  // Compute bbox
  const bbox = getBBox(element, 0, 1, canvasW, canvasH);

  // Crop to bbox
  const cropW = Math.max(1, Math.round(bbox.w));
  const cropH = Math.max(1, Math.round(bbox.h));
  const cropCanvas = document.createElement('canvas');
  cropCanvas.width  = cropW;
  cropCanvas.height = cropH;
  const cctx = cropCanvas.getContext('2d');
  cctx.drawImage(tmpCanvas, Math.round(bbox.x), Math.round(bbox.y), cropW, cropH, 0, 0, cropW, cropH);

  // Convert to base64 (strip the data URL prefix)
  const dataUrl  = cropCanvas.toDataURL('image/png');
  const base64   = dataUrl.split(',')[1];
  if (!base64) return null;

  try {
    // Route through local proxy to avoid CORS — proxy forwards to Groq server-side
    const response = await fetch('/describe-image', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ base64, elementType: element.type }),
    });

    if (!response.ok) {
      const errText = await response.text().catch(() => '');
      console.warn(`describeImageElement HTTP ${response.status}:`, errText.slice(0, 200));
      return null;
    }
    const data = await response.json();
    if (data.error) console.warn('describeImageElement error from proxy:', data.error);
    return data.description || null;
  } catch (err) {
    console.warn('describeImageElement fetch error:', err);
    return null;
  }
}

/**
 * Iterates over state.results and attaches image_description to every
 * Image / Figure / FigureCaption element. Call this after runAnalysis
 * has populated state.results but before saveOutputs (re-save is triggered
 * automatically once enrichment is done).
 */
async function enrichWithImageDescriptions() {
  if (!state.results) return;

  const visualElements = state.results.filter(e => IMAGE_ELEMENT_TYPES.has(e.type));
  if (visualElements.length === 0) return;

  setProgress(50, `Describing ${visualElements.length} visual element(s) with AI…`);

  for (let i = 0; i < visualElements.length; i++) {
    const e = visualElements[i];
    setProgress(
      50 + Math.round(((i + 1) / visualElements.length) * 45),
      `AI describing visual ${i + 1} / ${visualElements.length} (${e.type})…`
    );
    const description = await describeImageElement(e);
    if (description) {
      e.image_description = description;
    }
  }

  // Re-render JSON tab and re-save outputs with the new descriptions
  renderJson();
  saveOutputs();
  setProgress(100, `Done — image descriptions added.`);
  setTimeout(() => setProgress(0, ''), 3000);
}

function buildCleanJson() {
  return state.results.map((e) => {
    const base = {
      element_id:   e.element_id,
      type:         e.type,
      metadata: {
        filename:      e.metadata?.filename || e._source,
        page_number:   e.metadata?.page_number ?? null,
        filetype:      e.metadata?.filetype ?? null,
        languages:     e.metadata?.languages ?? null,
        coordinates:   e.metadata?.coordinates ?? null,
        parent_id:     e.metadata?.parent_id ?? null,
        category_depth:e.metadata?.category_depth ?? null,
      },
    };
    if (e.type !== 'Table') {
      base.text = e.text;
    }

    if (e.type === 'Table') {
      const grid = parseTableToGrid(e);
      const structured = gridToJson(grid);
      if (structured) {
        base.table_data = {
          raw_grid: grid,
          structured
        };
      }
    }

    // Attach AI-generated description for visual elements
    if (IMAGE_ELEMENT_TYPES.has(e.type) && e.image_description) {
      base.image_description = e.image_description;
    }

    return base;
  });
}

function syntaxHighlight(json) {
  const safe = json.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return safe.replace(
    /("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
    (match) => {
      let cls = 'j-num';
      if (/^"/.test(match)) cls = /:$/.test(match) ? 'j-key' : 'j-str';
      else if (/true|false/.test(match)) cls = 'j-bool';
      else if (/null/.test(match)) cls = 'j-null';
      return `<span class="${cls}">${match}</span>`;
    }
  );
}

function renderJson() {
  const clean = buildCleanJson();
  const jsonStr = JSON.stringify(clean, null, 2);
  $('jsonCount').textContent = `${clean.length} elements`;
  $('jsonOutput').innerHTML = syntaxHighlight(jsonStr);
}

$('copyBtn').addEventListener('click', async () => {
  const text = JSON.stringify(buildCleanJson(), null, 2);
  try {
    await navigator.clipboard.writeText(text);
    $('copyBtn').textContent = '✓ Copied!';
    setTimeout(() => { $('copyBtn').innerHTML = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg> Copy JSON`; }, 2000);
  } catch (_) { alert('Copy failed — use the Download button instead.'); }
});

$('downloadBtn').addEventListener('click', () => {
  const text = JSON.stringify(buildCleanJson(), null, 2);
  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `unstructured_output_${Date.now()}.json`;
  a.click();
  URL.revokeObjectURL(url);
});

/* ─── Layout Maps view ──────────────────────────────────────────── */
/**
 * Groups elements by (source file, page number) and draws
 * segment overlays on top of the original uploaded image (if available),
 * falling back to a plain paper background for PDFs/DOCX.
 */

// Build a lookup: used by layout rendering to find background images.
// For image files: key = filename → objectURL
// For PDF/PPT/DOCX rendered pages: key = "filename|||pageNum" → base64 dataUrl
function buildImgMap() {
  const map = new Map(state.objectURLs);
  state.pageImages.forEach((dataUrl, key) => map.set(key, dataUrl));
  return map;
}

// Load an image by URL and return a Promise<HTMLImageElement>
function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload  = () => resolve(img);
    img.onerror = () => reject(new Error('img load failed'));
    img.src = url;
  });
}

/**
 * Core drawing routine — draws segments onto `ctx` (canvasW × canvasH).
 * Returns an array of { bbox, element } so crops can be taken afterwards.
 */
function drawSegments(ctx, elements, canvasW, canvasH) {
  const bboxes = [];
  elements.forEach((e, idx) => {
    const c    = segColor(e.type);
    const bbox = getBBox(e, idx, elements.length, canvasW, canvasH);
    bboxes.push({ bbox, element: e, idx });

    ctx.globalAlpha = 0.30;
    ctx.fillStyle   = c.bg;
    ctx.fillRect(bbox.x, bbox.y, bbox.w, bbox.h);

    ctx.globalAlpha = 0.9;
    ctx.strokeStyle = c.border;
    ctx.lineWidth   = Math.max(1.5, canvasW / 400);
    ctx.strokeRect(bbox.x + 0.75, bbox.y + 0.75, bbox.w - 1.5, bbox.h - 1.5);

    // Label pill
    const fontSize = Math.max(8, Math.min(12, canvasW / 50));
    ctx.font = `bold ${fontSize}px monospace`;
    const label  = (e.type || 'Unknown').toUpperCase();
    const textW  = ctx.measureText(label).width;
    const padX = 4, padY = 2;
    const pillH  = fontSize + padY * 2;

    ctx.globalAlpha = 0.85;
    ctx.fillStyle   = c.border;
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(bbox.x + 3, bbox.y + 3, textW + padX * 2, pillH, 3);
    } else {
      ctx.rect(bbox.x + 3, bbox.y + 3, textW + padX * 2, pillH);
    }
    ctx.fill();

    ctx.globalAlpha = 1;
    ctx.fillStyle   = '#ffffff';
    ctx.fillText(label, bbox.x + 3 + padX, bbox.y + 3 + padY + fontSize - 1);
  });
  ctx.globalAlpha = 1;
  return bboxes;
}

function renderLayoutMaps() {
  const els    = state.results;
  const imgMap = buildImgMap();

  // Group by file + page
  const pages = {};
  els.forEach((e) => {
    const key = `${e._source}|||${e.metadata?.page_number ?? 'unknown'}`;
    if (!pages[key]) pages[key] = { source: e._source, page: e.metadata?.page_number, elements: [] };
    pages[key].elements.push(e);
  });

  // Legend
  const typesPresent = [...new Set(els.map((e) => e.type).filter(Boolean))];
  $('legend').innerHTML = typesPresent.map((t) => {
    const c = segColor(t);
    return `<div class="legend-item">
      <div class="legend-swatch" style="background:${c.bg};border-color:${c.border}"></div>
      ${t}
    </div>`;
  }).join('');

  const grid = $('layoutGrid');
  grid.innerHTML = '';

  Object.values(pages).forEach((pg) => {
    // Try page-specific key first (PDF/PPT/DOCX rendered pages), then whole-file (PNG/JPG)
    const pageNum = pg.page;
    const pageKey = `${pg.source}|||${Number(pg.page ?? 1)}`;
    const objectURL = imgMap.get(pageKey) || imgMap.get(pg.source);
    // const objectURL =
    //   imgMap.get(`${pg.source}|||${pageNum}`) ||           // exact match
    //   imgMap.get(`${pg.source}|||${Number(pageNum)}`) ||   // coerce to number
    //   imgMap.get(`${pg.source}|||unknown`) ||              // unknown page
    //   imgMap.get(pg.source);                               // image file fallback
    buildPageCard(pg, objectURL).then(card => grid.appendChild(card));
  });
}

// async function buildPageCard(pg, objectURL) {
//   const card = document.createElement('div');
//   card.className = 'layout-card';

//   const CANVAS_W = 300;
//   const CANVAS_H = 400;
//   const canvas   = document.createElement('canvas');
//   canvas.width   = CANVAS_W;
//   canvas.height  = CANVAS_H;
//   canvas.style.width   = '100%';
//   canvas.style.display = 'block';
//   canvas.setAttribute('aria-label', `Layout map for ${pg.source} page ${pg.page ?? 'unknown'}`);

//   const ctx = canvas.getContext('2d');

//   if (objectURL) {
//     try {
//       const img = await loadImage(objectURL);
//       // Draw original image scaled to canvas
//       ctx.drawImage(img, 0, 0, CANVAS_W, CANVAS_H);
//     } catch (_) {
//       ctx.fillStyle = '#f5f4ef';
//       ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
//     }
//   } else {
//     ctx.fillStyle = '#f5f4ef';
//     ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
//   }

//   drawSegments(ctx, pg.elements, CANVAS_W, CANVAS_H);

//   // Subtle page border
//   ctx.globalAlpha = 1;
//   ctx.strokeStyle = 'rgba(0,0,0,0.08)';
//   ctx.lineWidth   = 1;
//   ctx.strokeRect(0, 0, CANVAS_W, CANVAS_H);

//   card.appendChild(canvas);

//   // Meta footer
//   const meta = document.createElement('div');
//   meta.className = 'layout-meta';
//   const typeCounts = {};
//   pg.elements.forEach((e) => { const t = e.type || 'Unknown'; typeCounts[t] = (typeCounts[t] || 0) + 1; });
//   meta.innerHTML = `
//     <div class="layout-meta-title">${pg.source.slice(0, 28)} · p.${pg.page ?? '?'}</div>
//     <div class="layout-tags">
//       ${Object.entries(typeCounts).map(([t, n]) => {
//         const c = segColor(t);
//         return `<span class="layout-tag" style="background:${c.bg};border-color:${c.border};color:${c.text}">${t} ×${n}</span>`;
//       }).join('')}
//     </div>
//   `;
//   card.appendChild(meta);
//   return card;
// }
async function buildPageCard(pg, objectURL) {
  const card = document.createElement('div');
  card.className = 'layout-card';

  const canvas = document.createElement('canvas');
  canvas.style.width = '100%';
  canvas.style.display = 'block';
  canvas.setAttribute(
    'aria-label',
    `Layout map for ${pg.source} page ${pg.page ?? 'unknown'}`
  );

  const ctx = canvas.getContext('2d');

  let CANVAS_W = 300;
  let CANVAS_H = 400;

  try {
    if (objectURL) {
      const img = await loadImage(objectURL);

      const aspect = img.naturalWidth / img.naturalHeight;

      if (aspect > 1) {
        // landscape
        CANVAS_W = 420;
        CANVAS_H = Math.round(CANVAS_W / aspect);
      } else {
        // portrait
        CANVAS_H = 420;
        CANVAS_W = Math.round(CANVAS_H * aspect);
      }

      canvas.width = CANVAS_W;
      canvas.height = CANVAS_H;

      ctx.drawImage(img, 0, 0, CANVAS_W, CANVAS_H);
    } else {
      const aspect = inferPageAspect(pg.elements);

      if (aspect > 1) {
        CANVAS_W = 420;
        CANVAS_H = Math.round(CANVAS_W / aspect);
      } else {
        CANVAS_H = 420;
        CANVAS_W = Math.round(CANVAS_H * aspect);
      }

      canvas.width = CANVAS_W;
      canvas.height = CANVAS_H;

      ctx.fillStyle = '#f5f4ef';
      ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    }
  } catch (_) {
    canvas.width = CANVAS_W;
    canvas.height = CANVAS_H;

    ctx.fillStyle = '#f5f4ef';
    ctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
  }

  drawSegments(ctx, pg.elements, CANVAS_W, CANVAS_H);

  // subtle page border
  ctx.globalAlpha = 1;
  ctx.strokeStyle = 'rgba(0,0,0,0.08)';
  ctx.lineWidth = 1;
  ctx.strokeRect(0, 0, CANVAS_W, CANVAS_H);

  card.appendChild(canvas);

  // meta footer
  const meta = document.createElement('div');
  meta.className = 'layout-meta';

  const typeCounts = {};

  pg.elements.forEach((e) => {
    const t = e.type || 'Unknown';
    typeCounts[t] = (typeCounts[t] || 0) + 1;
  });

  meta.innerHTML = `
    <div class="layout-meta-title">
      ${pg.source.slice(0, 28)} · p.${pg.page ?? '?'}
    </div>

    <div class="layout-tags">
      ${Object.entries(typeCounts)
        .map(([t, n]) => {
          const c = segColor(t);

          return `
            <span
              class="layout-tag"
              style="
                background:${c.bg};
                border-color:${c.border};
                color:${c.text}
              "
            >
              ${t} ×${n}
            </span>
          `;
        })
        .join('')}
    </div>
  `;

  card.appendChild(meta);

  return card;
}

/**
 * Converts Unstructured coordinates to canvas bounding box.
 * Unstructured returns coordinates as:
 *   { points: [[x1,y1],[x2,y1],[x2,y2],[x1,y2]], system: "PixelSpace" }
 * or page-relative layout_width/layout_height.
 * Falls back to proportional stacking if not available.
 */
function getBBox(element, index, total, canvasW, canvasH) {
  const coords = element.metadata?.coordinates;
  const MARGIN = 8;

  if (coords && coords.points && coords.points.length >= 2) {
    const xs = coords.points.map((p) => p[0]);
    const ys = coords.points.map((p) => p[1]);
    const minX = Math.min(...xs);
    const minY = Math.min(...ys);
    const maxX = Math.max(...xs);
    const maxY = Math.max(...ys);

    const lw = coords.layout_width || canvasW;
    const lh = coords.layout_height || canvasH;

    const scaleX = (canvasW - MARGIN * 2) / lw;
    const scaleY = (canvasH - MARGIN * 2) / lh;

    return {
      x: MARGIN + minX * scaleX,
      y: MARGIN + minY * scaleY,
      w: Math.max(20, (maxX - minX) * scaleX),
      h: Math.max(10, (maxY - minY) * scaleY),
    };
  }

  // Fallback: stack elements proportionally
  const segH = Math.max(12, (canvasH - MARGIN * 2) / total);
  return {
    x: MARGIN,
    y: MARGIN + index * segH,
    w: canvasW - MARGIN * 2,
    h: segH - 2,
  };
}

function inferPageAspect(elements) {
  for (const e of elements) {
    const c = e.metadata?.coordinates;

    if (c?.layout_width && c?.layout_height) {
      return c.layout_width / c.layout_height;
    }
  }

  // default portrait ratio
  return 8.5 / 11;
}

/* ─── Utility ───────────────────────────────────────────────────── */
function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ─── Save outputs to server ─────────────────────────────────────── */
function saveOutputs() {
  if (!state.results || state.results.length === 0) return;

  const imgMap = buildImgMap();

  // ── 1. Save JSON per source file ────────────────────────────────
  const bySource = {};
  state.results.forEach((e) => {
    const src = e._source || 'unknown';
    if (!bySource[src]) bySource[src] = [];
    bySource[src].push(e);
  });

  Object.entries(bySource).forEach(([srcName, elements]) => {
    const cleanData = elements.map((e) => ({
      element_id: e.element_id,
      type:       e.type,
      text:       e.type !== 'Table' ? e.text : undefined,
      ...(IMAGE_ELEMENT_TYPES.has(e.type) && e.image_description
        ? { image_description: e.image_description }
        : {}),
      metadata: {
        filename:       e.metadata?.filename || srcName,
        page_number:    e.metadata?.page_number ?? null,
        filetype:       e.metadata?.filetype ?? null,
        languages:      e.metadata?.languages ?? null,
        coordinates:    e.metadata?.coordinates ?? null,
        parent_id:      e.metadata?.parent_id ?? null,
        category_depth: e.metadata?.category_depth ?? null,
      },
    }));
    const baseName = srcName.replace(/\.[^.]+$/, '');
    fetch('/save-json', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ filename: `${baseName}.json`, data: cleanData }),
    }).catch((err) => console.warn('save-json failed:', err));
  });

  // ── 2. Layout maps + segmentation crops ─────────────────────────
  const pages = {};
  state.results.forEach((e) => {
    const key = `${e._source}|||${e.metadata?.page_number ?? 'unknown'}`;
    if (!pages[key]) pages[key] = { source: e._source, page: e.metadata?.page_number, elements: [] };
    pages[key].elements.push(e);
  });

  Object.values(pages).forEach(async (pg) => {
    const srcBase   = (pg.source || 'doc').replace(/\.[^.]+$/, '');
    const pageLabel = pg.page != null ? `p${pg.page}` : 'pX';
    const pageNum   = pg.page;
    const objectURL =
      imgMap.get(`${pg.source}|||${pageNum}`) ||
      imgMap.get(`${pg.source}|||${Number(pageNum)}`) ||
      imgMap.get(`${pg.source}|||unknown`) ||
      imgMap.get(pg.source);

    // Use natural image dimensions if available, else standard page size
    const aspect = inferPageAspect(pg.elements);

    let CANVAS_W;
    let CANVAS_H;

    if (aspect > 1) {
      // landscape
      CANVAS_W = 2200;
      CANVAS_H = Math.round(CANVAS_W / aspect);
    } else {
      // portrait
      CANVAS_H = 2200;
      CANVAS_W = Math.round(CANVAS_H * aspect);
    }

    const layoutCanvas = document.createElement('canvas');
    const lctx = layoutCanvas.getContext('2d');

    if (objectURL) {
      try {
        const img = await loadImage(objectURL);

        CANVAS_W = img.naturalWidth;
        CANVAS_H = img.naturalHeight;

        layoutCanvas.width = CANVAS_W;
        layoutCanvas.height = CANVAS_H;

        lctx.drawImage(img, 0, 0);
      } catch (_) {
        layoutCanvas.width = CANVAS_W;
        layoutCanvas.height = CANVAS_H;

        lctx.fillStyle = '#f5f4ef';
        lctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
      }
    } else {
      layoutCanvas.width = CANVAS_W;
      layoutCanvas.height = CANVAS_H;

      lctx.fillStyle = '#f5f4ef';
      lctx.fillRect(0, 0, CANVAS_W, CANVAS_H);
    }

    // Draw segments and collect bboxes
    const bboxes = drawSegments(lctx, pg.elements, CANVAS_W, CANVAS_H);

    // Page border
    lctx.globalAlpha = 1;
    lctx.strokeStyle = 'rgba(0,0,0,0.08)';
    lctx.lineWidth   = 1;
    lctx.strokeRect(0, 0, CANVAS_W, CANVAS_H);

    // Save full layout map
    fetch('/save-layout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        filename: `${srcBase}_${pageLabel}.png`,
        dataUrl:  layoutCanvas.toDataURL('image/png'),
      }),
    }).catch((err) => console.warn('save-layout failed:', err));

    // Save individual segment crops from the composited canvas
    bboxes.forEach(({ bbox, element, idx }) => {
      const cropCanvas  = document.createElement('canvas');
      cropCanvas.width  = Math.max(1, Math.round(bbox.w));
      cropCanvas.height = Math.max(1, Math.round(bbox.h));
      const cctx = cropCanvas.getContext('2d');
      cctx.drawImage(
        layoutCanvas,
        Math.round(bbox.x), Math.round(bbox.y),
        Math.round(bbox.w), Math.round(bbox.h),
        0, 0,
        cropCanvas.width, cropCanvas.height,
      );
      const segFilename = `${srcBase}_${pageLabel}_idx${idx}_${element.element_id ? element.element_id.slice(0,8) : idx}.png`;
      fetch('/save-segment', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          type:     element.type || 'Unknown',
          filename: segFilename,
          dataUrl:  cropCanvas.toDataURL('image/png'),
        }),
      }).catch((err) => console.warn('save-segment failed:', err));
    });
  });
}

/* ─── Verify server configuration ──────────────────────────────── */
(async function checkEnvKey() {
  try {
    const res = await fetch('/env-key');
    if (!res.ok) return;
    const { hasKey } = await res.json();
    if (!hasKey) {
      $('statusMsg').textContent = '⚠ Service configuration missing';
      $('statusMsg').style.color = '#E24B4A';
    }
  } catch (_) {}
})();

/* expose removeFile globally for inline onclick */
window.removeFile = removeFile;
}); // end DOMContentLoaded