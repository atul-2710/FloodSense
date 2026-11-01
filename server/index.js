import './lib/env.js';
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { getWeather, getFlood, computeOutlook, validateObservations, INCIDENTS, SOURCES, LOCATIONS, sourceStatus } from './lib/live.js';
import { RANGES, fetchFeeds, fetchLast, normalize, freshness, withRate, reconstructEvents } from './lib/thingspeak.js';
import { demoRows } from './lib/demo.js';
import { mqttConnect } from './lib/mqtt.js';
import { createHub } from './lib/stream.js';
import { parseWeather, weatherUrl } from './lib/weather.js';
import { serveStatic } from './lib/static.js';
import path from 'node:path';

const env = process.env;
const cfg = { port: +env.PORT || 8787, channelId: env.TS_CHANNEL_ID, readKey: env.TS_READ_KEY || '',
  device: env.DEVICE_NAME || 'FloodSense ESP32 Prototype', sourceMode: env.DATA_SOURCE_MODE || 'wokwi',
  onlineMs: +env.ONLINE_MS || 60000, staleMs: +env.STALE_MS || 300000, cacheMs: +env.CACHE_MS || 15000,
  demoStepMs: +env.DEMO_STEP_MS || 5000 };   // demo plays faster than real 20 s uploads for presentations
let demoEpoch = Date.now();
// Live MQTT feed (optional). Credentials live only in this process; the browser talks to /api/local/stream.
const hub = createHub({ timeoutMs: +env.ESP_TIMEOUT_MS || 15000, maxClients: +env.STREAM_MAX_CLIENTS || 100 });
const DIST = path.resolve(env.WEB_DIST || fileURLToPath(new URL('../web/dist', import.meta.url)));   // built dashboard, served when present
// Presence topics. Device: <base>/status (retained, last-will "offline"), <base>/telemetry (heartbeat), <base>/ack (server -> ESP).
// Server: tidesignal/server/status (retained, last-will "offline"). Both sides therefore know whether the other is alive.
const T_TEL = env.MQTT_TOPIC || 'tidesignal/proto1/telemetry', BASE = T_TEL.replace(/\/[^/]*$/, '');
const T_DEV = `${BASE}/status`, T_ACK = `${BASE}/ack`, T_SRV = env.MQTT_SERVER_STATUS_TOPIC || 'tidesignal/server/status';
if (env.MQTT_HOST) {
  hub.configure();
  let ackTimer = null;
  const mq = mqttConnect({ host: env.MQTT_HOST, port: +env.MQTT_PORT || 8883, secure: env.MQTT_TLS !== 'false', username: env.MQTT_USER, password: env.MQTT_PASS,
    clientId: `tidesignal-server-${Math.random().toString(16).slice(2, 8)}`, topics: [T_TEL, T_DEV], will: { topic: T_SRV, payload: 'offline', retain: true },
    onMessage: (t, payload) => (t === T_DEV ? hub.onDeviceStatus(payload.toString('utf8')) : hub.ingest(payload.toString('utf8'))),
    onConnect: () => {
      mq.publish(T_SRV, 'online', true);
      clearInterval(ackTimer);
      ackTimer = setInterval(() => mq.publish(T_ACK, JSON.stringify({ t: Date.now(), seq: hub.info().received })), 5000);   // "I hear you" every 5 s
    },
    onStatus: s => { if (s.state !== 'connected') clearInterval(ackTimer); hub.setStatus(s); } });
}
const cache = new Map(); const status = { lastOk: null, lastError: null };

async function loadLocal(mode, range) {
  const minutes = RANGES[range];
  if (!minutes) throw Object.assign(new Error('Invalid range'), { http: 400 });
  const now = Date.now();
  if (mode === 'demo') {                                   // simulated, isolated from ThingSpeak
    const step = Math.floor((now - demoEpoch) / cfg.demoStepMs);
    const rows = normalize(demoRows(step, 2000, demoEpoch, cfg.demoStepMs)).rows;
    return { rows, dropped: 0, truncated: false, channelName: 'DEMO SCENARIO (simulated)', now, simulated: true, cached: false };
  }
  if (!cfg.channelId) throw Object.assign(new Error('TS_CHANNEL_ID not configured'), { http: 503, code: 'CONFIG' });
  const key = `live:${range}`, hit = cache.get(key);
  if (hit && now - hit.at < cfg.cacheMs) return { ...hit.v, now, cached: true };
  try {
    const f = await fetchFeeds({ channelId: cfg.channelId, readKey: cfg.readKey, minutes });
    const v = { ...normalize(f.feeds), truncated: f.truncated, channelName: f.channelName, simulated: false };
    cache.set(key, { at: now, v }); status.lastOk = now; status.lastError = null;
    return { ...v, now, cached: false };
  } catch (e) {
    e.code ||= 'NETWORK'; status.lastError = { at: now, code: e.code, message: e.message };
    if (hit) return { ...hit.v, now, cached: true, staleCache: true, error: status.lastError }; // serve last good, flagged
    throw Object.assign(e, { http: 502 });
  }
}

/** Newest entry ever recorded (not limited to the 15-minute window). Used so a silent device shows OFFLINE with its real last-seen time instead of "no-data". */
async function loadLastEntry(now) {
  if (!cfg.channelId) return { row: null, error: null };
  const hit = cache.get('last');
  if (hit && now - hit.at < cfg.cacheMs) return { row: hit.row, error: null };
  try {
    const f = await fetchLast({ channelId: cfg.channelId, readKey: cfg.readKey });
    const row = f ? normalize([f]).rows[0] ?? null : null;
    cache.set('last', { at: now, row }); status.lastOk = now; status.lastError = null;
    return { row, error: null };
  } catch (e) {
    e.code ||= 'NETWORK'; status.lastError = { at: now, code: e.code, message: e.message };
    return { row: hit?.row ?? null, error: status.lastError };      // serve last good value, flagged by the error
  }
}

const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };

const routes = {
  '/api/health': async () => ({ ok: true, thingspeakConfigured: !!cfg.channelId, status, stream: hub.info() }),
  async '/api/weather'() {
    const loc = { lat: +env.WEATHER_LAT || 26.47, lon: +env.WEATHER_LON || 84.44, label: env.WEATHER_LABEL || 'Gopalganj area, Gandak basin, Bihar (model grid point)' };
    const key = `wx:${loc.lat},${loc.lon}`, hit = cache.get(key), now = Date.now();
    if (hit && now - hit.at < 10 * 60e3) return { ...hit.v, cached: true };
    try {
      const res = await fetch(weatherUrl({ base: env.WEATHER_API_BASE || 'https://api.open-meteo.com', ...loc }), { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw Object.assign(new Error(res.status === 429 ? 'Weather provider rate limit' : `Weather provider HTTP ${res.status}`), { code: 'HTTP' });
      const v = parseWeather(await res.json().catch(() => { throw Object.assign(new Error('Malformed weather JSON'), { code: 'MALFORMED' }); }), loc, now);
      cache.set(key, { at: now, v }); return { ...v, cached: false };
    } catch (e) {
      if (hit) return { ...hit.v, cached: true, stale: true, error: e.message };      // serve the last good copy, flagged
      throw Object.assign(e, { http: 502, code: e.code || 'NETWORK' });
    }
  },
  async '/api/local/latest'(q) {
    const d = await loadLocal(q.get('mode') === 'demo' ? 'demo' : 'live', '15m');
    const rows = withRate(d.rows);
    let last = rows.at(-1) ?? null, source = last ? 'window' : 'none', lastErr = null;
    if (!last && !d.simulated) {                              // nothing in the last 15 min: look up the newest entry of any age
      const o = await loadLastEntry(d.now); lastErr = o.error;
      if (o.row) { last = withRate([o.row])[0]; source = 'last-entry'; }
    }
    const err = d.error ?? lastErr;
    return { device: { name: cfg.device, sourceMode: d.simulated ? 'demo' : cfg.sourceMode, channelId: d.simulated ? null : cfg.channelId },
      simulated: d.simulated, freshness: freshness(last?.t, d.now, cfg), latest: last,
      latestSource: d.simulated ? 'demo' : source, lastTelemetryAt: last?.iso ?? null, serverTime: d.now,
      thingspeak: d.simulated ? null : { ok: !err, cached: d.cached, lastOk: status.lastOk, error: err },
      label: 'Gandak River, Bihar — Prototype Demonstration Location' };
  },
  async '/api/local/history'(q) {
    const d = await loadLocal(q.get('mode') === 'demo' ? 'demo' : 'live', q.get('range') || '1h');
    return { simulated: d.simulated, truncated: d.truncated, dropped: d.dropped, rows: withRate(d.rows), cached: d.cached,
      note: d.truncated ? 'ThingSpeak returns max 8000 entries; oldest data in this range is cut off.' : null,
      error: d.error ?? null, serverTime: d.now };
  },
  async '/api/local/events'(q) {
    const d = await loadLocal(q.get('mode') === 'demo' ? 'demo' : 'live', q.get('range') || '24h');
    return { simulated: d.simulated, events: reconstructEvents(d.rows).reverse(), serverTime: d.now,
      limitations: 'Reconstructed from 20 s telemetry; shorter events and Telegram history are not available.' };
  },
  async '/api/live/weather'() {
    const r = await getWeather();
    return { fetchedAt: r.at, cached: r.cached, stale: r.stale, error: r.error, provider: 'Open-Meteo', attribution: 'Weather data by Open-Meteo.com', locations: r.data ?? [] };
  },
  async '/api/live/flood'() {
    const r = await getFlood();
    return { fetchedAt: r.at, cached: r.cached, stale: r.stale, error: r.error, provider: 'Open-Meteo Flood API (GloFAS)', attribution: 'River discharge from GloFAS via Open-Meteo.com',
      note: 'Modelled discharge, not a gauge measurement. 1 m³/s is about 35.3 cusecs.', locations: r.data ?? [] };
  },
  async '/api/live/outlook'() {
    const [w, f] = await Promise.all([getWeather(), getFlood()]);
    return computeOutlook(w.data, f.data, Date.now());
  },
  async '/api/live/observations'() {
    const file = process.env.OBS_FILE || fileURLToPath(new URL('./data/official-observations.json', import.meta.url));
    let raw = null, fileError = null;
    try { raw = JSON.parse(await readFile(file, 'utf8')); }
    catch (e) { fileError = e.code === 'ENOENT' ? 'Observation file not found' : 'Observation file is not valid JSON'; }
    const v = validateObservations(raw, Date.now());
    return { ...v, fileError, serverTime: Date.now(), note: 'Official readings transcribed by hand from India-WRIS / CWC. Check each entry against its source link.' };
  },
  async '/api/live/incidents'() { return { reviewed: '2026-10-20', note: 'Curated from the linked published reports; not a live feed and not exhaustive.', incidents: INCIDENTS }; },
  async '/api/live/sources'() { const st = sourceStatus();
    return { sources: SOURCES.map(s => ({ ...s, lastOk: st[s.id]?.lastOk ?? null, lastError: st[s.id]?.lastError ?? null })), locations: LOCATIONS }; },
  async '/api/demo/reset'(_q, method) { if (method !== 'POST') throw Object.assign(new Error('Use POST'), { http: 405 }); demoEpoch = Date.now(); return { ok: true }; },
};

export const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/api/local/stream') {                // Server-Sent Events: live samples pushed from the MQTT feed
    if (!hub.info().configured) { res.writeHead(204); return res.end(); }   // 204 tells EventSource to stop retrying
    if (!hub.attach(req, res)) { res.writeHead(503, { 'content-type': 'application/json' }); res.end('{"error":"Too many live viewers"}'); }
    return;
  }
  const h = routes[u.pathname];
  if (!h) { if (!u.pathname.startsWith('/api/') && serveStatic(req, res, u.pathname, DIST)) return; return json(res, 404, { error: 'Not found' }); }
  try { json(res, 200, await h(u.searchParams, req.method)); }
  catch (e) { json(res, e.http || 500, { error: e.message, code: e.code || 'ERROR' }); }  // never leaks keys: URLs are not in messages
});
if (process.argv[1].endsWith('index.js')) server.listen(cfg.port, () => console.log(`FloodSense API on :${cfg.port}`));
