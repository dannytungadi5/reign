// Headless smoke test of the dashboard: a local static server, every external request blocked or mocked (no live network),
// then: no uncaught page error, all six sections render with their heading, none is left as an empty box.
// Needs a Chrome binary (CHROME_PATH, or google-chrome on the GitHub runner); skips with a visible note when there is none.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = process.env.CHROME_PATH || ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser'].find((p) => fs.existsSync(p));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.md': 'text/plain' };
test('dashboard renders six sections with no uncaught page error (network mocked)', { skip: chrome ? false : 'no Chrome binary found (set CHROME_PATH)', timeout: 90000 }, async () => {
  const puppeteer = (await import('puppeteer-core')).default;
  const srv = http.createServer((req, res) => {
    const p = path.join(root, decodeURIComponent(req.url.split('?')[0].replace(/\/$/, '/index.html')));
    if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + srv.address().port;
  const browser = await puppeteer.launch({ executablePath: chrome, headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', (e) => errors.push(String(e.message)));
    await page.setRequestInterception(true);
    page.on('request', (r) => {
      if (r.url().startsWith(base)) return r.continue();
      // Mocked feed: an empty mirror-node topic and JSON-RPC errors; everything else is refused. No live network is touched.
      if (/mirrornode/.test(r.url())) return r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ messages: [], links: { next: null } }) });
      if (r.method() === 'POST') return r.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'mocked: no network in test' } }) });
      return r.abort();
    });
    await page.goto(base + '/dashboard/index.html', { waitUntil: 'load' });
    await new Promise((r) => setTimeout(r, 6000));
    const state = await page.evaluate(() => [1, 2, 3, 4, 5, 6].map((i) => { const s = document.getElementById('p' + i); return { i, heading: s?.querySelector('h2')?.textContent || null, textLen: (s?.textContent || '').length }; }));
    const stuck = await page.evaluate(() => [...document.querySelectorAll('section.card *')].filter((e) => e.children.length === 0 && /^loading\.\.\.$/.test(e.textContent.trim())).length);
    assert.equal(stuck, 0, stuck + ' element(s) still say loading after 6 s (each section must show data or a clear error)');
    for (const s of state) { assert.ok(s.heading, 'section p' + s.i + ' missing'); assert.ok(s.textLen > 80, 'section p' + s.i + ' is empty'); }
    assert.deepEqual(errors, [], 'uncaught page errors: ' + errors.join(' | '));
  } finally { await browser.close(); srv.close(); }
});
