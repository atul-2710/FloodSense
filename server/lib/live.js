// Real-world (Live Analytics) data: Open-Meteo weather, GloFAS modelled river discharge, curated incident log, source registry.
// Nothing here is prototype telemetry, and nothing here is fabricated: failures are returned as errors, never as fake values.

export const LOCATIONS = [   // approximate town-centre coordinates used as weather grid points (NOT gauge stations)
  { id: 'narayanghat', name: 'Narayanghat (Chitwan, Nepal)', region: 'Upstream, Narayani basin', lat: 27.70, lon: 84.42 },
  { id: 'valmikinagar', name: 'Valmiki Nagar (W. Champaran)', region: 'Gandak Barrage area', lat: 27.43, lon: 84.12 },
  { id: 'bettiah', name: 'Bettiah (W. Champaran)', region: 'Gandak basin, Bihar', lat: 26.80, lon: 84.50 },
  { id: 'gopalganj', name: 'Gopalganj', region: 'Gandak basin, Bihar', lat: 26.47, lon: 84.44 },
  { id: 'chhapra', name: 'Chhapra (Saran)', region: 'Lower Gandak, Bihar', lat: 25.78, lon: 84.73 },
  { id: 'hajipur', name: 'Hajipur (Vaishali)', region: 'Gandak–Ganga confluence', lat: 25.69, lon: 85.21 },
];

const err = (code, message) => Object.assign(new Error(message), { code });
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const toMs = v => (typeof v === 'number' ? v * 1000 : Date.parse(String(v).length === 10 ? `${v}T00:00:00Z` : String(v)));

export function weatherUrl(locs = LOCATIONS) {
  const u = new URL('https://api.open-meteo.com/v1/forecast');
  u.searchParams.set('latitude', locs.map(l => l.lat).join(',')); u.searchParams.set('longitude', locs.map(l => l.lon).join(','));
  u.searchParams.set('current', 'temperature_2m,relative_humidity_2m,precipitation,wind_speed_10m,wind_direction_10m,cloud_cover');
  u.searchParams.set('hourly', 'temperature_2m,relative_humidity_2m,precipitation,precipitation_probability,wind_speed_10m,cloud_cover');
  u.searchParams.set('past_days', '3'); u.searchParams.set('forecast_days', '3');
  u.searchParams.set('timeformat', 'unixtime'); u.searchParams.set('timezone', 'Asia/Kolkata');
  return u;
}
export function floodUrl(locs = LOCATIONS) {
  const u = new URL('https://flood-api.open-meteo.com/v1/flood');
  u.searchParams.set('latitude', locs.map(l => l.lat).join(',')); u.searchParams.set('longitude', locs.map(l => l.lon).join(','));
  u.searchParams.set('daily', 'river_discharge,river_discharge_mean,river_discharge_max');
  u.searchParams.set('past_days', '10'); u.searchParams.set('forecast_days', '10');
  return u;
}

export async function getJson(url, { fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (res.status === 429) throw err('RATE_LIMIT', 'Provider rate limit reached');
  if (!res.ok) throw err('HTTP', `Provider returned HTTP ${res.status}`);
  try { return await res.json(); } catch { throw err('MALFORMED', 'Provider returned malformed JSON'); }
}

export function parseWeather(json, locs, now) {
  const arr = Array.isArray(json) ? json : [json];
  if (arr.length !== locs.length) throw err('MALFORMED', 'Unexpected number of locations in weather response');
  return arr.map((r, i) => {
    const h = r?.hourly;
    if (!h || !Array.isArray(h.time)) throw err('MALFORMED', 'Weather response has no hourly data');
    const col = k => (Array.isArray(h[k]) && h[k].length === h.time.length ? h[k] : h.time.map(() => null));
    const [T, H, P, PP, W, C] = ['temperature_2m', 'relative_humidity_2m', 'precipitation', 'precipitation_probability', 'wind_speed_10m', 'cloud_cover'].map(col);
    const hourly = h.time.map((x, j) => { const t = toMs(x);
      return { t, temp: num(T[j]), humidity: num(H[j]), precip: num(P[j]), precipProb: num(PP[j]), wind: num(W[j]), cloud: num(C[j]), kind: t <= now ? 'analysis' : 'forecast' }; })
      .filter(x => Number.isFinite(x.t));
    const c = r.current;
    const current = c && Number.isFinite(toMs(c.time)) ? { t: toMs(c.time), temperature: num(c.temperature_2m), humidity: num(c.relative_humidity_2m),
      precipitation: num(c.precipitation), windSpeed: num(c.wind_speed_10m), windDir: num(c.wind_direction_10m), cloud: num(c.cloud_cover) } : null;
    return { ...locs[i], current, hourly };
  });
}
export function parseFlood(json, locs, now) {
  const arr = Array.isArray(json) ? json : [json];
  if (arr.length !== locs.length) throw err('MALFORMED', 'Unexpected number of locations in flood response');
  return arr.map((r, i) => {
    const d = r?.daily;
    if (!d || !Array.isArray(d.time) || !Array.isArray(d.river_discharge)) throw err('MALFORMED', 'Flood response has no daily discharge');
    const col = k => (Array.isArray(d[k]) && d[k].length === d.time.length ? d[k] : d.time.map(() => null));
    const [M, X] = [col('river_discharge_mean'), col('river_discharge_max')];
    const daily = d.time.map((x, j) => { const t = toMs(x);
      return { t, discharge: num(d.river_discharge[j]), mean: num(M[j]), max: num(X[j]), kind: t <= now ? 'analysis' : 'forecast' }; })
      .filter(x => Number.isFinite(x.t));
    return { id: locs[i].id, name: locs[i].name, daily };
  });
}

// ---- cache that serves the last good value (flagged stale) when the provider fails ----
const cache = new Map(), status = new Map();
export const sourceStatus = () => Object.fromEntries(status);
export const clearCache = () => { cache.clear(); status.clear(); };
export async function cached(key, ttlMs, loader, now = Date.now()) {
  const hit = cache.get(key);
  if (hit && now - hit.at < ttlMs) return { data: hit.data, at: hit.at, cached: true, stale: false, error: null };
  try {
    const data = await loader(); cache.set(key, { at: now, data }); status.set(key, { lastOk: now, lastError: null });
    return { data, at: now, cached: false, stale: false, error: null };
  } catch (e) {
    const error = { code: e.code || 'NETWORK', message: e.message };
    status.set(key, { lastOk: status.get(key)?.lastOk ?? null, lastError: { at: now, ...error } });
    return { data: hit?.data ?? null, at: hit?.at ?? null, cached: !!hit, stale: !!hit, error };
  }
}
export const getWeather = (o = {}) => { const now = o.now ?? Date.now();
  return cached('open-meteo-forecast', 15 * 60e3, async () => parseWeather(await getJson(weatherUrl(), o), LOCATIONS, now), now); };
export const getFlood = (o = {}) => { const now = o.now ?? Date.now();
  return cached('open-meteo-flood', 3 * 3600e3, async () => parseFlood(await getJson(floodUrl(), o), LOCATIONS, now), now); };

// ---- experimental outlook: every input, the method and the limits are returned with the result ----
export const CUSEC_PER_M3S = 35.3147;
const IMD_CLASSES = [[204.5, 'Extremely heavy'], [115.6, 'Very heavy'], [64.5, 'Heavy'], [15.6, 'Moderate'], [2.5, 'Light'], [0.1, 'Very light'], [0, 'No rain']];
export const imdClass = mm => IMD_CLASSES.find(([min]) => mm >= min)[1];
const sum = a => a.reduce((s, v) => s + (v ?? 0), 0);

export function computeOutlook(weather, flood, now = Date.now()) {
  const limitations = ['Rainfall comes from a weather model forecast, not rain gauges.',
    'River discharge is a global model (GloFAS, ~5 km grid) and may not follow the Gandak exactly.',
    'Official gauge levels (CWC / India-WRIS) and barrage discharge (Bihar WRD) have no verified machine-readable feed here. Hand-entered official observations are shown on the page but are not used in this score.',
    'Upstream Nepal rainfall is only represented by one point (Narayanghat).',
    'Thresholds are simple dashboard heuristics and are not calibrated. This is not an official warning.'];
  const missing = [];
  if (!weather?.length) missing.push('Weather forecast');
  if (missing.length) return { status: 'insufficient', message: 'Insufficient data for a reliable risk estimate', missing, limitations, computedAt: now };

  const per = weather.map(l => { const next = l.hourly.filter(h => h.t > now && h.t <= now + 24 * 3600e3);
    return { id: l.id, name: l.name, next24mm: +sum(next.map(h => h.precip)).toFixed(1), maxProb: Math.max(0, ...next.map(h => h.precipProb ?? 0)), hours: next.length }; });
  const usable = per.filter(p => p.hours >= 12);
  if (!usable.length) return { status: 'insufficient', message: 'Insufficient data for a reliable risk estimate', missing: ['Forecast hours for the next 24 h'], limitations, computedAt: now };
  const worst = usable.reduce((a, b) => (b.next24mm > a.next24mm ? b : a));

  let discharge = null;
  const f = flood?.find(x => x.id === 'valmikinagar')?.daily ?? [];
  const cur = [...f].reverse().find(r => r.kind === 'analysis' && r.discharge != null);
  const peak = Math.max(0, ...f.filter(r => r.kind === 'forecast').map(r => r.max ?? r.discharge ?? 0));
  if (cur && cur.discharge > 0 && peak > 0) { const ratio = peak / cur.discharge;
    discharge = { location: 'Valmiki Nagar (modelled)', currentM3s: +cur.discharge.toFixed(0), forecastPeakM3s: +peak.toFixed(0), ratio: +ratio.toFixed(2),
      trend: ratio >= 1.5 ? 'rising sharply' : ratio >= 1.15 ? 'rising' : ratio <= 0.85 ? 'falling' : 'steady' }; }
  else missing.push('River discharge model');

  const score = (worst.next24mm >= 64.5 ? 1 : 0) + (worst.next24mm >= 115.6 ? 1 : 0) + (discharge?.trend === 'rising sharply' ? 1 : 0);
  return { status: 'ok', level: score >= 2 ? 'High' : score === 1 ? 'Elevated' : 'Low', score, experimental: true,
    inputs: { worstLocation: worst.name, maxNext24mm: worst.next24mm, rainClass: imdClass(worst.next24mm), maxProbNext24: worst.maxProb, discharge },
    method: 'Score +1 if the heaviest 24 h forecast total is at least 64.5 mm (IMD "heavy"), +1 more at 115.6 mm ("very heavy"), +1 if modelled discharge is forecast to peak at 1.5x or more of today. Low = 0, Elevated = 1, High = 2 or more.',
    missing, limitations, computedAt: now };
}

// ---- official observations: copied by hand from India-WRIS / CWC into server/data/official-observations.json, validated here ----
const PARAMS = { water_level: ['m'], discharge: ['m3/s', 'cusecs'] };
export function validateObservations(raw, now = Date.now()) {
  const list = Array.isArray(raw?.observations) ? raw.observations : [];
  const ok = [], rejected = [];
  list.forEach((o, index) => {
    const why = [];
    for (const k of ['stationName', 'river', 'agency', 'enteredBy']) if (typeof o?.[k] !== 'string' || !o[k].trim()) why.push(`missing ${k}`);
    if (!PARAMS[o?.parameter]) why.push('parameter must be water_level or discharge');
    else if (!PARAMS[o.parameter].includes(o.unit)) why.push(`unit for ${o.parameter} must be ${PARAMS[o.parameter].join(' or ')}`);
    if (typeof o?.value !== 'number' || !Number.isFinite(o.value)) why.push('value must be a number');
    const t = Date.parse(o?.observedAt);
    if (!Number.isFinite(t)) why.push('observedAt is not a valid date-time');
    else if (t > now + 5 * 60e3) why.push('observedAt is in the future');
    if (typeof o?.sourceUrl !== 'string' || !o.sourceUrl.startsWith('https://')) why.push('sourceUrl must be an https:// link to the official source');
    for (const k of ['warningLevel', 'dangerLevel']) if (o?.[k] != null && (typeof o[k] !== 'number' || !Number.isFinite(o[k]))) why.push(`${k} must be a number`);
    if (why.length) return rejected.push({ index, reason: why.join('; ') });
    ok.push({ key: `${o.stationName}|${o.parameter}`, stationName: o.stationName.trim(), river: o.river.trim(), agency: o.agency.trim(), parameter: o.parameter,
      value: o.value, unit: o.unit, t, iso: new Date(t).toISOString(), enteredBy: o.enteredBy.trim(), sourceUrl: o.sourceUrl,
      warningLevel: o.warningLevel ?? null, dangerLevel: o.dangerLevel ?? null });
  });
  return { observations: ok.sort((a, b) => a.t - b.t), rejected };
}

// ---- curated reports: each entry was read in the linked published report; the list is NOT a live feed ----
export const INCIDENTS = [
  { id: 'i5', date: '2026-10-01', title: 'Embankment breaches as Gandak floods deepen', location: 'Six districts, Bihar', peakCusecs: null,
    summary: 'Flooding worsened after heavy rain in the Nepal Gandak basin. Embankments were breached at several places and about 2.03 lakh people were reported affected across six districts.',
    publisher: 'Telangana Today', url: 'https://telanganatoday.com/flood-crisis-deepens-in-bihar-as-embankments-breached-by-gandak-river-across-multiple-districts' },
  { id: 'i4', date: '2026-10-01', title: 'Gandak above previous highest flood level at several locations', location: 'Gandak basin, Bihar', peakCusecs: null,
    summary: 'The Water Resources Department reported embankments at risk, with seepage and piping at vulnerable points. The Ganga was above its danger mark, adding backflow pressure. Valmikinagar discharge had eased to 95,340 cusecs by 8 am.',
    publisher: 'ThePrint (PTI)', url: 'https://theprint.in/india/bihar-swollen-gandak-puts-embankments-at-risk-in-several-districts/3058846/' },
  { id: 'i3', date: '2026-09-28', title: 'Gandak peaks at 5,43,500 cusecs at Valmikinagar', location: 'East Champaran, Gopalganj', peakCusecs: 543500,
    summary: 'Peak discharge was recorded at 5 am at the Gandak Barrage. Low-lying areas in East Champaran and Gopalganj were inundated, and the Chief Minister monitored the situation from the WRD command centre.',
    publisher: 'ThePrint (PTI)', url: 'https://theprint.in/india/bihar-cm-monitors-flood-situation-in-east-champaran-gopalganj/3055716/' },
  { id: 'i2', date: '2026-08-26', title: 'Nepal flash flood: all 36 Gandak Barrage gates opened', location: 'Valmikinagar, West Champaran', peakCusecs: 150000,
    summary: 'Floodwater from Nepal reached the barrage and Bihar was put on high alert. Discharge peaked at about 1.5 lakh cusecs late on 26 August and then receded. Nepal Police reported 162 deaths in the Bhotekoshi flash flood.',
    publisher: 'ThePrint (PTI)', url: 'https://theprint.in/india/day-after-nepal-floods-water-level-of-swollen-gandak-river-in-bihar-receding-officials/3026211/' },
  { id: 'i1', date: '2026-07-14', title: 'Barrage discharge reaches 2.24 lakh cusecs', location: 'Valmikinagar, West Champaran', peakCusecs: 224000,
    summary: 'Reported in August 2026 as the highest discharge of the year up to that point. It was later exceeded on 28 September.',
    publisher: 'Deccan Chronicle (PTI)', url: 'https://www.deccanchronicle.com/nation/gandak-water-level-recedes-in-bihar-after-nepal-flash-floods-1982668' },
];

export const SOURCES = [
  { id: 'open-meteo-forecast', name: 'Weather forecast and recent analysis', provider: 'Open-Meteo', type: 'Forecast + model analysis', integration: 'automatic', update: 'Refreshed every 15 min by this server',
    url: 'https://open-meteo.com/en/docs', limits: 'Model data. "Past" values are model analysis, not rain-gauge observations. Attribution required.' },
  { id: 'open-meteo-flood', name: 'River discharge (GloFAS)', provider: 'Open-Meteo Flood API / Copernicus GloFAS', type: 'Modelled', integration: 'automatic', update: 'Daily values, refreshed every 3 h',
    url: 'https://open-meteo.com/en/docs/flood-api', limits: 'Simulated at ~5 km resolution; the nearest river cell may not be the Gandak. Not a gauge reading.' },
  { id: 'incidents', name: 'Historical incident reports', provider: 'PTI via news outlets (linked per entry)', type: 'Reported (press)', integration: 'curated', update: 'Manual; reviewed 20 Oct 2026',
    url: null, limits: 'Hand-curated from the linked reports. Not a live feed and not exhaustive. Figures are as reported.' },
  { id: 'thingspeak', name: 'Prototype telemetry', provider: 'ThingSpeak (your ESP32 channel)', type: 'Prototype', integration: 'automatic', update: 'About every 20 s when the device runs',
    url: 'https://thingspeak.com', limits: 'Simulated or lab readings. Never a river measurement.' },
  { id: 'official-observations', name: 'Official river observations (hand-entered)', provider: 'India-WRIS / CWC, transcribed by the project team', type: 'Official (transcribed)', integration: 'curated', update: 'Manual; every entry shows its observation time',
    url: null, limits: 'Values are copied by people, so typing mistakes are possible. Check each entry against its source link. Not a live feed.' },
  { id: 'india-wris', name: 'India-WRIS (National Water Data Portal)', provider: 'National Water Informatics Centre (NWIC), Ministry of Jal Shakti', type: 'Official', integration: 'link-only', update: 'Real-time telemetry dashboards',
    url: 'https://indiawris.gov.in/wris/#/timeseriesdata', limits: 'Public dashboards for river level and discharge with Excel download. No documented public API for river readings was found, and the portal limits some data and export, so it is not scraped. Request API access from NWIC if you need automation.' },
  { id: 'cwc', name: 'River level forecasts and flood bulletins', provider: 'Central Water Commission', type: 'Official', integration: 'link-only', update: 'Daily bulletins',
    url: 'https://ffs.india-water.gov.in/', limits: 'No verified public machine-readable feed was found, so it is not integrated. Open the site for current official levels.' },
  { id: 'cwc-aff', name: 'Advisory flood forecast', provider: 'Central Water Commission', type: 'Official', integration: 'link-only', update: 'As published',
    url: 'https://aff.india-water.gov.in/', limits: 'Not integrated (see above).' },
  { id: 'sachet', name: 'National alert portal (CAP alerts)', provider: 'NDMA SACHET', type: 'Official', integration: 'link-only', update: 'Near real time',
    url: 'https://sachet.ndma.gov.in/', limits: 'An RSS/CAP feed exists, but its terms and format could not be verified here and automated access to its feed page is blocked. Not integrated.' },
];
