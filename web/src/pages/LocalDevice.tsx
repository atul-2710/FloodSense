import { useState, type ReactNode } from 'react';
import { FRESH_LABEL } from '../App';
import { REASON_TEXT, type Presence } from '../feed';
import { RANGES, TH, fmtAge, fmtDateTime, fmtTime, get, url, usePoll, type EventsRes, type HistoryRes, type LatestRes, type Mode, type Range, type Row, type LocalWeather } from '../api';
import { Chart, Num } from '../ui';
import { GateViz, RainViz, RiskSteps, WaterTank } from '../visuals';

type Props = { latest: { data: LatestRes | null; error: string | null; at: number | null }; now: number; mode: Mode; liveRows: Row[]; esp: boolean | null; presence: Presence | null };
const MINUTES: Record<Range, number> = { '15m': 15, '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 };
const RISK_TEXT = ['Water is far from the sensor. No action needed.', 'Water is approaching the sensor. Monitor closely.', 'Water is high. The gate is opening in the prototype.', 'Critical level reached in the prototype. Gate fully open.'];
const SOURCE: Record<string, string> = { wokwi: 'Wokwi simulation', hardware: 'Connected hardware', demo: 'Demo scenario (simulated)', 'live-feed': 'Live MQTT feed' };
const DIRS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
const compass = (d: number | null) => (d == null ? '' : DIRS[Math.round(d / 45) % 8]);
const upFmt = (s: number | null | undefined) => (s == null ? '—' : s < 3600 ? `${Math.floor(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);

function Stat({ i, label, sub, tone, children }: { i: number; label: string; sub?: ReactNode; tone?: string; children: ReactNode }) {
  return <div className={`card rise ${tone ?? ''}`} style={{ ['--i' as string]: i }}><div className="lbl">{label}</div><div className="val">{children}</div>{sub && <div className="sub">{sub}</div>}</div>;
}
const Skeleton = () => <div className="page"><div className="skel h1" /><div className="hero"><div className="skel" /><div className="skel" /><div className="skel" /></div></div>;

function Weather({ w, error }: { w: LocalWeather | null; error: string | null }) {
  if (!w) return <div className="panel viz rise" style={{ ['--i' as string]: 3 }}><h3>Weather</h3>{error ? <p className="note">Weather unavailable: {error}. Rain and weather are not measured by the prototype any more.</p> : <div className="skel line" />}</div>;
  const c = w.current, wet = (c.precipMm ?? 0) > 0;
  return (
    <div className="panel wx rise" style={{ ['--i' as string]: 3 }}>
      <div className="wx-top"><RainViz raining={wet} /><div><div className="lbl">Weather · {w.provider}</div><div className="val">{c.tempC == null ? '—' : `${Math.round(c.tempC)}°C`} <small>{c.summary ?? ''}</small></div></div></div>
      <dl className="wx-g"><div><dt>Rain now</dt><dd>{c.precipMm == null ? '—' : `${c.precipMm} mm`}</dd></div><div><dt>Next 24 h</dt><dd>{w.next24hMm.toFixed(1)} mm</dd></div>
        <div><dt>Humidity</dt><dd>{c.humidityPct ?? '—'}%</dd></div><div><dt>Wind</dt><dd>{c.windKmh == null ? '—' : `${Math.round(c.windKmh)} km/h ${compass(c.windDirDeg)}`}</dd></div><div><dt>Cloud</dt><dd>{c.cloudPct ?? '—'}%</dd></div></dl>
      <p className="note">{w.stale ? `Showing cached data (${w.error}). ` : ''}Model data for {w.location.label}, updated {w.observedAt ? fmtTime(w.observedAt) : '—'}. Not an on-site measurement. <a href={w.attribution} target="_blank" rel="noreferrer">Open-Meteo</a></p>
    </div>
  );
}

export default function LocalDevice({ latest, now, mode, liveRows, esp, presence }: Props) {
  const [range, setRange] = useState<Range>('1h');
  const hist = usePoll<HistoryRes>(s => get(url('/api/local/history', mode, { range }), s), 15000, [range, mode]);
  const evts = usePoll<EventsRes>(s => get(url('/api/local/events', mode, { range }), s), 20000, [range, mode]);
  const wx = usePoll<LocalWeather>(s => get('/api/weather', s), 600000, []);
  const d = latest.data, r = d?.latest ?? null;
  if (!d) return latest.error ? <section className="panel rise"><h2>Can't load device telemetry</h2><p>{latest.error}</p><p className="muted">{/configured/i.test(latest.error) ? <>Set <code>TS_CHANNEL_ID</code> (and <code>TS_READ_KEY</code> if the channel is private) in <code>.env</code>, restart the server, or switch to <b>Demo · simulated</b> above.</> : <>Check that the backend is running (<code>npm run server</code> in the project root), then reload, or switch to <b>Demo · simulated</b>.</>}</p></section> : <Skeleton />;

  const offline = esp === false, savedFrom = d.latestSource === 'saved-thingspeak' ? 'ThingSpeak' : 'the last live sample';
  const age = d.lastTelemetryAt ? now - Date.parse(d.lastTelemetryAt) : null, lvl = r?.level ?? null, st = d.freshness.status;
  const moving = !offline && r?.gateAngle != null && r.gateTarget != null && Math.abs(r.gateAngle - r.gateTarget) > 1;
  const live = liveRows.filter(x => x.t >= now - MINUTES[range] * 60000), histRows = hist.data?.rows ?? [];
  const rows = live.length ? [...histRows.filter(x => x.t < live[0].t), ...live] : histRows;
  const why = presence ? REASON_TEXT[presence.reason] : 'No heartbeat';
  const outlook = (wx.data?.hourly ?? []).filter(h => h.t >= now - 3600e3);
  const pillLabel = esp === true ? 'ESP online' : offline ? 'ESP offline' : FRESH_LABEL[st];

  return (
    <div className={`page ${offline ? 'is-offline' : ''}`}>
      <div className="page-h rise"><div><h2>Local Device</h2><p className="muted">{d.device.name}{d.device.channelId && ` · ThingSpeak channel ${d.device.channelId}`}</p></div>
        <div className={`status-pill f-${esp === true ? 'online' : offline ? 'offline' : st}`}><span className="dot" />{pillLabel}{age != null && <small> · {offline ? 'last data' : 'updated'} {fmtAge(age)} ago</small>}</div></div>

      {offline && <div className="banner f-offline" role="alert"><b>ESP offline.</b> {why}. {r ? <>Showing <b>saved data</b> from {fmtDateTime(r.t)} ({fmtAge(age)} ago, from {savedFrom}), not live readings. This page switches back automatically when the device reconnects.</> : 'No saved readings are available yet.'}</div>}
      {esp === null && st !== 'online' && d.lastTelemetryAt && <div className={`banner f-${st}`} role="alert">{st === 'no-data' ? 'No telemetry has been received on this channel.' : `${st === 'stale' ? 'Device data is stale' : 'Device is offline'}. Showing the last known values from ${fmtDateTime(Date.parse(d.lastTelemetryAt))} (${fmtAge(age)} ago), not live readings.`}</div>}
      {latest.error && esp !== true && <div className="banner f-stale" role="alert">Could not refresh ThingSpeak status ({latest.error}). Showing the last values received.</div>}
      {d.thingspeak && !d.thingspeak.ok && <div className="banner f-offline" role="alert">ThingSpeak problem: {d.thingspeak.error?.message ?? 'unknown error'}</div>}

      {!r ? <section className="panel"><p className="muted">{offline ? 'Nothing has been recorded yet. Power the ESP32 and wait for its first heartbeat.' : 'Waiting for the first reading. Press Play in Wokwi and check that the sketch is connected.'}</p></section> : <>
        <section className="hero">
          <div className={`panel risk lv-${lvl ?? 'x'} ${!offline && lvl != null && lvl >= 2 ? 'alarm' : ''} rise`} style={{ ['--i' as string]: 0 }} aria-live="polite">
            <div className="lbl">Flood-risk state · prototype{offline ? ' · saved' : ''}</div>
            <div className="risk-n" key={r.levelName}>{r.levelName ?? 'UNKNOWN'}</div>
            <RiskSteps level={lvl} />
            <p className="muted">{lvl != null ? RISK_TEXT[lvl] : 'No valid level received.'}</p>
            <div className="big"><Num value={r.distanceCm} digits={1} /><small> cm</small></div>
            <div className="sub">Sensor-to-water distance. Smaller = higher water. Not depth.</div>
            <p className="note">Computed by the ESP32: Watch ≤ {TH.watch} cm, Warning ≤ {TH.warning} cm, Danger ≤ {TH.danger} cm, with hysteresis.</p>
          </div>
          <div className="panel viz rise" style={{ ['--i' as string]: 1 }}><h3>Water level</h3><WaterTank distance={r.distanceCm} level={lvl} /></div>
          <div className="stack">
            <div className="panel viz rise" style={{ ['--i' as string]: 2 }}><h3>Dam gate <small className="muted">lab demo</small></h3><GateViz angle={r.gateAngle} target={r.gateTarget} />
              <div className="gate-n"><Num value={r.gateAngle} />°<small> of {TH.gateMax}° · target {r.gateTarget ?? '—'}° {moving && <em className="moving">moving</em>}</small></div></div>
            <Weather w={wx.data} error={wx.error} />
          </div>
        </section>

        <section className="grid">
          <Stat i={4} label="Rapid-rise detector" tone={r.risingFast && !offline ? 'warn' : ''} sub={r.rateCmPerMin == null ? 'Rate needs a few seconds of data' : `${r.rateCmPerMin > 0 ? '+' : ''}${r.rateCmPerMin.toFixed(1)} cm/min · ${r.rateCmPerMin < 0 ? 'water rising' : r.rateCmPerMin > 0 ? 'water falling' : 'steady'}`}>{r.risingFast == null ? 'Unknown' : r.risingFast ? 'ON' : 'Off'}</Stat>
          <Stat i={5} label="Data quality" tone={r.sensorOk === false ? 'warn' : ''} sub={r.rssi != null ? `Wi-Fi ${r.rssi} dBm · up ${upFmt(r.uptimeS)}` : `Entry #${r.entryId ?? '—'}`}>{r.sensorOk == null ? 'Unknown' : r.sensorOk ? 'Sensor OK' : 'Sensor fault'}</Stat>
          <Stat i={6} label={offline ? 'Last saved reading' : 'Last reading'} sub={`${fmtAge(age)} ago${offline ? ` · from ${savedFrom}` : ''}`}>{d.lastTelemetryAt ? fmtDateTime(Date.parse(d.lastTelemetryAt)) : '—'}</Stat>
          <Stat i={7} label="ESP ↔ Server link" tone={offline || presence?.espSeesServer === false ? 'warn' : ''}
            sub={esp === true ? `Heartbeat ~1 s · ESP reports it ${presence?.espSeesServer ? 'hears' : 'does not hear'} the server` : offline ? why : d.thingspeak ? `ThingSpeak: ${d.thingspeak.ok ? 'connected' : 'error'}` : 'No ThingSpeak calls'}>
            {esp === true ? (presence?.espSeesServer === false ? 'ESP online · no ack' : 'Linked both ways') : offline ? 'ESP offline' : SOURCE[d.device.sourceMode] ?? d.device.sourceMode}</Stat>
        </section>
      </>}

      <div className="range" role="group" aria-label="Time range">{RANGES.map(x => <button key={x} className={x === range ? 'on' : ''} onClick={() => setRange(x)}>{x}</button>)}</div>
      {hist.error && <div className="banner f-offline" role="alert">History unavailable: {hist.error}</div>}
      {hist.data?.error && <div className="banner f-offline" role="alert">ThingSpeak history error: {hist.data.error.message}</div>}
      {hist.data?.note && <div className="banner f-stale">{hist.data.note}</div>}

      {rows.length === 0 ? <section className="panel"><p className="muted">{hist.data ? 'No telemetry in this time range.' : 'Loading history…'}</p></section> : <div className="charts">
        <section className="panel wide"><h3>Distance to water surface</h3>
          <Chart title="Distance over time" animKey={`d-${range}-${mode}`} rows={rows} unit=" cm" reversed domain={[0, 80]} height={250}
            series={[{ key: 'distanceCm', label: 'Distance', color: 'var(--cyan)', area: true }]}
            refs={[{ y: TH.watch, label: 'Watch', color: 'var(--amber)' }, { y: TH.warning, label: 'Warning', color: 'var(--orange)' }, { y: TH.danger, label: 'Danger', color: 'var(--red)' }]} />
          <p className="note">Axis inverted: higher on the chart = closer to the sensor = higher water.{offline ? ' The line stops where the ESP went offline.' : ''}</p></section>
        <section className="panel"><h3>Gate: actual vs target</h3>
          <Chart title="Gate angle over time" animKey={`g-${range}-${mode}`} rows={rows} unit="°" domain={[0, TH.gateMax]} ticks={3} height={210}
            series={[{ key: 'gateTarget', label: 'Target', color: 'var(--amber)', step: true, dash: '6 4' }, { key: 'gateAngle', label: 'Actual', color: 'var(--cyan)' }]} /></section>
        <section className="panel"><h3>Rain outlook, next 24 h <small className="muted">weather forecast</small></h3>
          {outlook.length < 2 ? <p className="muted">{wx.error ? `Weather unavailable: ${wx.error}` : 'Loading forecast…'}</p> : <>
            <Chart title="Hourly precipitation probability" animKey={`w-${wx.data?.fetchedAt}`} rows={outlook} unit="%" domain={[0, 100]} height={210}
              series={[{ key: 'precipProb', label: 'Chance of rain', color: 'var(--cyan)', area: true }]} />
            <p className="note">Forecast model output (Open-Meteo), not measured rain. Expected total: {wx.data?.next24hMm.toFixed(1)} mm.</p></>}</section>
      </div>}

      <section className="panel"><h3>Event timeline</h3>
        {evts.error && <p className="note">Events unavailable: {evts.error}</p>}
        {evts.data && evts.data.events.length === 0 && <p className="muted">No state changes in this range.</p>}
        {!evts.data && !evts.error && <div className="skel line" />}
        <ul className="events">{(evts.data?.events ?? []).slice(0, 12).map((e, i) => <li key={`${e.t}-${i}`} style={{ ['--i' as string]: i }}><time>{fmtDateTime(e.t)}</time><span className={`tag t-${e.type}`}>{e.type}</span>{e.text}</li>)}</ul>
        {evts.data && <p className="note">{evts.data.limitations} Telegram history is not stored by ThingSpeak.</p>}</section>
      <p className="note">Lab-scale prototype: the servo gate is a demonstration, not a validated dam-control system. Readings come from the ESP32 prototype, not the Gandak River.</p>
    </div>
  );
}
