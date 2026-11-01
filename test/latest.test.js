// End-to-end check of /api/local/latest with a mocked ThingSpeak (separate file: server config is read from env at import time).
import test from 'node:test'; import assert from 'node:assert/strict';

process.env.TS_CHANNEL_ID = '123'; process.env.CACHE_MS = '1';
const realFetch = globalThis.fetch;       // used only to call our own local server
let mode = 'empty';                       // what the fake ThingSpeak returns
const hourAgo = () => new Date(Date.now() - 3600e3).toISOString();
globalThis.fetch = async url => {
  const u = String(url), reply = body => ({ status: 200, ok: true, json: async () => body });
  if (u.startsWith('http://127.0.0.1')) return realFetch(url);
  if (u.includes('/feeds/last.json')) {
    if (mode === 'empty') return reply(-1);
    return reply({ created_at: hourAgo(), entry_id: 7, field1: '25', field2: '1', field3: '3000', field4: '30', field5: '30', field6: '0', field7: '0', field8: '1' });
  }
  if (u.includes('/feeds.json')) return reply({ channel: { name: 'c' }, feeds: [] });   // nothing inside the 15 min window
  return { status: 404, ok: false, json: async () => ({}) };
};

const { server } = await import('../server/index.js');
await new Promise(r => server.listen(0, r));
const get = async path => (await fetch(`http://127.0.0.1:${server.address().port}${path}`)).json();
const wait = ms => new Promise(r => setTimeout(r, ms));

test('empty channel -> no-data', async () => {
  mode = 'empty';
  const j = await get('/api/local/latest');
  assert.equal(j.freshness.status, 'no-data'); assert.equal(j.latest, null); assert.equal(j.latestSource, 'none'); assert.equal(j.thingspeak.ok, true);
});

test('old entry outside the 15 min window -> offline with real last-seen time', async () => {
  mode = 'old'; await wait(10);           // let the 1 ms cache expire
  const j = await get('/api/local/latest');
  assert.equal(j.freshness.status, 'offline'); assert.equal(j.latestSource, 'last-entry');
  assert.equal(j.latest.distanceCm, 25); assert.equal(j.latest.levelName, 'WATCH');
  assert.ok(j.freshness.ageMs > 3500e3); assert.ok(j.lastTelemetryAt);
});

test('demo mode is untouched and never uses ThingSpeak', async () => {
  const j = await get('/api/local/latest?mode=demo');
  assert.equal(j.simulated, true); assert.equal(j.latestSource, 'demo'); assert.equal(j.thingspeak, null);
});

test.after(() => server.close());
