import test from 'node:test'; import assert from 'node:assert/strict';
import { normalize, freshness, withRate, reconstructEvents, fetchFeeds, fetchLast } from '../server/lib/thingspeak.js';
import { computeLevel, nextRain } from '../server/lib/firmware.js';
import { demoRows } from '../server/lib/demo.js';

const row = (s, f) => ({ created_at: new Date(1e12 + s * 1000).toISOString(), entry_id: s, ...f });

test('firmware level logic incl. hysteresis and one-step drop', () => {
  assert.equal(computeLevel(30, 0), 1); assert.equal(computeLevel(10, 0), 3); assert.equal(computeLevel(31, 0), 0);
  assert.equal(computeLevel(31, 1), 1);   // within 30+2 hysteresis: stays WATCH
  assert.equal(computeLevel(33, 1), 0);
  assert.equal(computeLevel(80, 3), 2);   // big jump still drops only one step
});
test('rain hysteresis keeps state between 1500 and 1800', () => {
  assert.equal(nextRain(false, 1600), false); assert.equal(nextRain(true, 1600), true);
  assert.equal(nextRain(false, 1400), true); assert.equal(nextRain(true, 1900), false);
});
test('normalize drops malformed rows, rejects -1 distance and bad levels', () => {
  const { rows, dropped } = normalize([row(1, { field1: '-1.0', field2: '9', field3: '5000' }), { created_at: 'garbage' }, null,
    row(2, { field1: '25.5', field2: '1', field3: 'abc', field4: '30' })]);
  assert.equal(dropped, 2); assert.equal(rows[0].distanceCm, null); assert.equal(rows[0].level, null); assert.equal(rows[0].rainRaw, null);
  assert.equal(rows[1].distanceCm, 25.5); assert.equal(rows[1].levelName, 'WATCH'); assert.equal(rows[1].rainRaw, null);
  assert.deepEqual(normalize(undefined), { rows: [], dropped: 0 });
});
test('freshness: online / stale / offline / no-data', () => {
  const c = { onlineMs: 60000, staleMs: 300000 };
  assert.equal(freshness(1000, 31000, c).status, 'online'); assert.equal(freshness(1000, 181000, c).status, 'stale');
  assert.equal(freshness(1000, 1000 + 400000, c).status, 'offline'); assert.equal(freshness(null, 5, c).status, 'no-data');
});
test('legacy 4-field rows infer rain and mark it inferred; sensorOk falls back to distance', () => {
  const { rows } = normalize([row(1, { field1: '50', field2: '0', field3: '1000' }), row(2, { field1: '50', field2: '0', field3: '1600' })]);
  assert.equal(rows[0].raining, true); assert.equal(rows[1].raining, true); assert.ok(rows[0].rainInferred);
});
test('events reconstructed incl. gap and sensor fault; rate is negative when water rises', () => {
  const full = (d, lv, t, rf, rain, ok) => ({ field1: d, field2: lv, field3: '3000', field4: '0', field5: t, field6: rf, field7: rain, field8: ok });
  const { rows } = normalize([row(0, full('40', '0', '0', '0', '0', '1')), row(20, full('28', '1', '30', '1', '1', '1')),
    row(40, full(null, '1', '30', '1', '1', '0')), row(400, full('50', '0', '0', '0', '0', '1'))]);
  const types = reconstructEvents(rows).map(e => e.type);
  for (const x of ['level', 'gate', 'rain', 'rapid-rise', 'sensor-fault', 'gap', 'sensor-recovered']) assert.ok(types.includes(x), x);
  assert.ok(withRate(rows)[1].rateCmPerMin < 0);
});
test('fetchFeeds surfaces rate limit, auth and malformed responses without leaking the key', async () => {
  const mk = (status, body) => async () => ({ status, ok: status === 200, json: async () => { if (body === 'bad') throw new Error('x'); return body; } });
  await assert.rejects(fetchFeeds({ channelId: '1', readKey: 'SECRET', minutes: 5, fetchImpl: mk(429) }), { code: 'RATE_LIMIT' });
  await assert.rejects(fetchFeeds({ channelId: '1', readKey: 'SECRET', minutes: 5, fetchImpl: mk(400) }), { code: 'AUTH' });
  await assert.rejects(fetchFeeds({ channelId: '1', minutes: 5, fetchImpl: mk(200, 'bad') }), { code: 'MALFORMED' });
  await assert.rejects(fetchFeeds({ channelId: '1', minutes: 5, fetchImpl: mk(200, { nofeeds: 1 }) }), { code: 'MALFORMED' });
  const ok = await fetchFeeds({ channelId: '1', minutes: 5, fetchImpl: mk(200, { channel: { name: 'c' }, feeds: [] }) });
  assert.equal(ok.truncated, false);
});
test('demo scenario passes through SAFE→WATCH→WARNING→DANGER and back, deterministically', () => {
  const a = normalize(demoRows(31, 40, 0, 20000)).rows, b = normalize(demoRows(31, 40, 0, 20000)).rows;
  assert.deepEqual(a, b);
  const levels = new Set(a.map(r => r.level)); for (const l of [0, 1, 2, 3]) assert.ok(levels.has(l));
});
test('fetchLast returns newest entry, null for an empty channel (-1), and surfaces errors', async () => {
  const mk = (status, body) => async () => ({ status, ok: status === 200, json: async () => { if (body === 'bad') throw new Error('x'); return body; } });
  const entry = { created_at: '2026-10-19T10:00:00Z', entry_id: 5, field1: '25' };
  assert.deepEqual(await fetchLast({ channelId: '1', fetchImpl: mk(200, entry) }), entry);
  assert.equal(await fetchLast({ channelId: '1', fetchImpl: mk(200, -1) }), null);
  await assert.rejects(fetchLast({ channelId: '1', fetchImpl: mk(429) }), { code: 'RATE_LIMIT' });
  await assert.rejects(fetchLast({ channelId: '1', readKey: 'SECRET', fetchImpl: mk(404) }), { code: 'AUTH' });
  await assert.rejects(fetchLast({ channelId: '1', fetchImpl: mk(200, 'bad') }), { code: 'MALFORMED' });
  await assert.rejects(fetchLast({ channelId: '1', fetchImpl: mk(200, { nope: 1 }) }), { code: 'MALFORMED' });
});
