// Forecast of the app's own Risk Score 5, 10 and 15 minutes ahead. Pure logic.
// It predicts the score, NOT real sleepiness and NOT the probability of an accident.
import { clamp } from './engine.js';

export const HORIZONS = [5, 10, 15];
export const MIN_COLS = ['minute', 'risk', 'valid_pct', 'blink_n', 'blink_ms', 'perclos_pct', 'yawn_n', 'yawn_ms', 'nod_n', 'nod_ms', 'hr_change_pct', 'trip_min'];
export const NEED = 5, WIN = 15, LONG_REC = 30;       // minutes: before a forecast / looked back / recording used for training
const C = Object.fromEntries(MIN_COLS.map((k, i) => [k, i]));

// ---- one row per minute of monitoring
export class MinuteLog {
  constructor() { this.rows = []; this.last = null; this.clear(); }
  clear() { this.a = { ms: 0, valid: 0, risk: 0, closed: 0, bl: [], yn: 0, y: 0, nn: 0, n: 0, hr: [] }; }
  push(st, now) {
    const dt = this.last == null ? 0 : clamp(now - this.last, 0, 1000); this.last = now;
    const a = this.a; a.ms += dt;
    if (st.phase === 'run' && st.face && !st.unknown) { a.valid += dt; a.risk += dt * st.risk; if (st.eyeClosed && !st.mouthOpen) a.closed += dt; }
    if (st.hrDrop != null) a.hr.push(st.hrChange);
    for (const e of st.events) {
      if (e.type === 'blink') a.bl.push(e.dur);
      else if (e.type === 'yawn') a.yn++;
      else if (e.type === 'yawnEnd') a.y += e.dur;
      else if (e.type === 'nod') { a.nn++; a.n += e.dur; }
    }
    if (a.ms >= 60000) this.flush();
  }
  flush() {
    const a = this.a, ok = a.valid / a.ms >= 0.5, avg = x => x.length ? x.reduce((p, q) => p + q, 0) / x.length : null;
    const r = v => v == null ? null : +v.toFixed(1), k = this.rows.length;
    this.rows.push([k, ok ? r(a.risk / a.valid) : null, Math.round(100 * a.valid / a.ms), a.bl.length, r(avg(a.bl)), ok ? r(100 * a.closed / a.valid) : null,
      a.yn, Math.round(a.y), a.nn, Math.round(a.n), a.hr.length ? r(100 * avg(a.hr)) : null, k + 1]);
    this.clear();
  }
}

// ---- features of minute i: only minutes up to i are read
function past(rows, i) { return rows.slice(Math.max(0, i - WIN + 1), i + 1).filter(r => r[C.risk] != null); }
function line(p) {                                     // least squares risk(minute)
  const n = p.length, mx = p.reduce((a, r) => a + r[0], 0) / n, my = p.reduce((a, r) => a + r[C.risk], 0) / n;
  let sxy = 0, sxx = 0; for (const r of p) { sxy += (r[0] - mx) * (r[C.risk] - my); sxx += (r[0] - mx) ** 2; }
  const k = sxx ? sxy / sxx : 0; return { k, at: x => my + k * (x - mx) };
}
export function features(rows, i) {
  if (!rows[i] || rows[i][C.risk] == null) return null;
  const p = past(rows, i); if (p.length < NEED) return null;
  const l5 = p.slice(-5), av = (a, c) => a.reduce((s, r) => s + (r[c] ?? 0), 0) / a.length;
  return [rows[i][C.risk], av(l5, C.risk), av(p, C.risk), line(p).k, av(l5, C.blink_n), av(l5, C.blink_ms), av(l5, C.perclos_pct),
    av(p, C.yawn_n), av(p, C.yawn_ms), av(p, C.nod_n), av(p, C.nod_ms), av(l5, C.hr_change_pct), rows[i][C.trip_min]];
}
export const persist = (rows, i) => rows[i][C.risk];   // "the score does not change"
export function trend(rows, i, h) { return clamp(line(past(rows, i)).at(rows[i][0] + h), 0, 100); }

// recs: [{ participant, minutes }]
export function dataset(recs, h) {
  const d = [];
  for (const s of recs) for (let i = 0; i + h < s.minutes.length; i++) {
    const y = s.minutes[i + h][C.risk], x = features(s.minutes, i);
    if (x && y != null) d.push({ x, y, g: s.participant, p0: persist(s.minutes, i), p1: trend(s.minutes, i, h) });
  }
  return d;
}

// ---- random forest regression
function rng(seed) { return () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
export function trainForest(data, { trees = 40, depth = 6, leaf = 5, seed = 7, maxRows = 1500 } = {}) {
  const rnd = rng(seed), nf = data[0].x.length, mtry = Math.ceil(nf / 2), n = Math.min(data.length, maxRows);
  const mean = a => a.reduce((s, r) => s + r.y, 0) / a.length;
  const grow = (a, d) => {
    if (d >= depth || a.length < leaf * 2) return +mean(a).toFixed(2);
    let best = null;
    for (let m = 0; m < mtry; m++) {
      const f = Math.floor(rnd() * nf);
      for (let k = 0; k < 12; k++) {
        const thr = a[Math.floor(rnd() * a.length)].x[f];
        let nl = 0, sl = 0, st = 0; for (const r of a) { st += r.y; if (r.x[f] <= thr) { nl++; sl += r.y; } }
        const nr = a.length - nl; if (nl < leaf || nr < leaf) continue;
        const gain = sl * sl / nl + (st - sl) ** 2 / nr - st * st / a.length;
        if (gain > 1e-9 && (!best || gain > best.gain)) best = { gain, f, thr };
      }
    }
    if (!best) return +mean(a).toFixed(2);
    return [best.f, +best.thr.toFixed(4), grow(a.filter(r => r.x[best.f] <= best.thr), d + 1), grow(a.filter(r => r.x[best.f] > best.thr), d + 1)];
  };
  return Array.from({ length: trees }, () => grow(Array.from({ length: n }, () => data[Math.floor(rnd() * data.length)]), 0));
}
export function forestPredict(forest, x) {
  let s = 0;
  for (let t of forest) { while (Array.isArray(t)) t = x[t[0]] <= t[1] ? t[2] : t[3]; s += t; }
  return clamp(s / forest.length, 0, 100);
}
// ---- logistic regression for "will the score be above 60?"
export function trainLogit(data, steps = 400, lr = 0.3) {
  const nf = data[0].x.length, n = data.length;
  const mu = [], sd = [];
  for (let f = 0; f < nf; f++) { const m = data.reduce((s, r) => s + r.x[f], 0) / n; mu.push(m); sd.push(Math.sqrt(data.reduce((s, r) => s + (r.x[f] - m) ** 2, 0) / n) || 1); }
  const X = data.map(r => r.x.map((v, f) => (v - mu[f]) / sd[f])), Y = data.map(r => r.y > 60 ? 1 : 0);
  const w = new Array(nf).fill(0); let b = 0;
  for (let k = 0; k < steps; k++) {
    const g = new Array(nf).fill(0); let gb = 0;
    X.forEach((x, i) => { const e = 1 / (1 + Math.exp(-(b + x.reduce((s, v, f) => s + v * w[f], 0)))) - Y[i]; gb += e; for (let f = 0; f < nf; f++) g[f] += e * x[f]; });
    b -= lr * gb / n; for (let f = 0; f < nf; f++) w[f] -= lr * (g[f] / n + 0.001 * w[f]);
  }
  return x => 1 / (1 + Math.exp(-(b + x.reduce((s, v, f) => s + (v - mu[f]) / sd[f] * w[f], 0))));
}

export const usable = recs => recs.filter(r => r.participant && r.minutes && r.minutes.length >= LONG_REC);
// Train and test. Training and test rows never share a participant (group k-fold).
export async function evaluate(recs, pause = async () => { }) {
  const use = usable(recs), people = [...new Set(use.map(r => r.participant))];
  if (people.length < 2) return { ok: false, recs: use.length, people: people.length };
  const k = Math.min(5, people.length), res = [], forests = {};
  for (const h of HORIZONS) {
    const d = dataset(use, h), err = { persist: 0, trend: 0, forest: 0 }, cm = [0, 0, 0, 0]; let n = 0;
    for (let f = 0; f < k; f++) {
      const out = new Set(people.filter((_, i) => i % k === f));
      const tr = d.filter(r => !out.has(r.g)), te = d.filter(r => out.has(r.g));
      if (tr.length < 10 || !te.length) continue;
      const rf = trainForest(tr), lg = trainLogit(tr);
      for (const r of te) {
        n++; err.persist += Math.abs(r.p0 - r.y); err.trend += Math.abs(r.p1 - r.y); err.forest += Math.abs(forestPredict(rf, r.x) - r.y);
        const p = lg(r.x) >= 0.5, a = r.y > 60; cm[p ? (a ? 0 : 1) : (a ? 2 : 3)]++;
      }
      await pause();
    }
    if (!n) return { ok: false, recs: use.length, people: people.length };
    const mae = { persist: err.persist / n, trend: err.trend / n, forest: err.forest / n };
    const best = Object.keys(mae).reduce((a, b) => mae[b] < mae[a] ? b : a);      // ties keep the simpler method
    if (best === 'forest') forests[h] = trainForest(d);
    res.push({ h, n, mae, best, above: cm[0] + cm[2], acc: (cm[0] + cm[3]) / n, recall: cm[0] + cm[2] ? cm[0] / (cm[0] + cm[2]) : null });
    await pause();
  }
  return { ok: true, recs: use.length, people: people.length, res, forests };
}

// live forecast after the last full minute. Without a tested model the plain trend is used.
export function forecast(rows, model) {
  const i = rows.length - 1, x = i >= 0 ? features(rows, i) : null;
  if (!x) return { need: Math.max(1, NEED - (i >= 0 ? past(rows, i).length : 0)) };
  return { now: Math.round(rows[i][C.risk]), out: HORIZONS.map(h => {
    const best = model && model.res ? model.res.find(r => r.h === h).best : 'trend';
    const v = best === 'forest' ? forestPredict(model.forests[h], x) : best === 'persist' ? persist(rows, i) : trend(rows, i, h);
    return { h, v: Math.round(v), method: best };
  }) };
}
