// Full PDF editor: overlay objects + page management + form filling, baked into the PDF with pdf-lib on save.
import { pdfjsLib, PDFLib, openPdfJs, store, $, $$, h, esc, toast, download, safeName, modal, confirmBox, hexToRgb, winAnsiSafe, loadPdfLib, pickFiles, promptText, rebuildPageTree, gcPdf } from './lib.js';
import { signatureDialog } from './signature.js';
import { BRAND } from './config.js';
import { analyzePage, applyTextEdits, applyImageEdits, redactImages, imageQuad, blockQuads, redactAreas, setFontResolver, setLearnedGlyphs, diffRuns } from './pdftext.js';
import { logicalToVisual, isRtlChar, unshape, hasRtl } from './arabic.js';

const { degrees, StandardFonts, rgb, LineCapStyle, BlendMode } = PDFLib;
const FONTS = {
  Helvetica: { css: 'Arial, Helvetica, sans-serif', base: 0.947, std: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'] },
  Times: { css: '"Times New Roman", Times, serif', base: 0.937, std: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'] },
  Courier: { css: '"Courier New", Courier, monospace', base: 0.866, std: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'] },
};
const PAD = 2, LH = 1.2;
const TOOLDEFS = [
  { id: 'select', g: '⬚', label: 'Select' },
  { id: 'edittext', g: '✎', label: 'Edit' },
  { id: 'text', g: 'T', label: 'Add text' },
  '|',
  { id: 'whiteout', g: '▭', label: 'Whiteout' },
  { id: 'highlight', g: '▬', label: 'Highlight' },
  { id: 'underline', g: 'U̲', label: 'Underline' },
  { id: 'strike', g: 'S̶', label: 'Strike' },
  { id: 'draw', g: '✐', label: 'Draw' },
  { id: 'rect', g: '□', label: 'Rectangle' },
  { id: 'ellipse', g: '○', label: 'Ellipse' },
  { id: 'line', g: '╱', label: 'Line' },
  { id: 'arrow', g: '↗', label: 'Arrow' },
  '|',
  { id: 'signature', g: '✍', label: 'Sign' },
  { id: 'image', g: '🖼', label: 'Image' },
  { id: 'check', g: '✓', label: 'Check' },
  { id: 'cross', g: '✗', label: 'Cross' },
  { id: 'date', g: '📅', label: 'Date' },
  '|',
  { id: 'note', g: '🗨', label: 'Comment' },
  { id: 'link', g: '🔗', label: 'Link' },
];
const STICKY = new Set(['draw', 'highlight', 'underline', 'strike', 'whiteout', 'edittext']);
const uid = () => Math.random().toString(36).slice(2, 10);

// view(scale 1) <-> PDF user space for a page with crop box (x0,y0,w,h) and rotation R
function toPdf(p, vx, vy) {
  const { x0, y0, w, h, rotation: R } = p;
  if (R === 90) return [x0 + vy, y0 + vx];
  if (R === 180) return [x0 + w - vx, y0 + vy];
  if (R === 270) return [x0 + w - vy, y0 + h - vx];
  return [x0 + vx, y0 + h - vy];
}
function toView(p, px, py) {
  const { x0, y0, w, h, rotation: R } = p;
  if (R === 90) return [py - y0, px - x0];
  if (R === 180) return [x0 + w - px, py - y0];
  if (R === 270) return [y0 + h - py, x0 + w - px];
  return [px - x0, y0 + h - py];
}
const viewSize = p => (p.rotation % 180 ? [p.h, p.w] : [p.w, p.h]);

function bboxOf(o) {
  if (o.type === 'line' || o.type === 'arrow') return { x: Math.min(o.x1, o.x2), y: Math.min(o.y1, o.y2), w: Math.abs(o.x2 - o.x1), h: Math.abs(o.y2 - o.y1) };
  return o;
}

export async function openEditor(root, docId, params) {
  root.innerHTML = '<div class="loading"><div><div class="spinner"></div>Opening document…</div></div>';
  const doc = await store.get(docId);
  if (!doc) { root.innerHTML = '<div class="page"><h1>Document not found</h1><a class="btn" href="#/documents">My Documents</a></div>'; return; }

  const es = doc.editState && doc.editState.savedAt === doc.modified ? doc.editState : null;
  const ed = {
    docId, name: doc.name, base: es ? es.base : doc.bytes, images: es ? { ...es.images } : {},
    pages: [], zoom: 1.25, tool: 'select', sel: null, editing: null,
    props: { strike: '#D9363E', under: '#1F5FD6', font: 'Helvetica', size: 14, color: '#111111', bold: false, italic: false, stroke: '#D9363E', fill: '', strokeWidth: 2, opacity: 1, hl: '#FFE14D', draw: '#1F5FD6' },
    undo: [], redo: [], dirty: false, fields: [], formValues: es ? { ...(es.formValues || {}) } : {}, flatten: false,
    pendingImage: null, textCache: {}, rendered: new Map(), textEdits: es?.textEdits ? JSON.parse(JSON.stringify(es.textEdits)) : {},
  };
  // fonts for text the PDF's embedded fonts can't draw: the real font if the user has it, else the closest match
  ed.fontMatches = es?.fontMatches ? { ...es.fontMatches } : {};
  const matchJobs = {}; let matchDoc = null, matchPj = null;
  const getFontMatch = f => {
    if (f.key in ed.fontMatches) return ed.fontMatches[f.key];
    return matchJobs[f.key] ||= (async () => {
      const { matchFont } = await import('./fontmatch.js');
      toast(`Matching the document's ${f.cleanName.replace(/^[A-Z]{6}\+/, '').replace(/^EX_(CFF|TT|T1)_/i, '').replace(/_/g, ' ')} font…`);
      matchDoc ||= await loadPdfLib(ed.base); matchPj ||= await openPdfJs(ed.base);
      const pgs = matchDoc.getPages(); const analyses = [];
      for (let i = 0; i < Math.min(pgs.length, 40); i++) { try { analyses[i] = analyzePage(matchDoc, pgs[i], { pageIndex: i }); } catch { } }
      let m = null; try { m = await matchFont({ pdfjsDoc: matchPj, analyses, fontKey: f.key, fontName: f.cleanName }); } catch (e) { console.warn('font match', e); }
      ed.fontMatches[f.key] = m; markDirty(true); return m;
    })();
  };
  ed.fontEpoch = 0;
  try { const { loadLearned } = await import('./glyphlearn.js'); setLearnedGlyphs(await loadLearned()); } catch { }
  setFontResolver(async (f, { arabic }) => {
    const fm = await import('./fontmatch.js');
    const exact = await fm.findExact(f.cleanName); if (exact) return exact;
    if (!arabic) return null;
    const m = await getFontMatch(f); if (!m) return null;
    const c = await fm.loadCandidate(m.file);
    return { bytes: c.bytes, fk: c.fk, key: m.file, label: `${m.label} (closest free font — ${m.grade || 'close'} match)`, sx: m.sx, sy: m.sy, dy: m.dy, bold: m.bold };
  });
  let pdf;
  try { pdf = await openPdfJs(ed.base); }
  catch (e) {
    if (e.name === 'PasswordException') { root.innerHTML = `<div class="page"><h1>This PDF is password protected</h1><p class="sub">Unlock it first, then edit it.</p><a class="btn primary" href="#/tool/unlock?doc=${docId}">Unlock PDF</a></div>`; return; }
    throw e;
  }
  ed.pdf = pdf;
  if (Object.keys(ed.textEdits).length) { try { const tb = await computeTextBase(ed.base, ed.textEdits, ed.images); pdf.destroy(); pdf = ed.pdf = await openPdfJs(tb.bytes); } catch (e) { console.warn('text edits', e); } }
  if (es) ed.pages = JSON.parse(JSON.stringify(es.pages));
  else for (let i = 0; i < pdf.numPages; i++) {
    const pg = await pdf.getPage(i + 1); const [x0, y0, x1, y1] = pg.view;
    ed.pages.push({ key: uid(), src: i, rotation: pg.rotate % 360, x0, y0, w: x1 - x0, h: y1 - y0, objects: [] });
  }
  await loadFormFields(ed);

  /* ---------- layout ---------- */
  const el = h(`<div class="editor tool-select">
    <div class="ed-top">
      <a class="btn ghost small" href="#/dashboard" title="Back">←</a>
      <button class="btn ghost small mobile-only" id="pagesBtn" title="Pages">☰</button>
      <div class="title" contenteditable="plaintext-only" spellcheck="false"></div>
      <span class="note" id="dirtyNote"></span>
      <div class="spacer"></div>
      <button class="btn small ghost" id="undo" title="Undo (Ctrl+Z)">↶</button>
      <button class="btn small ghost" id="redo" title="Redo (Ctrl+Shift+Z)">↷</button>
      <div class="findbox" title="Find text (Ctrl+F)"><input id="find" placeholder="Find text…"><span id="findn"></span><button class="btn small ghost" id="findp" title="Previous">↑</button><button class="btn small ghost" id="findx" title="Next">↓</button></div>
      <div class="pagejump"><input id="pj" value="1"><span id="pjn"></span></div>
      <div class="zoomctl"><button class="btn small ghost" id="zo">−</button><span id="zv"></span><button class="btn small ghost" id="zi">＋</button><button class="btn small ghost" id="zf" title="Fit width">⤢</button></div>
      <button class="btn small" id="print">🖶 Print</button>
      <button class="btn small" id="more">More ▾</button>
      <button class="btn small" id="dl">⬇ Download</button>
      <button class="btn small primary" id="save">Save</button>
    </div>
    <div class="ed-tools"></div>
    <div class="ed-props"></div>
    <div class="ed-body"><div class="ed-side"></div><div class="ed-canvas"></div></div>
  </div>`);
  root.replaceChildren(el);
  document.getElementById('app').classList.add('editing-mode');
  const titleEl = $('.title', el); titleEl.textContent = ed.name;
  titleEl.onblur = () => { const n = titleEl.textContent.trim(); if (n && n !== ed.name) { ed.name = /\.pdf$/i.test(n) ? n : n + '.pdf'; titleEl.textContent = ed.name; store.rename(docId, ed.name); } };
  titleEl.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); titleEl.blur(); } };
  const toolsEl = $('.ed-tools', el), propsEl = $('.ed-props', el), sideEl = $('.ed-side', el), canvasEl = $('.ed-canvas', el);

  TOOLDEFS.forEach(t => {
    if (t === '|') return toolsEl.appendChild(h('<div class="tsep"></div>'));
    const b = h(`<button class="tbtn" data-tool="${t.id}"><span class="g">${t.g}</span><small>${t.label}</small></button>`);
    b.onclick = () => setTool(t.id);
    toolsEl.appendChild(b);
  });
  if (ed.fields.length) {
    toolsEl.appendChild(h('<div class="tsep"></div>'));
    const fb = h(`<button class="tbtn" title="Form fields"><span class="g">☐</span><small>Form (${ed.fields.length})</small></button>`);
    fb.onclick = () => formMenu(fb);
    toolsEl.appendChild(fb);
  }

  /* ---------- history ---------- */
  const snapshot = () => JSON.stringify({ pages: ed.pages, formValues: ed.formValues, textEdits: ed.textEdits }, (k, v) => k[0] === '_' ? undefined : v);
  function snap() { ed.undo.push(snapshot()); if (ed.undo.length > 150) ed.undo.shift(); ed.redo = []; markDirty(); }
  function restore(s) {
    closeTextEditor(false);
    const o = JSON.parse(s); const before = ed.textEdits; ed.pages = o.pages; ed.formValues = o.formValues; ed.textEdits = o.textEdits || {};
    ed.sel = null; ed.editing = null; syncPages(); renderProps(); markDirty();
    const changed = new Set([...Object.keys(before), ...Object.keys(ed.textEdits)].filter(k => JSON.stringify(before[k]) !== JSON.stringify(ed.textEdits[k])).map(k => +k.split(':')[0]));
    if (changed.size) refreshPreview(changed);
  }
  function undo() { if (!ed.undo.length) return; commitEditing(); ed.redo.push(snapshot()); restore(ed.undo.pop()); }
  function redo() { if (!ed.redo.length) return; ed.undo.push(snapshot()); restore(ed.redo.pop()); }
  function markDirty(v = true) {
    ed.dirty = v; window.__folioDirty = v;
    $('#dirtyNote', el).textContent = v ? '• Unsaved changes' : 'All changes saved';
    $('#undo', el).disabled = !ed.undo.length; $('#redo', el).disabled = !ed.redo.length;
  }
  markDirty(false); $('#dirtyNote', el).textContent = es ? 'Editable layer restored' : '';

  /* ---------- tools ---------- */
  async function setTool(t) {
    commitEditing(); if (t !== 'edittext') await commitTextEditor();
    if (t === 'signature') {
      const sig = await signatureDialog(); if (!sig) return setTool('select');
      ed.pendingImage = { ...sig, kind: 'signature' }; toast('Click on the page where the signature should go');
    }
    if (t === 'image') {
      const [f] = await pickFiles({ accept: 'image/png,image/jpeg,image/webp,image/gif' }); if (!f) return setTool('select');
      ed.pendingImage = { ...(await imageToData(f)), kind: 'image' }; toast('Click on the page to place the image');
    }
    ed.tool = t;
    el.className = `editor tool-${t} ${t === 'edittext' ? 'mode-edittext' : ''}`;
    $$('.tbtn[data-tool]', el).forEach(b => b.classList.toggle('on', b.dataset.tool === t));
    $$('.ed-page', el).forEach(p => p.classList.toggle('crosshair', t !== 'select' && t !== 'edittext'));
    if (t === 'edittext') { $$('.txtlayer', el).forEach(x => x._built = null); for (const p of ed.pages) if (p._rendered) ensureTextLayer(p); toast('Click any text or image to change it — changes are written into the PDF itself'); learnFontsIfNeeded(); }
    if (t !== 'select') select(null);
    if (t !== 'edittext') ed.imgSel = null;
    renderProps();
  }

  /* ---------- pages ---------- */
  let observer;
  function pageSig() { return ed.pages.map(p => p.key + ':' + p.rotation).join('|') + '@' + ed.zoom; }
  let lastSig = '';
  const pageByKey = k => ed.pages.find(p => p.key === k);
  function syncPages() {
    ed.pages.forEach(p => { const e = canvasEl.querySelector(`.ed-page[data-key="${p.key}"]`); if (e) { p._el = e; e._page = p; p._rendered = e._rendered; } });
    const sig = pageSig();
    if (sig !== lastSig) { lastSig = sig; buildPages(); buildThumbs(); }
    else ed.pages.forEach(p => renderObjects(p));
    updatePageLabels();
  }
  function buildPages() {
    observer?.disconnect();
    observer = new IntersectionObserver(ents => ents.forEach(en => { if (en.isIntersecting) renderPageCanvas(en.target._page); }), { root: canvasEl, rootMargin: '600px' });
    canvasEl.replaceChildren();
    ed.pages.forEach(p => {
      const [vw, vh] = viewSize(p);
      const pe = h(`<div class="ed-page" data-key="${p.key}" style="width:${vw * ed.zoom}px;height:${vh * ed.zoom}px"><span class="pagelabel"></span><canvas class="render"></canvas><div class="txtlayer"></div><div class="layer"></div></div>`);
      pe._page = p; p._el = pe;
      pe.classList.toggle('crosshair', ed.tool !== 'select' && ed.tool !== 'edittext');
      bindLayer(pe, $('.layer', pe));
      canvasEl.appendChild(pe); observer.observe(pe);
      renderObjects(p);
      if (ed.tool === 'edittext') ensureTextLayer(p);
    });
    $('#zv', el).textContent = Math.round(ed.zoom * 100) + '%';
  }
  function updatePageLabels() { const pjn = $('#pjn', el); if (pjn) pjn.textContent = '/ ' + ed.pages.length; ed.pages.forEach((p, i) => { const l = p._el && $('.pagelabel', p._el); if (l) l.textContent = `Page ${i + 1} of ${ed.pages.length}`; }); }
  async function renderPageCanvas(p) {
    const k = p.key + ':' + p.rotation + ':' + ed.zoom;
    if (p._rendered === k || !p._el) return; p._rendered = p._el._rendered = k;
    const c = $('canvas.render', p._el); const dpr = Math.min(devicePixelRatio || 1, 2);
    const [vw, vh] = viewSize(p);
    c.style.width = vw * ed.zoom + 'px'; c.style.height = vh * ed.zoom + 'px';
    if (p.src == null) { c.width = vw * ed.zoom * dpr; c.height = vh * ed.zoom * dpr; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); return; }
    const pg = await pdf.getPage(p.src + 1);
    const vp = pg.getViewport({ scale: ed.zoom * dpr, rotation: p.rotation });
    const tmp = document.createElement('canvas'); tmp.width = Math.ceil(vp.width); tmp.height = Math.ceil(vp.height);
    try { await pg.render({ canvasContext: tmp.getContext('2d'), viewport: vp }).promise; } catch (e) { if (e.name !== 'RenderingCancelledException') console.error(e); return; }
    if (p._rendered !== k) return;
    c.width = tmp.width; c.height = tmp.height; c.getContext('2d').drawImage(tmp, 0, 0);
    if (ed.tool === 'edittext') ensureTextLayer(p);
  }

  /* ---------- thumbnails / page management ---------- */
  function buildThumbs() {
    sideEl.replaceChildren(h(`<div class="sbar"><button class="btn small" id="addBlank" title="Insert blank page at end">＋ Blank</button><button class="btn small" id="addPdf" title="Append pages from another PDF">＋ PDF</button></div>`));
    $('#addBlank', sideEl).onclick = () => insertBlank(ed.pages.length);
    $('#addPdf', sideEl).onclick = appendPdf;
    let dragKey = null;
    ed.pages.forEach((p0, i) => {
      const key = p0.key; const cur = () => pageByKey(key);
      const t = h(`<div class="pthumb" draggable="true"><div class="box"><canvas></canvas></div><div class="n">${i + 1}</div>
        <div class="ops"><button title="Rotate right">↻</button><button title="Rotate left">↺</button><button title="Duplicate">⧉</button><button title="Insert blank after">＋</button><button title="Delete">🗑</button></div></div>`);
      const [r1, r2, dup, ins, del] = $$('.ops button', t);
      r1.onclick = e => { e.stopPropagation(); rotatePage(cur(), 90); };
      r2.onclick = e => { e.stopPropagation(); rotatePage(cur(), -90); };
      dup.onclick = e => { e.stopPropagation(); const p = cur(); snap(); const c = JSON.parse(JSON.stringify(stripEl(p))); c.key = uid(); c.objects.forEach(o => o.id = uid()); ed.pages.splice(ed.pages.indexOf(p) + 1, 0, c); syncPages(); };
      ins.onclick = e => { e.stopPropagation(); insertBlank(ed.pages.indexOf(cur()) + 1); };
      del.onclick = e => { e.stopPropagation(); if (ed.pages.length === 1) return toast('A PDF needs at least one page', true); snap(); ed.pages.splice(ed.pages.indexOf(cur()), 1); syncPages(); };
      t.onclick = () => cur()._el.scrollIntoView({ behavior: 'smooth', block: 'start' });
      t.ondragstart = e => { dragKey = key; e.dataTransfer.effectAllowed = 'move'; };
      t.ondragover = e => { e.preventDefault(); $$('.pthumb', sideEl).forEach(x => x.classList.remove('drop-before')); t.classList.add('drop-before'); };
      t.ondragleave = () => t.classList.remove('drop-before');
      t.ondrop = e => {
        e.preventDefault(); t.classList.remove('drop-before');
        const from = ed.pages.findIndex(x => x.key === dragKey); let to = ed.pages.indexOf(cur());
        if (from < 0 || from === to) return; snap();
        const [m] = ed.pages.splice(from, 1); if (from < to) to--; ed.pages.splice(to, 0, m); syncPages();
      };
      sideEl.appendChild(t);
      drawThumb(p0, $('canvas', t));
    });
    const cur = new IntersectionObserver(ents => ents.forEach(en => { if (en.isIntersecting) { const i = ed.pages.indexOf(en.target._page); $$('.pthumb', sideEl).forEach((x, j) => x.classList.toggle('cur', j === i)); } }), { root: canvasEl, threshold: 0.5 });
    ed.pages.forEach(p => p._el && cur.observe(p._el));
  }
  async function drawThumb(p, c) {
    const [vw, vh] = viewSize(p); const s = 116 / vw;
    if (p.src == null) { c.width = 116; c.height = vh * s; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); return; }
    const pg = await pdf.getPage(p.src + 1); const vp = pg.getViewport({ scale: s * 1.5, rotation: p.rotation });
    c.width = vp.width; c.height = vp.height; c.style.width = '116px';
    await pg.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise.catch(() => { });
  }
  function rotatePage(p, d) {
    snap();
    const [ow, oh] = viewSize(p);
    p.rotation = ((p.rotation + d) % 360 + 360) % 360;
    // rotate overlay objects with the page so they stay attached to the same content
    const rot = (x, y) => d === 90 ? [oh - y, x] : [y, ow - x];
    p.objects.forEach(o => {
      if (o.type === 'line' || o.type === 'arrow') { [o.x1, o.y1] = rot(o.x1, o.y1); [o.x2, o.y2] = rot(o.x2, o.y2); return; }
      if (o.type === 'text') { const [nx, ny] = rot(o.x, o.y); o.x = d === 90 ? nx - 20 : nx; o.y = d === 90 ? ny : ny - 20; return; }
      const c = [[o.x, o.y], [o.x + o.w, o.y + o.h]].map(([x, y]) => rot(x, y));
      if (o.type === 'draw' || o.type === 'image' || o.type === 'signature' || o.type === 'check' || o.type === 'cross') {
        const [cx, cy] = rot(o.x + o.w / 2, o.y + o.h / 2); o.x = cx - o.w / 2; o.y = cy - o.h / 2; return; // keep orientation upright
      }
      o.x = Math.min(c[0][0], c[1][0]); o.y = Math.min(c[0][1], c[1][1]); [o.w, o.h] = [o.h, o.w];
    });
    syncPages();
  }
  function insertBlank(at) {
    snap();
    const ref = ed.pages[Math.max(0, at - 1)] || { w: 612, h: 792 };
    ed.pages.splice(at, 0, { key: uid(), src: null, rotation: 0, x0: 0, y0: 0, w: ref.rotation % 180 ? ref.h : ref.w, h: ref.rotation % 180 ? ref.w : ref.h, objects: [] });
    syncPages();
  }
  async function appendPdf() {
    const [f] = await pickFiles(); if (!f) return;
    {
      // Merge into the base document so pages from both files live in one editable PDF.
      try {
        const add = await loadPdfLib(new Uint8Array(await f.arrayBuffer()));
        const base = await loadPdfLib(ed.base);
        const offset = base.getPageCount();
        const copied = await base.copyPages(add, add.getPageIndices());
        copied.forEach(pg => base.addPage(pg));
        const bytes = await base.save();
        snap();
        ed.base = bytes; resetTextEngine(); pdf.destroy(); pdf = ed.pdf = await openPdfJs(await textBaseBytes());
        for (let i = 0; i < copied.length; i++) {
          const pg = await pdf.getPage(offset + i + 1); const [x0, y0, x1, y1] = pg.view;
          ed.pages.push({ key: uid(), src: offset + i, rotation: pg.rotate % 360, x0, y0, w: x1 - x0, h: y1 - y0, objects: [] });
        }
        ed.textCache = {}; ed.pages.forEach(p => p._rendered = null);
        lastSig = ''; syncPages(); toast(`Added ${copied.length} page${copied.length > 1 ? 's' : ''}`);
      } catch (e) { toast(e.message, true); }
    }
  }
  const stripEl = p => JSON.parse(JSON.stringify(p, (k, v) => k[0] === '_' ? undefined : v));

  /* ---------- objects ---------- */
  const findObj = id => { for (const p of ed.pages) { const o = p.objects.find(o => o.id === id); if (o) return [p, o]; } return [null, null]; };
  function select(id) {
    if (ed.editing && ed.editing !== id) commitEditing();
    ed.sel = id;
    $$('.obj.sel', el).forEach(x => x.classList.remove('sel'));
    if (id) { const d = $(`.obj[data-id="${id}"]`, el); d && d.classList.add('sel'); }
    renderProps();
  }
  function renderObjects(p) {
    if (!p._el) return;
    const layer = $('.layer', p._el); const z = ed.zoom;
    layer.replaceChildren();
    p.objects.forEach(o => layer.appendChild(objEl(p, o, z)));
    if (p.src != null) ed.fields.filter(f => f.page === p.src).forEach(f => layer.appendChild(fieldEl(p, f, z)));
  }
  function objEl(p, o, z) {
    const d = h(`<div class="obj ${o.type}" data-id="${o.id}"></div>`);
    if (o.id === ed.sel) d.classList.add('sel');
    const op = o.opacity ?? 1;
    const place = (x, y, w, hh) => Object.assign(d.style, { left: x * z + 'px', top: y * z + 'px', width: w * z + 'px', height: hh * z + 'px' });
    if (o.type === 'text') {
      d.style.left = o.x * z + 'px'; d.style.top = o.y * z + 'px';
      const c = h('<div class="content" spellcheck="false"></div>'); c.textContent = o.text;
      Object.assign(c.style, { fontFamily: FONTS[o.font].css, fontSize: o.size * z + 'px', color: o.color, fontWeight: o.bold ? 700 : 400, fontStyle: o.italic ? 'italic' : 'normal', padding: PAD * z + 'px', opacity: op });
      d.appendChild(c);
      if (ed.editing === o.id) startEditingEl(d, o);
    } else if (o.type === 'whiteout') {
      place(o.x, o.y, o.w, o.h); d.style.background = o.color || '#fff';
      if (o.id !== ed.sel) d.style.outline = '1px dashed rgba(0,0,0,.12)';
    } else if (o.type === 'underline' || o.type === 'strike') {
      place(o.x, o.y, o.w, o.h);
      const t = Math.max(1, o.h * 0.09) * z, yy = o.type === 'underline' ? o.h * z - t : o.h * z * 0.55;
      d.innerHTML = `<svg opacity="${op}"><rect x="0" y="${yy - t / 2}" width="${o.w * z}" height="${t}" fill="${o.color}"/></svg>`;
    } else if (o.type === 'note') {
      place(o.x, o.y, 20, 20); d.innerHTML = '<div class="pin">🗨</div>';
      if (o.text) { const bb = h('<div class="bubble"></div>'); bb.textContent = o.text; d.appendChild(bb); }
    } else if (o.type === 'link') {
      place(o.x, o.y, o.w, o.h); const u = h('<div class="url"></div>'); u.textContent = '🔗 ' + o.url; d.appendChild(u);
    } else if (o.type === 'highlight') {
      place(o.x, o.y, o.w, o.h); Object.assign(d.style, { background: o.color, opacity: o.opacity ?? 0.4, mixBlendMode: 'multiply' });
    } else if (o.type === 'image' || o.type === 'signature') {
      place(o.x, o.y, o.w, o.h); d.style.opacity = op; const im = new Image(); im.src = ed.images[o.img]; im.draggable = false; d.appendChild(im);
    } else if (o.type === 'line' || o.type === 'arrow') {
      const b = bboxOf(o); place(b.x, b.y, b.w, b.h); d.style.pointerEvents = 'none';
      const sw = o.strokeWidth * z, x1 = (o.x1 - b.x) * z, y1 = (o.y1 - b.y) * z, x2 = (o.x2 - b.x) * z, y2 = (o.y2 - b.y) * z;
      let path = `M${x1} ${y1}L${x2} ${y2}`;
      if (o.type === 'arrow') { const [a1, a2] = arrowHead(o.x1, o.y1, o.x2, o.y2, o.strokeWidth); path += `M${(a1[0] - b.x) * z} ${(a1[1] - b.y) * z}L${x2} ${y2}L${(a2[0] - b.x) * z} ${(a2[1] - b.y) * z}`; }
      d.innerHTML = `<svg><path d="${path}" stroke="transparent" stroke-width="${Math.max(12, sw + 8)}" fill="none" style="pointer-events:stroke;cursor:move"/><path d="${path}" stroke="${o.stroke}" stroke-width="${sw}" fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="${op}" style="pointer-events:none"/></svg>`;
      d.style.outline = 'none';
      const h1 = h(`<div class="h" style="left:${x1 - 5}px;top:${y1 - 5}px;cursor:move;pointer-events:auto" data-h="p1"></div>`);
      const h2 = h(`<div class="h" style="left:${x2 - 5}px;top:${y2 - 5}px;cursor:move;pointer-events:auto" data-h="p2"></div>`);
      d.append(h1, h2);
    } else {
      place(o.x, o.y, o.w, o.h);
      const W = o.w * z, H = o.h * z, sw = (o.strokeWidth || 2) * z;
      let inner = '';
      if (o.type === 'rect') inner = `<rect x="0" y="0" width="${W}" height="${H}" fill="${o.fill || 'none'}" stroke="${o.stroke}" stroke-width="${sw}"/>`;
      if (o.type === 'ellipse') inner = `<ellipse cx="${W / 2}" cy="${H / 2}" rx="${W / 2}" ry="${H / 2}" fill="${o.fill || 'none'}" stroke="${o.stroke}" stroke-width="${sw}"/>`;
      if (o.type === 'draw') inner = `<path d="${drawPath(o, z)}" fill="none" stroke="${o.stroke}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
      if (o.type === 'check' || o.type === 'cross') inner = `<path d="${markPath(o.type, W, H)}" fill="none" stroke="${o.stroke}" stroke-width="${Math.max(1.5, Math.min(W, H) * 0.13)}" stroke-linecap="round" stroke-linejoin="round"/>`;
      d.innerHTML = `<svg opacity="${op}">${inner}</svg>`;
    }
    if (o.type !== 'line' && o.type !== 'arrow' && o.type !== 'note') {
      d.appendChild(h('<div class="h se" data-h="se"></div>'));
      if (o.type !== 'text') { d.appendChild(h('<div class="h e" data-h="e"></div>')); d.appendChild(h('<div class="h s" data-h="s"></div>')); }
    }
    const del = h('<button class="del">🗑 Delete</button>');
    if (o.type === 'line' || o.type === 'arrow') { del.style.pointerEvents = 'auto'; del.style.top = '-30px'; }
    del.onpointerdown = e => { e.stopPropagation(); e.preventDefault(); deleteObj(o.id); };
    d.appendChild(del);
    d.addEventListener('pointerdown', e => onObjDown(e, p, o, d));
    return d;
  }
  function arrowHead(x1, y1, x2, y2, sw) {
    const a = Math.atan2(y2 - y1, x2 - x1), L = 8 + sw * 2.5, s = 0.45;
    return [[x2 - L * Math.cos(a - s), y2 - L * Math.sin(a - s)], [x2 - L * Math.cos(a + s), y2 - L * Math.sin(a + s)]];
  }
  function drawPath(o, z) {
    const sx = o.w / o.ow, sy = o.h / o.oh;
    return o.points.map(([x, y], i) => `${i ? 'L' : 'M'}${(x * sx * z).toFixed(1)} ${(y * sy * z).toFixed(1)}`).join('');
  }
  function markPath(t, W, H) {
    if (t === 'check') return `M${W * .12} ${H * .55}L${W * .4} ${H * .85}L${W * .9} ${H * .15}`;
    return `M${W * .15} ${H * .15}L${W * .85} ${H * .85}M${W * .85} ${H * .15}L${W * .15} ${H * .85}`;
  }
  function deleteObj(id) {
    const [p, o] = findObj(id); if (!o) return;
    snap(); p.objects.splice(p.objects.indexOf(o), 1);
    if (ed.sel === id) ed.sel = null; if (ed.editing === id) ed.editing = null;
    renderObjects(p); renderProps();
  }
  function addObj(p, o, { edit } = {}) {
    snap(); o.id = uid(); p.objects.push(o); ed.sel = o.id;
    if (edit) ed.editing = o.id;
    renderObjects(p); renderProps();
    return o;
  }

  /* text editing */
  function startEditingEl(d, o) {
    const c = $('.content', d); d.classList.add('editing', 'sel');
    c.contentEditable = 'plaintext-only';
    if (c.contentEditable !== 'plaintext-only') c.contentEditable = 'true';
    c._before = o.text;
    c.oninput = () => { o.text = c.innerText.replace(/\n$/, ''); };
    c.onkeydown = e => { if (e.key === 'Escape') { e.preventDefault(); commitEditing(); select(o.id); } e.stopPropagation(); };
    c.onpaste = e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); };
    queueMicrotask(() => { c.focus(); const r = document.createRange(); r.selectNodeContents(c); if (o.text) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); } });
  }
  function commitEditing() {
    if (!ed.editing) return;
    const id = ed.editing; ed.editing = null;
    const [p, o] = findObj(id); if (!o) return;
    const d = $(`.obj[data-id="${id}"]`, el);
    const c = d && $('.content', d);
    const before = c?._before;
    if (c) { o.text = c.innerText.replace(/\n$/, ''); c.contentEditable = 'false'; d.classList.remove('editing'); }
    if (!o.text.trim()) { p.objects.splice(p.objects.indexOf(o), 1); if (ed.sel === id) ed.sel = null; renderObjects(p); }
    else if (before !== undefined && before !== o.text) { const cur = o.text; o.text = before; snap(); o.text = cur; }
    renderProps();
  }

  /* pointer interactions */
  function pt(e, p) { const r = p._el.getBoundingClientRect(); return [(e.clientX - r.left) / ed.zoom, (e.clientY - r.top) / ed.zoom]; }
  function onObjDown(e, p, o, d) {
    if (e.button !== 0) return;
    if (ed.editing === o.id && e.target.closest('.content')) return; // typing / selecting text
    e.stopPropagation(); e.preventDefault();
    const wasSel = ed.sel === o.id;
    if (ed.tool !== 'select') setTool('select');
    select(o.id);
    const handle = e.target.dataset?.h;
    const [sx, sy] = pt(e, p);
    const orig = JSON.parse(JSON.stringify(o));
    const before = snapshot(); let moved = false;
    const move = ev => {
      const [x, y] = pt(ev, p); const dx = x - sx, dy = y - sy;
      if (!moved && Math.hypot(dx, dy) * ed.zoom < 3) return; moved = true;
      if (handle === 'p1') { o.x1 = orig.x1 + dx; o.y1 = orig.y1 + dy; }
      else if (handle === 'p2') { o.x2 = orig.x2 + dx; o.y2 = orig.y2 + dy; }
      else if (handle && o.type === 'text') { o.size = Math.max(4, Math.round(orig.size * (1 + dy / Math.max(10, orig.size * 1.4)))); }
      else if (handle) {
        const keep = (o.type === 'image' || o.type === 'signature') && handle === 'se' && !ev.shiftKey;
        if (handle !== 's') o.w = Math.max(4, orig.w + dx);
        if (handle !== 'e') o.h = Math.max(4, keep ? o.w * orig.h / orig.w : orig.h + dy);
      }
      else if (o.type === 'line' || o.type === 'arrow') { o.x1 = orig.x1 + dx; o.x2 = orig.x2 + dx; o.y1 = orig.y1 + dy; o.y2 = orig.y2 + dy; }
      else { o.x = orig.x + dx; o.y = orig.y + dy; }
      const nd = objEl(p, o, ed.zoom); nd.classList.add('sel'); const cur = $(`.obj[data-id="${o.id}"]`, p._el); cur.replaceWith(nd);
    };
    const up = () => {
      removeEventListener('pointermove', move); removeEventListener('pointerup', up);
      if (moved) { ed.undo.push(before); ed.redo = []; markDirty(); renderProps(); }
      else if (o.type === 'text' && wasSel) { ed.editing = o.id; renderObjects(p); }
    };
    addEventListener('pointermove', move); addEventListener('pointerup', up);
  }
  async function editNoteOrLink(o, p) {
    if (o.type === 'note') { const t = await modal({ title: 'Comment', body: `<div class="field"><textarea rows="5" style="width:100%">${esc(o.text || '')}</textarea></div>`, actions: [{ label: 'Cancel', value: null }, { label: 'Save', primary: true, onClick: b => $('textarea', b).value }] }); if (t != null) { snap(); o.text = t; renderObjects(p); } return t; }
    if (o.type === 'link') { const u = await promptText('Link', 'Web address (https://…) or page number', o.url || 'https://'); if (u) { snap(); o.url = u.trim(); renderObjects(p); } return u; }
  }
  function onObjDbl(e) {
    const nd = e.target.closest('.obj.note, .obj.link');
    if (nd) { const [p, o] = findObj(nd.dataset.id); if (o) editNoteOrLink(o, p); return; }
    const d = e.target.closest('.obj.text'); if (!d) return;
    const [p, o] = findObj(d.dataset.id); if (!o) return;
    ed.editing = o.id; ed.sel = o.id; renderObjects(p);
  }
  function bindLayer(pe, layer) {
    layer.addEventListener('dblclick', onObjDbl);
    layer.addEventListener('pointerdown', async e => {
      if (e.button !== 0 || e.target.closest('.obj')) return;
      const p = pe._page;
      commitEditing();
      const [x, y] = pt(e, p); const P = ed.props; const t = ed.tool;
      if (t === 'select' || t === 'edittext') { select(null); return; }
      e.preventDefault();
      if (t === 'text' || t === 'date') {
        const txt = t === 'date' ? new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
        addObj(p, { type: 'text', x, y: y - P.size * 0.6, text: txt, font: P.font, size: P.size, color: P.color, bold: P.bold, italic: P.italic }, { edit: t === 'text' });
        return setToolQuiet('select');
      }
      if (t === 'note') {
        const o = addObj(p, { type: 'note', x: x - 10, y: y - 10, text: '' }); setToolQuiet('select');
        const r = await editNoteOrLink(o, p); if (!r) deleteObj(o.id); return;
      }
      if (t === 'check' || t === 'cross') { addObj(p, { type: t, x: x - 9, y: y - 9, w: 18, h: 18, stroke: P.color === '#111111' ? '#111111' : P.color }); return setToolQuiet('select'); }
      if ((t === 'image' || t === 'signature') && ed.pendingImage) {
        const im = ed.pendingImage; const key = uid(); ed.images[key] = im.data;
        let w = t === 'signature' ? 160 : Math.min(240, im.w); let hh = w * im.h / im.w;
        addObj(p, { type: t, x: x - w / 2, y: y - hh / 2, w, h: hh, img: key });
        ed.pendingImage = null; return setToolQuiet('select');
      }
      // drag-to-create tools
      const box = h('<div class="obj" style="outline:1.5px dashed #2F7DF6;pointer-events:none"></div>'); layer.appendChild(box);
      let pts = [[x, y]]; let last = [x, y];
      const pathSvg = t === 'draw' ? h(`<svg style="position:absolute;inset:0;width:100%;height:100%;pointer-events:none;overflow:visible"><path fill="none" stroke="${P.draw}" stroke-width="${P.strokeWidth * ed.zoom}" stroke-linecap="round" stroke-linejoin="round"/></svg>`) : null;
      if (pathSvg) { box.remove(); layer.appendChild(pathSvg); }
      const move = ev => {
        last = pt(ev, p);
        if (t === 'draw') { pts.push(last); $('path', pathSvg).setAttribute('d', pts.map(([a, b], i) => `${i ? 'L' : 'M'}${a * ed.zoom} ${b * ed.zoom}`).join('')); return; }
        const bx = Math.min(x, last[0]), by = Math.min(y, last[1]);
        Object.assign(box.style, { left: bx * ed.zoom + 'px', top: by * ed.zoom + 'px', width: Math.abs(last[0] - x) * ed.zoom + 'px', height: Math.abs(last[1] - y) * ed.zoom + 'px' });
      };
      const up = async () => {
        removeEventListener('pointermove', move); removeEventListener('pointerup', up); box.remove(); pathSvg?.remove();
        const [ex, ey] = last; let w = Math.abs(ex - x), hh = Math.abs(ey - y), bx = Math.min(x, ex), by = Math.min(y, ey);
        if (t === 'draw') {
          if (pts.length < 2) return;
          const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
          const mx = Math.min(...xs), my = Math.min(...ys), W = Math.max(1, Math.max(...xs) - mx), H = Math.max(1, Math.max(...ys) - my);
          addObj(p, { type: 'draw', x: mx, y: my, w: W, h: H, ow: W, oh: H, points: simplify(pts.map(([a, b]) => [a - mx, b - my]), 0.4), stroke: P.draw, strokeWidth: P.strokeWidth, opacity: P.opacity });
          return select(null);
        }
        if (t === 'line' || t === 'arrow') {
          if (Math.hypot(ex - x, ey - y) < 4) { addObj(p, { type: t, x1: x, y1: y, x2: x + 100, y2: y, stroke: P.stroke, strokeWidth: P.strokeWidth, opacity: P.opacity }); }
          else addObj(p, { type: t, x1: x, y1: y, x2: ex, y2: ey, stroke: P.stroke, strokeWidth: P.strokeWidth, opacity: P.opacity });
          return setToolQuiet('select');
        }
        if (w < 4 && hh < 4) { const dflt = { whiteout: [120, 24], highlight: [140, 16], underline: [140, 14], strike: [140, 14], rect: [120, 80], ellipse: [100, 100], link: [140, 18] }[t]; [w, hh] = dflt; bx = x; by = y; }
        const o = { type: t, x: bx, y: by, w, h: hh };
        if (t === 'whiteout') o.color = '#ffffff';
        if (t === 'highlight') Object.assign(o, { color: P.hl, opacity: 0.4 });
        if (t === 'underline' || t === 'strike') Object.assign(o, { color: t === 'strike' ? P.strike : P.under });
        if (t === 'link') { o.url = ''; addObj(p, o); setToolQuiet('select'); const u = await editNoteOrLink(o, p); if (!u) deleteObj(o.id); return; }
        if (t === 'rect' || t === 'ellipse') Object.assign(o, { stroke: P.stroke, fill: P.fill, strokeWidth: P.strokeWidth, opacity: P.opacity });
        addObj(p, o);
        if (STICKY.has(t)) select(null); else setToolQuiet('select');
      };
      addEventListener('pointermove', move); addEventListener('pointerup', up);
    });
  }
  function setToolQuiet(t) {
    ed.tool = t; el.className = `editor tool-${t}`;
    $$('.tbtn[data-tool]', el).forEach(b => b.classList.toggle('on', b.dataset.tool === t));
    $$('.ed-page', el).forEach(p => p.classList.toggle('crosshair', t !== 'select' && t !== 'edittext'));
    renderProps();
  }
  function simplify(pts, tol) {
    if (pts.length < 3) return pts;
    const out = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) { const l = out[out.length - 1]; if (Math.hypot(pts[i][0] - l[0], pts[i][1] - l[1]) > tol) out.push(pts[i]); }
    out.push(pts[pts.length - 1]); return out.map(([a, b]) => [+a.toFixed(2), +b.toFixed(2)]);
  }

  /* ---------- true text editing (rewrites the PDF's own text) ---------- */
  let libBase = null, origPj = null; const analyses = {};
  async function getAnalysis(src) {
    if (analyses[src]) return analyses[src];
    try { libBase ||= await loadPdfLib(ed.base); analyses[src] = analyzePage(libBase, libBase.getPages()[src], { pageIndex: src }); }
    catch (e) { console.warn('analyze', e); analyses[src] = { blocks: [] }; }
    return analyses[src];
  }
  // fonts that don't say which letter each glyph is: learn it once (OCR + alignment), in the background
  let learning = null;
  function learnFontsIfNeeded() {
    if (learning) return learning;
    return learning = (async () => {
      try {
        libBase ||= await loadPdfLib(ed.base); const N = Math.min(libBase.getPageCount(), 40); const ans = [];
        for (let i = 0; i < N; i++) ans[i] = await getAnalysis(i);
        const unknownLines = ans.reduce((a, an) => a + an.blocks.filter(b => b.unknown).length, 0);
        if (!unknownLines) return;
        const GL = await import('./glyphlearn.js');
        origPj ||= await openPdfJs(ed.base);
        ed.learnProgress = 0; renderProps();
        const known = await GL.loadLearned();
        const r = await GL.learnGlyphs({ pdfjsDoc: origPj, analyses: ans, known, onProgress: f => { ed.learnProgress = f; if (ed.textEditing) renderProps(); }, isCancelled: () => !el.isConnected });
        ed.learnProgress = null;
        const n = Object.values(r.map).reduce((a, m) => a + Object.keys(m).length, 0);
        if (!n || !el.isConnected) { renderProps(); return; }
        await GL.saveLearned(r.map); setLearnedGlyphs(r.map);
        // re-read the pages with the letters now known
        const keepOpen = ed.textEditing; resetTextEngine(); ed.fontEpoch++;
        for (const p of ed.pages) { const tl = p._el && $('.txtlayer', p._el); if (tl) tl._built = null; }
        if (ed.tool === 'edittext') ed.pages.forEach(p => p._el && ensureTextLayer(p));
        const after = (await Promise.all(Array.from({ length: N }, (_, i) => getAnalysis(i)))).reduce((a, an) => a + an.blocks.filter(b => b.unknown).length, 0);
        toast(`Learned ${n} letter shapes of this document's fonts — ${unknownLines - after} of ${unknownLines} text blocks can now be edited without OCR`);
        if (keepOpen && ed.textEditing === keepOpen) renderProps();
      } catch (e) { console.warn('learn glyphs', e); ed.learnProgress = null; }
    })();
  }
  function resetTextEngine() { origPj?.destroy?.(); origPj = null; libBase = null; matchDoc = null; matchPj?.destroy?.(); matchPj = null; for (const k in analyses) delete analyses[k]; tbCache = {}; }
  let tbCache = {};
  async function textBaseBytes() {
    if (!Object.keys(ed.textEdits).length) return ed.base;
    const key = ed.fontEpoch + JSON.stringify(ed.textEdits);
    if (tbCache.key === key && tbCache.base === ed.base) return tbCache.bytes;
    const r = await computeTextBase(ed.base, ed.textEdits, ed.images);
    tbCache = { key, base: ed.base, bytes: r.bytes, report: r.report };
    return r.bytes;
  }
  let previewChain = Promise.resolve();
  function refreshPreview(changed) {
    previewChain = previewChain.then(async () => {
      const bytes = await textBaseBytes();
      const np = await openPdfJs(bytes); const old = pdf; pdf = ed.pdf = np; ed.textCache = {};
      const targets = ed.pages.filter(p => p.src != null && (!changed || changed.has(p.src)));
      targets.forEach(p => { p._rendered = null; if (p._el) p._el._rendered = null; });
      await Promise.all(targets.filter(p => p._el).map(p => renderPageCanvas(p)));
      const th = $$('.pthumb canvas', sideEl); targets.forEach(p => { const i = ed.pages.indexOf(p); if (th[i]) drawThumb(p, th[i]); });
      $$('.txtlayer', el).forEach(x => x._built = null); if (ed.tool === 'edittext') ed.pages.forEach(p => p._rendered && ensureTextLayer(p));
      setTimeout(() => old.destroy(), 3000);
    }).catch(e => { console.error(e); toast('Could not update the text: ' + e.message, true); });
    return previewChain;
  }
  const ocrCache = {};
  const cssFamily = (f, rtl) => {
    const fam = f.cleanName.replace(/[-,](Bold|Italic|Oblique|Regular|Roman|BoldItalic|BoldOblique|Semibold|Medium|Light|Black|MT|PS)+.*$/i, '').replace(/MT$|PS$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');
    const fb = f.mono ? '"Courier New", Courier, monospace' : f.serif ? '"Times New Roman", Times, serif' : 'Arial, Helvetica, sans-serif';
    return rtl ? `"${fam}", "Geeza Pro", "Noto Sans Arabic", "Segoe UI", Tahoma, ${fb}` : `"${fam}", "${f.cleanName}", ${fb}`;
  };
  const rgbHex = a => '#' + a.map(v => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
  const hexRgb = h => [1, 3, 5].map(i => parseInt(h.substr(i, 2), 16) / 255);
  async function ensureTextLayer(p) {
    if (p.src == null || !p._el) return;
    const tl = $('.txtlayer', p._el); const sig = p.rotation + ':' + ed.zoom + ':' + JSON.stringify(ed.textEdits);
    if (tl._built === sig) return; tl._built = sig;
    const an = await getAnalysis(p.src); const z = ed.zoom;
    tl.replaceChildren();
    tl.onpointerdown = e => { if (e.target === tl && ed.imgSel) deselectImage(); };
    addImageBlocks(p, an, tl);
    for (const b of an.blocks) {
      const s0 = b.lines[0].start; const a0 = toView(p, s0[0], s0[1]), a1 = toView(p, s0[0] + b.dir[0] * 10, s0[1] + b.dir[1] * 10);
      if (Math.abs(a1[1] - a0[1]) > 0.05 || a1[0] <= a0[0]) continue; // only text that reads left-to-right on screen
      const pts = blockQuads(b).flat().map(([x, y]) => toView(p, x, y));
      const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
      const box = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys), base: a0[1], left: a0[0] };
      const ce = ed.textEdits[b.id];
      if (ce && (ce.dx || ce.dy)) { const [vx, vy] = userDeltaToView(p, ce.dx || 0, ce.dy || 0); box.x += vx; box.left += vx; box.y += vy; box.base += vy; }
      const sp = h('<span class="tblock"></span>'); sp.dataset.id = b.id;
      Object.assign(sp.style, { left: (box.x - 2) * z + 'px', top: (box.y - 2) * z + 'px', width: (box.w + 4) * z + 'px', height: (box.h + 4) * z + 'px' });
      sp.title = `${b.font.cleanName} · ${Math.round(b.em * 10) / 10} pt${b.font.subset ? ' (embedded subset)' : b.font.embedded ? ' (embedded)' : ''}`;
      if (ed.textEdits[b.id]) sp.classList.add('edited');
      sp.onpointerdown = e => startBlockDrag(e, p, b, box, sp);
      tl.appendChild(sp);
    }
  }
  const viewDeltaToUser = (p, vx, vy) => { const A = toPdf(p, 0, 0), B = toPdf(p, vx, vy); return [B[0] - A[0], B[1] - A[1]]; };
  const userDeltaToView = (p, ux, uy) => { const A = toView(p, 0, 0), B = toView(p, ux, uy); return [B[0] - A[0], B[1] - A[1]]; };
  // Press-and-drag a text block to move it; a plain click opens it for editing.
  function startBlockDrag(e, p, b, box, sp) {
    e.preventDefault(); e.stopPropagation();
    if (ed.textEditing?.b.id === b.id) return;
    const z = ed.zoom, sx = e.clientX, sy = e.clientY; let moved = false, cover = null;
    const mv = ev => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (!moved && Math.hypot(dx, dy) < 5) return;
      if (!moved) {
        moved = true; commitTextEditor();
        // lift the text: cover its spot and drag a snapshot of it
        const { bg } = sampleColors(p, { x: box.x, top: box.y, w: box.w, hgt: box.h });
        cover = h('<div class="tcover"></div>'); Object.assign(cover.style, { left: (box.x - 1.5) * z + 'px', top: (box.y - 1.5) * z + 'px', width: (box.w + 3) * z + 'px', height: (box.h + 3) * z + 'px', background: bg });
        p._el.appendChild(cover);
        try {
          const rc = $('canvas.render', p._el); const k = rc.width / viewSize(p)[0];
          const g = document.createElement('canvas'); g.width = Math.ceil((box.w + 4) * k); g.height = Math.ceil((box.h + 4) * k);
          g.getContext('2d').drawImage(rc, (box.x - 2) * k, (box.y - 2) * k, g.width, g.height, 0, 0, g.width, g.height);
          Object.assign(g.style, { width: '100%', height: '100%', display: 'block' }); sp.appendChild(g);
        } catch { }
        sp.classList.add('dragging');
      }
      sp.style.transform = `translate(${dx}px,${dy}px)`;
    };
    const up = async ev => {
      removeEventListener('pointermove', mv); removeEventListener('pointerup', up);
      if (!moved) return openTextEditor(p, b, box, e);
      const [ux, uy] = viewDeltaToUser(p, (ev.clientX - sx) / z, (ev.clientY - sy) / z);
      snap();
      const cur = { ...(ed.textEdits[b.id] || {}) }; cur.dx = (cur.dx || 0) + ux; cur.dy = (cur.dy || 0) + uy;
      ed.textEdits[b.id] = cur;
      await refreshPreview(new Set([p.src]));
      cover?.remove();
    };
    const cancel = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', cancel); sp.style.transform = ''; sp.classList.remove('dragging'); sp.querySelector('canvas')?.remove(); cover?.remove(); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', cancel);
  }
  /* ---------- editing the PDF's own images (stored with the text edits as '<page>:img<n>') ---------- */
  const mmul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
  const minv = m => { const d = m[0] * m[3] - m[1] * m[2]; return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d]; };
  const viewMat = p => { const o = toView(p, 0, 0), a = toView(p, 1, 0), b = toView(p, 0, 1); return [a[0] - o[0], a[1] - o[1], b[0] - o[0], b[1] - o[1], o[0], o[1]]; };
  const imgState = rec => { const e = ed.textEdits[rec.id] || {}; return { e, m: e.m || rec.m, clip: e.clip || null }; };
  function imgViewBox(p, rec) {
    const { m, clip } = imgState(rec); const q = imageQuad(m, clip).map(([x, y]) => toView(p, x, y));
    const xs = q.map(a => a[0]), ys = q.map(a => a[1]);
    return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  }
  function addImageBlocks(p, an, tl) {
    const z = ed.zoom;
    for (const rec of an.images || []) {
      const st = ed.textEdits[rec.id]; if (st?.del) continue;
      const box = imgViewBox(p, rec); if (box.w < 4 || box.h < 4) continue;
      const d = h('<div class="iblock"><i class="h nw"></i><i class="h ne"></i><i class="h sw"></i><i class="h se"></i></div>'); d.dataset.id = rec.id;
      Object.assign(d.style, { left: box.x * z + 'px', top: box.y * z + 'px', width: box.w * z + 'px', height: box.h * z + 'px' });
      if (st) d.classList.add('edited'); if (ed.imgSel?.rec.id === rec.id) { d.classList.add('sel'); ed.imgSel.p = p; ed.imgSel.rec = rec; }
      d.title = `Image · ${rec.w}×${rec.h} px — drag to move, corners to resize`;
      d.onpointerdown = e => startImageDrag(e, p, rec, box, d);
      tl.appendChild(d);
    }
  }
  function selectImage(p, rec) {
    if (ed.textEditing) commitTextEditor();
    select(null); ed.imgSel = { p, rec };
    $$('.iblock.sel', el).forEach(x => x.classList.remove('sel')); $(`.iblock[data-id="${rec.id}"]`, p._el)?.classList.add('sel');
    renderProps();
  }
  function deselectImage() { ed.imgSel = null; $$('.iblock.sel', el).forEach(x => x.classList.remove('sel')); renderProps(); }
  async function setImageEdit(p, rec, next) {
    snap();
    if (next) ed.textEdits[rec.id] = next; else delete ed.textEdits[rec.id];
    await refreshPreview(new Set([p.src])); renderProps();
  }
  // A: affine map in view space (applied after the image's current placement)
  function transformImage(p, rec, A) {
    const V = viewMat(p); const { e, m } = imgState(rec);
    return setImageEdit(p, rec, { ...e, m: mmul(mmul(mmul(m, V), A), minv(V)).map(v => Math.round(v * 1e5) / 1e5) });
  }
  function aboutCenter(p, rec, R) { const b = imgViewBox(p, rec); const cx = b.x + b.w / 2, cy = b.y + b.h / 2; return mmul(mmul([1, 0, 0, 1, -cx, -cy], R), [1, 0, 0, 1, cx, cy]); }
  function startImageDrag(e, p, rec, box, d) {
    e.preventDefault(); e.stopPropagation();
    const handle = e.target.classList.contains('h') ? [...e.target.classList].find(c => c !== 'h') : null;
    if (ed.imgSel?.rec.id !== rec.id) selectImage(p, rec);
    const z = ed.zoom, sx = e.clientX, sy = e.clientY, start = { ...box }; let cur = { ...box }, moved = false, cover = null;
    const lift = () => {
      const { bg } = sampleColors(p, { x: box.x, top: Math.max(0, box.y - 5), w: box.w, hgt: 4 });
      cover = h('<div class="tcover"></div>'); Object.assign(cover.style, { left: box.x * z + 'px', top: box.y * z + 'px', width: box.w * z + 'px', height: box.h * z + 'px', background: bg });
      p._el.appendChild(cover);
      try {
        const rc = $('canvas.render', p._el); const k = rc.width / viewSize(p)[0];
        const g = document.createElement('canvas'); g.width = Math.max(1, Math.ceil(box.w * k)); g.height = Math.max(1, Math.ceil(box.h * k));
        g.getContext('2d').drawImage(rc, box.x * k, box.y * k, g.width, g.height, 0, 0, g.width, g.height);
        g.className = 'snap'; d.prepend(g);
      } catch { }
      d.classList.add('dragging');
    };
    const mv = ev => {
      const dx = (ev.clientX - sx) / z, dy = (ev.clientY - sy) / z;
      if (!moved && Math.hypot(dx * z, dy * z) < 4) return;
      if (!moved) { moved = true; lift(); }
      if (!handle) cur = { ...start, x: start.x + dx, y: start.y + dy };
      else {
        const W = handle.includes('w'), Nn = handle.includes('n');
        const ax = W ? start.x + start.w : start.x, ay = Nn ? start.y + start.h : start.y;
        let w = Math.abs((W ? start.x : start.x + start.w) + dx - ax), hh = Math.abs((Nn ? start.y : start.y + start.h) + dy - ay);
        if (!ev.shiftKey) { const k = Math.max(w / start.w, hh / start.h); w = start.w * k; hh = start.h * k; }
        w = Math.max(4, w); hh = Math.max(4, hh);
        cur = { x: W ? ax - w : ax, y: Nn ? ay - hh : ay, w, h: hh };
      }
      Object.assign(d.style, { left: cur.x * z + 'px', top: cur.y * z + 'px', width: cur.w * z + 'px', height: cur.h * z + 'px' });
    };
    const end = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); removeEventListener('pointercancel', cancel); };
    const up = async () => {
      end(); if (!moved) return;
      const kx = cur.w / start.w, ky = cur.h / start.h;
      await transformImage(p, rec, [kx, 0, 0, ky, cur.x - start.x * kx, cur.y - start.y * ky]);
      cover?.remove();
    };
    const cancel = () => { end(); cover?.remove(); d.classList.remove('dragging'); d.querySelector('.snap')?.remove(); Object.assign(d.style, { left: start.x * z + 'px', top: start.y * z + 'px', width: start.w * z + 'px', height: start.h * z + 'px' }); };
    addEventListener('pointermove', mv); addEventListener('pointerup', up); addEventListener('pointercancel', cancel);
  }
  async function replaceImage() {
    const { p, rec } = ed.imgSel;
    const [f] = await pickFiles({ accept: 'image/png,image/jpeg,image/webp,image/gif' }); if (!f) return;
    const im = await imageToData(f); const key = uid(); ed.images[key] = im.data;
    const box = imgViewBox(p, rec); const a = im.w / im.h; let nw = box.w, nh = box.w / a; if (nh > box.h) { nh = box.h; nw = box.h * a; }
    const x0 = box.x + (box.w - nw) / 2, y0 = box.y + (box.h - nh) / 2;
    await setImageEdit(p, rec, { m: mmul([nw, 0, 0, -nh, x0, y0 + nh], minv(viewMat(p))).map(v => Math.round(v * 1e5) / 1e5), img: key });
    toast('Image replaced');
  }
  async function saveImageFile() {
    const { p, rec } = ed.imgSel; const e = ed.textEdits[rec.id]; const base = `${safeName(ed.name).replace(/\.pdf$/i, '')}-page${p.src + 1}-image${rec.ord + 1}`;
    try {
      if (e?.img) { const url = ed.images[e.img]; const jpg = /^data:image\/jpe?g/.test(url); return download(Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0)), base + (jpg ? '.jpg' : '.png'), jpg ? 'image/jpeg' : 'image/png'); }
      const { exportImage } = await import('./pdfimage.js');
      libBase ||= await loadPdfLib(ed.base); origPj ||= await openPdfJs(ed.base);
      const r = await exportImage(libBase, rec, { pdfjsPage: await origPj.getPage(p.src + 1), ordinal: rec.ord });
      download(r.bytes, `${base}.${r.ext}`, r.type);
    } catch (err) { console.warn(err); toast('This image is stored in a format that can\'t be exported', true); }
  }
  // Crop window: shows `src` (a canvas) and returns the kept part as fractions {x,y,w,h}, or null
  async function cropDialog(src, title = 'Crop image') {
    const s = Math.min(Math.min(520, innerWidth - 70) / src.width, Math.min(400, innerHeight - 250) / src.height); const W = src.width * s, H = src.height * s;
    const body = h(`<div><p class="note" style="margin:0 0 10px">Drag the frame or its corners to choose the part of the image to keep.</p><div class="cropwrap" style="width:${W}px;height:${H}px"><div class="croprect"><i class="h nw"></i><i class="h ne"></i><i class="h sw"></i><i class="h se"></i></div></div></div>`);
    const wrap = $('.cropwrap', body), rect = $('.croprect', body); wrap.prepend(src);
    const r = { x: 0, y: 0, w: W, h: H }; const lay = () => Object.assign(rect.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px' }); lay();
    rect.onpointerdown = e => {
      e.preventDefault(); const hd = e.target.classList.contains('h') ? [...e.target.classList].find(c => c !== 'h') : null; const s0 = { ...r }, sx = e.clientX, sy = e.clientY;
      const mv = ev => {
        const dx = ev.clientX - sx, dy = ev.clientY - sy;
        if (!hd) { r.x = Math.max(0, Math.min(W - s0.w, s0.x + dx)); r.y = Math.max(0, Math.min(H - s0.h, s0.y + dy)); }
        else {
          let x0 = s0.x, y0 = s0.y, x1 = s0.x + s0.w, y1 = s0.y + s0.h;
          if (hd.includes('w')) x0 = Math.max(0, Math.min(x1 - 10, x0 + dx)); else x1 = Math.min(W, Math.max(x0 + 10, x1 + dx));
          if (hd.includes('n')) y0 = Math.max(0, Math.min(y1 - 10, y0 + dy)); else y1 = Math.min(H, Math.max(y0 + 10, y1 + dy));
          Object.assign(r, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
        }
        lay();
      };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    };
    const ok = await modal({ title, body, width: W + 60, actions: [{ label: 'Cancel', value: false }, { label: 'Apply crop', primary: true, value: true }] });
    return ok ? { x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H } : null;
  }
  async function cropImage() {
    const { p, rec } = ed.imgSel; const box = imgViewBox(p, rec);
    const g = document.createElement('canvas');
    try {
      const rc = $('canvas.render', p._el); const k = rc.width / viewSize(p)[0];
      g.width = Math.max(1, Math.round(box.w * k)); g.height = Math.max(1, Math.round(box.h * k));
      g.getContext('2d').drawImage(rc, box.x * k, box.y * k, box.w * k, box.h * k, 0, 0, g.width, g.height);
    } catch { g.width = Math.max(1, Math.round(box.w)); g.height = Math.max(1, Math.round(box.h)); }
    const f = await cropDialog(g); if (!f) return;
    const { e, m, clip } = imgState(rec); const Mvi = minv(mmul(m, viewMat(p)));
    const R = { x: box.x + f.x * box.w, y: box.y + f.y * box.h, w: f.w * box.w, h: f.h * box.h };
    const uv = [[R.x, R.y], [R.x + R.w, R.y], [R.x + R.w, R.y + R.h], [R.x, R.y + R.h]].map(([vx, vy]) => [Mvi[0] * vx + Mvi[2] * vy + Mvi[4], Mvi[1] * vx + Mvi[3] * vy + Mvi[5]]);
    const c0 = clip || [0, 0, 1, 1]; const us = uv.map(q => q[0]), vs = uv.map(q => q[1]);
    const nc = [Math.max(c0[0], Math.min(...us)), Math.max(c0[1], Math.min(...vs)), Math.min(c0[2], Math.max(...us)), Math.min(c0[3], Math.max(...vs))].map(v => Math.round(Math.max(0, Math.min(1, v)) * 1e5) / 1e5);
    if (nc[2] - nc[0] < 0.002 || nc[3] - nc[1] < 0.002) return;
    await setImageEdit(p, rec, { ...e, clip: nc });
  }
  // Rotate / flip / crop a picture or signature you placed yourself: the change is baked into the image
  async function editPlacedImage(kind) {
    const [p, o] = findObj(ed.sel); if (!o?.img) return;
    const url = ed.images[o.img]; const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const W = img.naturalWidth, H = img.naturalHeight; const c = document.createElement('canvas'); const g = () => c.getContext('2d');
    let geo = null;
    if (kind === 'crop') {
      const src = document.createElement('canvas'); src.width = W; src.height = H; src.getContext('2d').drawImage(img, 0, 0);
      const f = await cropDialog(src); if (!f) return;
      c.width = Math.max(1, Math.round(f.w * W)); c.height = Math.max(1, Math.round(f.h * H)); g().drawImage(img, f.x * W, f.y * H, c.width, c.height, 0, 0, c.width, c.height);
      geo = { x: o.x + f.x * o.w, y: o.y + f.y * o.h, w: o.w * f.w, h: o.h * f.h };
    } else if (kind === 'left' || kind === 'right') {
      c.width = H; c.height = W; const x = g(); x.translate(H / 2, W / 2); x.rotate(kind === 'right' ? Math.PI / 2 : -Math.PI / 2); x.drawImage(img, -W / 2, -H / 2);
      const cx = o.x + o.w / 2, cy = o.y + o.h / 2; geo = { x: cx - o.h / 2, y: cy - o.w / 2, w: o.h, h: o.w };
    } else {
      c.width = W; c.height = H; const x = g(); if (kind === 'fliph') { x.translate(W, 0); x.scale(-1, 1); } else { x.translate(0, H); x.scale(1, -1); } x.drawImage(img, 0, 0);
    }
    const jpg = /^data:image\/jpe?g/.test(url); const key = uid();
    snap(); ed.images[key] = c.toDataURL(jpg ? 'image/jpeg' : 'image/png', 0.92); o.img = key; if (geo) Object.assign(o, geo);
    renderObjects(p); renderProps();
  }
  function renderImageProps() {
    const { p, rec } = ed.imgSel; const e = ed.textEdits[rec.id] || {}; propsEl.replaceChildren();
    const add = x => propsEl.appendChild(typeof x === 'string' ? h(x) : x);
    const btn = (html, title, fn, cls = '') => { const b = h(`<button class="btn small ${cls}" title="${esc(title)}">${html}</button>`); b.onclick = fn; add(b); return b; };
    add(`<span class="hint"><b>Image</b> · ${rec.w}×${rec.h} px${e.img ? ' · replaced' : ''}${e.clip ? ' · cropped' : ''}</span>`);
    btn('Replace…', 'Swap in a different picture', replaceImage);
    btn('⟲', 'Rotate left', () => transformImage(p, rec, aboutCenter(p, rec, [0, -1, 1, 0, 0, 0])));
    btn('⟳', 'Rotate right', () => transformImage(p, rec, aboutCenter(p, rec, [0, 1, -1, 0, 0, 0])));
    btn('⇋', 'Flip horizontally', () => transformImage(p, rec, aboutCenter(p, rec, [-1, 0, 0, 1, 0, 0])));
    btn('⇅', 'Flip vertically', () => transformImage(p, rec, aboutCenter(p, rec, [1, 0, 0, -1, 0, 0])));
    btn('Crop…', 'Crop the image', cropImage);
    btn('Save image', 'Download this image', saveImageFile);
    if (ed.textEdits[rec.id]) btn('Reset', 'Undo all changes to this image', () => setImageEdit(p, rec, null));
    add('<span class="hint mhide">Drag to move · corners resize (Shift = free)</span>');
    add('<span style="flex:1"></span>');
    btn('Delete', 'Remove this image from the PDF', () => deleteImage(), 'danger');
  }
  async function deleteImage() { const { p, rec } = ed.imgSel; const e = ed.textEdits[rec.id] || {}; ed.imgSel = null; await setImageEdit(p, rec, { ...e, del: true }); toast('Image removed'); }
  function editorCss(te) {
    const { b, style } = te; const f = b.font, z = ed.zoom;
    const size = (style.size ?? b.size) / b.size * b.em; // visual size in pt
    const rtl = te.rtl ?? b.rtl;
    const fam = style.font && style.font !== 'original' ? { serif: '"Times New Roman", Times, serif', sans: 'Arial, Helvetica, sans-serif', mono: '"Courier New", monospace' }[style.font] : cssFamily(f, rtl);
    const lh = b.multi ? (b.lead / b.size) : 1.2;
    return { fontFamily: fam, fontSize: size * z + 'px', lineHeight: lh, color: style.color ? rgbHex(style.color) : rgbHex(b.rgb), fontWeight: (style.bold ?? (f.bold || (rtl && /medium|semi|demi|heavy|black/i.test(f.cleanName)))) ? 700 : 400, fontStyle: (style.italic ?? f.italic) ? 'italic' : 'normal', textAlign: style.align || (rtl ? 'right' : 'left'), direction: rtl ? 'rtl' : 'ltr' };
  }
  async function fontDialog(f) {
    const fm = await import('./fontmatch.js');
    const nice = f.cleanName.replace(/^[A-Z]{6}\+/, '').replace(/^EX_(CFF|TT|T1)_/i, '').replace(/_/g, ' ');
    const draw = async () => {
      const exact = await fm.findExact(f.cleanName); const m = ed.fontMatches[f.key]; const mine = await fm.listUserFonts();
      body.innerHTML = `<p style="margin-top:0">This PDF only contains the letters it already uses from <b>${esc(nice)}</b>. Any other letter has to come from a font file.</p>
        <div class="fd-status ${exact ? 'ok' : ''}">${exact ? `✓ Using <b>${esc(exact.label)}</b> — new text uses the genuine font.` : m ? `Now using the closest free font: <b>${esc(m.label)}</b> — a ${esc(m.grade || 'close')} match in shape and weight.` : 'Not measured yet — the closest free font is chosen when you edit text in this font.'}</div>
        <h4>Exact match</h4><p class="note">Add the original font file (.ttf or .otf) that you have a licence for. It stays in this browser and is used for every document that uses this font.</p>
        <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-a="up">Upload font file…</button>${fm.localFontsSupported() ? '<button class="btn" data-a="loc">Use fonts installed on this computer</button>' : ''}</div>
        ${mine.length ? `<h4>Your fonts</h4><ul class="fd-list">${mine.map(u => `<li><span>${esc(u.name)}</span><button class="btn small ghost" data-rm="${esc(u.id)}">Remove</button></li>`).join('')}</ul>` : ''}`;
      $('[data-a=up]', body).onclick = async () => {
        const [file] = await pickFiles({ accept: '.ttf,.otf,font/ttf,font/otf,application/font-sfnt' }); if (!file) return;
        try {
          const fk = window.fontkit.create(new Uint8Array(await file.arrayBuffer())); const keys = fm.fileKeys(fk); const want = fm.normName(f.cleanName);
          let alias = null;
          if (!keys.some(k => k === want || k === want.replace(/bold$/, ''))) {
            const ok = await modal({ title: 'Different font name', body: h(`<p>This file is <b>${esc(fk.fullName || file.name)}</b>, but the PDF uses <b>${esc(nice)}</b>. Use it for “${esc(nice)}” anyway?</p>`), actions: [{ label: 'Cancel', value: false }, { label: 'Use it', primary: true, value: true }] });
            if (!ok) return; alias = f.cleanName;
          }
          await fm.addUserFont(file, alias); await fontsChanged(); toast(`${fk.fullName || file.name} added`);
        } catch (e) { toast(e.message, true); }
        draw();
      };
      $('[data-a=loc]', body)?.addEventListener('click', async () => {
        try { const n = await fm.requestLocalFonts(); const ex = await fm.findExact(f.cleanName); toast(ex ? `Found ${ex.label}` : `${n} installed fonts checked — ${nice} isn't installed on this computer`, !ex); await fontsChanged(); }
        catch { toast('The browser didn\'t allow access to installed fonts', true); }
        draw();
      });
      body.querySelectorAll('[data-rm]').forEach(bt => bt.onclick = async () => { await fm.removeUserFont(bt.dataset.rm); await fontsChanged(); draw(); });
    };
    const body = h('<div class="fontdlg"></div>'); draw();
    await modal({ title: 'Match the original font', body, width: 520, actions: [{ label: 'Close', primary: true, value: true }] });
  }
  async function fontsChanged() {
    ed.fontEpoch++; if (ed.textEditing) { ed.textEditing.exactFont = null; checkExactFont(ed.textEditing); }
    const pagesWithEdits = new Set(Object.keys(ed.textEdits).map(id => +id.split(':')[0]));
    if (pagesWithEdits.size) await refreshPreview(pagesWithEdits);
  }
  async function checkExactFont(te) {
    try { const fm = await import('./fontmatch.js'); const ex = await fm.findExact(te.b.font.cleanName); if (ex && ed.textEditing === te) { te.exactFont = ex.label.replace(/ \(.*\)$/, ''); renderProps(); } } catch { }
  }
  async function openTextEditor(p, b, box, ev) {
    if (ed.textEditing?.b.id === b.id) return;
    await commitTextEditor();
    const z = ed.zoom; const cur = ed.textEdits[b.id] || {};
    const { bg } = sampleColors(p, { x: box.x, top: box.y, w: box.w, hgt: box.h });
    const pageW = viewSize(p)[0];
    let align = cur.align;
    if (!align && !b.multi && Math.abs(box.x + box.w / 2 - pageW / 2) < pageW * 0.02 && box.x > pageW * 0.2) align = 'center';
    const needsOcr = cur.text == null && b.unknown > 0;
    const te = ed.textEditing = { p, b, box, style: { size: cur.size, color: cur.color, font: cur.font, bold: cur.bold, italic: cur.italic, align }, original: cur.text ?? (needsOcr ? (ocrCache[b.id] ?? '') : b.text) };
    checkExactFont(te);
    // learn the letter shapes used on every page, so the coverage hint knows what the document's font can draw
    if (b.rtl || hasRtl(te.original || '')) (async () => { try { await getAnalysis(p.src); const N = Math.min(libBase.getPageCount(), 80); for (let i = 0; i < N; i++) await getAnalysis(i); if (ed.textEditing === te) renderProps(); } catch { } })();
    if (needsOcr && ocrCache[b.id] != null) te.ocrText = ocrCache[b.id];
    const cover = h('<div class="tcover"></div>');
    Object.assign(cover.style, { left: (box.x - 1.5) * z + 'px', top: (box.y - 1.5) * z + 'px', width: (box.w + 3) * z + 'px', height: (box.h + 3) * z + 'px', background: bg });
    const ta = h('<div class="tedit" spellcheck="false"></div>'); ta.textContent = te.original;
    // mixed styles (bold words, links, a second font) are shown as they look in the document, and kept
    if (b.styles && !b.rtl && te.original) { const runs = cur.text == null ? b.runs : cur.runs || diffRuns(b.text, b.runs, cur.text); showRuns(ta, te.original, runs, b); }
    if (b.unknown && !b.mixed && te.original && [...te.original].some(isRtlChar)) te.rtl = true; ta.dir = (te.rtl ?? b.rtl) ? 'rtl' : 'ltr';
    const handle = h('<div class="tmove" title="Drag to move this text (Alt + arrow keys to nudge)">✥</div>');
    te.cover = cover; te.ta = ta; te.handle = handle; te.move = [0, 0];
    p._el.append(cover, ta, handle);
    handle.addEventListener('pointerdown', ev => {
      ev.preventDefault(); ev.stopPropagation(); const sx = ev.clientX, sy = ev.clientY, m0 = [...te.move];
      const mv = e2 => { te.move = [m0[0] + (e2.clientX - sx) / ed.zoom, m0[1] + (e2.clientY - sy) / ed.zoom]; layoutTextEditor(); };
      const up = () => { removeEventListener('pointermove', mv); removeEventListener('pointerup', up); ta.focus(); };
      addEventListener('pointermove', mv); addEventListener('pointerup', up);
    });
    layoutTextEditor();
    ta.contentEditable = 'plaintext-only'; if (ta.contentEditable !== 'plaintext-only') ta.contentEditable = 'true';
    ta.addEventListener('pointerdown', e => e.stopPropagation());
    ta.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.altKey && e.key.startsWith('Arrow')) { e.preventDefault(); const st = e.shiftKey ? 10 : 1; te.move[0] += e.key === 'ArrowLeft' ? -st : e.key === 'ArrowRight' ? st : 0; te.move[1] += e.key === 'ArrowUp' ? -st : e.key === 'ArrowDown' ? st : 0; layoutTextEditor(); return; }
      if (e.key === 'Escape') { e.preventDefault(); closeTextEditor(false); }
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !b.multi && !e.shiftKey)) { e.preventDefault(); commitTextEditor(); }
    });
    ta.addEventListener('input', () => { te.touched = true; ta.classList.remove('reading'); renderProps(); });
    ta.addEventListener('paste', e => { e.preventDefault(); document.execCommand('insertText', false, e.clipboardData.getData('text/plain')); });
    ta.focus();
    if (needsOcr && te.ocrText == null) readBlockText(te);
    // put the caret where the user clicked
    try { const r = document.caretRangeFromPoint ? document.caretRangeFromPoint(ev.clientX, ev.clientY) : null; if (r && ta.contains(r.startContainer)) { const s = getSelection(); s.removeAllRanges(); s.addRange(r); } } catch { }
    renderProps();
  }
  // Text drawn with a font that doesn't say which letters its glyphs are (common in utility bills
  // and bank statements) is read back with offline OCR so the user can start from the real wording.
  async function readBlockText(te) {
    const { p, b, box, ta } = te; ta.classList.add('reading'); ta.dataset.ph = 'Reading text…'; renderProps();
    try {
      let text = ocrCache[b.id];
      if (text == null) {
        const pg = await pdf.getPage(p.src + 1); const sc = Math.max(3, 64 / Math.max(4, box.h)); const pad = 3;
        const vp = pg.getViewport({ scale: sc, rotation: p.rotation });
        const c = document.createElement('canvas'); c.width = Math.ceil((box.w + pad * 2) * sc); c.height = Math.ceil((box.h + pad * 2) * sc);
        const cx = c.getContext('2d'); cx.fillStyle = '#fff'; cx.fillRect(0, 0, c.width, c.height);
        await pg.render({ canvasContext: cx, viewport: vp, transform: [1, 0, 0, 1, -(box.x - pad) * sc, -(box.y - pad) * sc] }).promise;
        const { ocrCanvas, PSM } = await import('./ocr.js');
        const r = await ocrCanvas(c, { langs: b.rtl ? 'ara' : 'ara+eng', psm: b.multi ? PSM.BLOCK : PSM.SINGLE_LINE });
        text = (r.text || '').replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
        if (!b.multi) text = text.replace(/\n/g, ' ');
        text = text.replace(/^[\s؛،;|]+|[\s؛،;|]+$/g, '');
        ocrCache[b.id] = text;
      }
      if (ed.textEditing === te && !te.touched) {
        ta.textContent = text; te.original = text; te.ocrText = text;
        te.rtl = b.mixed ? b.rtl : [...text].some(isRtlChar) || b.rtl; ta.dir = te.rtl ? 'rtl' : 'ltr'; layoutTextEditor();
      }
    } catch (e) { console.warn('ocr', e); if (ed.textEditing === te) toast('Couldn\'t read this text automatically — type the new text', true); te.ocrText = ''; }
    ta.classList.remove('reading'); if (ed.textEditing === te) renderProps();
  }
  function layoutTextEditor() {
    const te = ed.textEditing; if (!te) return; const { b, box, ta } = te; const z = ed.zoom;
    const css = editorCss(te); Object.assign(ta.style, css);
    const fsPx = parseFloat(css.fontSize); const lhPx = css.lineHeight * fsPx;
    const ascent = 0.9, descent = 0.215; // typical metrics of the CSS stand-in fonts
    const top = box.base * z - ((lhPx - (ascent + descent) * fsPx) / 2 + ascent * fsPx);
    Object.assign(ta.style, { left: box.left * z - 1 + 'px', top: top + 'px', minWidth: Math.max(20, box.w * z) + 'px', width: b.multi ? box.w * z + 'px' : 'auto', whiteSpace: b.multi ? 'pre-wrap' : 'pre' });
    if (css.textAlign === 'center' && !b.multi) { ta.style.width = box.w * z + 'px'; ta.style.minWidth = ''; ta.style.whiteSpace = 'pre'; }
    if (css.textAlign === 'right' && !b.multi) { ta.style.width = box.w * z + 'px'; }
    if ((b.anchor && !b.multi ? b.anchor === 'right' : (te.rtl ?? b.rtl)) && !b.multi && css.textAlign !== 'center' && css.textAlign !== 'left') {
      // right-to-left: anchor the right edge so new text grows to the left, like the original
      const pw = viewSize(te.p)[0] * z; Object.assign(ta.style, { left: 'auto', right: (pw - (box.x + box.w) * z - 1) + 'px', width: 'auto', minWidth: Math.max(20, box.w * z) + 'px' });
    }
    // user moved the text: shift the box, and keep the move handle at its top-left corner
    const [mx, my] = te.move || [0, 0];
    ta.style.top = parseFloat(ta.style.top) + my * z + 'px';
    if (ta.style.left !== 'auto') ta.style.left = parseFloat(ta.style.left) + mx * z + 'px'; else ta.style.right = parseFloat(ta.style.right) - mx * z + 'px';
    if (te.handle) requestAnimationFrame(() => { if (!ta.isConnected) return; const hw = te.handle.offsetWidth || 18; const room = ta.offsetLeft - hw - 4; Object.assign(te.handle.style, room >= 0 ? { left: room + 'px', top: ta.offsetTop - 2 + 'px' } : { left: ta.offsetLeft + 'px', top: ta.offsetTop - hw - 4 + 'px' }); /* never over the text being edited */ });
  }
  function showRuns(ta, text, runs, b) {
    const f0 = b.font; const same = (a, c) => a.every((v, i) => Math.abs(v - c[i]) < 0.02);
    ta.replaceChildren(...runs.map(([s0, n, si]) => {
      const S = b.styles[si] || b.styles[0]; const sp = document.createElement('span'); sp.dataset.s = si; sp.textContent = text.slice(s0, s0 + n);
      if (S.font !== f0) { sp.style.fontFamily = cssFamily(S.font, false); sp.style.fontWeight = S.font.bold ? 700 : 400; sp.style.fontStyle = S.font.italic ? 'italic' : 'normal'; }
      if (Math.abs(S.size - b.size) > 0.05) sp.style.fontSize = (S.size / b.size).toFixed(3) + 'em';
      if (!same(S.rgb, b.rgb)) sp.style.color = rgbHex(S.rgb);
      return sp;
    }));
  }
  // which style each character of the edited text has, from the spans in the edit box (null if it can't be told)
  function readRuns(ta, text) {
    const segs = []; const walk = n => { for (const c of n.childNodes) { if (c.nodeType === 3) { const sp = c.parentElement?.closest('[data-s]'); segs.push([c.data, sp && ta.contains(sp) ? +sp.dataset.s : null]); } else if (c.nodeName === 'BR') segs.push(['\n', null]); else walk(c); } };
    walk(ta);
    const all = segs.map(x => x[0]).join('').replace(/\u00a0/g, ' ').replace(/\n$/, ''); if (all !== text) return null;
    const runs = []; let pos = 0, last = segs.find(x => x[1] != null)?.[1] ?? 0;
    for (const [t, si0] of segs) { const si = si0 ?? last; last = si; const n = Math.min(t.length, text.length - pos); if (n <= 0) continue; const r = runs[runs.length - 1]; if (r && r[2] === si) r[1] += n; else runs.push([pos, n, si]); pos += n; }
    return runs;
  }
  function closeTextEditor(keepCover) {
    const te = ed.textEditing; if (!te) return; ed.textEditing = null;
    te.ta.remove(); te.handle?.remove(); if (!keepCover) te.cover.remove();
    renderProps();
  }
  async function commitTextEditor() {
    const te = ed.textEditing; if (!te) return;
    const text = te.ta.innerText.replace(/\n$/, '').replace(/\u00a0/g, ' ');
    const st = Object.fromEntries(Object.entries(te.style).filter(([k, v]) => v != null && !(k === 'align' && v === 'left')));
    const cur = ed.textEdits[te.b.id] || {};
    const baseline = cur.text ?? (te.ocrText ?? te.b.text);
    const textChanged = te.forceDelete || (text !== baseline && !(te.b.unknown && !text && !te.touched));
    const dirv = te.b.mixed ? (te.b.rtl ? 'rtl' : 'ltr') : (te.rtl ?? te.b.rtl) || [...text].some(isRtlChar) ? 'rtl' : 'ltr';
    if (te.b.unknown && textChanged && dirv !== (te.b.rtl ? 'rtl' : 'ltr')) st.dir = dirv;
    let next = { ...st };
    if (textChanged) next.text = text; else if (cur.text != null) next.text = cur.text;
    if (next.text != null && te.b.styles && !te.b.rtl) { const r = textChanged ? readRuns(te.ta, next.text) : cur.runs; if (r) next.runs = r; else delete next.runs; }
    if (next.text === te.b.text && !te.b.unknown) { delete next.text; delete next.runs; } // unchanged words are re-placed as original glyphs
    const [ux, uy] = viewDeltaToUser(te.p, ...(te.move || [0, 0]));
    const dx = (cur.dx || 0) + ux, dy = (cur.dy || 0) + uy;
    if (Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01) { next.dx = dx; next.dy = dy; }
    if (next.text == null) delete next.align;
    if (!Object.keys(next).length) next = null;
    const prev = ed.textEdits[te.b.id] || null;
    if (JSON.stringify(next) === JSON.stringify(prev)) { closeTextEditor(false); return; }
    snap();
    if (next) ed.textEdits[te.b.id] = next; else delete ed.textEdits[te.b.id];
    // longer text can run into whatever sits below or beside it: say so, while it's easy to fix
    if (textChanged && text) try {
      const r = te.ta.getBoundingClientRect(); const own = $(`.tblock[data-id="${CSS.escape(te.b.id)}"]`, te.p._el)?.getBoundingClientRect();
      const ov = (a, q) => Math.min(a.right, q.right) - Math.max(a.left, q.left) > 3 && Math.min(a.bottom, q.bottom) - Math.max(a.top, q.top) > Math.min(q.height, a.height) * 0.3;
      const hitIds = $$('.tblock', te.p._el).filter(o => o.dataset.id !== te.b.id && ed.textEdits[o.dataset.id]?.text !== '' && ov(r, o.getBoundingClientRect()) && !(own && ov(own, o.getBoundingClientRect()))).map(o => o.dataset.id);
      if (hitIds.length) getAnalysis(te.p.src).then(an => { const t = an.blocks.find(x => x.id === hitIds[0])?.text || ''; toast(`The new text overlaps “${t.length > 28 ? t.slice(0, 28) + '…' : t}”. Shorten it, make the size smaller, or move one of them (drag the ✥ handle).`, true); });
    } catch { }
    // keep the live text on screen until the re-rendered page is ready, so nothing flickers
    const { ta, cover } = te; ed.textEditing = null; te.handle?.remove(); ta.contentEditable = 'false'; ta.classList.add('pending');
    renderProps();
    await refreshPreview(new Set([te.p.src]));
    ta.remove(); cover.remove();
    const rep = tbCache.report?.substituted?.find(s => s.blockId === te.b.id);
    if (rep) toast([...rep.chars].some(isRtlChar)
      ? `Some letters you typed aren't embedded in this PDF's ${rep.font} font, so those words are written in ${rep.fallback} — fully joined and right-to-left.`
      : `"${rep.chars}" isn't in the document's embedded ${rep.font} font, so ${rep.chars.length > 1 ? 'those characters use' : 'it uses'} a matching ${rep.fallback.replace(/([a-z])([A-Z])/g, '$1 $2')} instead.`);
  }

  async function extractLines(p) {
    const pg = await pdf.getPage(p.src + 1);
    const vp = pg.getViewport({ scale: 1, rotation: p.rotation });
    const tc = await pg.getTextContent();
    const items = [];
    for (const it of tc.items) {
      if (!it.str || !it.str.trim() && !it.hasEOL) { if (!it.str) continue; }
      const tx = pdfjsLib.Util.transform(vp.transform, it.transform);
      if (Math.abs(tx[1]) > 0.01 || Math.abs(tx[2]) > 0.01 || tx[0] <= 0) continue; // only upright text
      const fh = Math.abs(tx[3]); const st = tc.styles[it.fontName] || {};
      const asc = st.ascent || 0.8, desc = Math.abs(st.descent || 0.2);
      items.push({ str: it.str, x: tx[4], base: tx[5], fh, w: it.width, asc, desc, fontName: it.fontName, family: st.fontFamily || '' });
    }
    // merge fragments on the same line into editable runs
    const runs = [];
    for (const it of items) {
      const r = runs[runs.length - 1];
      const gap = r ? it.x - (r.x + r.w) : 0;
      if (r && r.fontName === it.fontName && Math.abs(r.base - it.base) < 0.6 && Math.abs(r.fh - it.fh) < 0.5 && gap > -2 && gap < it.fh * 0.9) {
        if (gap > it.fh * 0.12 && !r.str.endsWith(' ') && !it.str.startsWith(' ')) r.str += ' ';
        r.str += it.str; r.w = it.x + it.w - r.x;
      } else if (it.str.trim()) runs.push({ ...it });
    }
    return runs.map(r => ({ ...r, str: r.str.replace(/\s+$/, ''), top: r.base - r.fh * r.asc, hgt: r.fh * (r.asc + r.desc) }));
  }
  function sampleColors(p, it) {
    try {
      const c = $('canvas.render', p._el); const k = c.width / (viewSize(p)[0]);
      const x = Math.max(0, Math.floor(it.x * k)), y = Math.max(0, Math.floor(it.top * k)), w = Math.max(1, Math.floor(it.w * k)), hh = Math.max(1, Math.floor(it.hgt * k));
      const d = c.getContext('2d').getImageData(x, y, Math.min(w, c.width - x), Math.min(hh, c.height - y)).data;
      const counts = {}; let dark = null, darkL = 999;
      for (let i = 0; i < d.length; i += 4) {
        const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
        const q = (d[i] >> 3) + ',' + (d[i + 1] >> 3) + ',' + (d[i + 2] >> 3); counts[q] = (counts[q] || 0) + 1;
        if (l < darkL) { darkL = l; dark = [d[i], d[i + 1], d[i + 2]]; }
      }
      const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0].split(',').map(v => Math.min(255, v * 8 + 4));
      const hex = a => '#' + a.map(v => v.toString(16).padStart(2, '0')).join('');
      const bgL = 0.3 * top[0] + 0.59 * top[1] + 0.11 * top[2];
      return { ink: dark && Math.abs(darkL - bgL) > 40 ? hex(dark) : '#111111', bg: bgL > 235 ? '#ffffff' : hex(top) };
    } catch { return { ink: '#111111', bg: '#ffffff' }; }
  }

  /* ---------- form fields ---------- */
  function fieldEl(p, f, z) {
    const r = f.rect; const a = toView(p, r.x, r.y), b = toView(p, r.x + r.width, r.y + r.height);
    const x = Math.min(a[0], b[0]), y = Math.min(a[1], b[1]), w = Math.abs(a[0] - b[0]), hh = Math.abs(a[1] - b[1]);
    const d = h(`<div class="obj formfield" style="left:${x * z}px;top:${y * z}px;width:${w * z}px;height:${hh * z}px" title="${esc(f.name)}"></div>`);
    const v = ed.formValues[f.name] ?? f.value;
    let inp;
    if (f.type === 'text') {
      inp = f.multiline ? h('<textarea style="width:100%;height:100%;resize:none;border:1px solid rgba(47,125,246,.55);background:rgba(220,234,255,.55);font-size:' + Math.min(hh * 0.7, 12) * z + 'px"></textarea>') : h('<input type="text">');
      inp.value = v || ''; if (!f.multiline) inp.style.fontSize = Math.max(8, Math.min(hh * 0.7, 14)) * z + 'px';
      if (f.maxLen) inp.maxLength = f.maxLen;
      inp.onchange = () => setField(f.name, inp.value);
    } else if (f.type === 'checkbox') {
      inp = h('<input type="checkbox">'); inp.checked = !!v; Object.assign(inp.style, { width: '100%', height: '100%' });
      inp.onchange = () => setField(f.name, inp.checked);
    } else if (f.type === 'radio') {
      inp = h(`<input type="radio" name="r_${esc(f.name)}">`); inp.checked = v === f.option; Object.assign(inp.style, { width: '100%', height: '100%' });
      inp.onchange = () => inp.checked && setField(f.name, f.option);
    } else if (f.type === 'dropdown') {
      inp = h('<select></select>'); inp.appendChild(h('<option value=""></option>'));
      f.options.forEach(o => { const op = h('<option></option>'); op.value = o; op.textContent = o; inp.appendChild(op); });
      inp.value = v || ''; inp.style.fontSize = Math.max(8, Math.min(hh * 0.65, 13)) * z + 'px';
      inp.onchange = () => setField(f.name, inp.value);
    } else return h('<span></span>');
    if (f.readOnly) inp.disabled = true;
    inp.addEventListener('mousedown', e => e.stopPropagation()); inp.addEventListener('pointerdown', e => e.stopPropagation());
    inp.addEventListener('keydown', e => e.stopPropagation());
    d.appendChild(inp); return d;
  }
  function setField(name, v) {
    const cur = ed.formValues[name];
    if (cur === v) return;
    snap(); ed.formValues[name] = v;
  }
  function formMenu(btn) {
    const r = btn.getBoundingClientRect();
    const body = h(`<div><p class="note" style="margin-top:0">This PDF has ${ed.fields.length} fillable field${ed.fields.length > 1 ? 's' : ''}. Fill them directly on the page (blue boxes).</p>
      <label class="check"><input type="checkbox" ${ed.flatten ? 'checked' : ''}> Flatten form when saving (fields become regular, non-editable content)</label>
      <button class="btn small" id="ff">Jump to first field</button> <button class="btn small danger" id="fc">Clear all values</button></div>`);
    $('input', body).onchange = e => { ed.flatten = e.target.checked; markDirty(); };
    modal({ title: 'Form fields', body, actions: [{ label: 'Done', primary: true }] });
    $('#ff', body).onclick = () => { const f = ed.fields[0]; const p = ed.pages.find(p => p.src === f.page); p?._el?.scrollIntoView({ behavior: 'smooth' }); $('.modal-bg')?._close(); };
    $('#fc', body).onclick = () => { snap(); ed.fields.forEach(f => ed.formValues[f.name] = f.type === 'checkbox' ? false : ''); syncPages(); $('.modal-bg')?._close(); };
  }

  /* ---------- properties bar ---------- */
  function renderTextProps() {
    const te = ed.textEditing, { b } = te, f = b.font, st = te.style; propsEl.replaceChildren();
    const add = x => propsEl.appendChild(typeof x === 'string' ? h(x) : x);
    const keep = el => { el.addEventListener('mousedown', e => e.preventDefault()); return el; };
    const upd = () => { layoutTextEditor(); renderTextProps(); };
    const fs = h(`<label>Font <select><option value="original">${esc(f.cleanName)} (original)</option><option value="sans">Sans-serif</option><option value="serif">Serif</option><option value="mono">Monospace</option></select></label>`);
    $('select', fs).value = st.font || 'original'; $('select', fs).onchange = e => { st.font = e.target.value === 'original' ? undefined : e.target.value; upd(); te.ta.focus(); }; add(fs);
    const vis = Math.round(((st.size ?? b.size) / b.size * b.em) * 10) / 10;
    const sz = h(`<label>Size <input type="number" min="2" max="300" step="0.5" value="${vis}"></label>`);
    $('input', sz).onchange = e => { const v = Math.max(2, +e.target.value || vis); st.size = Math.abs(v - b.em) < 0.01 ? undefined : v / b.em * b.size; upd(); te.ta.focus(); }; add(sz);
    const cl = h(`<label>Color <input type="color" value="${rgbHex(st.color || b.rgb)}"></label>`);
    $('input', cl).onchange = e => { const v = hexRgb(e.target.value); st.color = rgbHex(v) === rgbHex(b.rgb) ? undefined : v; upd(); te.ta.focus(); }; add(cl);
    const bo = keep(h(`<button class="tog ${(st.bold ?? f.bold) ? 'on' : ''}" title="Bold"><b>B</b></button>`)); bo.onclick = () => { const v = !(st.bold ?? f.bold); st.bold = v === f.bold ? undefined : v; upd(); }; add(bo);
    const it = keep(h(`<button class="tog ${(st.italic ?? f.italic) ? 'on' : ''}" title="Italic"><i>I</i></button>`)); it.onclick = () => { const v = !(st.italic ?? f.italic); st.italic = v === f.italic ? undefined : v; upd(); }; add(it);
    const al = h('<span class="seg"></span>');
    [['left', '⯇'], ['center', '≡'], ['right', '⯈']].forEach(([a, g]) => { const x = keep(h(`<button class="${(st.align || 'left') === a ? 'on' : ''}" title="Align ${a}">${g}</button>`)); x.onclick = () => { st.align = a; upd(); }; al.appendChild(x); });
    add(al);
    // live font coverage
    const usesOrig = !st.font && st.bold == null && st.italic == null;
    const txt = te.ta.innerText; let miss = [];
    if (usesOrig) {
      if (b.rtl || [...txt].some(isRtlChar)) { const vis = [...logicalToVisual(txt)]; let w = []; const fl = () => { if (w.length && w.some(c => f.encode(c) == null)) miss.push(unshape(w.slice().reverse().join(''))); w = []; }; for (const c of vis) { if (isRtlChar(c)) w.push(c); else { fl(); if (c.trim() && f.encode(c) == null) miss.push(c); } } fl(); miss = [...new Set(miss)]; }
      else miss = [...new Set([...txt].filter(ch => ch.trim() && f.encode(ch) == null))];
    }
    if (ed.learnProgress != null) add(`<span class="hint">⏳ Learning this document's fonts… ${Math.round(ed.learnProgress * 100)}%</span>`);
    if (te.ta.classList.contains('reading')) add('<span class="hint">⏳ Reading the text in this font…</span>');
    else if (b.unknown && te.ocrText != null && !te.touched) add(`<span class="hint warn" title="This PDF's font doesn't record which letters its glyphs are">ⓘ Text read by OCR — check it, then edit. ${b.rtl ? 'New Arabic text is written in Noto Sans Arabic.' : ''}</span>`);
    else if (!usesOrig) add(`<span class="hint">Uses a standard ${st.font || (f.serif ? 'serif' : f.mono ? 'mono' : 'sans-serif')} font for this text</span>`);
    else if (miss.length) {
      const arMiss = b.rtl || miss.some(m => [...m].some(isRtlChar)); const fmK = ed.fontMatches[f.key];
      const using = te.exactFont ? `your ${esc(te.exactFont)}` : arMiss ? (fmK ? `the closest free font, ${esc(fmK.label)} (${esc(fmK.grade || 'close')} match)` : 'the closest matching font') : 'the closest standard font';
      add(`<span class="hint ${te.exactFont ? 'ok' : 'warn'}" title="The PDF only embeds the characters it originally used">${te.exactFont ? '✓' : '⚠'} Not in the PDF's copy of the font: <b dir="auto">${esc(miss.slice(0, 6).join(' '))}</b> — drawn with ${using}</span>`);
      if (!te.exactFont) { const mb = keep(h('<button class="btn small" title="Use the original font for a perfect match">Match font…</button>')); mb.onclick = () => fontDialog(f); add(mb); }
    }
    else add(`<span class="hint ok">✓ Written with the document's own font</span>`);
    add('<span style="flex:1"></span>');
    // the finishing buttons always stay in view at the right, however much else the bar holds
    const acts = h('<span class="tp-actions"></span>');
    const del = keep(h('<button class="btn small danger">Delete text</button>')); del.onclick = () => { te.ta.textContent = ''; te.forceDelete = true; commitTextEditor(); };
    const cancel = keep(h('<button class="btn small">Cancel</button>')); cancel.onclick = () => closeTextEditor(false);
    const done = keep(h('<button class="btn small primary">Done</button>')); done.onclick = () => commitTextEditor();
    acts.append(del, cancel, done); add(acts);
  }
  function renderProps() {
    if (ed.textEditing) { try { return renderTextProps(); } catch (err) { console.error('text toolbar', err); propsEl.replaceChildren(); const te = ed.textEditing; const c = h('<button class="btn small">Cancel</button>'); c.onclick = () => closeTextEditor(false); const d = h('<button class="btn small primary">Done</button>'); d.onclick = () => commitTextEditor(); const sp = h('<span class="tp-actions"></span>'); sp.append(c, d); propsEl.append(h('<span style="flex:1"></span>'), sp); return; } }
    if (ed.imgSel && ed.tool === 'edittext') return renderImageProps();
    const [, o] = ed.sel ? findObj(ed.sel) : [null, null];
    const type = o ? o.type : ed.tool;
    const P = ed.props; const src = o || P;
    propsEl.replaceChildren();
    const add = x => propsEl.appendChild(typeof x === 'string' ? h(x) : x);
    const setP = (k, v, objKey = k) => {
      if (o) { snap(); o[objKey] = v; const [p] = findObj(o.id); renderObjects(p); if (ed.editing === o.id) { } }
      P[k] = v; if (objKey !== k) P[objKey] = v;
    };
    const color = (label, key, objKey = key, val) => {
      const l = h(`<label>${label} <input type="color"></label>`); const i = $('input', l); i.value = val ?? (o ? o[objKey] : P[key]) ?? '#000000';
      i.onchange = () => setP(key, i.value, objKey); add(l);
    };
    const num = (label, key, min, max, step = 1, objKey = key) => {
      const l = h(`<label>${label} <input type="number" min="${min}" max="${max}" step="${step}"></label>`); const i = $('input', l); i.value = (o ? o[objKey] : P[key]) ?? '';
      i.onchange = () => setP(key, Math.max(min, Math.min(max, +i.value)), objKey); add(l);
    };
    const opacity = () => {
      const l = h(`<label>Opacity <input type="range" min="0.1" max="1" step="0.05" style="width:90px"></label>`); const i = $('input', l); i.value = (o ? o.opacity : P.opacity) ?? 1;
      i.onchange = () => setP('opacity', +i.value); add(l);
    };
    if (type === 'text' || type === 'date') {
      const fl = h(`<label>Font <select>${Object.keys(FONTS).map(f => `<option>${f}</option>`).join('')}</select></label>`); $('select', fl).value = src.font; $('select', fl).onchange = e => setP('font', e.target.value); add(fl);
      num('Size', 'size', 4, 200, 1);
      color('Color', 'color');
      const b = h(`<button class="tog ${src.bold ? 'on' : ''}" title="Bold"><b>B</b></button>`); b.onclick = () => { setP('bold', !src.bold); renderProps(); }; add(b);
      const it = h(`<button class="tog ${src.italic ? 'on' : ''}" title="Italic"><i>I</i></button>`); it.onclick = () => { setP('italic', !src.italic); renderProps(); }; add(it);
      if (o) opacity();
      add(`<span class="hint">${o ? 'Double-click to edit text · drag corner to resize' : 'Click on the page to add text'}</span>`);
    } else if (type === 'whiteout') {
      if (o) {
        color('Fill', 'wcolor', 'color', o.color);
        const l = h(`<label title="Deletes the covered text from the file so it can't be copied or searched"><input type="checkbox" ${o.redact !== false ? 'checked' : ''}> Remove text underneath (redact)</label>`);
        $('input', l).onchange = e => { snap(); o.redact = e.target.checked ? undefined : false; }; add(l);
      }
      add(`<span class="hint">${o ? 'Covers anything underneath' : 'Drag over content to cover it'}</span>`);
    } else if (type === 'highlight') {
      color('Color', 'hl', 'color'); add(`<span class="hint">${o ? '' : 'Drag across text to highlight'}</span>`);
    } else if (type === 'underline' || type === 'strike') {
      color('Color', type === 'strike' ? 'strike' : 'under', 'color'); add(`<span class="hint">${o ? '' : 'Drag across text'}</span>`);
    } else if (type === 'note') {
      if (o) { const b = h('<button class="btn small">Edit comment</button>'); b.onclick = () => editNoteOrLink(o, findObj(o.id)[0]); add(b); }
      add(`<span class="hint">${o ? 'Saved as a real PDF comment (shows in Acrobat, Preview, browsers)' : 'Click where the comment should go'}</span>`);
    } else if (type === 'link') {
      if (o) { const b = h('<button class="btn small">Edit link</button>'); b.onclick = () => editNoteOrLink(o, findObj(o.id)[0]); add(b); }
      add(`<span class="hint">${o ? esc(o.url) : 'Drag a box over the area that should be clickable'}</span>`);
    } else if (type === 'rect' || type === 'ellipse') {
      color('Stroke', 'stroke'); num('Width', 'strokeWidth', 0, 30, 0.5);
      const l = h(`<label><input type="checkbox"> Fill</label>`); const cb = $('input', l); cb.checked = !!src.fill; add(l);
      const fc = h(`<input type="color">`); fc.value = src.fill || '#FFE14D'; fc.disabled = !src.fill; add(fc);
      cb.onchange = () => { setP('fill', cb.checked ? fc.value : ''); fc.disabled = !cb.checked; };
      fc.onchange = () => setP('fill', fc.value);
      opacity();
    } else if (type === 'line' || type === 'arrow') { color('Color', 'stroke'); num('Width', 'strokeWidth', 0.5, 30, 0.5); opacity(); }
    else if (type === 'draw') { color('Color', 'draw', 'stroke'); num('Width', 'strokeWidth', 0.5, 30, 0.5); opacity(); add('<span class="hint">Draw freely on the page</span>'); }
    else if (type === 'check' || type === 'cross') { color('Color', 'color', 'stroke'); }
    else if (type === 'image' || type === 'signature') { if (o) {
      opacity();
      [['⟲', 'Rotate left', 'left'], ['⟳', 'Rotate right', 'right'], ['⇋', 'Flip horizontally', 'fliph'], ['⇅', 'Flip vertically', 'flipv'], ['Crop…', 'Crop the image', 'crop']].forEach(([g, t, k]) => { const b = h(`<button class="btn small" title="${t}">${g}</button>`); b.onclick = () => editPlacedImage(k); add(b); });
      add('<span class="hint mhide">Drag corner to resize (Shift = free aspect)</span>'); } else add('<span class="hint">Click on the page to place it</span>'); }
    else if (type === 'edittext') add(`<span class="hint">Click any text to edit it. Your changes replace the original text inside the PDF, in its own font.${Object.keys(ed.textEdits).length ? ` · ${Object.keys(ed.textEdits).length} text block${Object.keys(ed.textEdits).length > 1 ? 's' : ''} edited` : ''}</span>`);
    else add('<span class="hint">Select a tool above, or click an item to change it. Delete key removes the selected item.</span>');
    if (o) {
      add('<span style="flex:1"></span>');
      const dup = h('<button class="btn small">⧉ Duplicate</button>'); dup.onclick = () => duplicateSel(); add(dup);
      const fr = h('<button class="btn small">⇡ Front</button>'); fr.onclick = () => { const [p] = findObj(o.id); snap(); p.objects.splice(p.objects.indexOf(o), 1); p.objects.push(o); renderObjects(p); }; add(fr);
      const bk = h('<button class="btn small">⇣ Back</button>'); bk.onclick = () => { const [p] = findObj(o.id); snap(); p.objects.splice(p.objects.indexOf(o), 1); p.objects.unshift(o); renderObjects(p); }; add(bk);
      const dl = h('<button class="btn small danger">🗑 Delete</button>'); dl.onclick = () => deleteObj(o.id); add(dl);
    }
  }
  function duplicateSel() {
    const [p, o] = findObj(ed.sel); if (!o) return;
    const c = JSON.parse(JSON.stringify(o));
    if ('x1' in c) { c.x1 += 12; c.x2 += 12; c.y1 += 12; c.y2 += 12; } else { c.x += 12; c.y += 12; }
    addObj(p, c);
  }

  /* ---------- keyboard ---------- */
  const onKey = e => {
    if (!document.body.contains(el)) return;
    if (e.target.closest && e.target.closest('input,textarea,select,[contenteditable=true],[contenteditable=plaintext-only]')) return;
    if (ed.textEditing) return;
    if ($('.modal-bg')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
    else if (mod && e.key.toLowerCase() === 'd' && ed.sel) { e.preventDefault(); duplicateSel(); }
    else if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#find', el).focus(); $('#find', el).select(); }
    else if (mod && e.key.toLowerCase() === 'a' && !ed.editing) { e.preventDefault(); }
    else if (ed.imgSel && (e.key === 'Delete' || e.key === 'Backspace')) { e.preventDefault(); deleteImage(); }
    else if (ed.imgSel && e.key === 'Escape') deselectImage();
    else if (ed.imgSel && e.key.startsWith('Arrow')) {
      e.preventDefault(); const s = e.shiftKey ? 10 : 1;
      transformImage(ed.imgSel.p, ed.imgSel.rec, [1, 0, 0, 1, e.key === 'ArrowLeft' ? -s : e.key === 'ArrowRight' ? s : 0, e.key === 'ArrowUp' ? -s : e.key === 'ArrowDown' ? s : 0]);
    }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && ed.sel) { e.preventDefault(); deleteObj(ed.sel); }
    else if (e.key === 'Escape') { select(null); setTool('select'); }
    else if (ed.sel && e.key.startsWith('Arrow')) {
      e.preventDefault(); const [p, o] = findObj(ed.sel); const s = e.shiftKey ? 10 : 1;
      const dx = e.key === 'ArrowLeft' ? -s : e.key === 'ArrowRight' ? s : 0, dy = e.key === 'ArrowUp' ? -s : e.key === 'ArrowDown' ? s : 0;
      snap(); if ('x1' in o) { o.x1 += dx; o.x2 += dx; o.y1 += dy; o.y2 += dy; } else { o.x += dx; o.y += dy; } renderObjects(p);
    }
  };
  document.addEventListener('keydown', onKey);
  function visiblePage() {
    const top = canvasEl.getBoundingClientRect().top + 80;
    return ed.pages.find(p => p._el && p._el.getBoundingClientRect().bottom > top) || ed.pages[0];
  }
  const CLIP = 'folio-object:';
  const onCopy = e => {
    if (!document.body.contains(el) || !ed.sel || ed.editing || e.target.closest?.('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]')) return;
    const [p, o] = findObj(ed.sel); if (!o) return;
    const c = JSON.parse(JSON.stringify(o)); if (c.img) c.imgData = ed.images[c.img];
    e.clipboardData.setData('text/plain', CLIP + JSON.stringify({ obj: c, page: p.key })); e.preventDefault();
    ed.pasteN = 0; toast('Copied');
  };
  const onCut = e => { if (ed.sel && !ed.editing && !e.target.closest?.('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]')) { onCopy(e); deleteObj(ed.sel); } };
  const onPaste = async e => {
    if (!document.body.contains(el) || $('.modal-bg') || e.target.closest?.('input,textarea,[contenteditable=true],[contenteditable=plaintext-only]')) return;
    const txt = e.clipboardData?.getData('text/plain') || '';
    const file = [...(e.clipboardData?.files || [])].find(f => f.type.startsWith('image/'));
    e.preventDefault();
    if (txt.startsWith(CLIP)) {
      const { obj, page } = JSON.parse(txt.slice(CLIP.length)); delete obj.id;
      if (obj.imgData) { const k = uid(); ed.images[k] = obj.imgData; obj.img = k; delete obj.imgData; }
      const vp = visiblePage(); const same = vp.key === page; const n = (ed.pasteN = (ed.pasteN || 0) + 1) * (same ? 14 : 0);
      if ('x1' in obj) { obj.x1 += n; obj.x2 += n; obj.y1 += n; obj.y2 += n; } else { obj.x += n; obj.y += n; }
      addObj(vp, obj); vp._el?.scrollIntoView({ block: 'nearest' }); return;
    }
    if (file) { ed.pendingImage = { ...(await imageToData(file)), kind: 'image' }; setToolQuiet('image'); toast('Click on the page to place the pasted image'); return; }
    if (txt.trim()) {
      const vp = visiblePage(); const [vw] = viewSize(vp); const P = ed.props;
      const r = vp._el.getBoundingClientRect(), cr = canvasEl.getBoundingClientRect();
      const y = Math.max(20, (cr.top + 120 - r.top) / ed.zoom);
      addObj(vp, { type: 'text', x: Math.max(20, vw * 0.1), y, text: txt.replace(/\r/g, '').slice(0, 5000), font: P.font, size: P.size, color: P.color, bold: P.bold, italic: P.italic });
      toast('Pasted as text');
    }
  };
  document.addEventListener('copy', onCopy); document.addEventListener('cut', onCut);
  document.addEventListener('paste', onPaste);

  /* ---------- zoom ---------- */
  const setZoom = z => { commitTextEditor(); ed.zoom = Math.max(0.3, Math.min(4, Math.round(z * 100) / 100)); ed.pages.forEach(p => p._rendered = null); $$('.txtlayer', el).forEach(t => t._built = null); syncPages(); };
  $('#zi', el).onclick = () => setZoom(ed.zoom + 0.25);
  $('#zo', el).onclick = () => setZoom(ed.zoom - 0.25);
  $('#zf', el).onclick = () => { const maxW = Math.max(...ed.pages.map(p => viewSize(p)[0])); setZoom((canvasEl.clientWidth - 60) / maxW); };
  canvasEl.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom(ed.zoom * (e.deltaY < 0 ? 1.1 : 0.9)); } }, { passive: false });
  // phones: pinch to zoom, pages drawer
  let pinch = null;
  canvasEl.addEventListener('touchstart', e => { if (e.touches.length === 2) { const [a, b] = e.touches; pinch = { d0: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), k: 1 }; } }, { passive: true });
  canvasEl.addEventListener('touchmove', e => {
    if (!pinch || e.touches.length !== 2) return; e.preventDefault();
    const [a, b] = e.touches; pinch.k = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / pinch.d0;
    $$('.ed-page', el).forEach(p => { p.style.transformOrigin = 'top center'; p.style.transform = `scale(${pinch.k})`; });
    $('#zv', el).textContent = Math.round(ed.zoom * pinch.k * 100) + '%';
  }, { passive: false });
  canvasEl.addEventListener('touchend', e => { if (pinch && e.touches.length < 2) { const k = pinch.k; pinch = null; $$('.ed-page', el).forEach(p => { p.style.transform = ''; }); if (Math.abs(k - 1) > 0.03) setZoom(ed.zoom * k); } });
  $('#pagesBtn', el).onclick = () => el.classList.toggle('show-pages');
  sideEl.addEventListener('click', e => { if (e.target.closest('.pthumb') && !e.target.closest('.ops') && innerWidth < 760) el.classList.remove('show-pages'); });
  $('#undo', el).onclick = undo; $('#redo', el).onclick = redo;
  canvasEl.addEventListener('pointerdown', e => { if (ed.textEditing && !e.target.closest('.tedit') && !e.target.closest('.tblock')) commitTextEditor(); });

  /* ---------- find text ---------- */
  const find = { q: '', hits: [], i: -1 };
  async function runFind(q) {
    find.q = q; find.hits = []; find.i = -1;
    if (!q) { $('#findn', el).textContent = ''; return; }
    const ql = q.toLowerCase();
    for (const p of ed.pages) {
      if (p.src == null) continue;
      const key = p.src + ':' + p.rotation;
      if (!ed.textCache[key]) ed.textCache[key] = await extractLines(p);
      for (const it of ed.textCache[key]) {
        const sl = it.str.toLowerCase(); let k = sl.indexOf(ql);
        while (k >= 0) { const cw = it.w / Math.max(1, it.str.length); find.hits.push({ key: p.key, x: it.x + cw * k, top: it.top, w: cw * q.length, h: it.hgt }); k = sl.indexOf(ql, k + 1); }
      }
      // text the user added in the editor is searchable too
      p.objects.filter(o => o.type === 'text' && o.text.toLowerCase().includes(ql)).forEach(o => find.hits.push({ key: p.key, x: o.x, top: o.y, w: o.text.length * o.size * 0.5, h: o.size * 1.3 }));
    }
    if (find.q !== q) return;
    $('#findn', el).textContent = find.hits.length ? `0/${find.hits.length}` : 'none';
    if (find.hits.length) stepFind(1);
  }
  function stepFind(d) {
    if (!find.hits.length) return;
    find.i = (find.i + d + find.hits.length) % find.hits.length; const hit = find.hits[find.i];
    $('#findn', el).textContent = `${find.i + 1}/${find.hits.length}`;
    const p = pageByKey(hit.key); if (!p?._el) return;
    $$('.flash', el).forEach(f => f.remove());
    const f = h('<div class="flash"></div>'); Object.assign(f.style, { left: (hit.x - 2) * ed.zoom + 'px', top: (hit.top - 2) * ed.zoom + 'px', width: (hit.w + 4) * ed.zoom + 'px', height: (hit.h + 4) * ed.zoom + 'px' });
    p._el.appendChild(f);
    const r = p._el.getBoundingClientRect(), cr = canvasEl.getBoundingClientRect();
    canvasEl.scrollTop += r.top - cr.top + hit.top * ed.zoom - cr.height / 3;
  }
  let findT;
  $('#find', el).oninput = e => { clearTimeout(findT); findT = setTimeout(() => runFind(e.target.value.trim()), 250); };
  $('#find', el).onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); if (find.q !== e.target.value.trim()) runFind(e.target.value.trim()); else stepFind(e.shiftKey ? -1 : 1); } if (e.key === 'Escape') { e.target.value = ''; runFind(''); e.target.blur(); } };
  $('#findx', el).onclick = () => stepFind(1); $('#findp', el).onclick = () => stepFind(-1);

  /* ---------- page jump ---------- */
  const pj = $('#pj', el);
  pj.onkeydown = e => { e.stopPropagation(); if (e.key === 'Enter') { const n = Math.max(1, Math.min(ed.pages.length, parseInt(pj.value) || 1)); ed.pages[n - 1]._el?.scrollIntoView({ block: 'start' }); pj.blur(); } };
  canvasEl.addEventListener('scroll', () => {
    if (document.activeElement === pj) return;
    const vp = visiblePage(); pj.value = ed.pages.indexOf(vp) + 1; $('#pjn', el).textContent = '/ ' + ed.pages.length;
  }, { passive: true });

  /* ---------- save / export ---------- */
  async function bake() {
    commitEditing(); await commitTextEditor(); await previewChain;
    const d = await loadPdfLib(await textBaseBytes());
    // whiteout = real redaction: text underneath is removed from the file, not just hidden
    const areas = {};
    for (const p of ed.pages) if (p.src != null) for (const o of p.objects) if (o.type === 'whiteout' && o.redact !== false) {
      const A = toPdf(p, o.x, o.y), B = toPdf(p, o.x + o.w, o.y + o.h); (areas[p.src] ||= []).push([A[0], A[1], B[0], B[1], (c => [c.red, c.green, c.blue])(hexToRgb(o.color || '#ffffff'))]);
    }
    if (Object.keys(areas).length) {
      try { redactAreas(d, areas); } catch (e) { console.warn('redact', e); }
      try { const r = await redactImages(d, areas, { pdfjsDoc: pdf }); if (r.failed) toast(`${r.failed} image${r.failed > 1 ? 's' : ''} under a whiteout couldn't be cleaned — covered, but still in the file`, true); }
      catch (e) { console.warn('redact images', e); }
    }
    // drop everything no longer referenced (replaced content streams, removed or redacted originals)
    try { gcPdf(d); } catch (e) { console.warn('gc', e); }
    // 1. form values
    if (ed.fields.length) {
      const form = d.getForm();
      for (const [name, v] of Object.entries(ed.formValues)) {
        try {
          const f = form.getField(name);
          if (f instanceof PDFLib.PDFTextField) f.setText(v || undefined);
          else if (f instanceof PDFLib.PDFCheckBox) v ? f.check() : f.uncheck();
          else if (f instanceof PDFLib.PDFRadioGroup) v ? f.select(v) : f.clear();
          else if (f instanceof PDFLib.PDFDropdown || f instanceof PDFLib.PDFOptionList) v ? f.select(v) : f.clear();
        } catch (e) { console.warn('field', name, e); }
      }
      try { const helv = await d.embedFont(StandardFonts.Helvetica); form.updateFieldAppearances(helv); } catch (e) { console.warn(e); }
      if (ed.flatten) { try { form.flatten(); } catch (e) { console.warn(e); toast('Could not flatten every field', true); } }
    }
    // 2. page structure
    const orig = d.getPages(); const n = orig.length;
    const identity = ed.pages.length === n && ed.pages.every((p, i) => p.src === i);
    let pages;
    if (identity) pages = orig;
    else {
      const used = new Set(); const copyIdx = [];
      ed.pages.forEach(p => { if (p.src != null) { if (used.has(p.src)) copyIdx.push(p.src); used.add(p.src); } });
      const copies = copyIdx.length ? await d.copyPages(d, copyIdx) : [];
      const seen = new Set(); let ci = 0; pages = [];
      for (const p of ed.pages) {
        let pg;
        if (p.src == null) { pg = PDFLib.PDFPage.create(d); pg.setSize(p.w, p.h); }
        else if (!seen.has(p.src)) { seen.add(p.src); pg = orig[p.src]; }
        else pg = copies[ci++];
        pages.push(pg);
      }
      rebuildPageTree(d, pages);
    }
    // 3. draw overlays
    const fontCache = {};
    const getFont = async (fam, b, i) => { const k = FONTS[fam].std[(b ? 1 : 0) + (i ? 2 : 0)]; return fontCache[k] ||= await d.embedFont(StandardFonts[k]); };
    const imgCache = {};
    const getImg = async key => {
      if (imgCache[key]) return imgCache[key];
      const url = ed.images[key]; const bytes = Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0));
      return imgCache[key] = /^data:image\/jpe?g/.test(url) ? await d.embedJpg(bytes) : await d.embedPng(bytes);
    };
    for (let i = 0; i < ed.pages.length; i++) {
      const p = ed.pages[i], pg = pages[i];
      pg.setRotation(degrees(p.rotation));
      const R = degrees(p.rotation);
      for (const o of p.objects) {
        const op = o.opacity ?? 1;
        if (o.type === 'text') {
          const f = await getFont(o.font, o.bold, o.italic); const base = FONTS[o.font].base;
          o.text.split('\n').forEach((line, li) => {
            if (!line) return;
            const [x, y] = toPdf(p, o.x + PAD, o.y + PAD + li * o.size * LH + base * o.size);
            pg.drawText(winAnsiSafe(f, line), { x, y, size: o.size, font: f, color: hexToRgb(o.color), rotate: R, opacity: op });
          });
        } else if (['whiteout', 'highlight', 'rect'].includes(o.type)) {
          const [x, y] = toPdf(p, o.x, o.y + o.h);
          const opts = { x, y, width: o.w, height: o.h, rotate: R };
          if (o.type === 'whiteout') Object.assign(opts, { color: hexToRgb(o.color || '#ffffff') });
          if (o.type === 'highlight') Object.assign(opts, { color: hexToRgb(o.color), opacity: o.opacity ?? 0.4, blendMode: BlendMode.Multiply });
          if (o.type === 'rect') {
            const sw = o.strokeWidth;
            const [ix, iy] = toPdf(p, o.x, o.y + o.h);
            Object.assign(opts, { x: ix, y: iy, color: o.fill ? hexToRgb(o.fill) : undefined, borderColor: sw ? hexToRgb(o.stroke) : undefined, borderWidth: sw, opacity: op, borderOpacity: op });
          }
          pg.drawRectangle(opts);
        } else if (o.type === 'ellipse') {
          const [cx, cy] = toPdf(p, o.x + o.w / 2, o.y + o.h / 2);
          pg.drawEllipse({ x: cx, y: cy, xScale: o.w / 2, yScale: o.h / 2, rotate: R, color: o.fill ? hexToRgb(o.fill) : undefined, borderColor: o.strokeWidth ? hexToRgb(o.stroke) : undefined, borderWidth: o.strokeWidth, opacity: op, borderOpacity: op });
        } else if (o.type === 'line' || o.type === 'arrow') {
          const seg = (a, b) => pg.drawLine({ start: { x: a[0], y: a[1] }, end: { x: b[0], y: b[1] }, thickness: o.strokeWidth, color: hexToRgb(o.stroke), opacity: op, lineCap: LineCapStyle.Round });
          const A = toPdf(p, o.x1, o.y1), B = toPdf(p, o.x2, o.y2); seg(A, B);
          if (o.type === 'arrow') { const [h1, h2] = arrowHead(o.x1, o.y1, o.x2, o.y2, o.strokeWidth); seg(toPdf(p, ...h1), B); seg(toPdf(p, ...h2), B); }
        } else if (o.type === 'draw' || o.type === 'check' || o.type === 'cross') {
          const [x, y] = toPdf(p, o.x, o.y);
          const path = o.type === 'draw' ? drawPath(o, 1) : markPath(o.type, o.w, o.h);
          const sw = o.type === 'draw' ? o.strokeWidth : Math.max(1.5, Math.min(o.w, o.h) * 0.13);
          pg.drawSvgPath(path, { x, y, rotate: R, borderColor: hexToRgb(o.stroke), borderWidth: sw, borderOpacity: op, borderLineCap: LineCapStyle.Round });
        } else if (o.type === 'underline' || o.type === 'strike') {
          const t = Math.max(1, o.h * 0.09), yy = o.type === 'underline' ? o.y + o.h - t / 2 : o.y + o.h * 0.55;
          const A = toPdf(p, o.x, yy), B = toPdf(p, o.x + o.w, yy);
          pg.drawLine({ start: { x: A[0], y: A[1] }, end: { x: B[0], y: B[1] }, thickness: t, color: hexToRgb(o.color), opacity: op });
        } else if (o.type === 'note' || o.type === 'link') {
          const w = o.type === 'note' ? 20 : o.w, hh = o.type === 'note' ? 20 : o.h;
          const a = toPdf(p, o.x, o.y), b = toPdf(p, o.x + w, o.y + hh);
          const rect = [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[0], b[0]), Math.max(a[1], b[1])];
          const ctx = d.context; let dict;
          if (o.type === 'note') {
            const ap = ctx.register(ctx.stream('1 0.83 0.23 rg 0.79 0.63 0 RG 1 w 0.5 0.5 19 19 re B 0.35 0.28 0 RG 1.2 w 4 14 m 16 14 l S 4 10 m 16 10 l S 4 6 m 12 6 l S', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 20, 20] }));
            dict = { Type: 'Annot', Subtype: 'Text', Rect: rect, Contents: PDFLib.PDFHexString.fromText(o.text || ''), T: PDFLib.PDFHexString.fromText(BRAND), Name: 'Comment', C: [1, 0.83, 0.23], F: 4, M: PDFLib.PDFString.fromDate(new Date()), AP: { N: ap } };
          } else {
            const u = (o.url || '').trim(); if (!u) continue;
            const pn = /^\d+$/.test(u) ? +u : 0;
            if (pn >= 1 && pn <= pages.length) dict = { Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], F: 4, Dest: [pages[pn - 1].ref, 'Fit'] };
            else dict = { Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], F: 4, A: { Type: 'Action', S: 'URI', URI: PDFLib.PDFString.of(/^[a-z]+:/i.test(u) ? u : 'https://' + u) } };
          }
          pg.node.addAnnot(ctx.register(ctx.obj(dict)));
        } else if (o.type === 'image' || o.type === 'signature') {
          const img = await getImg(o.img);
          const [x, y] = toPdf(p, o.x, o.y + o.h);
          pg.drawImage(img, { x, y, width: o.w, height: o.h, rotate: R, opacity: op });
        }
      }
    }
    return d.save({ useObjectStreams: true });
  }
  async function save() {
    const btn = $('#save', el); btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const bytes = await bake();
      const editState = { base: ed.base, pages: ed.pages.map(stripEl), images: usedImages(), formValues: ed.formValues, textEdits: ed.textEdits, fontMatches: ed.fontMatches };
      const rec = await store.update(docId, bytes, { name: ed.name, editState });
      rec.editState.savedAt = rec.modified; await store.put(rec);
      markDirty(false); toast('Saved to My Documents');
    } catch (e) { console.error(e); toast('Save failed: ' + e.message, true); }
    finally { btn.disabled = false; btn.textContent = 'Save'; }
  }
  function usedImages() { const keep = {}; ed.pages.forEach(p => p.objects.forEach(o => { if (o.img) keep[o.img] = ed.images[o.img]; })); Object.values(ed.textEdits).forEach(e => { if (e.img) keep[e.img] = ed.images[e.img]; }); return keep; }
  $('#save', el).onclick = save;
  $('#dl', el).onclick = async () => { try { download(await bake(), safeName(ed.name)); } catch (e) { console.error(e); toast(e.message, true); } };
  $('#print', el).onclick = async () => {
    try {
      const url = URL.createObjectURL(new Blob([await bake()], { type: 'application/pdf' }));
      const f = h(`<iframe style="position:fixed;right:0;bottom:0;width:1px;height:1px;border:0" src="${url}"></iframe>`); document.body.appendChild(f);
      f.onload = () => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch { window.open(url); } setTimeout(() => f.remove(), 60000); };
    } catch (e) { toast(e.message, true); }
  };
  $('#more', el).onclick = e => {
    const r = e.target.getBoundingClientRect();
    import('./lib.js').then(({ popMenu }) => popMenu(r.left - 120, r.bottom + 4, [
      { label: '🔍  Find text', onClick: () => { el.classList.add('show-find'); $('#find', el).focus(); } },
      { label: '⬇  Download PDF', onClick: () => $('#dl', el).click() },
      { label: '🖶  Print', onClick: () => $('#print', el).click() },
      '-',
      { label: 'Save as new document', onClick: async () => { const n = await promptText('Save as', 'Name', ed.name.replace(/\.pdf$/i, '') + ' (edited).pdf'); if (n) { const d2 = await store.add(n, await bake()); toast('Saved as new document'); location.hash = `#/edit/${d2.id}`; } } },
      { label: 'Flatten editable layer (bake in)', onClick: async () => { await save(); const rec = await store.get(docId); rec.editState = null; await store.put(rec); markDirty(false); location.reload(); } },
      '-',
      ...[['pdf-to-word', 'Convert to Word'], ['pdf-to-jpg', 'Convert to JPG'], ['compress', 'Compress'], ['protect', 'Password protect'], ['watermark', 'Add watermark'], ['page-numbers', 'Add page numbers']].map(([id, label]) => ({
        label: label + '…', onClick: async () => { if (ed.dirty) await save(); if (!ed.dirty) location.hash = `#/tool/${id}?doc=${docId}`; },
      })),
      '-',
      { label: 'Rotate all pages right', onClick: () => { const all = ed.pages.slice(); all.forEach(p => rotatePage(p, 90)); } },
      { label: 'Insert blank page at end', onClick: () => insertBlank(ed.pages.length) },
      { label: 'Append pages from PDF…', onClick: appendPdf },
      '-',
      { label: 'Discard unsaved changes', danger: true, onClick: async () => { if (await confirmBox('Discard changes', 'Throw away everything since the last save?', 'Discard', true)) { markDirty(false); location.reload(); } } },
    ]));
  };

  /* ---------- start ---------- */
  if (innerWidth < 760 && ed.pages.length) { const maxW = Math.max(...ed.pages.map(p => viewSize(p)[0])); ed.zoom = Math.max(0.3, Math.round((canvasEl.clientWidth - 16) / maxW * 100) / 100); }
  syncPages();
  renderProps();
  const startTool = params.get('tool');
  if (startTool === 'form') {
    if (!ed.fields.length) { toast('This PDF has no fillable fields — use Add text to type anywhere'); setTool('text'); }
    else { toast(`${ed.fields.length} fillable fields found — click a blue box to fill it`); }
  } else if (startTool && TOOLDEFS.some(t => t.id === startTool)) setTool(startTool);
  if (!startTool && ed.pages.length && canvasEl.clientWidth) { const maxW = Math.max(...ed.pages.map(p => viewSize(p)[0])); const fit = (canvasEl.clientWidth - 60) / maxW; if (fit < ed.zoom) setZoom(fit); }
  window.__folioEditor = ed;
  ed.blocksOf = async src => (await getAnalysis(src)).blocks.map(b => ({ id: b.id, text: b.text, rtl: b.rtl, mixed: b.mixed, anchor: b.anchor, lines: b.lines.length, unknown: b.unknown, em: b.em, font: b.font.cleanName }));

  return async () => {
    await commitTextEditor();
    if (ed.dirty && !(await confirmBox('Unsaved changes', 'You have unsaved changes. Leave without saving?', 'Leave', true))) return false;
    document.removeEventListener('keydown', onKey); document.removeEventListener('paste', onPaste);
    document.removeEventListener('copy', onCopy); document.removeEventListener('cut', onCut);
    observer?.disconnect(); window.__folioDirty = false; pdf.destroy();
  };
}

async function loadFormFields(ed) {
  try {
    const d = await loadPdfLib(ed.base);
    const form = d.getForm(); const pages = d.getPages();
    for (const f of form.getFields()) {
      let type = null, value, options;
      if (f instanceof PDFLib.PDFTextField) { type = 'text'; value = f.getText() || ''; }
      else if (f instanceof PDFLib.PDFCheckBox) { type = 'checkbox'; value = f.isChecked(); }
      else if (f instanceof PDFLib.PDFRadioGroup) { type = 'radio'; value = f.getSelected() || ''; options = f.getOptions(); }
      else if (f instanceof PDFLib.PDFDropdown || f instanceof PDFLib.PDFOptionList) { type = 'dropdown'; value = f.getSelected()[0] || ''; options = f.getOptions(); }
      if (!type) continue;
      const widgets = f.acroField.getWidgets();
      widgets.forEach((w, wi) => {
        const ref = d.context.getObjectRef(w.dict);
        let pg = ref ? d.findPageForAnnotationRef(ref) : null;
        if (!pg) { const P = w.P(); pg = P && pages.find(x => x.ref === P); }
        if (!pg) return;
        let option;
        if (type === 'radio') { const on = w.getOnValue(); option = options[wi] ?? on?.decodeText?.(); }
        ed.fields.push({ name: f.getName(), type, value, options, option, page: pages.indexOf(pg), rect: w.getRectangle(), readOnly: f.isReadOnly(), multiline: type === 'text' && f.isMultiline(), maxLen: type === 'text' ? f.getMaxLength() : undefined });
      });
    }
  } catch (e) { if (!e.encrypted) console.warn('form read', e); }
}

export async function imageToData(file) {
  const url = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(fr.result); fr.readAsDataURL(file); });
  const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
  let data = url;
  if (!/^data:image\/(png|jpe?g)/.test(url)) { const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; c.getContext('2d').drawImage(img, 0, 0); data = c.toDataURL('image/png'); }
  return { data, w: img.naturalWidth, h: img.naturalHeight };
}

export async function computeTextBase(base, edits, images = {}) {
  const d = await loadPdfLib(base);
  await applyImageEdits(d, edits, images);
  const report = await applyTextEdits(d, edits, {});
  return { bytes: await d.save({ useObjectStreams: true }), report };
}
