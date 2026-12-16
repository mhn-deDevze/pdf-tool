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
const logoHtml = words.length > 1 ? `${esc(words.slice(0, -1).join(' '))}<b>${esc(words.at(-1))}</b>` : `<b>${esc(cfg.brand)}</b>`;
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
      <div class="mm"><button class="mm-btn" aria-expanded="false" aria-controls="mm-panel">All tools <span aria-hidden="true">▾</span></button><div class="mm-panel" id="mm-panel">${menu}</div></div>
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
    <div class="sf-brand"><a class="logo" href="/">${LOGO_SVG}<span>${logoHtml}</span></a><p>${esc(cfg.tagline)}. Your files are processed on your own device and never uploaded.</p></div>
    <div class="sf-cols">${cols}<div><h4>${esc(cfg.brand)}</h4><a href="/about/">About</a><a href="/contact/">Contact</a><a href="/privacy/">Privacy Policy</a><a href="/terms/">Terms of Use</a><a href="/app/">Open editor</a></div></div>
  </div>
  <div class="sf-bottom">© ${year} ${esc(cfg.brand)}. Free to use, supported by advertising.</div>
</footer>
<script src="/js/site.js" defer></script>
</body></html>`;
}
const toolCard = id => { const t = meta(id), tc = toolsContent.find(x => x.id === id); if (!t || !tc) return ''; return `<a class="tcard" href="/${tc.slug}/"><span class="ic" style="background:${t.color}">${t.icon}</span><span><b>${esc(t.name)}</b><small>${esc(t.desc)}</small></span></a>`; };
const faqBlock = faq => `<section class="faq"><h2>Frequently asked questions</h2>${faq.map(f => `<details><summary>${esc(fill(f.q))}</summary><div>${esc(fill(f.a))}</div></details>`).join('')}</section>`;
const faqLd = faq => ({ '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faq.map(f => ({ '@type': 'Question', name: fill(f.q), acceptedAnswer: { '@type': 'Answer', text: fill(f.a) } })) });

const IMGS = '.jpg,.jpeg,.png,.webp,.gif,.bmp,image/*';
const ACCEPT = { 'jpg-to-pdf': IMGS, 'resize-image': IMGS, 'image-kb': IMGS, 'compress-image': IMGS, 'convert-image': IMGS, 'word-to-pdf': '.docx,.txt,.md' };
const MULTI = new Set(['merge', 'jpg-to-pdf', 'resize-image', 'image-kb', 'compress-image', 'convert-image']);
const dropzone = (toolId, label) => `<div class="drop" data-drop data-tool="${toolId}" data-accept="${ACCEPT[toolId] || '.pdf,application/pdf'}" ${MULTI.has(toolId) ? 'data-multiple' : ''} tabindex="0" role="button">
  <div class="drop-ic" aria-hidden="true"><svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M12 17v-6M9.5 13.5 12 11l2.5 2.5"/></svg></div>
  <div class="drop-btn btn primary">${esc(label)}</div>
  <div class="drop-hint">or drop ${MULTI.has(toolId) ? 'files' : 'a file'} here · nothing is uploaded</div>
</div>`;

/* ---------- pages ---------- */
function homePage() {
  const h = pages.home;
  const grid = CATS.map(c => `<h3 class="cat">${esc(c.name)}</h3><div class="tgrid">${TOOLS.filter(t => t.cat === c.id).map(t => toolCard(t.id)).join('')}</div>`).join('');
  const ld = [{ '@context': 'https://schema.org', '@type': 'WebApplication', name: cfg.brand, url: site + '/', applicationCategory: 'BusinessApplication', operatingSystem: 'Any (web browser)', offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' }, description: fill(h.metaDescription) },
    { '@context': 'https://schema.org', '@type': 'Organization', name: cfg.brand, url: site + '/', email: cfg.email }, faqLd(h.faq)];
  return head({ title: h.metaTitle, description: h.metaDescription, pathName: '/', jsonld: ld }) + header() + `
<main>
  <section class="hero">
    <div class="hero-in">
      <h1>${esc(fill(h.h1))}</h1>
      <p class="lead">${esc(fill(h.lead))}</p>
      ${dropzone('edit', 'Choose a PDF to edit')}
      <ul class="badges"><li>🔒 Files never leave your device</li><li>✓ No sign-up</li><li>✓ No watermarks</li><li>✓ Works on phone &amp; desktop</li></ul>
    </div>
  </section>
  <section class="wrap"><h2 class="sec">Popular tools</h2><div class="tgrid">${popular.map(toolCard).join('')}</div></section>
  ${adUnit('top')}
  <section class="wrap why"><h2 class="sec">Why ${esc(cfg.brand)}</h2><div class="why-grid">${h.why.map(w => `<div class="why-c"><h3>${esc(fill(w.title))}</h3><p>${esc(fill(w.text))}</p></div>`).join('')}</div></section>
  <section class="wrap"><h2 class="sec">All PDF tools</h2>${grid}</section>
  ${adUnit('inContent')}
  <section class="wrap">${faqBlock(h.faq)}</section>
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
      <h1>${esc(fill(tc.h1))}</h1>
      <p class="lead">${esc(fill(tc.tagline))}</p>
      ${dropzone(tc.id, t.cat === 'image' ? (MULTI.has(tc.id) ? 'Choose images' : 'Choose an image') : MULTI.has(tc.id) ? 'Choose files' : t.cat === 'to' ? 'Choose a file' : 'Choose a PDF')}
      <ul class="badges"><li>🔒 Processed on your device</li><li>✓ Free, no sign-up</li><li>✓ No watermarks</li></ul>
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
