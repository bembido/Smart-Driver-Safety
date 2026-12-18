// Fair comparison of the algorithms on the SAME frames.
//   A, B, C0 - the frozen v2.1 engine (js/engine-v212.js): eyes only / fixed weights / old "adaptive" formula
//   Cf       - ablation: everything new except the formula (v2.1 formula; without a pulse it ignores quality).
//              C minus Cf = what the new formula itself gives
//   C        - the current engine (js/engine.js), exactly the level the driver gets
// Every model gets the same safety rules (microsleep, face lost) and the same 3 s hold.
import { Engine, band } from './engine.js';
import { Engine as OldEngine } from './engine-v212.js';

export const MODELS = ['A', 'B', 'C0', 'Cf', 'C'];
const RANK = { green: 0, yellow: 1, red: 2 };

export class Comparison {
  constructor() {
    this.neu = new Engine(); this.old = new OldEngine();
    this.hold = Object.fromEntries(MODELS.map(m => [m, { level: 'green', since: 0 }]));
  }
  get calibrated() { return this.neu.calibrated && this.old.calibrated; }
  // returns { A: level, B: level, ... } or null during calibration
  update(input) {
    const n = this.neu.update(input), o = this.old.update(input);
    this.st = n; this.stOld = o;
    if (n.phase !== 'run' || o.phase !== 'run') return null;
    const R = (x, y) => RANK[x] >= RANK[y] ? x : y;
    const rules = (st, closed, drowsy) => {
      let l = 'green';
      if (st.faceLostFor >= 2500) l = st.faceLostFor >= 6000 || drowsy ? 'red' : 'yellow';
      return closed >= 1500 && !st.mouthOpen ? 'red' : l;
    };
    const so = rules(o, o.closedFor, this.old.drowsyAtLoss), sn = rules(n, n.closedFor, this.neu.drowsyAtLoss);
    const bo = s => o.unknown ? 'green' : band(s);        // v2.1 ignored the score when data were missing
    const target = {
      A: R(bo(o.scoreA), rules(o, o.closedForA, this.old.drowsyAtLoss)),
      B: R(bo(o.scoreB), so), C0: R(bo(o.fatigue), so),
      Cf: R(n.unknown && RANK[band(n.scoreNow)] > RANK[this.hold.Cf.level] ? this.hold.Cf.level : band(n.scoreNow), sn),
    };
    const out = { C: n.level };
    for (const m in target) {
      const h = this.hold[m], tg = target[m];
      if (RANK[tg] >= RANK[h.level]) { h.level = tg; h.since = 0; }
      else { if (!h.since) h.since = input.t; if (input.t - h.since >= 3000) { h.level = tg; h.since = 0; } }
      out[m] = h.level;
    }
    return out;
  }
}

// Wilson 95 % confidence interval of a share
export function wilson(k, n) {
  if (!n) return null;
  const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), w = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.max(0, (c - w) / d), Math.min(1, (c + w) / d)];
}

// Collects results of many episodes for one condition
export class Tally {
  constructor() { this.m = Object.fromEntries(MODELS.map(k => [k, { fa: 0, faE: [], faMs: 0, calmMs: 0, dro: 0, droHit: 0, lat: [], crit: 0, critHit: 0, critLat: [] }])); }
  // frames: [{ t, lv: {model: level} }] in time order
  calm(frames, from = -Infinity, to = Infinity) {              // an alert driver: every alarm is false
    for (const k of MODELS) {
      let prev = 'green', pt = null; const r = this.m[k], fa0 = r.fa;
      for (const f of frames) {
        if (f.t < from) { prev = f.lv[k]; continue; } if (f.t >= to) break;
        const dt = pt == null ? 0 : Math.min(200, f.t - pt); pt = f.t;
        r.calmMs += dt; if (f.lv[k] !== 'green') r.faMs += dt;
        if (prev === 'green' && f.lv[k] !== 'green') r.fa++;
        prev = f.lv[k];
      }
      r.faE.push(r.fa - fa0);                                   // per driver, for confidence intervals
    }
  }
  drowsy(frames, from, to) {                                    // a drowsy driver: a warning must come
    for (const k of MODELS) {
      const r = this.m[k], hit = frames.find(f => f.t >= from && f.t < to && f.lv[k] !== 'green');
      r.dro++; if (hit) { r.droHit++; r.lat.push(hit.t - from); }
    }
  }
  critical(frames, from, to) {                                  // eyes closed: RED must come
    for (const k of MODELS) {
      const r = this.m[k], hit = frames.find(f => f.t >= from && f.t < to && f.lv[k] === 'red');
      r.crit++; if (hit) { r.critHit++; r.critLat.push(hit.t - from); }
    }
  }
  summary() {
    const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
    return Object.fromEntries(MODELS.map(k => { const r = this.m[k]; return [k, {
      falsePerHour: r.calmMs ? r.fa / (r.calmMs / 3600000) : null, falseTime: r.calmMs ? r.faMs / r.calmMs : null, falseAlarms: r.fa, calmHours: r.calmMs / 3600000,
      recall: r.dro ? r.droHit / r.dro : null, recallCI: wilson(r.droHit, r.dro), recallK: r.droHit, recallN: r.dro, latency: avg(r.lat),
      critRecall: r.crit ? r.critHit / r.crit : null, critCI: wilson(r.critHit, r.crit), critK: r.critHit, critN: r.crit, critLatency: avg(r.critLat) }]; }));
  }
}
