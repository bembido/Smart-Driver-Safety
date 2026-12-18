// Unit tests of the analysis engine on synthetic landmarks.
// Run:  node tests/run-tests.mjs
// These tests check the algorithm logic. They do NOT replace tests on real people (see docs/TEST_REPORT.md).
import { Engine, CFG, ear, mar, headPose, EYE_R, EYE_L, rmssd, lightQuality, band, noiseSd } from '../js/engine.js';
import { Engine as OldEngine } from '../js/engine-v212.js';
import { Comparison, MODELS, wilson } from '../js/compare.js';
import { TestRun, PROTOCOL, confusion, aggregate } from '../js/testmode.js';

let pass = 0, fail = 0;
const results = [];
function test(name, fn) {
  try { fn(); pass++; results.push('PASS  ' + name); }
  catch (e) { fail++; results.push('FAIL  ' + name + '\n      ' + e.message); }
}
const ok = (c, m) => { if (!c) throw new Error(m || 'assertion failed'); };
const near = (a, b, eps, m) => ok(Math.abs(a - b) <= eps, (m || '') + ` expected ${b}±${eps}, got ${a}`);

// ---- synthetic face (pixels) ----
function face({ e = 0.30, m = 0.10, pitch = 0, yaw = 0, roll = 0 } = {}) {
  const p = Array.from({ length: 478 }, () => ({ x: 0, y: 0 }));
  const eye = (idx, x0) => {
    const h = e * 40;                            // eyelid gap h -> EAR = 2h/(2*40) = e
    p[idx[0]] = { x: x0, y: 100 }; p[idx[3]] = { x: x0 + 40, y: 100 };
    p[idx[1]] = { x: x0 + 13, y: 100 - h / 2 }; p[idx[5]] = { x: x0 + 13, y: 100 + h / 2 };
    p[idx[2]] = { x: x0 + 27, y: 100 - h / 2 }; p[idx[4]] = { x: x0 + 27, y: 100 + h / 2 };
  };
  eye(EYE_R, 100); eye(EYE_L, 180);
  p[78] = { x: 130, y: 200 }; p[308] = { x: 190, y: 200 };
  p[13] = { x: 160, y: 200 - m * 30 }; p[14] = { x: 160, y: 200 + m * 30 };
  p[10] = { x: 160, y: 40 }; p[152] = { x: 160, y: 260 };
  p[1] = { x: 160 + yaw * 160, y: 160 + pitch * 220 };
  p[234] = { x: 80, y: 150 }; p[454] = { x: 240, y: 150 };
  if (roll) {                                    // rotate the whole face around (160,150)
    const a = roll * Math.PI / 180, cx = 160, cy = 150;
    for (const q of p) { const dx = q.x - cx, dy = q.y - cy; q.x = cx + dx * Math.cos(a) - dy * Math.sin(a); q.y = cy + dx * Math.sin(a) + dy * Math.cos(a); }
  }
  return p;
}
const FPS = 30, DT = 1000 / FPS;
function sim(eng, ms, f, extra = {}) {   // f: (localT) => landmarks|null
  let st, all = [];
  const t0 = eng._t ?? 0;
  for (let k = 0; k * DT < ms; k++) {
    const t = t0 + k * DT;
    st = eng.update({ t, lm: f(k * DT), limit: 0, ...extra, ...(typeof extra.fn === 'function' ? extra.fn(t) : {}) });
    all.push(st);
  }
  eng._t = t0 + Math.ceil(ms / DT) * DT;
  return { st, all, events: all.flatMap(s => s.events) };
}
function calibrated() { const e = new Engine(); sim(e, 6500, () => face()); return e; }

// ---- geometry ----
test('EAR of the synthetic eye = 0.30', () => { const p = face(); near(ear(p, EYE_R), 0.30, 1e-9); near(ear(p, EYE_L), 0.30, 1e-9); });
test('MAR = mouth height / width', () => near(mar(face({ m: 0.8 })), 0.8, 1e-9));
test('head pose: neutral, down, turned, roll', () => {
  const n = headPose(face()), d = headPose(face({ pitch: 0.15 })), y = headPose(face({ yaw: 0.2 })), r = headPose(face({ roll: 30 }));
  near(n.yaw, 0, 1e-9); ok(d.pitch - n.pitch > 0.1, 'pitch grows down'); near(y.yaw, 0.2, 1e-9); near(r.roll, 30, 1e-6);
});

// ---- calibration ----
test('calibration finishes after 6 s of visible face', () => {
  const e = new Engine(); const r = sim(e, 5900, () => face());
  ok(!e.calibrated, 'not yet'); ok(r.st.phase === 'calib');
  sim(e, 400, () => face()); ok(e.calibrated, 'calibrated'); near(e.base.ear, 0.30, 1e-9);
});
test('calibration does not count time without a face', () => {
  const e = new Engine(); sim(e, 10000, () => null); ok(!e.calibrated);
});
test('calibration with closed eyes is rejected and repeated', () => {
  const e = new Engine(); const r = sim(e, 7000, () => face({ e: 0.05 }));
  ok(!e.calibrated); ok(r.st.calibWarn === 'calibEyes');
});

// ---- eyes ----
test('open eyes for 60 s -> green, low risk', () => {
  const e = calibrated(); const r = sim(e, 60000, () => face());
  ok(r.st.level === 'green', r.st.level); ok(r.st.risk <= 30, 'risk ' + r.st.risk);
});
test('normal blinking (150 ms every 4 s) -> green, no false alarm', () => {
  const e = calibrated(); const r = sim(e, 60000, t => face({ e: (t % 4000) < 150 ? 0.08 : 0.30 }));
  ok(r.all.every(s => s.level === 'green'), 'never left green'); ok(r.st.blinkRate >= 13 && r.st.blinkRate <= 17, 'blink rate ' + r.st.blinkRate);
});
test('eyes closed 2 s -> microsleep, RED within 1.5 s', () => {
  const e = calibrated(); sim(e, 3000, () => face());
  const r = sim(e, 2000, () => face({ e: 0.06 }));
  const firstRed = r.all.findIndex(s => s.level === 'red');
  ok(firstRed >= 0, 'red reached'); near(firstRed * DT, 1500, 2 * DT, 'latency');
  ok(r.events.some(x => x.type === 'microsleep')); ok(r.st.alert === 'o_microsleep');
});
test('after eyes reopen the RED level is held for 3 s, then lowered', () => {
  const e = calibrated(); sim(e, 20000, () => face()); sim(e, 2000, () => face({ e: 0.06 }));
  const r = sim(e, 6000, () => face());
  ok(r.all[Math.round(2500 / DT)].level === 'red', 'still red at 2.5 s');
  ok(r.st.level !== 'red', 'lowered by 6 s');
});
test('PERCLOS = share of closed time over 60 s', () => {
  const e = calibrated(); const r = sim(e, 60000, t => face({ e: (t % 4000) < 1000 ? 0.06 : 0.30 }));
  near(r.st.perclos, 0.25, 0.02); ok(r.st.reasons.some(x => x.key === 'r_perclos'));
  ok(r.st.level !== 'green', 'drowsy pattern raises the level');
});

// ---- yawn ----
test('one long wide mouth opening = exactly one yawn', () => {
  const e = calibrated(); const r = sim(e, 3000, () => face({ m: 0.8 }));
  ok(r.events.filter(x => x.type === 'yawn').length === 1);
});
test('talking (mouth 0.1-0.45) is not a yawn', () => {
  const e = calibrated(); const r = sim(e, 20000, t => face({ m: 0.1 + 0.35 * Math.abs(Math.sin(t / 120)) }));
  ok(!r.events.some(x => x.type === 'yawn'));
});
test('3 yawns in 5 min -> yawn component full, reason shown', () => {
  const e = calibrated();
  for (let i = 0; i < 3; i++) { sim(e, 3000, () => face({ m: 0.8 })); sim(e, 5000, () => face()); }
  const r = sim(e, 100, () => face()); ok(r.st.yawns === 3); near(r.st.comp.yawn.x, 1, 1e-9);
  ok(r.st.reasons.some(x => x.key === 'r_yawn'));
});
test('eyes squeezed during a yawn are not a microsleep', () => {
  const e = calibrated(); const r = sim(e, 3000, () => face({ m: 0.9, e: 0.06 }));
  ok(!r.events.some(x => x.type === 'microsleep'));
});

// ---- head ----
test('head down 6 s -> state down, head reason', () => {
  const e = calibrated(); const r = sim(e, 6000, () => face({ pitch: 0.15 }));
  ok(r.st.head === 'down'); ok(r.st.reasons.some(x => x.key === 'r_head'));
});
test('head turned / tilted are detected', () => {
  const e = calibrated();
  ok(sim(e, 500, () => face({ yaw: 0.25 })).st.head === 'turned');
  ok(sim(e, 500, () => face({ roll: 30 })).st.head === 'tilted');
  ok(sim(e, 500, () => face()).st.head === 'normal');
});
test('a short head drop and return = nod', () => {
  const e = calibrated(); sim(e, 1000, () => face({ pitch: 0.15 }));
  const r = sim(e, 500, () => face()); ok(r.events.some(x => x.type === 'nod')); ok(r.st.nods === 1);
});

// ---- face lost ----
test('face lost 3 s -> yellow, 7 s -> red', () => {
  const e = calibrated(); sim(e, 2000, () => face());
  const r = sim(e, 7000, () => null);
  ok(r.all[Math.round(3000 / DT)].level === 'yellow', 'yellow at 3 s'); ok(r.st.level === 'red'); ok(r.st.alert === 'o_faceLostLong');
});
test('face lost right after head drop -> red already at 2.5 s', () => {
  const e = calibrated(); sim(e, 1000, () => face({ pitch: 0.15 }));
  const r = sim(e, 2700, () => null); ok(r.st.level === 'red');
});

// ---- heart rate ----
test('stale watch value is not used', () => {
  const e = calibrated(); const r = sim(e, 100, () => face(), { hr: { value: 70, source: 'ble', t: -20000 } });
  ok(r.st.hr === null);
});
test('heart rate drop 15 % after baseline -> HR component full', () => {
  const e = calibrated();
  sim(e, 61000, () => face(), { fn: t => ({ hr: { value: 80, source: 'ble', t: Math.floor(t / 1000) * 1000 } }) });
  const r = sim(e, 2000, () => face(), { fn: t => ({ hr: { value: 68, source: 'ble', t: Math.floor(t / 1000) * 1000 } }) });
  near(r.st.hrBase, 80, 1e-9); near(r.st.comp.hr.x, 1, 1e-9); ok(r.st.reasons.some(x => x.key === 'r_hr'));
});
test('missing heart rate does not make the score look safer or worse', () => {
  const a = calibrated(), b = calibrated();
  const f = t => face({ e: (t % 4000) < 1000 ? 0.06 : 0.30 });
  const ra = sim(a, 30000, f);
  const rb = sim(b, 30000, f, { fn: t => ({ hr: { value: 75, source: 'ble', t } }) });
  near(ra.st.fatigue, rb.st.fatigue, 1, 'quality-weighted score'); ok(ra.st.comp.hr.q === 0);
});

// ---- speed ----
test('overspeed -> at least yellow + reason, test speed is accepted', () => {
  const e = calibrated(); const r = sim(e, 500, () => face(), { speed: { value: 110, source: 'test', t: 0 }, limit: 90 });
  ok(r.st.level !== 'green'); ok(r.st.overspeed); ok(r.st.reasons.some(x => x.key === 'r_overspeed'));
});
test('old GPS speed is shown as no data, never guessed', () => {
  const e = calibrated(); const r = sim(e, 100, () => face(), { speed: { value: 100, source: 'gps', t: -10000 }, limit: 60 });
  ok(r.st.speed === null); ok(!r.st.overspeed);
});
test('the same fatigue gives a higher risk at high speed', () => {
  const f = t => face({ e: (t % 4000) < 900 ? 0.06 : 0.30 });
  const a = calibrated(), b = calibrated();
  const ra = sim(a, 40000, f, { speed: { value: 30, source: 'test', t: 0 } });
  const rb = sim(b, 40000, f, { speed: { value: 120, source: 'test', t: 0 } });
  ok(rb.st.risk > ra.st.risk, `${rb.st.risk} > ${ra.st.risk}`); ok(rb.st.fatigue === ra.st.fatigue, 'fatigue itself unchanged');
});

// ---- score properties ----
test('scores always stay within 0..100', () => {
  const e = calibrated();
  const r = sim(e, 30000, t => (t % 7000) < 1500 ? null : face({ e: 0.05, m: 1.2, pitch: 0.3 }), { speed: { value: 250, source: 'test', t: 0 }, limit: 60, hr: { value: 40, source: 'manual', t: 0 } });
  ok(r.all.every(s => s.risk >= 0 && s.risk <= 100 && s.fatigue >= 0 && s.fatigue <= 100 && s.scoreA <= 100 && s.scoreB <= 100));
});
test('deterministic: same input -> same output', () => {
  const run = () => { const e = calibrated(); return sim(e, 20000, t => face({ e: (t % 3000) < 700 ? 0.07 : 0.3 })).all.map(s => s.risk).join(); };
  ok(run() === run());
});
test('risk bands: 0-30 green, 31-60 yellow, 61-100 red', () => {
  ok(CFG.levelYellow === 31 && CFG.levelRed === 61);
});

// ---- test mode metrics ----
test('confusion matrix formulas', () => {
  const m = confusion(8, 2, 2, 88); near(m.acc, 0.96, 1e-9); near(m.prec, 0.8, 1e-9); near(m.rec, 0.8, 1e-9); near(m.fpr, 2 / 90, 1e-9);
});
test('simulated person following the whole protocol -> metrics are computed', () => {
  const e = calibrated(), run = new TestRun(PROTOCOL);
  const starts = run.starts;
  const actor = rt => {
    const i = starts.findIndex((s, k) => rt >= s && rt < s + PROTOCOL[k].ms); const g = PROTOCOL[i] || PROTOCOL[0]; const st = rt - starts[Math.max(i, 0)];
    const move = st > 400;                         // the person reacts after 0.4 s
    if (g.key === 't_close' && move) return face({ e: 0.06 });
    if (g.key === 't_yawn' && move && st < 3500) return face({ m: 0.9 });
    if (g.key === 't_talk') return face({ m: 0.1 + 0.3 * Math.abs(Math.sin(st / 130)) });
    if (g.key === 't_down' && move) return face({ pitch: 0.15 });
    if (g.key === 't_side' && move) return face({ yaw: 0.25 });
    return face({ e: (st % 4000) < 150 ? 0.08 : 0.30 });
  };
  let done = false, t = e._t;
  while (!done) { const st = e.update({ t, lm: actor(run.t0 == null ? 0 : t - run.t0), limit: 0 }); done = run.step(st).done; t += DT; }
  const m = run.metrics();
  ok(m.eyes.acc > 0.95, 'eye acc ' + m.eyes.acc); ok(m.eyes.prec > 0.95, 'blinks are not false positives: prec ' + m.eyes.prec);
  ok(m.head.rec > 0.9, 'head recall ' + m.head.rec);
  ok(m.yawn.found === 1 && m.yawn.falsePos === 0); ok(m.falseAlarms === 0, 'false alarms ' + m.falseAlarms);
  ok(m.alarmLatencyMs > 1500 && m.alarmLatencyMs < 2200, 'latency ' + m.alarmLatencyMs);
  const ag = aggregate([{ metrics: m }, { metrics: m }]); ok(ag.eyes.n === 2 * m.eyes.n);
  ok(m.models && m.models.A && m.models.B && m.models.C, 'per-model metrics exist');
  for (const M of ['A', 'B', 'C']) ok(m.models[M].falseAlarms === 0, `model ${M}: no false alarms while alert, got ${m.models[M].falseAlarms}`);
  ok(m.models.A.latencyMs != null, 'model A (eyes only) reacts to closed eyes');
  ok(ag.models.C.runs === 2, 'aggregate per model');
  ok(m.models.C.n > 0 && m.models.C.fp === 0, 'model C: no alert frames while the actor is alert');
  ok(m.validRate > 0.95, 'valid analysis time ' + m.validRate); ok(m.riskCalmStd != null && m.riskCalmMax < 31, 'risk stays low and stable while alert');
  results.push(`      sim: eye acc ${(m.eyes.acc * 100).toFixed(1)}%, head recall ${(m.head.rec * 100).toFixed(1)}%, latency ${Math.round(m.alarmLatencyMs)} ms`);
  results.push(`      models (score >= 31 after 'close eyes'): A ${Math.round(m.models.A.latencyMs)} ms, B ${Math.round(m.models.B.latencyMs)} ms, C ${Math.round(m.models.C.latencyMs)} ms`);
});

// ---- data quality (DriveGuard AI 2.0) ----
test('data quality: face visible + normal light = 100 % camera quality, no "unknown"', () => {
  const e = calibrated(); const { st } = sim(e, 11000, () => face(), { light: 120 });
  near(st.camQ, 1, 1e-9); ok(!st.unknown, 'known'); ok(st.dataQuality === 90, 'no watch -> 90 % of weighted evidence, got ' + st.dataQuality);
});
test('data quality: face lost -> score marked "not enough data", safety override still works', () => {
  const e = calibrated(); sim(e, 3000, () => face());
  const { st } = sim(e, 3500, () => null);
  ok(st.camQ < CFG.minQuality, 'camera quality drops ' + st.camQ); ok(st.unknown, 'unknown'); ok(st.level !== 'green', 'face lost still warns');
});
test('brightness -> quality factor', () => {
  const c = CFG, mid = (c.lightDark + c.lightOk) / 2;
  near(lightQuality(c.lightDark), 0.5, 1e-9); near(lightQuality(mid), 0.75, 1e-9); near(lightQuality(200), 1, 1e-9); near(lightQuality(250), 0.8, 1e-9); near(lightQuality(null), 1, 1e-9);
});
// The reviewer's remark on v2.1: without a pulse the camera quality cancelled out of the formula.
// Same eyes, 20 s good image, then 8 s with the given light; no pulse.
const tired = k => face({ e: (k % 3000) < 900 ? 0.06 : 0.30 });
const worse = (extra, ms = 8000) => { const e = calibrated(); sim(e, 20000, () => face(), { light: 120, sharp: 1 }); return { e, st: sim(e, ms, tired, { light: 120, sharp: 1, ...extra }).st }; };
test('no pulse: camera quality changes the score (v2.1 error is fixed)', () => {
  const good = worse({}).st, dark = worse({ light: 12 }).st, bad = worse({ light: 6 }).st;
  ok(good.fatigue - dark.fatigue >= 3 && dark.fatigue > bad.fatigue, `the worse the image, the less a new value is trusted: ${good.fatigue} > ${dark.fatigue} > ${bad.fatigue}`);
});
test('no pulse: the frozen v2.1 engine really had that error', () => {
  const run = light => { const e = new OldEngine(); sim(e, 6500, () => face()); sim(e, 20000, () => face(), { light: 120 }); return sim(e, 8000, tired, { light }).st; };
  const a = run(120), b = run(25); ok(b.camQ < 0.7 * a.camQ, 'quality is lower'); near(a.fatigue, b.fatigue, 1, 'score did not react');
});
test('poor image: the reliable value is kept, it is not the previous output (no quick drift)', () => {
  const s8 = worse({ light: 6 }, 8000).st, s11 = worse({ light: 6 }, 11000).st, good = worse({}, 11000).st;
  ok(s11.fatigue < 0.8 * good.fatigue, `still damped after 11 s: ${s8.fatigue}, ${s11.fatigue}, good image ${good.fatigue}`);
});
test('poor image: persistent signs still raise a warning', () => {
  const { e } = worse({ light: 12 }); const { all } = sim(e, 90000, tired, { light: 12, sharp: 1 }); ok(all.some(s => s.level !== 'green'), 'warning comes');
});
test('poor image: a reliable warning does not vanish because the image got worse', () => {
  const e = calibrated(); const a = sim(e, 40000, tired, { light: 120 }).st; const b = sim(e, 5000, tired, { light: 12 }).st;
  ok(a.level !== 'green' && b.level !== 'green', `${a.level} ${a.risk} -> ${b.level} ${b.risk}`);
});
test('poor image: each camera signal has its own quality', () => {
  const e = calibrated(); const { st } = sim(e, 3000, () => face({ yaw: 0.3 }), { light: 120 });
  ok(st.qEyes < 0.7 && st.qHead > 0.95, `turned head spoils the eyes (${st.qEyes}), not the head signal (${st.qHead})`);
  const b = calibrated(); b.base.sharp = 1; const s = sim(b, 1000, () => face(), { light: 120, sharp: 0.2 }).st; near(s.sharpQ, CFG.qFloor, 1e-9);
});
test('poor image: safety rules do not depend on quality', () => {
  const e = calibrated(); const { all } = sim(e, 2000, () => face({ e: 0.05 }), { light: 2 });
  ok(all[all.length - 1].unknown, 'no score is shown in the dark'); ok(all.some(s => s.alert === 'o_microsleep' && s.level === 'red'), 'closed eyes = red');
  const f = calibrated(); ok(sim(f, 6500, () => null, { light: 2 }).st.level === 'red', 'face lost = red');
});
test('lost frames do not interrupt "eyes closed", a longer loss does', () => {
  const e = calibrated(); let n = 0; const r = sim(e, 2000, () => (n++ % 3 === 2 ? null : face({ e: 0.05 })));
  ok(r.events.some(x => x.type === 'microsleep'), 'every third frame lost: still detected'); ok(!r.events.some(x => x.type === 'faceLost'), 'no "face lost" for single frames');
  ok(sim(e, 800, () => null).st.closedFor === 0, 'unknown after 0.8 s without a face');
});
test('landmark noise: measured and smoothed, blinks are not mistaken for noise', () => {
  let seed = 7, i = 0; const g = () => { seed = (seed * 16807) % 2147483647; return 0.1 * (seed / 2147483647 - 0.5); };   // uniform, sd 0.029 = ~10 % of EAR
  const a = calibrated(), q = sim(a, 5000, () => face({ e: 0.3 + g(i++) })).st; ok(q.jitterQ < 0.9, 'noise lowers eye quality ' + q.jitterQ);
  const b = calibrated(); near(sim(b, 5000, k => face({ e: k % 2000 < 150 ? 0.05 : 0.3 })).st.jitterQ, 1, 1e-9); near(noiseSd([1, 2, 3]), 0, 1e-9);
});
test('model comparison: old and new engines get the same frames and the same safety rules', () => {
  const c = new Comparison(); let lv; for (let t = 0; t < 12000; t += DT) lv = c.update({ t, lm: face({ e: t > 8000 ? 0.05 : 0.3 }), hr: null, limit: 0, light: 120 });
  ok(MODELS.every(m => lv[m] === 'red'), JSON.stringify(lv));
  const w = wilson(50, 100); near(w[0], 0.404, 0.001); near(w[1], 0.596, 0.001);
});
test('level and on-screen number agree at the band edges (30.6 -> 31 -> yellow)', () => {
  const e = new Engine(); e.base = { ear: .3, mar: .1, pitch: .5, yaw: 0, roll: 0 };
  const mk = headFor => e.finish({ t: 1000, face: true, events: [], perclos: 0, perclosCoverage: 20000, closedFor: 0, longBlinks: 0, yawns: 3,
    headFor, nods: 0, hrDrop: null, camQ: 1, speed: null, limit: 0, faceLostFor: 0, mouthOpen: false }, true, []);
  for (const hf of [2400, 2508, 2600]) { const r = mk(hf); ok(band(r.risk) === r.target, `risk ${r.risk} target ${r.target}`); }
});
test('model A uses a fixed EAR threshold (no personal calibration)', () => {
  const e = calibrated();                          // baseline EAR 0.30 -> personal threshold 0.21
  const { st } = sim(e, 12000, () => face({ e: 0.205 }));
  ok(st.eyeClosed, 'personal detector: 0.205 < 0.21 = closed'); ok(st.closedForA === 0, 'fixed detector: 0.205 >= 0.20 = open');
});
test('a pulse typed by hand counts with half weight', () => {
  const run = src => { const e = calibrated(); const fn = t => ({ hr: { value: t < 70000 ? 80 : 60, source: src, t } });
    sim(e, 80000, () => face(), { fn }); return e; };
  const ble = run('ble'), man = run('manual');
  ok(ble.update({ t: ble._t, lm: face(), limit: 0, hr: { value: 60, source: 'ble', t: ble._t } }).comp.hr.q === 1, 'watch q=1');
  ok(man.update({ t: man._t, lm: face(), limit: 0, hr: { value: 60, source: 'manual', t: man._t } }).comp.hr.q === CFG.manualHrQ, 'manual q=0.5');
});
test('HRV RMSSD formula and three-model risk bands', () => {
  ok(rmssd([800, 800]) === null, 'needs 3 intervals'); near(rmssd([800, 810, 800, 810]), 10, 1e-9);
  ok(band(30) === 'green' && band(31) === 'yellow' && band(61) === 'red');
});

test('negative control: a detector that sees nothing gets bad metrics', () => {
  const run = new TestRun(PROTOCOL); let done = false, t = 0;
  while (!done) { done = run.step({ t, face: true, eyeClosed: false, head: 'normal', level: 'green', events: [] }).done; t += DT; }
  const m = run.metrics();
  ok(m.eyes.rec === 0, 'eye recall 0'); ok(m.head.rec === 0, 'head recall 0'); ok(m.yawn.found === 0); ok(m.alarmLatencyMs === null, 'alarm missed');
});
test('negative control: long false eye closures while eyes are open are counted as errors', () => {
  const run = new TestRun(PROTOCOL); let done = false, t = 0;
  while (!done) { const rt = t; done = run.step({ t, face: true, eyeClosed: rt < 15000 && rt % 3000 < 1200, head: 'normal', level: 'green', events: [] }).done; t += DT; }
  ok(run.metrics().eyes.fp > 50, 'false positives counted');
});

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
