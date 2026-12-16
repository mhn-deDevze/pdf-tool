// Learning which letter each glyph is, for fonts that don't record it (glyphs named only by
// private-use codes, as OpenText Exstream and some other producers write them).
//
// A line is read with OCR, its text is shaped into the visual sequence of Arabic letter forms, and
// that sequence is laid against the line's glyphs one to one. A line counts only when every glyph the
// font *does* name agrees with the text and the lengths match exactly — OCR mistakes almost always
// break that — and a code is accepted only when the lines that contain it agree on its letter form.
import { shape, reorderLine, unshape, isUnknownChar } from './arabic.js';

const isUnk = ch => !ch || isUnknownChar(ch) || /[ٮٯڡ�\u0000]/.test(ch);
const digits = s => s.replace(/[٠-٩]/g, d => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, d => String(d.charCodeAt(0) - 0x6F0));
const same = (a, b) => digits(unshape(a)) === digits(unshape(b));
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Pairs [glyph, letterForm] for the unknown glyphs of a line whose original text is `text` (logical), or null if they don't line up. */
export function alignLine(line, text) {
  const gs = line.glyphs.filter(g => !(g.ch && !g.ch.trim()) && g.Tr !== 3);
  const target = [...reorderLine(shape(text.replace(/[ـً-ٟ]/g, '')), true, true)].filter(c => c.trim());
  if (!gs.length || gs.length !== target.length) return null;
  const pairs = []; let known = 0;
  for (let i = 0; i < gs.length; i++) {
    const g = gs[i], t = target[i];
    if (isUnk(g.ch)) { if (/[\s]/.test(t)) return null; pairs.push([g, t]); }
    else if (!same(g.ch, t)) return null; else known++;
  }
  return pairs.length ? { pairs, known } : null;
}

/** Records votes from one aligned line into `votes` (fontKey → code → form → count). */
export function vote(votes, pairs) {
  for (const [g, t] of pairs) {
    const fk = g.font.key; const v = votes[fk] ||= { name: g.font.cleanName, codes: {} };
    const c = v.codes[g.code] ||= { w: Math.round(g.font.width(g.code) * 1000), forms: {} };
    c.forms[t] = (c.forms[t] || 0) + 1;
  }
}
/** Settled map per font name: { [cleanName]: { [code]: [form, width] } } — codes with conflicting evidence are left out. */
export function settle(votes) {
  const out = {};
  for (const v of Object.values(votes)) {
    const m = out[v.name] ||= {};
    for (const [code, c] of Object.entries(v.codes)) {
      const e = Object.entries(c.forms).sort((a, b) => b[1] - a[1]); const tot = e.reduce((a, x) => a + x[1], 0);
      if (e[0][1] / tot >= 0.75) m[code] = [e[0][0], c.w, e[0][1]];
    }
  }
  // a font has one glyph per letter form: when two codes claim the same form, one of them was misread —
  // keep the one with clearly more evidence, drop both on a tie
  for (const m of Object.values(out)) {
    const byForm = {}; for (const [code, v] of Object.entries(m)) (byForm[v[0]] ||= []).push(code);
    for (const codes of Object.values(byForm)) {
      if (codes.length < 2) continue;
      codes.sort((a, b) => m[b][2] - m[a][2]);
      const keep = m[codes[0]][2] >= 2 * m[codes[1]][2] ? codes[0] : null;
      codes.forEach(c => { if (c !== keep) delete m[c]; });
    }
  }
  return out;
}

async function renderLine(pdfjsDoc, page, line, px = 48) {
  const g0 = line.glyphs[0]; const em = g0.size * Math.hypot(g0.m[2], g0.m[3]); if (!em) return null;
  const s = Math.min(10, Math.max(2, px / em)); const pg = await pdfjsDoc.getPage(page + 1); const vp = pg.getViewport({ scale: s });
  const pts = []; for (const g of line.glyphs) for (const [x, y] of [[0, -0.5 * g.size], [g.adv, -0.5 * g.size], [0, 1.25 * g.size], [g.adv, 1.25 * g.size]]) pts.push(vp.convertToViewportPoint(...apply(g.m, x, y)));
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]); const pad = 6;
  const rx = Math.floor(Math.min(...xs)) - pad, ry = Math.floor(Math.min(...ys)) - pad, W = Math.ceil(Math.max(...xs)) - rx + pad, H = Math.ceil(Math.max(...ys)) - ry + pad;
  if (W < 10 || H < 10 || W > 6000) return null;
  const c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  await pg.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -rx, -ry], annotationMode: 0 }).promise;
  return c;
}

/**
 * Reads lines whose glyphs aren't identified and learns the letter form of each glyph code.
 * analyses: analyzePage() results by page; fontKeys: optional Set of FontInfo keys to focus on.
 * known: an existing settled map (to skip lines that are already readable).
 * → { map: settled map by font name, stats }
 */
export async function learnGlyphs({ pdfjsDoc, analyses, fontKeys = null, known = {}, onProgress, maxLines = 160, isCancelled }) {
  const { ocrCanvas, PSM } = await import('./ocr.js');
  const votes = {}; const stats = { lines: 0, ocr: 0, aligned: 0, skipped: 0 };
  const jobs = [];
  analyses.forEach((an, page) => an?.blocks.forEach(b => b.lines.forEach(l => {
    const unk = l.glyphs.filter(g => isUnk(g.ch) && g.Tr !== 3);
    if (unk.length && l.glyphs.length >= 2 && (!fontKeys || unk.some(g => fontKeys.has(g.font.key)))) jobs.push({ page, l, unk });
  })));
  jobs.sort((a, b) => b.unk.length - a.unk.length); stats.lines = jobs.length;
  const settledNow = () => settle(votes);
  for (const [i, j] of jobs.slice(0, maxLines).entries()) {
    if (isCancelled?.()) break;
    // skip lines whose every unknown glyph is already settled
    const cur = settledNow();
    if (j.unk.every(g => cur[g.font.cleanName]?.[g.code] || known[g.font.cleanName]?.[g.code])) { stats.skipped++; onProgress?.((i + 1) / Math.min(jobs.length, maxLines)); continue; }
    let c = null; try { c = await renderLine(pdfjsDoc, j.page, j.l); } catch { }
    if (c) {
      stats.ocr++;
      let text = ''; try { text = (await ocrCanvas(c, { langs: 'ara', psm: PSM.SINGLE_LINE })).text || ''; } catch { }
      text = text.replace(/\s+/g, ' ').trim();
      const r = text && alignLine(j.l, text); if (r) { stats.aligned++; vote(votes, r.pairs); }
    }
    onProgress?.((i + 1) / Math.min(jobs.length, maxLines));
  }
  // second pass: lines still holding unidentified glyphs, read again larger
  const settledFirst = settle(votes);
  const rest = jobs.slice(0, maxLines).filter(j => j.unk.some(g => !settledFirst[g.font.cleanName]?.[g.code] && !known[g.font.cleanName]?.[g.code]));
  for (const j of rest) {
    if (isCancelled?.()) break;
    let c = null; try { c = await renderLine(pdfjsDoc, j.page, j.l, 80); } catch { }
    if (!c) continue; stats.ocr++;
    for (const psm of [PSM.SINGLE_LINE, 13]) {
      let text = ''; try { text = (await ocrCanvas(c, { langs: 'ara', psm })).text || ''; } catch { }
      const r = text && alignLine(j.l, text.replace(/\s+/g, ' ').trim()); if (r) { stats.aligned++; vote(votes, r.pairs); break; }
    }
  }
  const map = settle(votes);
  stats.codes = Object.fromEntries(Object.entries(map).map(([k, v]) => [k, Object.keys(v).length]));
  return { map, stats };
}

/* ---------- remembered between documents (this browser only) ---------- */
let dbp = null;
const db = () => dbp ||= new Promise((res, rej) => { const r = indexedDB.open('folio-pdf'); r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const tx = (mode, fn) => db().then(d => new Promise((res, rej) => { const t = d.transaction('docs', mode); const out = fn(t.objectStore('docs')); t.oncomplete = () => res(out?.result); t.onerror = () => rej(t.error); }));
/** All learned glyph maps: { [fontName]: { [code]: [form, width, votes] } } */
export async function loadLearned() {
  try { const all = await tx('readonly', s => s.getAll()); const out = {}; for (const d of all) if (d.glyphs) out[d.name] = d.map; return out; } catch { return {}; }
}
export async function saveLearned(map) {
  for (const [name, m] of Object.entries(map)) {
    if (!Object.keys(m).length) continue;
    const id = 'glyphs:' + name; const prev = await tx('readonly', s => s.get(id));
    const merged = { ...(prev?.map || {}) };
    for (const [code, v] of Object.entries(m)) { const p = merged[code]; if (!p || p[0] === v[0] ? true : v[2] > p[2]) merged[code] = p && p[0] === v[0] ? [v[0], v[1], Math.max(p[2] || 1, v[2] || 1)] : v; }
    await tx('readwrite', s => s.put({ id, glyphs: true, name, map: merged, updated: Date.now() }));
  }
}
