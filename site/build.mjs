// Builds the deployable website into ./public:
//   landing page, one SEO page per tool, About/Privacy/Terms/Contact, the editor app (/app/),
//   sitemap.xml, robots.txt, ads.txt (when an AdSense publisher ID is set), manifest, 404.
// Usage:  node site/build.mjs        (no dependencies)
// Brand, domain, e-mail and AdSense settings live in site/site.config.json.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'public');
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'site/site.config.json'), 'utf8'));
const readJSON = f => JSON.parse(fs.readFileSync(path.join(process.env.CONTENT_DIR || path.join(ROOT, 'site/content'), f), 'utf8'));
const toolsContent = readJSON('tools.json');
const pages = readJSON('pages.json');

// tool metadata (names, icons, colours, categories) comes straight from the app so they never drift
const toolsSrc = fs.readFileSync(path.join(ROOT, 'js/tools.js'), 'utf8');
const grab = name => new Function('return ' + toolsSrc.match(new RegExp(`export const ${name} = (\\[[\\s\\S]*?\\n\\]);`))[1])();
const CATS = grab('CATEGORIES'), TOOLS = grab('TOOLS');
const meta = id => TOOLS.find(t => t.id === id);

const site = cfg.siteUrl.replace(/\/$/, '');
const year = new Date().getFullYear();
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fill = s => String(s ?? '').replaceAll('{{brand}}', cfg.brand).replaceAll('{{email}}', cfg.email).replaceAll('{{date}}', cfg.policyDate);
const words = cfg.brand.trim().split(/\s+/);
const logoHtml = words.length > 1 ? `${esc(words.slice(0, -1).join(' '))} <b>${esc(words.at(-1))}</b>` : `<b>${esc(cfg.brand)}</b>`;
const LOGO_SVG = `<svg viewBox="0 0 32 32" width="30" height="30" aria-hidden="true"><rect width="32" height="32" rx="8" fill="${cfg.themeColor}"/><path d="M10 7h9l5 5v13H10z" fill="#fff"/><path d="M19 7v5h5" fill="#BDE5DA"/></svg>`;
const FAVICON = 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><rect width='32' height='32' rx='8' fill='${cfg.themeColor}'/><path d='M10 7h9l5 5v13H10z' fill='white'/><path d='M19 7v5h5' fill='#BDE5DA'/></svg>`);
const ads = cfg.adsense || {}; const adsOn = !!ads.client;
const adUnit = slot => adsOn && ads.slots?.[slot]
  ? `<div class="ad-wrap" aria-label="Advertisement"><span>Advertisement</span><ins class="adsbygoogle" style="display:block" data-ad-client="${esc(ads.client)}" data-ad-slot="${esc(ads.slots[slot])}" data-ad-format="auto" data-full-width-responsive="true"></ins><script>(adsbygoogle=window.adsbygoogle||[]).push({});</script></div>`
  : '';

/* ---------- shared chrome ---------- */
function head({ title, description, pathName, jsonld = [], noindex }) {
  const url = site + pathName;
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>${esc(fill(title))}</title>
<meta name="description" content="${esc(fill(description))}">
<link rel="canonical" href="${esc(url)}">
${noindex ? '<meta name="robots" content="noindex">' : ''}
<meta name="theme-color" content="${esc(cfg.themeColor)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(cfg.brand)}">
<meta property="og:title" content="${esc(fill(title))}">
<meta property="og:description" content="${esc(fill(description))}">
<meta property="og:url" content="${esc(url)}">
<meta name="twitter:card" content="summary">
<link rel="icon" href="${FAVICON}">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="preload" href="/vendor/fonts/geist/Geist-Variable.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/css/site.css">
${jsonld.map(j => `<script type="application/ld+json">${JSON.stringify(j)}</script>`).join('\n')}
${adsOn ? `<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${esc(ads.client)}" crossorigin="anonymous"></script>` : ''}
</head>
<body>`;
}
const popular = ['edit', 'sign', 'merge', 'compress', 'pdf-to-word', 'jpg-to-pdf', 'image-kb', 'resize-image'];
function header() {
  const menu = CATS.map(c => `<div class="mm-col"><div class="mm-h">${esc(c.name)}</div>${TOOLS.filter(t => t.cat === c.id).map(t => { const tc = toolsContent.find(x => x.id === t.id); return tc ? `<a href="/${tc.slug}/">${esc(t.name)}</a>` : ''; }).join('')}</div>`).join('');
  return `<header class="sh">
  <div class="sh-in">
    <a class="logo" href="/">${LOGO_SVG}<span>${logoHtml}</span></a>
    <nav class="sh-nav" id="snav">
      <div class="mm"><button class="mm-btn" aria-expanded="false" aria-controls="mm-panel">All tools <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg></button><div class="mm-panel" id="mm-panel">${menu}</div></div>
      ${popular.slice(0, 4).map(id => { const tc = toolsContent.find(x => x.id === id); return `<a href="/${tc.slug}/">${esc(meta(id).name)}</a>`; }).join('')}
    </nav>
    <a class="btn primary sh-cta" href="/app/">Open editor</a>
    <button class="sh-burger" aria-label="Menu" aria-controls="snav" aria-expanded="false"><span></span><span></span><span></span></button>
  </div>
</header>`;
}
function footer() {
  const cols = CATS.map(c => `<div><h4>${esc(c.name)}</h4>${TOOLS.filter(t => t.cat === c.id).map(t => { const tc = toolsContent.find(x => x.id === t.id); return tc ? `<a href="/${tc.slug}/">${esc(t.name)}</a>` : ''; }).join('')}</div>`).join('');
  return `<footer class="sf">
  <div class="sf-in">
    <div class="sf-brand"><a class="logo" href="/">${LOGO_SVG}<span>${logoHtml}</span></a><p>${esc(cfg.tagline)}. Your files are processed on your own device and never uploaded.</p><a class="btn primary" href="/app/">Open editor</a></div>
    <div class="sf-cols">${cols}<div><h4>${esc(cfg.brand)}</h4><a href="/about/">About</a><a href="/contact/">Contact</a><a href="/privacy/">Privacy Policy</a><a href="/terms/">Terms of Use</a><a href="/app/">Open editor</a></div></div>
  </div>
  <div class="sf-bottom">© ${year} ${esc(cfg.brand)}. Free to use, supported by advertising.</div>
</footer>
<script src="/js/site.js" defer></script>
</body></html>`;
}
const toolCard = id => { const t = meta(id), tc = toolsContent.find(x => x.id === id); if (!t || !tc) return ''; return `<a class="tcard" data-cat="${t.cat}" href="/${tc.slug}/"><span class="ic" style="--c:${t.color}" aria-hidden="true">${t.icon}</span><span class="tc-t"><b>${esc(t.name)}</b><small>${esc(t.desc)}</small></span></a>`; };
const faqBlock = faq => `<section class="faq"><h2>Questions and answers</h2>${faq.map(f => `<details><summary>${esc(fill(f.q))}</summary><div>${esc(fill(f.a))}</div></details>`).join('')}</section>`;
const faqLd = faq => ({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faq.map(f => ({ '@type': 'Question', name: fill(f.q), acceptedAnswer: { '@type': 'Answer', text: fill(f.a) } })) });

const IMGS = '.jpg,.jpeg,.png,.webp,.gif,.bmp,image/*';
const ACCEPT = { 'jpg-to-pdf': IMGS, 'resize-image': IMGS, 'image-kb': IMGS, 'compress-image': IMGS, 'convert-image': IMGS, 'word-to-pdf': '.docx,.txt,.md' };
const MULTI = new Set(['merge', 'jpg-to-pdf', 'resize-image', 'image-kb', 'compress-image', 'convert-image']);
const dropzone = (toolId, label) => `<div class="drop" data-drop data-tool="${toolId}" data-accept="${ACCEPT[toolId] || '.pdf,application/pdf'}" ${MULTI.has(toolId) ? 'data-multiple' : ''} tabindex="0" role="button">
  <div class="drop-ic" aria-hidden="true"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 17v-6M9.5 13.5 12 11l2.5 2.5"/></svg></div>
  <div class="drop-btn btn primary">${esc(label)}</div>
  <div class="drop-hint">or drop ${MULTI.has(toolId) ? 'files' : 'a file'} here. Nothing is uploaded.</div>
</div>`;

/* ---------- pages ---------- */
function homePage() {
  const h = pages.home;
  const chips = [`<button class="chip" aria-pressed="true" data-cat="all">All tools</button>`, ...CATS.map(c => `<button class="chip" aria-pressed="false" data-cat="${c.id}">${esc(c.name)}</button>`)].join('');
  const order = [...popular, ...TOOLS.map(t => t.id).filter(id => !popular.includes(id))]; // most-used first
  const all = order.map(toolCard).join('');
  const count = TOOLS.filter(t => toolsContent.find(x => x.id === t.id)).length;
  const ld = [{ '@context': 'https://schema.org', '@type': 'WebApplication', name: cfg.brand, url: site + '/', applicationCategory: 'BusinessApplication', operatingSystem: 'Any (web browser)', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, description: fill(h.metaDescription) },
    { '@context': 'https://schema.org', '@type': 'Organization', name: cfg.brand, url: site + '/', email: cfg.email }, faqLd(h.faq)];
  const SIG = `<svg class="sig" viewBox="0 0 160 48" aria-hidden="true"><path d="M6 34c10-2 14-22 20-22s-4 26 2 26 10-18 16-18-2 14 4 14 8-10 14-10 2 8 8 8 10-6 18-6 14 4 26 0 16-6 38-4" fill="none" stroke="#1D3E8A" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return head({ title: h.metaTitle, description: h.metaDescription, pathName: '/', jsonld: ld }) + header() + `
<main class="home">
  <section class="hero">
    <div class="hero-in">
      <h1>${esc(fill(h.h1))}</h1>
      <p class="lead">${esc(fill(h.lead))}</p>
      <div class="hero-act">${dropzone('edit', 'Choose a PDF')}</div>
    </div>
    <div class="demo" aria-hidden="true">
      <div class="paper">
        <div class="p-head"><span class="p-mark"></span><div><b>Service Agreement</b><small>Ref. SA-2047, 12 March 2026</small></div></div>
        <p>This agreement is made between Northwind Studio and the Client named below, for design and printing services.</p>
        <p>The monthly fee is <span class="swap"><span class="old">PKR 185,000</span><span class="new">PKR 210,000</span><span class="caret"></span></span>, payable on the first working day of each month by bank transfer.</p>
        <div class="p-rule"><i></i><i></i><i></i></div>
        <div class="p-sign">${SIG}<small>Authorised signature</small></div>
      </div>
      <p class="demo-note"><span class="dot"></span>Same font, same size, same place. Not a white box over the old text.</p>
    </div>
  </section>

  <ul class="proof wrap">
    <li><b>No upload</b><span>Your file is read on your device</span></li>
    <li><b>No sign-up</b><span>Open the site and start</span></li>
    <li><b>No watermark</b><span>Your pages stay your pages</span></li>
    <li><b>No cost</b><span>Every tool, free to everyone</span></li>
  </ul>

  <section class="tools" id="tools">
    <div class="wrap">
      <h2 class="h2">Everything you do with a PDF.</h2>
      <p class="sub">${count} tools for editing, signing, organising and converting, all in one place.</p>
      <div class="chips" role="group" aria-label="Filter tools">${chips}</div>
      <div class="tgrid collapsed">${all}</div>
      <button class="btn show-all" type="button">Show all ${count} tools</button>
    </div>
  </section>
  ${adUnit('top')}

  <section class="band mist">
    <div class="wrap split">
      <div class="copy">
        <h2 class="h2">Your file stays on your device.</h2>
        <p>Most online PDF sites upload your document to their servers to work on it. ${esc(cfg.brand)} does the work inside your browser tab, so contracts, bills and ID scans are never sent to us or to anyone else.</p>
        <ul class="checks"><li>Nothing to install and no account to create</li><li>Edits are made by code running on your device</li><li>Saved documents stay in this browser only</li></ul>
      </div>
      <div class="net" aria-hidden="true">
        <div class="net-bar"><i></i><i></i><i></i><span>Network activity</span></div>
        <div class="net-row"><span class="k">folio-editor.js</span><span class="v">Loaded from ${esc(cfg.brand)}</span></div>
        <div class="net-row"><span class="k">contract.pdf</span><span class="v">Opened on this device</span></div>
        <div class="net-row"><span class="k">contract-signed.pdf</span><span class="v">Saved to your Downloads</span></div>
        <div class="net-row zero"><span class="k">Uploads</span><span class="v">None</span></div>
      </div>
    </div>
  </section>

  <section class="band">
    <div class="wrap split rev">
      <div class="copy">
        <h2 class="h2">Arabic, joined the way it is written.</h2>
        <p>Right-to-left text keeps its letter shapes and order when you edit it. ${esc(cfg.brand)} learns the fonts inside your PDF, so a corrected word on a bill or a certificate matches the words around it.</p>
        <a class="more" href="/edit-pdf/">How editing works</a>
      </div>
      <div class="ar" aria-hidden="true"><div class="ar-paper" dir="rtl" lang="ar"><b>فاتورة الخدمات</b><span>رقم الحساب ٤٨٢٠١٧</span><span>تاريخ الإصدار ١٢ مارس ٢٠٢٦</span><span class="ar-amt">المبلغ المستحق <em>٢٤٬٥٠٠</em></span></div></div>
    </div>
  </section>

  <section class="band">
    <div class="wrap split">
      <div class="copy">
        <h2 class="h2">Sign on your phone.</h2>
        <p>Open a PDF from your files, sign it with your finger and download it. The editor is built for touch as well as for a mouse and keyboard, so a long report on a laptop works as well as a quick form on a phone.</p>
        <a class="more" href="/sign-pdf/">Sign a PDF</a>
      </div>
      <div class="phone" aria-hidden="true"><div class="ph-screen"><div class="ph-doc"><i></i><i></i><i></i><i></i><div class="ph-sig">${SIG}</div></div><div class="ph-bar"><span>Draw</span><span>Type</span><span>Upload</span><b>Done</b></div></div></div>
    </div>
  </section>

  <section class="band mist how">
    <div class="wrap">
      <h2 class="h2">Three steps. No account.</h2>
      <ol class="steps3">
        <li><b>Choose your PDF</b><span>Pick a file or drop it on the page. It opens straight away in your browser.</span></li>
        <li><b>Click and change</b><span>Retype text, add a signature, move pages or fill in a form.</span></li>
        <li><b>Download it</b><span>Save the finished file. There is no watermark and nothing to pay.</span></li>
      </ol>
    </div>
  </section>
  ${adUnit('inContent')}

  <section class="wrap narrow">${faqBlock(h.faq)}</section>

  <section class="cta-end">
    <div class="wrap">
      <h2 class="h2">Open a PDF and try it.</h2>
      <p class="sub">It takes a few seconds, and your file stays with you.</p>
      ${dropzone('edit', 'Choose a PDF')}
    </div>
  </section>
</main>` + footer();
}

function toolPage(tc) {
  const t = meta(tc.id);
  const url = `/${tc.slug}/`;
  const ld = [
    { '@context': 'https://schema.org', '@type': 'WebApplication', name: `${t.name} — ${cfg.brand}`, url: site + url, applicationCategory: 'BusinessApplication', operatingSystem: 'Any (web browser)', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' } },
    { '@context': 'https://schema.org', '@type': 'HowTo', name: fill(tc.h1), step: tc.steps.map((s, i) => ({ '@type': 'HowToStep', position: i + 1, text: fill(s) })) },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: cfg.brand, item: site + '/' }, { '@type': 'ListItem', position: 2, name: t.name, item: site + url }] },
    faqLd(tc.faq)];
  return head({ title: tc.metaTitle, description: tc.metaDescription, pathName: url, jsonld: ld }) + header() + `
<main>
  <section class="hero small">
    <div class="hero-in">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/">${esc(cfg.brand)}</a> › <span>${esc(t.name)}</span></nav>
      <h1>${esc(fill(tc.h1).replace(' — ', ', '))}</h1>
      <p class="lead">${esc(fill(tc.tagline))}</p>
      ${dropzone(tc.id, t.cat === 'image' ? (MULTI.has(tc.id) ? 'Choose images' : 'Choose an image') : MULTI.has(tc.id) ? 'Choose files' : t.cat === 'to' ? 'Choose a file' : 'Choose a PDF')}
      <ul class="badges"><li>Processed on your device</li><li>Free, no sign-up</li><li>No watermarks</li></ul>
    </div>
  </section>
  <article class="wrap article">
    ${tc.intro.map(p => `<p>${esc(fill(p))}</p>`).join('')}
    <h2>How to ${esc(t.name.charAt(0).toLowerCase() + t.name.slice(1))}</h2>
    <ol class="steps">${tc.steps.map(s => `<li>${esc(fill(s))}</li>`).join('')}</ol>
    ${adUnit('inContent')}
    <h2>Features</h2>
    <div class="feat-grid">${tc.features.map(f => `<div class="feat"><h3>${esc(fill(f.title))}</h3><p>${esc(fill(f.text))}</p></div>`).join('')}</div>
    <h2>Tips</h2>
    <ul class="tips">${tc.tips.map(s => `<li>${esc(fill(s))}</li>`).join('')}</ul>
    ${faqBlock(tc.faq)}
    <h2>Related tools</h2>
    <div class="tgrid">${tc.related.map(toolCard).join('')}</div>
    ${adUnit('bottom')}
  </article>
</main>` + footer();
}

function infoPage(key, pathName) {
  const p = pages[key];
  return head({ title: `${p.title} | ${cfg.brand}`, description: p.metaDescription, pathName }) + header() + `
<main><article class="wrap article info"><h1>${esc(fill(p.title))}</h1>${fill(p.html)}</article></main>` + footer();
}
const notFound = () => head({ title: `Page not found | ${cfg.brand}`, description: 'This page does not exist.', pathName: '/404', noindex: true }) + header() + `
<main><section class="wrap article info"><h1>Page not found</h1><p>The page you were looking for doesn't exist. Try one of these tools instead:</p><div class="tgrid">${popular.map(toolCard).join('')}</div></section></main>` + footer();

/* ---------- write ---------- */
const write = (rel, content) => { const f = path.join(OUT, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, content); };
const copyDir = (src, dst) => { fs.mkdirSync(dst, { recursive: true }); for (const e of fs.readdirSync(src, { withFileTypes: true })) { const s = path.join(src, e.name), d = path.join(dst, e.name); e.isDirectory() ? copyDir(s, d) : fs.copyFileSync(s, d); } };

try { fs.rmSync(OUT, { recursive: true, force: true }); } catch { /* no permission to delete: files are overwritten in place */ }
for (const d of ['css', 'js', 'vendor']) copyDir(path.join(ROOT, d), path.join(OUT, d));
fs.copyFileSync(path.join(ROOT, 'site/site.css'), path.join(OUT, 'css/site.css'));
fs.copyFileSync(path.join(ROOT, 'site/site.js'), path.join(OUT, 'js/site.js'));
write('js/config.js', `// Generated by site/build.mjs — edit site/site.config.json instead.\nexport const BRAND = ${JSON.stringify(cfg.brand)};\nexport const SITE_URL = ${JSON.stringify(site)};\n`);
write('app/index.html', fs.readFileSync(path.join(ROOT, 'app/index.html'), 'utf8').replaceAll('{{brand}}', esc(cfg.brand)).replaceAll('{{logoHtml}}', logoHtml).replaceAll('{{themeColor}}', cfg.themeColor).replace(/fill='%230E7C66'/g, `fill='${cfg.themeColor.replace('#', '%23')}'`));
write('index.html', homePage());
const urls = ['/'];
for (const tc of toolsContent) { if (!meta(tc.id)) { console.warn('skip unknown tool', tc.id); continue; } write(`${tc.slug}/index.html`, toolPage(tc)); urls.push(`/${tc.slug}/`); }
for (const [k, p] of [['about', '/about/'], ['privacy', '/privacy/'], ['terms', '/terms/'], ['contact', '/contact/']]) { write(`${k}/index.html`, infoPage(k, p)); urls.push(p); }
write('404.html', notFound());
const today = new Date().toISOString().slice(0, 10);
write('sitemap.xml', `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.map(u => `  <url><loc>${site}${u}</loc><lastmod>${today}</lastmod><changefreq>monthly</changefreq><priority>${u === '/' ? '1.0' : '0.8'}</priority></url>`).join('\n')}\n</urlset>\n`);
write('robots.txt', `User-agent: *\nAllow: /\nDisallow: /app/\n\nSitemap: ${site}/sitemap.xml\n`);
if (adsOn) write('ads.txt', `google.com, ${ads.client.replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0\n`);
write('manifest.webmanifest', JSON.stringify({ name: cfg.brand, short_name: cfg.brand, description: cfg.tagline, start_url: '/app/', scope: '/', display: 'standalone', background_color: '#F6F5F1', theme_color: cfg.themeColor, icons: [{ src: FAVICON, sizes: 'any', type: 'image/svg+xml', purpose: 'any' }] }, null, 2));
console.log(`Built ${urls.length} pages into ${path.relative(process.cwd(), OUT) || OUT}${adsOn ? ' (AdSense on)' : ''}`);
