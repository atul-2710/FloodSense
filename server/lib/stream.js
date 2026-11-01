// Live feed hub: validates samples from the broker and fans them out to browsers over Server-Sent Events.
import { LEVEL_NAME } from './firmware.js';

const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);
const flag = v => (v === 0 || v === 1 ? v === 1 : null);

/** Returns a Row-shaped sample or null when the payload is malformed. Receipt time is the server's clock, never the device's. */
export function parseSample(raw, now) {
  if (raw.length > 1024) return null;
  let j; try { j = JSON.parse(raw); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  const level = int(j.lvl, 0, 3); if (level === null) return null;                 // level is essential
  const d = typeof j.d === 'number' && Number.isFinite(j.d) && j.d > 0 && j.d <= 450 ? j.d : null;
  const ok = flag(j.ok);
  return { t: now, iso: new Date(now).toISOString(), entryId: null, distanceCm: d, level, levelName: LEVEL_NAME[level],
    rainRaw: int(j.rain, 0, 4095), gateAngle: int(j.gate, 0, 180), gateTarget: int(j.tgt, 0, 180), risingFast: flag(j.rise),
    raining: flag(j.wet), rainInferred: false, sensorOk: ok ?? (d !== null), rateCmPerMin: null, seq: Number.isInteger(j.seq) ? j.seq : null,
    espSeesServer: flag(j.srv), uptimeS: int(j.up, 0, 4e9), rssi: int(j.rssi, -120, 0) };
}

export function createHub({ keep = 600, maxClients = 20, timeoutMs = 15000 } = {}) {
  const buf = [], subs = new Set();
  const st = { configured: false, brokerConnected: false, lastError: null, lastAt: null, received: 0, rejected: 0, deviceStatus: null, online: false, reason: 'never' };
  const send = (res, ev, data) => res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
  const presence = () => ({ online: st.online, reason: st.reason, lastSeenAt: st.lastAt, espSeesServer: buf.at(-1)?.espSeesServer ?? null, timeoutMs });
  const info = () => ({ ...st, clients: subs.size, presence: presence() });
  /** Presence = heartbeat, never "did the value change". Offline when: broker link down, broker reported the device's last-will, or no sample for timeoutMs. */
  function check(now = Date.now()) {
    const [online, reason] = !st.brokerConnected ? [false, 'broker-down'] : st.deviceStatus === 'offline' ? [false, 'lwt']
      : st.lastAt == null ? [false, 'never'] : now - st.lastAt > timeoutMs ? [false, 'timeout'] : [true, 'ok'];
    if (online !== st.online || reason !== st.reason) { st.online = online; st.reason = reason; broadcast('presence', presence()); }
  }
  /** Retained/last-will message on <base>/status. A fresh sample overrides an older 'offline'. */
  function onDeviceStatus(text, now = Date.now()) { const t = String(text).trim().toLowerCase(); if (t === 'online' || t === 'offline') { st.deviceStatus = t; check(now); } }
  const broadcast = (ev, data) => { for (const r of subs) send(r, ev, data); };

  function ingest(raw, now = Date.now()) {
    const s = parseSample(String(raw), now);
    if (!s) { st.rejected++; return null; }
    const last = buf.at(-1);
    if (last && s.seq != null && s.seq === last.seq) return null;                    // duplicate
    // Rate over ~8 s or more, so 1 s samples do not produce a noisy figure. Negative = water rising.
    const ref = s.distanceCm != null ? [...buf].reverse().find(b => b.distanceCm != null && s.t - b.t >= 8000) : null;
    if (ref) s.rateCmPerMin = Math.round(((s.distanceCm - ref.distanceCm) / ((s.t - ref.t) / 60000)) * 100) / 100;
    buf.push(s); if (buf.length > keep) buf.shift();
    st.received++; st.lastAt = now; st.deviceStatus = 'online'; broadcast('sample', s); check(now); return s;
  }
  function setStatus({ state, message }) {
    st.brokerConnected = state === 'connected'; check();
    if (state === 'error') st.lastError = { at: Date.now(), message }; else if (state === 'connected') st.lastError = null;
    broadcast('status', { brokerConnected: st.brokerConnected, error: st.lastError?.message ?? null });
  }
  /** Opens an SSE response. Returns false if the client limit is reached. */
  function attach(req, res) {
    if (subs.size >= maxClients) return false;
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
    send(res, 'hello', { brokerConnected: st.brokerConnected, error: st.lastError?.message ?? null, presence: presence() });
    send(res, 'backfill', buf.slice(-300));
    subs.add(res);
    const hb = setInterval(() => res.write(': ping\n\n'), 15000);
    req.on('close', () => { clearInterval(hb); subs.delete(res); });
    return true;
  }
  const timer = setInterval(() => check(), 1000); timer.unref?.();
  return { ingest, onDeviceStatus, check, setStatus, attach, info, presence, configure: () => { st.configured = true; }, stop: () => clearInterval(timer) };
}
