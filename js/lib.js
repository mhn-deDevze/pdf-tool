// Shared helpers: pdf.js loading, document storage, UI utilities.
import * as pdfjsLib from '../vendor/pdf.min.mjs';
pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
export { pdfjsLib };
export const PDFLib = window.PDFLib;

/* ---------- pdf.js helpers ---------- */
export async function openPdfJs(bytes, password) {
  const task = pdfjsLib.getDocument({ data: bytes.slice(0), password, isEvalSupported: false });
  return task.promise;
}
export async function renderPageToCanvas(pdf, pageNum, { scale = 1, width, rotation, canvas } = {}) {
  const page = await pdf.getPage(pageNum);
  let vp = page.getViewport({ scale: 1, rotation: rotation ?? page.rotate });
  const s = width ? width / vp.width : scale;
  vp = page.getViewport({ scale: s, rotation: rotation ?? page.rotate });
  canvas = canvas || document.createElement('canvas');
  canvas.width = Math.ceil(vp.width); canvas.height = Math.ceil(vp.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return canvas;
}
export async function thumbnailOf(bytes, width = 120) {
  try {
    const pdf = await openPdfJs(bytes);
    const c = await renderPageToCanvas(pdf, 1, { width });
    const url = c.toDataURL('image/jpeg', 0.75);
    const n = pdf.numPages; pdf.destroy();
    return { thumb: url, pages: n };
  } catch (e) { return { thumb: null, pages: 0, error: e }; }
}

/* ---------- IndexedDB document store ---------- */
const DB_NAME = 'folio-pdf', STORE = 'docs';
let dbp;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  return dbp;
}
function tx(mode, fn) {
  return db().then(d => new Promise((res, rej) => {
    const t = d.transaction(STORE, mode); const s = t.objectStore(STORE);
    const out = fn(s); t.oncomplete = () => res(out && out.result !== undefined ? out.result : out); t.onerror = () => rej(t.error);
  }));
}
export const store = {
  async list() {
    const all = await tx('readonly', s => s.getAll());
    return all.filter(d => !d.handoff && !d.font && !d.glyphs).map(({ bytes, editState, ...m }) => m).sort((a, b) => b.modified - a.modified);
  },
  get: id => tx('readonly', s => s.get(id)),
  async put(doc) { await tx('readwrite', s => s.put(doc)); notifyChange(); return doc; },
  async remove(id) { await tx('readwrite', s => s.delete(id)); notifyChange(); },
  async add(name, bytes) {
    bytes = new Uint8Array(bytes);
    const { thumb, pages } = await thumbnailOf(bytes);
    const now = Date.now();
    return this.put({ id: crypto.randomUUID ? crypto.randomUUID() : String(now) + Math.random(), name, bytes, size: bytes.length, pages, thumb, created: now, modified: now });
  },
  async update(id, bytes, extra = {}) {
    const d = await this.get(id); if (!d) return this.add(extra.name || 'document.pdf', bytes);
    bytes = new Uint8Array(bytes);
    const { thumb, pages } = await thumbnailOf(bytes);
    Object.assign(d, { bytes, size: bytes.length, pages, thumb, modified: Date.now(), editState: null }, extra);
    return this.put(d);
  },
  // files dropped on a landing page are parked here until the app picks them up
  async takeHandoff(ids) { const out = []; for (const id of ids) { const d = await this.get(id); if (d && d.handoff) { out.push({ name: d.name, bytes: d.bytes, size: d.bytes.length }); await tx('readwrite', s => s.delete(id)); } } return out; },
  async rename(id, name) { const d = await this.get(id); d.name = name; d.modified = Date.now(); return this.put(d); },
};
const listeners = new Set();
export function onStoreChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function notifyChange() { listeners.forEach(f => f()); }

/* ---------- small utils ---------- */
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export function h(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export function fmtSize(n) { if (n < 1024) return n + ' B'; if (n < 1048576) return (n / 1024).toFixed(1) + ' KB'; return (n / 1048576).toFixed(2) + ' MB'; }
export function fmtDate(t) {
  const d = new Date(t), now = new Date();
  if (d.toDateString() === now.toDateString()) return 'Today, ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
}
export function baseName(n) { return n.replace(/\.[^.]+$/, ''); }
export function safeName(n) { return n.replace(/[^\p{L}\p{N} ._-]+/gu, '').trim() || 'document'; }
export function download(data, name, type = 'application/pdf') {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
export function readFile(file) { return file.arrayBuffer().then(b => new Uint8Array(b)); }
export function toast(msg, err) {
  const el = h(`<div class="toast ${err ? 'err' : ''}">${esc(msg)}</div>`);
  $('#toasts').appendChild(el); setTimeout(() => el.remove(), err ? 6000 : 3200);
}
export function pickFiles({ accept = 'application/pdf,.pdf', multiple = false } = {}) {
  return new Promise(res => {
    const i = document.createElement('input'); i.type = 'file'; i.accept = accept; i.multiple = multiple;
    i.onchange = () => res([...i.files]); i.click();
  });
}
export function modal({ title, body, actions = [], width }) {
  return new Promise(resolve => {
    const bg = h(`<div class="modal-bg"><div class="modal" ${width ? `style="width:min(${width}px,94vw)"` : ''}><header><span>${esc(title)}</span><button class="x">×</button></header><div class="body"></div><footer></footer></div></div>`);
    const bodyEl = $('.body', bg);
    if (typeof body === 'string') bodyEl.innerHTML = body; else if (body) bodyEl.appendChild(body);
    const close = v => { bg.remove(); resolve(v); };
    $('.x', bg).onclick = () => close(null);
    bg.addEventListener('mousedown', e => { if (e.target === bg) close(null); });
    const foot = $('footer', bg);
    if (!actions.length) foot.remove();
    actions.forEach(a => {
      const b = h(`<button class="btn ${a.primary ? 'primary' : ''} ${a.danger ? 'danger' : ''}">${esc(a.label)}</button>`);
      b.onclick = async () => { if (!a.onClick) return close(a.value); const v = await a.onClick(bodyEl); if (v !== false) close(v ?? a.value); };
      foot.appendChild(b);
    });
    $('#modalRoot').appendChild(bg);
    const f = $('input,textarea,select', bodyEl); if (f) setTimeout(() => f.focus(), 30);
    bg._close = close;
  });
}
export async function promptText(title, label, value = '', type = 'text') {
  return modal({
    title, body: `<div class="field"><label>${esc(label)}</label><input type="${type}" value="${esc(value)}"></div>`,
    actions: [{ label: 'Cancel', value: null }, { label: 'OK', primary: true, onClick: b => $('input', b).value }],
  });
}
export function confirmBox(title, text, okLabel = 'OK', danger) {
  return modal({ title, body: `<p style="margin:0;line-height:1.5">${esc(text)}</p>`, actions: [{ label: 'Cancel', value: false }, { label: okLabel, primary: !danger, danger, value: true }] });
}
export function popMenu(x, y, items) {
  document.querySelectorAll('.menu').forEach(m => m.remove());
  const m = h('<div class="menu"></div>');
  items.forEach(it => {
    if (it === '-') return m.appendChild(h('<hr>'));
    const b = h(`<button>${esc(it.label)}</button>`); if (it.danger) b.style.color = 'var(--danger)';
    b.onclick = () => { m.remove(); it.onClick(); }; m.appendChild(b);
  });
  document.body.appendChild(m);
  const r = m.getBoundingClientRect();
  m.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
  m.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
  setTimeout(() => document.addEventListener('mousedown', function off(e) { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('mousedown', off); } }), 0);
}
export function parseRanges(str, max) {
  // "1-3, 5, 8-" -> [[1,3],[5,5],[8,max]]
  const out = [];
  for (const part of str.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$/);
    let a, b;
    if (m) { a = m[1] ? +m[1] : 1; b = m[2] ? +m[2] : max; } else if (/^\d+$/.test(part)) { a = b = +part; } else throw new Error(`Can't read "${part}"`);
    if (a < 1 || b > max || a > b) throw new Error(`Range "${part}" is outside 1–${max}`);
    out.push([a, b]);
  }
  if (!out.length) throw new Error('Enter at least one page or range');
  return out;
}
export function hexToRgb(hex) {
  const n = parseInt(hex.replace('#', ''), 16);
  return PDFLib.rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
}
// Standard PDF fonts only cover WinAnsi; replace what can't be encoded so saving never fails.
export function winAnsiSafe(font, text) {
  let out = '';
  for (const ch of text) { try { font.encodeText(ch); out += ch; } catch { out += ({ '“': '"', '”': '"', '‘': "'", '’': "'", '–': '-', '—': '-', '…': '...' }[ch] || '?'); } }
  return out;
}
export async function loadPdfLib(bytes, password) {
  const opts = { updateMetadata: false };
  if (password != null) opts.password = password;
  try { return await PDFLib.PDFDocument.load(bytes, opts); }
  catch (e) {
    if (password == null && /encrypt/i.test(e.message)) { const err = new Error('This PDF is password protected. Use Unlock PDF first.'); err.encrypted = true; throw err; }
    throw e;
  }
}

/* ---------- page-tree rebuild + garbage collection ----------
   newPages: array of PDFPage objects (originals, copies, or new) in the desired order.
   Original pages that are no longer used are emptied and swept so deleted content
   doesn't linger inside the saved file. */
export function rebuildPageTree(d, newPages) {
  const { PDFName, PDFNumber } = PDFLib;
  const ctx = d.context, rootRef = d.catalog.get(PDFName.of('Pages')), root = d.catalog.Pages();
  const before = d.getPages();
  const INH = ['Resources', 'MediaBox', 'CropBox', 'Rotate'].map(k => PDFName.of(k));
  for (const pg of [...before, ...newPages]) for (const N of INH) {
    if (!pg.node.get(N)) { const v = pg.node.getInheritableAttribute ? pg.node.getInheritableAttribute(N) : null; if (v) pg.node.set(N, v); }
  }
  const keep = new Set(newPages.map(p => p.ref.tag));
  for (const pg of before) if (!keep.has(pg.ref.tag)) {
    pg.node.set(PDFName.of('Contents'), ctx.obj([])); pg.node.delete(PDFName.of('Annots'));
    pg.node.set(PDFName.of('Resources'), ctx.obj({}));
  }
  newPages.forEach(p => p.node.set(PDFName.of('Parent'), rootRef));
  root.set(PDFName.of('Kids'), ctx.obj(newPages.map(p => p.ref)));
  root.set(PDFName.of('Count'), PDFNumber.of(newPages.length));
  try { d.pageCache?.invalidate(); } catch { }
  // drop form fields whose widgets only lived on removed pages
  try {
    const acro = d.catalog.lookupMaybe(PDFName.of('AcroForm'), PDFLib.PDFDict);
    if (acro && before.some(p => !keep.has(p.ref.tag))) {
      const removed = new Set(before.filter(p => !keep.has(p.ref.tag)).map(p => p.ref.tag));
      const form = d.getForm();
      for (const f of form.getFields()) {
        const ws = f.acroField.getWidgets();
        const alive = ws.filter(w => { const P = w.dict.get(PDFName.of('P')); return !(P && removed.has(P.tag)); });
        if (ws.length && !alive.length) form.removeField(f);
      }
    }
  } catch (e) { console.warn('form cleanup', e); }
  gcPdf(d);
}
export function gcPdf(d) {
  const { PDFRef, PDFDict, PDFArray, PDFStream } = PDFLib;
  const ctx = d.context, seen = new Set(), stack = [];
  const push = o => {
    if (o instanceof PDFRef) { if (!seen.has(o.tag)) { seen.add(o.tag); stack.push(ctx.lookup(o)); } }
    else if (o instanceof PDFDict || o instanceof PDFArray || o instanceof PDFStream) stack.push(o);
  };
  const t = ctx.trailerInfo; [t.Root, t.Info, t.Encrypt, t.ID].forEach(push);
  while (stack.length) {
    const o = stack.pop();
    if (o instanceof PDFDict) for (const [, v] of o.entries()) push(v);
    else if (o instanceof PDFArray) o.asArray().forEach(push);
    else if (o instanceof PDFStream) for (const [, v] of o.dict.entries()) push(v);
  }
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref.tag)) ctx.delete(ref);
}
