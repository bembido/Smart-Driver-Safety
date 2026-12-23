// Fatigue map: where on the route the signs of fatigue become frequent.
// Pure logic (no DOM). The position is only the distance driven, integrated from the speed:
// GPS coordinates are neither needed nor stored.
import { band } from './engine.js';

export const MAP = { tickMs: 10000, segKm: 1, minValid: 0.5, maxGapMs: 1000 };
export const TICK_COLS = ['t_s', 'km', 'risk', 'risk_max', 'quality_pct'];

export class RoadMap {
  constructor() { this.ticks = []; this.km = 0; this.last = null; this.clear(); }
  clear() { this.a = { ms: 0, valid: 0, moving: 0, sum: 0, max: 0, q: 0, km0: this.km }; }
  // one engine state; now and t0 in ms
  push(st, now, t0) {
    const dt = this.last == null ? 0 : Math.min(MAP.maxGapMs, Math.max(0, now - this.last));
    this.last = now;
    const a = this.a;
    a.ms += dt;
    if (st.speed != null) { a.moving += dt; this.km += st.speed * dt / 3600000; }
    a.q += dt * (st.face ? st.camQ : 0);
    if (st.phase === 'run' && st.face && !st.unknown) { a.valid += dt; a.sum += dt * st.risk; a.max = Math.max(a.max, st.risk); }
    if (a.ms >= MAP.tickMs) this.flush(now, t0);
  }
  flush(now, t0) {
    const a = this.a;
    if (a.ms < 1000) return;
    const ok = a.valid / a.ms >= MAP.minValid, known = a.moving / a.ms >= MAP.minValid;
    this.ticks.push([Math.round((now - t0) / 1000), known ? +((a.km0 + this.km) / 2).toFixed(3) : null,
      ok ? Math.round(a.sum / a.valid) : null, ok ? a.max : null, Math.round(100 * a.q / a.ms)]);
    this.clear();
  }
}

// ticks -> 1 km segments. routeKm > 0: the same route driven again starts a new lap (row).
export function segments(ticks, events = [], routeKm = 0) {
  const place = km => {
    const lap = routeKm > 0 ? Math.floor(km / routeKm) : 0;
    return { lap, seg: Math.floor((km - lap * routeKm) / MAP.segKm + 1e-9) };
  };
  const m = new Map();
  const get = km => {
    const p = place(km), k = p.lap + ':' + p.seg;
    if (!m.has(k)) m.set(k, { ...p, ticks: [], events: [] });
    return m.get(k);
  };
  for (const x of ticks) if (x[1] != null) get(x[1]).ticks.push(x);
  for (const e of events) if (e.km != null) get(e.km).events.push(e);
  return [...m.values()].sort((a, b) => a.lap - b.lap || a.seg - b.seg).map(s => {
    const v = s.ticks.filter(x => x[2] != null);
    const enough = v.length > 0 && v.length / s.ticks.length >= MAP.minValid;
    const avg = enough ? Math.round(v.reduce((q, x) => q + x[2], 0) / v.length) : null;
    return { ...s, avg, max: enough ? Math.max(...v.map(x => x[3])) : null, state: enough ? band(avg) : 'nodata' };
  });
}
