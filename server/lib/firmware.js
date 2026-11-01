// Faithful ports of sketch.ino logic (thresholds in cm from sensor to water surface).
export const TH = [30, 20, 10], HYST = 2, GATE_ANGLE = [0, 30, 60, 90];
export const LEVEL_NAME = ['SAFE', 'WATCH', 'WARNING', 'DANGER'];
export const RAIN_WET = 1500, RAIN_DRY = 1800; // ADC: LOW = wet (inverted sensor)

export function computeLevel(d, current) {
  let lvl = 0;
  for (let i = 0; i < 3; i++) if (d <= TH[i]) lvl = i + 1;
  if (lvl < current) lvl = d <= TH[current - 1] + HYST ? current : current - 1; // drops one step at a time
  return lvl;
}
export const gateLevelFor = (lvl, rising) => (rising && lvl < 3 ? lvl + 1 : lvl);
// Rain with hysteresis; between 1500 and 1800 the previous state is kept.
export function nextRain(prev, adc) {
  if (!prev && adc < RAIN_WET) return true;
  if (prev && adc > RAIN_DRY) return false;
  return prev;
}
