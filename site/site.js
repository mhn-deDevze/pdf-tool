// Public website script: menus, and handing dropped files straight into the editor app.
// Kept tiny on purpose (no PDF libraries load until the visitor reaches the app).
(() => {
  const $ = (s, r = document) => r.querySelector(s);
  // mobile menu
  const burger = $('.sh-burger'), nav = $('#snav');
  burger?.addEventListener('click', () => { const o = nav.classList.toggle('open'); burger.setAttribute('aria-expanded', o); });
  // "All tools" mega menu
  const mm = $('.mm'), mmb = $('.mm-btn');
  mmb?.addEventListener('click', e => { e.stopPropagation(); const o = mm.classList.toggle('open'); mmb.setAttribute('aria-expanded', o); });
  document.addEventListener('click', e => { if (mm && !mm.contains(e.target)) { mm.classList.remove('open'); mmb?.setAttribute('aria-expanded', false); } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') { mm?.classList.remove('open'); nav?.classList.remove('open'); } });

  // Files are parked in this browser's own IndexedDB (same store the app uses) and the app picks them up.
  const openDB = () => new Promise((res, rej) => {
    const r = indexedDB.open('folio-pdf', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('docs', { keyPath: 'id' });
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
  async function park(files) {
    const db = await openDB(); const ids = [];
    for (const f of files) {
      const bytes = new Uint8Array(await f.arrayBuffer());
      const id = 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
      await new Promise((res, rej) => { const t = db.transaction('docs', 'readwrite'); t.objectStore('docs').put({ id, name: f.name, bytes, handoff: true, created: Date.now() }); t.oncomplete = res; t.onerror = () => rej(t.error); });
      ids.push(id);
    }
    return ids;
  }
  document.querySelectorAll('[data-drop]').forEach(z => {
    const tool = z.dataset.tool, multiple = z.hasAttribute('data-multiple');
    const input = document.createElement('input'); input.type = 'file'; input.accept = z.dataset.accept || '.pdf'; input.multiple = multiple; input.hidden = true; z.appendChild(input);
    const go = async files => {
      files = [...files]; if (!files.length) return;
      z.classList.add('busy');
      try { const ids = await park(multiple ? files : files.slice(0, 1)); location.href = `/app/#/tool/${tool}?handoff=${ids.join(',')}`; }
      catch (e) { z.classList.remove('busy'); alert('Your browser blocked local storage, so the file could not be opened. Please allow site data and try again.'); }
    };
    z.addEventListener('click', e => { if (e.target !== input) input.click(); });
    z.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    input.addEventListener('change', () => go(input.files));
    z.addEventListener('dragover', e => { e.preventDefault(); z.classList.add('over'); });
    z.addEventListener('dragleave', () => z.classList.remove('over'));
    z.addEventListener('drop', e => { e.preventDefault(); z.classList.remove('over'); go(e.dataTransfer.files); });
  });

  const more = document.querySelector('.show-all');
  more?.addEventListener('click', () => { document.querySelector('.tools .tgrid').classList.remove('collapsed'); more.hidden = true; });
  // tool filter chips on the home page (every tool stays in the page for search engines)
  const chips = document.querySelectorAll('.chip[data-cat]');
  chips.forEach(c => c.addEventListener('click', () => {
    chips.forEach(o => o.setAttribute('aria-pressed', o === c));
    document.querySelectorAll('.tools .tcard').forEach(t => { t.hidden = c.dataset.cat !== 'all' && t.dataset.cat !== c.dataset.cat; });
    const g = document.querySelector('.tools .tgrid'); const more = document.querySelector('.show-all');
    if (c.dataset.cat !== 'all') { g.classList.remove('collapsed'); more.hidden = true; }
  }));

  // capability switcher (Edit / Sign / Arrange / Convert)
  const capTabs = [...document.querySelectorAll('.cap-tabs [data-cap]')];
  const pick = btn => { capTabs.forEach(b => b.setAttribute('aria-selected', b === btn)); document.querySelectorAll('.cap').forEach(c => { const on = c.dataset.cap === btn.dataset.cap; c.classList.toggle('is-on', on); c.hidden = !on; }); };
  capTabs.forEach((b, i) => {
    b.addEventListener('click', () => pick(b));
    b.addEventListener('keydown', e => { const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0; if (d) { const n = capTabs[(i + d + capTabs.length) % capTabs.length]; n.focus(); pick(n); } });
  });
})();
