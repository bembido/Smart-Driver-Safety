// Does the quality-adaptive algorithm give fewer false alarms and still find danger when the
// camera image gets worse and the pulse is missing?
// The same simulated drivers go through every condition and every model.
//   node tests/degradation-bench.mjs            tuning seeds (used while choosing parameters)
//   node tests/degradation-bench.mjs --final    separate seeds, writes docs/degradation-results.csv
// SIMULATION: the drivers are synthetic. The image damage (lost frames, EAR shift, noise) uses ranges
// measured with MediaPipe on ONE degraded photo. This does not replace recordings of people (research.html).
import { writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { Comparison, Tally, MODELS } from '../js/compare.js';
import { EYE_R, EYE_L } from '../js/engine.js';

const FINAL = process.argv.includes('--final');
const N = FINAL ? 60 : 16, SEED0 = FINAL ? 200000 : 1, DT = 1000 / 20;
const CLEAN = 60000, BAD = 180000;       // after calibration: 60 s good image, then 3 min damaged

const rng = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
const gaussOf = r => () => Math.sqrt(-2 * Math.log(1 - r())) * Math.cos(2 * Math.PI * r());

// measured: brightness 11 -> 24 % frames lost; blur 2-3 px -> EAR x0.77..1.28, noise up to 11-15 %; small face -> 25 % lost
export const CONDITIONS = {
  clean: r => ({ miss: 0.005, gain: 1, jit: 0.025, light: 110, sharp: 1, eyePx: 40 }),
  dark: r => ({ miss: 0.15 + 0.2 * r(), gain: 0.95 + 0.13 * r(), jit: 0.04 + 0.05 * r(), light: 11, sharp: 4, eyePx: 40 }),
  blur: r => ({ miss: 0.01, gain: 0.77 + 0.5 * r(), jit: 0.08 + 0.07 * r(), light: 110, sharp: 0.2 + 0.15 * r(), eyePx: 40 }),
  far: r => ({ miss: 0.25, gain: 0.97 + 0.1 * r(), jit: 0.03 + 0.04 * r(), light: 110, sharp: 0.65, eyePx: 11.7 }),
  drops: r => ({ miss: 0.02, burst: true, gain: 1, jit: 0.03, light: 110, sharp: 1, eyePx: 40 }),
  darkblur: r => ({ miss: 0.2 + 0.15 * r(), gain: 0.77 + 0.5 * r(), jit: 0.08 + 0.07 * r(), light: 11, sharp: 0.3, eyePx: 40 }),
};

// ---- driver behaviour: lists of [start, end] intervals ----
function driver(r, kind, total) {
  const d = { close: [], yawn: [], down: [], turn: [], talk: [], crit: [] };
  const U = (a, b) => a + (b - a) * r();
  const tired = t => kind === 'drowsy' && t > 6500 + CLEAN;
  for (let t = 1500; t < total;) {                                  // blinks
    const z = tired(t), len = z ? U(250, 950) : U(90, 260);
    d.close.push([t, t + len]); t += len + (z ? U(1300, 3800) : U(1800, 6000));
  }
  for (let t = 9000; t < total; t += U(7000, 20000)) d.turn.push([t, t + U(500, 1600), r() < 0.5 ? -1 : 1]);   // mirrors
  for (let t = 12000; t < total; t += U(15000, 45000)) d.down.push([t, t + (tired(t) ? U(400, 1800) : U(300, 800))]); // dashboard / nods
  for (let t = 10000; t < total; t += U(30000, 70000)) d.talk.push([t, t + U(5000, 15000)]);
  for (let t = kind === 'drowsy' ? 6500 + CLEAN + U(5000, 40000) : U(20000, 600000); t < total; t += kind === 'drowsy' ? U(35000, 80000) : 1e9) d.yawn.push([t, t + U(2200, 4500)]);
  if (kind === 'critical') for (let t = 6500 + CLEAN + U(12000, 30000); t < total - 8000; t += U(30000, 50000)) d.crit.push([t, t + U(2300, 4000)]);
  return d;
}
const inAny = (a, t) => a.find(x => t >= x[0] && t < x[1]);

function face(e, m, pitch, yaw, px) {
  const p = Array.from({ length: 478 }, () => ({ x: 0, y: 0 })), k = px / 40;
  const eye = (idx, x0) => { const h = e * 40;
    p[idx[0]] = { x: x0, y: 100 }; p[idx[3]] = { x: x0 + 40, y: 100 }; p[idx[1]] = { x: x0 + 13, y: 100 - h / 2 }; p[idx[5]] = { x: x0 + 13, y: 100 + h / 2 };
    p[idx[2]] = { x: x0 + 27, y: 100 - h / 2 }; p[idx[4]] = { x: x0 + 27, y: 100 + h / 2 }; };
  eye(EYE_R, 100); eye(EYE_L, 180);
  p[78] = { x: 130, y: 200 }; p[308] = { x: 190, y: 200 }; p[13] = { x: 160, y: 200 - m * 30 }; p[14] = { x: 160, y: 200 + m * 30 };
  p[10] = { x: 160, y: 40 }; p[152] = { x: 160, y: 260 }; p[1] = { x: 160 + yaw * 160, y: 160 + pitch * 220 }; p[234] = { x: 80, y: 150 }; p[454] = { x: 240, y: 150 };
  return p.map(q => ({ x: q.x * k, y: q.y * k }));
}

export function episode(seed, kind, condName, pulse) {
  const r = rng(seed * 7919 + kind.length * 101), g = gaussOf(r), total = 6500 + CLEAN + BAD;
  const d = driver(r, kind, total), openEar = 0.22 + 0.12 * r(), shut = 0.04 + 0.05 * r();
  const r2 = rng(seed * 104729 + 17), g2 = gaussOf(r2), bad = CONDITIONS[condName](r2), ok = CONDITIONS.clean(r2);
  const cmp = new Comparison(), frames = []; let n1 = 0, n2 = 0, burstEnd = -1, next = 6500 + CLEAN + 2000 * r2(), hr0 = 66 + 14 * r();
  for (let t = 0; t < total; t += DT) {
    const q = t >= 6500 + CLEAN ? bad : ok;
    const crit = inAny(d.crit, t), yawn = inAny(d.yawn, t), talk = inAny(d.talk, t), down = inAny(d.down, t), turn = inAny(d.turn, t);
    let e = crit || inAny(d.close, t) ? shut : openEar, m = 0.08;
    if (talk) m = 0.08 + 0.35 * Math.abs(Math.sin(t / 130));
    if (yawn) { m = 0.95; e = Math.min(e, openEar * 0.6); }
    n1 = 0.5 * n1 + 0.866 * g2(); n2 = 0.5 * n2 + 0.866 * g2();     // noise of neighbouring frames is correlated
    e = Math.max(0.01, e * q.gain + n1 * q.jit * openEar);
    m = Math.max(0, m + n2 * q.jit * 0.6);
    const yaw = (turn ? 0.2 * turn[2] : 0) + 0.01 * g2(), pitch = (down ? 0.13 : 0) + 0.15 * q.jit * g2();
    if (q.burst && t >= next) { burstEnd = t + 200 + 1000 * r2(); next = burstEnd + 400 + 2000 * r2(); }
    const lost = r2() < q.miss || t < burstEnd;
    const hrv = pulse ? Math.round(kind === 'drowsy' && t > 70000 ? hr0 * (1 - 0.10 * Math.min(1, (t - 70000) / 60000)) : hr0 + 1.5 * g()) : null;
    const lv = cmp.update({ t, lm: lost ? null : face(e, m, pitch, yaw, q.eyePx), limit: 0, light: q.light, sharp: q.sharp,
      hr: pulse ? { value: hrv, source: 'ble', t } : null });
    if (lv) frames.push({ t, lv, ...(process.env.DBG ? { n: cmp.st, o: cmp.stOld } : {}) });
  }
  return { frames, d, total };
}

const fmt = (v, k = 1) => v == null ? '–' : v.toFixed(k), pc = v => v == null ? '–' : Math.round(v * 100) + '%';
const FROM = 6500 + CLEAN;
// one job = one condition; the raw counters are returned so that they can be summed
function job(cond, pulse) {
  const T = new Tally();
  for (let i = 0; i < N; i++) {
    const s = SEED0 + i;
    T.calm(episode(s, 'alert', cond, pulse).frames, FROM);
    T.drowsy(episode(s, 'drowsy', cond, pulse).frames, FROM + 1, FROM + 120000);
    const c = episode(s, 'critical', cond, pulse); for (const [a, b] of c.d.crit) T.critical(c.frames, a, b + 1000);
  }
  return T.m;
}
if (!isMainThread) { parentPort.on('message', ([c, p]) => parentPort.postMessage([c, p, job(c, p)])); }
else if (process.env.DBG !== '1') {
  const jobs = [false, true].flatMap(p => Object.keys(CONDITIONS).map(c => [c, p])), res = {};
  await Promise.all(Array.from({ length: Math.min(jobs.length, Math.max(1, cpus().length - 1)) }, () => new Promise((done, fail) => {
    const w = new Worker(new URL(import.meta.url), { argv: process.argv.slice(2) });
    const next = () => { const j = jobs.shift(); if (j) w.postMessage(j); else { w.terminate(); done(); } };
    w.on('message', ([c, p, m]) => { res[c + p] = m; next(); }); w.on('error', fail); next();
  })));
  const rows = [];
  for (const pulse of [false, true]) {
    console.log(`\n===== ${pulse ? 'WITH watch pulse' : 'WITHOUT pulse'} · ${N} drivers of each kind per condition`);
    for (const cond of [...Object.keys(CONDITIONS), 'ALL DAMAGED']) {
      const T = new Tally();
      for (const c of cond === 'ALL DAMAGED' ? Object.keys(CONDITIONS).filter(c => c !== 'clean') : [cond])
        for (const m of MODELS) for (const [k, v] of Object.entries(res[c + pulse][m])) T.m[m][k] = Array.isArray(v) ? T.m[m][k].concat(v) : T.m[m][k] + v;
      const S = T.summary(), d = (v, k) => v == null ? '–' : fmt(v / 1000, k);
      console.log(`\n${cond}`.padEnd(14) + 'false/h  time in false alarm  drowsy found  (delay)   eyes closed found  (delay)');
      for (const m of MODELS) { const x = S[m];
        console.log(`  ${m.padEnd(3)}        ${fmt(x.falsePerHour).padStart(6)}  ${pc(x.falseTime).padStart(8)}             ${pc(x.recall).padStart(5)}       ${d(x.latency, 1).padStart(5)} s     ${pc(x.critRecall).padStart(5)} (${x.critK}/${x.critN})    ${d(x.critLatency, 2)} s`);
        const n = (v, k) => v == null ? '' : v.toFixed(k), ci = v => v ? v.map(y => n(y, 3)) : ['', ''];
        rows.push([pulse ? 'with_pulse' : 'no_pulse', cond.replace(' ', '_').toLowerCase(), m, n(x.falsePerHour, 2), n(x.falseTime, 4), x.falseAlarms, n(x.calmHours, 2), n(x.recall, 4), x.recallK, x.recallN, ...ci(x.recallCI),
          n(x.latency == null ? null : x.latency / 1000, 1), n(x.critRecall, 4), x.critK, x.critN, ...ci(x.critCI), n(x.critLatency == null ? null : x.critLatency / 1000, 2)]); }
    }
  }
  // the same drivers are scored by all models: paired bootstrap over drivers for the false-alarm difference
  for (const pulse of [false, true]) {
    const conds = Object.keys(CONDITIONS).filter(c => c !== 'clean'), h = conds.length * BAD / 3600000, r = rng(5);
    const per = m => Array.from({ length: N }, (_, i) => conds.reduce((n, c) => n + res[c + pulse][m].faE[i], 0));
    for (const ref of ['C0', 'Cf']) {
      const d = per('C').map((v, i) => v - per(ref)[i]), mean = a => a.reduce((x, y) => x + y, 0) / a.length;
      const bs = Array.from({ length: 4000 }, () => { let s = 0; for (let i = 0; i < N; i++) s += d[Math.floor(r() * N)]; return s / N / h; }).sort((x, y) => x - y);
      console.log(`${pulse ? 'with pulse' : 'no pulse  '}  all damaged: false alarms per hour, C - ${ref} = ${fmt(mean(d) / h)}  (95 % CI ${fmt(bs[100])} .. ${fmt(bs[3900])})`);
    }
  }
  if (FINAL) {
    const head = 'pulse,condition,model,false_alarms_per_h,time_in_false_alarm,false_alarms,calm_hours,drowsy_recall,drowsy_found,drowsy_total,drowsy_ci_low,drowsy_ci_high,drowsy_delay_s,eyes_closed_recall,eyes_closed_found,eyes_closed_total,eyes_closed_ci_low,eyes_closed_ci_high,eyes_closed_delay_s';
    writeFileSync(new URL('../docs/degradation-results.csv', import.meta.url), [head, ...rows.map(r => r.join(','))].join('\n') + '\n');
    console.log('\nsaved docs/degradation-results.csv');
  }
}
