// Tiny static server for the built site in ./public. No dependencies. Usage: node server.js [port]
// Builds the site first (node site/build.mjs) so changes to the source are always picked up.
const http = require('http'), fs = require('fs'), path = require('path');
if (!process.argv.includes('--no-build')) require('child_process').execFileSync(process.execPath, [path.join(__dirname, 'site/build.mjs')], { stdio: 'inherit' });
const root = path.join(__dirname, 'public'), port = +process.argv[2] || +process.env.PORT || 5178;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.map': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm', '.ttf': 'font/ttf', '.gz': 'application/gzip' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  let f = path.normalize(path.join(root, p));
  if (!f.startsWith(root)) { res.writeHead(403); return res.end(); }
  try { if (fs.statSync(f).isDirectory()) { if (!p.endsWith('/')) { res.writeHead(301, { Location: p + '/' }); return res.end(); } f = path.join(f, 'index.html'); } } catch {}
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end(fs.existsSync(path.join(root, '404.html')) ? fs.readFileSync(path.join(root, '404.html')) : 'Not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
});
const openUrl = url => { const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'start ""' : 'xdg-open'; require('child_process').exec(`${cmd} ${url}`); };
server.on('error', e => {
  if (e.code === 'EADDRINUSE') { console.log(`\n  Folio PDF already seems to be running on port ${port} — opening it.\n`); if (!process.argv.includes('--no-open')) openUrl(`http://localhost:${port}`); setTimeout(() => process.exit(0), 500); }
  else throw e;
});
server.listen(port, '127.0.0.1', () => {
  const url = `http://localhost:${port}`;
  console.log(`\n  Folio PDF is running at ${url}\n  Keep this window open while you use it. Press Ctrl+C to stop.\n`);
  if (!process.argv.includes('--no-open')) openUrl(url);
});
