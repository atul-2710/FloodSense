import test from 'node:test'; import assert from 'node:assert/strict';
import { LOCATIONS, parseWeather, parseFlood, computeOutlook, validateObservations, SOURCES, imdClass, getWeather, clearCache, weatherUrl, INCIDENTS } from '../server/lib/live.js';

const NOW = Date.UTC(2026, 9, 20, 6, 0, 0);
const hours = n => Array.from({ length: n }, (_, i) => Math.floor(NOW / 1000) - 3600 * 24 + i * 3600);   // starts 24 h before NOW
const wxRaw = (mm = 0, n = 72) => ({ current: { time: Math.floor(NOW / 1000), temperature_2m: 30, relative_humidity_2m: 70, precipitation: 0, wind_speed_10m: 9, wind_direction_10m: 90, cloud_cover: 40 },
  hourly: { time: hours(n), temperature_2m: hours(n).map(() => 29), relative_humidity_2m: hours(n).map(() => 70), precipitation: hours(n).map(() => mm),
    precipitation_probability: hours(n).map(() => 60), wind_speed_10m: hours(n).map(() => 8), cloud_cover: hours(n).map(() => 50) } });
const wxAll = mm => LOCATIONS.map(() => wxRaw(mm));
const dailyRaw = (cur, peak) => ({ daily: { time: ['2026-10-18', '2026-10-19', '2026-10-20', '2026-10-21', '2026-10-22'],
  river_discharge: [cur, cur, cur, peak, peak], river_discharge_mean: [cur, cur, cur, peak, peak], river_discharge_max: [cur, cur, cur, peak, peak] } });
const floodAll = (c, p) => LOCATIONS.map(() => dailyRaw(c, p));

test('imd rainfall classes use the standard 24 h boundaries', () => {
  assert.equal(imdClass(0), 'No rain'); assert.equal(imdClass(20), 'Moderate'); assert.equal(imdClass(64.5), 'Heavy');
  assert.equal(imdClass(120), 'Very heavy'); assert.equal(imdClass(210), 'Extremely heavy');
});
test('parseWeather separates model analysis from forecast and keeps nulls as null', () => {
  const raw = wxAll(1); raw[0].hourly.precipitation[0] = null;
  const locs = parseWeather(raw, LOCATIONS, NOW);
  assert.equal(locs.length, 6); assert.equal(locs[0].hourly[0].precip, null);
  assert.equal(locs[0].hourly[0].kind, 'analysis'); assert.equal(locs[0].hourly.at(-1).kind, 'forecast');
  assert.equal(locs[0].current.temperature, 30);
});
test('parseWeather / parseFlood reject malformed or wrong-sized responses', () => {
  assert.throws(() => parseWeather([wxRaw()], LOCATIONS, NOW), { code: 'MALFORMED' });
  assert.throws(() => parseWeather(LOCATIONS.map(() => ({})), LOCATIONS, NOW), { code: 'MALFORMED' });
  assert.throws(() => parseFlood(LOCATIONS.map(() => ({ daily: {} })), LOCATIONS, NOW), { code: 'MALFORMED' });
  const f = parseFlood(floodAll(1000, 2000), LOCATIONS, NOW)[1];
  assert.equal(f.id, 'valmikinagar'); assert.equal(f.daily[0].kind, 'analysis'); assert.equal(f.daily[4].kind, 'forecast');
});
test('outlook: insufficient data is reported honestly, never guessed', () => {
  assert.equal(computeOutlook(null, null, NOW).status, 'insufficient');
  assert.equal(computeOutlook(parseWeather(wxAll(0), LOCATIONS, NOW).map(l => ({ ...l, hourly: l.hourly.slice(0, 26) })), null, NOW).status, 'insufficient'); // only ~2 forecast hours
});
test('outlook levels follow the documented method and list their inputs and limits', () => {
  const w = mm => parseWeather(wxAll(mm), LOCATIONS, NOW);
  const low = computeOutlook(w(0), parseFlood(floodAll(1000, 1000), LOCATIONS, NOW), NOW);
  assert.equal(low.level, 'Low'); assert.equal(low.inputs.discharge.trend, 'steady');
  const mid = computeOutlook(w(3), parseFlood(floodAll(1000, 1000), LOCATIONS, NOW), NOW);   // 3 mm x 24 h = 72 mm -> heavy
  assert.equal(mid.level, 'Elevated'); assert.equal(mid.inputs.rainClass, 'Heavy');
  const high = computeOutlook(w(3), parseFlood(floodAll(1000, 2000), LOCATIONS, NOW), NOW);  // heavy + discharge doubling
  assert.equal(high.level, 'High'); assert.ok(high.method && high.limitations.length >= 4 && high.experimental);
  const noFlood = computeOutlook(w(0), null, NOW);
  assert.equal(noFlood.status, 'ok'); assert.ok(noFlood.missing.includes('River discharge model'));
});
test('getWeather caches, and serves the last good data flagged stale when the provider fails', async () => {
  clearCache(); let calls = 0, fail = false;
  const fetchImpl = async () => { calls++; if (fail) return { status: 500, ok: false, json: async () => ({}) }; return { status: 200, ok: true, json: async () => wxAll(0) }; };
  const a = await getWeather({ fetchImpl, now: NOW }); assert.equal(a.cached, false); assert.equal(a.data.length, 6);
  const b = await getWeather({ fetchImpl, now: NOW + 1000 }); assert.equal(b.cached, true); assert.equal(calls, 1);
  fail = true;
  const c = await getWeather({ fetchImpl, now: NOW + 16 * 60e3 });
  assert.equal(c.stale, true); assert.equal(c.error.code, 'HTTP'); assert.equal(c.data.length, 6);
  clearCache();
  const d = await getWeather({ fetchImpl, now: NOW }); assert.equal(d.data, null); assert.ok(d.error);   // no cache + failure = honest error
});
test('weather URL asks for every grid point in one request; incidents all carry a source link', () => {
  const u = weatherUrl(); assert.equal(u.searchParams.get('latitude').split(',').length, LOCATIONS.length);
  for (const i of INCIDENTS) { assert.match(i.url, /^https:\/\//); assert.ok(i.publisher && i.date && i.summary); }
});

const good = { stationName: 'Test Station', river: 'Gandak', agency: 'CWC', parameter: 'water_level', value: 54.2, unit: 'm',
  observedAt: '2026-10-20T08:00:00+05:30', enteredBy: 'Team', sourceUrl: 'https://indiawris.gov.in/', warningLevel: 54, dangerLevel: 55 };
test('observations: a complete entry is accepted and normalised', () => {
  const r = validateObservations({ observations: [good] }, NOW);
  assert.equal(r.rejected.length, 0); assert.equal(r.observations[0].t, Date.parse('2026-10-20T08:00:00+05:30'));
  assert.equal(r.observations[0].dangerLevel, 55); assert.equal(r.observations[0].key, 'Test Station|water_level');
});
test('observations: bad entries are rejected with a reason, never silently kept', () => {
  const bad = [
    { ...good, value: '54.2' }, { ...good, unit: 'cm' }, { ...good, parameter: 'rain' }, { ...good, observedAt: 'yesterday' },
    { ...good, observedAt: '2026-10-25T00:00:00Z' }, { ...good, sourceUrl: 'http://x.example' }, { ...good, enteredBy: '' }, { ...good, dangerLevel: 'high' }, null,
  ];
  const r = validateObservations({ observations: [good, ...bad] }, NOW);
  assert.equal(r.observations.length, 1); assert.equal(r.rejected.length, bad.length);
  assert.match(r.rejected[3].reason, /valid date-time/); assert.match(r.rejected[4].reason, /future/); assert.match(r.rejected[1].reason, /unit/);
});
test('observations: missing or empty input gives an empty result, not an error', () => {
  assert.deepEqual(validateObservations(null, NOW), { observations: [], rejected: [] });
  assert.deepEqual(validateObservations({ observations: [] }, NOW).observations, []);
});
test('registry lists India-WRIS as link-only and observations as curated', () => {
  assert.equal(SOURCES.find(s => s.id === 'india-wris').integration, 'link-only');
  assert.equal(SOURCES.find(s => s.id === 'official-observations').integration, 'curated');
});
