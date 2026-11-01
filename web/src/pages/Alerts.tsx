import { useMemo, useState } from 'react';
import { LEVELS, RANGES, fmtDateTime, get, url, usePoll, type EventsRes, type Evt, type Mode, type Range } from '../api';

const LABEL: Record<string, string> = { level: 'Risk level', 'rapid-rise': 'Rapid rise', gate: 'Gate', rain: 'Rain', gap: 'Telemetry gap', 'sensor-fault': 'Sensor fault', 'sensor-recovered': 'Sensor recovered' };
/** Severity drives the colour of each timeline dot. Text always carries the meaning too (never colour alone). */
const sev = (e: Evt): 'danger' | 'warning' | 'watch' | 'ok' | 'info' => {
  if (e.type === 'level') return e.to === 3 ? 'danger' : e.to === 2 ? 'warning' : e.to === 1 ? 'watch' : 'ok';
  return e.type === 'sensor-fault' ? 'danger' : e.type === 'rapid-rise' ? 'warning' : e.type === 'gap' ? 'watch' : e.type === 'sensor-recovered' ? 'ok' : 'info';
};
const SEV_TEXT = { danger: 'Critical', warning: 'Warning', watch: 'Watch', ok: 'Recovered', info: 'Info' } as const;

export default function Alerts({ mode }: { mode: Mode }) {
  const [range, setRange] = useState<Range>('24h');
  const [filter, setFilter] = useState<string>('all');
  const ev = usePoll<EventsRes>(s => get(url('/api/local/events', mode, { range }), s), 20000, [range, mode]);
  const all = ev.data?.events ?? [];
  const counts = useMemo(() => { const c: Record<string, number> = {}; for (const e of all) c[e.type] = (c[e.type] ?? 0) + 1; return c; }, [all]);
  const peak = useMemo(() => all.filter(e => e.type === 'level' && e.to != null).reduce((m, e) => Math.max(m, e.to as number), -1), [all]);
  const shown = (filter === 'all' ? all : all.filter(e => e.type === filter)).slice(0, 200);
  const tiles: [string, string | number, string?][] = [['Total events', all.length], ['Risk changes', counts.level ?? 0], ['Highest state reached', peak < 0 ? '—' : LEVELS[peak], peak >= 2 ? 'warn' : ''],
    ['Rapid-rise alerts', counts['rapid-rise'] ?? 0, (counts['rapid-rise'] ?? 0) > 0 ? 'warn' : ''], ['Gate moves', counts.gate ?? 0], ['Sensor / link issues', (counts['sensor-fault'] ?? 0) + (counts.gap ?? 0), (counts['sensor-fault'] ?? 0) > 0 ? 'warn' : '']];
  return (
    <div className="page">
      <div className="page-h rise"><div><h2>Alert History</h2><p className="muted">State changes and warnings recorded from the prototype's telemetry.</p></div>
        <div className="range" role="group" aria-label="Time range">{RANGES.map(x => <button key={x} className={x === range ? 'on' : ''} onClick={() => setRange(x)}>{x}</button>)}</div></div>
      {ev.error && <div className="banner f-offline" role="alert">History unavailable: {ev.error}</div>}
      {mode === 'demo' && <div className="banner f-stale">These events come from the simulated demo scenario.</div>}
      <section className="grid">{tiles.map(([l, v, tone], i) => <div key={l} className={`card rise ${tone ?? ''}`} style={{ ['--i' as string]: i }}><div className="lbl">{l}</div><div className="val">{v}</div></div>)}</section>
      <section className="panel">
        <div className="chips" role="group" aria-label="Filter by type"><button className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>All · {all.length}</button>
          {Object.keys(counts).map(t => <button key={t} className={filter === t ? 'on' : ''} onClick={() => setFilter(t)}>{LABEL[t] ?? t} · {counts[t]}</button>)}</div>
        {!ev.data && !ev.error && <div className="skel line" />}
        {ev.data && shown.length === 0 && <p className="muted">No events in this range. The water level has been steady, or the device was offline.</p>}
        <ul className="alert-list">{shown.map((e, i) => <li key={`${e.t}-${i}`} className={`sev-${sev(e)}`} style={{ ['--i' as string]: Math.min(i, 14) }}>
          <span className="sev-dot" aria-hidden /><div><div className="al-t"><b>{SEV_TEXT[sev(e)]}</b><span className={`tag t-${e.type}`}>{LABEL[e.type] ?? e.type}</span><time>{fmtDateTime(e.t)}</time></div><div>{e.text}{e.note ? <small> · {e.note}</small> : null}</div></div></li>)}</ul>
        {ev.data && <p className="note">{ev.data.limitations} The Telegram message history is not stored by ThingSpeak, so only events visible in the telemetry are listed.</p>}
      </section>
    </div>
  );
}
