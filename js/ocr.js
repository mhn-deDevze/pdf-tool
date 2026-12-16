// Offline OCR for Folio PDF (tesseract.js v7, vendored under ../vendor/tesseract/).
// No network: worker, wasm core and traineddata are all loaded from this origin.
//
//   import { ocrCanvas } from './ocr.js';
//   const { text, confidence, words } = await ocrCanvas(canvas, { langs: 'ara+eng', psm: 7 });
//
// One shared worker is created lazily and reused; calls are serialized.

const V = (p) => new URL(`../vendor/tesseract/${p}`, import.meta.url).href;

export const PSM = { AUTO: 3, SINGLE_COLUMN: 4, BLOCK: 6, SINGLE_LINE: 7, SINGLE_WORD: 8, SPARSE: 11 };

let tessPromise = null;   // the tesseract.js module
let workerPromise = null; // the shared worker
let current = { langs: null, psm: null };
let queue = Promise.resolve();

// Same probe as wasm-feature-detect's simd(): a tiny module using a v128 op.
function hasWasmSimd() {
  try {
    return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]));
  } catch { return false; }
}

function loadTesseract() {
  tessPromise ??= import(V('tesseract.esm.min.js')).then((m) => m.default || m);
  return tessPromise;
}

async function getWorker(langs) {
  if (!workerPromise) {
    workerPromise = (async () => {
      const Tesseract = await loadTesseract();
      // Pass an explicit core FILE (not a dir) so the worker never asks for variants we don't ship.
      const corePath = V(hasWasmSimd() ? 'core/tesseract-core-simd-lstm.wasm.js' : 'core/tesseract-core-lstm.wasm.js');
      const worker = await Tesseract.createWorker(langs, Tesseract.OEM?.LSTM_ONLY ?? 1, {
        workerPath: V('worker.min.js'),
        corePath,
        langPath: V('lang'),       // contains ara.traineddata.gz, eng.traineddata.gz (4.0.0_best_int)
        gzip: true,
        cacheMethod: 'none',       // local files are fast; don't duplicate 4.5 MB into IndexedDB
        workerBlobURL: false,      // same-origin worker, no blob: URL needed
        legacyCore: false,
        legacyLang: false,
      });
      // NOTE: preserve_interword_spaces=1 was tested and BREAKS Arabic (RTL) output: it drops the
      // spaces between words and adds a leading space. Keep it 0.
      await worker.setParameters({ preserve_interword_spaces: '0' });
      current = { langs, psm: null };
      return worker;
    })();
    workerPromise.catch(() => { workerPromise = null; }); // allow retry after a failure
  }
  const worker = await workerPromise;
  if (current.langs !== langs) {
    await worker.reinitialize(langs, 1);
    await worker.setParameters({ preserve_interword_spaces: '0' });
    current = { langs, psm: null };
  }
  return worker;
}

// Tesseract likes some white margin around tight crops, and >= ~30px x-height.
function prepare(canvas, { pad = 12, minHeight = 48 } = {}) {
  const scale = canvas.height < minHeight ? Math.min(4, minHeight / Math.max(1, canvas.height)) : 1;
  const w = Math.round(canvas.width * scale) + pad * 2, h = Math.round(canvas.height * scale) + pad * 2;
  const out = document.createElement('canvas');
  out.width = w; out.height = h;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(canvas, pad, pad, canvas.width * scale, canvas.height * scale);
  return { canvas: out, scale, pad };
}

/**
 * OCR a canvas (HTMLCanvasElement or OffscreenCanvas) fully offline.
 * @param {HTMLCanvasElement|OffscreenCanvas} canvas
 * @param {{langs?: string, psm?: number, pad?: number}} [opts]
 *   langs: tesseract language string, only 'ara', 'eng' or 'ara+eng' are shipped.
 *   psm:   page segmentation mode; default 7 (single line) if the canvas is short, else 6 (block).
 * @returns {Promise<{text: string, confidence: number, words: Array<{text:string, confidence:number, bbox:{x0:number,y0:number,x1:number,y1:number}}>}>}
 *   bbox is in the coordinates of the input canvas.
 */
export function ocrCanvas(canvas, { langs = 'ara+eng', psm, pad = 12 } = {}) {
  const job = queue.then(async () => {
    let src = canvas;
    if (typeof OffscreenCanvas !== 'undefined' && canvas instanceof OffscreenCanvas) {
      const c = document.createElement('canvas'); c.width = canvas.width; c.height = canvas.height;
      c.getContext('2d').drawImage(canvas, 0, 0); src = c;
    }
    const mode = psm ?? (src.height <= 140 || src.width / Math.max(1, src.height) > 6 ? PSM.SINGLE_LINE : PSM.BLOCK);
    const worker = await getWorker(langs);
    if (current.psm !== mode) { await worker.setParameters({ tessedit_pageseg_mode: String(mode) }); current.psm = mode; }
    const prep = prepare(src, { pad });
    const { data } = await worker.recognize(prep.canvas, {}, { text: true, blocks: true });
    const words = [];
    for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const w of l.words || []) {
      const m = (v, off) => (v - off) / prep.scale;
      words.push({
        text: w.text, confidence: w.confidence,
        bbox: { x0: m(w.bbox.x0, prep.pad), y0: m(w.bbox.y0, prep.pad), x1: m(w.bbox.x1, prep.pad), y1: m(w.bbox.y1, prep.pad) },
      });
    }
    return { text: (data.text || '').trim(), confidence: data.confidence, words };
  });
  queue = job.catch(() => {});
  return job;
}

/** Terminate the shared worker (frees ~100 MB of wasm memory). It is recreated on next use. */
export async function terminateOcr() {
  const wp = workerPromise; workerPromise = null; current = { langs: null, psm: null };
  if (wp) { try { await (await wp).terminate(); } catch { /* ignore */ } }
}
