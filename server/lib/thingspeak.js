import { LEVEL_NAME, nextRain } from './firmware.js';
const num = v => { if (v == null || v === '') return null; const n = Number(v); return Number.isFinite(n) ? n : null; };
const bool = v => { const n = num(v); return n === 0 || n === 1 ? n === 1 : null; };

/** Validate + normalise raw ThingSpeak feed rows. Malformed rows are dropped and counted. */
export function normalize(feeds) {
  const out = []; let dropped = 0; let rain = false;
  for (const f of Array.isArray(feeds) ? feeds : []) {
    const t = Date.parse(f?.created_at);
    if (!Number.isFinite(t)) { dropped++; continue; }
    let d = num(f.field1);
    if (d !== null && (d <= 0 || d > 450)) d = null;           // -1.0 / out of HC-SR04 range = invalid
    const lv = num(f.field2);
    const level = lv !== null && Number.isInteger(lv) && lv >= 0 && lv <= 3 ? lv : null;
    const adc = num(f.field3);
    const rainRaw = adc !== null && adc >= 0 && adc <= 4095 ? adc : null;
    const reported = bool(f.field7);                            // legacy rows lack field7 -> infer
    if (reported !== null) rain = reported; else if (rainRaw !== null) rain = nextRain(rain, rainRaw);
    out.push({ t, iso: new Date(t).toISOString(), entryId: num(f.entry_id),
      distanceCm: d, level, levelName: level === null ? null : LEVEL_NAME[level], rainRaw,
      gateAngle: num(f.field4), gateTarget: num(f.field5), risingFast: bool(f.field6),
      raining: rainRaw === null && reported === null ? null : rain, rainInferred: reported === null,
      sensorOk: bool(f.field8) ?? (d !== null) });
  }
  out.sort((a, b) => a.t - b.t);
  return { rows: out, dropped };
}

export function freshness(lastT, now, { onlineMs, staleMs }) {
  if (lastT == null) return { status: 'no-data', ageMs: null };
  const ageMs = Math.max(0, now - lastT);
  return { status: ageMs <= onlineMs ? 'online' : ageMs <= staleMs ? 'stale' : 'offline', ageMs };
}

/** Rate of change of distance (cm/min) between consecutive valid rows. Negative = water rising. */
export function withRate(rows) {
  let prev = null;
  return rows.map(r => {
    let rate = null;
    if (r.distanceCm !== null && prev && r.t > prev.t) rate = ((r.distanceCm - prev.distanceCm) / (r.t - prev.t)) * 60000;
    if (r.distanceCm !== null) prev = r;
    return { ...r, rateCmPerMin: rate === null ? null : Math.round(rate * 100) / 100 };
  });
}

/** Events reconstructed by diffing consecutive uploads. Telegram history is NOT available. */
export function reconstructEvents(rows, gapMs = 90000) {
  const ev = []; const add = (r, type, text, extra = {}) => ev.push({ t: r.t, iso: r.iso, type, text, source: 'reconstructed', ...extra });
  for (let i = 1; i < rows.length; i++) {
    const p = rows[i - 1], r = rows[i];
    if (r.t - p.t > gapMs) add(r, 'gap', `Telemetry gap of ${Math.round((r.t - p.t) / 1000)} s`);
    if (r.level !== null && p.level !== null && r.level !== p.level)
      add(r, 'level', `Flood state ${p.levelName} → ${r.levelName}`, { from: p.level, to: r.level });
    if (r.gateTarget !== null && p.gateTarget !== null && r.gateTarget !== p.gateTarget)
      add(r, 'gate', `Gate target ${p.gateTarget}° → ${r.gateTarget}° (actual ${r.gateAngle ?? '?'}°)`);
    if (r.raining !== null && p.raining !== null && r.raining !== p.raining)
      add(r, 'rain', r.raining ? 'Rain detected' : 'Rain stopped', r.rainInferred ? { note: 'inferred from ADC' } : {});
    if (r.risingFast === true && p.risingFast === false) add(r, 'rapid-rise', 'Rapid distance decrease detected (water possibly rising fast)');
    if (r.sensorOk === false && p.sensorOk !== false) add(r, 'sensor-fault', 'Ultrasonic sensor stopped returning valid echoes');
    if (r.sensorOk === true && p.sensorOk === false) add(r, 'sensor-recovered', 'Ultrasonic sensor recovered');
  }
  return ev;
}

/** Newest single entry of the channel, regardless of age. Returns the raw feed object, or null if the channel has no entries. */
export async function fetchLast({ channelId, readKey, timeoutMs = 8000, fetchImpl = fetch }) {
  const u = new URL(`https://api.thingspeak.com/channels/${encodeURIComponent(channelId)}/feeds/last.json`);
  if (readKey) u.searchParams.set('api_key', readKey);
  const res = await fetchImpl(u, { signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 429) throw Object.assign(new Error('ThingSpeak rate limit'), { code: 'RATE_LIMIT' });
  if (res.status === 400 || res.status === 404) throw Object.assign(new Error('Channel not found or key rejected'), { code: 'AUTH' });
  if (!res.ok) throw Object.assign(new Error(`ThingSpeak HTTP ${res.status}`), { code: 'HTTP' });
  let j; try { j = await res.json(); } catch { throw Object.assign(new Error('Malformed JSON from ThingSpeak'), { code: 'MALFORMED' }); }
  if (j === -1 || j === null) return null;                    // ThingSpeak answers -1 for an empty channel
  if (typeof j !== 'object' || typeof j.created_at !== 'string') throw Object.assign(new Error('Unexpected ThingSpeak response shape'), { code: 'MALFORMED' });
  return j;
}

export const RANGES = { '15m': 15, '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 };
export async function fetchFeeds({ channelId, readKey, minutes, results = 8000, timeoutMs = 8000, fetchImpl = fetch }) {
  const u = new URL(`https://api.thingspeak.com/channels/${encodeURIComponent(channelId)}/feeds.json`);
  u.searchParams.set('minutes', String(minutes)); u.searchParams.set('results', String(results));
  if (readKey) u.searchParams.set('api_key', readKey);
  const res = await fetchImpl(u, { signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 429) throw Object.assign(new Error('ThingSpeak rate limit'), { code: 'RATE_LIMIT' });
  if (res.status === 400 || res.status === 404) throw Object.assign(new Error('Channel not found or key rejected'), { code: 'AUTH' });
  if (!res.ok) throw Object.assign(new Error(`ThingSpeak HTTP ${res.status}`), { code: 'HTTP' });
  let j; try { j = await res.json(); } catch { throw Object.assign(new Error('Malformed JSON from ThingSpeak'), { code: 'MALFORMED' }); }
  if (!j || !Array.isArray(j.feeds)) throw Object.assign(new Error('Unexpected ThingSpeak response shape'), { code: 'MALFORMED' });
  return { feeds: j.feeds, channelName: typeof j.channel?.name === 'string' ? j.channel.name : null, truncated: j.feeds.length >= results };
}
