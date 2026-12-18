// Smart Driver Safety — AI Analysis Engine
// Pure logic: no DOM, no camera. Input = face landmarks + sensor values, output = state.
// Tested by tests/run-tests.mjs (node).

export const CFG = {
  // calibration
  calibMs: 6000,            // time with a visible face needed for the personal baseline
  minCalibFrames: 20,
  minBaseEar: 0.12,         // lower = eyes were not open during calibration
  // eyes
  eyeCloseRatio: 0.70,      // EAR < baseline*0.70  -> eye closed
  eyeOpenRatio: 0.80,       // EAR > baseline*0.80  -> eye open again (hysteresis)
  minBlinkMs: 60,
  longBlinkMs: 500,         // closures 0.5-1.5 s = long (slow) blinks
  microsleepMs: 1500,       // eyes closed this long -> RED at once
  perclosWinMs: 60000,
  perclosMinMs: 10000,      // PERCLOS used in the score only after 10 s of data
  // mouth
  yawnMarAbs: 0.55,
  yawnMarAboveBase: 0.30,
  yawnMinMs: 1200,
  yawnWinMs: 300000,
  // head (deviation from the personal baseline)
  pitchDown: 0.09,
  pitchUp: 0.12,
  yawDev: 0.14,
  rollDeg: 20,
  nodMinMs: 300,
  nodMaxMs: 2500,
  nodWinMs: 300000,
  // face lost
  faceLostWarnMs: 2500,
  faceLostDangerMs: 6000,
  // sensors
  hrStaleMs: 10000,         // watch value older than this = no data
  manualHrStaleMs: 180000,  // value typed by hand is valid 3 min
  hrBaselineMs: 60000,
  gpsStaleMs: 5000,
  // scoring
  weights: { perclos: 35, eyes: 15, yawn: 20, head: 20, hr: 10 },
  levelYellow: 31,          // 0-30 low, 31-60 moderate, 61-100 high
  levelRed: 61,
  speedFrom: 40, speedTo: 120, speedBoost: 0.5,   // fatigue x up to 1.5 at high speed
  overspeedPts: 30, overspeedFull: 0.25,          // 25 % over the limit = +30
  holdDownMs: 3000,         // a level is lowered only after 3 s of calm (fewer flickers)
  // data quality (DriveGuard AI 2.0: quality-weighted fusion, "unknown" instead of a guessed number)
  qualityWinMs: 5000,       // share of frames with a visible face over the last 5 s
  minQuality: 0.4,          // camera quality below this -> score is shown as "not enough data"
  lightDark: 5, lightOk: 25, lightBright: 235,    // mean frame brightness 0..255 (docs/TECHNICAL.md: below ~25 MediaPipe starts losing the face)
  // image quality -> signal quality. Every factor is 0.4..1 and the WORST one counts (they often share a cause)
  qFloor: 0.4,
  sharpBad: 0.2, sharpOk: 0.6,       // frame sharpness relative to the calibration frames
  eyePxBad: 9, eyePxOk: 13,          // eye width in pixels (measured: stable from ~13 px, the face is lost below ~11 px)
  turnOk: 0.14, turnBad: 0.35,       // head turned aside: eyes and mouth are seen at an angle
  jitterOk: 0.05, jitterBad: 0.20,   // frame-to-frame noise of EAR relative to the personal baseline
  jitterWin: 60,                     // frames used to measure that noise
  gapHoldMs: 500,                    // a shorter loss of the face does not interrupt "eyes closed" / "head down"
  // a signal with poor quality is replaced by its last reliable value (see finish())
  trustFull: 0.9,                    // quality from which a signal is used as it is
  refTauMs: 30000,                   // with poor data the reliable value follows the signal this slowly (divided by quality)
  manualHrQ: 0.5,           // a pulse typed by hand is not a measurement: half weight
  // model A of the research comparison: a classic camera-only detector WITHOUT personal calibration
  fixedEarClosed: 0.20,     // EAR < 0.20 = closed (common fixed threshold in the literature)
};

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
export const median = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

// MediaPipe Face Mesh indices
export const EYE_R = [33, 160, 158, 133, 153, 144];
export const EYE_L = [362, 385, 387, 263, 373, 380];

export function ear(p, i) {
  const w = dist(p[i[0]], p[i[3]]);
  return w > 0 ? (dist(p[i[1]], p[i[5]]) + dist(p[i[2]], p[i[4]])) / (2 * w) : 0;
}
export function mar(p) {
  const w = dist(p[78], p[308]);
  return w > 0 ? dist(p[13], p[14]) / w : 0;
}
// Head pose proxies from landmarks (relative to a personal baseline, so no camera model is needed)
export function headPose(p) {
  const fh = p[10], ch = p[152], ns = p[1];
  const faceH = ch.y - fh.y;
  const pitch = faceH !== 0 ? (ns.y - fh.y) / faceH : 0.5;          // grows when the head goes down
  const fw = p[454].x - p[234].x;
  const yaw = fw !== 0 ? (ns.x - p[234].x) / fw - 0.5 : 0;           // 0 = facing the camera
  const roll = Math.atan2(p[263].y - p[33].y, p[263].x - p[33].x) * 180 / Math.PI;
  return { pitch, yaw, roll };
}
const angDiff = d => ((d + 540) % 360) - 180;

// HRV: RMSSD (ms) of successive RR intervals. Shown for research only: HR/HRV alone do not prove fatigue.
export function rmssd(rr) {
  if (!rr || rr.length < 3) return null;
  let s = 0; for (let i = 1; i < rr.length; i++) s += (rr[i] - rr[i - 1]) ** 2;
  return Math.sqrt(s / (rr.length - 1));
}
// brightness -> quality factor 0.5..1 (dark or overexposed frames make landmarks less reliable)
export function lightQuality(light, c = CFG) {
  if (light == null || !isFinite(light)) return 1;
  if (light > c.lightBright) return 0.8;
  return 0.5 + 0.5 * clamp((light - c.lightDark) / (c.lightOk - c.lightDark));
}
// linear quality factor: x <= bad -> floor, x >= ok -> 1 (bad > ok works too: smaller is better)
export const qLin = (x, bad, ok, c = CFG) => c.qFloor + (1 - c.qFloor) * clamp((x - bad) / (ok - bad));
// Noise (standard deviation) of a series from its second differences. Slow movement cancels out,
// and the median ignores single jumps such as blinks.
export function noiseSd(a) {
  if (a.length < 12) return 0;
  const d = []; for (let i = 2; i < a.length; i++) d.push(Math.abs(a[i] - 2 * a[i - 1] + a[i - 2]));
  return median(d) / 1.652;              // median|N(0, 6*sd^2)| = 0.6745 * sqrt(6) * sd
}
// Risk band for any 0-100 score (used for the compared models A/B/C0/C)
// (scores are rounded first, so the number on screen and the level always agree)
export const band = (score, c = CFG) => { const s = Math.round(score); return s >= c.levelRed ? 'red' : s >= c.levelYellow ? 'yellow' : 'green'; };

const RANK = { green: 0, yellow: 1, red: 2 };

export class Engine {
  constructor(cfg = CFG) { this.cfg = cfg; this.reset(); }

  reset() {
    this.calib = { ear: [], mar: [], pitch: [], yaw: [], roll: [], ms: 0, tries: 0, warn: null };
    this.base = null;
    this.lastT = null;
    this.eyeClosed = false; this.closedSince = 0; this.microsleepFired = false;
    this.closeEvents = [];          // {t, dur}
    this.perc = [];                 // [t, dt, closed]
    this.mouthOpen = false; this.mouthSince = 0; this.yawnLatched = false; this.yawns = [];
    this.headState = 'normal'; this.headSince = 0; this.downSince = 0; this.nods = [];
    this.faceLostSince = 0; this.drowsyAtLoss = false; this.faceSeen = false; this.lostFired = 0;
    this.hrFirstT = null; this.hrVals = []; this.hrBase = null; this.lastHrT = null;
    this.level = 'green'; this.lowerSince = 0;
    this.faceHist = [];             // [t, dt, face]
    this.percA = []; this.closedSinceA = 0;   // model A: fixed-threshold eye detector
    this.raw = [];                  // last raw camera values, for noise measurement and the median filter
    this.calibSharp = [];
    this.lastFaceT = null; this.ref = {};     // last reliable value of every signal
    this.last = {};
  }

  get calibrated() { return !!this.base; }

  // after a pause (app in background, camera switch) forget short-term states, keep baseline and history
  resume() {
    this.lastT = null; this.eyeClosed = false; this.closedSince = 0; this.microsleepFired = false;
    this.mouthSince = 0; this.yawnLatched = false; this.headState = 'normal'; this.headSince = 0;
    this.faceLostSince = 0; this.drowsyAtLoss = false; this.lostFired = 0; this.raw = []; this.lastFaceT = null;
  }

  // input: { t (ms), lm: [{x,y}] in pixels | null, hr: {value, source, t} | null,
  //          speed: {value, source, t} | null, limit: number, light: 0..255 (optional),
  //          sharp: frame sharpness, any unit (optional, compared with its value during calibration) }
  update(input) {
    const c = this.cfg, t = input.t;
    const dt = this.lastT == null ? 0 : clamp(t - this.lastT, 0, 200);
    this.lastT = t;
    const events = [];
    const lm = input.lm;
    const st = { t, dt, face: !!lm, events, phase: this.base ? 'run' : 'calib' };

    // ---------- sensors (heart rate, speed) ----------
    const hr = input.hr;
    const hrFresh = !!(hr && hr.value > 30 && hr.value < 220 &&
      t - hr.t <= (hr.source === 'manual' ? c.manualHrStaleMs : c.hrStaleMs));
    if (hrFresh && hr.t !== this.lastHrT) {
      this.lastHrT = hr.t;
      if (this.hrFirstT == null) this.hrFirstT = t;
      if (t - this.hrFirstT <= c.hrBaselineMs) this.hrVals.push(hr.value);
    }
    if (this.hrBase == null && this.hrFirstT != null && t - this.hrFirstT > c.hrBaselineMs && this.hrVals.length)
      this.hrBase = mean(this.hrVals);
    st.hr = hrFresh ? hr.value : null;
    st.hrSource = hr ? hr.source : null;
    st.hrBase = this.hrBase;
    st.hrDrop = hrFresh && this.hrBase ? Math.max(0, (this.hrBase - hr.value) / this.hrBase) : null;

    const sp = input.speed;
    const spFresh = !!(sp && sp.value != null && isFinite(sp.value) &&
      (sp.source === 'test' || t - sp.t <= c.gpsStaleMs));
    st.speed = spFresh ? Math.max(0, sp.value) : null;
    st.speedSource = sp ? sp.source : null;
    st.limit = input.limit > 0 ? input.limit : 0;
    st.speedQ = spFresh ? 1 : sp ? 0 : null;           // null = no source at all

    // ---------- camera data quality ----------
    this.faceHist.push([t, dt, lm ? 1 : 0]);
    while (this.faceHist.length && this.faceHist[0][0] < t - c.qualityWinMs) this.faceHist.shift();
    let fT = 0, fV = 0;
    for (const h of this.faceHist) { fT += h[1]; fV += h[1] * h[2]; }
    st.faceRatio = fT > 0 ? fV / fT : (lm ? 1 : 0);
    st.light = input.light ?? null; st.lightQ = lightQuality(input.light, c);
    st.sharpQ = input.sharp != null && this.base && this.base.sharp ? qLin(input.sharp / this.base.sharp, c.sharpBad, c.sharpOk, c) : 1;
    if (lm) this.sizeQ = qLin((dist(lm[33], lm[133]) + dist(lm[362], lm[263])) / 2, c.eyePxBad, c.eyePxOk, c);
    st.sizeQ = this.sizeQ ?? 1;
    const imgQ = Math.min(st.lightQ, st.sharpQ, st.sizeQ);
    st.camQ = st.faceRatio * imgQ;

    // ---------- calibration ----------
    if (!this.base) {
      if (lm) {
        const e = (ear(lm, EYE_R) + ear(lm, EYE_L)) / 2, hp = headPose(lm);
        const k = this.calib;
        k.ear.push(e); k.mar.push(mar(lm)); k.pitch.push(hp.pitch); k.yaw.push(hp.yaw); k.roll.push(hp.roll);
        if (input.sharp != null) this.calibSharp.push(input.sharp);
        k.ms += dt;
        st.ear = e;
        if (k.ms >= c.calibMs && k.ear.length >= c.minCalibFrames) {
          const b = { ear: median(k.ear), mar: median(k.mar), pitch: median(k.pitch), yaw: median(k.yaw), roll: median(k.roll),
            sharp: this.calibSharp.length ? median(this.calibSharp) : null };
          if (b.ear < c.minBaseEar) {
            this.calib = { ear: [], mar: [], pitch: [], yaw: [], roll: [], ms: 0, tries: k.tries + 1, warn: 'calibEyes' };
          } else {
            this.base = b; this.faceSeen = true;
            events.push({ type: 'calibrated', base: b });
          }
        }
      }
      st.calibLeft = Math.max(0, Math.ceil((c.calibMs - this.calib.ms) / 1000));
      st.calibWarn = this.calib.warn;
      st.phase = this.base ? 'run' : 'calib';
      if (!this.base) return this.finish(st, null, events);
    }

    // ---------- camera signals ----------
    const b = this.base;
    if (lm) {
      if (this.lostFired) events.push({ type: 'faceBack', dur: t - this.faceLostSince });
      this.faceLostSince = 0; this.lostFired = 0; this.lastFaceT = t;
      const rawEar = (ear(lm, EYE_R) + ear(lm, EYE_L)) / 2;
      const h0 = headPose(lm);
      this.raw.push([rawEar, mar(lm), h0.pitch, h0.yaw, h0.roll]);
      if (this.raw.length > c.jitterWin) this.raw.shift();
      // noisy landmarks: measure the noise, then smooth all camera values with a short median filter
      st.jitter = noiseSd(this.raw.map(r => r[0])) / b.ear;
      st.jitterQ = qLin(st.jitter, c.jitterBad, c.jitterOk, c);
      const k = st.jitter < 0.06 ? 1 : st.jitter < 0.12 ? 5 : 7, lastK = this.raw.slice(-k);
      const f = i => k === 1 ? this.raw[this.raw.length - 1][i] : median(lastK.map(r => r[i]));
      const e = f(0), m = f(1), hp = { pitch: f(2), yaw: f(3), roll: f(4) };
      st.ear = e; st.mar = m;
      st.poseQ = qLin(Math.abs(hp.yaw - b.yaw), c.turnBad, c.turnOk, c);
      // quality of every camera signal separately: the weakest link decides
      st.qEyes = st.faceRatio * Math.min(imgQ, st.poseQ, st.jitterQ);
      st.qMouth = st.faceRatio * Math.min(imgQ, st.poseQ);
      st.qHead = st.camQ;

      // mouth / yawn
      const yThr = Math.max(c.yawnMarAbs, b.mar + c.yawnMarAboveBase);
      const mouthOpen = m > yThr;
      if (mouthOpen) {
        if (!this.mouthSince) this.mouthSince = t;
        if (!this.yawnLatched && t - this.mouthSince >= c.yawnMinMs) {
          this.yawns.push({ t, q: st.qMouth }); this.yawnLatched = true; events.push({ type: 'yawn' });
        }
      } else if (m < yThr * 0.85) { this.mouthSince = 0; this.yawnLatched = false; }
      this.mouthOpen = st.mouthOpen = mouthOpen; st.yawning = this.yawnLatched;

      // eyes (hysteresis)
      if (!this.eyeClosed && e < b.ear * c.eyeCloseRatio) { this.eyeClosed = true; this.closedSince = t; }
      else if (this.eyeClosed && e > b.ear * c.eyeOpenRatio) {
        const dur = t - this.closedSince;
        if (dur >= c.minBlinkMs) this.closeEvents.push({ t, dur, q: st.qEyes });
        this.eyeClosed = false; this.closedSince = 0; this.microsleepFired = false;
      }
      // a wide yawn squeezes the eyes: that time is not counted as eye closure
      const countClosed = this.eyeClosed && !mouthOpen;
      this.perc.push([t, dt, countClosed ? 1 : 0, st.qEyes]);
      // model A: same frames, fixed threshold, no personal baseline, no yawn exception
      const closedA = rawEar < c.fixedEarClosed;
      if (closedA) { if (!this.closedSinceA) this.closedSinceA = t; } else this.closedSinceA = 0;
      this.percA.push([t, dt, closedA ? 1 : 0]);

      // head
      const dp = hp.pitch - b.pitch, dy = hp.yaw - b.yaw, dr = angDiff(hp.roll - b.roll);
      const hs = dp > c.pitchDown ? 'down' : dp < -c.pitchUp ? 'up' :
        Math.abs(dy) > c.yawDev ? 'turned' : Math.abs(dr) > c.rollDeg ? 'tilted' : 'normal';
      if (hs === 'down' && this.headState !== 'down') this.downSince = t;
      if (this.headState === 'down' && hs !== 'down') {
        const d = t - this.downSince;
        if (d >= c.nodMinMs && d <= c.nodMaxMs) { this.nods.push({ t, q: st.qHead }); events.push({ type: 'nod' }); }
      }
      if (hs !== 'normal' && this.headState === 'normal') this.headSince = t;
      this.headState = hs;
      st.head = hs; st.pitch = dp; st.yaw = dy; st.roll = dr;
    } else {
      if (!this.faceLostSince) {
        this.faceLostSince = t;
        this.drowsyAtLoss = this.eyeClosed || this.headState === 'down';
      }
      // A few missing frames do not mean that the eyes opened: short gaps keep the state.
      // After that nothing is known about the eyes while the face is not visible.
      if (t - (this.lastFaceT ?? -Infinity) > c.gapHoldMs) {
        if (!this.lostFired) { this.lostFired = 1; events.push({ type: 'faceLost' }); }
        this.eyeClosed = false; this.closedSince = 0; this.mouthSince = 0;
        this.headState = 'normal'; this.headSince = 0; this.raw = []; this.mouthOpen = false;
      }
      st.mouthOpen = !!this.mouthOpen;        // a yawn with lost frames is still a yawn, not a microsleep
      this.closedSinceA = 0;
      st.head = null;
      st.qEyes = st.qMouth = st.qHead = st.camQ;
    }

    // windows
    while (this.perc.length && this.perc[0][0] < t - c.perclosWinMs) this.perc.shift();
    while (this.percA.length && this.percA[0][0] < t - c.perclosWinMs) this.percA.shift();
    while (this.closeEvents.length && this.closeEvents[0].t < t - 60000) this.closeEvents.shift();
    while (this.yawns.length && this.yawns[0].t < t - c.yawnWinMs) this.yawns.shift();
    while (this.nods.length && this.nods[0].t < t - c.nodWinMs) this.nods.shift();

    // PERCLOS: every moment counts with the quality it was measured with
    let cov = 0, covQ = 0, closedQ = 0, closedMs = 0;
    for (const s of this.perc) { cov += s[1]; closedMs += s[1] * s[2]; covQ += s[1] * s[3]; closedQ += s[1] * s[2] * s[3]; }
    st.perclos = covQ > 0 ? closedQ / covQ : 0;
    st.perclosRaw = cov > 0 ? closedMs / cov : 0;
    st.qPerclos = cov > 0 ? covQ / cov : 0;
    let covA = 0, clA = 0;
    for (const s of this.percA) { covA += s[1]; clA += s[1] * s[2]; }
    st.perclosA = covA > 0 ? clA / covA : 0;
    st.closedForA = this.closedSinceA ? t - this.closedSinceA : 0;
    st.perclosCoverage = cov;
    st.eyeClosed = this.eyeClosed;
    st.closedFor = this.eyeClosed ? t - this.closedSince : 0;
    const covMin = Math.max(cov, 1000);
    st.blinkRate = Math.round(this.closeEvents.length * 60000 / Math.min(60000, covMin));
    const long = this.closeEvents.filter(x => x.dur >= c.longBlinkMs), sumQ = a => a.reduce((n, x) => n + x.q, 0);
    st.longBlinks = long.length;
    st.longBlinksW = sumQ(long); st.yawnsW = sumQ(this.yawns); st.nodsW = sumQ(this.nods);   // events counted with their quality
    st.yawns = this.yawns.length;
    st.nods = this.nods.length;
    st.headFor = this.headState !== 'normal' && this.headSince ? t - this.headSince : 0;
    st.faceLostFor = this.faceLostSince ? t - this.faceLostSince : 0;

    if (st.closedFor >= c.microsleepMs && !st.mouthOpen && !this.microsleepFired) {
      this.microsleepFired = true; events.push({ type: 'microsleep' });
    }
    return this.finish(st, true, events);
  }

  finish(st, running, events) {
    const c = this.cfg, t = st.t, w = c.weights;
    let fatigue = 0, scoreA = 0, scoreB = 0;
    const reasons = [], comp = {};
    if (running) {
      const x = {
        perclos: clamp((st.perclos - 0.05) / 0.20),
        eyes: Math.max(clamp((st.closedFor - 300) / 1200), clamp((st.longBlinksW ?? st.longBlinks) / 4)),
        yawn: clamp((st.yawnsW ?? st.yawns) / 3),
        head: Math.max(clamp((st.headFor - 1000) / 4000), clamp((st.nodsW ?? st.nods) / 3)),
        hr: st.hrDrop != null ? clamp(st.hrDrop / 0.15) : 0,
      };
      // a = availability: is there a measurement at all? No watch -> the pulse leaves the formula
      // (missing data is neither "normal" nor "dangerous"). A pulse typed by hand counts half.
      const cq = st.camQ;
      const a = { perclos: st.perclosCoverage >= c.perclosMinMs ? 1 : 0, eyes: 1, yawn: 1, head: 1,
        hr: st.hrDrop != null ? (st.hrSource === 'manual' ? c.manualHrQ : 1) : 0 };
      // g = quality 0..1 of the measurement, separately for every signal
      const g = { perclos: st.qPerclos ?? cq, eyes: st.qEyes ?? cq, yawn: st.qMouth ?? cq, head: st.qHead ?? cq, hr: 1 };
      // C: S = 100 * sum(w*a*xr) / sum(w*a),  xr = g*x + (1-g)*ref
      // Every signal is believed as far as its quality allows; the rest comes from the last reliable
      // value of the SAME signal. g is not in the denominator, so it can never cancel out
      // (in v2.1 it did, when the pulse was missing). With poor data ref follows the signal slowly:
      // short noise is ignored, persistent signs still get through.
      const q = {}, pts = {}, xr = {}; let den = 0, trust = 0;
      for (const k in w) {
        const r = this.ref[k] ?? 0;
        if (a[k]) this.ref[k] = g[k] >= c.trustFull ? x[k] : st.face === false ? r : r + (x[k] - r) * (1 - Math.exp(-(st.dt || 0) * g[k] / c.refTauMs));
        const gk = g[k] >= c.trustFull ? 1 : g[k], ref = this.ref[k] ?? 0;
        xr[k] = gk * x[k] + (1 - gk) * ref;
        q[k] = a[k] * g[k]; den += w[k] * a[k]; trust += w[k] * a[k] * gk;
      }
      for (const k in w) { pts[k] = 100 * w[k] * a[k] * xr[k] / den; fatigue += pts[k]; }
      st.trust = trust / den;
      const xB = { ...x, perclos: clamp(((st.perclosRaw ?? st.perclos) - 0.05) / 0.20), eyes: Math.max(clamp((st.closedFor - 300) / 1200), clamp(st.longBlinks / 4)), yawn: clamp(st.yawns / 3),
        head: Math.max(clamp((st.headFor - 1000) / 4000), clamp(st.nods / 3)) };      // plain counts: B knows nothing about quality
      let numB = 0; for (const k in w) numB += w[k] * xB[k] * (a[k] > 0 ? 1 : 0);
      // C0: the v2.1 formula, only for the comparison: one common camera quality in numerator and denominator.
      // Without a pulse cq cancels out, so C0 then means "quality is ignored".
      let n0 = 0, d0 = 0; for (const k in w) { const q0 = w[k] * a[k] * (k === 'hr' ? 1 : Math.max(cq, 1e-6)); n0 += q0 * xB[k]; d0 += q0; }
      st.scoreNow = Math.round(100 * n0 / d0);
      scoreB = numB;                                                   // B: fixed weights, missing data = 0
      // A: camera only, eyes only, fixed EAR threshold (no personal calibration)
      const xa = { perclos: clamp((st.perclosA - 0.05) / 0.20), eyes: clamp((st.closedForA - 300) / 1200) };
      const qp = q.perclos > 0 ? 1 : 0, eyesDen = w.perclos * qp + w.eyes;
      scoreA = 100 * (w.perclos * qp * xa.perclos + w.eyes * xa.eyes) / eyesDen;
      for (const k in w) {
        comp[k] = { x: x[k], q: q[k], pts: pts[k] };
        if (comp[k].pts >= 3) reasons.push({ key: 'r_' + k, pts: Math.round(comp[k].pts) });
      }
      let wq = 0, ws = 0; for (const k in w) { wq += w[k] * q[k]; ws += w[k]; }
      st.dataQuality = Math.round(100 * wq / ws);       // share of the weighted evidence that is really available
      st.unknown = st.camQ < c.minQuality || (st.light != null && st.light < c.lightDark);   // too little camera data: no number is shown
    }
    // speed x fatigue
    let risk = fatigue;
    const sf = st.speed != null ? clamp((st.speed - c.speedFrom) / (c.speedTo - c.speedFrom)) : 0;
    const boost = fatigue * c.speedBoost * sf;
    if (boost >= 3) reasons.push({ key: 'r_speedFatigue', pts: Math.round(boost) });
    risk += boost;
    const over = st.speed != null && st.limit > 0 && st.speed > st.limit;
    if (over) {
      const op = c.overspeedPts * clamp((st.speed - st.limit) / (c.overspeedFull * st.limit));
      risk += op;
      reasons.push({ key: 'r_overspeed', pts: Math.round(op) });
    }
    risk = Math.round(clamp(risk, 0, 100));          // rounded before the level: screen number and level agree
    reasons.sort((a, b) => b.pts - a.pts);

    // level + overrides. With "not enough data" the score cannot raise the level, only keep it:
    // a warning must not disappear because the camera went blind. The safety rules (face lost,
    // microsleep, overspeed) never depend on data quality.
    let target = band(risk, c);
    if (running && st.unknown && RANK[target] > RANK[this.level]) target = this.level;
    let alert = running ? (target === 'red' ? 'a_high' : target === 'yellow' ? 'a_moderate' : 'a_low') : 'a_calib';
    const ov = [];                       // overrides, least important first
    if (over) ov.push(['yellow', 'o_overspeed']);
    if (running) {
      if (st.faceLostFor >= c.faceLostDangerMs || (this.drowsyAtLoss && st.faceLostFor >= c.faceLostWarnMs)) ov.push(['red', 'o_faceLostLong']);
      else if (st.faceLostFor >= c.faceLostWarnMs) ov.push(['yellow', 'o_faceLost']);
      if (st.closedFor >= c.microsleepMs && !st.mouthOpen) ov.push(['red', 'o_microsleep']);
    }
    for (const [lv, key] of ov) if (RANK[lv] >= RANK[target]) { target = lv; alert = key; }

    // hysteresis: raise at once, lower only after holdDownMs of calm
    const prev = this.level;
    if (RANK[target] >= RANK[prev]) { this.lowerSince = 0; this.level = target; }
    else {
      if (!this.lowerSince) this.lowerSince = t;
      if (t - this.lowerSince >= c.holdDownMs) { this.level = target; this.lowerSince = 0; }
    }
    if (this.level !== prev) events.push({ type: 'level', from: prev, to: this.level, alert, risk: Math.round(risk), reasons: reasons.slice(0, 3) });
    if (this.level !== target) {   // still holding a higher level: the cause is gone, keep a general warning
      alert = this.level === 'red' ? 'a_high' : 'a_moderate';
    }

    Object.assign(st, {
      fatigue: Math.round(fatigue), scoreA: Math.round(scoreA), scoreB: Math.round(scoreB),
      risk: Math.round(risk), level: this.level, target, alert, reasons, comp, overspeed: over,
      models: running ? { A: band(scoreA, c), B: band(scoreB, c), C0: band(st.scoreNow, c), C: band(fatigue, c) } : null,
    });
    if (!running) { st.unknown = false; st.dataQuality = null; }
    this.last = { alert, level: this.level };
    return st;
  }
}
