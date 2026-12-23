// Personal profile, labelled trials (shared vs personal threshold, camera vs camera + watch)
// and the eye-visibility test for day / night cameras. Pure logic (no DOM).
import { CFG, median, EYE_R, EYE_L } from './engine.js';

export const TRIAL_MS = 60000, OPEN_BLINK_MAX = 500;

// ---- 1. normal values of an alert participant
export class BaselineTrial {
  constructor() { this.ear = []; this.pitch = []; this.blink = []; }
  push(st, base) {
    if (st.phase !== 'run' || !st.face) return;
    if (!st.eyeClosed) { this.ear.push(st.ear); this.pitch.push(base.pitch + st.pitch); }
    for (const e of st.events) if (e.type === 'blink' && e.dur < OPEN_BLINK_MAX) this.blink.push(e.dur);
  }
  result() {
    if (this.ear.length < 100) return null;             // too little data to call it a normal value
    return { ear: median(this.ear), pitch: median(this.pitch), blinkMs: this.blink.length ? median(this.blink) : null, blinks: this.blink.length };
  }
}
export function buildProfile(trials) {                   // median over the trials of one participant
  if (!trials.length) return null;
  const b = trials.map(x => x.blinkMs).filter(x => x != null);
  return { n: trials.length, ear: median(trials.map(x => x.ear)), pitch: median(trials.map(x => x.pitch)), blinkMs: b.length ? median(b) : null };
}
// a profile measured by a very different camera must not replace the calibration
export const profileFits = (p, calibEar) => !!p && p.ear / calibEar > 0.6 && p.ear / calibEar < 1.6;

// ---- 2. "eyes closed longer than 1.5 s" with a given EAR threshold -> alarm intervals [from, to]
export class ClosureDetector {
  constructor(thr) { this.thr = thr; this.since = null; this.lostT = null; this.iv = []; this.on = false; }
  push(t, ear) {
    if (ear == null) {
      this.lostT ??= t;
      if (t - this.lostT >= CFG.shortGapMs) { this.since = null; this.on = false; }
      return;
    }
    this.lostT = null;
    if (ear < this.thr) {
      this.since ??= t;
      if (t - this.since >= CFG.microsleepMs) {
        if (!this.on) { this.on = true; this.iv.push([t, t]); }
        this.iv[this.iv.length - 1][1] = t;
      }
    } else { this.since = null; this.on = false; }
  }
}
// level of an engine -> alarm intervals (yellow or red)
export class LevelIntervals {
  constructor() { this.iv = []; this.on = false; }
  push(t, level) {
    if (level === 'green') { this.on = false; return; }
    if (!this.on) { this.on = true; this.iv.push([t, t]); }
    this.iv[this.iv.length - 1][1] = t;
  }
}
// marks = events labelled by an independent observer
export function scoreAlarms(iv, marks, durMs, tol = 2000) {
  const hit = (a, m) => a[0] <= m[1] + tol && a[1] >= m[0];
  const falseN = iv.filter(a => !marks.some(m => hit(a, m))).length;
  const missed = marks.filter(m => !iv.some(a => hit(a, m))).length;
  return { alarms: iv.length, falseN, falsePer10: durMs > 0 ? falseN * 600000 / durMs : null, missed, events: marks.length };
}

// ---- 3. are the eyes clearly visible in this frame?
export const EYE_MIN_PX = 16, EYE_MIN_CONTRAST = 8;
export function eyeBox(lm) {
  const p = [...EYE_R, ...EYE_L].map(i => lm[i]);
  const xs = p.map(q => q.x), ys = p.map(q => q.y), x = Math.min(...xs), y = Math.min(...ys);
  const w = Math.max(...xs) - x, h = Math.max(...ys) - y;
  return { x: x - w * 0.05, y: y - w * 0.08, w: w * 1.1, h: h + w * 0.16 };
}
export const eyeWidth = lm => Math.min(...[EYE_R, EYE_L].map(i => Math.hypot(lm[i[0]].x - lm[i[3]].x, lm[i[0]].y - lm[i[3]].y)));
export const stdOf = a => { const m = a.reduce((x, y) => x + y, 0) / a.length; return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / a.length); };
export const eyesVisible = (lm, contrast) => !!lm && eyeWidth(lm) >= EYE_MIN_PX && contrast >= EYE_MIN_CONTRAST;
