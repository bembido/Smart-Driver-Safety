// Unit tests of the analysis engine on synthetic landmarks.
// Run:  node tests/run-tests.mjs
// These tests check the algorithm logic. They do NOT replace tests on real people (see docs/TEST_REPORT.md).
import { Engine, CFG, ear, mar, headPose, EYE_R, EYE_L, rmssd, lightQuality, band } from '../js/engine.js';
import { TestRun, PROTOCOL, confusion, aggregate } from '../js/testmode.js';
import { RoadMap, segments } from '../js/roadmap.js';
import { distance, timeToLimit, alarmA, alarmB, alarmAB, cases } from '../js/threshold.js';
import { buildProfile, BaselineTrial, ClosureDetector, scoreAlarms, eyesVisible, profileFits } from '../js/profile.js';
import { pickPhone, classify, PhoneTracker, PHONE_ACTIONS, phoneOk } from '../js/phone.js';
import { parseHrCsv, compareHr, alignHr } from '../js/watch.js';
import { MinuteLog, features, dataset, evaluate, forecast, trainForest, forestPredict } from '../js/forecast.js';
import { VoiceQueue } from '../js/voice.js';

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
  sim(e, 301000, () => face(), { fn: t => ({ hr: { value: 80, source: 'ble', t: Math.floor(t / 1000) * 1000 } }) });
  const r = sim(e, 61000, () => face(), { fn: t => ({ hr: { value: 68, source: 'ble', t: Math.floor(t / 1000) * 1000 } }) });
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
test('light quality factor', () => {
  near(lightQuality(10), 0.5, 1e-9); near(lightQuality(35), 0.75, 1e-9); near(lightQuality(200), 1, 1e-9); near(lightQuality(250), 0.8, 1e-9); near(lightQuality(null), 1, 1e-9);
});

// ---- adaptive trust: camera quality must not cancel out ----
const drowsyFace = k => face({ e: (k % 4000) < 1000 ? 0.06 : 0.30 });
// calls finish() directly: 2 yawns + long blinks = moderate evidence
const direct = (e, camQ, o = {}) => e.finish({ t: 1000, dt: 0, face: true, events: [], perclos: 0.15, perclosCoverage: 20000, closedFor: 0,
  longBlinks: 2, yawns: 2, headFor: 0, nods: 0, hrDrop: null, camQ, speed: null, limit: 0, faceLostFor: 0, mouthOpen: false, ...o }, true, []);
test('without pulse the camera quality still changes the score (it used to cancel out)', () => {
  const s = [1, 0.8, 0.6].map(q => direct(new Engine(), q).fatigue);
  ok(s[0] > s[1] && s[1] > s[2], 'score must fall with quality: ' + s); near(s[2] / s[0], 0.6, 0.03, 'unconfirmed evidence is scaled by quality');
});
test('good camera: missing pulse does not change the denominator logic', () => {
  near(direct(new Engine(), 1).fatigue, 100 * (35 * 0.5 + 15 * 0.5 + 20 * 2 / 3) / 90, 1);
});
test('poor camera: short weak evidence gives no alarm, the same evidence on a good camera does', () => {
  ok(direct(new Engine(), 1).level === 'yellow'); ok(direct(new Engine(), 0.6).level === 'green');
});
test('poor camera, no pulse: lasting drowsiness is still detected', () => {
  const e = calibrated(); const r = sim(e, 40000, drowsyFace, { light: 25 });
  ok(r.st.comp.hr.q === 0); ok(r.st.level !== 'green', 'level ' + r.st.level);
  const g = calibrated(); const rg = sim(g, 40000, drowsyFace, { light: 120 });
  ok(r.st.fatigue < rg.st.fatigue, 'quality is still visible in the confirmed score');
});
test('very dark + lost frames (score hidden): confirmed drowsiness still warns', () => {
  const e = calibrated(); let n = 0; const r = sim(e, 40000, k => (++n % 20 === 0 ? null : drowsyFace(k)), { light: 10 });
  ok(r.st.unknown, 'score is hidden'); ok(r.st.level === 'yellow', 'level ' + r.st.level);
});
test('very dark + lost frames: an alert driver gets no alarm', () => {
  const e = calibrated(); let n = 0; const r = sim(e, 60000, k => (++n % 20 === 0 ? null : face({ e: (k % 4000) < 150 ? 0.08 : 0.30 })), { light: 10 });
  ok(r.all.every(s => s.level === 'green'));
});
test('single lost frames do not reset the microsleep timer', () => {
  const e = calibrated(); sim(e, 3000, () => face()); let n = 0;
  const r = sim(e, 2000, () => (++n % 10 === 0 ? null : face({ e: 0.06 })));
  ok(r.events.some(x => x.type === 'microsleep')); ok(r.st.level === 'red', r.st.level);
});
test('eyes are "unknown" again when the face is gone longer than a short gap', () => {
  const e = calibrated(); sim(e, 1000, () => face({ e: 0.06 }));
  const r = sim(e, 1000, () => null); ok(!r.st.eyeClosed); ok(!r.events.some(x => x.type === 'microsleep'));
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
  const run = src => { const e = calibrated(); const fn = t => ({ hr: { value: t < 310000 ? 80 : 60, source: src, t } });
    sim(e, 372000, () => face(), { fn }); return e; };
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

// ==== v2.2: eight features of the Kazakh guide ====
async function testA(name, fn) {
  try { await fn(); pass++; results.push('PASS  ' + name); }
  catch (e) { fail++; results.push('FAIL  ' + name + '\n      ' + e.message); }
}
// ---- fatigue map
const drive = (ms, kmh, f = {}) => {               // 1 state per 100 ms
  const m = new RoadMap(); let t = 0;
  for (; t <= ms; t += 100) m.push({ phase: 'run', face: true, unknown: false, camQ: 1, risk: 20, speed: kmh, ...(typeof f === 'function' ? f(t) : f) }, t, 0);
  return m;
};
test('map: 10 s ticks, 60 km/h for 3 min = three 1 km segments', () => {
  const m = drive(180000, 60); ok(m.ticks.length === 18, 'ticks ' + m.ticks.length); near(m.km, 3, 0.01);
  const s = segments(m.ticks); ok(s.length === 3 && s.every(x => x.ticks.length === 6 && x.state === 'green' && x.avg === 20), JSON.stringify(s));
});
test('map: mean, maximum and danger marks per segment', () => {
  const m = drive(120000, 60, t => ({ risk: t < 60000 ? 10 : t < 90000 ? 50 : 90 }));
  const s = segments(m.ticks, [{ key: 'ev_microsleep', km: 1.6 }]);
  ok(s[1].avg === 70 && s[1].max === 90 && s[1].state === 'red' && s[1].events.length === 1 && !s[0].events.length, JSON.stringify(s[1]));
});
test('map: covered camera on lap 2 makes only that part grey', () => {
  const m = drive(240000, 60, t => t > 121000 && t < 179000 ? { face: false, unknown: true, camQ: 0 } : {});
  const s = segments(m.ticks, [], 2); ok(s.length === 4, 'segments ' + s.length);
  ok(s.map(x => x.lap + x.state).join() === '0green,0green,1nodata,1green', s.map(x => x.lap + x.state).join()); ok(s[2].avg === null);
});
test('map: no speed -> no position is invented', () => { const m = drive(30000, null); ok(m.ticks.every(x => x[1] === null)); ok(segments(m.ticks).length === 0); });

// ---- speed-dependent threshold
test('distance table of the guide: 12.5 / 25 / 37.5 / 50 m and 3 / 1.5 / 1 / 0.75 s', () => {
  [[30, 12.5, 3], [60, 25, 1.5], [90, 37.5, 1], [120, 50, 0.75]].forEach(([v, d, s]) => { near(distance(v, 1.5), d, 1e-9); near(timeToLimit(v), s, 1e-9); });
});
test('16 cases: models A, B and "whichever is first"', () => {
  const c = cases(); ok(c.length === 16);
  ok(alarmA(1.5) === null && alarmA(2) === 1.5, 'A: longer than 1.5 s');
  ok(alarmB(30, 2) === null, 'B is late at 30 km/h'); near(alarmB(90, 1), 1, 1e-9); near(alarmB(120, 1), 0.75, 1e-9);
  near(alarmAB(30, 2), 1.5, 1e-9); near(alarmAB(120, 2), 0.75, 1e-9); near(alarmAB(null, 2), 1.5, 1e-9);
  ok(alarmB(0, 2) === null && alarmB(null, 2) === null, 'needs v > 0');
});
const closeAt = (speed, distLimit) => {
  const e = calibrated(); sim(e, 1000, () => face());
  const r = sim(e, 2500, () => face({ e: 0.05 }), { distLimit, speed: speed == null ? null : { value: speed, source: 'test', t: 0 } });
  return r.all.findIndex(s => s.level === 'red') * DT / 1000;
};
test('engine distance rule: red after 1.0 s at 90 km/h, 1.5 s at 30 km/h or without speed', () => {
  near(closeAt(90, 25), 1.0, 0.05); near(closeAt(30, 25), 1.5, 0.05); near(closeAt(null, 25), 1.5, 0.05);
  near(closeAt(90, 0), 1.5, 0.05, 'rule switched off'); near(closeAt(250, 25), 0.5, 0.05, 'not faster than a blink');
});

// ---- personal profile, labelled trials, visibility
test('profile = median of trials; EAR 0.18 of 0.30 is 60 %', () => {
  const p = buildProfile([{ ear: 0.30, pitch: 0.5, blinkMs: 150 }, { ear: 0.28, pitch: 0.52, blinkMs: null }, { ear: 0.34, pitch: 0.51, blinkMs: 250 }]);
  ok(p.ear === 0.30 && p.pitch === 0.51 && p.blinkMs === 200 && p.n === 3); near(0.18 / p.ear, 0.6, 1e-9);
  ok(profileFits(p, 0.25) && !profileFits(p, 0.1));
});
test('baseline trial measures EAR and blink duration on engine states', () => {
  const e = calibrated(), b = new BaselineTrial();
  sim(e, 20000, t => face({ e: t % 4000 < 200 ? 0.05 : 0.30 })).all.forEach(s => b.push(s, e.base));
  const r = b.result(); near(r.ear, 0.30, 0.01); ok(r.blinks >= 4, 'blinks ' + r.blinks); near(r.blinkMs, 200, 40);
  ok(new BaselineTrial().result() === null);
});
test('shared vs personal threshold on narrow eyes: false alarms and misses', () => {
  const fixed = new ClosureDetector(0.20), own = new ClosureDetector(0.19 * 0.7);     // open eyes of this person: 0.19
  for (let t = 0; t < 60000; t += 33) { const x = t > 30000 && t < 32500 ? 0.04 : t % 10000 < 200 ? 0.25 : 0.19; fixed.push(t, x); own.push(t, x); }
  const marks = [[30000, 32500]], f = scoreAlarms(fixed.iv, marks, 60000), o = scoreAlarms(own.iv, marks, 60000);
  ok(f.falseN >= 4 && o.falseN === 0 && o.missed === 0, JSON.stringify([f, o])); near(f.falsePer10, f.falseN * 10, 1e-9);
  ok(scoreAlarms([], marks, 60000).missed === 1);
});
test('eye visibility needs a face, enough pixels and contrast', () => { ok(eyesVisible(face(), 20) && !eyesVisible(face(), 2) && !eyesVisible(null, 20)); });

// ---- phone
const F = { x: 200, y: 100, w: 100, h: 140 }, PB = (x, y) => ({ label: 'cell phone', score: 0.6, x, y, w: 30, h: 60 }), HAND = (x, y) => Array.from({ length: 21 }, (_, i) => ({ x: x + i % 5, y: y + i }));
test('phone: holder, hand, ear, notebook', () => {
  ok(classify({ phone: PB(400, 250), hands: [], face: F }).state === 'seen', 'holder');
  ok(classify({ phone: PB(400, 250), hands: [HAND(50, 300)], face: F }).state === 'seen', 'hand far away');
  ok(classify({ phone: PB(230, 260), hands: [HAND(240, 300)], face: F }).state === 'hand');
  ok(classify({ phone: PB(300, 140), hands: [HAND(310, 170)], face: F }).state === 'ear');
  ok(classify({ phone: null, hands: [HAND(310, 160)], face: F, phoneRecent: true }).state === 'ear', 'hand hides the phone');
  ok(classify({ phone: null, hands: [HAND(310, 160)], face: F }).state === 'none', 'scratching an ear');
  ok(pickPhone([PB(0, 0), { ...PB(0, 0), label: 'book', score: 0.8 }]) === null); ok(pickPhone([PB(0, 0)]));
});
test('phone use needs 1.5 s and survives one missed detection', () => {
  const k = new PhoneTracker(), use = { phone: PB(230, 260), hands: [HAND(240, 300)], face: F }, no = { phone: null, hands: [], face: F };
  ok(!k.observe(0, use).use); ok(!k.observe(800, no).use); ok(k.observe(1600, use).use); ok(!k.observe(3000, no).use);
});
test('phone use -> yellow in the engine; attention is separate', () => {
  const e = calibrated(); ok(sim(e, 200, () => face(), { phone: true }).st.alert === 'o_phone'); ok(e.level === 'yellow');
  const d = calibrated(), st = sim(d, 2600, () => face({ pitch: 0.2 })).st; ok(PhoneTracker.attention(st) && !st.phoneUse);
  const A = Object.fromEntries(PHONE_ACTIONS.map(a => [a.key, a]));
  ok(phoneOk(A.down, { phone: false, attention: true }) && !phoneOk(A.down, { phone: false, attention: false }) && !phoneOk(A.notebook, { phone: true }) && phoneOk(A.ear, { phone: true }));
});

// ---- watch
test('watch CSV: ISO, date + time and epoch columns', () => {
  ok(parseHrCsv('timestamp,heart_rate\n2026-12-23T10:00:00Z,75\n2026-12-23T10:00:01Z,76\nbad,1').length === 2);
  const b = parseHrCsv('Дата;Время;Пульс\n2026-12-23;10:00:00;75\n2026-12-23;10:00:05;74'); ok(b.length === 2 && b[1].t - b[0].t === 5000);
  ok(parseHrCsv('time,bpm\n1766484000,70')[0].t === 1766484000000); ok(parseHrCsv('a,b\n1,2').length === 0);
});
test('watch: 75 -> 69 bpm = -8 %, nearest value within 10 s', () => {
  const rows = Array.from({ length: 600 }, (_, i) => ({ t: i * 1000, v: i < 480 ? 75 : 69 }));
  const c = compareHr(rows); ok(c.base === 75 && c.last === 69); near(c.change, -0.08, 1e-9); ok(compareHr(rows.slice(0, 200)) === null);
  ok(alignHr([{ t: 5000, v: 70 }], 0, [0, 6, 16]).join() === '70,70,');
});

// ---- forecast
test('minute rows: PERCLOS, blinks, trip time', () => {
  const l = new MinuteLog(); for (let t = 0; t <= 60000; t += 100) l.push({ phase: 'run', face: true, risk: 40, eyeClosed: t % 1000 < 100, events: t % 10000 === 0 ? [{ type: 'blink', dur: 200 }] : [] }, t);
  const r = l.rows[0]; ok(l.rows.length === 1 && r[1] === 40 && r[3] === 7 && r[4] === 200 && r[11] === 1, r.join()); near(r[5], 10, 0.5);
});
const rec = (participant, n, f) => ({ participant, minutes: Array.from({ length: n }, (_, i) => [i, f(i), 100, 15, 200, 5, 0, 0, 0, 0, null, i + 1]) });
test('forecast: waits for 5 minutes, then follows the trend, ignores the future', () => {
  const r = rec('P01', 40, i => 10 + i).minutes; ok(forecast(r.slice(0, 3)).need === 2);
  const f = forecast(r.slice(0, 20)); ok(f.now === 29 && f.out.map(x => x.v).join() === '34,39,44', JSON.stringify(f));
  const x = features(r, 19).join(); r[25][1] = 99; ok(features(r, 19).join() === x, 'future data leaked');
});
test('forest learns a step that a line cannot', () => {
  const d = Array.from({ length: 300 }, (_, i) => ({ x: [i % 10, i % 7], y: i % 10 < 5 ? 20 : 80 })), rf = trainForest(d);
  near(forestPredict(rf, [2, 3]), 20, 5); near(forestPredict(rf, [8, 3]), 80, 5);
});
await testA('evaluation: participants never mixed, refuses with one participant, persistence wins on flat data', async () => {
  const one = await evaluate([rec('P01', 40, i => i)]); ok(!one.ok && one.people === 1);
  ok(!(await evaluate([rec('P01', 40, i => i), rec('P02', 20, i => i)])).ok, 'short recording not used');
  const e = await evaluate(['P01', 'P02', 'P03'].map((p, k) => rec(p, 45, () => 30 + k)));
  ok(e.ok && e.res.length === 3 && e.res.every(r => r.best === 'persist' && r.mae.persist === 0), JSON.stringify(e.res));
  const up = await evaluate(['P01', 'P02', 'P03'].map((p, k) => rec(p, 60, i => i + k * 3)));
  ok(up.res.every(r => r.mae.persist > r.mae.trend) && up.res[0].n > 0); near(up.res[1].mae.persist, 10, 1e-6);
});
test('dataset pairs a minute with the score h minutes later', () => { const d = dataset([rec('P01', 20, i => i)], 5); ok(d.every(r => r.y - r.p0 === 5) && d.length === 11, 'n ' + d.length); });

// ---- voice
test('urgent voice message interrupts and goes first; stale ones are dropped', () => {
  const log = []; let done; const q = new VoiceQueue((k, d) => { log.push(k); done = d; }, () => log.push('cut'));
  q.request('v_face', 0); q.request('v_fatigue', 10); q.request('v_eyes', 20); ok(log.join() === 'v_face,cut,v_eyes', log.join());
  const old = done; old(); ok(log[3] === 'v_fatigue'); old(); ok(log.length === 4, 'late callback ignored');
  q.request('v_eyes', 1000); ok(log.length === 4, 'repeat too soon'); q.request('v_eyes', 9000); ok(log[5] === 'v_eyes');
});

console.log(results.join('\n'));
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
