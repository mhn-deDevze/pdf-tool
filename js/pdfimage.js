// Reading and writing the images inside a PDF.
//  * decodeImage(): any image XObject or inline image → RGBA pixels (or a 1-bit mask)
//    handles Flate/LZW/ASCII/RunLength + PNG/TIFF predictors, JPEG, 1–16 bit samples,
//    Gray/RGB/CMYK/ICC/Indexed/Separation colour, Decode arrays, SMask, stencil and colour-key masks.
//    JPEG 2000, JBIG2 and CCITT fax (common in scans) are decoded through pdf.js instead.
//  * encodeImage(): pixels → a new image XObject (JPEG for photos, Flate + SMask otherwise)
import { PDFLib, pdfjsLib } from './lib.js';

const { PDFName, PDFDict, PDFArray, PDFNumber, PDFRef, PDFRawStream, PDFStream, PDFBool, PDFString, PDFHexString, decodePDFRawStream } = PDFLib;
const N = s => PDFName.of(s);

/* ---------- PDF objects → plain JS ---------- */
export function js(ctx, o, depth = 0) {
  if (o instanceof PDFRef) o = ctx.lookup(o);
  if (o == null) return null;
  if (o instanceof PDFName) return o.asString().slice(1);
  if (o instanceof PDFNumber) return o.asNumber();
  if (o instanceof PDFBool) return o.asBoolean ? o.asBoolean() : String(o) === 'true';
  if (o instanceof PDFString || o instanceof PDFHexString) return { bytes: o.asBytes() };
  if (o instanceof PDFArray) return depth > 6 ? [] : o.asArray().map(x => js(ctx, x, depth + 1));
  if (o instanceof PDFStream) return { stream: o };
  if (o instanceof PDFDict) { const r = {}; if (depth > 6) return r; for (const [k, v] of o.entries()) r[k.asString().slice(1)] = js(ctx, v, depth + 1); return r; }
  return null;
}
// tokens produced by pdftext.parseContent (inline image dictionaries) → plain JS
function tok(t, res, ctx) {
  if (!t) return null;
  switch (t.t) {
    case 'n': return t.v; case '#': return t.v; case 'b': return t.v; case 's': return { bytes: t.v };
    case 'a': return t.v.map(x => tok(x, res, ctx));
    case 'd': { const r = {}; for (const [k, v] of Object.entries(t.v)) r[k] = tok(v, res, ctx); return r; }
    default: return null;
  }
}
const INLINE_KEYS = { W: 'Width', H: 'Height', BPC: 'BitsPerComponent', CS: 'ColorSpace', F: 'Filter', DP: 'DecodeParms', IM: 'ImageMask', D: 'Decode', I: 'Interpolate', L: 'Length' };
const INLINE_VALUES = { G: 'DeviceGray', RGB: 'DeviceRGB', CMYK: 'DeviceCMYK', I: 'Indexed', AHx: 'ASCIIHexDecode', A85: 'ASCII85Decode', LZW: 'LZWDecode', Fl: 'FlateDecode', RL: 'RunLengthDecode', CCF: 'CCITTFaxDecode', DCT: 'DCTDecode' };
const expandInline = v => typeof v === 'string' ? (INLINE_VALUES[v] || v) : Array.isArray(v) ? v.map(expandInline) : v;

/* ---------- describing an image ---------- */
// rec is an entry of analyzePage().images
export function describe(doc, rec) {
  const ctx = doc.context;
  if (rec.kind === 'x') {
    const xo = ctx.lookup(rec.ref); const d = js(ctx, xo.dict);
    return { ...norm(d, ctx, rec.res), raw: xo, dictObj: xo.dict };
  }
  // inline image
  const d = {}; for (const [k, v] of Object.entries(rec.inline.dict.v)) d[INLINE_KEYS[k] || k] = expandInline(tok(v));
  if (typeof d.ColorSpace === 'string' && !/^Device|^Indexed|^Cal/.test(d.ColorSpace)) {
    const csd = rec.res?.lookupMaybe?.(N('ColorSpace'), PDFDict); const cs = csd?.get(N(d.ColorSpace)); if (cs) d.ColorSpace = js(ctx, cs);
  }
  if (Array.isArray(d.ColorSpace) && d.ColorSpace[0] === 'I') d.ColorSpace[0] = 'Indexed';
  if (Array.isArray(d.ColorSpace)) d.ColorSpace = d.ColorSpace.map(expandInline);
  return { ...norm(d, ctx, rec.res), inlineData: rec.inline.data };
}
function norm(d, ctx, res) {
  const filters = d.Filter == null ? [] : Array.isArray(d.Filter) ? d.Filter : [d.Filter];
  const parms = d.DecodeParms == null ? [] : Array.isArray(d.DecodeParms) ? d.DecodeParms : [d.DecodeParms];
  const mask = !!d.ImageMask;
  return { w: d.Width | 0, h: d.Height | 0, bpc: mask ? 1 : (d.BitsPerComponent || 8), cs: mask ? null : colorSpace(d.ColorSpace, ctx, res), decode: d.Decode, filters, parms, mask, smask: d.SMask?.stream || null, maskStream: d.Mask?.stream || null, colorKey: Array.isArray(d.Mask) ? d.Mask : null };
}
function colorSpace(cs, ctx, res) {
  if (cs == null) return { kind: 'gray', n: 1 };
  if (typeof cs === 'string') {
    if (/Gray$|^G$/.test(cs)) return { kind: 'gray', n: 1 };
    if (/RGB$/.test(cs)) return { kind: 'rgb', n: 3 };
    if (/CMYK$/.test(cs)) return { kind: 'cmyk', n: 4 };
    const csd = res?.lookupMaybe?.(N('ColorSpace'), PDFDict); const named = csd?.get(N(cs)); if (named) return colorSpace(js(ctx, named), ctx, null);
    throw new Error('colour space ' + cs);
  }
  const [k, ...a] = cs;
  if (k === 'ICCBased') { const s = a[0]?.stream; const n = s?.dict.lookup(N('N'))?.asNumber?.() || 3; return { kind: n === 1 ? 'gray' : n === 4 ? 'cmyk' : 'rgb', n }; }
  if (k === 'CalGray') return { kind: 'gray', n: 1 };
  if (k === 'CalRGB') return { kind: 'rgb', n: 3 };
  if (k === 'Indexed' || k === 'I') {
    const base = colorSpace(a[0], ctx, res); const hival = a[1] | 0; let lut = a[2];
    lut = lut?.bytes || (lut?.stream ? streamData(lut.stream) : null); if (!lut) throw new Error('indexed lookup');
    return { kind: 'indexed', n: 1, base, hival, lut };
  }
  if (k === 'Separation') return { kind: 'sep', n: 1 };
  if (k === 'DeviceN' && Array.isArray(a[0]) && a[0].length === 1) return { kind: 'sep', n: 1 };
  throw new Error('colour space ' + k);
}
function streamData(s) { return s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents(); }

/* ---------- byte filters ---------- */
const CODECS = new Set(['DCTDecode', 'JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode']);
let _scratch = null; const scratch = () => _scratch ||= PDFLib.PDFContext.create();
function byteFilters(desc, bytes) {
  // everything before an image codec goes through pdf-lib's decoders, then predictors are undone here
  let data = bytes; const chain = desc.filters;
  for (let i = 0; i < chain.length; i++) {
    const f = chain[i]; if (CODECS.has(f)) return { data, codec: f, codecParms: desc.parms[i] || null };
    const rs = PDFRawStream.of(scratch().obj({ Filter: f }), data);
    data = decodePDFRawStream(rs).decode();
    const p = desc.parms[i]; if (p && p.Predictor > 1) data = unpredict(data, p, desc);
  }
  return { data, codec: null };
}
function unpredict(data, p, desc) {
  const colors = p.Colors || 1, bpc = p.BitsPerComponent || 8, cols = p.Columns || 1;
  const bpp = Math.max(1, Math.ceil(colors * bpc / 8)), rowLen = Math.ceil(colors * bpc * cols / 8);
  if (p.Predictor === 2) { // TIFF
    if (bpc !== 8) return data; const out = new Uint8Array(data);
    for (let r = 0; r * rowLen < out.length; r++) for (let i = bpp; i < rowLen; i++) { const k = r * rowLen + i; out[k] = (out[k] + out[k - bpp]) & 255; }
    return out;
  }
  const rows = Math.floor(data.length / (rowLen + 1)); const out = new Uint8Array(rows * rowLen); let prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const ft = data[r * (rowLen + 1)]; const src = data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1)); const row = out.subarray(r * rowLen, (r + 1) * rowLen);
    for (let i = 0; i < rowLen; i++) {
      const a = i >= bpp ? row[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0; let v = src[i];
      if (ft === 1) v += a; else if (ft === 2) v += b; else if (ft === 3) v += (a + b) >> 1;
      else if (ft === 4) { const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      row[i] = v & 255;
    }
    prev = row;
  }
  return out;
}

/* ---------- decoding to pixels ---------- */
// → { w, h, rgba: Uint8ClampedArray } or { w, h, mask: Uint8Array(1 = painted) }
export async function decodeImage(doc, rec, { pdfjsPage = null, ordinal = -1 } = {}) {
  let desc;
  try {
    desc = describe(doc, rec);
    const raw = desc.inlineData || (desc.raw instanceof PDFRawStream ? desc.raw.contents : desc.raw.getContents());
    const { data, codec } = byteFilters(desc, raw);
    let px;
    if (codec === 'DCTDecode') px = await decodeJpeg(data);
    else if (codec) throw new Error('codec ' + codec);
    else if (desc.mask) px = { w: desc.w, h: desc.h, mask: unpackMask(data, desc) };
    else px = { w: desc.w, h: desc.h, rgba: toRGBA(data, desc) };
    if (px.rgba) await applyMasks(doc, px, desc, data);
    px.desc = desc; return px;
  } catch (e) {
    if (pdfjsPage && ordinal >= 0) { const px = await decodeViaPdfjs(pdfjsPage, ordinal, desc); if (px) { px.desc = desc; return px; } }
    throw e;
  }
}
async function decodeJpeg(bytes) {
  const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  const c = new OffscreenCanvas(bmp.width, bmp.height); const g = c.getContext('2d'); g.drawImage(bmp, 0, 0);
  return { w: bmp.width, h: bmp.height, rgba: g.getImageData(0, 0, bmp.width, bmp.height).data };
}
function samples(data, desc, n) {
  // unpack w*h*n samples of desc.bpc bits into 0..1 floats, applying Decode
  const { w, h, bpc } = desc; const max = (1 << bpc) - 1; const rowBits = w * n * bpc; const rowBytes = Math.ceil(rowBits / 8);
  const out = new Float32Array(w * h * n); const dec = desc.decode;
  for (let y = 0; y < h; y++) {
    const ro = y * rowBytes;
    for (let i = 0; i < w * n; i++) {
      let v;
      if (bpc === 8) v = data[ro + i];
      else if (bpc === 16) v = (data[ro + i * 2] << 8) | data[ro + i * 2 + 1];
      else { const bit = i * bpc, byte = data[ro + (bit >> 3)] ?? 0; v = (byte >> (8 - bpc - (bit & 7))) & max; }
      out[y * w * n + i] = v ?? 0;
    }
  }
  return { raw: out, max, dec };
}
function toRGBA(data, desc) {
  const { w, h, cs } = desc; const n = cs.n; const { raw, max, dec } = samples(data, desc, n);
  const rgba = new Uint8ClampedArray(w * h * 4);
  const D = (v, c) => { const lo = dec ? dec[c * 2] : (cs.kind === 'indexed' ? 0 : 0), hi = dec ? dec[c * 2 + 1] : (cs.kind === 'indexed' ? max : 1); return cs.kind === 'indexed' ? Math.round(lo + v * (hi - lo) / max) : lo + v * (hi - lo) / max; };
  const put = (o, comps, kind) => {
    if (kind === 'gray') { const g = comps[0] * 255; rgba[o] = rgba[o + 1] = rgba[o + 2] = g; }
    else if (kind === 'rgb') { rgba[o] = comps[0] * 255; rgba[o + 1] = comps[1] * 255; rgba[o + 2] = comps[2] * 255; }
    else if (kind === 'cmyk') { const k = 1 - comps[3]; rgba[o] = 255 * (1 - comps[0]) * k; rgba[o + 1] = 255 * (1 - comps[1]) * k; rgba[o + 2] = 255 * (1 - comps[2]) * k; }
    else if (kind === 'sep') { const g = (1 - comps[0]) * 255; rgba[o] = rgba[o + 1] = rgba[o + 2] = g; }
    rgba[o + 3] = 255;
  };
  const comps = new Float32Array(4);
  for (let p = 0; p < w * h; p++) {
    const o = p * 4;
    if (cs.kind === 'indexed') {
      const idx = Math.min(cs.hival, Math.max(0, D(raw[p], 0))); const bn = cs.base.n;
      for (let c = 0; c < bn; c++) comps[c] = (cs.lut[idx * bn + c] ?? 0) / 255;
      put(o, comps, cs.base.kind);
    } else { for (let c = 0; c < n; c++) comps[c] = D(raw[p * n + c], c); put(o, comps, cs.kind); }
  }
  return rgba;
}
function unpackMask(data, desc) {
  const { w, h } = desc; const rowBytes = Math.ceil(w / 8); const inv = desc.decode && desc.decode[0] === 1; const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const bit = (data[y * rowBytes + (x >> 3)] >> (7 - (x & 7))) & 1; m[y * w + x] = (bit === 0) !== inv ? 1 : 0; }
  return m;
}
async function applyMasks(doc, px, desc, data) {
  const ctx = doc.context;
  const alphaFrom = (vals, mw, mh) => { for (let y = 0; y < px.h; y++) for (let x = 0; x < px.w; x++) { const sx = Math.min(mw - 1, Math.floor(x * mw / px.w)), sy = Math.min(mh - 1, Math.floor(y * mh / px.h)); px.rgba[(y * px.w + x) * 4 + 3] = vals[sy * mw + sx]; } };
  if (desc.smask) {
    const sd = norm(js(ctx, desc.smask.dict), ctx, null); const raw = desc.smask instanceof PDFRawStream ? desc.smask.contents : desc.smask.getContents();
    const r = byteFilters(sd, raw); let g;
    if (r.codec === 'DCTDecode') { const j = await decodeJpeg(r.data); g = new Uint8Array(j.w * j.h); for (let i = 0; i < g.length; i++) g[i] = j.rgba[i * 4]; alphaFrom(g, j.w, j.h); }
    else if (!r.codec) { sd.cs = { kind: 'gray', n: 1 }; const rgba = toRGBA(r.data, sd); g = new Uint8Array(sd.w * sd.h); for (let i = 0; i < g.length; i++) g[i] = rgba[i * 4]; alphaFrom(g, sd.w, sd.h); }
    else throw new Error('smask codec');
    desc.hadAlpha = true;
  } else if (desc.maskStream) {
    const md = norm(js(ctx, desc.maskStream.dict), ctx, null); md.mask = true; const raw = desc.maskStream instanceof PDFRawStream ? desc.maskStream.contents : desc.maskStream.getContents();
    const r = byteFilters(md, raw); if (r.codec) throw new Error('mask codec');
    // for explicit masks a sample of 1 masks the image out (unpackMask treats 0 as "painted", which is what we want here inverted)
    const m = unpackMask(r.data, md); const vals = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) vals[i] = m[i] ? 255 : 0; alphaFrom(vals, md.w, md.h); desc.hadAlpha = true;
  } else if (desc.colorKey && desc.cs.kind !== 'indexed' && desc.bpc <= 8) {
    const n = desc.cs.n; const { raw } = samples(data, desc, n);
    for (let p = 0; p < px.w * px.h; p++) { let hit = true; for (let c = 0; c < n; c++) { const v = raw[p * n + c]; if (v < desc.colorKey[c * 2] || v > desc.colorKey[c * 2 + 1]) { hit = false; break; } } if (hit) px.rgba[p * 4 + 3] = 0; }
    desc.hadAlpha = true;
  }
}

/* ---------- pdf.js fallback (JPEG 2000, JBIG2, CCITT fax, Lab, DeviceN …) ---------- */
const opListCache = new WeakMap();
async function pdfjsImageList(page) {
  if (opListCache.has(page)) return opListCache.get(page);
  const p = (async () => {
    const OPS = pdfjsLib.OPS; const ol = await page.getOperatorList({ annotationMode: pdfjsLib.AnnotationMode.DISABLE });
    const list = [];
    for (let i = 0; i < ol.fnArray.length; i++) {
      const fn = ol.fnArray[i], a = ol.argsArray[i];
      if (fn === OPS.paintImageXObject) list.push({ id: a[0], w: a[1], h: a[2] });
      else if (fn === OPS.paintImageXObjectRepeat) for (let k = 0; k < (a[3]?.length || 0) / 2; k++) list.push({ id: a[0] });
      else if (fn === OPS.paintInlineImageXObject) list.push({ data: a[0] });
      else if (fn === OPS.paintInlineImageXObjectGroup) for (let k = 0; k < (a[1]?.length || 1); k++) list.push({ group: true });
      else if (fn === OPS.paintImageMaskXObject || fn === OPS.paintSolidColorImageMask) list.push({ mask: true });
      else if (fn === OPS.paintImageMaskXObjectGroup) for (let k = 0; k < (a[0]?.length || 1); k++) list.push({ mask: true });
      else if (fn === OPS.paintImageMaskXObjectRepeat) for (let k = 0; k < (a[5]?.length || 0) / 2; k++) list.push({ mask: true });
    }
    return list;
  })();
  opListCache.set(page, p); return p;
}
const objOf = (page, id) => new Promise(res => { const store = id.startsWith('g_') ? page.commonObjs : page.objs; try { store.get(id, res); } catch { res(null); } setTimeout(() => res(null), 8000); });
async function pdfjsPixels(o) {
  if (!o) return null;
  const w = o.width, h = o.height; const rgba = new Uint8ClampedArray(w * h * 4);
  if (o.bitmap) { const c = new OffscreenCanvas(w, h); const g = c.getContext('2d'); g.drawImage(o.bitmap, 0, 0); return { w, h, rgba: g.getImageData(0, 0, w, h).data }; }
  const d = o.data; if (!d) return null;
  if (o.kind === 3) rgba.set(d.subarray(0, rgba.length));
  else if (o.kind === 2) for (let p = 0; p < w * h; p++) { rgba[p * 4] = d[p * 3]; rgba[p * 4 + 1] = d[p * 3 + 1]; rgba[p * 4 + 2] = d[p * 3 + 2]; rgba[p * 4 + 3] = 255; }
  else if (o.kind === 1) { const rb = Math.ceil(w / 8); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = (d[y * rb + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0; const p = (y * w + x) * 4; rgba[p] = rgba[p + 1] = rgba[p + 2] = v; rgba[p + 3] = 255; } }
  else return null;
  return { w, h, rgba };
}
async function decodeViaPdfjs(page, ordinal, desc) {
  const list = await pdfjsImageList(page);
  let cand = list[ordinal];
  const fits = c => c && c.id && (!desc || !c.w || (c.w === desc.w && c.h === desc.h));
  if (!fits(cand) && desc) { const same = list.filter(c => c.id && c.w === desc.w && c.h === desc.h); cand = same.length === 1 ? same[0] : null; }
  if (cand?.data) return pdfjsPixels(cand.data);
  if (!cand?.id) return null;
  const px = await pdfjsPixels(await objOf(page, cand.id));
  if (px && desc && (px.w !== desc.w || px.h !== desc.h)) return null;
  return px;
}

/* ---------- encoding ---------- */
// Creates a new image XObject from pixels and returns its PDFRef.
export async function encodeImage(doc, px, { jpeg = false, quality = 0.92 } = {}) {
  const ctx = doc.context; const { w, h } = px;
  if (px.mask) {
    const rb = Math.ceil(w / 8); const out = new Uint8Array(rb * h).fill(255);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (px.mask[y * w + x]) out[y * rb + (x >> 3)] &= ~(1 << (7 - (x & 7)));
    return ctx.register(ctx.flateStream(out, { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ImageMask: true, BitsPerComponent: 1 }));
  }
  const d = px.rgba; let alpha = false, gray = true;
  for (let p = 0; p < w * h; p++) { const o = p * 4; if (d[o + 3] < 255) alpha = true; if (gray && (d[o] !== d[o + 1] || d[o] !== d[o + 2])) gray = false; if (alpha && !gray) break; }
  let smask = null;
  if (alpha) { const a = new Uint8Array(w * h); for (let p = 0; p < w * h; p++) a[p] = d[p * 4 + 3]; smask = ctx.register(ctx.flateStream(a, { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceGray', BitsPerComponent: 8 })); }
  const dict = { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: gray ? 'DeviceGray' : 'DeviceRGB', BitsPerComponent: 8 };
  if (smask) dict.SMask = smask;
  if (jpeg) {
    const c = new OffscreenCanvas(w, h); const g = c.getContext('2d'); const id = new ImageData(new Uint8ClampedArray(d), w, h);
    if (alpha) { for (let p = 0; p < w * h; p++) id.data[p * 4 + 3] = 255; }
    g.putImageData(id, 0, 0);
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality })).arrayBuffer());
    dict.ColorSpace = 'DeviceRGB'; dict.Filter = 'DCTDecode';
    return ctx.register(ctx.stream(bytes, dict));
  }
  if (gray && !alpha) { // black-and-white scans stay 1-bit
    let bilevel = true; for (let p = 0; p < w * h; p++) { const v = d[p * 4]; if (v !== 0 && v !== 255) { bilevel = false; break; } }
    if (bilevel) { const rb = Math.ceil(w / 8); const out = new Uint8Array(rb * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4]) out[y * rb + (x >> 3)] |= 1 << (7 - (x & 7)); return ctx.register(ctx.flateStream(out, { ...dict, BitsPerComponent: 1 })); }
  }
  const n = gray ? 1 : 3; const out = new Uint8Array(w * h * n);
  for (let p = 0; p < w * h; p++) { if (gray) out[p] = d[p * 4]; else { out[p * 3] = d[p * 4]; out[p * 3 + 1] = d[p * 4 + 1]; out[p * 3 + 2] = d[p * 4 + 2]; } }
  return ctx.register(ctx.flateStream(out, dict));
}

/* ---------- export (for "Extract images" and the editor's Save image) ---------- */
// → { name, bytes, type } — the original JPEG when possible (lossless), PNG otherwise
export async function exportImage(doc, rec, opts = {}) {
  const desc = describe(doc, rec);
  if (!opts.png && !desc.inlineData && !desc.smask && !desc.maskStream && !desc.colorKey && desc.cs && (desc.cs.kind === 'rgb' || desc.cs.kind === 'gray') && desc.filters.at(-1) === 'DCTDecode' && !desc.decode) {
    const raw = desc.raw instanceof PDFRawStream ? desc.raw.contents : desc.raw.getContents();
    const { data } = byteFilters(desc, raw); return { bytes: data, type: 'image/jpeg', ext: 'jpg', w: desc.w, h: desc.h };
  }
  const px = await decodeImage(doc, rec, opts);
  const c = new OffscreenCanvas(px.w, px.h); const g = c.getContext('2d');
  if (px.mask) { const id = g.createImageData(px.w, px.h); for (let i = 0; i < px.mask.length; i++) { const v = px.mask[i] ? 0 : 255; id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; } g.putImageData(id, 0, 0); }
  else g.putImageData(new ImageData(new Uint8ClampedArray(px.rgba), px.w, px.h), 0, 0);
  return { bytes: new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()), type: 'image/png', ext: 'png', w: px.w, h: px.h };
}
