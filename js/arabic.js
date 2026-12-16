// Arabic-script support for the text engine: joining (contextual shaping) to presentation
// forms, lam-alef ligatures, normalisation back to base letters, and a compact bidi model
// that converts between the visual order PDFs store and the logical order people type.

// base letter -> [isolated, final, initial, medial] presentation forms (0 = form doesn't exist)
const F = {};
const four = (cp, iso) => (F[cp] = [iso, iso + 1, iso + 2, iso + 3]);
const two = (cp, iso) => (F[cp] = [iso, iso + 1, 0, 0]);
F[0x0621] = [0xFE80, 0, 0, 0];
two(0x0622, 0xFE81); two(0x0623, 0xFE83); two(0x0624, 0xFE85); two(0x0625, 0xFE87); four(0x0626, 0xFE89);
two(0x0627, 0xFE8D); four(0x0628, 0xFE8F); two(0x0629, 0xFE93); four(0x062A, 0xFE95); four(0x062B, 0xFE99);
four(0x062C, 0xFE9D); four(0x062D, 0xFEA1); four(0x062E, 0xFEA5); two(0x062F, 0xFEA9); two(0x0630, 0xFEAB);
two(0x0631, 0xFEAD); two(0x0632, 0xFEAF); four(0x0633, 0xFEB1); four(0x0634, 0xFEB5); four(0x0635, 0xFEB9);
four(0x0636, 0xFEBD); four(0x0637, 0xFEC1); four(0x0638, 0xFEC5); four(0x0639, 0xFEC9); four(0x063A, 0xFECD);
four(0x0641, 0xFED1); four(0x0642, 0xFED5); four(0x0643, 0xFED9); four(0x0644, 0xFEDD); four(0x0645, 0xFEE1);
four(0x0646, 0xFEE5); four(0x0647, 0xFEE9); two(0x0648, 0xFEED); two(0x0649, 0xFEEF); four(0x064A, 0xFEF1);
// Persian / Urdu
four(0x067E, 0xFB56); four(0x0686, 0xFB7A); two(0x0698, 0xFB8A); four(0x06AF, 0xFB92); four(0x06A9, 0xFB8E);
four(0x06CC, 0xFBFC); four(0x0679, 0xFB66); two(0x0688, 0xFB88); two(0x0691, 0xFB8C); two(0x06BA, 0xFB9E);
four(0x06BE, 0xFBAA); four(0x06C1, 0xFBA6); two(0x06D2, 0xFBAE); four(0x06BB, 0xFBA0); two(0x06C0, 0xFBA4);
const LAM_ALEF = { 0x0622: 0xFEF5, 0x0623: 0xFEF7, 0x0625: 0xFEF9, 0x0627: 0xFEFB };
// presentation form → which sides it connects on (for telling letter gaps from word gaps)
const FORM_SIDE = new Map();
for (const f of Object.values(F)) { if (f[1]) FORM_SIDE.set(f[1], 'R'); if (f[2]) FORM_SIDE.set(f[2], 'L'); if (f[3]) FORM_SIDE.set(f[3], 'LR'); }
for (const v of Object.values(LAM_ALEF)) FORM_SIDE.set(v + 1, 'R');
/** Does this (visual) glyph connect to the glyph on its left / its right? */
export const connectsLeft = ch => !!ch && (FORM_SIDE.get(ch.codePointAt(0)) || '').includes('L') || ch === '\u0640';
export const connectsRight = ch => !!ch && (FORM_SIDE.get(ch.codePointAt(0)) || '').includes('R') || ch === '\u0640';

const TATWEEL = 0x0640;
// joining type: D dual, R right, C causing, T transparent, U none
export function joinType(cp) {
  if (cp === TATWEEL || cp === 0x200D) return 'C';
  if ((cp >= 0x064B && cp <= 0x065F) || cp === 0x0670 || (cp >= 0x06D6 && cp <= 0x06ED)) return 'T';
  const f = F[cp]; if (!f) return 'U';
  return f[2] ? 'D' : f[1] ? 'R' : 'U';
}
const joinsLeft = t => t === 'D' || t === 'C';  // can connect to the following letter
const joinsRight = t => t === 'D' || t === 'R' || t === 'C';

/** Shape logical Arabic text into presentation forms (logical order kept). */
export function shape(text) {
  const cps = [...text].map(c => c.codePointAt(0)); const out = [];
  const typeAt = i => joinType(cps[i]);
  const prevJ = i => { for (let k = i - 1; k >= 0; k--) { const t = typeAt(k); if (t !== 'T') return t; } return 'U'; };
  const nextJ = i => { for (let k = i + 1; k < cps.length; k++) { const t = typeAt(k); if (t !== 'T') return t; } return 'U'; };
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i], t = typeAt(i);
    if (t === 'U' || t === 'T' || t === 'C' || !F[cp]) { out.push(String.fromCodePoint(cp)); continue; }
    const jp = joinsLeft(prevJ(i));
    // lam + alef ligature
    if (cp === 0x0644) { let k = i + 1; while (k < cps.length && typeAt(k) === 'T') k++; if (LAM_ALEF[cps[k]]) { out.push(String.fromCodePoint(LAM_ALEF[cps[k]] + (jp ? 1 : 0))); for (let m = i + 1; m < k; m++) out.push(String.fromCodePoint(cps[m])); i = k; continue; } }
    const jn = t === 'D' && joinsRight(nextJ(i));
    const f = F[cp]; const form = jp && jn ? f[3] : jp ? f[1] : jn ? f[2] : f[0];
    out.push(String.fromCodePoint(form || f[0]));
  }
  return out.join('');
}

/** Presentation forms -> base letters (NFKC only on the Arabic presentation blocks). */
export function unshape(s) {
  return s.replace(/[ﭐ-﷿ﹰ-﻿]/g, c => c.normalize('NFKC'));
}

const isPUA = cp => (cp >= 0xE000 && cp <= 0xF8FF) || cp >= 0xF0000;
export function isRtlChar(ch) {
  const cp = ch.codePointAt(0);
  if ((cp >= 0x0660 && cp <= 0x0669) || (cp >= 0x06F0 && cp <= 0x06F9)) return false; // digits are LTR-ordered
  return (cp >= 0x0590 && cp <= 0x08FF) || (cp >= 0xFB1D && cp <= 0xFDFF) || (cp >= 0xFE70 && cp <= 0xFEFF);
}
export const isUnknownChar = ch => !ch || isPUA(ch.codePointAt(0)) || ch === '�';
const isDigit = ch => /[0-9٠-٩۰-۹]/.test(ch);
const isLtrStrong = ch => /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]/.test(ch) || isDigit(ch);
const MIRROR = { '(': ')', ')': '(', '[': ']', ']': '[', '{': '}', '}': '{', '<': '>', '>': '<', '«': '»', '»': '«' };

export const hasRtl = s => [...s].some(isRtlChar);

/**
 * Reorder a single line between logical and visual order for a right-to-left paragraph.
 * The transform is its own inverse: runs of left-to-right material (Latin words, numbers
 * incl. their separators like 1,010.41 or 2026-10-17) keep their internal order, everything
 * else is reversed and brackets are mirrored. Unknown/private-use glyphs count as RTL.
 */
export function reorderRtl(s) {
  const ch = [...s]; const units = []; let i = 0;
  while (i < ch.length) {
    if (isLtrStrong(ch[i])) {
      let j = i + 1, last = i;
      while (j < ch.length) {
        if (isLtrStrong(ch[j])) { last = j; j++; continue; }
        // neutrals inside an LTR run (spaces between Latin words, separators inside numbers)
        if (/[\s.,:\/\-–+%'’_@#&*]/.test(ch[j]) && !isRtlChar(ch[j])) { j++; continue; }
        break;
      }
      units.push(ch.slice(i, last + 1).join('')); i = last + 1;
    } else { units.push(MIRROR[ch[i]] || ch[i]); i++; }
  }
  return units.reverse().join('');
}

const isLtrLetter = ch => /[A-Za-zÀ-ɏͰ-ϿЀ-ӿ]/.test(ch);
/**
 * Reorder a line inside a LEFT-to-right paragraph (an English document with Arabic in it).
 * Stretches between Latin letters that contain Arabic are reversed (brackets mirrored, numbers
 * kept in reading order); everything else stays put. Neutrals at a stretch's edges belong to
 * the surrounding left-to-right text. A number right after Arabic belongs to the Arabic
 * (it shows on its left), so toVisual and the reverse treat that edge asymmetrically.
 */
export function reorderLtrBase(s, toVisual) {
  const ch = [...s]; const out = []; let i = 0;
  const flip = seg => {
    const units = []; let k = 0;
    while (k < seg.length) {
      if (isDigit(seg[k])) { let j = k + 1; while (j < seg.length && (isDigit(seg[j]) || (/[.,:\/\-]/.test(seg[j]) && isDigit(seg[j + 1] || '')))) j++; units.push(seg.slice(k, j).join('')); k = j; }
      else { units.push(MIRROR[seg[k]] || seg[k]); k++; }
    }
    return units.reverse().join('');
  };
  while (i < ch.length) {
    if (isLtrLetter(ch[i])) { out.push(ch[i]); i++; continue; }
    let j = i; while (j < ch.length && !isLtrLetter(ch[j])) j++;
    const seg = ch.slice(i, j);
    const rIdx = seg.map((c, k) => isRtlChar(c) ? k : -1).filter(k => k >= 0);
    if (!rIdx.length) { out.push(...seg); i = j; continue; }
    let a = rIdx[0], b = rIdx[rIdx.length - 1];
    const extend = (from, step) => { let k = from + step, best = from; while (k >= 0 && k < seg.length && !isRtlChar(seg[k])) { if (isDigit(seg[k])) best = k; else if (!/[\s.,:\/\-]/.test(seg[k])) break; k += step; } return best; };
    if (toVisual) b = extend(b, 1); else a = extend(a, -1);
    out.push(...seg.slice(0, a), flip(seg.slice(a, b + 1)), ...seg.slice(b + 1)); i = j;
  }
  return out.join('');
}
/** Line reordering for either paragraph direction. */
export function reorderLine(s, baseRtl, toVisual) { return baseRtl ? reorderRtl(s) : reorderLtrBase(s, toVisual); }
export const hasLatin = s => [...s].some(isLtrLetter);

/** For a visual line from a PDF: logical, normalised text. */
export function visualToLogical(v) { return unshape(reorderRtl(v)); }
/** For new text the user typed (logical): shaped glyph string in visual (left-to-right) order. */
export function logicalToVisual(s) { return reorderRtl(shape(s)); }

/**
 * Contextual form of each glyph in a visual (left-to-right) Arabic line, used to learn
 * which font code draws which presentation form when ToUnicode only names base letters.
 * glyphTexts: array of per-glyph Unicode strings in visual order. Returns array of form
 * code points (or null where not applicable).
 */
export function formsForVisualGlyphs(glyphTexts) {
  const base = glyphTexts.map(t => { const u = unshape(t || ''); return [...u].length === 1 ? u.codePointAt(0) : null; });
  const tp = base.map(cp => (cp == null ? 'U' : joinType(cp)));
  return base.map((cp, i) => {
    if (cp == null || !F[cp] || tp[i] === 'T') return null;
    // logical previous letter is to the right (i+1), logical next is to the left (i-1)
    let r = i + 1; while (r < tp.length && tp[r] === 'T') r++;
    let l = i - 1; while (l >= 0 && tp[l] === 'T') l--;
    const jp = r < tp.length && joinsLeft(tp[r]);
    const jn = tp[i] === 'D' && l >= 0 && joinsRight(tp[l]);
    const f = F[cp]; return (jp && jn ? f[3] : jp ? f[1] : jn ? f[2] : f[0]) || f[0];
  });
}
