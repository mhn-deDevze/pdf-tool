// True in-place text editing for PDFs.
// Interprets page content streams, maps every glyph back to the operator that drew it,
// removes edited glyphs from those operators (keeping everything else byte-identical),
// and re-draws replacement text with the document's own embedded font. Characters the
// embedded (often subset) font cannot draw fall back to a matching standard font.
import { PDFLib } from './lib.js';
import AGL from './agl.js';
import { hasRtl, hasLatin, isUnknownChar, visualToLogical, logicalToVisual, reorderLine, shape, formsForVisualGlyphs, unshape, isRtlChar, connectsLeft, connectsRight } from './arabic.js';

const { PDFName, PDFDict, PDFArray, PDFNumber, PDFRef, PDFRawStream, PDFStream, PDFString, PDFHexString, decodePDFRawStream, StandardFonts } = PDFLib;
const N = s => PDFName.of(s);

/* ================= lexer / parser ================= */
const WS = new Uint8Array(256); [0, 9, 10, 12, 13, 32].forEach(c => WS[c] = 1);
const DL = new Uint8Array(256); '()<>[]{}/%'.split('').forEach(c => DL[c.charCodeAt(0)] = 1);

export function parseContent(b) {
  const ops = []; let i = 0, n = b.length, stack = [], opStart = -1;
  const peekNum = c => (c >= 48 && c <= 57) || c === 43 || c === 45 || c === 46;
  function skipWs() { while (i < n) { const c = b[i]; if (WS[c]) i++; else if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; } else break; } }
  function readObj() {
    const c = b[i];
    if (c === 40) { // literal string
      i++; let depth = 1; const out = [];
      while (i < n) {
        let ch = b[i++];
        if (ch === 92) {
          const e = b[i++];
          if (e === 110) out.push(10); else if (e === 114) out.push(13); else if (e === 116) out.push(9); else if (e === 98) out.push(8); else if (e === 102) out.push(12);
          else if (e === 13) { if (b[i] === 10) i++; } else if (e === 10) { }
          else if (e >= 48 && e <= 55) { let v = e - 48; for (let k = 0; k < 2 && b[i] >= 48 && b[i] <= 55; k++) v = v * 8 + b[i++] - 48; out.push(v & 255); }
          else out.push(e);
        } else if (ch === 40) { depth++; out.push(ch); }
        else if (ch === 41) { if (--depth === 0) break; out.push(ch); }
        else out.push(ch);
      }
      return { t: 's', v: Uint8Array.from(out) };
    }
    if (c === 60 && b[i + 1] === 60) { i += 2; const d = {}; for (; ;) { skipWs(); if (b[i] === 62 && b[i + 1] === 62) { i += 2; break; } if (i >= n) break; const k = readObj(); skipWs(); const v = readObj(); if (k && k.t === 'n') d[k.v] = v; } return { t: 'd', v: d }; }
    if (c === 60) { i++; let hex = ''; while (i < n && b[i] !== 62) { const ch = b[i++]; if (!WS[ch]) hex += String.fromCharCode(ch); } i++; if (hex.length % 2) hex += '0'; const out = new Uint8Array(hex.length / 2); for (let k = 0; k < out.length; k++) out[k] = parseInt(hex.substr(k * 2, 2), 16); return { t: 's', v: out, hex: true }; }
    if (c === 91) { i++; const a = []; for (; ;) { skipWs(); if (i >= n) break; if (b[i] === 93) { i++; break; } a.push(readObj()); } return { t: 'a', v: a }; }
    if (c === 47) { i++; let s = ''; while (i < n && !WS[b[i]] && !DL[b[i]]) { if (b[i] === 35) { s += String.fromCharCode(parseInt(String.fromCharCode(b[i + 1], b[i + 2]), 16)); i += 3; } else s += String.fromCharCode(b[i++]); } return { t: 'n', v: s }; }
    let s = ''; while (i < n && !WS[b[i]] && !DL[b[i]]) s += String.fromCharCode(b[i++]);
    if (!s) { i++; return null; } // stray delimiter
    if (peekNum(s.charCodeAt(0)) && !isNaN(+s)) return { t: '#', v: +s };
    if (s === 'true' || s === 'false') return { t: 'b', v: s === 'true' };
    if (s === 'null') return { t: 'z' };
    return { t: 'op', v: s };
  }
  while (i < n) {
    skipWs(); if (i >= n) break;
    if (opStart < 0) opStart = i;
    const o = readObj(); if (!o) continue;
    if (o.t === 'op') {
      const rec = { op: o.v, args: stack, start: opStart, end: i };
      if (o.v === 'BI') { // inline image: skip to EI
        let j = i; while (j < n - 1 && !(b[j] === 73 && b[j + 1] === 68 && WS[b[j - 1]] && (WS[b[j + 2]] || j + 2 >= n))) j++;
        j += 3; while (j < n - 2 && !(WS[b[j - 1]] && b[j] === 69 && b[j + 1] === 73 && (WS[b[j + 2]] || j + 2 >= n))) j++;
        i = j + 2; rec.end = i; rec.op = 'BI';
      }
      ops.push(rec); stack = []; opStart = -1;
    } else stack.push(o);
  }
  return ops;
}

/* ================= matrices ================= */
const mul = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const inv = m => { const d = m[0] * m[3] - m[1] * m[2]; return [m[3] / d, -m[1] / d, -m[2] / d, m[0] / d, (m[2] * m[5] - m[3] * m[4]) / d, (m[1] * m[4] - m[0] * m[5]) / d]; };
const I = [1, 0, 0, 1, 0, 0];

/* ================= fonts ================= */
let winAnsiDec, macDec;
function simpleBaseTable(name) {
  winAnsiDec ||= new TextDecoder('windows-1252'); macDec ||= (() => { try { return new TextDecoder('macintosh'); } catch { return winAnsiDec; } })();
  const dec = name === 'MacRomanEncoding' ? macDec : winAnsiDec; const t = [];
  for (let c = 0; c < 256; c++) t[c] = c < 32 ? '' : dec.decode(Uint8Array.of(c));
  if (name === 'StandardEncoding') { t[0x27] = '’'; t[0x60] = '‘'; }
  t[0x7f] = ''; return t;
}
function glyphNameToUni(nm) {
  if (AGL[nm]) return String.fromCodePoint(AGL[nm]);
  let m = nm.match(/^uni([0-9A-F]{4,})/i); if (m) return String.fromCodePoint(parseInt(m[1].slice(0, 4), 16));
  m = nm.match(/^u([0-9A-F]{4,6})$/i); if (m) return String.fromCodePoint(parseInt(m[1], 16));
  const base = nm.split('.')[0]; if (base !== nm && AGL[base]) return String.fromCodePoint(AGL[base]);
  return '';
}
function parseToUnicode(bytes) {
  const s = new TextDecoder('latin1').decode(bytes); const map = new Map();
  const hexToStr = h => { let out = ''; for (let k = 0; k + 4 <= h.length; k += 4) out += String.fromCharCode(parseInt(h.substr(k, 4), 16)); if (h.length === 2) out = String.fromCharCode(parseInt(h, 16)); return out; };
  for (const blk of s.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(parseInt(m[1], 16), hexToStr(m[2]));
  for (const blk of s.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const m of blk[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(<[0-9a-fA-F]*>|\[[^\]]*\])/g)) {
      const lo = parseInt(m[1], 16), hi = parseInt(m[2], 16);
      if (m[3][0] === '[') { const arr = [...m[3].matchAll(/<([0-9a-fA-F]*)>/g)].map(x => hexToStr(x[1])); for (let c = lo; c <= hi && c - lo < arr.length; c++) map.set(c, arr[c - lo]); }
      else { const h = m[3].slice(1, -1); const base = hexToStr(h); if (hi - lo > 65535) continue; for (let c = lo; c <= hi; c++) { const last = base.charCodeAt(base.length - 1) + (c - lo); map.set(c, base.slice(0, -1) + String.fromCharCode(last)); } }
    }
  }
  return map;
}
const num = o => o instanceof PDFNumber ? o.asNumber() : undefined;
// glyph names of a Type 1 font program: decrypt the eexec part and read its CharStrings
function type1GlyphNames(bytes, len1) {
  if (!bytes) return null;
  let st = len1 > 0 && len1 < bytes.length ? len1 : -1;
  if (st < 0) { const t = new TextDecoder('latin1').decode(bytes.subarray(0, Math.min(bytes.length, 65536))); const k = t.indexOf('eexec'); if (k < 0) return null; st = k + 5; while (st < bytes.length && (bytes[st] === 13 || bytes[st] === 10 || bytes[st] === 32 || bytes[st] === 9)) st++; }
  let src = bytes.subarray(st);
  const isHex = [...src.subarray(0, 4)].every(c => /[0-9A-Fa-f]/.test(String.fromCharCode(c)));
  if (isHex) { const hx = new TextDecoder('latin1').decode(src).replace(/[^0-9A-Fa-f]/g, ''); const o = new Uint8Array(hx.length >> 1); for (let i = 0; i < o.length; i++) o[i] = parseInt(hx.substr(i * 2, 2), 16); src = o; }
  const d = new Uint8Array(src.length); let r = 55665;
  for (let i = 0; i < src.length; i++) { const c = src[i]; d[i] = c ^ (r >> 8); r = ((c + r) * 52845 + 22719) & 0xffff; }
  const txt = new TextDecoder('latin1').decode(d);
  let p = txt.indexOf('/CharStrings'); if (p < 0) return null;
  p = txt.indexOf('begin', p); if (p < 0) return null; p += 5;
  const names = []; const re = /\/([^\s\/\[\]{}()<>%]+)\s+(\d+)\s+(\S+) /y;
  while (p < txt.length) {
    while (p < txt.length && /\s/.test(txt[p])) p++;
    if (txt[p] !== '/') break;
    re.lastIndex = p; const m = re.exec(txt); if (!m) break;
    names.push(m[1]); p = re.lastIndex + (+m[2]);
    const e = txt.slice(p, p + 12).match(/^\s*(ND|\|-|noaccess\s+def|def)/); if (e) p += e[0].length;
  }
  return names.length ? names : null;
}
function streamBytes(s) { try { return s instanceof PDFRawStream ? decodePDFRawStream(s).decode() : s.getContents ? s.getContents() : null; } catch { return null; } }

export class FontInfo {
  constructor(doc, dict, ref) {
    const L = k => dict.lookup(N(k));
    this.dict = dict; this.ref = ref; this.doc = doc;
    this.subtype = L('Subtype')?.asString?.().slice(1) || 'Type1';
    this.baseFont = (L('BaseFont')?.asString?.() || '/Unknown').slice(1);
    this.subset = /^[A-Z]{6}\+/.test(this.baseFont);
    this.cleanName = this.baseFont.replace(/^[A-Z]{6}\+/, '');
    this.widths = new Map(); this.dw = 0; this.toUni = new Map(); this.observed = new Set(); this.fm = 0.001; this.formMap = new Map(); this.advSamples = new Map();
    let fd;
    if (this.subtype === 'Type0') {
      this.twoByte = true;
      const desc = L('DescendantFonts')?.lookup?.(0, PDFDict);
      if (desc) {
        fd = desc.lookup(N('FontDescriptor'));
        this.dw = num(desc.lookup(N('DW'))) ?? 1000;
        const W = desc.lookup(N('W'));
        if (W instanceof PDFArray) { const a = W.asArray().map(x => desc.context.lookup(x)); for (let k = 0; k < a.length;) { const c0 = num(a[k]); const nx = a[k + 1]; if (nx instanceof PDFArray) { nx.asArray().forEach((w, j) => this.widths.set(c0 + j, num(desc.context.lookup(w)))); k += 2; } else { const c1 = num(nx), w = num(a[k + 2]); for (let c = c0; c <= c1; c++) this.widths.set(c, w); k += 3; } } }
        const cidSub = desc.lookup(N('Subtype'))?.asString?.(); this.cidType = cidSub;
      }
      const enc = L('Encoding'); this.encName = enc instanceof PDFName ? enc.asString().slice(1) : 'embedded';
      this.identity = /Identity-[HV]/.test(this.encName);
    } else {
      this.twoByte = false; fd = L('FontDescriptor');
      const fc = num(L('FirstChar')) ?? 0; const W = L('Widths');
      if (W instanceof PDFArray) W.asArray().forEach((w, j) => this.widths.set(fc + j, num(dict.context.lookup(w)) ?? 0));
      if (this.subtype === 'Type3') { const fm = L('FontMatrix'); if (fm instanceof PDFArray) this.fm = num(fm.lookup(0)); }
      // encoding
      const enc = L('Encoding'); let baseName = 'StandardEncoding', diffs = null;
      if (enc instanceof PDFName) baseName = enc.asString().slice(1);
      else if (enc instanceof PDFDict) { const be = enc.lookup(N('BaseEncoding')); if (be) baseName = be.asString().slice(1); diffs = enc.lookup(N('Differences')); }
      const symbolic = fd instanceof PDFDict ? ((num(fd.lookup(N('Flags'))) || 0) & 4) !== 0 : false;
      if (!(enc) && (this.subtype === 'TrueType' || !symbolic)) baseName = this.subtype === 'TrueType' ? 'WinAnsiEncoding' : 'StandardEncoding';
      if (/Symbol|ZapfDingbats/.test(this.cleanName)) baseName = 'none';
      this.encTable = baseName === 'none' ? [] : simpleBaseTable(baseName);
      this.codeName = new Map();
      if (diffs instanceof PDFArray) { let c = 0; for (const x of diffs.asArray()) { const o = dict.context.lookup(x); if (o instanceof PDFNumber) c = o.asNumber(); else if (o instanceof PDFName) { const nm = o.asString().slice(1); this.codeName.set(c, nm); this.encTable[c] = glyphNameToUni(nm); c++; } } }
      if (this.subtype === 'Type3') { const cp = L('CharProcs'); this.charProcs = new Set(cp instanceof PDFDict ? cp.keys().map(k => k.asString().slice(1)) : []); }
      this.hasDiffs = !!diffs;
    }
    if (fd instanceof PDFDict) {
      this.ascent = (num(fd.lookup(N('Ascent'))) || 800) / 1000; this.descent = (num(fd.lookup(N('Descent'))) || -200) / 1000;
      this.flags = num(fd.lookup(N('Flags'))) || 0; this.italicAngle = num(fd.lookup(N('ItalicAngle'))) || 0;
      this.fontWeight = num(fd.lookup(N('FontWeight'))) || 0; this.missingWidth = num(fd.lookup(N('MissingWidth'))) || 0;
      this.embedded = !!(fd.lookup(N('FontFile')) || fd.lookup(N('FontFile2')) || fd.lookup(N('FontFile3')));
      const ff2 = fd.lookup(N('FontFile2')); if (ff2 instanceof PDFStream) this.ff2 = ff2;
      const ff3 = fd.lookup(N('FontFile3')); if (ff3 instanceof PDFStream && ff3.dict.lookup(N('Subtype'))?.asString?.() === '/OpenType') this.ff2 = ff3;
      // which glyphs a Type 1 subset really carries (its CharSet, or the names in the font program itself)
      if (!this.twoByte) { try {
        const cs = fd.lookup(N('CharSet')); let names = null;
        if (cs && cs.decodeText) names = cs.decodeText().split('/').filter(Boolean);
        else if (cs && cs.asString) names = cs.asString().replace(/^[(<]|[)>]$/g, '').split('/').filter(Boolean);
        const ff1 = fd.lookup(N('FontFile'));
        if (!names && ff1 instanceof PDFStream) names = type1GlyphNames(streamBytes(ff1), num(ff1.dict.lookup(N('Length1'))) || 0);
        if (names && names.length) { this.glyphUnis = new Set(); for (const nm of names) { const u = glyphNameToUni(nm); if (u) this.glyphUnis.add(u); } }
      } catch { } }
    } else { this.ascent = 0.8; this.descent = -0.2; this.flags = 0; this.embedded = false; this.missingWidth = 0; }
    if (this.ascent < 0.3) this.ascent = 0.8; if (this.descent > 0 || this.descent < -0.6) this.descent = -0.2;
    const tu = L('ToUnicode'); if (tu instanceof PDFStream) { const bb = streamBytes(tu); if (bb) this.toUni = parseToUnicode(bb); }
    if (!this.widths.size && !this.twoByte) this.stdMetrics = true; // standard 14 font without Widths
    const n = this.cleanName.toLowerCase();
    this.bold = /bold|black|heavy|semibold|demi/.test(n) || (this.flags & 0x40000) !== 0 || this.fontWeight >= 600;
    this.italic = /italic|oblique/.test(n) || (this.flags & 64) !== 0 || this.italicAngle !== 0;
    this.mono = /courier|mono|consol/.test(n) || (this.flags & 1) !== 0;
    this.serif = !this.mono && ((/times|serif|georgia|garamond|roman|cambria|minion|book|palatino|baskerville|^cm(r|ti|bx|sl|mi|csc)\d|^lm(r|ri|b)|cmu ?serif|nimbus ?rom|termes|pagella|charter|libertin/.test(n) && !/sans/.test(n)) || ((this.flags & 2) !== 0 && !/arial|helvetica|sans|calibri|verdana|tahoma|segoe|roboto|inter/.test(n)));
    this._fk = undefined;
  }
  codes(bytes) { const out = []; if (this.twoByte) { for (let k = 0; k + 1 < bytes.length; k += 2) out.push(bytes[k] << 8 | bytes[k + 1]); } else for (const c of bytes) out.push(c); return out; }
  // the advance the document really uses for a glyph — some producers place every glyph individually and their
  // width tables don't match; measured from where the next letter of the same word starts
  trueWidth(code) {
    const w = this.width(code); const s = this.advSamples.get(code); if (!s || !s.length) return w;
    const v = [...s].sort((a, b) => a - b); const m = v[v.length >> 1];
    if (s.length >= 2 && v.filter(x => Math.abs(x - m) < 0.03).length < s.length * 0.6) return w;
    return Math.abs(m - w) > (s.length >= 2 ? 0.08 : 0.2) ? m : w;
  }
  width(code) {
    if (this.stdMetrics) return (stdWidth(this.cleanName, this.uni(code)) || 500) / 1000;
    const w = this.widths.get(code); if (w != null) return w * this.fm;
    return (this.twoByte ? this.dw : this.missingWidth) * this.fm;
  }
  uni(code) {
    const t = this.toUni.get(code);
    // letters learned for glyphs that the font only names with private codes (see glyphlearn.js)
    if ((t == null || t === '' || isUnknownChar(t)) && this.twoByte) {
      const L = learnedGlyphs.get(learnedKey(this.cleanName))?.[code];
      if (L && (!this.widths.size || Math.abs(Math.round(this.width(code) * 1000) - L[1]) <= 1)) return L[0];
    }
    if (t === '\t' || t === '\u00a0') return ' '; // a space glyph some producers label as a tab / no-break space
    if (t != null) return t;
    if (!this.twoByte) return this.encTable[code] ?? '';
    return '';
  }
  buildReverse() {
    if (this.rev) return this.rev;
    const rev = new Map();
    // ToUnicode is authoritative when present (subset producers often re-number codes);
    // the base encoding is only trusted for codes ToUnicode doesn't describe.
    for (const [c, u0] of this.toUni) { const u = u0 === '\t' || u0 === '\u00a0' ? ' ' : u0; if (u && [...u].length === 1 && (!rev.has(u) || this.observed.has(c))) rev.set(u, c); }
    if (!this.twoByte && this.encTable && (!this.toUni.size || !this.subset)) this.encTable.forEach((u, c) => { if (u && u.length === 1 && !rev.has(u) && !(this.toUni.size && this.toUni.has(c))) rev.set(u, c); });
    return this.rev = rev;
  }
  fontkit() {
    if (this._fk !== undefined) return this._fk;
    this._fk = null;
    try { if (this.ff2 && window.fontkit) { const b = streamBytes(this.ff2); if (b) this._fk = window.fontkit.create(b); } } catch { }
    return this._fk;
  }
  // can this font draw character ch? returns code or null
  encode(ch) {
    const cp = ch.codePointAt(0);
    // Arabic presentation forms: use the glyph learned for that exact form, else the font's own mapping;
    // an isolated form may also be drawn by the glyph that ToUnicode names as the base letter.
    if ((cp >= 0xFB50 && cp <= 0xFDFF) || (cp >= 0xFE70 && cp <= 0xFEFF)) {
      let code = this.formMap.get(cp); if (code != null) return this.verify(code, ch);
      code = this.buildReverse().get(ch); if (code != null) return this.verify(code, ch);
      const base = unshape(ch); const isIso = isolatedForm(cp);
      if (isIso && [...base].length === 1) { const c2 = this.buildReverse().get(base); if (c2 != null && !this.formCodes().has(c2)) return this.verify(c2, base); }
      return null;
    }
    const rev = this.buildReverse(); let code = rev.get(ch);
    if (code == null && ch === ' ') code = rev.get(' ');
    if (code == null) {
      // full (non-subset) TrueType Type0 font: look the glyph up in the font program itself
      if (this.twoByte && this.identity && !this.subset) { const fk = this.fontkit(); if (fk) { try { const g = fk.glyphForCodePoint(cp); if (g && g.id) code = g.id; } catch { } } } // fonts without a character map can't be searched
      if (code == null) return null;
    }
    return this.verify(code, ch);
  }
  formCodes() { return new Set([...this.formMap.entries()].filter(([cp]) => !isolatedForm(cp)).map(([, c]) => c)); }
  verify(code, ch) {
    if (this.subtype === 'Type3') { const nm = this.codeName?.get(code); return this.observed.has(code) || (nm && this.charProcs?.has(nm)) ? code : null; }
    if (!this.embedded && !this.twoByte) return code; // viewer supplies the full font
    if (this.observed.has(code)) return code;
    if (this.glyphUnis && ch.trim() && !this.glyphUnis.has(ch)) return null; // not in this subset
    // embedded fonts are very often subsets even when not marked as such: check the font program
    const fk = this.fontkit();
    if (fk) {
      try {
        let gid = code;
        if (!this.twoByte) { const t = fk._cmapProcessor; gid = t ? (t.lookup(code) || t.lookup(0xF000 + code)) : 0; }
        if (!gid) return null;
        const g = fk.getGlyph(gid); return g && (ch === ' ' || (g.path && g.path.commands.length)) ? code : null;
      } catch { }
    }
    // no parsable font program (e.g. CFF): trust codes the font itself describes
    if (this.toUni.has(code) && (!this.widths.size || this.widths.has(code) || !this.twoByte)) return code;
    return null;
  }
  widthOfCode(code) { const w = this.width(code); if (!(this.twoByte && !this.widths.has(code) && this.fontkit())) return w; try { return this.fontkit().getGlyph(code).advanceWidth / this.fontkit().unitsPerEm; } catch { return w; } }
}

// Standard-14 metrics via pdf-lib's built-in AFM data
const stdCache = {};
function stdWidth(name, ch) {
  const key = /courier/i.test(name) ? 'Courier' : /times/i.test(name) ? (/bold/i.test(name) ? (/italic/i.test(name) ? 'TimesRomanBoldItalic' : 'TimesRomanBold') : /italic/i.test(name) ? 'TimesRomanItalic' : 'TimesRoman') : /bold/i.test(name) ? (/oblique|italic/i.test(name) ? 'HelveticaBoldOblique' : 'HelveticaBold') : /oblique|italic/i.test(name) ? 'HelveticaOblique' : 'Helvetica';
  if (key === 'Courier') return 600;
  try {
    const f = stdCache[key] ||= PDFLib.StandardFontEmbedder.for(StandardFonts[key]);
    return f.widthOfTextAtSize(ch || ' ', 1000);
  } catch { return 500; }
}

/* ================= interpreter ================= */
// Walks a page (and its form XObjects), producing glyph records tied to operators.
export function analyzePage(doc, page, { pageIndex = 0 } = {}) {
  const ctx = doc.context; const glyphs = []; const streams = []; const images = []; const fontCache = doc.__folioFonts ||= new Map();
  const fontOf = (res, name) => {
    const fd = res?.lookupMaybe?.(N('Font'), PDFDict); if (!fd) return null;
    const raw = fd.get(N(name)); const dict = ctx.lookup(raw); if (!(dict instanceof PDFDict)) return null;
    const key = raw instanceof PDFRef ? raw.tag : dict; if (fontCache.has(key)) return fontCache.get(key);
    let fi; try { fi = new FontInfo(doc, dict, raw instanceof PDFRef ? raw : null); } catch (e) { console.warn('font', name, e); return null; }
    fi.key = typeof key === 'string' ? key : 'direct' + fontCache.size; fontCache.set(key, fi);
    // letter shapes learned on any page serve the whole document
    if (typeof key === 'string') {
      const reg = formsOf(doc); if (reg.has(key)) fi.formMap = reg.get(key); else reg.set(key, fi.formMap);
      const ar = advOf(doc); if (ar.has(key)) fi.advSamples = ar.get(key); else ar.set(key, fi.advSamples);
    }
    return fi;
  };
  function run(bytes, res, ctm0, streamId, depth) {
    const ops = parseContent(bytes); streams[streamId] = { ops, bytes, res, depth };
    const gsStack = []; let gs = { ctm: ctm0, fill: null, fillCS: null, fillRGB: [0, 0, 0], font: null, fontName: null, size: 0, Tc: 0, Tw: 0, Th: 1, TL: 0, Ts: 0, Tr: 0 };
    let Tm = I, Tlm = I;
    const csComps = { DeviceGray: 1, DeviceRGB: 3, DeviceCMYK: 4 };
    const toRGB = v => v.length === 1 ? [v[0], v[0], v[0]] : v.length === 3 ? v : v.length === 4 ? [(1 - v[0]) * (1 - v[3]), (1 - v[1]) * (1 - v[3]), (1 - v[2]) * (1 - v[3])] : [0, 0, 0];
    const show = (op, idx, items) => {
      const f = gs.font; if (!f) return; let gi = 0;
      for (const it of items) {
        if (it.t === '#') { const tx = -it.v / 1000 * gs.size * gs.Th; Tm = mul([1, 0, 0, 1, tx, 0], Tm); continue; }
        if (it.t !== 's') continue;
        for (const code of f.codes(it.v)) {
          const w0 = f.width(code); const isSpace = !f.twoByte && code === 32;
          const trm = mul(Tm, gs.ctm);
          const tx = (w0 * gs.size + gs.Tc + (isSpace ? gs.Tw : 0)) * gs.Th;
          f.observed.add(code);
          glyphs.push({ stream: streamId, op: idx, gi: gi++, code, ch: f.uni(code), font: f, fontName: gs.fontName, size: gs.size, Tc: gs.Tc, Tw: gs.Tw, Th: gs.Th, Ts: gs.Ts, Tr: gs.Tr, m: trm, adv: tx, fill: gs.fill, fillCS: gs.fillCS, rgb: gs.fillRGB, res, xobj: depth > 0 });
          Tm = mul([1, 0, 0, 1, tx, 0], Tm);
        }
      }
    };
    ops.forEach((o, idx) => {
      const a = o.args, v = k => a[k]?.v;
      switch (o.op) {
        case 'q': gsStack.push({ ...gs }); break;
        case 'Q': if (gsStack.length) gs = gsStack.pop(); break;
        case 'cm': if (a.length === 6) gs.ctm = mul(a.map(x => x.v), gs.ctm); break;
        case 'g': gs.fill = o; gs.fillCS = null; gs.fillRGB = toRGB([v(0)]); break;
        case 'rg': gs.fill = o; gs.fillCS = null; gs.fillRGB = toRGB([v(0), v(1), v(2)]); break;
        case 'k': gs.fill = o; gs.fillCS = null; gs.fillRGB = toRGB([v(0), v(1), v(2), v(3)]); break;
        case 'cs': gs.fillCS = o; gs.fill = null; gs.csName = v(0); gs.fillRGB = [0, 0, 0]; break;
        case 'sc': case 'scn': { gs.fill = o; const nums = a.filter(x => x.t === '#').map(x => x.v); gs.fillRGB = toRGB(nums); break; }
        case 'BT': Tm = I; Tlm = I; break;
        case 'Tf': if (typeof v(0) !== 'string' || typeof v(1) !== 'number') break; gs.fontName = v(0); gs.size = v(1); gs.font = fontOf(res, v(0)); break;
        case 'Tc': gs.Tc = v(0); break; case 'Tw': gs.Tw = v(0); break; case 'Tz': gs.Th = v(0) / 100; break;
        case 'TL': gs.TL = v(0); break; case 'Ts': gs.Ts = v(0); break; case 'Tr': gs.Tr = v(0); break;
        case 'Td': Tlm = mul([1, 0, 0, 1, v(0), v(1)], Tlm); Tm = Tlm; break;
        case 'TD': gs.TL = -v(1); Tlm = mul([1, 0, 0, 1, v(0), v(1)], Tlm); Tm = Tlm; break;
        case 'Tm': Tlm = Tm = a.map(x => x.v); break;
        case 'T*': Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); Tm = Tlm; break;
        case 'Tj': show(o, idx, [a[0]]); break;
        case 'TJ': show(o, idx, a[0]?.v || []); break;
        case "'": Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); Tm = Tlm; show(o, idx, [a[0]]); break;
        case '"': gs.Tw = v(0); gs.Tc = v(1); Tlm = mul([1, 0, 0, 1, 0, -gs.TL], Tlm); Tm = Tlm; show(o, idx, [a[2]]); break;
        case 'BI': {
          const inl = inlineImage(bytes, o); if (!inl) break;
          const d = inl.dict.v; const g = k => d[k]?.v ?? 0;
          images.push({ id: pageIndex + ':img' + images.length, ord: images.length, kind: 'inline', stream: streamId, op: idx, m: [...gs.ctm], res, depth, w: g('W') || g('Width'), h: g('H') || g('Height'), inline: inl, mask: !!(d.IM?.v || d.ImageMask?.v) });
          break;
        }
        case 'Do': {
          if (depth > 3) break;
          if (typeof v(0) !== 'string') break; const xd = res?.lookupMaybe?.(N('XObject'), PDFDict); const xr = xd?.get(N(v(0))); const xo = xr && ctx.lookup(xr);
          const sub = xo instanceof PDFStream && xo.dict.lookup(N('Subtype'))?.asString?.();
          if (sub === '/Image') {
            const dim = k => xo.dict.lookup(N(k))?.asNumber?.() || 0;
            images.push({ id: pageIndex + ':img' + images.length, ord: images.length, kind: 'x', name: v(0), ref: xr, stream: streamId, op: idx, m: [...gs.ctm], res, depth, w: dim('Width'), h: dim('Height'), mask: !!xo.dict.lookup(N('ImageMask'))?.asBoolean?.() });
            break;
          }
          if (sub === '/Form') {
            const bb = streamBytes(xo); if (!bb) break;
            const mtx = xo.dict.lookup(N('Matrix')); const fm = mtx instanceof PDFArray ? mtx.asArray().map(x => num(ctx.lookup(x))) : I;
            const xres = xo.dict.lookupMaybe(N('Resources'), PDFDict) || res;
            const sid = streams.length; streams[sid] = null; run(bb, xres, mul(fm, gs.ctm), sid, depth + 1);
            streams[sid].ref = xr; streams[sid].xobj = xo; streams[sid].parent = { sid: streamId, op: idx };
          }
          break;
        }
      }
    });
  }
  // page content: concatenate all content streams
  const contents = page.node.Contents(); let parts = [];
  if (contents instanceof PDFArray) contents.asArray().forEach(r => { const s = ctx.lookup(r); const b = s && streamBytes(s); if (b) parts.push(b); });
  else if (contents) { const b = streamBytes(contents); if (b) parts.push(b); }
  const total = parts.reduce((a, p) => a + p.length + 1, 0); const all = new Uint8Array(total); let off = 0;
  for (const p of parts) { all.set(p, off); off += p.length; all[off++] = 10; }
  const res = page.node.Resources();
  streams[0] = null; run(all, res, I, 0, 0); streams[0].page = true;
  return { glyphs, streams, images, blocks: buildBlocks(glyphs, pageIndex) };
}
// inline image (BI … ID <data> EI): its dictionary tokens and raw data
function inlineImage(bytes, o) {
  const b = bytes.subarray(o.start, o.end);
  let k = 2; while (k < b.length - 2 && !(b[k] === 73 && b[k + 1] === 68 && WS[b[k - 1]] && (WS[b[k + 2]] || k + 2 >= b.length))) k++;
  if (k >= b.length - 2) return null;
  const head = b.subarray(2, k); const wrapped = new Uint8Array(head.length + 7); wrapped.set([60, 60, 32]); wrapped.set(head, 3); wrapped.set([32, 62, 62, 32, 120], head.length + 2);
  const dict = parseContent(wrapped)[0]?.args?.[0]; if (!dict || dict.t !== 'd') return null;
  let e = b.length - 2; while (e > k && !(b[e] === 69 && b[e + 1] === 73)) e--;
  let de = e; while (de > k + 3 && WS[b[de - 1]]) de--;
  return { dict, data: b.slice(k + 3, Math.max(k + 3, de)) };
}

/* ================= grouping glyphs into editable blocks ================= */
function glyphGeom(g) {
  const m = g.m, sz = g.size; const scaleY = Math.hypot(m[2], m[3]), scaleX = Math.hypot(m[0], m[1]);
  const ox = m[4] + m[2] * g.Ts, oy = m[5] + m[3] * g.Ts;
  const dir = [m[0] / scaleX, m[1] / scaleX];
  return { ox, oy, dir, em: sz * scaleY, advU: g.adv * scaleX };
}
const isolatedForm = cp => { const b = String.fromCodePoint(cp).normalize('NFKC'); return b !== String.fromCodePoint(cp) && shapeIso(b) === cp; };
const shapeIso = b => { const v = [...logicalToVisual(b)]; return v.length === 1 ? v[0].codePointAt(0) : 0; };
const sameColor = (a, b) => a.rgb.every((v, i) => Math.abs(v - b.rgb[i]) < 0.02);
function buildBlocks(glyphs, pageIndex) {
  // 1. runs of glyphs that follow each other in the content stream
  const segs = []; let cur = null;
  for (const g of glyphs) {
    if (g.Tr === 3 || g.Tr === 7 || !g.size) { cur = null; continue; } // invisible / clip-only text is not editable
    const G = glyphGeom(g); g.G = G;
    if (cur) {
      const last = cur.glyphs[cur.glyphs.length - 1], L = last.G;
      const dx = G.ox - (L.ox + L.dir[0] * L.advU), dy = G.oy - (L.oy + L.dir[1] * L.advU);
      const along = dx * L.dir[0] + dy * L.dir[1], across = -dx * L.dir[1] + dy * L.dir[0];
      const same = g.font === last.font && Math.abs(G.em - L.em) < 0.05 * L.em && Math.abs(G.dir[0] - L.dir[0]) < 1e-3 && Math.abs(G.dir[1] - L.dir[1]) < 1e-3 && g.stream === last.stream && Math.abs(across) < 0.25 * L.em && along > -0.6 * L.em && along < 0.8 * L.em && sameColor(g, last);
      if (!same) cur = null;
    }
    if (!cur) { cur = { glyphs: [] }; segs.push(cur); }
    cur.glyphs.push(g);
  }
  // 2. assemble visual lines geometrically: producers of right-to-left text (and many report
  //    generators) emit glyphs out of reading order, so merge runs that share a baseline.
  const proj = (G, d) => [G.ox * d[0] + G.oy * d[1], -G.ox * d[1] + G.oy * d[0]]; // [along, across]
  const visAdv = g => g.G.advU > 0 ? g.G.advU : (g.ch && g.ch.trim() ? g.G.em * 0.45 : 0);
  const info = segs.map(sg => {
    const g0 = sg.glyphs[0], d = g0.G.dir; let a0 = Infinity, a1 = -Infinity;
    let aMinG = null, aMaxG = null;
    for (const g of sg.glyphs) { const [a] = proj(g.G, d); if (a < a0) { a0 = a; aMinG = g; } if (a + visAdv(g) > a1) { a1 = a + visAdv(g); aMaxG = g; } }
    // glyphs whose real advance is unknown (missing from the font's width table) get a wider join tolerance
    return { sg, g0, d, base: proj(g0.G, d)[1], a0, a1, em: g0.G.em, z0: aMinG && !(aMinG.G.advU > 0), z1: aMaxG && !(aMaxG.G.advU > 0) };
  }).sort((x, y) => (y.base - x.base) || (x.a0 - y.a0));
  // a line may mix fonts when it mixes scripts (an Arabic font next to a Latin one) or when a piece
  // is only punctuation/digits — those belong to the words around them, not to a box of their own
  const kindOf = gl => { const t = gl.map(g => g.ch || '').join(''); return hasRtl(t) ? 'r' : /\p{L}/u.test(t) ? 'l' : 'n'; };
  info.forEach(si => { si.kind = kindOf(si.sg.glyphs); });
  const latinish = k => k !== 'r';
  // bold / italic / link-coloured words inside a Latin sentence share the line (same baseline, touching)
  const styleRun = (l, si) => latinish(si.kind) && [...l.kinds].every(latinish) && Math.abs(l.base - si.base) < 0.12 * l.em && Math.abs(l.em - si.em) < 0.2 * l.em;
  const fontsOk = (l, si) => l.fonts.has(si.g0.font) || styleRun(l, si) || (Math.abs(l.em - si.em) < 0.15 * l.em && (l.kinds.has('n') && l.kinds.size === 1 || si.kind === 'n' || !l.kinds.has(si.kind) || (l.kinds.has('r') !== (si.kind === 'r'))));
  const lineGroups = [];
  for (const si of info) {
    const L = lineGroups.find(l => fontsOk(l, si) && l.g0.stream === si.g0.stream && Math.abs(l.em - si.em) < (l.fonts.has(si.g0.font) ? 0.05 : 0.2) * l.em && Math.abs(l.d[0] - si.d[0]) < 1e-3 && Math.abs(l.d[1] - si.d[1]) < 1e-3 && (sameColor(l.g0, si.g0) || styleRun(l, si)) && Math.abs(l.base - si.base) < 0.25 * l.em && si.a0 - l.a1 < (l.z1 ? 1.6 : 0.8) * l.em && l.a0 - si.a1 < (si.z1 ? 1.6 : 0.8) * l.em);
    if (L) { L.glyphs.push(...si.sg.glyphs); L.kinds.add(si.kind); L.fonts.add(si.g0.font); if (si.a0 < L.a0) { L.a0 = si.a0; L.z0 = si.z0; } if (si.a1 > L.a1) { L.a1 = si.a1; L.z1 = si.z1; } }
    else lineGroups.push({ glyphs: [...si.sg.glyphs], g0: si.g0, d: si.d, base: si.base, a0: si.a0, a1: si.a1, em: si.em, z0: si.z0, z1: si.z1, kinds: new Set([si.kind]), fonts: new Set([si.g0.font]) });
  }
  // 3. line records in visual (left-to-right) order, with logical text
  const lines = lineGroups.map(L => {
    const d = L.d; const gs = L.glyphs.map(g => ({ g, a: proj(g.G, d)[0] })).sort((x, y) => x.a - y.a).map(x => x.g);
    const units = []; // visual sequence of { ch, g } incl. inferred spaces
    // a line that writes real space characters separates its words with them: only a column-sized gap is a space then
    const realSpaces = gs.some(g => g.ch === ' ' && !g.Tr);
    for (let i = 1; i < gs.length; i++) { // measured advance of each glyph, from the start of the next glyph in the same word
      const p = gs[i - 1], g = gs[i]; if (!p.ch || !g.ch || !p.ch.trim() || !g.ch.trim() || p.font !== g.font || !p.size || p.Tr === 3) continue;
      const sc = p.adv > 0 && p.G.advU > 0 ? p.G.advU / p.adv : p.G.em / p.size; const dist = proj(g.G, d)[0] - proj(p.G, d)[0];
      const em = (dist / sc / (p.Th || 1) - (p.Tc || 0)) / p.size;
      if (em > 0.02 && em < 1.6) { const a = p.font.advSamples.get(p.code) || p.font.advSamples.set(p.code, []).get(p.code); if (a.length < 40) a.push(+em.toFixed(4)); }
    }
    gs.forEach((g, i) => {
      g.gapBefore = false;
      if (i) { const p = gs[i - 1]; const gap = proj(g.G, d)[0] - (proj(p.G, d)[0] + p.G.advU); const thr = realSpaces ? 0.9 : p.G.advU > 0 ? 0.18 : 0.7;
        // p is to the left of g: a connecting letter form on either side means the gap is inside a word
        if (gap > thr * g.G.em && p.ch !== ' ' && g.ch !== ' ' && !connectsLeft(g.ch) && !connectsRight(p.ch)) { g.gapBefore = true; units.push({ ch: ' ' }); } }
      units.push({ ch: g.ch && g.ch !== '\u0000' ? g.ch : '\uFFFD', g });
    });
    const visual = units.map(u => u.ch).join('');
    const unknown = units.filter(u => u.g && u.g.ch !== ' ' && (isUnknownChar(u.ch) || /[\u066E\u066F\u06A1]/.test(u.ch))).length;
    const rtl = hasRtl(visual);
    if (rtl && !unknown) { // learn which glyph code draws which contextual form of a letter
      const forms = formsForVisualGlyphs(units.map(u => u.ch));
      forms.forEach((cp, i) => { const u = units[i]; if (cp && u.g && !u.g.font.formMap.has(cp)) u.g.font.formMap.set(cp, u.g.code); });
    }
    const g0 = gs[0], gl = gs[gs.length - 1];
    // the line's main font: the one most of its letters use (a mixed line may start with "(" in another font)
    const cnt = new Map(); gs.forEach(g => { if (g.ch && /\p{L}/u.test(g.ch)) cnt.set(g.font, (cnt.get(g.font) || 0) + 1); });
    const mainFont = [...cnt.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || g0.font;
    const rgbMain = (gs.find(g => g.font === mainFont && g.ch && /\p{L}/u.test(g.ch)) || g0).rgb;
    return { glyphs: gs, units, rgbMain, visual, text: visual, rtl, mixed: rtl && hasLatin(visual), unknown, font: mainFont, fonts: new Set(gs.map(g => g.font)), size: g0.size, em: g0.G.em, dir: g0.G.dir, m0: g0.m, inv0: inv(g0.m), start: [g0.G.ox, g0.G.oy], end: [gl.G.ox + gl.G.dir[0] * visAdv(gl), gl.G.oy + gl.G.dir[1] * visAdv(gl)], g0, base: L.base };
  }).filter(l => l.text.trim()).sort((x, y) => (y.base - x.base) || (x.start[0] - y.start[0]));
  // 3b. paragraph direction of each line. Pure Arabic lines read right-to-left. A line that mixes
  //     Arabic and Latin takes the direction of the margin it is aligned to, or else the page's main
  //     direction — so "(شارع الملك فهد, Jeddah 23431" in an English form reads left-to-right.
  const horiz = l => Math.abs(l.dir[1]) < 1e-3 && l.dir[0] > 0;
  const edges = (pred, k) => lines.filter(l => horiz(l) && pred(l)).map(l => k === 0 ? Math.min(l.start[0], l.end[0]) : Math.max(l.start[0], l.end[0]));
  const ltrLefts = edges(l => !l.rtl, 0), rtlRights = edges(l => l.rtl && !l.mixed, 1);
  let rtlChars = 0, ltrChars = 0; lines.forEach(l => { for (const c of l.visual) { if (isRtlChar(c)) rtlChars++; else if (/\p{L}/u.test(c)) ltrChars++; } });
  const near = (arr, x) => arr.some(v => Math.abs(v - x) < 1.5);
  lines.forEach(l => {
    if (!l.rtl) { l.baseRtl = false; return; }
    if (!l.mixed) l.baseRtl = true;
    else {
      const L = near(ltrLefts, Math.min(l.start[0], l.end[0])), R = near(rtlRights, Math.max(l.start[0], l.end[0]));
      l.baseRtl = horiz(l) && L !== R ? R : rtlChars > ltrChars;
    }
    l.text = unshape(reorderLine(l.visual, l.baseRtl, false)).trim();
  });
  // first-word width of a line (for telling wrapped paragraphs from separate short lines)
  const firstWordW = l => { const gs = l.baseRtl ? [...l.glyphs].reverse() : l.glyphs; let w = 0; for (let i = 0; i < gs.length; i++) { const g = gs[i]; if (g.ch === ' ' || (i && (l.baseRtl ? gs[i - 1].gapBefore : g.gapBefore))) break; w += g.G.advU > 0 ? g.G.advU : g.G.em * 0.5; } return w; };
  // would the next line's first word have fitted at the end of this one? then the break was deliberate
  const hardBreak = (p, l) => {
    if (!horiz(p) || !horiz(l)) return false;
    const sp = 0.28 * l.em, need = sp + firstWordW(l);
    if (!p.baseRtl) { const x0 = Math.min(p.start[0], p.end[0]); const colR = Math.max(...lines.filter(o => horiz(o) && Math.abs(Math.min(o.start[0], o.end[0]) - x0) < 1.5).map(o => Math.max(o.start[0], o.end[0]))); return Math.max(p.start[0], p.end[0]) + need <= colR + 0.5; }
    const x1 = Math.max(p.start[0], p.end[0]); const colL = Math.min(...lines.filter(o => horiz(o) && Math.abs(Math.max(o.start[0], o.end[0]) - x1) < 1.5).map(o => Math.min(o.start[0], o.end[0])));
    return Math.min(p.start[0], p.end[0]) - need >= colL - 0.5;
  };
  // 4. merge consecutive lines into paragraphs (same style, aligned edge, regular leading)
  const blocks = [];
  for (const l of lines) {
    const near = (b, sameFont) => { const p = b.lines[b.lines.length - 1]; return (sameFont ? p.font === l.font : !p.baseRtl && !l.baseRtl && !l.rtl && !p.rtl && Math.abs(p.em - l.em) < 0.05 * p.em) && p.baseRtl === l.baseRtl && !b.closed && Math.abs(p.base - l.base) < 2 * l.em; };
    const b = blocks.find(b => near(b, true)) || blocks.find(b => near(b, false)) || null; // a line may open in bold (a run-in heading)
    if (b) {
      const p = b.lines[b.lines.length - 1]; const f0 = b.lines[0];
      const rel = apply(f0.inv0, l.start[0], l.start[1]), relP = apply(f0.inv0, p.start[0], p.start[1]);
      const relE = apply(f0.inv0, l.end[0], l.end[1]), relPE = apply(f0.inv0, p.end[0], p.end[1]);
      const lead = relP[1] - rel[1];
      const sameStyle = sameColor({ rgb: l.rgbMain }, { rgb: p.rgbMain }) && Math.abs(l.em - p.em) < 0.05 * p.em && Math.abs(l.dir[0] - p.dir[0]) < 1e-3 && l.g0.stream === p.g0.stream;
      const firstLead = b.lines.length > 1 ? b.lead : null;
      const x0 = apply(f0.inv0, f0.start[0], f0.start[1])[0];
      const sameLeft = b.lines.length > 1 ? Math.abs(rel[0] - apply(f0.inv0, b.lines[1].start[0], b.lines[1].start[1])[0]) < 0.5 * l.size : false;
      // a first-line indent: the second line starts a little left of the first, and the first reaches the right edge
      const indent = !l.baseRtl && b.lines.length === 1 && rel[0] < x0 - 0.5 * l.size && rel[0] > x0 - 4.5 * l.size && relE[0] <= relPE[0] + 0.6 * l.size;
      const aligned = l.baseRtl ? Math.abs(relE[0] - relPE[0]) < 0.6 * l.size : Math.abs(rel[0] - x0) < 0.5 * l.size || sameLeft || indent;
      const prevLen = Math.hypot(p.end[0] - p.start[0], p.end[1] - p.start[1]), maxLen = Math.max(...b.lines.map(x => Math.hypot(x.end[0] - x.start[0], x.end[1] - x.start[1])));
      if (sameStyle && aligned && lead > l.size * 0.95 && lead < l.size * 1.6 && (firstLead == null || Math.abs(lead - firstLead) < 0.15 * l.size) && prevLen > maxLen * 0.6 && prevLen > 14 * l.em && /\p{L}/u.test(p.text) && !/[:]$/.test(p.text.trim()) && !hardBreak(p, l)) {
        b.lines.push(l); b.lead ??= lead; continue;
      }
    }
    blocks.push({ lines: [l] });
  }
  blocks.forEach(b => {
    // the frame is the left-most glyph of the first line
    const l0 = b.lines[0], g = l0.glyphs[0];
    b.id = `${pageIndex}:${g.stream}:${g.op}:${g.gi}`;
    b.font = l0.font; b.size = l0.size; b.m0 = l0.m0; b.em = l0.em; b.dir = l0.dir; b.rtl = l0.baseRtl; b.hasRtl = b.lines.some(l => l.rtl); b.mixed = b.lines.some(l => l.mixed);
    b.unknown = b.lines.reduce((a, l) => a + l.unknown, 0);
    b.text = b.lines.map(l => l.text.trim()).reduce((acc, t) => !acc ? t : /-$/.test(acc) ? acc + t : acc + ' ' + t, '');
    b.multi = b.lines.length > 1;
    b.rgb = l0.rgbMain || g.rgb; b.lead = b.lead || l0.size * 1.2;
    blockRuns(b);
    const xs = b.lines.map(l => [apply(l0.inv0, l.start[0], l.start[1])[0], apply(l0.inv0, l.end[0], l.end[1])[0]]);
    b.left = Math.min(0, ...xs.map(x => x[0])); b.right = Math.max(...xs.map(x => x[1]));
    b.width = b.right - b.left;
    b.horizontalish = Math.abs(l0.dir[1]) < 1e-3 || Math.abs(l0.dir[0]) < 1e-3;
    b.x0 = Math.min(...b.lines.map(l => Math.min(l.start[0], l.end[0]))); b.x1 = Math.max(...b.lines.map(l => Math.max(l.start[0], l.end[0])));
  });
  // 5. which edge new text should grow from: the edge this block shares with other text on the page
  //    (a left margin, a right-aligned column of amounts, an Arabic right margin), else its direction
  blocks.forEach(b => {
    if (!horiz(b.lines[0])) return;
    const others = blocks.filter(o => o !== b && horiz(o.lines[0]));
    // an edge shared with text of the other direction says nothing (Arabic lines naturally end on the right)
    const L = others.filter(o => Math.abs(o.x0 - b.x0) < 1.5 && (!b.rtl || o.rtl || b.rtl === o.rtl)).length, R = others.filter(o => Math.abs(o.x1 - b.x1) < 1.5 && (b.rtl || !o.rtl)).length;
    // a single shared edge is often coincidence: ask for real evidence before growing text against its reading direction
    const numeric = /^[\s\d.,:%$€£¥+\-()\/]+$|^[A-Z]{3}\s?[\d.,]+$|^[\d.,]+\s?[A-Z]{3}$/.test(b.text.trim());
    if (b.rtl) { if (L > R && (L >= 2 || numeric)) b.anchor = 'left'; else if (R > L) b.anchor = 'right'; }
    else if (R > L && (R >= 2 || numeric)) b.anchor = 'right'; else if (L > R) b.anchor = 'left';
  });
  return blocks;
}

/* box of a block in PDF user space (array of corner points) */
export function blockQuads(b) {
  return b.lines.map(l => {
    const f = l.font, em = l.em, d = l.dir, nrm = [-d[1], d[0]];
    const asc = f.ascent * em, desc = f.descent * em;
    const s = l.start, e = l.end;
    return [[s[0] + nrm[0] * asc, s[1] + nrm[1] * asc], [e[0] + nrm[0] * asc, e[1] + nrm[1] * asc], [e[0] + nrm[0] * desc, e[1] + nrm[1] * desc], [s[0] + nrm[0] * desc, s[1] + nrm[1] * desc]];
  });
}

/* ================= writing ================= */
const fmt = x => { if (!isFinite(x)) return '0'; const r = Math.round(x * 10000) / 10000; return (Object.is(r, -0) ? 0 : r).toString(); };
const hex = arr => '<' + arr.map(b => b.toString(16).padStart(2, '0')).join('') + '>';
const enc = (enc, s) => new TextEncoder().encode(s);

function opBytes(o, src) { return src.subarray(o.start, o.end); }
function serializeArg(a) {
  if (a.t === '#') return fmt(a.v);
  if (a.t === 's') return hex([...a.v]);
  if (a.t === 'n') return '/' + a.v.replace(/[^\x21-\x7e]|[#()<>\[\]{}\/%]/g, c => '#' + c.charCodeAt(0).toString(16).padStart(2, '0'));
  if (a.t === 'a') return '[' + a.v.map(serializeArg).join(' ') + ']';
  if (a.t === 'b') return String(a.v);
  return 'null';
}
// Rebuild one text-showing operator with some glyphs removed (replaced by equivalent kerning so nothing else moves)
function rewriteShow(o, removeSet, glyphsOfOp) {
  const f = glyphsOfOp[0]?.font; if (!f) return null;
  const st = glyphsOfOp[0]; const size = st.size || 1;
  const items = o.op === 'TJ' ? (o.args[0]?.v || []) : [o.op === '"' ? o.args[2] : o.args[0]];
  const out = []; let gi = 0;
  const pushNum = n => { if (!n) return; const l = out[out.length - 1]; if (l && l.t === '#') l.v += n; else out.push({ t: '#', v: n }); };
  for (const it of items) {
    if (!it) continue;
    if (it.t === '#') { pushNum(it.v); continue; }
    if (it.t !== 's') continue;
    const bytesPer = f.twoByte ? 2 : 1; let keep = [];
    const flush = () => { if (keep.length) { out.push({ t: 's', v: Uint8Array.from(keep) }); keep = []; } };
    for (let k = 0; k + bytesPer <= it.v.length; k += bytesPer, gi++) {
      if (removeSet.has(gi)) {
        flush();
        const g = glyphsOfOp[gi]; const code = f.twoByte ? (it.v[k] << 8 | it.v[k + 1]) : it.v[k];
        const tx = f.width(code) * size + g.Tc + (!f.twoByte && code === 32 ? g.Tw : 0);
        pushNum(-tx / size * 1000);
      } else for (let j = 0; j < bytesPer; j++) keep.push(it.v[k + j]);
    }
    flush();
  }
  const arr = '[' + out.map(serializeArg).join(' ') + '] TJ';
  if (o.op === "'") return 'T* ' + arr;
  if (o.op === '"') return `${fmt(o.args[0].v)} Tw ${fmt(o.args[1].v)} Tc T* ${arr}`;
  return arr;
}

// The styles (font, size, colour) used inside a left-to-right block and which characters of b.text use
// each: b.styles = [{ font, size, rgb, g }], b.runs = [[start, length, styleIndex], …] (UTF-16 offsets)
const styleKey = g => `${g.font.key}|${g.size.toFixed(2)}|${g.rgb.map(v => v.toFixed(2)).join(',')}|${g.Tr || 0}`;
function blockRuns(b) {
  if (b.lines.some(l => l.rtl || l.unknown)) return;
  const keys = new Map(); const styles = []; const per = []; let text = '';
  const styleOf = g => { const k = styleKey(g); if (!keys.has(k)) { keys.set(k, styles.length); styles.push({ font: g.font, size: g.size, rgb: g.rgb, g }); } return keys.get(k); };
  const cg = [], cl = [], lineStart = [];
  b.lines.forEach((l, li) => {
    const chars = []; let last = null;
    for (const u of l.units) { const si = u.g ? styleOf(u.g) : last; const cs = [...u.ch]; cs.forEach((c, k) => chars.push([c, si ?? 0, u.g && k === 0 ? u.g : null])); if (u.g) last = si; }
    while (chars.length && !chars[0][0].trim()) chars.shift(); while (chars.length && !chars[chars.length - 1][0].trim()) chars.pop();
    if (li && text) { if (/-$/.test(text)) { } else { text += ' '; per.push(per[per.length - 1] ?? 0); cg.push(null); cl.push(li - 1); } }
    lineStart[li] = text.length;
    for (const [c, si, g] of chars) { text += c; for (let k = 0; k < c.length; k++) { per.push(si); cg.push(k === 0 ? g : null); cl.push(li); } }
  });
  if (text !== b.text) return; // text we can't map character by character
  const runs = []; per.forEach((si, i) => { const r = runs[runs.length - 1]; if (r && r[2] === si) r[1]++; else runs.push([i, 1, si]); });
  b.styles = styles; b.runs = runs; b.cg = cg; b.cl = cl; b.lineStart = lineStart; b.mixedStyle = styles.length > 1;
  // justified paragraph: every line but the last reaches the right edge
  if (b.lines.length > 1) {
    const inv0 = b.lines[0].inv0; const ends = b.lines.map(l => apply(inv0, l.end[0], l.end[1])[0]); const R = Math.max(...ends);
    b.justified = ends.slice(0, -1).every(x => R - x < 0.6 * b.lines[0].size) && R - ends[ends.length - 1] > 1.5 * b.lines[0].size;
  }
}
// map new text onto the old text's styles: unchanged beginning and end keep theirs, typed text takes the style before it
export function diffRuns(oldText, oldRuns, newText) {
  const per = []; for (const [s0, n, si] of oldRuns) for (let k = 0; k < n; k++) per[s0 + k] = si;
  let a = 0; while (a < oldText.length && a < newText.length && oldText[a] === newText[a]) a++;
  let z = 0; while (z < oldText.length - a && z < newText.length - a && oldText[oldText.length - 1 - z] === newText[newText.length - 1 - z]) z++;
  const out = [];
  for (let i = 0; i < newText.length; i++) {
    let si;
    if (i < a) si = per[i]; else if (i >= newText.length - z) si = per[oldText.length - (newText.length - i)];
    else si = a > 0 ? per[a - 1] : per[oldText.length - z] ?? per[0];
    out.push(si ?? 0);
  }
  const runs = []; out.forEach((si, i) => { const r = runs[runs.length - 1]; if (r && r[2] === si) r[1]++; else runs.push([i, 1, si]); });
  return runs;
}
function wrapText(text, measure, maxW) {
  const out = [];
  for (const para of text.split('\n')) {
    if (!maxW || measure(para) <= maxW) { out.push(para); continue; }
    const words = para.split(/(\s+)/); let line = '';
    for (const w of words) {
      const t = line + w;
      if (line && measure(t.trimEnd()) > maxW && w.trim()) { out.push(line.trimEnd()); line = w; }
      else line = t;
    }
    out.push(line.trimEnd());
  }
  return out;
}

const STD = { sans: ['Helvetica', 'HelveticaBold', 'HelveticaOblique', 'HelveticaBoldOblique'], serif: ['TimesRoman', 'TimesRomanBold', 'TimesRomanItalic', 'TimesRomanBoldItalic'], mono: ['Courier', 'CourierBold', 'CourierOblique', 'CourierBoldOblique'] };
export function fallbackKey(f, o = {}) {
  const fam = o.family === 'serif' || (o.family == null && f.serif) ? 'serif' : o.family === 'mono' || (o.family == null && f.mono) ? 'mono' : 'sans';
  const b = o.bold ?? f.bold, it = o.italic ?? f.italic;
  return STD[fam][(b ? 1 : 0) + (it ? 2 : 0)];
}

/**
 * Apply text edits to a pdf-lib document in place.
 * edits: { [blockId]: { text, align?, size?, color?:[r,g,b], font?: 'original'|'sans'|'serif'|'mono', bold?, italic? } }
 * Returns a report: { substituted: [{blockId, chars}], pages: Set }
 */
// learned glyph identities by font name: { [code]: [letterForm, width] }
const learnedGlyphs = new Map();
const learnedKey = s => String(s || '').replace(/^[A-Z]{6}\+/, '').replace(/[^a-z0-9]/gi, '').toLowerCase();
export function setLearnedGlyphs(byName) { for (const [name, map] of Object.entries(byName || {})) { const k = learnedKey(name); learnedGlyphs.set(k, { ...(learnedGlyphs.get(k) || {}), ...map }); } }
export function learnedGlyphCount(name) { return Object.keys(learnedGlyphs.get(learnedKey(name)) || {}).length; }
const formRegistry = new WeakMap();
const formsOf = doc => formRegistry.get(doc) || formRegistry.set(doc, new Map()).get(doc);
const advRegistry = new WeakMap();
const advOf = doc => advRegistry.get(doc) || advRegistry.set(doc, new Map()).get(doc);
// The editor can supply the real font (uploaded / installed) or the closest open-licence match for a
// PDF font whose embedded copy lacks letters: fn(fontInfo, { bold, arabic }) → { bytes, fk?, label, key, exact?, sx?, sy?, dy? } | null
let fontResolver = null;
export function setFontResolver(fn) { fontResolver = fn; }
async function resolveFont(f, o) { if (!fontResolver || !f) return null; try { return await fontResolver(f, o); } catch (e) { console.warn('font resolver', e); return null; } }
async function embedSource(doc, src, page, fontNames) {
  doc.__folioUni ||= {}; const key = 'src:' + (src.key || src.label);
  if (!doc.__folioUni[key]) {
    doc.registerFontkit(window.fontkit);
    doc.__folioUni[key] = { font: await doc.embedFont(src.bytes, { subset: false }), fk: src.fk || window.fontkit.create(src.bytes), label: src.label, exact: !!src.exact, sx: src.sx || 1, sy: src.sy || 1, dy: src.dy || 0, bold: src.bold || 0 };
  }
  const u = doc.__folioUni[key]; const tag = u.font.ref.tag;
  u.name = fontNames.get(tag) || fontNames.set(tag, page.node.newFontDictionary('FolioM' + String(src.key || 'x').replace(/[^A-Za-z0-9]/g, '').slice(0, 24), u.font.ref).asString().slice(1)).get(tag);
  return u;
}

export async function applyTextEdits(doc, edits, analyses) {
  const report = { substituted: [], pages: new Set() };
  const byPage = {};
  for (const id of Object.keys(edits)) { if (/:img\d+$/.test(id)) continue; const p = +id.split(':')[0]; (byPage[p] ||= []).push(id); }
  const pages = doc.getPages(); const ctx = doc.context; const stdFonts = {};
  // Arabic edits: learn every letter shape the document's fonts already contain, on every page
  if (pages.length <= 80 && Object.values(edits).some(e => e && (hasRtl(e.text || '') || e.dir === 'rtl')))
    pages.forEach((pg, i) => { if (!analyses[i]) try { analyses[i] = analyzePage(doc, pg, { pageIndex: i }); } catch { } });
  for (const [pi, ids] of Object.entries(byPage)) {
    const page = pages[+pi]; if (!page) continue;
    const an = analyses[pi] || (analyses[pi] = analyzePage(doc, page, { pageIndex: +pi }));
    const blocks = ids.map(id => an.blocks.find(b => b.id === id)).filter(Boolean); if (!blocks.length) continue;
    report.pages.add(+pi);
    // 3. new text drawing operations (appended on top, wrapped so page state can't leak in)
    let add = ''; const fontNames = new Map();
    for (const b of blocks) {
      const e = edits[b.id];
      const f = b.font; const g0 = b.lines[0].glyphs[0];
      const ox = e.dx || 0, oy = e.dy || 0;
      // Moved / recoloured / resized but the words are unchanged: re-place the ORIGINAL glyphs exactly
      // (same font program, same codes, same spacing) — works even for fonts that hide their letters.
      if ((e.text == null || e.text === b.text) && e.font == null && e.bold == null && e.italic == null) {
        const k = (e.size || b.size) / b.size; const [bx, by] = b.lines[0].start;
        const nameOf = g => !g.xobj && g.fontName ? g.fontName : g.font.ref ? (fontNames.get(g.font.ref.tag) || fontNames.set(g.font.ref.tag, page.node.newFontDictionary('Folio' + (g.font.cleanName.replace(/[^A-Za-z0-9]/g, '') || 'F'), g.font.ref).asString().slice(1)).get(g.font.ref.tag)) : null;
        const nm = nameOf(g0);
        if (nm && b.lines.every(l => l.glyphs.every(nameOf))) {
          add += `\nq\nBT\n${(e.color || null) ? e.color.map(fmt).join(' ') + ' rg' : g0.fill && !g0.xobj && !g0.fillCS ? (() => { const a = g0.fill.args.map(x => fmt(x.v)).join(' '); return a + ' ' + g0.fill.op; })() : (g0.rgb || [0, 0, 0]).map(fmt).join(' ') + ' rg'}\n`;
          if (g0.Tr && g0.Tr !== 3) add += `${g0.Tr} Tr\n`;
          let cur = null, curCol = null;
          for (const l of b.lines) for (const g of l.glyphs) {
            if (!e.color && b.styles) { const c = g.rgb.map(fmt).join(' ') + ' rg'; if (c !== curCol) { add += c + '\n'; curCol = c; } }
            const st = `/${nameOf(g)} ${fmt(g.size)} Tf ${fmt(g.Th * 100)} Tz ${fmt(g.Ts)} Ts`;
            if (st !== cur) { add += st + '\n'; cur = st; }
            const m = g.m; const tm = [m[0] * k, m[1] * k, m[2] * k, m[3] * k, bx + (m[4] - bx) * k + ox, by + (m[5] - by) * k + oy];
            add += `${tm.map(fmt).join(' ')} Tm ${hex(g.font.twoByte ? [g.code >> 8, g.code & 255] : [g.code])} Tj\n`;
          }
          add += 'ET\nQ\n';
          continue;
        }
      }
      const text = (e.text ?? b.text).replace(/\r/g, '');
      if (!text.trim()) continue;
      if (b.styles && !e.dir && !hasRtl(text) && (e.font == null || e.font === 'original')) { add += await writeStyled(doc, page, b, e, text, fontNames, stdFonts, report); continue; }
      const size = e.size || b.size; const useOrig = (e.font || 'original') === 'original' && e.bold == null && e.italic == null;
      // font resources on the page for the original font (needed when the text came from a form XObject or different resource name)
      let origName = null;
      if (useOrig && !g0.xobj && g0.fontName) origName = g0.fontName;
      else if (useOrig && f.ref) origName = fontNames.get(f.ref.tag) || fontNames.set(f.ref.tag, page.node.newFontDictionary('Folio' + (f.cleanName.replace(/[^A-Za-z0-9]/g, '') || 'F'), f.ref).asString().slice(1)).get(f.ref.tag);
      const fbKey = fallbackKey(f, { family: e.font && e.font !== 'original' ? e.font : undefined, bold: e.bold, italic: e.italic });
      const getStd = async () => {
        if (!stdFonts[fbKey]) stdFonts[fbKey] = { font: await doc.embedFont(StandardFonts[fbKey]) };
        const sf = stdFonts[fbKey]; const tag = sf.font.ref.tag;
        sf.name = fontNames.get(tag) || fontNames.set(tag, page.node.newFontDictionary('Folio' + fbKey, sf.font.ref).asString().slice(1)).get(tag);
        return sf;
      };
      // split text into runs of (original font | fallback)
      const Th = g0.Th, Tc = g0.Tc, Tw = g0.Tw;
      const missing = new Set();
      const std = await getStd();
      std.cs ||= new Set(std.font.getCharacterSet());
      const stdOk = ch => std.cs.has(ch.codePointAt(0));
      // characters outside the standard fonts' Latin set use an embedded Unicode font of the same style
      let uni = null;
      // documents set in Liberation (or its twins Arimo/Tinos/Cousine) get missing letters from the very same font
      let preferLib = /^(Liberation(Sans|Serif|Mono)|Arimo|Tinos|Cousine)/i.test(f.cleanName) && (!e.font || e.font === 'original');
      // the genuine font (uploaded or installed) draws whatever the embedded subset lacks
      if (useOrig) { const src = await resolveFont(f, { bold: f.bold, arabic: false }); if (src?.exact) { uni = await embedSource(doc, src, page, fontNames); preferLib = true; } }
      if (!uni && [...text].some(ch => ch.trim() && !isRtlChar(ch) && !/[\u0660-\u0669\u06F0-\u06F9]/.test(ch) && !(useOrig && origName && f.encode(ch) != null) && (preferLib || !stdOk(ch)))) uni = await getUnicodeFont(doc, fbKey, page, fontNames);
      let ar = null;
      const cache = new Map();
      // Arabic fallback words are laid out by the font's own shaping engine (GSUB + GPOS) and every
      // glyph is placed at its computed offset, so joins, dots and marks land exactly right.
      const arToken = logical => {
        // a matched (not exact) font is scaled and shifted to the original's proportions
        const sx = ar.sx || 1, sy = ar.sy || 1, k = size / ar.fk.unitsPerEm * Th * sx, kv = size / ar.fk.unitsPerEm * sy, lift = (ar.dy || 0) * size;
        const run = ar.fk.layout(logical);
        ar.font.encodeText(logical); // registers the glyphs so their widths are written to the PDF
        const glyphs = run.glyphs.map((g, i) => ({ id: g.id, dx: run.positions[i].xOffset * k, dy: run.positions[i].yOffset * kv + lift, adv: run.positions[i].xAdvance * k }));
        return { kind: 'ar', text: logical, glyphs, w: glyphs.reduce((a, g) => a + g.adv, 0) };
      };
      const charInfo = ch => {
        if (cache.has(ch)) return cache.get(ch); let r;
        if (useOrig && origName && (r = f.encode(ch)) != null) r = { kind: 'orig', code: r, w: (f.trueWidth(r) * size + Tc + (!f.twoByte && r === 32 ? Tw : 0)) * Th };
        else {
          if (useOrig && ch.trim()) missing.add(ch);
          if (preferLib && uni && uni.fk.hasGlyphForCodePoint(ch.codePointAt(0))) r = { kind: 'uni', w: (uni.font.widthOfTextAtSize(ch, size) + Tc) * Th };
          else if (stdOk(ch)) r = { kind: 'std', w: (std.font.widthOfTextAtSize(ch, size) + Tc) * Th };
          else if (uni && uni.fk.hasGlyphForCodePoint(ch.codePointAt(0))) r = { kind: 'uni', w: (uni.font.widthOfTextAtSize(ch, size) + Tc) * Th };
          else if (ar && ar.fk.hasGlyphForCodePoint(ch.codePointAt(0))) r = arToken(ch);
          else r = { kind: 'std', ch: '?', w: (std.font.widthOfTextAtSize('?', size) + Tc) * Th };
        }
        cache.set(ch, r); return r;
      };
      // right-to-left text: shape, order visually, and keep each Arabic word in ONE font so letters stay joined
      const baseRtl = e.dir ? e.dir === 'rtl' : (b.unknown && !b.mixed ? (b.rtl || hasRtl(text)) : b.rtl);
      const rtl = baseRtl || hasRtl(text);
      const wantBold = e.bold ?? (f.bold || /medium|semi|demi|heavy|black/i.test(f.cleanName));
      // load an Arabic stand-in only if some word can't be drawn with the document's own glyphs
      const arNeeded = () => {
        if (!(useOrig && origName)) return true;
        const vis = [...reorderLine(shape(text.replace(/\n/g, ' ')), baseRtl, true)];
        for (let i = 0; i < vis.length;) {
          if (isRtlChar(vis[i])) { let j = i; while (j < vis.length && isRtlChar(vis[j])) j++; if (vis.slice(i, j).some(ch => f.encode(ch) == null)) return true; i = j; }
          else { const ch = vis[i]; if (ch.trim() && f.encode(ch) == null && !stdOk(ch) && /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFEFF]/.test(ch)) return true; i++; }
        }
        return false;
      };
      if ((rtl || [...text].some(ch => isRtlChar(ch) || /[\u0660-\u0669\u06F0-\u06F9\u060C\u061B\u061F]/.test(ch))) && arNeeded()) ar = await getArabicFont(doc, wantBold, page, fontNames, useOrig ? f : null);
      const tokenize = ln => {
        if (!rtl) return [...ln].map(ch => ({ ...charInfo(ch), src: ch }));
        const vis = [...reorderLine(shape(ln), baseRtl, true)]; const toks = [];
        for (let i = 0; i < vis.length;) {
          if (isRtlChar(vis[i])) {
            let j = i; while (j < vis.length && isRtlChar(vis[j])) j++;
            const word = vis.slice(i, j); const codes = useOrig && origName ? word.map(ch => f.encode(ch)) : [];
            if (codes.length && codes.every(c => c != null)) word.forEach((ch, k) => toks.push({ kind: 'orig', code: codes[k], w: (f.trueWidth(codes[k]) * size + Tc) * Th, src: ch }));
            else {
              const logical = unshape(word.slice().reverse().join(''));
              if (useOrig) [...logical].forEach(c => missing.add(c));
              toks.push(arToken(logical));
            }
            i = j;
          } else { toks.push({ ...charInfo(vis[i]), src: vis[i] }); i++; }
        }
        return toks;
      };
      const measure = s => tokenize(s).reduce((a, t) => a + t.w, 0);
      const lines = wrapText(text, measure, b.multi ? b.width * (size / b.size) * 1.001 : 0);
      const color = e.color || b.rgb || [0, 0, 0];
      // text-space frame of the first line: M0 = Tm × CTM at first glyph (size-independent)
      const M = [...g0.m]; M[4] += ox; M[5] += oy; const align = e.align || (b.multi ? null : b.anchor) || (baseRtl ? 'right' : 'left');
      add += `\nq\n${[...M].map(fmt).join(' ')} cm\nBT\n${color.map(fmt).join(' ')} rg\n${fmt(Th * 100)} Tz\n${fmt(Tc)} Tc\n${fmt(g0.Ts)} Ts\n`;
      if (g0.Tr && g0.Tr !== 3) add += `${g0.Tr} Tr\n`;
      lines.forEach((ln, li) => {
        const toks = tokenize(ln); const lw = toks.reduce((a, t) => a + t.w, 0); const full = b.width * (size / b.size);
        const L = (b.left || 0) * (size / b.size);
        const dx = L + (align === 'center' ? (full - lw) / 2 : align === 'right' ? full - lw : 0);
        const dy = -li * b.lead * (size / b.size);
        let pen = dx; let curFont = null, buf = [], runW = 0;
        const flush = () => {
          if (!buf.length) return;
          add += `1 0 0 1 ${fmt(pen)} ${fmt(dy)} Tm `;
          if (curFont === 'orig') {
            const bytesOf = c => f.twoByte ? [c >> 8, c & 255] : [c];
            const fix = buf.map(c => f.trueWidth(c) - f.width(c));
            if (fix.some(x => Math.abs(x) > 1e-4)) add += `/${origName} ${fmt(size)} Tf ${fmt(Tw)} Tw [${buf.map((c, i) => hex(bytesOf(c)) + (Math.abs(fix[i]) > 1e-4 ? ` ${fmt(-fix[i] * 1000)} ` : '')).join('')}] TJ\n`;
            else add += `/${origName} ${fmt(size)} Tf ${fmt(Tw)} Tw ${hex(buf.flatMap(bytesOf))} Tj\n`;
          }
          else if (curFont === 'uni') add += `/${uni.name} ${fmt(size)} Tf 0 Tw ${uni.font.encodeText(buf.join('')).toString()} Tj\n`;
          else add += `/${std.name} ${fmt(size)} Tf 0 Tw ${std.font.encodeText(buf.join('')).toString()} Tj\n`;
          pen += runW; buf = []; runW = 0;
        };
        for (const t of toks) {
          if (t.kind === 'ar') {
            flush();
            // ActualText keeps the word searchable/copyable even where shaped glyphs have no Unicode of their own
            const utf16 = [...t.text].flatMap(c => { const u = c.codePointAt(0); return u > 0xFFFF ? [0xD800 + ((u - 0x10000) >> 10), 0xDC00 + ((u - 0x10000) & 0x3FF)] : [u]; });
            add += `/Span <</ActualText <FEFF${utf16.map(u => u.toString(16).padStart(4, '0')).join('')}>>> BDC\n/${ar.name} ${fmt(size)} Tf 0 Tw 0 Tc\n`;
            // a slightly lighter matched font is thickened to the original's stroke weight (fill + same-colour outline)
            if (ar.bold && !g0.Tr) add += `${color.map(fmt).join(' ')} RG ${fmt(ar.bold * size)} w 2 Tr\n`;
            const tsx = fmt(ar.sx || 1), tsy = fmt(ar.sy || 1);
            for (const g of t.glyphs) { add += `${tsx} 0 0 ${tsy} ${fmt(pen + g.dx)} ${fmt(dy + g.dy)} Tm <${g.id.toString(16).padStart(4, '0')}> Tj\n`; pen += g.adv; }
            add += `${ar.bold && !g0.Tr ? '0 Tr\n' : ''}EMC\n${fmt(Tc)} Tc\n`; curFont = null; continue;
          }
          if (t.kind !== curFont) { flush(); curFont = t.kind; }
          buf.push(t.kind === 'orig' ? t.code : t.ch || t.src); runW += t.w;
        }
        flush();
      });
      add += 'ET\nQ\n';
      if (missing.size && useOrig) report.substituted.push({ blockId: b.id, chars: [...new Set([...missing].filter(c => c.trim()))].join(''), fallback: ar && [...missing].some(isRtlChar) ? ar.label : uni && (preferLib || [...missing].some(ch => !stdOk(ch))) ? uni.label : fbKey, font: f.cleanName });
    }
    writeRemovals(doc, page, an, blocks.flatMap(b => b.lines.flatMap(l => l.glyphs)), add);
  }
  return report;
}

/* Left-to-right text whose block mixes styles (bold words, links, a second font): every character is
   drawn in its run's own font, size and colour; text wraps to the paragraph's width. */
async function writeStyled(doc, page, b, e, text, fontNames, stdFonts, report) {
  // the document's natural word gap (in em), measured where it left gaps instead of space characters
  let natSpace = 0.3;
  if (b.cg) {
    const gaps = []; const last = []; const nl = b.lines.length - 1;
    for (let i = 1; i < b.text.length - 1; i++) {
      if (b.text[i] !== ' ' || b.cg[i]) continue; const p = b.cg[i - 1], q = b.cg[i + 1];
      if (!p || !q || b.cl[i - 1] !== b.cl[i + 1] || !p.G || !q.G || !(p.G.advU > 0)) continue;
      const w = p.font.width(p.code); if (!(w > 0)) continue;
      const ex = p.G.ox + p.G.dir[0] * p.G.advU, ey = p.G.oy + p.G.dir[1] * p.G.advU;
      const em = Math.hypot(q.G.ox - ex, q.G.oy - ey) / p.G.advU * w * (p.size ? 1 : 1);
      if (em > 0.05 && em < 1.5) (b.cl[i] === nl ? last : gaps).push(em);
    }
    const med = v => v.sort((x, y) => x - y)[v.length >> 1];
    const v = last.length ? med(last) : gaps.length ? med(gaps) : 0.3;
    natSpace = Math.min(0.5, Math.max(0.2, v));
  }
  const k = e.size ? e.size / b.size : 1;
  const runs = e.runs && e.runs.reduce((a, r) => a + r[1], 0) === text.length ? e.runs : diffRuns(b.text, b.runs, text);
  const ctxs = [];
  const ctxFor = async si => {
    if (ctxs[si]) return ctxs[si];
    const S = b.styles[si] || b.styles[0]; const f = S.font, g = S.g; const size = S.size * k;
    const bold = e.bold ?? null, italic = e.italic ?? null; const useOrig = bold == null && italic == null;
    let origName = null;
    if (useOrig && !g.xobj && g.fontName) origName = g.fontName;
    else if (useOrig && f.ref) origName = fontNames.get(f.ref.tag) || fontNames.set(f.ref.tag, page.node.newFontDictionary('Folio' + (f.cleanName.replace(/[^A-Za-z0-9]/g, '') || 'F'), f.ref).asString().slice(1)).get(f.ref.tag);
    const fbKey = fallbackKey(f, { bold: bold ?? undefined, italic: italic ?? undefined });
    if (!stdFonts[fbKey]) stdFonts[fbKey] = { font: await doc.embedFont(StandardFonts[fbKey]) };
    const std = stdFonts[fbKey]; std.name = fontNames.get(std.font.ref.tag) || fontNames.set(std.font.ref.tag, page.node.newFontDictionary('Folio' + fbKey, std.font.ref).asString().slice(1)).get(std.font.ref.tag);
    std.cs ||= new Set(std.font.getCharacterSet());
    let uni = null, preferLib = /^(Liberation(Sans|Serif|Mono)|Arimo|Tinos|Cousine)/i.test(f.cleanName);
    if (useOrig) { const src = await resolveFont(f, { bold: f.bold, arabic: false }); if (src?.exact) { uni = await embedSource(doc, src, page, fontNames); preferLib = true; } }
    const need = [...text].some(ch => ch.trim() && !(useOrig && origName && f.encode(ch) != null) && (preferLib || !std.cs.has(ch.codePointAt(0))));
    if (!uni && need) uni = await getUnicodeFont(doc, fbKey, page, fontNames);
    const Th = g.Th, Tc = g.Tc * k, Tw = g.Tw * k; const missing = new Set(); const cache = new Map();
    const info = ch => {
      if (cache.has(ch)) return cache.get(ch); let r, c;
      if (ch === ' ' && useOrig && origName) { // fonts like TeX's have no space glyph: a word gap is just an advance
        c = f.encode(' '); const u = c != null ? f.uni(c) : null; const tw = c != null ? f.trueWidth(c) : 0;
        if (c == null || (u !== ' ' && u !== '\u00a0' && u !== '\t') || tw < 0.12 || tw > 0.7) { r = { kind: 'gap', w: (natSpace * size + Tc + Tw) * Th }; cache.set(ch, r); return r; }
      }
      if (useOrig && origName && (c = f.encode(ch)) != null) r = { kind: 'orig', code: c, w: (f.trueWidth(c) * size + Tc + (!f.twoByte && c === 32 ? Tw : 0)) * Th };
      else {
        if (useOrig && ch.trim()) missing.add(ch);
        if (preferLib && uni && uni.fk.hasGlyphForCodePoint(ch.codePointAt(0))) r = { kind: 'uni', w: (uni.font.widthOfTextAtSize(ch, size) + Tc) * Th };
        else if (std.cs.has(ch.codePointAt(0))) r = { kind: 'std', w: (std.font.widthOfTextAtSize(ch, size) + Tc) * Th };
        else if (uni && uni.fk.hasGlyphForCodePoint(ch.codePointAt(0))) r = { kind: 'uni', w: (uni.font.widthOfTextAtSize(ch, size) + Tc) * Th };
        else r = { kind: 'std', ch: '?', w: (std.font.widthOfTextAtSize('?', size) + Tc) * Th };
      }
      cache.set(ch, r); return r;
    };
    return ctxs[si] = { si, f, g, size, Th, Tc, Tw, origName, std, uni, info, missing, color: e.color || S.rgb, fbKey, preferLib };
  };
  // characters with their style
  const per = []; for (const [s0, n, si] of runs) for (let i = 0; i < n; i++) per[s0 + i] = si;
  const chars = []; let off = 0;
  for (const ch of text) { const si = per[off] ?? 0; chars.push({ ch, si, i: off }); off += ch.length; }
  for (const c of chars) c.ctx = await ctxFor(c.si);
  const tokOf = c => c.ch === '\n' ? { nl: true, src: '\n', w: 0, ctx: c.ctx } : { ...c.ctx.info(c.ch), src: c.ch, ctx: c.ctx };

  // geometry in the block's frame (text space of its first glyph)
  const g0 = b.lines[0].glyphs[0]; const M0 = g0.m, I0 = inv(M0);
  const loc = (x, y) => apply(I0, x, y);
  const nameOf = g => !g.xobj && g.fontName ? g.fontName : g.font.ref ? (fontNames.get(g.font.ref.tag) || fontNames.set(g.font.ref.tag, page.node.newFontDictionary('Folio' + (g.font.cleanName.replace(/[^A-Za-z0-9]/g, '') || 'F'), g.font.ref).asString().slice(1)).get(g.font.ref.tag)) : null;
  const gStart = g => loc(g.G.ox, g.G.oy);
  const gEnd = g => { const wf = g.font.width(g.code); const a = g.G.advU * (wf > 0 ? g.font.trueWidth(g.code) / wf : 1); return loc(g.G.ox + g.G.dir[0] * a, g.G.oy + g.G.dir[1] * a); };
  const lineY = li => li < b.lines.length ? gStart(b.lines[li].glyphs[0])[1] : gStart(b.lines[0].glyphs[0])[1] - li * b.lead * k;
  const lineX = li => li < b.lines.length ? Math.min(...b.lines[li].glyphs.map(g => gStart(g)[0])) : (b.lines.length > 1 ? Math.min(...b.lines[1].glyphs.map(g => gStart(g)[0])) : b.left * k);
  const right = Math.max(...b.lines.map(l => Math.max(...l.glyphs.map(g => gEnd(g)[0]))));
  const align = e.align || (b.multi ? (b.justified ? 'justify' : 'left') : b.anchor === 'right' ? 'right' : 'left');
  // re-use the document's own glyphs, at their exact positions, for text that hasn't changed
  const exact = k === 1 && e.bold == null && e.italic == null && !e.color && b.cg && b.cg.length === b.text.length && !(e.align && e.align !== 'left');
  const old = b.text; let a = 0; while (a < old.length && a < text.length && old[a] === text[a]) a++;
  let z = 0; while (z < old.length - a && z < text.length - a && old[old.length - 1 - z] === text[text.length - 1 - z]) z++;
  if (e.runs) { // a style change inside the kept part means it isn't kept
    const oldPer = []; for (const [s0, n, si] of b.runs) for (let i = 0; i < n; i++) oldPer[s0 + i] = si;
    let i = 0; while (i < a && oldPer[i] === per[i]) i++; a = i;
  }
  let add = `\nq\n${[...M0.slice(0, 4), M0[4] + (e.dx || 0), M0[5] + (e.dy || 0)].map(fmt).join(' ')} cm\nBT\n`;
  if (g0.Tr && g0.Tr !== 3) add += `${g0.Tr} Tr\n`;
  let st = { font: null, col: null, tz: null, ts: null, tc: null, tw: null };
  const state = (fontSel, col, tz, ts, tc, tw) => {
    if (col !== st.col) { add += col + '\n'; st.col = col; }
    if (tz !== st.tz) { add += `${fmt(tz)} Tz\n`; st.tz = tz; }
    if (ts !== st.ts) { add += `${fmt(ts)} Ts\n`; st.ts = ts; }
    if (tc !== st.tc) { add += `${fmt(tc)} Tc\n`; st.tc = tc; }
    if (tw !== st.tw) { add += `${fmt(tw)} Tw\n`; st.tw = tw; }
    if (fontSel !== st.font) { add += fontSel + '\n'; st.font = fontSel; }
  };
  const replay = (g, dx = 0) => {
    const tm = mul(g.m, I0); tm[4] += dx;
    state(`/${nameOf(g)} ${fmt(g.size)} Tf`, g.rgb.map(fmt).join(' ') + ' rg', g.Th * 100, g.Ts, g.Tc, g.Tw);
    add += `${tm.map(fmt).join(' ')} Tm ${hex(g.font.twoByte ? [g.code >> 8, g.code & 255] : [g.code])} Tj\n`;
  };
  const emitTokens = (toks, x, y, extraPerSpace = 0) => {
    let pen = x, buf = [], cur = null, runW = 0;
    const flush = () => {
      if (!buf.length) return; const c = cur.ctx; const col = c.color.map(fmt).join(' ') + ' rg';
      add += `1 0 0 1 ${fmt(pen)} ${fmt(y)} Tm `;
      if (cur.kind === 'orig') {
        state(`/${c.origName} ${fmt(c.size)} Tf`, col, c.Th * 100, c.g.Ts, c.Tc, c.Tw);
        const f = c.f; const bytesOf = q => f.twoByte ? [q >> 8, q & 255] : [q]; const fix = buf.map(q => f.trueWidth(q) - f.width(q));
        add += fix.some(q => Math.abs(q) > 1e-4) ? `[${buf.map((q, i) => hex(bytesOf(q)) + (Math.abs(fix[i]) > 1e-4 ? ` ${fmt(-fix[i] * 1000)} ` : '')).join('')}] TJ\n` : `${hex(buf.flatMap(bytesOf))} Tj\n`;
      } else if (cur.kind === 'uni') { state(`/${c.uni.name} ${fmt(c.size)} Tf`, col, c.Th * 100, c.g.Ts, c.Tc, 0); add += `${c.uni.font.encodeText(buf.join('')).toString()} Tj\n`; }
      else { state(`/${c.std.name} ${fmt(c.size)} Tf`, col, c.Th * 100, c.g.Ts, c.Tc, 0); add += `${c.std.font.encodeText(buf.join('')).toString()} Tj\n`; }
      pen += runW; buf = []; runW = 0;
    };
    for (const t of toks) {
      if ((t.src === ' ' && extraPerSpace) || t.kind === 'gap') { flush(); pen += t.w + (t.src === ' ' ? extraPerSpace : 0); cur = null; continue; }
      if (!cur || t.kind !== cur.kind || t.ctx !== cur.ctx) { flush(); cur = t; }
      buf.push(t.kind === 'orig' ? t.code : t.ch || t.src); runW += t.w;
    }
    flush(); return pen;
  };
  const width = toks => toks.reduce((s, t) => s + t.w, 0);
  // greedy wrap of tokens; first line has `firstAvail`, the rest `availOf(n)`
  const wrap = (toks, firstAvail, availOf) => {
    const out = []; let line = [], lw = 0, word = [], ww = 0, avail = firstAvail;
    const end = hard => { while (line.length && line[line.length - 1].src === ' ') { lw -= line[line.length - 1].w; line.pop(); } out.push({ toks: line, hard }); line = []; lw = 0; avail = availOf(out.length); };
    const put = () => { if (!word.length) return; if (avail && (line.length || out.length === 0) && lw + ww > avail + 0.01 && (line.length || firstAvail < availOf(1))) { end(false); while (word.length && word[0].src === ' ') { ww -= word[0].w; word.shift(); } } line.push(...word); lw += ww; word = []; ww = 0; };
    for (const t of toks) { if (t.nl) { put(); end(true); continue; } if (t.src === ' ') put(); word.push(t); ww += t.w; }
    put(); out.push({ toks: line, hard: true }); return out;
  };
  // an edit that fits on its own line touches only that line (what a careful human editor would do)
  let local = null;
  if (exact && align !== 'center' && !(align === 'right' && !b.multi) && a < old.length + 1 && b.cl) {
    let a2 = a, e2 = old.length - z; if (e2 < a2) e2 = a2;
    while (a2 > 0 && b.cg[a2] && b.cg[a2 - 1] === b.cg[a2]) a2--;
    while (e2 < old.length && e2 > 0 && b.cg[e2] && b.cg[e2 - 1] === b.cg[e2]) e2++;
    const ja = b.cl[Math.min(a2, old.length - 1)];
    const idx = []; for (let i = 0; i < old.length; i++) if (b.cl[i] === ja && b.cg[i]) idx.push(i);
    const lo = idx[0], hi = idx[idx.length - 1];
    const nE = text.length - (old.length - e2), seg = text.slice(a2, nE);
    if (idx.length && a2 >= lo && a2 <= hi + 1 && (e2 === a2 ? a2 <= hi + 1 : b.cl[e2 - 1] === ja) && !seg.includes('\n')) {
      const newToks = chars.filter(c => c.i >= a2 && c.i < nE).map(tokOf); const newW = width(newToks);
      const last = b.cg[hi], pre = a2 > lo ? b.cg[a2 - 1] : null;
      let pen = b.cg[a2] && a2 <= hi ? gStart(b.cg[a2])[0] : pre ? gEnd(pre)[0] : lineX(ja);
      if (!b.cg[a2] && pre && a2 <= hi) { const nx = idx.find(i => i > a2); if (nx != null && e2 > a2 && e2 <= nx) pen = gEnd(pre)[0]; }
      const sufIdx = idx.filter(i => i >= e2); const suf = [...new Set(sufIdx.map(i => b.cg[i]))];
      const oldEnd = e2 > a2 && b.cg[e2 - 1] ? gEnd(b.cg[e2 - 1])[0] : suf.length && e2 > a2 ? gStart(suf[0])[0] : pen;
      const delta = pen + newW - oldEnd; const lineEnd = gEnd(last)[0];
      const isLast = ja === b.lines.length - 1; const em = (g0.size || 10) * k;
      const sh = new Map(); let ok = true;
      if (align === 'justify' && !isLast && suf.length) {
        // keep the line flush right by taking the change out of the word gaps that follow it
        const gapsAt = []; let n = 0; for (let i = e2; i <= hi; i++) { if (old[i] === ' ' && (i > e2 || e2 > a2)) n++; gapsAt[i] = n; }
        if (!n) ok = Math.abs(delta) < 0.02 * em; else {
          const per = delta / n;
          // the narrowest word gap left must still read as a gap (TeX shrinks to about two thirds)
          let minGap = Infinity; for (let i = e2; i <= hi; i++) if (old[i] === ' ' && !b.cg[i]) { const p = b.cg[i - 1], q = b.cg[i + 1]; if (p && q && b.cl[i + 1] === ja) minGap = Math.min(minGap, gStart(q)[0] - gEnd(p)[0]); }
          if (!isFinite(minGap)) minGap = natSpace * em;
          ok = minGap - per >= 0.62 * natSpace * em && minGap - per <= 2.2 * natSpace * em + 0.5 * em;
          for (const i of sufIdx) if (!sh.has(b.cg[i])) sh.set(b.cg[i], delta - per * gapsAt[i]);
        }
      } else {
        for (const g of suf) sh.set(g, delta);
        if (b.multi && (suf.length ? lineEnd + delta : pen + newW) > right + 0.5 * em) ok = false;
      }
      if (ok) local = { ja, a2, e2, sh, newToks, pen };
    }
  }
  if (exact && align === 'right' && !b.multi) {
    // right-aligned (amounts, dates in a column): the unchanged end stays put, new text grows to the left
    const keepFrom = old.length - z; const kept = []; for (let i = keepFrom; i < old.length; i++) if (b.cg[i]) kept.push(b.cg[i]);
    const anchor = kept.length ? gStart(kept[0])[0] : gEnd(b.lines[0].glyphs[b.lines[0].glyphs.length - 1])[0];
    const toks = chars.filter(c => c.i < text.length - z).map(tokOf);
    emitTokens(toks, anchor - width(toks), lineY(0));
    kept.forEach(g => replay(g));
  } else if (local) {
    // the change stays within one line: every other glyph keeps its exact place, the rest of that line slides
    const { ja, a2, e2, sh, newToks, pen } = local;
    const seen = new Set();
    for (let i = 0; i < old.length; i++) { const g = b.cg[i]; if (!g || seen.has(g)) continue; seen.add(g); if (b.cl[i] === ja && i >= a2) { if (i >= e2) replay(g, sh.get(g) || 0); } else replay(g); }
    emitTokens(newToks, pen, lineY(ja));
  } else if (exact && align !== 'center') {
    // everything before the change keeps its exact place; the rest is laid out from there
    const j = a >= old.length ? b.lines.length - 1 : b.cl[a];
    const keptGlyphs = []; for (let i = 0; i < a; i++) if (b.cg[i] && (b.cl[i] < j || i < a)) keptGlyphs.push(b.cg[i]);
    keptGlyphs.forEach(g => replay(g));
    const onJ = keptGlyphs.filter(g => b.cl[b.cg.indexOf(g)] === j);
    let pen = onJ.length ? gEnd(onJ[onJ.length - 1])[0] : lineX(j);
    const rest = chars.filter(c => c.i >= a).map(tokOf);
    if (onJ.length && a > 0 && old[a - 1] === ' ' && !b.cg[a - 1]) { const sp = rest.length ? rest[0].ctx.info(' ') : chars[0].ctx.info(' '); pen += sp.w; }
    const maxR = b.multi ? right * 1.0005 : 0;
    const lines = wrap(rest, maxR ? maxR - pen : 0, n => maxR ? maxR - lineX(j + n) : 0);
    lines.forEach((ln, n) => {
      const x = n === 0 ? pen : lineX(j + n); const lw = width(ln.toks);
      const spaces = ln.toks.filter(t => t.src === ' ').length;
      const extra = align === 'justify' && !ln.hard && spaces ? Math.max(0, (right - x - lw) / spaces) : 0;
      emitTokens(ln.toks, x, lineY(j + n), extra);
    });
  } else {
    // new size, style or centring: the whole block is laid out again
    const toks = chars.map(tokOf); const L = lineX(0);
    const lines = wrap(toks, b.multi ? right - L : 0, n => b.multi ? right - lineX(n) : 0);
    lines.forEach((ln, n) => {
      const lw = width(ln.toks); const full = right - L; const x = lineX(n);
      const dx = align === 'center' ? (full - lw) / 2 : align === 'right' ? full - lw : 0;
      const spaces = ln.toks.filter(t => t.src === ' ').length;
      const extra = align === 'justify' && !ln.hard && spaces ? Math.max(0, (right - x - lw) / spaces) : 0;
      emitTokens(ln.toks, (align === 'center' || align === 'right' ? L : x) + dx, n < b.lines.length && k === 1 ? lineY(n) : lineY(0) - n * b.lead * k, extra);
    });
  }
  add += 'ET\nQ\n';
  for (const c of ctxs.filter(Boolean)) if (c.missing.size) report.substituted.push({ blockId: b.id, chars: [...c.missing].join(''), fallback: c.uni && (c.preferLib || [...c.missing].some(ch => !c.std.cs.has(ch.codePointAt(0)))) ? c.uni.label : c.fbKey, font: c.f.cleanName });
  return add;
}

/**
 * True redaction of text: removes every glyph whose centre falls inside one of the
 * rectangles (PDF user space [x0,y0,x1,y1]) from the page's content streams.
 * areas: { [pageIndex]: [[x0,y0,x1,y1], ...] }. Returns number of glyphs removed.
 */
export function redactAreas(doc, areas) {
  const pages = doc.getPages(); const ctx = doc.context; let removed = 0;
  for (const [pi, rects] of Object.entries(areas)) {
    const page = pages[+pi]; if (!page || !rects.length) continue;
    const an = analyzePage(doc, page, { pageIndex: +pi });
    const hit = an.glyphs.filter(g => {
      const G = g.G || glyphGeom(g); const nrm = [-G.dir[1], G.dir[0]];
      const cx = G.ox + G.dir[0] * G.advU / 2 + nrm[0] * G.em * 0.3, cy = G.oy + G.dir[1] * G.advU / 2 + nrm[1] * G.em * 0.3;
      return rects.some(([x0, y0, x1, y1]) => cx >= Math.min(x0, x1) && cx <= Math.max(x0, x1) && cy >= Math.min(y0, y1) && cy <= Math.max(y0, y1));
    });
    if (!hit.length) continue;
    removed += hit.length;
    writeRemovals(doc, page, an, hit, '');
  }
  return removed;
}

function writeRemovals(doc, page, an, glyphList, appended) {
  const ctx = doc.context;
  const rm = new Map();
  for (const g of glyphList) { const s = rm.get(g.stream) || rm.set(g.stream, new Map()).get(g.stream); (s.get(g.op) || s.set(g.op, new Set()).get(g.op)).add(g.gi); }
  const glyphIndex = new Map(); for (const g of an.glyphs) { const k = g.stream + ':' + g.op; (glyphIndex.get(k) || glyphIndex.set(k, []).get(k))[g.gi] = g; }
  const newStreams = {};
  for (const [sid, opsMap] of rm) {
    const S = an.streams[sid]; const src = S.bytes; const pieces = []; let pos = 0;
    for (const oi of [...opsMap.keys()].sort((a, b) => a - b)) {
      const o = S.ops[oi]; const rewritten = rewriteShow(o, opsMap.get(oi), glyphIndex.get(sid + ':' + oi) || []);
      if (rewritten == null) continue;
      pieces.push(src.subarray(pos, o.start), new TextEncoder().encode(rewritten)); pos = o.end;
    }
    pieces.push(src.subarray(pos));
    const out = new Uint8Array(pieces.reduce((a, p) => a + p.length, 0)); let off = 0; for (const p of pieces) { out.set(p, off); off += p.length; }
    newStreams[sid] = out;
  }
  for (const [sid, bytes] of Object.entries(newStreams)) {
    const S = an.streams[sid]; if (S.page) continue;
    const ns = ctx.flateStream(bytes, {}); for (const [k, v] of S.xobj.dict.entries()) if (!['/Filter', '/DecodeParms', '/Length'].includes(k.asString())) ns.dict.set(k, v);
    ctx.assign(S.ref, ns);
  }
  const pageBytes = newStreams[0] || an.streams[0].bytes;
  const head = new TextEncoder().encode('q\n'), tail = new TextEncoder().encode('\nQ\n' + appended);
  const all = new Uint8Array(head.length + pageBytes.length + tail.length); all.set(head, 0); all.set(pageBytes, head.length); all.set(tail, head.length + pageBytes.length);
  page.node.set(N('Contents'), ctx.obj([ctx.register(ctx.flateStream(all))]));
}

/* ================= images: edit in place, redact pixels ================= */
const te = s => new TextEncoder().encode(s);
const cat = parts => { const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
// name a new image/form XObject in the resources used by content stream `sid`
function addXObject(doc, page, an, sid, ref, prefix = 'FolioIm') {
  const ctx = doc.context; const S = an.streams[sid];
  if (sid === 0 || !S.res) return page.node.newXObject(prefix, ref).asString().slice(1);
  let xd = S.res.lookupMaybe(N('XObject'), PDFDict); if (!xd) { xd = ctx.obj({}); S.res.set(N('XObject'), xd); }
  let i = 1, nm; do nm = prefix + i++; while (xd.has(N(nm))); xd.set(N(nm), ref); return nm;
}
// Applies byte-range replacements to content streams. Edited form XObjects are cloned (so other
// pages that share the form are untouched) and their parent's Do is pointed at the clone.
// A private copy of a resource dictionary whose XObject list keeps only the names the content still
// draws — so a deleted or redacted original is no longer reachable and is dropped from the saved file.
function prunedResources(ctx, res, bytes) {
  if (!(res instanceof PDFDict)) return res;
  const used = new Set(parseContent(bytes).filter(o => o.op === 'Do').map(o => o.args[0]?.v));
  const r = res.clone(ctx); const xd = r.lookupMaybe(N('XObject'), PDFDict); if (!xd) return r;
  const x2 = xd.clone(ctx); for (const [k] of x2.entries()) if (!used.has(k.asString().slice(1))) x2.delete(k);
  r.set(N('XObject'), x2); return r;
}
function commitStreamEdits(doc, page, an, reps) {
  const ctx = doc.context;
  const splice = (bytes, list) => { list.sort((a, b) => a.start - b.start); const parts = []; let pos = 0; for (const r of list) { if (r.start < pos) continue; parts.push(bytes.subarray(pos, r.start), r.bytes); pos = r.end; } parts.push(bytes.subarray(pos)); return cat(parts); };
  for (; ;) {
    const sids = [...reps.keys()].filter(s => s !== 0); if (!sids.length) break;
    const sid = sids.sort((a, b) => an.streams[b].depth - an.streams[a].depth)[0];
    const S = an.streams[sid]; const bytes = splice(S.bytes, reps.get(sid)); reps.delete(sid);
    const ns = ctx.flateStream(bytes, {}); for (const [k, v] of S.xobj.dict.entries()) if (!['/Filter', '/DecodeParms', '/Length'].includes(k.asString())) ns.dict.set(k, v);
    if (S.res) ns.dict.set(N('Resources'), prunedResources(ctx, S.res, bytes));
    const ref = ctx.register(ns); const par = S.parent; const nm = addXObject(doc, page, an, par.sid, ref, 'FolioFm');
    const po = an.streams[par.sid].ops[par.op];
    (reps.get(par.sid) || reps.set(par.sid, []).get(par.sid)).push({ start: po.start, end: po.end, bytes: te(`/${nm} Do`) });
  }
  if (reps.has(0)) {
    const bytes = splice(an.streams[0].bytes, reps.get(0));
    page.node.set(N('Contents'), ctx.obj([ctx.register(ctx.flateStream(bytes))]));
    const res = page.node.Resources(); if (res) page.node.set(N('Resources'), prunedResources(ctx, res, bytes));
  }
}
const embeddedCache = new WeakMap();
async function embedDataUrl(doc, key, url) {
  const cache = embeddedCache.get(doc) || embeddedCache.set(doc, {}).get(doc); if (cache[key]) return cache[key];
  const bytes = Uint8Array.from(atob(url.split(',')[1]), c => c.charCodeAt(0));
  const img = /^data:image\/jpe?g/.test(url) ? await doc.embedJpg(bytes) : await doc.embedPng(bytes);
  return cache[key] = img.ref;
}
/** Image edits, keyed '<page>:img<n>': { m:[a b c d e f] new image matrix in page space, clip:[u0 v0 u1 v1] in image space, img: key of replacement in imageData, del } */
export async function applyImageEdits(doc, edits, imageData = {}) {
  const byPage = {};
  for (const [id, e] of Object.entries(edits)) { const mm = /^(\d+):img\d+$/.exec(id); if (mm) (byPage[mm[1]] ||= []).push([id, e]); }
  const pages = doc.getPages();
  for (const [pi, list] of Object.entries(byPage)) {
    const page = pages[+pi]; if (!page) continue;
    const an = analyzePage(doc, page, { pageIndex: +pi }); const reps = new Map();
    for (const [id, e] of list) {
      const rec = an.images.find(r => r.id === id); if (!rec) continue;
      const S = an.streams[rec.stream]; const o = S.ops[rec.op]; let body;
      if (e.del) body = new Uint8Array(0);
      else {
        let draw = S.bytes.subarray(o.start, o.end);
        if (e.img && imageData[e.img]) draw = te(`/${addXObject(doc, page, an, rec.stream, await embedDataUrl(doc, e.img, imageData[e.img]))} Do`);
        const D = e.m ? mul(e.m, inv(rec.m)) : null; const c = e.clip;
        body = cat([te(`q\n${D ? D.map(fmt).join(' ') + ' cm\n' : ''}${c ? `${fmt(c[0])} ${fmt(c[1])} ${fmt(c[2] - c[0])} ${fmt(c[3] - c[1])} re W n\n` : ''}`), draw, te('\nQ')]);
      }
      (reps.get(rec.stream) || reps.set(rec.stream, []).get(rec.stream)).push({ start: o.start, end: o.end, bytes: body });
    }
    if (reps.size) commitStreamEdits(doc, page, an, reps);
  }
}
/** Corner points of an image (after its clip) in page space */
export function imageQuad(m, clip) { const [u0, v0, u1, v1] = clip || [0, 0, 1, 1]; return [[u0, v0], [u1, v0], [u1, v1], [u0, v1]].map(([u, v]) => apply(m, u, v)); }
/**
 * True redaction of images: pixels under the rectangles are overwritten in the image data itself
 * (not just covered). areas: { [pageIndex]: [[x0,y0,x1,y1,[r,g,b]?], ...] }
 */
export async function redactImages(doc, areas, { pdfjsDoc = null } = {}) {
  const { decodeImage, encodeImage } = await import('./pdfimage.js');
  const pages = doc.getPages(); const report = { images: 0, failed: 0 };
  for (const [pi, rects0] of Object.entries(areas)) {
    const page = pages[+pi]; if (!page || !rects0.length) continue;
    const rects = rects0.map(([x0, y0, x1, y1, col]) => ({ x0: Math.min(x0, x1), y0: Math.min(y0, y1), x1: Math.max(x0, x1), y1: Math.max(y0, y1), col: col || [1, 1, 1] }));
    const an = analyzePage(doc, page, { pageIndex: +pi }); const reps = new Map(); let pj = null;
    for (const rec of an.images) {
      const q = imageQuad(rec.m); const xs = q.map(p => p[0]), ys = q.map(p => p[1]);
      const hits = rects.filter(r => Math.max(...xs) > r.x0 && Math.min(...xs) < r.x1 && Math.max(...ys) > r.y0 && Math.min(...ys) < r.y1);
      if (!hits.length) continue;
      let px;
      try { if (pdfjsDoc && !pj) pj = await pdfjsDoc.getPage(+pi + 1); px = await decodeImage(doc, rec, { pdfjsPage: pj, ordinal: rec.ord }); }
      catch (e) { console.warn('redact image', rec.id, e); report.failed++; continue; }
      const W = px.w, H = px.h, im = inv(rec.m); let changed = false;
      for (const r of hits) {
        const uv = [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]].map(([x, y]) => apply(im, x, y));
        const us = uv.map(p => p[0]), vs = uv.map(p => p[1]);
        const xa = Math.max(0, Math.floor(Math.min(...us) * W)), xb = Math.min(W - 1, Math.ceil(Math.max(...us) * W));
        const ya = Math.max(0, Math.floor((1 - Math.max(...vs)) * H)), yb = Math.min(H - 1, Math.ceil((1 - Math.min(...vs)) * H));
        const col = r.col.map(c => Math.round(c * 255));
        for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
          // keep only pixels that overlap the rectangle (exact for rotated/skewed images)
          let inside = false;
          for (const [ox, oy] of [[0.5, 0.5], [0, 0], [1, 0], [0, 1], [1, 1]]) { const [ux, uy] = apply(rec.m, (x + ox) / W, 1 - (y + oy) / H); if (ux >= r.x0 && ux <= r.x1 && uy >= r.y0 && uy <= r.y1) { inside = true; break; } }
          if (!inside) continue; changed = true; const p = y * W + x;
          if (px.mask) px.mask[p] = 0; else { px.rgba[p * 4] = col[0]; px.rgba[p * 4 + 1] = col[1]; px.rgba[p * 4 + 2] = col[2]; px.rgba[p * 4 + 3] = 255; }
        }
      }
      if (!changed) continue;
      const ref = await encodeImage(doc, px, { jpeg: !px.mask && (px.desc?.filters || []).includes('DCTDecode') });
      const nm = addXObject(doc, page, an, rec.stream, ref); const o = an.streams[rec.stream].ops[rec.op];
      (reps.get(rec.stream) || reps.set(rec.stream, []).get(rec.stream)).push({ start: o.start, end: o.end, bytes: te(`/${nm} Do`) });
      report.images++;
    }
    if (reps.size) commitStreamEdits(doc, page, an, reps);
  }
  return report;
}

/* Metric-compatible Unicode fallback fonts (Liberation, SIL OFL), loaded only when needed */
const LIB = { Helvetica: 'LiberationSans-Regular', HelveticaBold: 'LiberationSans-Bold', HelveticaOblique: 'LiberationSans-Italic', HelveticaBoldOblique: 'LiberationSans-BoldItalic', TimesRoman: 'LiberationSerif-Regular', TimesRomanBold: 'LiberationSerif-Bold', TimesRomanItalic: 'LiberationSerif-Italic', TimesRomanBoldItalic: 'LiberationSerif-BoldItalic', Courier: 'LiberationMono-Regular', CourierBold: 'LiberationMono-Bold', CourierOblique: 'LiberationMono-Italic', CourierBoldOblique: 'LiberationMono-BoldItalic' };
const libBytes = {};
async function getUnicodeFont(doc, key, page, fontNames) {
  const file = LIB[key];
  libBytes[file] ||= fetch(new URL(`../vendor/fonts/${file}.ttf`, import.meta.url)).then(r => { if (!r.ok) throw new Error('font ' + file); return r.arrayBuffer(); }).then(b => new Uint8Array(b));
  const bytes = await libBytes[file];
  doc.__folioUni ||= {};
  if (!doc.__folioUni[file]) { doc.registerFontkit(window.fontkit); doc.__folioUni[file] = { font: await doc.embedFont(bytes, { subset: false }), fk: window.fontkit.create(bytes), label: file.replace('-', ' ') }; }
  const u = doc.__folioUni[file]; const tag = u.font.ref.tag;
  u.name = fontNames.get(tag) || fontNames.set(tag, page.node.newFontDictionary('Folio' + file.replace(/[^A-Za-z]/g, ''), u.font.ref).asString().slice(1)).get(tag);
  return u;
}

async function getArabicFont(doc, bold, page, fontNames, orig) {
  const src = orig ? await resolveFont(orig, { bold, arabic: true }) : null;
  if (src) return embedSource(doc, src, page, fontNames);
  const file = bold ? 'NotoSansArabic-Bold' : 'NotoSansArabic-Regular';
  libBytes[file] ||= fetch(new URL(`../vendor/fonts/${file}.ttf`, import.meta.url)).then(r => { if (!r.ok) throw new Error('font ' + file); return r.arrayBuffer(); }).then(b => new Uint8Array(b));
  const bytes = await libBytes[file];
  doc.__folioUni ||= {};
  if (!doc.__folioUni[file]) { doc.registerFontkit(window.fontkit); doc.__folioUni[file] = { font: await doc.embedFont(bytes, { subset: false }), fk: window.fontkit.create(bytes), label: bold ? 'Noto Sans Arabic Bold' : 'Noto Sans Arabic' }; }
  const u = doc.__folioUni[file]; const tag = u.font.ref.tag;
  u.name = fontNames.get(tag) || fontNames.set(tag, page.node.newFontDictionary('Folio' + file.replace(/[^A-Za-z]/g, ''), u.font.ref).asString().slice(1)).get(tag);
  return u;
}
