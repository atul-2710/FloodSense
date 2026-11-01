// Current conditions + 24 h precipitation outlook from Open-Meteo (free, no key, non-commercial; attribution required).
// This is gridded MODEL data for a coordinate, not a gauge or an official observation.
const CODES = { 0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Dense drizzle', 56: 'Freezing drizzle', 57: 'Freezing drizzle',
  61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain', 71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Light showers', 81: 'Showers', 82: 'Violent showers',
  85: 'Snow showers', 86: 'Snow showers', 95: 'Thunderstorm', 96: 'Thunderstorm, hail', 99: 'Thunderstorm, heavy hail' };
const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const utc = s => { const t = Date.parse(`${s}Z`); return Number.isFinite(t) ? t : null; };   // requested with timezone=UTC

export function weatherUrl({ base = 'https://api.open-meteo.com', lat, lon }) {
  const u = new URL('/v1/forecast', base);
  u.searchParams.set('latitude', String(lat)); u.searchParams.set('longitude', String(lon)); u.searchParams.set('timezone', 'UTC');
  u.searchParams.set('current', 'temperature_2m,relative_humidity_2m,precipitation,rain,weather_code,cloud_cover,wind_speed_10m,wind_direction_10m,is_day');
  u.searchParams.set('hourly', 'precipitation_probability,precipitation'); u.searchParams.set('forecast_days', '2');
  return u;
}
export function parseWeather(j, loc, now = Date.now()) {
  const c = j?.current; if (!c || typeof c !== 'object') throw Object.assign(new Error('Unexpected weather response'), { code: 'MALFORMED' });
  const observedAt = utc(c.time); const code = num(c.weather_code);
  const H = j.hourly ?? {}, T = Array.isArray(H.time) ? H.time : [];
  const hourly = T.map((t, i) => ({ t: utc(t), precipProb: num(H.precipitation_probability?.[i]), precipMm: num(H.precipitation?.[i]) }))
    .filter(h => h.t != null && h.t >= now - 3600e3 && h.t <= now + 24 * 3600e3);
  return { provider: 'Open-Meteo', attribution: 'https://open-meteo.com/', kind: 'model analysis + forecast, not a gauge observation',
    location: loc, fetchedAt: now, observedAt,
    current: { tempC: num(c.temperature_2m), humidityPct: num(c.relative_humidity_2m), precipMm: num(c.precipitation), rainMm: num(c.rain), cloudPct: num(c.cloud_cover),
      windKmh: num(c.wind_speed_10m), windDirDeg: num(c.wind_direction_10m), code, summary: code == null ? null : CODES[code] ?? `Code ${code}`, isDay: c.is_day === 1 },
    hourly, next24hMm: hourly.filter(h => h.t > now).reduce((a, h) => a + (h.precipMm ?? 0), 0) };
}
