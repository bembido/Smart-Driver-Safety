// Speed-dependent danger threshold: time rule (A), distance rule (B), whichever comes first (AB).
// Pure logic. 25 m is an assumed value for the experiment, not a proven safe limit.
export const T_LIMIT = 1.5, D_LIMIT = 25;
export const SPEEDS = [30, 60, 90, 120], CLOSURES = [0.5, 1, 1.5, 2];
const EPS = 1e-9;

export const distance = (kmh, s) => kmh / 3.6 * s;                                   // metres
export const timeToLimit = (kmh, d = D_LIMIT) => kmh > 0 ? 3.6 * d / kmh : null;     // seconds; formula needs v > 0
// alarm time in seconds from the moment the eyes closed, or null = no alarm
export const alarmA = dur => dur > T_LIMIT + EPS ? T_LIMIT : null;                   // "longer than 1.5 s"
export function alarmB(kmh, dur, d = D_LIMIT) {
  const x = timeToLimit(kmh, d);
  return x != null && dur >= x - EPS ? x : null;
}
export function alarmAB(kmh, dur, d = D_LIMIT) {                                      // speed lost -> time rule only
  const v = [alarmA(dur), alarmB(kmh, dur, d)].filter(x => x != null);
  return v.length ? Math.min(...v) : null;
}
export const cases = (d = D_LIMIT) => SPEEDS.flatMap(v => CLOSURES.map(s =>
  ({ v, s, dist: distance(v, s), A: alarmA(s), B: alarmB(v, s, d), AB: alarmAB(v, s, d) })));
