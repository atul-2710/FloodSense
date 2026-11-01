// Shared animated UI primitives: count-up numbers and a dependency-free SVG line chart.
import { useEffect, useRef, useState } from 'react';
import { fmtDateTime } from './api';
const val = (p: { t: number }, k: string) => (p as unknown as Record<string, number | null>)[k];

const reduced = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

export function useCountUp(value: number | null, ms = 700) {
  const [v, setV] = useState<number | null>(value); const from = useRef<number | null>(value);
  useEffect(() => {
    if (value == null || from.current == null || reduced()) { setV(value); from.current = value; return; }
    const a = from.current, b = value, t0 = performance.now(); let raf = 0;
    const step = (t: number) => { const k = Math.min(1, (t - t0) / ms), cur = a + (b - a) * (1 - Math.pow(1 - k, 3)); setV(cur); from.current = cur; if (k < 1) raf = requestAnimationFrame(step); };
    raf = requestAnimationFrame(step); return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return v;
}
export function Num({ value, digits = 0 }: { value: number | null; digits?: number }) {
  const v = useCountUp(value); return <>{v == null ? '—' : v.toFixed(digits)}</>;
}

export type Series = { key: string; label: string; color: string; step?: boolean; dash?: string; area?: boolean };
export type RefLine = { y: number; label: string; color: string };
type Props = { rows: { t: number }[]; series: Series[]; domain?: [number, number]; reversed?: boolean; unit?: string; refs?: RefLine[]; height?: number; animKey: string; title: string; ticks?: number };

export function Chart({ rows, series, domain, reversed, unit = '', refs = [], height = 240, animKey, title, ticks = 4 }: Props) {
  const box = useRef<HTMLDivElement>(null); const [w, setW] = useState(640); const [hv, setHv] = useState<number | null>(null);
  useEffect(() => { const el = box.current; if (!el) return; const ro = new ResizeObserver(e => setW(Math.max(300, e[0].contentRect.width))); ro.observe(el); return () => ro.disconnect(); }, []);
  const pts = rows.length > 320 ? rows.filter((_, i) => i % Math.ceil(rows.length / 320) === 0 || i === rows.length - 1) : rows;
  const m = { l: 48, r: 14, t: 12, b: 26 }, iw = w - m.l - m.r, ih = height - m.t - m.b;
  if (pts.length < 2) return <div ref={box} className="chart-empty">Waiting for more readings…</div>;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const vals = series.flatMap(s => pts.map(p => val(p, s.key)).filter((v): v is number => v != null));
  const lo = domain?.[0] ?? 0, hi = domain?.[1] ?? Math.max(1, ...vals) * 1.1;
  const x = (t: number) => m.l + ((t - t0) / (t1 - t0 || 1)) * iw;
  const y = (v: number) => m.t + (reversed ? (v - lo) / (hi - lo) : 1 - (v - lo) / (hi - lo)) * ih;
  const path = (s: Series) => { let d = '', pen = false;
    for (const p of pts) { const v = val(p, s.key); if (v == null) { pen = false; continue; }
      d += !pen ? `M${x(p.t)},${y(v)}` : s.step ? `H${x(p.t)}V${y(v)}` : `L${x(p.t)},${y(v)}`; pen = true; } return d; };
  const yt = Array.from({ length: ticks + 1 }, (_, i) => lo + ((hi - lo) * i) / ticks), nx = w < 520 ? 3 : 4, xt = Array.from({ length: nx + 1 }, (_, i) => t0 + ((t1 - t0) * i) / nx);
  const tl = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: t1 - t0 < 1_800_000 ? '2-digit' : undefined, hour12: false });
  const base = reversed ? m.t : m.t + ih;
  const onMove = (e: React.MouseEvent<SVGRectElement>) => { const r = e.currentTarget.getBoundingClientRect(); const t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0);
    let best = 0; pts.forEach((p, i) => { if (Math.abs(p.t - t) < Math.abs(pts[best].t - t)) best = i; }); setHv(best); };
  const hp = hv != null ? pts[hv] : null;
  return (
    <div ref={box} className="chart" style={{ height }}>
      <svg width={w} height={height} role="img" aria-label={title}>
        <defs>{series.map((s, i) => s.area && <linearGradient key={s.label} id={`g-${animKey}-${i}`} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={s.color} stopOpacity=".35" /><stop offset="1" stopColor={s.color} stopOpacity="0" /></linearGradient>)}</defs>
        {yt.map(v => <g key={v}><line x1={m.l} x2={w - m.r} y1={y(v)} y2={y(v)} className="grid-l" /><text x={m.l - 8} y={y(v) + 4} className="ax" textAnchor="end">{Math.round(v)}{unit}</text></g>)}
        {xt.map((t, i) => <text key={i} x={x(t)} y={height - 6} className="ax" textAnchor={i === 0 ? 'start' : i === nx ? 'end' : 'middle'}>{tl(t)}</text>)}
        {refs.map(r => <g key={r.label}><line x1={m.l} x2={w - m.r} y1={y(r.y)} y2={y(r.y)} stroke={r.color} strokeDasharray="5 5" opacity=".8" /><text x={w - m.r - 4} y={y(r.y) - 4} textAnchor="end" className="ax" fill={r.color}>{r.label}</text></g>)}
        {series.map((s, i) => <g key={`${animKey}-${s.label}`}>
          {s.area && <path d={`${path(s)}L${x(t1)},${base}L${x(t0)},${base}Z`} fill={`url(#g-${animKey}-${i})`} className="fade" />}
          <path d={path(s)} pathLength={1} fill="none" stroke={s.color} strokeWidth={2.2} strokeDasharray={s.dash ?? undefined} strokeLinejoin="round" className={s.dash ? 'fade' : 'draw'} /></g>)}
        {hp && <g><line x1={x(hp.t)} x2={x(hp.t)} y1={m.t} y2={m.t + ih} className="cross" />{series.map(s => { const v = val(hp, s.key); return v == null ? null : <circle key={s.label} cx={x(hp.t)} cy={y(v)} r={4.5} fill={s.color} stroke="var(--panel)" strokeWidth={2} />; })}</g>}
        <rect x={m.l} y={m.t} width={iw} height={ih} fill="transparent" onMouseMove={onMove} onMouseLeave={() => setHv(null)} />
      </svg>
      {hp && <div className="tip" style={{ left: Math.min(w - 170, Math.max(8, x(hp.t) + 12)), top: 8 }}><b>{fmtDateTime(hp.t)}</b>
        {series.map(s => { const v = val(hp, s.key); return <div key={s.label}><i style={{ background: s.color }} />{s.label}: {v == null ? '—' : `${Math.round(v * 10) / 10}${unit}`}</div>; })}</div>}
    </div>
  );
}
