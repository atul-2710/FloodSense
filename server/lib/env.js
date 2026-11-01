// Minimal .env loader (no dependency, works on Node 18+). Real environment variables win.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const file = fileURLToPath(new URL('../../.env', import.meta.url));
try {
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!m || line.trim().startsWith('#')) continue;
    let v = m[2];
    if (/^(['"]).*\1$/.test(v)) v = v.slice(1, -1); else v = v.replace(/\s+#.*$/, '').trim();
    if (v.startsWith('your_')) continue;                 // untouched placeholder = not configured
    if (process.env[m[1]] === undefined) process.env[m[1]] = v;
  }
} catch { console.warn('No .env file found; using environment variables only.'); }
