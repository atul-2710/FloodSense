import { useMemo, useState } from 'react';
import { LEVELS, RANGES, TH, fmtDateTime, get, url, usePoll, type HistoryRes, type Mode, type Range, type Row } from '../api';
import { mergeRows } from '../feed';
import { Chart } from '../ui';

const MINUTES: Record<Range, number> = { '15m': 15, '1h': 60, '6h': 360, '24h': 1440, '7d': 10080 };
const COLORS = ['var(--ok)', 'var(--amber)', 'var(--orange)', 'var(--red)'];
const dur = (ms: number) => { const s = Math.round(ms / 1000); return s < 60 ? `${s} s` : s < 3600 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`; };

function stats(rows: Row[]) {
  const d = rows.map(r => r.distanceCm).filter((v): v is number => v != null);
  const inState = [0, 0, 0, 0]; let covered = 0;
  for (let i = 1; i < rows.length; i++) { const dt = rows[i].t - rows[i - 1].t, l = rows[i - 1].level; if (dt > 90000 || l == null) continue; inState[l] += dt; covered += dt; }   // gaps over 90 s are not counted
  // Fastest rise over a window of at least 10 s, so single noisy samples do not dominate.
  let fastest: number | null = null, j = 0; const dv = rows.filter(r => r.distanceCm != null);
  for (let i = 0; i < dv.length; i++) { while (j < i - 1 && dv[i].t - dv[j + 1].t >= 10000) j++; if (j < i && dv[i].t - dv[j].t >= 10000) { const r = ((dv[i].distanceCm as number) - (dv[j].distanceCm as number)) / ((dv[i].t - dv[j].t) / 60000); if (fastest == null || r < fastest) fastest = r; } }
  const rates = rows.map(r => r.rateCmPerMin).filter((v): v is number => v != null);
  return { n: rows.length, min: d.length ? Math.min(...d) : null, max: d.length ? Math.max(...d) : null, avg: d.length ? d.reduce((a, b) => a + b, 0) / d.length : null,
    fastest, rateSpan: rates.length ? Math.max(10, Math.min(300, Math.ceil(Math.max(...rates.map(Math.abs)) / 10) * 10)) : 60, inState, covered };
}

function exportCsv(rows: Row[], range: Range, mode: Mode) {
  const head = 'time_iso,distance_cm,level,level_name,gate_angle_deg,gate_target_deg,rapid_rise,sensor_ok,rate_cm_per_min,simulated';
  const body = rows.map(r => [r.iso, r.distanceCm ?? '', r.level ?? '', r.levelName ?? '', r.gateAngle ?? '', r.gateTarget ?? '', r.risingFast == null ? '' : +r.risingFast, r.sensorOk == null ? '' : +r.sensorOk, r.rateCmPerMin ?? '', mode === 'demo'].join(','));
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([[head, ...body].join('\n')], { type: 'text/csv' }));
  a.download = `floodsense-${mode === 'demo' ? 'DEMO-' : ''}readings-${range}.csv`; a.click(); URL.revokeObjectURL(a.href);
}
function printReport() {                                           // print in the light theme, then restore
  const el = document.documentElement, prev = el.dataset.theme; el.dataset.theme = 'light';
  setTimeout(() => { window.print(); el.dataset.theme = prev ?? 'dark'; }, 150);
}

export default function Trends({ mode, now, liveRows }: { mode: Mode; now: number; liveRows: Row[] }) {
  const [range, setRange] = useState<Range>('6h');
  const hist = usePoll<HistoryRes>(s => get(url('/api/local/history', mode, { range }), s), 15000, [range, mode]);
  const rows = useMemo(() => mergeRows(hist.data?.rows ?? [], liveRows, now, MINUTES[range]), [hist.data, liveRows, now, range]);
  const s = useMemo(() => stats(rows), [rows]);
  const key = `${range}-${mode}`;
  return (
    <div className="page">
      <div className="print-only report-head"><img src="/brand/lockup.png" alt="FloodSense" /><p>Report generated {fmtDateTime(now)} · range {range} · {mode === 'demo' ? 'DEMO DATA (simulated)' : 'ESP32 prototype telemetry'} · Gandak River, Bihar — Prototype Demonstration Location</p></div>
      <div className="page-h rise no-print"><div><h2>Trends &amp; Reports</h2><p className="muted">Distance, rate of change and flood-state history for the prototype.</p></div>
        <div className="actions"><div className="range" role="group" aria-label="Time range">{RANGES.map(x => <button key={x} className={x === range ? 'on' : ''} onClick={() => setRange(x)}>{x}</button>)}</div>
          <button className="ghost" disabled={!rows.length} onClick={() => exportCsv(rows, range, mode)}>⭳ Export CSV</button><button className="ghost" disabled={!rows.length} onClick={printReport}>⎙ Print report</button></div></div>
      {mode === 'demo' && <div className="banner f-stale">Demo mode: these figures come from the simulated scenario, not the device. The scenario is time-compressed, so rates look exaggerated.</div>}
      {hist.error && <div className="banner f-offline" role="alert">History unavailable: {hist.error}</div>}
      {hist.data?.note && <div className="banner f-stale">{hist.data.note}</div>}
      {rows.length < 2 ? <section className="panel"><p className="muted">{hist.data ? 'Not enough telemetry in this range yet.' : 'Loading history…'}</p></section> : <>
        <section className="grid">
          {([['Closest to sensor (highest water)', s.min, ' cm'], ['Farthest from sensor', s.max, ' cm'], ['Average distance', s.avg, ' cm']] as const).map(([l, v, u], i) =>
            <div key={l} className="card rise" style={{ ['--i' as string]: i }}><div className="lbl">{l}</div><div className="val">{v == null ? '—' : v.toFixed(1)}<small>{u}</small></div></div>)}
          <div className="card rise" style={{ ['--i' as string]: 3 }}><div className="lbl">Fastest rise</div><div className="val">{s.fastest == null || s.fastest >= 0 ? 'None' : `${Math.abs(s.fastest).toFixed(1)}`}<small>{s.fastest != null && s.fastest < 0 ? ' cm/min' : ''}</small></div><div className="sub">{s.n} readings in range</div></div>
        </section>
        <section className="panel"><h3>Time in each flood state</h3>
          <div className="statebar" role="img" aria-label={LEVELS.map((n, i) => `${n} ${dur(s.inState[i])}`).join(', ')}>{s.inState.map((ms, i) => <i key={i} style={{ flexGrow: ms, background: COLORS[i] }} />)}</div>
          <ul className="legend">{LEVELS.map((n, i) => <li key={n}><span style={{ background: COLORS[i] }} />{n}: <b>{dur(s.inState[i])}</b>{s.covered ? ` (${Math.round((s.inState[i] / s.covered) * 100)}%)` : ''}</li>)}</ul>
          <p className="note">Based on the device's own state reports. Gaps longer than 90 s (device offline) are not counted.</p></section>
        <div className="charts">
          <section className="panel wide"><h3>Distance to water surface</h3>
            <Chart title="Distance over time" animKey={`td-${key}`} rows={rows} unit=" cm" reversed domain={[0, 80]} height={260} series={[{ key: 'distanceCm', label: 'Distance', color: 'var(--cyan)', area: true }]}
              refs={[{ y: TH.watch, label: 'Watch', color: 'var(--amber)' }, { y: TH.warning, label: 'Warning', color: 'var(--orange)' }, { y: TH.danger, label: 'Danger', color: 'var(--red)' }]} />
            <p className="note">Axis inverted: higher on the chart = closer to the sensor = higher water. This is distance, not calibrated depth.</p></section>
          <section className="panel"><h3>Rate of change <small className="muted">cm/min</small></h3>
            <Chart title="Rate of change" animKey={`tr-${key}`} rows={rows} domain={[-s.rateSpan, s.rateSpan]} height={220} series={[{ key: 'rateCmPerMin', label: 'Rate', color: 'var(--orange)' }]} />
            <p className="note">Negative = distance shrinking = water rising.</p></section>
          <section className="panel"><h3>Flood state</h3>
            <Chart title="Flood state over time" animKey={`ts-${key}`} rows={rows} domain={[0, 3]} ticks={3} height={220} series={[{ key: 'level', label: 'Level (0 safe – 3 danger)', color: 'var(--red)', step: true, area: true }]} />
            <p className="note">0 = SAFE, 1 = WATCH, 2 = WARNING, 3 = DANGER.</p></section>
        </div></>}
      <p className="note">Prototype telemetry only. These figures describe a lab model and must not be read as river measurements or an official warning.</p>
    </div>
  );
}
