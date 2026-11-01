import { computeLevel, gateLevelFor, GATE_ANGLE } from './firmware.js';
// Deterministic scripted scenario (distance in cm, one sample per 20 s). SIMULATED – never live data.
const SCRIPT = [80,70,60,50,42,36,31,29,27,25,22,19,17,15,12,9,8,9,12,15,18,21,23,26,29,32,34,38,45,60,75,80];
export const LOOP = SCRIPT.length;
export function demoRows(stepIndexEnd, count, startMs, STEP_MS = 20000) {
  const rows = []; let level = 0, rising = false, angle = 0;
  const first = Math.max(0, stepIndexEnd - count + 1);
  for (let s = Math.max(0, first - LOOP); s <= stepIndexEnd; s++) {   // warm up state deterministically
    const d = SCRIPT[s % LOOP], prev = SCRIPT[(s - 1 + LOOP) % LOOP];
    level = computeLevel(d, level); rising = s > 0 && prev - d >= 3;
    const target = GATE_ANGLE[gateLevelFor(level, rising)];
    angle = angle < target ? Math.min(target, angle + 30) : Math.max(target, angle - 30);
    if (s >= first) {
      const t = startMs + s * STEP_MS;
      rows.push({ created_at: new Date(t).toISOString(), entry_id: s + 1, field1: String(d), field2: String(level),
        field4: String(angle), field5: String(target),
        field6: rising ? '1' : '0', field8: '1' });
    }
  }
  return rows;
}
