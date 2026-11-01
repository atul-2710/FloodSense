// Serves the built dashboard (web/dist) from the same process as the API, so one host runs everything.
import fs from 'node:fs';
import path from 'node:path';

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.map': 'application/json', '.woff2': 'font/woff2' };
// Everything is same-origin; inline styles are used by the UI, scripts are never inline.
const SECURITY = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'" };
const end = (res, code, headers = {}, body) => { res.writeHead(code, { ...SECURITY, ...headers }); res.end(body); return true; };
const statOf = f => { try { const s = fs.statSync(f); return s; } catch { return null; } };

/** Returns true when the request was answered. Returns false if there is no dist folder (API-only mode). */
export function serveStatic(req, res, pathname, dist) {
  if (!dist || !statOf(dist)?.isDirectory()) return false;
  if (req.method !== 'GET' && req.method !== 'HEAD') return end(res, 405, { allow: 'GET, HEAD' });
  let rel; try { rel = decodeURIComponent(pathname); } catch { return end(res, 400); }
  if (rel.includes('\0')) return end(res, 400);
  const file = path.resolve(dist, '.' + path.posix.normalize('/' + rel));
  if (file !== dist && !file.startsWith(dist + path.sep)) return end(res, 403);          // path traversal guard (also covers Windows separators)
  let target = file, st = statOf(target);
  if (st?.isDirectory()) { target = path.join(target, 'index.html'); st = statOf(target); }
  if (!st) {
    if (path.extname(rel)) return end(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'Not found');   // missing asset: a real 404
    target = path.join(dist, 'index.html'); st = statOf(target);                           // extension-less path: single-page-app fallback
    if (!st) return end(res, 404, { 'content-type': 'text/plain; charset=utf-8' }, 'Dashboard not built. Run: npm run build');
  }
  const hashed = target.startsWith(path.join(dist, 'assets') + path.sep);                    // Vite fingerprints files in /assets
  res.writeHead(200, { ...SECURITY, 'content-type': MIME[path.extname(target).toLowerCase()] ?? 'application/octet-stream', 'content-length': st.size,
    'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache' });
  if (req.method === 'HEAD') { res.end(); return true; }
  fs.createReadStream(target).pipe(res); return true;
}
