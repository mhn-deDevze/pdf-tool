// All non-editor tools. Each tool declares inputs + an options panel + run().
import { BRAND } from './config.js';
import { pdfjsLib, PDFLib, openPdfJs, renderPageToCanvas, store, $, $$, h, esc, toast, download, fmtSize, baseName, safeName, readFile, pickFiles, parseRanges, hexToRgb, winAnsiSafe, loadPdfLib, modal, rebuildPageTree } from './lib.js';

const { PDFDocument, StandardFonts, degrees, rgb, PDFName, PDFRawStream, PDFNumber, PDFDict, PDFArray } = PDFLib;

export const CATEGORIES = [
  { id: 'edit', name: 'Edit & Sign' }, { id: 'organize', name: 'Organize pages' },
  { id: 'from', name: 'Convert from PDF' }, { id: 'to', name: 'Convert to PDF' }, { id: 'secure', name: 'Optimize & Secure' },
  { id: 'image', name: 'Image tools' },
];
export const TOOLS = [
  { id: 'edit', name: 'Edit PDF', desc: 'Change text, add text, images, shapes and whiteout', icon: '✎', color: '#0E7C66', cat: 'edit', popular: 1, editor: 'select' },
  { id: 'sign', name: 'Sign PDF', desc: 'Draw, type or upload your signature', icon: '✍', color: '#1F5FD6', cat: 'edit', popular: 1, editor: 'signature' },
  { id: 'fill', name: 'Fill PDF form', desc: 'Fill in fillable fields or type anywhere', icon: '☐', color: '#7B4FD6', cat: 'edit', editor: 'form' },
  { id: 'annotate', name: 'Annotate PDF', desc: 'Highlight, draw, add arrows and marks', icon: '▬', color: '#C27C0E', cat: 'edit', editor: 'highlight' },
  { id: 'watermark', name: 'Add watermark', desc: 'Stamp text across your pages', icon: '💧', color: '#2B8BA8', cat: 'edit', single: 1 },
  { id: 'page-numbers', name: 'Page numbers & headers', desc: 'Add numbering, headers or footers', icon: '#', color: '#4B6584', cat: 'edit', single: 1 },
  { id: 'merge', name: 'Merge PDF', desc: 'Combine several PDFs into one', icon: '⊕', color: '#D9363E', cat: 'organize', popular: 1 },
  { id: 'split', name: 'Split PDF', desc: 'Break a PDF into several files', icon: '✂', color: '#D9363E', cat: 'organize', popular: 1, single: 1 },
  { id: 'organize', name: 'Organize pages', desc: 'Reorder, rotate, duplicate and insert pages', icon: '▤', color: '#0E7C66', cat: 'organize', editor: 'select' },
  { id: 'extract', name: 'Extract pages', desc: 'Pull selected pages into a new PDF', icon: '⇱', color: '#B4532A', cat: 'organize', single: 1 },
  { id: 'delete-pages', name: 'Delete pages', desc: 'Remove pages you don’t need', icon: '🗑', color: '#B4232A', cat: 'organize', single: 1 },
  { id: 'rotate', name: 'Rotate PDF', desc: 'Turn pages the right way up', icon: '↻', color: '#5E6AD2', cat: 'organize', single: 1 },
  { id: 'pdf-to-word', name: 'PDF to Word', desc: 'Convert to an editable .docx', icon: 'W', color: '#2B579A', cat: 'from', popular: 1, single: 1 },
  { id: 'pdf-to-jpg', name: 'PDF to JPG', desc: 'Save each page as a JPG image', icon: '🖼', color: '#C27C0E', cat: 'from', popular: 1, single: 1 },
  { id: 'pdf-to-png', name: 'PDF to PNG', desc: 'Lossless PNG images of each page', icon: '🖼', color: '#8E6C0A', cat: 'from', single: 1 },
  { id: 'pdf-to-text', name: 'PDF to Text', desc: 'Extract all the text as .txt', icon: '¶', color: '#4B6584', cat: 'from', single: 1 },
  { id: 'extract-images', name: 'Extract images', desc: 'Save every picture inside a PDF', icon: '⧉', color: '#B4532A', cat: 'from', single: 1 },
  { id: 'jpg-to-pdf', name: 'Images to PDF', desc: 'Turn JPG/PNG images into a PDF', icon: '⇪', color: '#C27C0E', cat: 'to', popular: 1 },
  { id: 'word-to-pdf', name: 'Word to PDF', desc: 'Convert .docx or .txt into a PDF', icon: 'W', color: '#2B579A', cat: 'to' },
  { id: 'compress', name: 'Compress PDF', desc: 'Shrink file size by optimising images', icon: '⇲', color: '#0E7C66', cat: 'secure', popular: 1, single: 1 },
  { id: 'protect', name: 'Protect PDF', desc: 'Add a password (AES-256)', icon: '🔒', color: '#14181F', cat: 'secure', single: 1 },
  { id: 'unlock', name: 'Unlock PDF', desc: 'Remove a password you know', icon: '🔓', color: '#4B6584', cat: 'secure', single: 1 },
  { id: 'flatten', name: 'Flatten PDF', desc: 'Make form fields permanent', icon: '▭', color: '#7B4FD6', cat: 'secure', single: 1 },
  { id: 'metadata', name: 'Edit properties', desc: 'Title, author, subject and keywords', icon: 'ⓘ', color: '#4B6584', cat: 'secure', single: 1 },
  { id: 'resize-image', name: 'Resize image', desc: 'Change width and height in pixels or percent', icon: '⤢', color: '#1F8A70', cat: 'image', popular: 1 },
  { id: 'image-kb', name: 'Resize image to KB', desc: 'Hit an exact file size like 20 KB or 50 KB', icon: 'KB', color: '#C2410C', cat: 'image', popular: 1 },
  { id: 'compress-image', name: 'Compress image', desc: 'Make JPG, PNG and WebP files smaller', icon: '⇲', color: '#0E7C66', cat: 'image' },
  { id: 'convert-image', name: 'Convert image', desc: 'Switch between JPG, PNG and WebP', icon: '⇄', color: '#5E6AD2', cat: 'image' },
];

/* ---------- input pickers ---------- */
async function chooseFromLibrary(multiple) {
  const docs = await store.list();
  if (!docs.length) { toast('No saved documents yet — upload one instead'); return []; }
  const body = h(`<div class="file-list" style="max-height:55vh;overflow:auto">${docs.map(d => `<label class="file-item" style="cursor:pointer"><input type="${multiple ? 'checkbox' : 'radio'}" name="pk" value="${d.id}">${d.thumb ? `<img src="${d.thumb}">` : ''}<div class="meta"><b>${esc(d.name)}</b><span>${d.pages} pages · ${fmtSize(d.size)}</span></div></label>`).join('')}</div>`);
  const ids = await modal({ title: multiple ? 'Choose documents' : 'Choose a document', body, actions: [{ label: 'Cancel', value: null }, { label: 'Select', primary: true, onClick: b => $$('input:checked', b).map(i => i.value) }] });
  return ids || [];
}
async function loadDoc(id) { const d = await store.get(id); return d && { id: d.id, name: d.name, bytes: d.bytes, size: d.size, pages: d.pages, thumb: d.thumb }; }

function sourceBar(onPick, { multiple, accept = 'pdf', label } = {}) {
  const bar = h(`<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn primary" data-a="up">⇪ Upload ${label || (accept === 'pdf' ? 'PDF' : 'files')}</button>${accept === 'pdf' ? '<button class="btn" data-a="lib">🗎 From My Documents</button>' : ''}</div>`);
  const acc = { pdf: 'application/pdf,.pdf', image: 'image/png,image/jpeg,image/webp,image/gif,image/bmp', word: '.docx,.txt,.md,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain' }[accept];
  $('[data-a=up]', bar).onclick = async () => {
    const files = await pickFiles({ accept: acc, multiple });
    const out = [];
    for (const f of files) out.push({ name: f.name, bytes: await readFile(f), size: f.size, file: f });
    if (out.length) onPick(out);
  };
  const lib = $('[data-a=lib]', bar);
  if (lib) lib.onclick = async () => { const ids = await chooseFromLibrary(multiple); const out = []; for (const id of ids) out.push(await loadDoc(id)); if (out.length) onPick(out); };
  return bar;
}

/* ---------- page thumbnail grid (selection) ---------- */
async function thumbGrid(bytes, { selectable = true, initial = [], onChange, rotations } = {}) {
  const pdf = await openPdfJs(bytes);
  const grid = h('<div class="thumbs"></div>');
  const sel = new Set(initial);
  const io = new IntersectionObserver(es => es.forEach(async e => {
    if (!e.isIntersecting || e.target._done) return; e.target._done = 1; io.unobserve(e.target);
    const c = await renderPageToCanvas(pdf, e.target._n, { width: 220 });
    c.style.width = '100%'; $('.ph', e.target).replaceWith(c);
    if (rotations) c.style.transform = `rotate(${rotations[e.target._n - 1] || 0}deg)`;
  }), { rootMargin: '300px' });
  for (let i = 1; i <= pdf.numPages; i++) {
    const t = h(`<div class="thumb ${sel.has(i) ? 'sel' : ''}"><div class="ph" style="aspect-ratio:.77;background:#fff;border:1px solid var(--line)"></div><div class="pn">Page ${i}</div></div>`);
    t._n = i;
    if (selectable) t.onclick = () => { sel.has(i) ? sel.delete(i) : sel.add(i); t.classList.toggle('sel'); onChange?.(sel); };
    grid.appendChild(t); io.observe(t);
  }
  grid._sel = sel; grid._pdf = pdf; grid._count = pdf.numPages;
  grid._selectAll = v => { $$('.thumb', grid).forEach((t, i) => { v ? sel.add(i + 1) : sel.delete(i + 1); t.classList.toggle('sel', v); }); onChange?.(sel); };
  return grid;
}

/* ---------- output ---------- */
function resultBox(container, outputs, { srcName } = {}) {
  // outputs: [{name, bytes, type}]
  const pdfs = outputs.filter(o => o.type === 'application/pdf');
  const total = outputs.reduce((a, o) => a + (o.bytes.length || o.bytes.size || 0), 0);
  const r = h(`<div class="result"><div style="margin-bottom:10px"><b>✓ Done.</b> ${outputs.length === 1 ? esc(outputs[0].name) : outputs.length + ' files'} · ${fmtSize(total)}${outputs.summary ? `<div class="note" style="margin-top:4px">${esc(outputs.summary)}</div>` : ''}</div><div style="display:flex;gap:8px;flex-wrap:wrap"></div></div>`);
  const row = $('div:last-child', r);
  const dl = h(`<button class="btn primary">⬇ Download${outputs.length > 1 ? ' ZIP' : ''}</button>`);
  dl.onclick = async () => {
    if (outputs.length === 1) return download(outputs[0].bytes, outputs[0].name, outputs[0].type);
    const zip = new JSZip(); outputs.forEach(o => zip.file(o.name, o.bytes));
    download(await zip.generateAsync({ type: 'blob' }), safeName(baseName(srcName || 'files')) + '.zip', 'application/zip');
  };
  row.appendChild(dl);
  if (outputs.length > 1) {
    const each = h('<button class="btn">Download separately</button>');
    each.onclick = () => outputs.forEach((o, i) => setTimeout(() => download(o.bytes, o.name, o.type), i * 300)); row.appendChild(each);
  }
  if (pdfs.length) {
    const sv = h(`<button class="btn">💾 Save to My Documents</button>`);
    sv.onclick = async () => { const added = []; for (const o of pdfs) added.push(await store.add(o.name, o.bytes)); sv.disabled = true; sv.textContent = '✓ Saved'; toast(`Saved ${added.length} document${added.length > 1 ? 's' : ''}`); if (added.length === 1) { const ed = h('<button class="btn">✎ Open in editor</button>'); ed.onclick = () => location.hash = `#/edit/${added[0].id}`; row.appendChild(ed); } };
    row.appendChild(sv);
  }
  container.querySelector('.result')?.remove();
  container.appendChild(r);
  r.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
const pdfOut = (name, bytes) => ({ name: safeName(name), bytes, type: 'application/pdf' });

/* ---------- main tool view ---------- */
export async function renderTool(view, id, params, { dropZone, importFiles }) {
  const tool = TOOLS.find(t => t.id === id);
  if (!tool) { view.innerHTML = '<div class="page"><h1>Unknown tool</h1></div>'; return; }
  document.title = tool.name + ' · ' + BRAND;
  const handoff = params.get('handoff') ? await store.takeHandoff(params.get('handoff').split(',')) : [];
  if (tool.editor) {
    if (params.get('doc')) { location.hash = `#/edit/${params.get('doc')}?tool=${tool.editor}`; return; }
    if (handoff.length) {
      const added = await importFiles(handoff.map(f => new File([f.bytes], f.name)));
      if (added[0]) { location.replace(`#/edit/${added[0].id}?tool=${tool.editor}`); return; }
    }
    const p = h(`<div class="page"><h1>${esc(tool.name)}</h1><p class="sub">${esc(tool.desc)}. Choose a PDF to open it in the editor.</p><div id="dz"></div><div style="margin-top:14px" id="lib"></div></div>`);
    $('#dz', p).replaceWith(dropZone(a => a[0] && (location.hash = `#/edit/${a[0].id}?tool=${tool.editor}`), 'Drop a PDF here or click to upload'));
    const b = h('<button class="btn">🗎 Choose from My Documents</button>'); b.onclick = async () => { const [x] = await chooseFromLibrary(false); if (x) location.hash = `#/edit/${x}?tool=${tool.editor}`; };
    $('#lib', p).appendChild(b);
    view.replaceChildren(p); return;
  }
  const impl = IMPL[id];
  const p = h(`<div class="page"><h1>${esc(tool.name)}</h1><p class="sub">${esc(tool.desc)}.</p>
    <div class="tool-layout"><div id="main"></div><div class="tool-panel"><h3>Options</h3><div id="opts"></div><button class="btn primary wide" id="run" disabled>${esc(impl.cta || tool.name)}</button><div class="progress" hidden><div></div></div><div id="out"></div></div></div></div>`);
  view.replaceChildren(p);
  const main = $('#main', p), opts = $('#opts', p), run = $('#run', p), out = $('#out', p), prog = $('.progress', p);
  const ctx = {
    main, opts, run, out, inputs: [],
    progress(f) { prog.hidden = f == null; $('div', prog).style.width = Math.round((f || 0) * 100) + '%'; },
    ready(v = true) { run.disabled = !v; },
  };
  ctx.setInputs = async inputs => { ctx.inputs = inputs; out.replaceChildren(); await impl.show(ctx); };
  run.onclick = async () => {
    run.disabled = true; const label = run.textContent; run.textContent = 'Working…'; ctx.progress(0);
    try { const outputs = await impl.run(ctx); if (outputs?.length) resultBox(out, outputs, { srcName: ctx.inputs[0]?.name }); }
    catch (e) { console.error(e); toast(e.message || String(e), true); }
    finally { run.disabled = false; run.textContent = label; ctx.progress(null); }
  };
  impl.options?.(ctx);
  const startDoc = params.get('doc');
  const intro = h(`<div><div class="drop" style="padding:28px"><div class="big">${esc(impl.dropText || (tool.single ? 'Drop a PDF here' : 'Drop files here'))}</div><div class="hint">or use the buttons below · files never leave this computer</div></div><div style="margin-top:12px" id="sb"></div></div>`);
  const accept = impl.accept || 'pdf';
  $('#sb', intro).replaceWith(sourceBar(x => ctx.setInputs(tool.single ? x.slice(0, 1) : [...ctx.inputs, ...x]), { multiple: !tool.single, accept }));
  const dz = $('.drop', intro);
  dz.onclick = () => $('[data-a=up]', intro).click();
  dz.ondragover = e => { e.preventDefault(); dz.classList.add('over'); };
  dz.ondragleave = () => dz.classList.remove('over');
  dz.ondrop = async e => { e.preventDefault(); dz.classList.remove('over'); const x = []; for (const f of e.dataTransfer.files) x.push({ name: f.name, bytes: await readFile(f), size: f.size, file: f }); if (x.length) ctx.setInputs(tool.single ? x.slice(0, 1) : [...ctx.inputs, ...x]); };
  ctx.intro = intro;
  if (startDoc) { const d = await loadDoc(startDoc); if (d) return ctx.setInputs([d]); }
  if (handoff.length) { history.replaceState(null, '', `#/tool/${id}`); return ctx.setInputs(tool.single ? handoff.slice(0, 1) : handoff); }
  main.replaceChildren(intro);
}

/* helper: single-pdf header with "change file" */
function fileHeader(ctx, extra = '') {
  const f = ctx.inputs[0];
  const el = h(`<div class="file-item" style="margin-bottom:14px"><div class="meta"><b>${esc(f.name)}</b><span>${fmtSize(f.bytes.length)}${extra}</span></div><button class="btn small">Change file</button></div>`);
  $('button', el).onclick = () => { ctx.inputs = []; ctx.ready(false); ctx.out.replaceChildren(); ctx.main.replaceChildren(ctx.intro); };
  return el;
}
const optHTML = (ctx, html) => { ctx.opts.innerHTML = html; return ctx.opts; };
const val = (ctx, sel) => $(sel, ctx.opts)?.value;
async function needPdf(f) { try { return await loadPdfLib(f.bytes); } catch (e) { throw e.encrypted ? e : new Error(`${f.name}: ${e.message}`); } }
function segBind(root) { $$('.seg', root).forEach(s => $$('button', s).forEach(b => b.onclick = () => { $$('button', s).forEach(x => x.classList.toggle('on', x === b)); s.dataset.v = b.dataset.v; s.dispatchEvent(new Event('change')); })); }
const segVal = (root, id) => $(`#${id}`, root).dataset.v;
const seg = (id, items, on) => `<div class="seg" id="${id}" data-v="${on}">${items.map(([v, l]) => `<button data-v="${v}" class="${v === on ? 'on' : ''}">${l}</button>`).join('')}</div>`;

/* page-selection layout reused by extract / delete / rotate / split preview */
async function showPagesSelectable(ctx, { initial = [], hint }) {
  const head = fileHeader(ctx);
  const tools = h(`<div style="display:flex;gap:8px;align-items:center;margin-bottom:12px"><button class="btn small" data-a="all">Select all</button><button class="btn small" data-a="none">Clear</button><span class="note" id="cnt"></span></div>`);
  ctx.main.replaceChildren(head, h(`<p class="note">${esc(hint)}</p>`), tools, h('<div class="loading" style="height:200px"><div class="spinner"></div></div>'));
  const grid = await thumbGrid(ctx.inputs[0].bytes, { initial, onChange: s => { $('#cnt', tools).textContent = `${s.size} selected`; ctx.onSel?.(s); } });
  ctx.main.lastChild.replaceWith(grid);
  $('[data-a=all]', tools).onclick = () => grid._selectAll(true);
  $('[data-a=none]', tools).onclick = () => grid._selectAll(false);
  $('#cnt', tools).textContent = `${grid._sel.size} selected · ${grid._count} pages`;
  ctx.grid = grid; ctx.pageCount = grid._count;
  return grid;
}

/* ---------- image tools (no PDF involved) ---------- */
const IMG_MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp', avif: 'image/avif', svg: 'image/svg+xml' };
const IMG_EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const mimeOf = f => IMG_MIME[(f.name.split('.').pop() || '').toLowerCase()] || 'image/png';
async function bitmapOf(f) {
  if (f._bmp) return f._bmp;
  try { return f._bmp = await createImageBitmap(new Blob([f.bytes], { type: mimeOf(f) })); }
  catch {
    const url = URL.createObjectURL(new Blob([f.bytes], { type: mimeOf(f) }));
    try { const im = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error(`${f.name}: not an image this browser can read`)); i.src = url; }); return f._bmp = await createImageBitmap(im); }
    finally { URL.revokeObjectURL(url); }
  }
}
// high-quality downscale: halve in steps, then a final resize
function scaleTo(src, w, h, bg) {
  w = Math.max(1, Math.round(w)); h = Math.max(1, Math.round(h));
  let cur = src, cw = src.width, ch = src.height;
  while (cw / 2 >= w && ch / 2 >= h) { const c = new OffscreenCanvas(Math.round(cw / 2), Math.round(ch / 2)); const g = c.getContext('2d'); g.imageSmoothingQuality = 'high'; g.drawImage(cur, 0, 0, c.width, c.height); cur = c; cw = c.width; ch = c.height; }
  const c = new OffscreenCanvas(w, h); const g = c.getContext('2d'); if (bg) { g.fillStyle = bg; g.fillRect(0, 0, w, h); } g.imageSmoothingQuality = 'high'; g.drawImage(cur, 0, 0, w, h); return c;
}
async function encodeCanvas(c, type, q) { return new Uint8Array(await (await c.convertToBlob({ type, quality: q })).arrayBuffer()); }
const outName = (name, type, suffix = '') => safeName(baseName(name) + suffix + '.' + IMG_EXT[type]);
const pickType = (f, choice) => choice === 'same' ? (IMG_EXT[mimeOf(f)] ? mimeOf(f) : 'image/png') : IMG_MIME[choice];
async function showImages(ctx, { multiple = true } = {}) {
  const list = h('<div class="thumbs"></div>');
  const draw = () => {
    list.replaceChildren();
    ctx.inputs.forEach((f, i) => {
      f.url ||= URL.createObjectURL(new Blob([f.bytes], { type: mimeOf(f) }));
      const t = h(`<div class="thumb"><img src="${f.url}" style="max-height:150px;object-fit:contain"><div class="pn">${esc(f.name)}<br><span class="dim">${fmtSize(f.bytes.length)}</span></div><button class="btn small ghost" style="position:absolute;top:4px;right:4px;background:#fff">✕</button></div>`);
      bitmapOf(f).then(b => { $('.dim', t).textContent = `${b.width}×${b.height} px · ${fmtSize(f.bytes.length)}`; ctx.onImageInfo?.(); }).catch(e => { $('.dim', t).textContent = e.message; });
      $('button', t).onclick = e => { e.stopPropagation(); ctx.inputs.splice(i, 1); draw(); };
      list.appendChild(t);
    });
    ctx.ready(ctx.inputs.length > 0);
    if (!ctx.inputs.length) ctx.main.replaceChildren(ctx.intro);
  };
  draw();
  const parts = [list];
  if (multiple) { const more = sourceBar(x => { ctx.inputs.push(...x); draw(); }, { multiple: true, accept: 'image', label: 'more images' }); more.style.marginTop = '14px'; parts.push(more); }
  ctx.main.replaceChildren(...parts);
}
const fmtSeg = (on = 'same') => seg('fmt', [['same', 'Same'], ['jpg', 'JPG'], ['png', 'PNG'], ['webp', 'WebP']], on);

/* ============ implementations ============ */
const IMPL = {
  'resize-image': {
    cta: 'Resize images', accept: 'image', dropText: 'Drop images here (JPG, PNG, WebP…)',
    options(ctx) {
      const o = optHTML(ctx, `<div class="field"><label>Resize by</label>${seg('mode', [['px', 'Pixels'], ['pct', 'Percent']], 'px')}</div>
        <div id="pxBox"><div class="field" style="display:flex;gap:8px"><label style="flex:1">Width<input type="number" id="w" min="1" placeholder="auto"></label><label style="flex:1">Height<input type="number" id="h" min="1" placeholder="auto"></label></div>
        <label class="check"><input type="checkbox" id="keep" checked> <span>Keep proportions (fit inside the box)</span></label></div>
        <div id="pctBox" hidden><div class="field"><label>Scale <span id="pv">50%</span></label><input type="range" id="pct" min="5" max="200" step="5" value="50"></div></div>
        <div class="field"><label>Save as</label>${fmtSeg()}</div>
        <div class="field"><label>Quality <span id="qv">90%</span></label><input type="range" id="q" min="0.4" max="1" step="0.05" value="0.9"></div>`);
      segBind(o);
      $('#mode', o).addEventListener('change', () => { const pct = segVal(o, 'mode') === 'pct'; $('#pxBox', o).hidden = pct; $('#pctBox', o).hidden = !pct; });
      $('#pct', o).oninput = e => $('#pv', o).textContent = e.target.value + '%'; $('#q', o).oninput = e => $('#qv', o).textContent = Math.round(e.target.value * 100) + '%';
      ctx.onImageInfo = () => { const f = ctx.inputs[0]; if (f?._bmp && !$('#w', o).value && !$('#h', o).value) { $('#w', o).placeholder = f._bmp.width; $('#h', o).placeholder = f._bmp.height; } };
    },
    show: ctx => showImages(ctx),
    async run(ctx) {
      const o = ctx.opts; const pct = segVal(o, 'mode') === 'pct'; const W = +$('#w', o).value || 0, H = +$('#h', o).value || 0, keep = $('#keep', o).checked, q = +$('#q', o).value;
      if (!pct && !W && !H) throw new Error('Enter a width or a height');
      const outs = [];
      for (let i = 0; i < ctx.inputs.length; i++) {
        const f = ctx.inputs[i]; const b = await bitmapOf(f); let w, hh;
        if (pct) { const k = +$('#pct', o).value / 100; w = b.width * k; hh = b.height * k; }
        else if (keep) { const k = Math.min(W ? W / b.width : Infinity, H ? H / b.height : Infinity); w = b.width * k; hh = b.height * k; }
        else { w = W || b.width * (H / b.height); hh = H || b.height * (W / b.width); }
        const type = pickType(f, segVal(o, 'fmt'));
        const c = scaleTo(b, w, hh, type === 'image/jpeg' ? '#ffffff' : null);
        outs.push({ name: outName(f.name, type, `-${c.width}x${c.height}`), bytes: await encodeCanvas(c, type, q), type });
        ctx.progress((i + 1) / ctx.inputs.length);
      }
      return outs;
    },
  },
  'image-kb': {
    cta: 'Resize to target size', accept: 'image', dropText: 'Drop a photo or scan here (JPG, PNG, WebP…)',
    options(ctx) {
      const o = optHTML(ctx, `<div class="field"><label>Target size</label><div class="seg" id="presets">${[20, 50, 100, 200, 500].map(k => `<button data-v="${k}">${k} KB</button>`).join('')}</div></div>
        <div class="field"><label>Maximum size (KB)</label><input type="number" id="kb" min="5" value="50"></div>
        <div class="field" style="display:flex;gap:8px"><label style="flex:1">Width (px)<input type="number" id="w" min="1" placeholder="optional"></label><label style="flex:1">Height (px)<input type="number" id="h" min="1" placeholder="optional"></label></div>
        <div class="field"><label>Save as</label>${seg('fmt', [['jpg', 'JPG'], ['webp', 'WebP']], 'jpg')}</div>
        <p class="note">Set width and height only when a form asks for exact pixel dimensions. Otherwise the image keeps its proportions and is made smaller only if it has to be.</p>`);
      segBind(o); $('#presets', o).addEventListener('change', e => { $('#kb', o).value = $('#presets', o).dataset.v; });
    },
    show: ctx => showImages(ctx),
    async run(ctx) {
      const o = ctx.opts; const target = Math.max(5, +$('#kb', o).value || 50) * 1024; const W = +$('#w', o).value || 0, H = +$('#h', o).value || 0;
      const type = IMG_MIME[segVal(o, 'fmt')]; const outs = []; const notes = [];
      for (let i = 0; i < ctx.inputs.length; i++) {
        const f = ctx.inputs[i]; const b = await bitmapOf(f);
        let w = W || (H ? b.width * H / b.height : b.width), hh = H || (W ? b.height * W / b.width : b.height);
        let best = null;
        for (let round = 0; round < 12 && !best; round++) {
          const c = scaleTo(b, w, hh, '#ffffff');
          // largest quality that still fits
          let lo = 0.05, hi = 0.95, fit = null;
          const top = await encodeCanvas(c, type, hi); if (top.length <= target) fit = top;
          else for (let k = 0; k < 7; k++) { const mid = (lo + hi) / 2; const bytes = await encodeCanvas(c, type, mid); if (bytes.length <= target) { fit = bytes; lo = mid; } else hi = mid; }
          if (!fit) { const low = await encodeCanvas(c, type, 0.05); if (low.length <= target) fit = low; }
          if (fit) best = { bytes: fit, w: c.width, h: c.height };
          else if (W || H) { best = { bytes: await encodeCanvas(c, type, 0.05), w: c.width, h: c.height, over: true }; }
          else { const k = Math.max(0.5, Math.sqrt(target / (await encodeCanvas(c, type, 0.5)).length) * 0.95); w *= k; hh *= k; }
        }
        outs.push({ name: outName(f.name, type, `-${Math.round(best.bytes.length / 1024)}kb`), bytes: best.bytes, type });
        notes.push(`${f.name}: ${fmtSize(f.bytes.length)} → ${fmtSize(best.bytes.length)} (${best.w}×${best.h} px)${best.over ? ' — could not reach the target at these exact dimensions' : ''}`);
        ctx.progress((i + 1) / ctx.inputs.length);
      }
      outs.summary = notes.join(' · '); return outs;
    },
  },
  'compress-image': {
    cta: 'Compress images', accept: 'image', dropText: 'Drop images here (JPG, PNG, WebP…)',
    options(ctx) {
      const o = optHTML(ctx, `<div class="field"><label>Quality <span id="qv">70%</span></label><input type="range" id="q" min="0.1" max="0.95" step="0.05" value="0.7"></div>
        <div class="field"><label>Save as</label>${seg('fmt', [['same', 'Same'], ['jpg', 'JPG'], ['webp', 'WebP']], 'same')}</div>
        <div class="field"><label>Longest side</label>${seg('max', [['0', 'Keep'], ['3840', '4K'], ['1920', '1920'], ['1280', '1280']], '0')}</div>
        <p class="note">PNG is lossless, so “Same” only shrinks it by resizing — choose WebP or JPG for much smaller files. A file is never made bigger: if compressing doesn't help, the original is kept.</p>`);
      segBind(o); $('#q', o).oninput = e => $('#qv', o).textContent = Math.round(e.target.value * 100) + '%';
    },
    show: ctx => showImages(ctx),
    async run(ctx) {
      const o = ctx.opts; const q = +$('#q', o).value, max = +segVal(o, 'max'); const outs = []; let before = 0, after = 0;
      for (let i = 0; i < ctx.inputs.length; i++) {
        const f = ctx.inputs[i]; const b = await bitmapOf(f); const type = pickType(f, segVal(o, 'fmt'));
        const k = max ? Math.min(1, max / Math.max(b.width, b.height)) : 1;
        const c = scaleTo(b, b.width * k, b.height * k, type === 'image/jpeg' ? '#ffffff' : null);
        let bytes = await encodeCanvas(c, type, q);
        if (bytes.length >= f.bytes.length && type === mimeOf(f)) bytes = f.bytes;
        before += f.bytes.length; after += bytes.length;
        outs.push({ name: outName(f.name, type, '-compressed'), bytes, type });
        ctx.progress((i + 1) / ctx.inputs.length);
      }
      outs.summary = `${fmtSize(before)} → ${fmtSize(after)} (${before ? Math.max(0, Math.round((1 - after / before) * 100)) : 0}% smaller)`;
      return outs;
    },
  },
  'convert-image': {
    cta: 'Convert images', accept: 'image', dropText: 'Drop images here (JPG, PNG, WebP, GIF, BMP…)',
    options(ctx) {
      const o = optHTML(ctx, `<div class="field"><label>Convert to</label>${seg('fmt', [['jpg', 'JPG'], ['png', 'PNG'], ['webp', 'WebP']], 'jpg')}</div>
        <div class="field"><label>Quality <span id="qv">92%</span></label><input type="range" id="q" min="0.4" max="1" step="0.02" value="0.92"></div>
        <div class="field"><label>Background for transparent areas (JPG)</label><input type="color" id="bg" value="#ffffff"></div>`);
      segBind(o); $('#q', o).oninput = e => $('#qv', o).textContent = Math.round(e.target.value * 100) + '%';
    },
    show: ctx => showImages(ctx),
    async run(ctx) {
      const o = ctx.opts; const type = IMG_MIME[segVal(o, 'fmt')]; const q = +$('#q', o).value; const outs = [];
      for (let i = 0; i < ctx.inputs.length; i++) {
        const f = ctx.inputs[i]; const b = await bitmapOf(f);
        const c = scaleTo(b, b.width, b.height, type === 'image/jpeg' ? $('#bg', o).value : null);
        outs.push({ name: outName(f.name, type), bytes: await encodeCanvas(c, type, q), type });
        ctx.progress((i + 1) / ctx.inputs.length);
      }
      return outs;
    },
  },
  'extract-images': {
    cta: 'Extract images',
    options(ctx) {
      const o = optHTML(ctx, `<label class="check"><input type="checkbox" id="tiny" checked> <span>Skip tiny images (under 32 px)</span></label>
        <div class="field"><label>Format</label>${seg('fmt', [['orig', 'Original'], ['png', 'Always PNG']], 'orig')}</div>
        <p class="note">“Original” keeps photos as the exact JPEG stored in the PDF — no quality lost. Each picture is saved once, even if it appears on several pages.</p>`);
      segBind(o); $('#tiny', o).onchange = () => ctx.inputs.length && IMPL['extract-images'].show(ctx);
    },
    async show(ctx) {
      const head = fileHeader(ctx); ctx.main.replaceChildren(head, h('<div class="loading" style="height:160px"><div class="spinner"></div></div>'));
      const { analyzePage } = await import('./pdftext.js'); const { exportImage } = await import('./pdfimage.js');
      const doc = await needPdf(ctx.inputs[0]); const tiny = $('#tiny', ctx.opts).checked; const seen = new Set(); const found = [];
      doc.getPages().forEach((pg, pi) => {
        let an; try { an = analyzePage(doc, pg, { pageIndex: pi }); } catch { return; }
        for (const r of an.images) {
          const key = r.kind === 'x' && r.ref?.tag ? r.ref.tag : r.id; if (seen.has(key)) continue; seen.add(key);
          if (tiny && (r.w < 32 || r.h < 32)) continue; found.push({ rec: r, page: pi });
        }
      });
      ctx.extract = { doc, found };
      const grid = h('<div class="thumbs"></div>');
      const info = h(`<p class="note">${found.length ? `${found.length} image${found.length > 1 ? 's' : ''} found.` : 'No images found in this PDF' + (tiny ? ' (tiny images are skipped).' : '.')}</p>`);
      ctx.main.replaceChildren(head, info, grid);
      let pj = null;
      for (const [i, it] of found.entries()) {
        const t = h(`<div class="thumb"><div class="ph" style="height:120px;display:grid;place-items:center;color:var(--muted)">…</div><div class="pn">Page ${it.page + 1} · ${it.rec.w}×${it.rec.h}</div></div>`); grid.appendChild(t);
        if (i < 80) (async () => {
          try { pj ||= await openPdfJs(ctx.inputs[0].bytes); const r = await exportImage(doc, it.rec, { pdfjsPage: await pj.getPage(it.page + 1), ordinal: it.rec.ord }); it.out = r; const url = URL.createObjectURL(new Blob([r.bytes], { type: r.type })); $('.ph', t).replaceWith(h(`<img src="${url}" style="max-height:120px;max-width:100%;object-fit:contain">`)); }
          catch { $('.ph', t).textContent = 'Can’t preview'; }
        })();
      }
      ctx.ready(found.length > 0);
    },
    async run(ctx) {
      const { exportImage } = await import('./pdfimage.js'); const { doc, found } = ctx.extract; const png = segVal(ctx.opts, 'fmt') === 'png';
      const pj = await openPdfJs(ctx.inputs[0].bytes); const outs = []; let failed = 0; const base = baseName(ctx.inputs[0].name);
      for (const [i, it] of found.entries()) {
        try {
          const r = (!png && it.out) ? it.out : await exportImage(doc, it.rec, { pdfjsPage: await pj.getPage(it.page + 1), ordinal: it.rec.ord, png });
          outs.push({ name: safeName(`${base}-page${it.page + 1}-image${i + 1}.${r.ext}`), bytes: r.bytes, type: r.type });
        } catch { failed++; }
        ctx.progress((i + 1) / found.length);
      }
      if (!outs.length) throw new Error('None of the images could be read');
      if (failed) outs.summary = `${failed} image${failed > 1 ? 's' : ''} couldn't be read and ${failed > 1 ? 'were' : 'was'} skipped.`;
      return outs;
    },
  },
  merge: {
    cta: 'Merge PDFs', dropText: 'Drop the PDFs you want to combine',
    options(ctx) { optHTML(ctx, `<div class="field"><label>Output name</label><input type="text" id="nm" value="merged.pdf"></div><p class="note">Drag files to change the order. Bookmarks and form fields from each file are kept where possible.</p>`); },
    async show(ctx) {
      const list = h('<div class="file-list"></div>');
      let drag = null;
      const draw = () => {
        list.replaceChildren();
        ctx.inputs.forEach((f, i) => {
          const it = h(`<div class="file-item" draggable="true"><span class="grip">⋮⋮</span><span class="note">${i + 1}</span><div class="meta"><b>${esc(f.name)}</b><span>${fmtSize(f.bytes.length)}</span></div><button class="btn small ghost" title="Remove">✕</button></div>`);
          $('button', it).onclick = () => { ctx.inputs.splice(i, 1); draw(); };
          it.ondragstart = () => { drag = i; it.classList.add('dragging'); };
          it.ondragend = () => it.classList.remove('dragging');
          it.ondragover = e => e.preventDefault();
          it.ondrop = e => { e.preventDefault(); if (drag == null || drag === i) return; const [m] = ctx.inputs.splice(drag, 1); ctx.inputs.splice(i, 0, m); drag = null; draw(); };
          list.appendChild(it);
        });
        ctx.ready(ctx.inputs.length >= 2);
      };
      draw();
      const more = sourceBar(x => { ctx.inputs.push(...x); draw(); }, { multiple: true, label: 'more' });
      more.style.marginTop = '12px';
      ctx.main.replaceChildren(list, more, h('<p class="note" style="margin-top:10px">Add at least two PDFs.</p>'));
    },
    async run(ctx) {
      const outDoc = await PDFDocument.create();
      for (let i = 0; i < ctx.inputs.length; i++) {
        const src = await needPdf(ctx.inputs[i]);
        const pages = await outDoc.copyPages(src, src.getPageIndices()); pages.forEach(p => outDoc.addPage(p));
        ctx.progress((i + 1) / ctx.inputs.length);
      }
      let nm = val(ctx, '#nm') || 'merged.pdf'; if (!/\.pdf$/i.test(nm)) nm += '.pdf';
      return [pdfOut(nm, await outDoc.save({ useObjectStreams: true }))];
    },
  },

  split: {
    cta: 'Split PDF',
    options(ctx) {
      const o = optHTML(ctx, `<div class="field"><label>Split mode</label>${seg('mode', [['ranges', 'Custom ranges'], ['every', 'Every N pages'], ['all', 'Every page']], 'ranges')}</div>
        <div class="field" id="rf"><label>Page ranges</label><input type="text" id="ranges" placeholder="e.g. 1-3, 4-6, 7-"><span class="note">Each range becomes its own PDF.</span></div>
        <div class="field" id="nf" hidden><label>Pages per file</label><input type="number" id="n" min="1" value="2"></div>`);
      segBind(o);
      $('#mode', o).addEventListener('change', () => { const m = segVal(o, 'mode'); $('#rf', o).hidden = m !== 'ranges'; $('#nf', o).hidden = m !== 'every'; });
    },
    async show(ctx) {
      await showPagesSelectable(ctx, { hint: 'Tip: select pages here to fill in the ranges automatically.' });
      ctx.onSel = s => { const a = [...s].sort((x, y) => x - y); $('#ranges', ctx.opts).value = a.join(', '); };
      $('#ranges', ctx.opts).value ||= `1-${Math.ceil(ctx.pageCount / 2)}, ${Math.ceil(ctx.pageCount / 2) + 1}-${ctx.pageCount}`;
      if (ctx.pageCount < 2) $('#ranges', ctx.opts).value = '1';
      ctx.ready();
    },
    async run(ctx) {
      const src = await needPdf(ctx.inputs[0]); const n = src.getPageCount(); const mode = segVal(ctx.opts, 'mode');
      let groups = [];
      if (mode === 'ranges') groups = parseRanges(val(ctx, '#ranges'), n).map(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i - 1));
      else { const k = mode === 'all' ? 1 : Math.max(1, +val(ctx, '#n')); for (let i = 0; i < n; i += k) groups.push(Array.from({ length: Math.min(k, n - i) }, (_, j) => i + j)); }
      const outs = []; const bn = baseName(ctx.inputs[0].name);
      for (let gi = 0; gi < groups.length; gi++) {
        const d = await PDFDocument.create(); (await d.copyPages(src, groups[gi])).forEach(p => d.addPage(p));
        const g = groups[gi]; const lbl = g.length === 1 ? `page ${g[0] + 1}` : `pages ${g[0] + 1}-${g[g.length - 1] + 1}`;
        outs.push(pdfOut(`${bn} (${lbl}).pdf`, await d.save())); ctx.progress((gi + 1) / groups.length);
      }
      return outs;
    },
  },

  extract: {
    cta: 'Extract pages',
    options(ctx) { optHTML(ctx, `<label class="check"><input type="checkbox" id="sep"> Save each selected page as a separate PDF</label><p class="note">Click pages on the left to select them.</p>`); },
    async show(ctx) { await showPagesSelectable(ctx, { hint: 'Select the pages you want to keep in the new file.' }); ctx.onSel = s => ctx.ready(s.size > 0); ctx.ready(false); },
    async run(ctx) {
      const src = await needPdf(ctx.inputs[0]); const idx = [...ctx.grid._sel].sort((a, b) => a - b).map(i => i - 1); const bn = baseName(ctx.inputs[0].name);
      if ($('#sep', ctx.opts).checked) {
        const outs = []; for (const i of idx) { const d = await PDFDocument.create(); d.addPage((await d.copyPages(src, [i]))[0]); outs.push(pdfOut(`${bn} (page ${i + 1}).pdf`, await d.save())); } return outs;
      }
      const d = await PDFDocument.create(); (await d.copyPages(src, idx)).forEach(p => d.addPage(p));
      return [pdfOut(`${bn} (extracted).pdf`, await d.save())];
    },
  },

  'delete-pages': {
    cta: 'Delete selected pages',
    options(ctx) { optHTML(ctx, `<p class="note">Click the pages you want to remove, then press the button.</p>`); },
    async show(ctx) { await showPagesSelectable(ctx, { hint: 'Select pages to delete.' }); ctx.onSel = s => ctx.ready(s.size > 0 && s.size < ctx.pageCount); ctx.ready(false); },
    async run(ctx) {
      const d = await needPdf(ctx.inputs[0]); rebuildPageTree(d, d.getPages().filter((_, i) => !ctx.grid._sel.has(i + 1)));
      return [pdfOut(`${baseName(ctx.inputs[0].name)} (pages removed).pdf`, await d.save({ useObjectStreams: true }))];
    },
  },

  rotate: {
    cta: 'Rotate pages',
    options(ctx) { const o = optHTML(ctx, `<div class="field"><label>Rotation</label>${seg('ang', [['90', '↻ 90° right'], ['180', '180°'], ['270', '↺ 90° left']], '90')}</div><p class="note">Applies to the selected pages, or to every page if none are selected.</p>`); segBind(o); },
    async show(ctx) { await showPagesSelectable(ctx, { hint: 'Select pages to rotate (or leave empty for all).' }); ctx.ready(); },
    async run(ctx) {
      const d = await needPdf(ctx.inputs[0]); const a = +segVal(ctx.opts, 'ang'); const sel = ctx.grid._sel;
      d.getPages().forEach((p, i) => { if (!sel.size || sel.has(i + 1)) p.setRotation(degrees((p.getRotation().angle + a) % 360)); });
      return [pdfOut(`${baseName(ctx.inputs[0].name)} (rotated).pdf`, await d.save({ useObjectStreams: true }))];
    },
  },

  compress: {
    cta: 'Compress PDF',
    options(ctx) {
      const o = optHTML(ctx, `<div class="field"><label>Compression level</label>
        <label class="check"><input type="radio" name="lv" value="light"> <span><b>Light</b> — clean up structure only, no quality loss</span></label>
        <label class="check"><input type="radio" name="lv" value="recommended" checked> <span><b>Recommended</b> — optimise images (≈150 dpi), text stays sharp</span></label>
        <label class="check"><input type="radio" name="lv" value="strong"> <span><b>Strong</b> — smaller images (≈100 dpi), text stays sharp</span></label>
        <label class="check"><input type="radio" name="lv" value="extreme"> <span><b>Extreme</b> — flatten every page to an image. Smallest, but text is no longer selectable</span></label></div>`);
    },
    async show(ctx) { ctx.main.replaceChildren(fileHeader(ctx, ` · ${ctx.inputs[0].pages || '?'} pages`)); ctx.ready(); },
    async run(ctx) {
      const f = ctx.inputs[0]; const lv = $('input[name=lv]:checked', ctx.opts).value; let bytes;
      if (lv === 'extreme') bytes = await rasterize(f.bytes, 96, 0.5, ctx.progress);
      else {
        const d = await needPdf(f);
        if (lv !== 'light') await recompressImages(d, lv === 'strong' ? { maxDim: 1100, q: 0.55 } : { maxDim: 1700, q: 0.72 }, ctx.progress);
        d.setProducer(BRAND); bytes = await d.save({ useObjectStreams: true });
      }
      const before = f.bytes.length, after = bytes.length;
      if (after >= before) { toast('This PDF is already well optimised — the original is smaller, so it was kept'); bytes = f.bytes; }
      else toast(`Reduced by ${Math.round((1 - after / before) * 100)}%: ${fmtSize(before)} → ${fmtSize(after)}`);
      return [pdfOut(`${baseName(f.name)} (compressed).pdf`, bytes)];
    },
  },

  'pdf-to-word': {
    cta: 'Convert to Word',
    options(ctx) { const o = optHTML(ctx, `<div class="field"><label>Conversion mode</label>${seg('mode', [['text', 'Editable text'], ['image', 'Exact layout']], 'text')}</div><p class="note"><b>Editable text</b> rebuilds paragraphs, headings and font sizes so you can edit in Word. <b>Exact layout</b> places each page as a picture — looks identical but isn't editable. Scanned PDFs have no text layer, so use Exact layout for them.</p>`); segBind(o); },
    async show(ctx) { ctx.main.replaceChildren(fileHeader(ctx)); ctx.ready(); },
    async run(ctx) {
      const f = ctx.inputs[0]; const pdf = await openPdfJs(f.bytes); const mode = segVal(ctx.opts, 'mode');
      const D = window.docx; const sections = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n); const vp = page.getViewport({ scale: 1 });
        const pw = Math.round(vp.width * 20), ph = Math.round(vp.height * 20); // twips
        let children = [];
        if (mode === 'image') {
          const c = await renderPageToCanvas(pdf, n, { scale: 2 });
          const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88));
          children = [new D.Paragraph({ children: [new D.ImageRun({ type: 'jpg', data: new Uint8Array(await blob.arrayBuffer()), transformation: { width: vp.width * 96 / 72, height: vp.height * 96 / 72 } })] })];
          sections.push({ properties: { page: { size: { width: pw, height: ph }, margin: { top: 0, bottom: 0, left: 0, right: 0, header: 0, footer: 0 } } }, children });
        } else {
          const paras = await pageParagraphs(page, vp);
          children = paras.map(p => new D.Paragraph({
            spacing: { after: p.after, line: 264 }, alignment: p.center ? D.AlignmentType.CENTER : undefined, indent: p.indent ? { left: Math.round(p.indent * 20) } : undefined,
            children: p.runs.map(r => new D.TextRun({ text: r.text, size: Math.max(12, Math.round(r.size * 2)), bold: r.bold, italics: r.italic, font: r.font })),
          }));
          if (!children.length) children = [new D.Paragraph({ children: [new D.TextRun({ text: '[No text found on this page — it may be a scanned image. Try "Exact layout" mode.]', italics: true, color: '888888' })] })];
          sections.push({ properties: { page: { size: { width: pw, height: ph }, margin: { top: 720, bottom: 720, left: 720, right: 720 } } }, children });
        }
        ctx.progress(n / pdf.numPages);
      }
      const docx = new D.Document({ creator: BRAND, sections });
      const blob = await D.Packer.toBlob(docx); pdf.destroy();
      return [{ name: safeName(baseName(f.name)) + '.docx', bytes: new Uint8Array(await blob.arrayBuffer()), type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }];
    },
  },

  'pdf-to-jpg': imageExport('jpg'), 'pdf-to-png': imageExport('png'),

  'pdf-to-text': {
    cta: 'Extract text',
    options(ctx) { optHTML(ctx, `<label class="check"><input type="checkbox" id="pm" checked> Add page markers</label>`); },
    async show(ctx) { ctx.main.replaceChildren(fileHeader(ctx)); ctx.ready(); },
    async run(ctx) {
      const f = ctx.inputs[0]; const pdf = await openPdfJs(f.bytes); let out = '';
      for (let n = 1; n <= pdf.numPages; n++) {
        const page = await pdf.getPage(n); const paras = await pageParagraphs(page, page.getViewport({ scale: 1 }));
        if ($('#pm', ctx.opts).checked) out += `\n===== Page ${n} =====\n\n`;
        out += paras.map(p => p.runs.map(r => r.text).join('')).join('\n\n') + '\n';
        ctx.progress(n / pdf.numPages);
      }
      const prev = h(`<textarea style="width:100%;height:340px;margin-top:14px;padding:12px;border:1px solid var(--line);border-radius:8px;font-family:ui-monospace,monospace;font-size:12.5px"></textarea>`); prev.value = out.trim();
      ctx.main.querySelector('textarea')?.remove(); ctx.main.appendChild(prev);
      return [{ name: safeName(baseName(f.name)) + '.txt', bytes: new TextEncoder().encode(out.trim()), type: 'text/plain' }];
    },
  },

  'jpg-to-pdf': {
    cta: 'Create PDF', accept: 'image', dropText: 'Drop images here (JPG, PNG, WEBP…)',
    options(ctx) {
      const o = optHTML(ctx, `<div class="field"><label>Page size</label>${seg('size', [['fit', 'Fit image'], ['a4', 'A4'], ['letter', 'Letter']], 'a4')}</div>
        <div class="field"><label>Orientation</label>${seg('ori', [['auto', 'Auto'], ['p', 'Portrait'], ['l', 'Landscape']], 'auto')}</div>
        <div class="field"><label>Margin</label>${seg('mg', [['0', 'None'], ['20', 'Small'], ['40', 'Large']], '20')}</div>
        <div class="field"><label>Output name</label><input type="text" id="nm" value="images.pdf"></div>`); segBind(o);
    },
    async show(ctx) {
      const list = h('<div class="thumbs"></div>'); let drag = null;
      const draw = () => {
        list.replaceChildren();
        ctx.inputs.forEach((f, i) => {
          f.url ||= URL.createObjectURL(new Blob([f.bytes]));
          const t = h(`<div class="thumb" draggable="true"><img src="${f.url}" style="max-height:150px"><div class="pn">${i + 1}. ${esc(f.name)}</div><button class="btn small ghost" style="position:absolute;top:4px;right:4px;background:#fff">✕</button></div>`);
          $('button', t).onclick = e => { e.stopPropagation(); ctx.inputs.splice(i, 1); draw(); };
          t.ondragstart = () => drag = i; t.ondragover = e => e.preventDefault();
          t.ondrop = e => { e.preventDefault(); if (drag == null) return; const [m] = ctx.inputs.splice(drag, 1); ctx.inputs.splice(i, 0, m); drag = null; draw(); };
          list.appendChild(t);
        });
        ctx.ready(ctx.inputs.length > 0);
      };
      draw();
      const more = sourceBar(x => { ctx.inputs.push(...x); draw(); }, { multiple: true, accept: 'image', label: 'more images' }); more.style.marginTop = '14px';
      ctx.main.replaceChildren(h('<p class="note">Drag to reorder.</p>'), list, more);
    },
    async run(ctx) {
      const d = await PDFDocument.create(); const o = ctx.opts;
      const size = segVal(o, 'size'), ori = segVal(o, 'ori'), mg = +segVal(o, 'mg');
      for (let i = 0; i < ctx.inputs.length; i++) {
        const f = ctx.inputs[i]; const { bytes, jpg } = await normalizeImage(f.bytes);
        const img = jpg ? await d.embedJpg(bytes) : await d.embedPng(bytes);
        let pw, ph;
        if (size === 'fit') { pw = img.width * 0.75 + mg * 2; ph = img.height * 0.75 + mg * 2; }
        else { [pw, ph] = size === 'a4' ? [595.28, 841.89] : [612, 792]; const land = ori === 'l' || (ori === 'auto' && img.width > img.height); if (land) [pw, ph] = [ph, pw]; }
        const page = d.addPage([pw, ph]);
        const s = Math.min((pw - 2 * mg) / img.width, (ph - 2 * mg) / img.height);
        const w = img.width * s, hh = img.height * s;
        page.drawImage(img, { x: (pw - w) / 2, y: (ph - hh) / 2, width: w, height: hh });
        ctx.progress((i + 1) / ctx.inputs.length);
      }
      let nm = val(ctx, '#nm') || 'images.pdf'; if (!/\.pdf$/i.test(nm)) nm += '.pdf';
      return [pdfOut(nm, await d.save())];
    },
  },

  'word-to-pdf': {
    cta: 'Convert to PDF', accept: 'word', dropText: 'Drop a .docx or .txt file',
    options(ctx) { const o = optHTML(ctx, `<div class="field"><label>Page size</label>${seg('size', [['a4', 'A4'], ['letter', 'Letter']], 'a4')}</div><div class="field"><label>Body font</label>${seg('font', [['Times', 'Serif'], ['Helvetica', 'Sans'], ['Courier', 'Mono']], 'Times')}</div><p class="note">Keeps headings, paragraphs, bold/italic, lists, simple tables and images. Complex Word layouts (columns, text boxes) are simplified.</p>`); segBind(o); },
    async show(ctx) { const f = ctx.inputs[0]; ctx.main.replaceChildren(h(`<div class="file-item"><div class="meta"><b>${esc(f.name)}</b><span>${fmtSize(f.bytes.length)}</span></div></div>`)); ctx.ready(); },
    async run(ctx) {
      const f = ctx.inputs[0]; let html;
      if (/\.docx$/i.test(f.name)) html = (await mammoth.convertToHtml({ arrayBuffer: f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength) })).value;
      else html = new TextDecoder().decode(f.bytes).split(/\r?\n\r?\n/).map(p => `<p>${esc(p).replace(/\r?\n/g, '<br>')}</p>`).join('');
      const bytes = await htmlToPdf(html, { size: segVal(ctx.opts, 'size'), family: segVal(ctx.opts, 'font'), title: baseName(f.name), progress: ctx.progress });
      return [pdfOut(baseName(f.name) + '.pdf', bytes)];
    },
  },

  watermark: {
    cta: 'Add watermark',
    options(ctx) {
      const o = optHTML(ctx, `<div class="field"><label>Text</label><input type="text" id="tx" value="CONFIDENTIAL"></div>
        <div class="row"><div class="field"><label>Size</label><input type="number" id="sz" value="60" min="8" max="300"></div><div class="field"><label>Colour</label><input type="color" id="cl" value="#D9363E" style="height:36px;width:100%"></div></div>
        <div class="field"><label>Opacity <span id="opv">25%</span></label><input type="range" id="op" min="0.05" max="1" step="0.05" value="0.25"></div>
        <div class="field"><label>Layout</label>${seg('lay', [['diag', 'Diagonal'], ['center', 'Centered'], ['tile', 'Tiled']], 'diag')}</div>
        <div class="field"><label>Pages</label><input type="text" id="pg" placeholder="All pages (or e.g. 1-3, 5)"></div>
        <label class="check"><input type="checkbox" id="bold" checked> Bold</label>`); segBind(o);
      $('#op', o).oninput = e => $('#opv', o).textContent = Math.round(e.target.value * 100) + '%';
    },
    async show(ctx) { ctx.main.replaceChildren(fileHeader(ctx), h('<div id="pv" class="thumbs"></div>')); const g = await thumbGrid(ctx.inputs[0].bytes, { selectable: false }); $('#pv', ctx.main).replaceWith(g); ctx.ready(); },
    async run(ctx) {
      const d = await needPdf(ctx.inputs[0]); const o = ctx.opts;
      const font = await d.embedFont($('#bold', o).checked ? StandardFonts.HelveticaBold : StandardFonts.Helvetica);
      const text = winAnsiSafe(font, val(ctx, '#tx') || 'WATERMARK'); const size = +val(ctx, '#sz'); const color = hexToRgb(val(ctx, '#cl')); const opacity = +val(ctx, '#op'); const lay = segVal(o, 'lay');
      const pages = d.getPages(); const pick = val(ctx, '#pg').trim() ? new Set(parseRanges(val(ctx, '#pg'), pages.length).flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i))) : null;
      const tw = font.widthOfTextAtSize(text, size), th = font.heightAtSize(size);
      pages.forEach((p, i) => {
        if (pick && !pick.has(i + 1)) return;
        const { x: bx, y: by, width: W, height: H } = p.getCropBox(); const pr = p.getRotation().angle;
        const stamp = (cx, cy, ang) => {
          // ang is the on-screen angle; compensate for the page's own rotation
          const a = (ang + pr) * Math.PI / 180; const total = ang + pr;
          const x = cx - (tw / 2) * Math.cos(a) + (th / 3) * Math.sin(a), y = cy - (tw / 2) * Math.sin(a) - (th / 3) * Math.cos(a);
          p.drawText(text, { x, y, size, font, color, opacity, rotate: degrees(total) });
        };
        const cx = bx + W / 2, cy = by + H / 2;
        if (lay === 'tile') { const sx = tw * 0.9 + 80, sy = size * 3.2; for (let y = by - sy; y < by + H + sy; y += sy) for (let x = bx - sx; x < bx + W + sx; x += sx) stamp(x + ((y / sy) % 2 ? sx / 2 : 0), y, 30); }
        else stamp(cx, cy, lay === 'diag' ? Math.atan2(pr % 180 ? W : H, pr % 180 ? H : W) * 180 / Math.PI : 0);
      });
      return [pdfOut(`${baseName(ctx.inputs[0].name)} (watermarked).pdf`, await d.save({ useObjectStreams: true }))];
    },
  },

  'page-numbers': {
    cta: 'Add page numbers',
    options(ctx) {
      const o = optHTML(ctx, `<div class="field"><label>Position</label><select id="pos"><option value="bc">Bottom center</option><option value="br">Bottom right</option><option value="bl">Bottom left</option><option value="tc">Top center</option><option value="tr">Top right</option><option value="tl">Top left</option></select></div>
        <div class="field"><label>Text</label><select id="fmtp"><option value="{n}">1</option><option value="Page {n}">Page 1</option><option value="Page {n} of {total}" selected>Page 1 of 10</option><option value="{n} / {total}">1 / 10</option><option value="custom">Custom header/footer…</option></select><input type="text" id="fmt" value="Page {n} of {total}" style="margin-top:6px"><span class="note">Use {n} for the page number and {total} for the page count.</span></div>
        <div class="row"><div class="field"><label>Start at</label><input type="number" id="st" value="1"></div><div class="field"><label>Size</label><input type="number" id="sz" value="10" min="5" max="72"></div><div class="field"><label>Margin</label><input type="number" id="mg" value="28" min="0" max="200"></div></div>
        <div class="row"><div class="field"><label>Colour</label><input type="color" id="cl" value="#333333" style="height:36px;width:100%"></div><div class="field"><label>Font</label><select id="fn"><option>Helvetica</option><option value="TimesRoman">Times</option><option>Courier</option></select></div></div>
        <label class="check"><input type="checkbox" id="skip"> Skip the first page (cover)</label>`);
      $('#fmtp', o).onchange = e => { if (e.target.value !== 'custom') $('#fmt', o).value = e.target.value; else $('#fmt', o).focus(); };
    },
    async show(ctx) { ctx.main.replaceChildren(fileHeader(ctx)); ctx.ready(); },
    async run(ctx) {
      const d = await needPdf(ctx.inputs[0]); const v = s => val(ctx, s);
      const font = await d.embedFont(StandardFonts[v('#fn')]); const size = +v('#sz'), mg = +v('#mg'), pos = v('#pos'), start = +v('#st'), color = hexToRgb(v('#cl'));
      const pages = d.getPages(); const skip = $('#skip', ctx.opts).checked; const total = pages.length - (skip ? 1 : 0);
      pages.forEach((p, i) => {
        if (skip && i === 0) return;
        const n = start + i - (skip ? 1 : 0);
        const text = winAnsiSafe(font, v('#fmt').replace(/\{n\}/g, n).replace(/\{total\}/g, total + start - 1));
        const { x: bx, y: by, width: W, height: H } = p.getCropBox(); const R = p.getRotation().angle;
        const [vw, vh] = R % 180 ? [H, W] : [W, H]; const tw = font.widthOfTextAtSize(text, size);
        // position in "view" space (top-left origin, as the reader sees the page)
        const vx = pos[1] === 'l' ? mg : pos[1] === 'r' ? vw - mg - tw : (vw - tw) / 2;
        const vy = pos[0] === 't' ? mg + size : vh - mg;
        const map = { 0: [bx + vx, by + H - vy], 90: [bx + vy, by + vx], 180: [bx + W - vx, by + vy], 270: [bx + W - vy, by + H - vx] }[R] || [bx + vx, by + H - vy];
        p.drawText(text, { x: map[0], y: map[1], size, font, color, rotate: degrees(R) });
      });
      return [pdfOut(`${baseName(ctx.inputs[0].name)} (numbered).pdf`, await d.save({ useObjectStreams: true }))];
    },
  },

  protect: {
    cta: 'Protect PDF',
    options(ctx) {
      optHTML(ctx, `<div class="field"><label>Password to open</label><input type="password" id="pw" autocomplete="new-password"></div><div class="field"><label>Repeat password</label><input type="password" id="pw2" autocomplete="new-password"></div>
        <div class="field"><label>Owner password (optional)</label><input type="password" id="ow" placeholder="Needed to change permissions"></div>
        <div class="field"><label>Allow</label><label class="check"><input type="checkbox" id="pp" checked> Printing</label><label class="check"><input type="checkbox" id="pc" checked> Copying text</label><label class="check"><input type="checkbox" id="pm"> Editing</label><label class="check"><input type="checkbox" id="pf" checked> Filling forms</label></div>
        <p class="note">Uses AES-256 encryption. If you forget the password, the file can't be recovered.</p>`);
    },
    async show(ctx) { ctx.main.replaceChildren(fileHeader(ctx)); ctx.ready(); },
    async run(ctx) {
      const pw = val(ctx, '#pw'); if (!pw) throw new Error('Enter a password'); if (pw !== val(ctx, '#pw2')) throw new Error('The passwords don’t match');
      const d = await needPdf(ctx.inputs[0]); const c = id => $(id, ctx.opts).checked;
      d.encrypt({ userPassword: pw, ownerPassword: val(ctx, '#ow') || pw + '#owner', permissions: { printing: c('#pp') ? 'highResolution' : undefined, copying: c('#pc'), modifying: c('#pm'), annotating: c('#pm'), fillingForms: c('#pf'), contentAccessibility: true, documentAssembly: c('#pm') } });
      return [pdfOut(`${baseName(ctx.inputs[0].name)} (protected).pdf`, await d.save())];
    },
  },

  unlock: {
    cta: 'Unlock PDF',
    options(ctx) { optHTML(ctx, `<div class="field"><label>Current password</label><input type="password" id="pw"></div><p class="note">Only for files you have the password for. The result has no password.</p>`); },
    async show(ctx) { ctx.main.replaceChildren(fileHeader(ctx)); ctx.ready(); },
    async run(ctx) {
      let d; try { d = await loadPdfLib(ctx.inputs[0].bytes, val(ctx, '#pw') ?? ''); } catch (e) { throw new Error('Wrong password, or this file uses an unsupported encryption'); }
      return [pdfOut(`${baseName(ctx.inputs[0].name)} (unlocked).pdf`, await d.save({ useObjectStreams: true }))];
    },
  },

  flatten: {
    cta: 'Flatten PDF',
    options(ctx) { optHTML(ctx, `<p class="note">Turns fillable form fields into regular page content so they can't be changed. Run this after filling a form.</p>`); },
    async show(ctx) { ctx.main.replaceChildren(fileHeader(ctx)); ctx.ready(); },
    async run(ctx) {
      const d = await needPdf(ctx.inputs[0]); const form = d.getForm(); const n = form.getFields().length;
      if (!n) toast('No form fields found — the file is unchanged'); else form.flatten();
      return [pdfOut(`${baseName(ctx.inputs[0].name)} (flattened).pdf`, await d.save({ useObjectStreams: true }))];
    },
  },

  metadata: {
    cta: 'Save properties',
    options(ctx) { optHTML(ctx, `<p class="note">Load a PDF to edit its properties.</p>`); },
    async show(ctx) {
      const d = await needPdf(ctx.inputs[0]);
      const fields = [['Title', d.getTitle()], ['Author', d.getAuthor()], ['Subject', d.getSubject()], ['Keywords', d.getKeywords()], ['Creator', d.getCreator()], ['Producer', d.getProducer()]];
      optHTML(ctx, fields.map(([k, v]) => `<div class="field"><label>${k}</label><input type="text" data-k="${k}" value="${esc(v || '')}"></div>`).join(''));
      ctx.main.replaceChildren(fileHeader(ctx, ` · created ${d.getCreationDate()?.toLocaleDateString() || 'unknown'}`)); ctx.ready();
    },
    async run(ctx) {
      const d = await needPdf(ctx.inputs[0]); const g = k => $(`[data-k=${k}]`, ctx.opts).value;
      d.setTitle(g('Title'), { showInWindowTitleBar: true }); d.setAuthor(g('Author')); d.setSubject(g('Subject')); d.setKeywords(g('Keywords').split(/\s*,\s*/).filter(Boolean)); d.setCreator(g('Creator')); d.setProducer(g('Producer')); d.setModificationDate(new Date());
      return [pdfOut(ctx.inputs[0].name, await d.save({ useObjectStreams: true }))];
    },
  },
};

function imageExport(fmt) {
  return {
    cta: `Convert to ${fmt.toUpperCase()}`,
    options(ctx) { const o = optHTML(ctx, `<div class="field"><label>Resolution</label>${seg('dpi', [['72', '72 dpi'], ['150', '150 dpi'], ['300', '300 dpi']], '150')}</div>${fmt === 'jpg' ? `<div class="field"><label>Quality <span id="qv">85%</span></label><input type="range" id="q" min="0.4" max="1" step="0.05" value="0.85"></div>` : ''}<p class="note">Select pages on the left to convert only those; otherwise all pages are converted.</p>`); segBind(o); const q = $('#q', o); if (q) q.oninput = () => $('#qv', o).textContent = Math.round(q.value * 100) + '%'; },
    async show(ctx) { await showPagesSelectable(ctx, { hint: 'Optional: select specific pages.' }); ctx.ready(); },
    async run(ctx) {
      const pdf = ctx.grid._pdf; const dpi = +segVal(ctx.opts, 'dpi'); const q = +(val(ctx, '#q') || 0.85);
      const pages = ctx.grid._sel.size ? [...ctx.grid._sel].sort((a, b) => a - b) : Array.from({ length: pdf.numPages }, (_, i) => i + 1);
      const outs = []; const bn = safeName(baseName(ctx.inputs[0].name));
      for (let k = 0; k < pages.length; k++) {
        const c = await renderPageToCanvas(pdf, pages[k], { scale: dpi / 72 });
        const blob = await new Promise(r => c.toBlob(r, fmt === 'jpg' ? 'image/jpeg' : 'image/png', q));
        outs.push({ name: `${bn} - page ${pages[k]}.${fmt}`, bytes: new Uint8Array(await blob.arrayBuffer()), type: blob.type });
        c.width = c.height = 0; ctx.progress((k + 1) / pages.length);
      }
      return outs;
    },
  };
}

/* ---------- text reconstruction for Word / text export ---------- */
async function pageParagraphs(page, vp) {
  const tc = await page.getTextContent();
  const items = tc.items.filter(i => i.str !== undefined).map(i => {
    const t = pdfjsLib.Util.transform(vp.transform, i.transform);
    const size = Math.hypot(t[2], t[3]); const fam = (tc.styles[i.fontName]?.fontFamily || '').toLowerCase();
    return { str: i.str, x: t[4], y: t[5], w: i.width, size, eol: i.hasEOL, fontName: i.fontName, fam };
  }).filter(i => i.str.length || i.eol);
  // font names for bold/italic come from commonObjs once rendered; fall back to heuristics
  const realName = fn => { try { return page.commonObjs.has(fn) ? page.commonObjs.get(fn).name || '' : ''; } catch { return ''; } };
  try { await page.render({ canvasContext: document.createElement('canvas').getContext('2d'), viewport: page.getViewport({ scale: 0.05 }) }).promise; } catch { }
  // group into lines
  const lines = [];
  for (const it of items) {
    if (!it.str.trim() && !it.eol) { const l = lines[lines.length - 1]; if (l) l.items.push(it); continue; }
    let l = lines.find(l => Math.abs(l.y - it.y) < Math.max(2, it.size * 0.35));
    if (!l) { l = { y: it.y, items: [], size: 0 }; lines.push(l); }
    l.items.push(it); l.size = Math.max(l.size, it.size);
  }
  lines.sort((a, b) => a.y - b.y);
  lines.forEach(l => { l.items.sort((a, b) => a.x - b.x); l.x = l.items.find(i => i.str.trim())?.x ?? 0; l.end = Math.max(...l.items.map(i => i.x + i.w)); });
  const sizes = lines.map(l => l.size).sort((a, b) => a - b); const body = sizes[Math.floor(sizes.length / 2)] || 11;
  const minX = Math.min(...lines.map(l => l.x));
  // group lines into paragraphs
  const paras = []; let cur = null, prev = null;
  for (const l of lines) {
    const gap = prev ? l.y - prev.y : 0;
    const newPara = !cur || gap > Math.max(l.size, prev.size) * 1.65 || Math.abs(l.size - prev.size) > 1.2 || (l.x - minX > 20 && Math.abs(l.x - prev.x) > 10);
    if (newPara) { if (cur) cur.after = Math.min(480, Math.max(80, Math.round((gap - prev.size * 1.2) * 20))); cur = { lines: [], size: l.size, x: l.x }; paras.push(cur); }
    cur.lines.push(l); prev = l;
  }
  const W = vp.width;
  return paras.map(p => {
    const runs = [];
    p.lines.forEach((l, li) => {
      let lastEnd = null;
      l.items.forEach(it => {
        let s = it.str; if (lastEnd != null && it.x - lastEnd > it.size * 0.2 && !/\s$/.test(runs[runs.length - 1]?.text || '') && !/^\s/.test(s)) s = ' ' + s;
        lastEnd = it.x + it.w;
        const rn = realName(it.fontName).toLowerCase() + ' ' + it.fam;
        const run = { text: s, size: it.size, bold: /bold|black|heavy|semibold/.test(rn) || p.size > body * 1.3, italic: /italic|oblique/.test(rn), font: /courier|mono/.test(rn) ? 'Courier New' : /times|serif|georgia|garamond|roman/.test(rn) && !/sans/.test(rn) ? 'Times New Roman' : 'Arial' };
        const last = runs[runs.length - 1];
        if (last && last.bold === run.bold && last.italic === run.italic && Math.abs(last.size - run.size) < 0.5 && last.font === run.font) last.text += run.text; else runs.push(run);
      });
      if (li < p.lines.length - 1 && runs.length && !/[\s-]$/.test(runs[runs.length - 1].text)) runs[runs.length - 1].text += ' ';
    });
    const l0 = p.lines[0]; const mid = (l0.x + l0.end) / 2;
    const center = p.lines.length <= 3 && Math.abs(mid - W / 2) < W * 0.04 && l0.x - minX > 30;
    return { runs, after: p.after ?? 120, center, indent: center ? 0 : Math.max(0, p.x - minX - 2) > 8 ? p.x - minX : 0 };
  }).filter(p => p.runs.some(r => r.text.trim()));
}

/* ---------- compression ---------- */
async function inflate(bytes) {
  const ds = new DecompressionStream('deflate'); const w = ds.writable.getWriter(); w.write(bytes); w.close();
  return new Uint8Array(await new Response(ds.readable).arrayBuffer());
}
function unpredict(data, colors, bpc, columns) {
  const bpp = Math.max(1, (colors * bpc) >> 3), rowLen = (colors * bpc * columns + 7) >> 3; const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen); let prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const ft = data[r * (rowLen + 1)]; const line = data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1)); const o = out.subarray(r * rowLen, (r + 1) * rowLen);
    for (let i = 0; i < rowLen; i++) {
      const a = i >= bpp ? o[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0; let v = line[i];
      if (ft === 1) v += a; else if (ft === 2) v += b; else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      o[i] = v & 255;
    }
    prev = o;
  }
  return out;
}
async function recompressImages(doc, { maxDim, q }, progress) {
  const ctx = doc.context; const entries = ctx.enumerateIndirectObjects(); let done = 0;
  const imgs = entries.filter(([, o]) => o instanceof PDFRawStream && o.dict.get(PDFName.of('Subtype')) === PDFName.of('Image'));
  for (const [ref, obj] of imgs) {
    done++; progress?.(done / imgs.length);
    try {
      const dict = obj.dict; const num = k => { const v = dict.lookup(PDFName.of(k)); return v instanceof PDFNumber ? v.asNumber() : undefined; };
      const W = num('Width'), H = num('Height'), bpc = num('BitsPerComponent');
      if (!W || !H || W * H < 40000) continue;
      if (dict.get(PDFName.of('ImageMask')) || dict.get(PDFName.of('Mask')) instanceof PDFArray) continue;
      let filter = dict.lookup(PDFName.of('Filter')); if (filter instanceof PDFArray) { if (filter.size() !== 1) continue; filter = filter.lookup(0); }
      const fname = filter?.toString();
      let cs = dict.lookup(PDFName.of('ColorSpace')); let comps = 0;
      if (cs === PDFName.of('DeviceRGB')) comps = 3; else if (cs === PDFName.of('DeviceGray')) comps = 1;
      else if (cs instanceof PDFArray && cs.lookup(0) === PDFName.of('ICCBased')) { const n = cs.lookup(1)?.dict?.lookup(PDFName.of('N')); comps = n instanceof PDFNumber ? n.asNumber() : 0; if (comps !== 1 && comps !== 3) continue; }
      else continue;
      let canvas;
      const scale = Math.min(1, maxDim / Math.max(W, H));
      const tw = Math.max(1, Math.round(W * scale)), th = Math.max(1, Math.round(H * scale));
      if (fname === '/DCTDecode') {
        if (dict.get(PDFName.of('Decode'))) continue;
        const bmp = await createImageBitmap(new Blob([obj.contents], { type: 'image/jpeg' }));
        canvas = new OffscreenCanvas(tw, th); canvas.getContext('2d').drawImage(bmp, 0, 0, tw, th); bmp.close();
      } else if (fname === '/FlateDecode') {
        if (bpc !== 8) continue;
        let raw = await inflate(obj.contents);
        const parms = dict.lookup(PDFName.of('DecodeParms'));
        if (parms instanceof PDFDict) { const pr = parms.lookup(PDFName.of('Predictor')); const p = pr instanceof PDFNumber ? pr.asNumber() : 1; if (p >= 10) raw = unpredict(raw, comps, 8, W); else if (p !== 1) continue; }
        if (raw.length < W * H * comps) continue;
        const rgba = new Uint8ClampedArray(W * H * 4);
        for (let i = 0, j = 0; i < W * H; i++, j += comps) { if (comps === 3) { rgba[i * 4] = raw[j]; rgba[i * 4 + 1] = raw[j + 1]; rgba[i * 4 + 2] = raw[j + 2]; } else rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = raw[j]; rgba[i * 4 + 3] = 255; }
        const full = new OffscreenCanvas(W, H); full.getContext('2d').putImageData(new ImageData(rgba, W, H), 0, 0);
        canvas = new OffscreenCanvas(tw, th); const c2 = canvas.getContext('2d'); c2.imageSmoothingQuality = 'high'; c2.drawImage(full, 0, 0, tw, th);
      } else continue;
      const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: q });
      const jpg = new Uint8Array(await blob.arrayBuffer());
      if (jpg.length >= obj.contents.length * 0.9) continue;
      const nd = { Type: 'XObject', Subtype: 'Image', Width: tw, Height: th, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'DCTDecode' };
      const sm = dict.get(PDFName.of('SMask')); if (sm) nd.SMask = sm;
      const inter = dict.get(PDFName.of('Interpolate')); if (inter) nd.Interpolate = inter;
      ctx.assign(ref, ctx.stream(jpg, nd));
    } catch (e) { console.warn('image skip', e); }
  }
}
async function rasterize(bytes, dpi, q, progress) {
  const pdf = await openPdfJs(bytes); const d = await PDFDocument.create();
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n); const vp = page.getViewport({ scale: 1 });
    const c = await renderPageToCanvas(pdf, n, { scale: dpi / 72 });
    const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', q));
    const img = await d.embedJpg(new Uint8Array(await blob.arrayBuffer()));
    d.addPage([vp.width, vp.height]).drawImage(img, { x: 0, y: 0, width: vp.width, height: vp.height });
    progress?.(n / pdf.numPages);
  }
  pdf.destroy(); return d.save({ useObjectStreams: true });
}
async function normalizeImage(bytes) {
  const isJpg = bytes[0] === 0xFF && bytes[1] === 0xD8, isPng = bytes[0] === 0x89 && bytes[1] === 0x50;
  if (isJpg) return { bytes, jpg: true };
  if (isPng) return { bytes, jpg: false };
  const bmp = await createImageBitmap(new Blob([bytes]));
  const c = new OffscreenCanvas(bmp.width, bmp.height); c.getContext('2d').drawImage(bmp, 0, 0);
  return { bytes: new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()), jpg: false };
}

/* ---------- simple HTML -> PDF layout (for Word/TXT conversion) ---------- */
async function htmlToPdf(html, { size, family, title, progress }) {
  const d = await PDFDocument.create(); d.setTitle(title);
  const [PW, PH] = size === 'letter' ? [612, 792] : [595.28, 841.89]; const M = 64, CW = PW - 2 * M;
  const std = { Times: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'], Helvetica: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'], Courier: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'] };
  const fonts = {}; const font = async (b, i, fam = family) => { const k = std[fam][(b ? 1 : 0) + (i ? 2 : 0)]; return fonts[k] ||= await d.embedFont(StandardFonts[k]); };
  let page, y;
  const newPage = () => { page = d.addPage([PW, PH]); y = PH - M; };
  newPage();
  const dom = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html').body;

  // collect inline runs from a block element
  function runsOf(node, st = { b: false, i: false, mono: false }, out = []) {
    for (const c of node.childNodes) {
      if (c.nodeType === 3) out.push({ text: c.textContent.replace(/\s+/g, ' '), ...st });
      else if (c.nodeType === 1) {
        const t = c.tagName.toLowerCase();
        if (t === 'br') out.push({ text: '\n', ...st });
        else if (t === 'img') out.push({ img: c.getAttribute('src'), ...st });
        else if (['ul', 'ol', 'table'].includes(t)) continue;
        else runsOf(c, { b: st.b || t === 'strong' || t === 'b', i: st.i || t === 'em' || t === 'i', mono: st.mono || t === 'code' }, out);
      }
    }
    return out;
  }
  async function paragraph(runs, { size: fs = 11, indent = 0, bullet, after = 8, align, forceBold }) {
    const lh = fs * 1.38; const words = [];
    for (const r of runs) {
      if (r.img) { words.push(r); continue; }
      const f = await font(r.b || forceBold, r.i, r.mono ? 'Courier' : family);
      r.text.split(/(\n| )/).forEach(w => { if (w === '') return; words.push({ w: w === '\n' ? '\n' : winAnsiSafe(f, w), f }); });
    }
    const lines = []; let line = [], lw = 0; const maxW = CW - indent;
    for (const wd of words) {
      if (wd.img) { if (line.length) { lines.push(line); line = []; lw = 0; } lines.push([wd]); continue; }
      if (wd.w === '\n') { lines.push(line); line = []; lw = 0; continue; }
      const ww = wd.f.widthOfTextAtSize(wd.w, fs);
      if (wd.w === ' ' && !line.length) continue;
      if (lw + ww > maxW && line.length && wd.w !== ' ') { while (line.length && line[line.length - 1].w === ' ') line.pop(); lines.push(line); line = []; lw = 0; }
      line.push({ ...wd, ww }); lw += ww;
    }
    if (line.length) lines.push(line);
    let first = true;
    for (const ln of lines) {
      if (ln.length === 1 && ln[0].img) {
        try {
          const src = ln[0].img; const b = Uint8Array.from(atob(src.split(',')[1]), c => c.charCodeAt(0));
          const { bytes, jpg } = await normalizeImage(b); const im = jpg ? await d.embedJpg(bytes) : await d.embedPng(bytes);
          let w = Math.min(maxW, im.width * 0.75), hh = im.height * w / im.width; if (hh > PH - 2 * M) { hh = PH - 2 * M; w = im.width * hh / im.height; }
          if (y - hh < M) newPage();
          page.drawImage(im, { x: M + indent, y: y - hh, width: w, height: hh }); y -= hh + 6;
        } catch (e) { console.warn(e); }
        continue;
      }
      if (y - lh < M) newPage();
      const total = ln.reduce((a, x) => a + x.ww, 0);
      let x = M + indent + (align === 'center' ? (maxW - total) / 2 : align === 'right' ? maxW - total : 0);
      if (first && bullet) { const bf = await font(false, false); page.drawText(winAnsiSafe(bf, bullet), { x: M + indent - 16, y: y - fs, size: fs, font: bf }); }
      for (const wd of ln) { if (wd.w.trim()) page.drawText(wd.w, { x, y: y - fs, size: fs, font: wd.f, color: rgb(0.08, 0.09, 0.12) }); x += wd.ww; }
      y -= lh; first = false;
    }
    y -= after;
  }
  const blocks = [...dom.children]; let bi = 0;
  async function walk(el, depth = 0) {
    const t = el.tagName.toLowerCase();
    const align = el.style?.textAlign;
    if (/^h[1-6]$/.test(t)) { const s = [22, 18, 15, 13, 12, 11][+t[1] - 1]; y -= 6; await paragraph(runsOf(el), { size: s, forceBold: true, after: 6, align }); }
    else if (t === 'ul' || t === 'ol') { let n = 1; for (const li of el.children) { await paragraph(runsOf(li), { indent: 22 + depth * 18, bullet: t === 'ul' ? '•' : `${n++}.`, after: 3 }); for (const sub of li.children) if (/^(ul|ol)$/i.test(sub.tagName)) await walk(sub, depth + 1); } y -= 5; }
    else if (t === 'table') {
      for (const tr of el.querySelectorAll('tr')) {
        const cells = [...tr.children]; const cw = CW / Math.max(1, cells.length);
        const startY = y; let minY = y; const pg = page;
        for (let ci = 0; ci < cells.length; ci++) {
          const f = await font(cells[ci].tagName === 'TH', false); const fs = 9.5; let cy = startY; let line = '';
          const words = cells[ci].textContent.trim().split(/\s+/);
          const flush = () => { if (line) { page.drawText(winAnsiSafe(f, line), { x: M + ci * cw + 4, y: cy - fs - 3, size: fs, font: f }); cy -= fs * 1.3; line = ''; } };
          for (const w of words) { const tl = line ? line + ' ' + w : w; if (f.widthOfTextAtSize(winAnsiSafe(f, tl), fs) > cw - 8) { flush(); line = w; } else line = tl; }
          flush(); minY = Math.min(minY, cy - 6);
        }
        cells.forEach((_, ci) => pg.drawRectangle({ x: M + ci * cw, y: minY, width: cw, height: startY - minY, borderColor: rgb(0.7, 0.7, 0.7), borderWidth: 0.5 }));
        y = minY; if (y < M + 30) newPage();
      }
      y -= 10;
    }
    else if (t === 'p' || t === 'div' || t === 'blockquote' || t === 'pre') { const r = runsOf(el); if (!r.length || r.every(x => !x.img && !x.text.trim())) { y -= 8; } else await paragraph(r, { indent: t === 'blockquote' ? 24 : 0, align }); }
    else if (t === 'hr') { page.drawLine({ start: { x: M, y: y - 4 }, end: { x: PW - M, y: y - 4 }, thickness: 0.6, color: rgb(0.7, 0.7, 0.7) }); y -= 14; }
    else { const r = runsOf(el); if (r.length) await paragraph(r, {}); }
  }
  for (const b of blocks) { await walk(b); progress?.(++bi / blocks.length); }
  return d.save({ useObjectStreams: true });
}

/* ---------- convert any supported upload into a PDF (used by the dashboard upload) ---------- */
export const CONVERTIBLE = /\.(pdf|png|jpe?g|webp|gif|bmp|docx|txt|md)$/i;
export async function fileToPdf(name, bytes) {
  if (/\.pdf$/i.test(name) || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46)) return { name, bytes };
  const out = baseName(name) + '.pdf';
  if (/\.(png|jpe?g|webp|gif|bmp)$/i.test(name)) {
    const d = await PDFDocument.create(); const { bytes: b, jpg } = await normalizeImage(bytes);
    const img = jpg ? await d.embedJpg(b) : await d.embedPng(b);
    let [pw, ph] = [595.28, 841.89]; if (img.width > img.height) [pw, ph] = [ph, pw];
    const m = 20, sc = Math.min((pw - 2 * m) / img.width, (ph - 2 * m) / img.height, 1);
    const w = img.width * sc, hh = img.height * sc;
    d.addPage([pw, ph]).drawImage(img, { x: (pw - w) / 2, y: (ph - hh) / 2, width: w, height: hh });
    return { name: out, bytes: await d.save() };
  }
  if (/\.docx$/i.test(name)) {
    const html = (await mammoth.convertToHtml({ arrayBuffer: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) })).value;
    return { name: out, bytes: await htmlToPdf(html, { size: 'a4', family: 'Times', title: baseName(name) }) };
  }
  if (/\.(txt|md)$/i.test(name)) {
    const html = new TextDecoder().decode(bytes).split(/\r?\n\r?\n/).map(p => `<p>${esc(p).replace(/\r?\n/g, '<br>')}</p>`).join('');
    return { name: out, bytes: await htmlToPdf(html, { size: 'a4', family: 'Helvetica', title: baseName(name) }) };
  }
  throw new Error('Unsupported file type');
}
