// Font matching for text the PDF's embedded font can't draw.
//
// 1. Exact: the real font, uploaded by the user once or read (with permission) from the fonts
//    installed on this computer. New text then uses the genuine outlines — a true match.
// 2. Closest match: words from the document are rendered as the PDF shows them and compared,
//    shape by shape, with the same words set in a library of open-licence Arabic fonts. The best
//    family and weight win, together with the size, width and baseline corrections that line it up.
import { unshape, isRtlChar } from './arabic.js';

const AR = new URL('../vendor/fonts/ar/', import.meta.url);
let manifestP = null;
const manifest = () => manifestP ||= fetch(new URL('manifest.json', AR)).then(r => r.json());
const candCache = {};
export function loadCandidate(file) {
  return candCache[file] ||= fetch(new URL(file, AR)).then(r => { if (!r.ok) throw new Error('font ' + file); return r.arrayBuffer(); })
    .then(b => { const bytes = new Uint8Array(b); return { bytes, fk: window.fontkit.create(bytes) }; });
}
export const WEIGHT_NAMES = { 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'SemiBold', 700: 'Bold', 800: 'ExtraBold' };
const prettyFamily = f => f.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/I B M/, 'IBM');

/* ---------------- names ---------------- */
// "ABCDEF+EX_CFF_GE_SS_Two_Medium" → "gesstwomedium"
export const normName = s => String(s || '').replace(/^[A-Z]{6}\+/, '').replace(/^EX_(CFF|TT|T1|OT)_/i, '').replace(/(PSMT|MT)$/, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
const pdfKeys = name => { const n = normName(name); return [...new Set([n, n.replace(/bold$/, ''), n.replace(/(regular|roman|book|normal)$/, '')])].filter(x => x.length > 2); };
export function fileKeys(fk) {
  const fam = fk.familyName || '', sub = fk.subfamilyName || '';
  const ks = [fk.postscriptName, (fk.postscriptName || '').replace(/-(regular|roman|book)$/i, ''), fk.fullName, fam + sub, /^(regular|roman|book|normal)$/i.test(sub) ? fam : ''];
  return [...new Set(ks.map(normName))].filter(x => x.length > 2);
}
const keysFromMeta = m => [...new Set([m.postscriptName, m.fullName, (m.family || '') + (m.style || ''), /^(regular|roman|book|normal)$/i.test(m.style || '') ? m.family : ''].map(normName))].filter(x => x.length > 2);
const weightOfName = n => /extralight|ultralight|thin|hairline/i.test(n) ? 200 : /light/i.test(n) ? 300 : /semibold|demibold|semi|demi/i.test(n) ? 600 : /extrabold|ultrabold|black|heavy/i.test(n) ? 800 : /medium/i.test(n) ? 500 : /bold/i.test(n) ? 700 : 400;

/* ---------------- the user's own fonts ---------------- */
let dbp = null;
const db = () => dbp ||= new Promise((res, rej) => { const r = indexedDB.open('folio-pdf'); r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' }); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const tx = (mode, fn) => db().then(d => new Promise((res, rej) => { const t = d.transaction('docs', mode); const out = fn(t.objectStore('docs')); t.oncomplete = () => res(out?.result); t.onerror = () => rej(t.error); }));
let userFontsP = null;
export function listUserFonts() { return userFontsP ||= tx('readonly', s => s.getAll()).then(all => all.filter(d => d.font)); }
export async function addUserFont(file, alias = null) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (String.fromCharCode(...bytes.slice(0, 4)) === 'ttcf') throw new Error('Font collections (.ttc) aren\'t supported — use the individual .ttf or .otf file');
  let fk; try { fk = window.fontkit.create(bytes); } catch { throw new Error(`${file.name} isn't a font file this browser can read`); }
  const rec = { id: 'font:' + normName(fk.postscriptName || file.name), font: true, name: fk.fullName || fk.postscriptName || file.name, keys: [...new Set([...fileKeys(fk), ...(alias ? pdfKeys(alias) : [])])], bytes, added: Date.now() };
  const prev = (await listUserFonts()).find(u => u.id === rec.id); if (prev) rec.keys = [...new Set([...prev.keys, ...rec.keys])];
  await tx('readwrite', s => s.put(rec)); userFontsP = null; exactCache.clear(); return rec;
}
export async function removeUserFont(id) { await tx('readwrite', s => s.delete(id)); userFontsP = null; exactCache.clear(); }

// fonts installed on this computer (Chrome / Edge — needs the user's permission once)
export const localFontsSupported = () => typeof window.queryLocalFonts === 'function';
export async function localFontsGranted() { try { return (await navigator.permissions.query({ name: 'local-fonts' })).state === 'granted'; } catch { return false; } }
let localListP = null;
export async function requestLocalFonts() { localListP = null; exactCache.clear(); const l = await window.queryLocalFonts(); localListP = Promise.resolve(l); return l.length; }
async function localFonts() { if (!localFontsSupported() || !(await localFontsGranted())) return []; return localListP ||= window.queryLocalFonts().catch(() => []); }

const exactCache = new Map();
/** The real font for a PDF font name, from the user's uploads or installed fonts: { bytes, fk, label, key, exact:true } */
export function findExact(pdfFontName) {
  const want = pdfKeys(pdfFontName); const id = want[0]; if (!id) return Promise.resolve(null);
  if (exactCache.has(id)) return exactCache.get(id);
  const p = (async () => {
    for (const u of await listUserFonts()) if (u.keys.some(k => want.includes(k))) return { bytes: u.bytes, fk: window.fontkit.create(u.bytes), label: `${u.name} (your font)`, key: u.id, exact: true };
    for (const m of await localFonts()) {
      if (!keysFromMeta(m).some(k => want.includes(k))) continue;
      try {
        const bytes = new Uint8Array(await (await m.blob()).arrayBuffer());
        if (String.fromCharCode(...bytes.slice(0, 4)) === 'ttcf') continue;
        return { bytes, fk: window.fontkit.create(bytes), label: `${m.fullName} (installed on this computer)`, key: 'local:' + m.postscriptName, exact: true };
      } catch { }
    }
    return null;
  })();
  exactCache.set(id, p); return p;
}

/* ---------------- sampling words from the document ---------------- */
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
export function sampleWords(analyses, fontKey, max = 8) {
  const words = []; const seen = new Set();
  analyses.forEach((an, page) => {
    if (!an) return;
    for (const b of an.blocks) for (const l of b.lines || []) {
      let cur = [];
      const end = () => {
        if (cur.length >= 3 && cur.every(g => g.font?.key === fontKey)) {
          const text = unshape(cur.map(g => g.ch).reverse().join(''));
          if (!seen.has(text) && [...text].every(isRtlChar)) { seen.add(text); words.push({ page, text, glyphs: cur }); }
        }
        cur = [];
      };
      for (const g of l.glyphs) {
        if (g.gapBefore) end();
        if (!g.ch || g.ch === ' ' || !isRtlChar(g.ch) || /[�\u0000ٮٯڡ]/.test(g.ch) || g.Tr === 3) { end(); continue; }
        cur.push(g);
      }
      end();
    }
  });
  // prefer longer words, spread over the document
  words.sort((a, b) => [...b.text].length - [...a.text].length);
  return words.slice(0, max);
}

/* ---------------- rasterising & comparing ---------------- */
const PX = 56; // rendering size of one em
function inkOf(img, w, h, isInk) {
  const m = new Uint8Array(w * h); let x0 = w, y0 = h, x1 = -1, y1 = -1, n = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = (y * w + x) * 4; if (isInk(img[o], img[o + 1], img[o + 2], img[o + 3])) { m[y * w + x] = 1; n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; } }
  if (!n) return null;
  // average stroke thickness ≈ 2 × area / outline length
  let per = 0; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (m[y * w + x] && (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !m[y * w + x - 1] || !m[y * w + x + 1] || !m[(y - 1) * w + x] || !m[(y + 1) * w + x])) per++;
  return { m, w, h, x0, y0, x1, y1, n, thick: per ? 2 * n / per : 1 };
}
// crop the ink box and resample to W×H
function norm(ink, W, H) {
  const out = new Uint8Array(W * H); const bw = ink.x1 - ink.x0 + 1, bh = ink.y1 - ink.y0 + 1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    // area sampling: mark ink if any source pixel in the footprint is ink
    const sx0 = ink.x0 + Math.floor(x * bw / W), sx1 = ink.x0 + Math.max(Math.floor(x * bw / W), Math.ceil((x + 1) * bw / W) - 1);
    const sy0 = ink.y0 + Math.floor(y * bh / H), sy1 = ink.y0 + Math.max(Math.floor(y * bh / H), Math.ceil((y + 1) * bh / H) - 1);
    let c = 0, t = 0; for (let yy = sy0; yy <= sy1; yy++) for (let xx = sx0; xx <= sx1; xx++) { t++; c += ink.m[yy * ink.w + xx]; }
    out[y * W + x] = c * 2 >= t ? 1 : 0;
  }
  return out;
}
// Zhang–Suen thinning: the centre lines of the strokes, independent of stroke weight
function skeleton(src, W, H) {
  const m = new Uint8Array(src); let changed = true; const P = (x, y) => (x < 0 || y < 0 || x >= W || y >= H) ? 0 : m[y * W + x];
  for (let it = 0; changed && it < 40; it++) {
    changed = false;
    for (const step of [0, 1]) {
      const del = [];
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        if (!m[y * W + x]) continue;
        const p2 = P(x, y - 1), p3 = P(x + 1, y - 1), p4 = P(x + 1, y), p5 = P(x + 1, y + 1), p6 = P(x, y + 1), p7 = P(x - 1, y + 1), p8 = P(x - 1, y), p9 = P(x - 1, y - 1);
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9; if (B < 2 || B > 6) continue;
        const seq = [p2, p3, p4, p5, p6, p7, p8, p9, p2]; let A = 0; for (let i = 0; i < 8; i++) if (!seq[i] && seq[i + 1]) A++; if (A !== 1) continue;
        if (step === 0 ? (p2 * p4 * p6 || p4 * p6 * p8) : (p2 * p4 * p8 || p2 * p6 * p8)) continue;
        del.push(y * W + x);
      }
      if (del.length) { changed = true; for (const i of del) m[i] = 0; }
    }
  }
  return m;
}
// 3-4 chamfer distance transform (in pixels) to the nearest set pixel
function distanceTo(m, W, H) {
  const INF = 1e9, d = new Float32Array(W * H); for (let i = 0; i < W * H; i++) d[i] = m[i] ? 0 : INF;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { let v = d[y * W + x]; if (x) v = Math.min(v, d[y * W + x - 1] + 3); if (y) { v = Math.min(v, d[(y - 1) * W + x] + 3); if (x) v = Math.min(v, d[(y - 1) * W + x - 1] + 4); if (x < W - 1) v = Math.min(v, d[(y - 1) * W + x + 1] + 4); } d[y * W + x] = v; }
  for (let y = H - 1; y >= 0; y--) for (let x = W - 1; x >= 0; x--) { let v = d[y * W + x]; if (x < W - 1) v = Math.min(v, d[y * W + x + 1] + 3); if (y < H - 1) { v = Math.min(v, d[(y + 1) * W + x] + 3); if (x < W - 1) v = Math.min(v, d[(y + 1) * W + x + 1] + 4); if (x) v = Math.min(v, d[(y + 1) * W + x - 1] + 4); } d[y * W + x] = v; }
  for (let i = 0; i < W * H; i++) d[i] /= 3; return d;
}
function centrelineDistance(a, b, W, H) {
  const sa = skeleton(a, W, H), sb = skeleton(b, W, H); const da = distanceTo(sa, W, H), db = distanceTo(sb, W, H);
  let s1 = 0, n1 = 0, s2 = 0, n2 = 0;
  for (let i = 0; i < W * H; i++) { if (sa[i]) { s1 += Math.min(db[i], 12); n1++; } if (sb[i]) { s2 += Math.min(da[i], 12); n2++; } }
  if (!n1 || !n2) return 1; return ((s1 / n1) + (s2 / n2)) / 2 / H; // in ink heights
}
const dilate = (m, W, H) => { const o = new Uint8Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (m[y * W + x]) for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const X = x + dx, Y = y + dy; if (X >= 0 && Y >= 0 && X < W && Y < H) o[Y * W + X] = 1; } return o; };
function similarity(a, b, W, H) {
  const da = dilate(a, W, H), db = dilate(b, W, H); let A = 0, B = 0, ab = 0, ba = 0;
  for (let i = 0; i < W * H; i++) { if (a[i]) { A++; if (db[i]) ab++; } if (b[i]) { B++; if (da[i]) ba++; } }
  if (!A || !B) return 0; const rec = ab / A, prec = ba / B; return rec + prec ? 2 * rec * prec / (rec + prec) : 0;
}
async function renderOriginal(pdfjsDoc, w) {
  const g0 = w.glyphs[0]; const size = g0.size; const effEm = size * Math.hypot(g0.m[2], g0.m[3]); if (!effEm) return null;
  const s = PX / effEm; const page = await pdfjsDoc.getPage(w.page + 1); const vp = page.getViewport({ scale: s });
  const pts = [];
  for (const g of w.glyphs) for (const [x, y] of [[0, -0.55 * g.size], [g.adv, -0.55 * g.size], [0, 1.25 * g.size], [g.adv, 1.25 * g.size]]) pts.push(vp.convertToViewportPoint(...apply(g.m, x, y)));
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  const rx = Math.floor(Math.min(...xs)), ry = Math.floor(Math.min(...ys)), W = Math.ceil(Math.max(...xs)) - rx, H = Math.ceil(Math.max(...ys)) - ry;
  if (W < 8 || H < 8 || W > 4000) return null;
  const c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
  await page.render({ canvasContext: ctx, viewport: vp, transform: [1, 0, 0, 1, -rx, -ry], annotationMode: 0 }).promise;
  const img = ctx.getImageData(0, 0, W, H).data;
  const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
  const col = (g0.rgb || [0, 0, 0]).map(v => v * 255); const tl = lum(...col);
  let bl = 0, bn = 0; for (let x = 0; x < W; x++) for (const y of [0, H - 1]) { const o = (y * W + x) * 4; bl += lum(img[o], img[o + 1], img[o + 2]); bn++; } bl /= bn;
  if (Math.abs(bl - tl) < 40) return null; // text colour too close to its background to separate
  const thr = (bl + tl) / 2; const dark = tl < bl;
  const ink = inkOf(img, W, H, (r, g, b) => dark ? lum(r, g, b) < thr : lum(r, g, b) > thr); if (!ink) return null;
  const base = vp.convertToViewportPoint(...apply(g0.m, 0, 0))[1] - ry;
  return { ink, base };
}
function renderCandidate(fk, text) {
  let run; try { run = fk.layout(text); } catch { return null; }
  if (!run.glyphs.length || run.glyphs.some(g => !g.id)) return null; // missing letters in this font
  const k = PX / fk.unitsPerEm; const W = Math.ceil(run.positions.reduce((a, p) => a + p.xAdvance, 0) * k + PX), H = Math.ceil(PX * 2.4), base = Math.round(PX * 1.55);
  const c = document.createElement('canvas'); c.width = W; c.height = H; const ctx = c.getContext('2d', { willReadFrequently: true });
  let pen = PX / 2;
  run.glyphs.forEach((g, i) => {
    const p = run.positions[i]; const d = g.path.toSVG();
    if (d) { ctx.save(); ctx.translate(pen + p.xOffset * k, base - p.yOffset * k); ctx.scale(k, -k); ctx.fill(new Path2D(d)); ctx.restore(); }
    pen += p.xAdvance * k;
  });
  const ink = inkOf(ctx.getImageData(0, 0, W, H).data, W, H, (r, g, b, a) => a > 110); if (!ink) return null;
  return { ink, base };
}
function compare(o, c) {
  const ow = o.ink.x1 - o.ink.x0 + 1, oh = o.ink.y1 - o.ink.y0 + 1, cw = c.ink.x1 - c.ink.x0 + 1, ch = c.ink.y1 - c.ink.y0 + 1;
  const W = Math.max(12, Math.min(220, ow)), H = Math.max(12, Math.round(W * oh / ow)); if (H > 200) return null;
  const na = norm(o.ink, W, H), nb = norm(c.ink, W, H);
  const fill = similarity(na, nb, W, H), cd = centrelineDistance(na, nb, W, H);
  const sim = Math.exp(-cd / 0.035); // centre lines: shape without the weight
  const sx = ow / cw, sy = oh / ch;
  // how far below the baseline the ink reaches, in em — to line the new text up vertically
  const dy = ((c.ink.y1 - c.base) * sy - (o.ink.y1 - o.base)) / PX;
  // stroke weight: a lighter font may be thickened a little (by up to 35% of its stroke); a heavier one can't be thinned
  const ct = c.ink.thick * Math.sqrt(sx * sy), ot = o.ink.thick;
  const boldPx = Math.max(0, Math.min(ot - ct, 0.35 * ct));
  const weight = Math.exp(-2.5 * Math.abs(Math.log((ct + boldPx) / ot)));
  return { sim, fill, cd, sx, sy, dy, weight, bold: boldPx / PX, tr: ct / ot, cov: (nb.reduce((a, v) => a + v, 0) / (na.reduce((a, v) => a + v, 0) || 1)) };
}
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 1; };

/**
 * Pick the open font that looks most like `fontName` as used in the document.
 * analyses: analyzePage() results by page index; fontKey: FontInfo.key of the original font.
 * → { file, family, weight, style, label, score (0–1), sx, sy, dy } or null
 */
export async function matchFont({ pdfjsDoc, analyses, fontKey, fontName, onProgress, exclude = [], exhaustive = false } = {}) {
  const words = sampleWords(analyses, fontKey); if (!words.length) return null;
  const originals = (await Promise.all(words.map(w => renderOriginal(pdfjsDoc, w).catch(() => null)))).map((o, i) => o && { ...o, text: words[i].text }).filter(Boolean);
  if (!originals.length) return null;
  const list = (await manifest()).filter(e => !exclude.includes(e.family)); const guess = weightOfName(fontName || '');
  const evalFont = async entry => {
    const { fk } = await loadCandidate(entry.file); const rs = [];
    for (const o of originals) { const c = renderCandidate(fk, o.text); if (!c) continue; const r = compare(o, c); if (r) rs.push(r); }
    if (rs.length < Math.ceil(originals.length / 2)) return null;
    const sim = rs.reduce((a, r) => a + r.sim, 0) / rs.length; const sx = median(rs.map(r => r.sx)), sy = median(rs.map(r => r.sy)), dy = median(rs.map(r => r.dy));
    const aspect = Math.exp(-1.6 * Math.abs(Math.log(sx / sy))); // fonts that need stretching to fit are poorer matches
    const wsim = rs.reduce((a, r) => a + r.weight, 0) / rs.length, bold = median(rs.map(r => r.bold)), fill = rs.reduce((a, r) => a + r.fill, 0) / rs.length;
    const tr = median(rs.map(r => r.tr)), cov = median(rs.map(r => r.cov));
    // shape of the letters' centre lines (weight-independent) × agreement of stroke thickness × no stretching —
    // the form that best predicted the visually closest font in ground-truth tests
    return { ...entry, score: sim ** 3 * Math.exp(-Math.abs(Math.log(tr))) * aspect, sim, fill, wsim, aspect, tr, cov, sx, sy, dy, bold, n: rs.length };
  };
  // stage 1: each family at the weight nearest the original's; stage 2: every weight of the best three
  if (exhaustive) { const all = []; for (const e of list) { const r = await evalFont(e).catch(() => null); if (r) all.push(r); } return all; }
  const families = [...new Set(list.map(e => e.family))];
  const first = []; let done = 0;
  for (const fam of families) {
    const opts = list.filter(e => e.family === fam).sort((a, b) => Math.abs(a.weight - guess) - Math.abs(b.weight - guess));
    const r = await evalFont(opts[0]).catch(() => null); if (r) first.push(r); onProgress?.(++done / (families.length + 12));
  }
  first.sort((a, b) => b.score - a.score);
  const all = [...first];
  for (const top of first.slice(0, 3)) for (const e of list.filter(e => e.family === top.family && e.weight !== top.weight)) { const r = await evalFont(e).catch(() => null); if (r) all.push(r); onProgress?.(Math.min(1, ++done / (families.length + 12))); }
  all.sort((a, b) => b.score - a.score); const best = all[0]; if (!best) return null;
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  return {
    file: best.file, family: best.family, weight: best.weight, style: best.style, score: +best.score.toFixed(3), samples: best.n,
    // measurement noise is snapped away so a font that really is the same prints 1:1
    sx: Math.abs(best.sx - 1) < 0.03 ? 1 : +clamp(best.sx, 0.7, 1.4).toFixed(4), sy: Math.abs(best.sy - 1) < 0.03 ? 1 : +clamp(best.sy, 0.7, 1.4).toFixed(4),
    dy: Math.abs(best.dy) < 0.02 ? 0 : +clamp(best.dy, -0.3, 0.3).toFixed(4), bold: best.bold > 0.006 ? +clamp(best.bold, 0, 0.05).toFixed(4) : 0,
    quality: +Math.min(1, Math.cbrt(best.score) / 0.8).toFixed(3), grade: Math.cbrt(best.score) / 0.8 >= 0.9 ? 'near-identical' : Math.cbrt(best.score) / 0.8 >= 0.38 ? 'close' : 'approximate',
    label: `${prettyFamily(best.family)} ${WEIGHT_NAMES[best.weight] || best.weight}`,
    ranking: all.slice(0, 8).map(r => ({ family: r.family, weight: r.weight, score: +r.score.toFixed(3), sim: +r.sim.toFixed(3), wsim: +r.wsim.toFixed(3) })),
  };
}
