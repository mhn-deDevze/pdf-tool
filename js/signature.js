// Signature creator: draw, type or upload. Returns { data: pngDataURL, w, h }.
import { h, $, $$, modal, esc, pickFiles, toast } from './lib.js';

const KEY = 'folio-signatures';
const loadSaved = () => { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch { return []; } };
const saveSaved = a => { try { localStorage.setItem(KEY, JSON.stringify(a.slice(0, 8))); } catch { } };
const SCRIPT_FONTS = ['"Brush Script MT", "Brush Script Std", cursive', '"Snell Roundhand", "Segoe Script", cursive', '"Lucida Handwriting", "Apple Chancery", cursive', '"Bradley Hand", "Ink Free", "Comic Sans MS", cursive'];

function trim(canvas) {
  const ctx = canvas.getContext('2d'); const { width: W, height: H } = canvas;
  const d = ctx.getImageData(0, 0, W, H).data; let x0 = W, y0 = H, x1 = -1, y1 = -1;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  if (x1 < 0) return null;
  const pad = 6; x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(W - 1, x1 + pad); y1 = Math.min(H - 1, y1 + pad);
  const out = document.createElement('canvas'); out.width = x1 - x0 + 1; out.height = y1 - y0 + 1;
  out.getContext('2d').drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return { data: out.toDataURL('image/png'), w: out.width, h: out.height };
}

export function signatureDialog() {
  let mode = 'draw', color = '#14213D', typedFont = 0, uploaded = null;
  const saved = loadSaved();
  const body = h(`<div>
    <div class="seg" id="modes"><button data-m="draw" class="on">Draw</button><button data-m="type">Type</button><button data-m="upload">Upload</button></div>
    <span style="float:right" class="seg" id="colors">${['#14213D', '#111111', '#1F4FD6', '#B4232A'].map((c, i) => `<button data-c="${c}" class="${i ? '' : 'on'}"><span style="display:inline-block;width:14px;height:14px;border-radius:50%;background:${c};vertical-align:middle"></span></button>`).join('')}</span>
    <div id="pane" style="margin-top:14px"></div>
    <label class="check" style="margin-top:12px"><input type="checkbox" id="remember" checked> Remember this signature on this computer</label>
    ${saved.length ? `<div class="note">Saved signatures — click one to use it</div><div class="saved-sigs">${saved.map((s, i) => `<div class="s" data-i="${i}"><img src="${s.data}"><button class="rm" data-rm="${i}">×</button></div>`).join('')}</div>` : ''}
  </div>`);
  const pane = $('#pane', body);
  let canvas, ctx, drawn = false;

  function drawPane() {
    pane.innerHTML = `<canvas class="sigpad"></canvas><div style="display:flex;justify-content:space-between;margin-top:6px"><span class="note">Sign with your mouse, trackpad or touch</span><button class="btn small ghost" id="clr">Clear</button></div>`;
    canvas = $('canvas', pane);
    requestAnimationFrame(() => {
      const r = canvas.getBoundingClientRect(), dpr = 2; canvas.width = r.width * dpr; canvas.height = r.height * dpr;
      ctx = canvas.getContext('2d'); ctx.scale(dpr, dpr); ctx.lineCap = ctx.lineJoin = 'round';
    });
    let pts = [], down = false;
    const pos = e => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top, e.pressure || 0.5]; };
    canvas.onpointerdown = e => { down = true; canvas.setPointerCapture(e.pointerId); pts = [pos(e)]; };
    canvas.onpointermove = e => {
      if (!down) return; const p = pos(e); pts.push(p); const n = pts.length;
      if (n < 3) return;
      const [a, b, c] = pts.slice(-3);
      const v = Math.hypot(c[0] - b[0], c[1] - b[1]);
      ctx.strokeStyle = color; ctx.lineWidth = Math.max(1.2, 3.2 - v * 0.08);
      ctx.beginPath(); ctx.moveTo((a[0] + b[0]) / 2, (a[1] + b[1]) / 2); ctx.quadraticCurveTo(b[0], b[1], (b[0] + c[0]) / 2, (b[1] + c[1]) / 2); ctx.stroke();
      drawn = true;
    };
    canvas.onpointerup = () => { if (pts.length === 1) { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], 1.6, 0, 7); ctx.fill(); drawn = true; } down = false; };
    $('#clr', pane).onclick = () => { ctx.clearRect(0, 0, canvas.width, canvas.height); drawn = false; };
  }
  function typePane() {
    pane.innerHTML = `<div class="field"><label>Your name</label><input type="text" id="nm" placeholder="Type your name"></div><div class="typed-opts"></div>`;
    const nm = $('#nm', pane), opts = $('.typed-opts', pane);
    const draw = () => {
      opts.innerHTML = SCRIPT_FONTS.map((f, i) => `<div data-f="${i}" class="${i === typedFont ? 'on' : ''}" style="font-family:${f};color:${color}">${esc(nm.value || 'Your Name')}</div>`).join('');
      $$('div[data-f]', opts).forEach(d => d.onclick = () => { typedFont = +d.dataset.f; draw(); });
    };
    nm.oninput = draw; draw();
  }
  function uploadPane() {
    pane.innerHTML = `<div class="drop" style="padding:22px"><div class="big" style="font-size:15px">Choose an image of your signature</div><div class="hint">PNG or JPG. White background is removed automatically.</div></div><div id="prev" style="text-align:center;margin-top:10px"></div>`;
    $('.drop', pane).onclick = async () => {
      const [f] = await pickFiles({ accept: 'image/*' }); if (!f) return;
      const img = await new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = URL.createObjectURL(f); });
      const c = document.createElement('canvas'); const s = Math.min(1, 900 / img.naturalWidth); c.width = img.naturalWidth * s; c.height = img.naturalHeight * s;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0, c.width, c.height);
      const id = x.getImageData(0, 0, c.width, c.height); const d = id.data;
      for (let i = 0; i < d.length; i += 4) { const l = (d[i] + d[i + 1] + d[i + 2]) / 3; if (l > 225) d[i + 3] = 0; else if (l > 180) d[i + 3] = Math.round(d[i + 3] * (225 - l) / 45); }
      x.putImageData(id, 0, 0); uploaded = trim(c);
      $('#prev', pane).innerHTML = uploaded ? `<img src="${uploaded.data}" style="max-height:90px;max-width:100%">` : '<span class="note">No signature found in that image</span>';
    };
  }
  const show = () => { ({ draw: drawPane, type: typePane, upload: uploadPane })[mode](); };
  $$('#modes button', body).forEach(b => b.onclick = () => { mode = b.dataset.m; $$('#modes button', body).forEach(x => x.classList.toggle('on', x === b)); show(); });
  $$('#colors button', body).forEach(b => b.onclick = () => {
    color = b.dataset.c; $$('#colors button', body).forEach(x => x.classList.toggle('on', x === b));
    if (mode === 'type') typePane(); else if (mode === 'draw' && drawn) toast('Colour applies to new strokes');
  });
  show();

  const p = modal({
    title: 'Create your signature', body, width: 600,
    actions: [{ label: 'Cancel', value: null }, {
      label: 'Use signature', primary: true, onClick: async () => {
        let sig = null;
        if (mode === 'draw') { if (!drawn) { toast('Draw your signature first', true); return false; } sig = trim(canvas); }
        else if (mode === 'type') {
          const name = $('#nm', pane).value.trim(); if (!name) { toast('Type your name first', true); return false; }
          await document.fonts?.ready;
          const c = document.createElement('canvas'); c.width = 1400; c.height = 260; const x = c.getContext('2d');
          x.font = `120px ${SCRIPT_FONTS[typedFont]}`; x.fillStyle = color; x.textBaseline = 'middle'; x.fillText(name, 30, 130);
          sig = trim(c);
        } else { if (!uploaded) { toast('Choose an image first', true); return false; } sig = uploaded; }
        if (!sig) { toast('Signature is empty', true); return false; }
        if ($('#remember', body).checked) saveSaved([sig, ...saved.filter(s => s.data !== sig.data)]);
        return sig;
      }
    }],
  });
  $$('.saved-sigs .s', body).forEach(s => s.onclick = e => {
    if (e.target.dataset.rm != null) { e.stopPropagation(); saved.splice(+e.target.dataset.rm, 1); saveSaved(saved); s.remove(); return; }
    const sig = saved[+s.dataset.i]; $('.modal-bg')._close(sig);
  });
  return p;
}
