// Single data-access layer: every network call and shared formatter lives here, never in components.
import { useEffect, useState } from 'react';

export type Row = {
  t: number; iso: string; entryId: number | null; distanceCm: number | null; level: number | null; levelName: string | null;
  rainRaw: number | null; gateAngle: number | null; gateTarget: number | null; risingFast: boolean | null;
  raining: boolean | null; rainInferred: boolean; sensorOk: boolean | null; rateCmPerMin: number | null;
  espSeesServer?: boolean | null; uptimeS?: number | null; rssi?: number | null;   // from the MQTT heartbeat
};
export type LocalWeather = {
  provider: string; attribution: string; kind: string; location: { lat: number; lon: number; label: string }; fetchedAt: number; observedAt: number | null;
  current: { tempC: number | null; humidityPct: number | null; precipMm: number | null; rainMm: number | null; cloudPct: number | null; windKmh: number | null; windDirDeg: number | null; code: number | null; summary: string | null; isDay: boolean };
  hourly: { t: number; precipProb: number | null; precipMm: number | null }[]; next24hMm: number; cached?: boolean; stale?: boolean; error?: string;
};
export type ApiError = { code?: string; message?: string } | null;
export type Freshness = 'online' | 'stale' | 'offline' | 'no-data';
export type LatestRes = {
  device: { name: string; sourceMode: string; channelId: string | null }; simulated: boolean;
  freshness: { status: Freshness; ageMs: number | null }; latest: Row | null; latestSource: string;
  lastTelemetryAt: string | null; serverTime: number; thingspeak: null | { ok: boolean; cached: boolean; lastOk: number | null; error: ApiError };
  label: string;
};
export type HistoryRes = { simulated: boolean; truncated: boolean; rows: Row[]; note: string | null; error: ApiError; serverTime: number };
export type Evt = { t: number; iso: string; type: string; text: string; source: string; from?: number; to?: number; note?: string };
export type EventsRes = { simulated: boolean; events: Evt[]; limitations: string };

export const RANGES = ['15m', '1h', '6h', '24h', '7d'] as const;
export type Range = (typeof RANGES)[number];

// Firmware constants (sketch.ino). Kept in one place so charts and labels match the device.
export const TH = { watch: 30, warning: 20, danger: 10, rainWet: 1500, gateMax: 90 };
export const LEVELS = ['SAFE', 'WATCH', 'WARNING', 'DANGER'] as const;

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const timeout = AbortSignal.timeout(8000);
  const res = await fetch(path, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.error ?? `HTTP ${res.status}`);
  return body as T;
}
export type Mode = 'live' | 'demo';
export const url = (path: string, mode: Mode, params: Record<string, string> = {}) => { const p = new URLSearchParams(params); if (mode === 'demo') p.set('mode', 'demo'); const q = p.toString(); return q ? `${path}?${q}` : path; };
export const post = (path: string) => fetch(path, { method: 'POST' });

type PollState<T> = { data: T | null; error: string | null; at: number | null };
/** Polls fn every `ms`. Keeps the last good data on failure (the error is reported separately, never hidden). */
export function usePoll<T>(fn: (s: AbortSignal) => Promise<T>, ms: number, deps: unknown[]): PollState<T> {
  const [s, set] = useState<PollState<T>>({ data: null, error: null, at: null });
  useEffect(() => {
    let dead = false; const ctl = new AbortController();
    const run = async () => {
      try { const d = await fn(ctl.signal); if (!dead) set({ data: d, error: null, at: Date.now() }); }
      catch (e) { if (!dead && !ctl.signal.aborted) set(p => ({ ...p, error: e instanceof Error ? e.message : String(e) })); }
    };
    set({ data: null, error: null, at: null }); run();
    const id = setInterval(run, ms);
    return () => { dead = true; ctl.abort(); clearInterval(id); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  return s;
}
export function useNow(ms = 1000) {
  const [n, set] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => set(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return n;
}

export const fmtTime = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
export const fmtDateTime = (t: number) => new Date(t).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit' });
export function fmtAge(ms: number | null) {
  if (ms == null) return '—';
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`; if (s < 3600) return `${Math.floor(s / 60)} min ${s % 60} s`;
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`;
}

// ---------- Live Analytics (real-world data; never mixed with prototype telemetry) ----------
export const fmtShort = (t: number) => new Date(t).toLocaleString([], { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
export const fmtDay = (t: number) => new Date(t).toLocaleDateString([], { day: '2-digit', month: 'short', timeZone: 'UTC' });
export const CUSEC_PER_M3S = 35.3147;

export type Fetched = { fetchedAt: number | null; cached: boolean; stale?: boolean; error: ApiError; attribution: string };
export type WHour = { t: number; temp: number | null; humidity: number | null; precip: number | null; precipProb: number | null; wind: number | null; cloud: number | null; kind: 'analysis' | 'forecast' };
export type WLoc = { id: string; name: string; region: string; lat: number; lon: number;
  current: { t: number; temperature: number | null; humidity: number | null; precipitation: number | null; windSpeed: number | null; windDir: number | null; cloud: number | null } | null; hourly: WHour[] };
export type WeatherRes = Fetched & { locations: WLoc[] };
export type FloodDay = { t: number; discharge: number | null; mean: number | null; max: number | null; kind: 'analysis' | 'forecast' };
export type FloodRes = Fetched & { note: string; locations: { id: string; name: string; daily: FloodDay[] }[] };
export type Outlook = { status: 'insufficient'; message: string; missing: string[]; limitations: string[]; computedAt: number }
  | { status: 'ok'; level: 'Low' | 'Elevated' | 'High'; score: number; experimental: true; method: string; missing: string[]; limitations: string[]; computedAt: number;
      inputs: { worstLocation: string; maxNext24mm: number; rainClass: string; maxProbNext24: number;
        discharge: null | { location: string; currentM3s: number; forecastPeakM3s: number; ratio: number; trend: string } } };
export type Incident = { id: string; date: string; title: string; location: string; summary: string; publisher: string; url: string; peakCusecs: number | null };
export type IncidentsRes = { reviewed: string; note: string; incidents: Incident[] };
export type Source = { id: string; name: string; provider: string; type: string; integration: 'automatic' | 'curated' | 'link-only'; update: string; url: string | null; limits: string;
  lastOk: number | null; lastError: { at: number; code: string; message: string } | null };
export type SourcesRes = { sources: Source[] };

export type Obs = { key: string; stationName: string; river: string; agency: string; parameter: 'water_level' | 'discharge'; value: number; unit: string;
  t: number; iso: string; enteredBy: string; sourceUrl: string; warningLevel: number | null; dangerLevel: number | null };
export type ObsRes = { observations: Obs[]; rejected: { index: number; reason: string }[]; fileError: string | null; serverTime: number; note: string };
