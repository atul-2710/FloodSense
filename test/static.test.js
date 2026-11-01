import test from 'node:test'; import assert from 'node:assert/strict';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';

const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-dist-'));
fs.mkdirSync(path.join(dist, 'assets')); fs.writeFileSync(path.join(dist, 'index.html'), '<!doctype html><title>FloodSense</title>');
fs.writeFileSync(path.join(dist, 'assets', 'app-abc123.js'), 'console.log(1)'); fs.writeFileSync(path.join(dist, 'favicon.ico'), 'ico');
fs.writeFileSync(path.join(dist, '..', 'fs-secret.txt'), 'TOP SECRET');
process.env.WEB_DIST = dist; delete process.env.MQTT_HOST;
const { server } = await import('../server/index.js');
await new Promise(r => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => { server.closeAllConnections?.(); server.close(); });

test('serves the dashboard page with security headers and no-cache', async () => {
  const r = await fetch(base + '/'); assert.equal(r.status, 200); assert.match(await r.text(), /FloodSense/);
  assert.match(r.headers.get('content-type'), /text\/html/); assert.equal(r.headers.get('cache-control'), 'no-cache'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.match(r.headers.get('content-security-policy'), /default-src 'self'/); assert.equal(r.headers.get('x-frame-options'), 'DENY');
});
test('fingerprinted assets are cached for a year with the right MIME type', async () => {
  const r = await fetch(base + '/assets/app-abc123.js'); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/); assert.match(r.headers.get('cache-control'), /immutable/);
  assert.equal((await fetch(base + '/favicon.ico')).headers.get('content-type'), 'image/x-icon');
});
test('extension-less paths fall back to the app, missing files are real 404s', async () => {
  assert.match(await (await fetch(base + '/alerts')).text(), /FloodSense/); assert.equal((await fetch(base + '/assets/missing.js')).status, 404);
});
test('path traversal cannot read files outside the dashboard folder', async () => {
  for (const p of ['/..%2Ffs-secret.txt', '/%2e%2e/fs-secret.txt', '/..%5Cfs-secret.txt', '/assets/..%2F..%2Ffs-secret.txt', '/%00']) {
    const r = await fetch(base + p); const t = await r.text(); assert.ok(!t.includes('TOP SECRET'), p); }
});
test('API routes still win, unknown API paths return JSON 404, non-GET is refused for files', async () => {
  const h = await (await fetch(base + '/api/health')).json(); assert.equal(h.ok, true);
  const nf = await fetch(base + '/api/nope'); assert.equal(nf.status, 404); assert.match(nf.headers.get('content-type'), /json/);
  assert.equal((await fetch(base + '/', { method: 'POST' })).status, 405);
  assert.equal((await fetch(base + '/api/local/stream')).status, 204);          // live feed not configured: browsers stop retrying
});
