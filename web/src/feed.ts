// Live feed client: Server-Sent Events from the backend (/api/local/stream). The browser never sees MQTT credentials.
// Presence (is the ESP alive?) is decided by the server from heartbeats + the broker's last-will, never from whether a value changed.
import { useEffect, useState } from 'react';
import type { LatestRes, Row } from './api';

export type Presence = { online: boolean; reason: 'ok' | 'timeout' | 'lwt' | 'broker-down' | 'never'; lastSeenAt: number | null; espSeesServer: boolean | null; timeoutMs: number };
export type Feed = { state: 'off' | 'connecting' | 'open'; since: number; presence: Presence | null; sample: Row | null; receivedAt: number | null; buffer: Row[]; error: string | null };
const INIT: Feed = { state: 'off', since: 0, presence: null, sample: null, receivedAt: null, buffer: [], error: null };

export const REASON_TEXT: Record<Presence['reason'], string> = {
  ok: 'Heartbeat received', timeout: 'No heartbeat from the ESP32', lwt: 'The broker reported the ESP32 disconnected',
  'broker-down': 'The server cannot reach the MQTT broker', never: 'No heartbeat received since the server started' };

export function useLiveFeed(enabled: boolean): Feed {
  const [f, set] = useState<Feed>(INIT);
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') { set(INIT); return; }
    set({ ...INIT, state: 'connecting', since: Date.now() });
    const es = new EventSource('/api/local/stream');
    const parse = <T,>(e: Event): T | null => { try { return JSON.parse((e as MessageEvent).data) as T; } catch { return null; } };
    es.onopen = () => set(p => ({ ...p, state: 'open' }));
    es.addEventListener('hello', e => { const d = parse<{ error: string | null; presence: Presence }>(e); if (d) set(p => ({ ...p, state: 'open', presence: d.presence, error: d.error })); });
    es.addEventListener('presence', e => { const d = parse<Presence>(e); if (d) set(p => ({ ...p, presence: d })); });
    es.addEventListener('backfill', e => {
      const rows = parse<Row[]>(e); if (!Array.isArray(rows)) return;
      // If the ESP is already online, adopt the newest buffered sample so the page does not flash "waiting" on load.
      set(p => ({ ...p, buffer: rows.slice(-600), ...(p.presence?.online && rows.length && !p.sample ? { sample: rows[rows.length - 1], receivedAt: Date.now() } : {}) }));
    });
    es.addEventListener('sample', e => { const r = parse<Row>(e); if (r) set(p => ({ ...p, sample: r, receivedAt: Date.now(), buffer: [...p.buffer, r].slice(-600) })); });
    // 204 (feed not configured) closes the stream for good; other errors are retried by the browser.
    es.onerror = () => set(p => (es.readyState === EventSource.CLOSED ? { ...INIT } : { ...p, state: 'connecting', since: p.state === 'connecting' ? p.since : Date.now() }));
    return () => es.close();
  }, [enabled]);
  return f;
}

/** true = ESP alive, false = ESP offline, null = unknown yet / no live feed configured. */
export const CONNECT_GRACE_MS = 8000;
/** The stream counts as usable while open, or for a few seconds while (re)connecting. After that the page falls back to ThingSpeak. */
export const feedUsable = (f: Feed, now: number) => f.state === 'open' || (f.state === 'connecting' && now - f.since < CONNECT_GRACE_MS);
export function espOnline(f: Feed, now: number): boolean | null {
  if (f.state === 'off' || !feedUsable(f, now) || !f.presence) return null;
  if (!f.presence.online) return false;
  return f.receivedAt != null && now - f.receivedAt < f.presence.timeoutMs + 5000;   // guard against a silently stalled stream
}

const EMPTY = (now: number): LatestRes => ({ device: { name: 'FloodSense ESP32 Prototype', sourceMode: 'live-feed', channelId: null }, simulated: false, freshness: { status: 'online', ageMs: 0 },
  latest: null, latestSource: 'live-stream', lastTelemetryAt: null, serverTime: now, thingspeak: null, label: 'Gandak River, Bihar — Prototype Demonstration Location' });

/** ESP online -> live sample. ESP offline -> SAVED data (newest of the last live sample and ThingSpeak's latest entry). */
export function mergeLatest(base: LatestRes | null, f: Feed, now: number): LatestRes | null {
  const online = espOnline(f, now);
  if (f.state === 'off' || !feedUsable(f, now)) return base;           // no live feed (not configured or unreachable): classic ThingSpeak behaviour
  if (online === null) return null;                                    // presence unknown yet: show the loading skeleton
  const b = base ?? EMPTY(now);
  if (online && f.sample) { const at = f.receivedAt as number; return { ...b, latest: f.sample, latestSource: 'live-stream', lastTelemetryAt: new Date(at).toISOString(), freshness: { status: 'online', ageMs: now - at } }; }
  const saved = [f.sample, base?.latest ?? null].filter((r): r is Row => r != null).sort((a, c) => c.t - a.t)[0] ?? null;
  if (!saved) return online ? null : { ...b, latest: null, latestSource: 'saved-none', freshness: { status: 'offline', ageMs: null } };
  return { ...b, latest: saved, latestSource: saved === f.sample ? 'saved-live' : 'saved-thingspeak', lastTelemetryAt: saved.iso, freshness: { status: 'offline', ageMs: now - saved.t } };
}

/** ThingSpeak history (20 s resolution) + recent live samples (1 s), so charts and reports reach "now". */
export function mergeRows(hist: Row[], live: Row[], now: number, minutes: number): Row[] {
  const l = live.filter(r => r.t >= now - minutes * 60000);
  return l.length ? [...hist.filter(r => r.t < l[0].t), ...l] : hist;
}
