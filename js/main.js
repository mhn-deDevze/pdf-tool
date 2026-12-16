import { $, $$, h, esc, store, onStoreChange, fmtSize, fmtDate, readFile, toast, download, popMenu, promptText, confirmBox, safeName } from './lib.js';
import { TOOLS, CATEGORIES, renderTool, fileToPdf, CONVERTIBLE } from './tools.js';
import { BRAND } from './config.js';
import { openEditor } from './editor.js';

const view = $('#view');
let cleanup = null, currentHash = location.hash || '#/dashboard';
window.addEventListener('beforeunload', e => { if (window.__folioDirty) { e.preventDefault(); e.returnValue = ''; } });

async function importFiles(files) {
  const added = [];
  for (const f of files) {
    if (!CONVERTIBLE.test(f.name) && !/pdf$/i.test(f.type)) { toast(`${f.name}: unsupported file type (use PDF, image, Word or text)`, true); continue; }
    try {
      const { name, bytes } = await fileToPdf(f.name, await readFile(f));
      if (name !== f.name) toast(`Converted ${f.name} to PDF`);
      added.push(await store.add(name, bytes));
    } catch (e) { toast(`Couldn't add ${f.name}: ${e.message}`, true); }
  }
  if (added.length) toast(`Added ${added.length} document${added.length > 1 ? 's' : ''}`);
  return added;
}
$('#sideUpload').onclick = () => $('#globalFile').click();
$('#mUpload')?.addEventListener('click', () => $('#globalFile').click());
$('#globalFile').onchange = async e => {
  const added = await importFiles([...e.target.files]); e.target.value = '';
  if (added.length === 1) location.hash = `#/edit/${added[0].id}`;
};

function dropZone(onFiles, text = 'Drop files here or click to upload') {
  const z = h(`<div class="drop">
    <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="#0E7C66" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 17v-6M9.5 13.5 12 11l2.5 2.5"/></svg>
    <div class="big">${esc(text)}</div><div class="hint">PDF, Word, images or text — files stay on this computer, nothing is uploaded</div></div>`);
  z.onclick = () => { const i = $('#globalFile'); i.onchange = async e => { const a = await importFiles([...e.target.files]); e.target.value = ''; onFiles(a); }; i.click(); };
  z.ondragover = e => { e.preventDefault(); z.classList.add('over'); };
  z.ondragleave = () => z.classList.remove('over');
  z.ondrop = async e => { e.preventDefault(); z.classList.remove('over'); onFiles(await importFiles([...e.dataTransfer.files])); };
  return z;
}

export function docActions(d, x, y) {
  popMenu(x, y, [
    { label: '✎  Edit', onClick: () => location.hash = `#/edit/${d.id}` },
    { label: '✍  Sign', onClick: () => location.hash = `#/edit/${d.id}?tool=signature` },
    { label: '☐  Fill form', onClick: () => location.hash = `#/edit/${d.id}?tool=form` },
    '-',
    ...TOOLS.filter(t => t.single && !t.editor).map(t => ({ label: `${t.icon}  ${t.name}`, onClick: () => location.hash = `#/tool/${t.id}?doc=${d.id}` })),
    '-',
    { label: '⬇  Download', onClick: async () => { const full = await store.get(d.id); download(full.bytes, safeName(full.name)); } },
    { label: '✎  Rename', onClick: async () => { const n = await promptText('Rename document', 'Name', d.name); if (n) { await store.rename(d.id, /\.pdf$/i.test(n) ? n : n + '.pdf'); } } },
    { label: '⧉  Duplicate', onClick: async () => { const full = await store.get(d.id); await store.add(full.name.replace(/(\.pdf)?$/i, ' (copy).pdf'), full.bytes); } },
    { label: '🗑  Delete', danger: true, onClick: async () => { if (await confirmBox('Delete document', `Delete "${d.name}"? This can't be undone.`, 'Delete', true)) { await store.remove(d.id); toast('Deleted'); } } },
  ]);
}

function docTable(docs, { limit } = {}) {
  if (!docs.length) return h(`<div class="empty">No documents yet. Upload a PDF to get started.</div>`);
  const t = h(`<table class="doc-table"><thead><tr><th>Name</th><th>Pages</th><th>Size</th><th>Modified</th><th></th></tr></thead><tbody></tbody></table>`);
  (limit ? docs.slice(0, limit) : docs).forEach(d => {
    const tr = h(`<tr>
      <td><div class="doc-name">${d.thumb ? `<img src="${d.thumb}">` : '<div class="ph"></div>'}<span>${esc(d.name)}</span></div></td>
      <td>${d.pages || '—'}</td><td>${fmtSize(d.size)}</td><td>${fmtDate(d.modified)}</td>
      <td><div class="row-actions"><button class="btn small primary" data-a="edit">Edit</button><button class="btn small" data-a="dl" title="Download">⬇</button><button class="btn small" data-a="more">•••</button></div></td></tr>`);
    $('.doc-name', tr).onclick = () => location.hash = `#/edit/${d.id}`;
    $('[data-a=edit]', tr).onclick = () => location.hash = `#/edit/${d.id}`;
    $('[data-a=dl]', tr).onclick = async () => { const full = await store.get(d.id); download(full.bytes, safeName(full.name)); };
    $('[data-a=more]', tr).onclick = e => { const r = e.target.getBoundingClientRect(); docActions(d, r.left - 150, r.bottom + 4); };
    $('tbody', t).appendChild(tr);
  });
  return t;
}

function toolsGrid(filter) {
  const wrap = h('<div></div>');
  const card = t => { const c = h(`<div class="tool-card"><div class="ic" style="background:${t.color}">${t.icon}</div><div><b>${esc(t.name)}</b><span>${esc(t.desc)}</span></div></div>`); c.onclick = () => location.hash = `#/tool/${t.id}`; return c; };
  if (filter) { const g = h('<div class="tools-grid"></div>'); TOOLS.filter(filter).forEach(t => g.appendChild(card(t))); wrap.appendChild(g); return wrap; }
  CATEGORIES.forEach(cat => {
    const list = TOOLS.filter(t => t.cat === cat.id && (!filter || filter(t)));
    if (!list.length) return;
    wrap.appendChild(h(`<div class="cat-title">${esc(cat.name)}</div>`));
    const g = h('<div class="tools-grid"></div>');
    list.forEach(t => {
      const c = h(`<div class="tool-card"><div class="ic" style="background:${t.color}">${t.icon}</div><div><b>${esc(t.name)}</b><span>${esc(t.desc)}</span></div></div>`);
      c.onclick = () => location.hash = `#/tool/${t.id}`;
      g.appendChild(c);
    });
    wrap.appendChild(g);
  });
  return wrap;
}

async function renderDashboard() {
  const docs = await store.list();
  const totalSize = docs.reduce((a, d) => a + d.size, 0), totalPages = docs.reduce((a, d) => a + (d.pages || 0), 0);
  const p = h(`<div class="page"><h1>Dashboard</h1><p class="sub">Edit, sign, convert and organise your PDFs — all on your own machine.</p>
    <div class="stats"><div class="stat"><div class="n">${docs.length}</div><div class="l">Documents</div></div>
    <div class="stat"><div class="n">${totalPages}</div><div class="l">Pages</div></div>
    <div class="stat"><div class="n">${fmtSize(totalSize)}</div><div class="l">Stored locally</div></div></div>
    <div id="dz"></div>
    <h2 class="section">Recent documents <a href="#/documents">View all →</a></h2><div id="recent"></div>
    <h2 class="section">Popular tools <a href="#/tools">All tools →</a></h2><div id="tg"></div></div>`);
  $('#dz', p).replaceWith(dropZone(a => { if (a.length === 1) location.hash = `#/edit/${a[0].id}`; }));
  $('#recent', p).replaceWith(docTable(docs, { limit: 6 }));
  $('#tg', p).replaceWith(toolsGrid(t => t.popular));
  view.replaceChildren(p);
}

async function renderDocuments() {
  const docs = await store.list();
  const p = h(`<div class="page"><div style="display:flex;justify-content:space-between;align-items:end;gap:12px;flex-wrap:wrap">
    <div><h1>My Documents</h1><p class="sub" style="margin-bottom:0">${docs.length} document${docs.length === 1 ? '' : 's'} saved in this browser</p></div>
    <div style="display:flex;gap:8px"><input class="search" placeholder="Search documents…"><button class="btn primary" id="up">＋ Upload</button></div></div>
    <div id="tbl" style="margin-top:18px"></div></div>`);
  const draw = q => $('#tbl', p).replaceChildren(docTable(docs.filter(d => d.name.toLowerCase().includes(q.toLowerCase()))));
  $('.search', p).oninput = e => draw(e.target.value); draw('');
  $('#up', p).onclick = () => $('#sideUpload').click();
  p.ondragover = e => e.preventDefault();
  p.ondrop = async e => { e.preventDefault(); await importFiles([...e.dataTransfer.files]); };
  view.replaceChildren(p);
}

function renderToolsPage() {
  const p = h(`<div class="page"><h1>All Tools</h1><p class="sub">Every tool runs locally in your browser.</p><div id="tg"></div></div>`);
  $('#tg', p).replaceWith(toolsGrid());
  view.replaceChildren(p);
}

async function updateStorage() {
  const docs = await store.list();
  let txt = `${docs.length} docs · ${fmtSize(docs.reduce((a, d) => a + d.size, 0))}`;
  try { const e = await navigator.storage.estimate(); if (e.quota) txt += `<br>Browser quota: ${fmtSize(e.quota)}`; } catch { }
  $('#storageInfo').innerHTML = txt;
}

async function route() {
  if (cleanup) {
    const c = cleanup; const ok = await c();
    if (ok === false) { history.replaceState(null, '', currentHash); return; }
    cleanup = null;
  }
  const hash = location.hash || '#/dashboard';
  currentHash = hash;
  $('#app').classList.remove('editing-mode');
  const [path, qs] = hash.slice(1).split('?');
  const params = new URLSearchParams(qs || '');
  const parts = path.split('/').filter(Boolean);
  $$('.sidebar nav a, .mnav a').forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#' + path));
  document.title = BRAND;
  try {
    if (parts[0] === 'edit' && parts[1]) cleanup = await openEditor(view, parts[1], params);
    else if (parts[0] === 'documents') await renderDocuments();
    else if (parts[0] === 'tools') renderToolsPage();
    else if (parts[0] === 'tool' && parts[1]) cleanup = await renderTool(view, parts[1], params, { importFiles, dropZone });
    else await renderDashboard();
  } catch (e) { console.error(e); view.innerHTML = `<div class="page"><h1>Something went wrong</h1><p class="sub">${esc(e.message)}</p><a class="btn" href="#/dashboard">Back to dashboard</a></div>`; }
}
window.addEventListener('hashchange', route);
onStoreChange(() => {
  updateStorage();
  const path = (location.hash || '#/dashboard').slice(2).split('?')[0];
  if (path === 'dashboard' || path === '') renderDashboard();
  if (path === 'documents') renderDocuments();
});
updateStorage();
route();
window.folio = { store, importFiles };
