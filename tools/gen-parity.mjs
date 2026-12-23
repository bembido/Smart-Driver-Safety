// Reference values for the Dart engine: the same synthetic drive is run through the web engine.
// Run after changing js/engine.js, js/testmode.js or js/forecast.js: node tools/gen-parity.mjs
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Engine } from '../js/engine.js';
import { TestRun } from '../js/testmode.js';
import { trainForest, forestPredict, trainLogit } from '../js/forecast.js';
let seed = 11; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
// a frame is [t, ear | null, mar, pitch, yaw, roll, light, hr, speed, limit, distLimit, phone]; the face is rebuilt on both sides
export function face(e, m, pitch, yaw, roll) {
  const p = Array.from({ length: 478 }, () => ({ x: 0, y: 0 })), h = e * 40;
  for (const [i, x0] of [[[33, 160, 158, 133, 153, 144], 100], [[362, 385, 387, 263, 373, 380], 180]]) {
    p[i[0]] = { x: x0, y: 100 }; p[i[3]] = { x: x0 + 40, y: 100 }; p[i[1]] = { x: x0 + 13, y: 100 - h / 2 }; p[i[5]] = { x: x0 + 13, y: 100 + h / 2 };
    p[i[2]] = { x: x0 + 27, y: 100 - h / 2 }; p[i[4]] = { x: x0 + 27, y: 100 + h / 2 };
  }
  p[78] = { x: 130, y: 200 }; p[308] = { x: 190, y: 200 }; p[13] = { x: 160, y: 200 - m * 30 }; p[14] = { x: 160, y: 200 + m * 30 };
  p[10] = { x: 160, y: 40 }; p[152] = { x: 160, y: 260 }; p[1] = { x: 160 + yaw * 160, y: 160 + pitch * 220 }; p[234] = { x: 80, y: 150 }; p[454] = { x: 240, y: 150 };
  const a = roll * Math.PI / 180;
  return p.map(q => { const dx = q.x - 160, dy = q.y - 150; return { x: 160 + dx * Math.cos(a) - dy * Math.sin(a), y: 150 + dx * Math.sin(a) + dy * Math.cos(a) }; });
}
const frames = [], out = [], eng = new Engine(), run = new TestRun(); let t = 1000, ep = null;
while (t < 520000) {
  if (!ep || t > ep.end) {                 // random episodes: calm, closed eyes, yawn, nod, turned, tilted, no face, dropped frames, dark
    const k = t < 9000 ? 0 : Math.floor(rnd() * 10); ep = { k, end: t + 400 + rnd() * (k < 2 ? 9000 : 4500) };
  }
  const k = ep.k, blink = t % 3700 < 170;
  frames.push([+t.toFixed(2), k === 6 || (k === 7 && rnd() < .5) ? null : +(k === 1 || blink ? .05 : k === 8 ? .19 : .3).toFixed(3), k === 2 ? .95 : k === 3 ? .4 : .1,
    k === 4 ? .15 : 0, k === 5 ? .2 : 0, k === 9 ? 28 : 0, k === 7 ? 30 : 120, t < 330000 ? 78 : 66, t > 200000 ? 95 : null, t > 400000 ? 80 : 0, t > 300000 ? 25 : 0, t > 480000 && k === 3 ? 1 : 0]);
  t += 30 + rnd() * 20;
}
for (const f of frames) {
  const lm = f[1] == null ? null : face(f[1], f[2], f[3], f[4], f[5]);
  const s = eng.update({ t: f[0], lm, light: f[6], hr: { value: f[7], source: 'ble', t: Math.floor(f[0] / 1000) * 1000 }, speed: f[8] == null ? null : { value: f[8], source: 'test', t: 0 }, limit: f[9], distLimit: f[10], phone: !!f[11] });
  run.step(s);
  out.push([s.risk, s.fatigue, s.scoreA, s.scoreB, s.level, s.alert, s.dataQuality ?? -1, s.unknown ? 1 : 0, s.events.filter(e => e.type !== 'faceBack').map(e => e.type).join('+'), s.reasons.map(r => r.key + r.pts).join('+')]);
}
// forest + logistic regression on fixed data
const data = Array.from({ length: 200 }, (_, i) => { const x = [i % 13, (i * 7) % 11, i % 5 / 3]; return { x, y: Math.min(100, x[0] * 6 + x[1] * 2 + (x[2] > 1 ? 15 : 0)) }; });
const rf = trainForest(data), lg = trainLogit(data), pr = data.slice(0, 40).map(d => [d.x, forestPredict(rf, d.x), lg(d.x)]);
const metrics = run.metrics();
writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'mobile', 'test', 'parity.json'), JSON.stringify({ frames, out, metrics, data, pr }));
const n = {}; out.forEach(o => { n[o[5]] = (n[o[5]] || 0) + 1; }); console.log(frames.length, n);
