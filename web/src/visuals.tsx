// Animated schematic visuals. Display-only scales: they illustrate the readings, they are not calibrated measurements.
import { TH } from './api';

export const TANK_MAX_CM = 60;   // display scale only: distance >= 60 cm draws an almost empty tank
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const WAVE = 'M0,0 ' + Array.from({ length: 16 }, () => 'q15,-9 30,0 t30,0').join(' ');

export function WaterTank({ distance, level }: { distance: number | null; level: number | null }) {
  const top = 46, bottom = 236, h = bottom - top;
  const yAt = (d: number) => bottom - (1 - clamp(d / TANK_MAX_CM, 0, 1)) * h;
  const surface = distance == null ? bottom : yAt(distance);
  const marks = [[TH.watch, 'WATCH', 'var(--amber)'], [TH.warning, 'WARNING', 'var(--orange)'], [TH.danger, 'DANGER', 'var(--red)']] as const;
  return (
    <svg viewBox="0 0 280 270" className={`tank lv-${level ?? 'x'}`} role="img" aria-label={distance == null ? 'No distance reading' : `Water surface ${distance.toFixed(1)} cm from the sensor`}>
      <defs><clipPath id="tankClip"><rect x="30" y={top} width="150" height={h} rx="8" /></clipPath></defs>
      <rect x="30" y={top} width="150" height={h} rx="8" className="tank-body" />
      <g clipPath="url(#tankClip)">
        <g className="water" style={{ transform: `translateY(${surface}px)` }}>
          <g className="wave"><path d={WAVE} className="water-fill" /></g>
          <g className="wave slow"><path d={WAVE} className="water-fill b" transform="translate(-30,5)" /></g>
          <rect x="0" y="5" width="260" height="260" className="water-fill" />
        </g>
      </g>
      {marks.map(([d, name, c]) => <g key={name}><line x1="30" x2="186" y1={yAt(d)} y2={yAt(d)} stroke={c} strokeDasharray="4 4" /><text x="192" y={yAt(d) + 4} fontSize="10" fontWeight="700" fill={c}>{name}</text><text x="192" y={yAt(d) + 15} fontSize="9" className="ax">≤ {d} cm</text></g>)}
      <rect x="85" y="8" width="40" height="18" rx="4" className="sensor" /><circle cx="95" cy="17" r="4.5" className="sensor-eye" /><circle cx="115" cy="17" r="4.5" className="sensor-eye" />
      {distance != null && <>
        <line x1="105" x2="105" y1="28" y2={surface} className="beam" />
        <g style={{ transform: `translateY(${surface}px)`, transition: 'transform 1s cubic-bezier(.4,0,.2,1)' }}><circle cx="105" cy="0" r="4" className="beam-dot" /></g></>}
      <text x="30" y="260" className="ax" fontSize="10">Display scale 0–{TANK_MAX_CM} cm · not calibrated depth</text>
    </svg>
  );
}

export function GateViz({ angle, target }: { angle: number | null; target: number | null }) {
  const lift = (a: number | null) => (clamp(a ?? 0, 0, TH.gateMax) / TH.gateMax) * 52;
  return (
    <svg viewBox="0 0 260 150" className="gate" role="img" aria-label={`Gate at ${angle ?? 'unknown'} degrees, target ${target ?? 'unknown'} degrees`}>
      <rect x="0" y="40" width="96" height="86" className="gate-water" />
      <rect x="164" y="112" width="96" height="14" className="gate-water low" />
      {(angle ?? 0) > 0 && <g className="flow">{[0, 1, 2].map(i => <line key={i} x1="106" x2="150" y1={114 + i * 4} y2={114 + i * 4} style={{ animationDelay: `${i * .25}s` }} />)}</g>}
      <rect x="0" y="126" width="260" height="14" className="gate-ground" />
      <rect x="82" y="30" width="14" height="96" className="pier" /><rect x="164" y="30" width="14" height="96" className="pier" />
      <rect x="98" y={64 - lift(target)} width="64" height="62" className="gate-target" rx="2" />
      <rect x="98" y="64" width="64" height="62" rx="2" className="gate-leaf" style={{ transform: `translateY(${-lift(angle)}px)` }} />
      <text x="130" y="148" textAnchor="middle" className="ax" fontSize="10">solid = actual · dashed = target</text>
    </svg>
  );
}

export function RainViz({ raining }: { raining: boolean | null }) {
  return (
    <svg viewBox="0 0 90 70" className={`rain ${raining ? 'wet' : ''}`} role="img" aria-label={raining ? 'Raining' : 'Dry'}>
      <path d="M24 38a14 14 0 0 1 4-27 18 18 0 0 1 34 5 12 12 0 0 1 2 22z" className="cloud" />
      {[22, 34, 46, 58].map((x, i) => <line key={x} x1={x} x2={x - 4} y1="44" y2="52" className="drop" style={{ animationDelay: `${i * .22}s` }} />)}
    </svg>
  );
}

const STEPS = [['SAFE', '✓'], ['WATCH', '●'], ['WARNING', '▲'], ['DANGER', '■']] as const;
export function RiskSteps({ level }: { level: number | null }) {
  return <ol className="steps" aria-label="Risk scale">{STEPS.map(([n, g], i) => <li key={n} className={`${level === i ? 'on' : ''} s${i}`} aria-current={level === i ? 'true' : undefined}><span aria-hidden>{g}</span>{n}</li>)}</ol>;
}
