// Smart Driver Safety — web application (camera, alerts, sensors, sessions, test mode)
import { Engine, CFG, EYE_R, EYE_L, rmssd } from './engine.js';
import { TestRun, PROTOCOL, aggregate } from './testmode.js';
import { t, tIn, setLang, getLang, detectLang, LANGS, LANG_NAMES } from './i18n.js';
import { Store, toCSV, download, SAMPLE_COLS } from './storage.js';
import { frameQuality } from './quality.js';
import { NATIVE, call, MP_FILES } from './native.js';

const VERSION = '2.2.0';
const MP_URL = MP_FILES.lib, WASM = MP_FILES.wasm, MODEL = MP_FILES.model;

const $ = id => document.getElementById(id);
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isTouch = navigator.maxTouchPoints > 0 && matchMedia('(pointer:coarse)').matches;
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout: ' + label)), ms))]);
const fmtDur = ms => { const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const pct = v => v == null ? '–' : (v * 100).toFixed(1) + '%';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ICON_DEL = '<svg class="bi" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.5h15M9.5 6.5V4.5h5v2M6.5 6.5l.9 13h9.2l.9-13M10.2 10.5v5.5M13.8 10.5v5.5"/></svg>';
function log(m) { const p = $('diagLog'); if (p) p.textContent += new Date().toLocaleTimeString() + '  ' + m + '\n'; console.log(m); }

// ---------------------------------------------------------------- state
const engine = new Engine();
const A = {
  run: false, starting: false, stream: null, lm: null, mp: null, fsr: null, del: 'CPU',
  st: null, lastVT: -1, errN: 0, recovering: false, wake: null,
  devices: [], camIdx: -1, mirror: true,
  fps: 0, fpsN: 0, fpsT: 0, lightT: 0, light: null, uiT: 0,
  session: null, test: null, testMeta: null, testSeg: -1,
};
const SEN = { hr: null, rr: [], bleDev: null, gps: null, gpsId: null, gpsErr: false, manualSpeed: null, limit: 0 };

// ---------------------------------------------------------------- i18n / render static texts
function renderTexts() {
  document.documentElement.lang = getLang();
  document.querySelectorAll('[data-i]').forEach(e => { e.textContent = t(e.dataset.i); });
  $('go').textContent = A.run || A.starting ? t('stop') : t('start');
  $('go').classList.toggle('stop', A.run);
  fillSelect($('tL'), ['l_day', 'l_room', 'l_dim', 'l_back', 'l_night'], 'l_room');
  fillSelect($('tG'), ['g_no', 'g_yes', 'g_sun'], 'g_no');
  $('ver').textContent = 'v' + VERSION;
  if (!A.run) { idleStatus(A.idleKey || 's_ready', A.idleSub === undefined ? 's_readySub' : A.idleSub, A.idleLv); if (!A.st) resetLive(); }
  else if (A.st) updateUI(A.st, true);
  renderAlerts(); renderDash(); renderTests();
}
function fillSelect(sel, keys, def) {
  const v = sel.value || def;
  sel.innerHTML = keys.map(k => `<option value="${k}">${esc(t(k))}</option>`).join('');
  sel.value = v;
}
const langSel = $('lang');
langSel.innerHTML = LANGS.map(l => `<option value="${l}">${LANG_NAMES[l]}</option>`).join('');
setLang(detectLang()); langSel.value = getLang();
langSel.onchange = () => { setLang(langSel.value); renderTexts(); };

// tabs
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => showTab(b.dataset.tab));
function showTab(id) {
  document.querySelectorAll('.tabs button').forEach(b => { b.classList.toggle('on', b.dataset.tab === id); b.setAttribute('aria-selected', b.dataset.tab === id); });
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('on', v.id === 'v-' + id));
  if (id === 'dash') renderDash();
  if (id === 'test') renderTests();
}

// ---------------------------------------------------------------- sound, vibration, speech
let ctx = null;
function tone(freq, dur, type = 'sine', gain = 0.3, when = 0) {
  if (!ctx) return;
  const o = ctx.createOscillator(), g = ctx.createGain(), t0 = ctx.currentTime + when;
  o.type = type; o.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(gain, t0 + 0.01);
  g.gain.setValueAtTime(gain, t0 + dur - 0.03); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g); g.connect(ctx.destination); o.start(t0); o.stop(t0 + dur + 0.02);
}
const vib = p => {
  if (NATIVE) { call('vibrate', Array.isArray(p) ? p : [p]); return; }   // Android WebView has no Vibration API
  try { navigator.vibrate && navigator.vibrate(p); } catch { }
};
const siren = () => { tone(880, 0.25, 'square', 0.35); tone(1250, 0.25, 'square', 0.35, 0.3); vib([400, 150, 400]); };
const caution = () => { tone(660, 0.12, 'sine', 0.3); tone(660, 0.12, 'sine', 0.3, 0.2); vib(200); };
const chime = () => { tone(1046, 0.1, 'sine', 0.25); tone(1318, 0.15, 'sine', 0.25, 0.13); };
function ensureAudio() {
  try { ctx = ctx || new (window.AudioContext || window.webkitAudioContext)(); ctx.resume(); } catch { }
}
const alarm = { lv: 'green', timer: null };
function setAlarm(lv) {
  if (lv === alarm.lv) return;
  alarm.lv = lv; clearInterval(alarm.timer); alarm.timer = null;
  $('flash').hidden = lv !== 'red';
  if (lv === 'red') { siren(); alarm.timer = setInterval(siren, 1000); }
  else if (lv === 'yellow') { caution(); alarm.timer = setInterval(caution, 12000); }
}
const VOICE_LANG = { kk: ['kk', 'ru'], ru: ['ru'], en: ['en'], tr: ['tr'] };
function speak(key) {
  if (NATIVE) { call('speak', t(key), getLang(), tIn('ru', key)); return; }   // native text-to-speech
  try {
    if (!window.speechSynthesis) return;
    speechSynthesis.cancel();
    const voices = speechSynthesis.getVoices();
    let v = null, vl = getLang();
    for (const p of VOICE_LANG[getLang()]) { v = voices.find(x => x.lang.toLowerCase().startsWith(p)); if (v) { vl = p; break; } }
    if (!v && voices.length) return;          // no suitable voice: rely on chimes + screen
    // no Kazakh voice: a Russian voice reads the Russian text instead of mispronouncing Kazakh
    const u = new SpeechSynthesisUtterance(vl !== getLang() ? tIn(vl, key) : t(key));
    if (v) { u.voice = v; u.lang = v.lang; }
    u.rate = 1.05; speechSynthesis.speak(u);
  } catch { }
}
$('alarmTest').onclick = () => { ensureAudio(); siren(); setTimeout(caution, 1200); };

// ---------------------------------------------------------------- sensors: heart rate
$('hrIn').addEventListener('change', e => {
  const v = +e.target.value;
  if (v > 30 && v < 220) { SEN.hr = { value: v, source: 'manual', t: performance.now() }; }
  else if (e.target.value === '' && SEN.hr && SEN.hr.source === 'manual') SEN.hr = null;
});
// heart rate from the Android app's native Bluetooth (WebView has no Web Bluetooth)
function onHr(v, rrList, now = performance.now()) {
  if (v > 30 && v < 220) SEN.hr = { value: v, source: 'ble', t: now };
  for (const rr of rrList || []) if (rr > 270 && rr < 2000) SEN.rr.push({ v: rr, t: now });
  while (SEN.rr.length && (SEN.rr.length > 120 || SEN.rr[0].t < now - 60000)) SEN.rr.shift();
}
window.sdsNativeHr = (bpm, rr) => onHr(bpm, rr);
window.sdsNativeHrLost = () => { addEvent('ev_bleLost', 'yellow'); $('ble').disabled = false; };
$('ble').onclick = async () => {
  if (NATIVE) {
    const r = await call('hrConnect');
    if (r === 'ok') { $('ble').disabled = true; addEvent('ev_bleOn'); }
    else if (r && r !== 'cancel') { log('BLE: ' + r); alert(t('bleFail')); }
    return;
  }
  if (!navigator.bluetooth) { alert(t('bleNo')); return; }
  try {
    const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
    const srv = await dev.gatt.connect();
    const ch = await (await srv.getPrimaryService('heart_rate')).getCharacteristic('heart_rate_measurement');
    await ch.startNotifications();
    ch.addEventListener('characteristicvaluechanged', e => {
      const dv = e.target.value, f = dv.getUint8(0), now = performance.now();
      const v = (f & 1) ? dv.getUint16(1, true) : dv.getUint8(1);
      if (v > 30 && v < 220) SEN.hr = { value: v, source: 'ble', t: now };
      // RR intervals (flag bit 4), 1/1024 s each; energy expended (bit 3) adds 2 bytes before them
      if (f & 0x10) {
        for (let o = ((f & 1) ? 3 : 2) + ((f & 0x08) ? 2 : 0); o + 1 < dv.byteLength; o += 2) {
          const rr = dv.getUint16(o, true) * 1000 / 1024;
          if (rr > 270 && rr < 2000) SEN.rr.push({ v: rr, t: now });
        }
        while (SEN.rr.length && (SEN.rr.length > 120 || SEN.rr[0].t < now - 60000)) SEN.rr.shift();
      }
    });
    dev.addEventListener('gattserverdisconnected', () => { SEN.bleDev = null; addEvent('ev_bleLost', 'yellow'); $('ble').disabled = false; });
    SEN.bleDev = dev; $('ble').disabled = true; addEvent('ev_bleOn');
  } catch (err) { log('BLE: ' + err.message); if (err.name !== 'NotFoundError') alert(t('bleFail')); }
};

// ---------------------------------------------------------------- sensors: speed
$('limIn').addEventListener('input', e => { SEN.limit = +e.target.value || 0; Store.saveSettings({ limit: SEN.limit }); });
$('spdIn').addEventListener('input', e => { const v = e.target.value; SEN.manualSpeed = v === '' ? null : +v; });
function startGPS() {
  if (!navigator.geolocation || SEN.gpsId !== null) return;
  SEN.gpsErr = false;
  SEN.gpsId = navigator.geolocation.watchPosition(
    p => { SEN.gps = p.coords.speed != null && p.coords.speed >= 0 ? { value: p.coords.speed * 3.6, t: performance.now() } : null; },
    err => { log('GPS: ' + err.message); if (err.code === 1) { SEN.gpsErr = true; addEvent('ev_gpsOff'); stopGPS(); } },
    { enableHighAccuracy: true, maximumAge: 1000 });
}
function stopGPS() { if (SEN.gpsId !== null) { navigator.geolocation.clearWatch(SEN.gpsId); SEN.gpsId = null; } SEN.gps = null; }
// HRV (RMSSD, ms) from the last 60 s of watch RR intervals; null when the watch sends none or the data is old
function hrvNow() {
  const now = performance.now(), rr = SEN.rr.filter(x => x.t >= now - 60000);
  return rr.length && now - rr[rr.length - 1].t <= CFG.hrStaleMs ? rmssd(rr.map(x => x.v)) : null;
}
function speedInput() {
  if (SEN.manualSpeed != null) return { value: SEN.manualSpeed, source: 'test', t: performance.now() };
  if (SEN.gps) return { value: SEN.gps.value, source: 'gps', t: SEN.gps.t };
  return null;
}

// ---------------------------------------------------------------- camera + model
async function openCamera() {
  const v = $('v');
  if (A.stream) A.stream.getTracks().forEach(x => x.stop());
  const dev = A.devices[A.camIdx];
  const video = dev ? { deviceId: { exact: dev.deviceId }, width: { ideal: 640 }, height: { ideal: 480 } }
    : { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } };
  A.stream = await withTimeout(navigator.mediaDevices.getUserMedia({ video, audio: false }), 30000, 'camera');
  const tr = A.stream.getVideoTracks()[0], s = tr.getSettings ? tr.getSettings() : {};
  A.mirror = s.facingMode !== 'environment';
  document.querySelector('.cam').style.setProperty('--mir', A.mirror ? -1 : 1);
  $('v').style.transform = $('ov').style.transform = A.mirror ? 'scaleX(-1)' : 'none';
  v.muted = true; v.setAttribute('playsinline', ''); v.srcObject = A.stream;
  try { await v.play(); } catch (e) { log('video.play: ' + e.message); }
  $('camIdle').hidden = true;
  log('camera ' + (tr.label || '') + ' ' + v.videoWidth + 'x' + v.videoHeight);
  if (!$('tD').value) $('tD').value = (tr.label || '').slice(0, 40);
  tr.addEventListener('ended', () => { if (A.run) { log('camera track ended'); addEvent('s_lost', 'yellow'); } });
}
async function makeLM(del) {
  if (!A.fsr) A.fsr = await withTimeout(A.mp.FilesetResolver.forVisionTasks(WASM), 40000, 'wasm');
  return withTimeout(A.mp.FaceLandmarker.createFromOptions(A.fsr, {
    baseOptions: { modelAssetPath: MODEL, delegate: del }, runningMode: 'VIDEO', numFaces: 1,
    minFaceDetectionConfidence: 0.5, minFacePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
  }), 90000, 'model ' + del);
}
async function loadModel() {
  if (A.lm) return;
  idleStatus('s_model', 's_modelSub');
  if (!A.mp) A.mp = await withTimeout(import(MP_URL), 40000, 'library');
  const pref = isIOS ? 'CPU' : 'GPU';
  try { A.lm = await makeLM(pref); A.del = pref; }
  catch (e) { log(pref + ' failed: ' + e.message); const alt = pref === 'GPU' ? 'CPU' : 'GPU'; A.lm = await makeLM(alt); A.del = alt; }
  log('model ready (' + A.del + ')');
}

// ---------------------------------------------------------------- start / stop
$('go').onclick = () => (A.run || A.starting) ? stop() : start();
async function start() {
  if (A.starting) return;
  $('diagLog').textContent = '';
  log(`start v${VERSION} · iOS=${isIOS} · secure=${window.isSecureContext} · ${navigator.userAgent}`);
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    idleStatus('s_failed', 's_insecure', 'yellow'); return;
  }
  A.starting = true; renderTexts();
  ensureAudio();
  try {
    idleStatus('s_prep', 's_prepSub');
    await openCamera();
    try { A.devices = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput'); } catch { }
    $('camSw').disabled = A.devices.length < 2;
    await loadModel();
    if (!A.starting) {                              // cancelled while loading
      try { A.stream && A.stream.getTracks().forEach(x => x.stop()); } catch { }
      $('camIdle').hidden = false; return;
    }
    if (isTouch) startGPS();
    await requestWake();
    beginRun();
  } catch (err) {
    A.starting = false;
    log('START FAILED: ' + (err && (err.name + ': ' + err.message)));
    try { A.stream && A.stream.getTracks().forEach(x => x.stop()); } catch { }
    $('camIdle').hidden = false;
    const denied = err && (err.name === 'NotAllowedError' || err.name === 'SecurityError');
    A.idleRaw = denied ? null : (err && (err.name + ': ' + err.message));
    idleStatus('s_failed', denied ? 's_denied' : null, 'yellow');
    $('diagBox').open = true;
    renderTexts();
  }
}
function beginRun() {
  engine.reset(); setAlarm('green');
  const tr = A.stream && A.stream.getVideoTracks()[0];
  A.session = { id: Date.now().toString(36), start: Date.now(), t0: performance.now(), samples: [], events: [], lastSample: 0,
    yellow: 0, red: 0, isTest: !!A.testMeta, camera: ((tr && tr.label) || '').slice(0, 40) };
  A.run = true; A.starting = false; A.lastVT = -1; A.errN = 0; A.errTotal = 0;
  $('summary').hidden = true;
  addEvent('ev_start');
  renderTexts();
  requestAnimationFrame(loop);
}
function stop() {
  const wasRun = A.run;
  A.run = false; A.starting = false;
  cancelTest();
  try { A.stream && A.stream.getTracks().forEach(x => x.stop()); } catch { }
  $('v').srcObject = null; $('camIdle').hidden = false;
  clearOverlay();
  stopGPS(); setAlarm('green');
  if (A.wake) { A.wake.release().catch(() => { }); A.wake = null; }
  if (NATIVE) call('keepAwake', false);
  if (wasRun) { addEvent('ev_stop'); const s = finishSession(); if (s) showSummary(s); }
  resetLive();
  A.idleRaw = null;
  idleStatus('s_stopped', 's_stoppedSub');
  renderTexts();
}
async function requestWake() {
  if (NATIVE) { call('keepAwake', true); return; }
  try { A.wake = await navigator.wakeLock.request('screen'); } catch { }
}
$('camSw').onclick = async () => {
  if (!A.run || A.devices.length < 2) return;
  A.camIdx = (A.camIdx + 1) % A.devices.length;
  try { await openCamera(); engine.reset(); A.lastVT = -1; } catch (e) { log('switch: ' + e.message); }
};
document.addEventListener('visibilitychange', () => {
  if (!A.run) return;
  if (document.hidden) {
    addEvent('ev_hidden', 'yellow'); caution();
    if (A.test) cancelTest();
  } else {
    engine.resume(); requestWake(); A.lastVT = -1; requestAnimationFrame(loop);
  }
});
// leaving the page: stop properly (camera off, session saved) so nothing keeps running half-alive
window.addEventListener('pagehide', () => { if (A.run || A.starting) stop(); });

// ---------------------------------------------------------------- main loop
function loop() {
  if (!A.run || document.hidden) return;
  requestAnimationFrame(loop);
  try { step(); A.errN = 0; }
  catch (e) { log('frame error: ' + (e && e.message)); A.errTotal = (A.errTotal || 0) + 1; if (++A.errN >= 5 && !A.recovering) recover(e); }
}
async function recover(e) {
  A.recovering = true;
  try {
    if (A.del === 'GPU') { log('switching to CPU'); A.lm = await makeLM('CPU'); A.del = 'CPU'; A.errN = 0; }
    else { A.idleRaw = e && e.message; setStatus('yellow', 's_lost', null); }
  } catch (err) { log('recover failed: ' + err.message); }
  A.recovering = false;
}
function step() {
  const v = $('v');
  if (v.readyState < 2 || !v.videoWidth || v.currentTime === A.lastVT) return;
  A.lastVT = v.currentTime;
  const now = performance.now();
  const res = A.lm.detectForVideo(v, now);
  const W = v.videoWidth, H = v.videoHeight;
  const lm = res.faceLandmarks && res.faceLandmarks.length ? res.faceLandmarks[0].map(q => ({ x: q.x * W, y: q.y * H })) : null;
  const st = engine.update({ t: now, lm, hr: SEN.hr, speed: speedInput(), limit: SEN.limit, light: A.light, sharp: A.sharp });
  st.hrv = hrvNow();
  A.st = st;

  // fps / light
  A.fpsN++; if (now - A.fpsT >= 1000) { A.fps = A.fpsN * 1000 / (now - A.fpsT); A.fpsN = 0; A.fpsT = now; }
  if (now - A.lightT >= 1000) { A.lightT = now; const fq = frameQuality(v, lm); A.light = fq.light; A.sharp = fq.sharp; }

  for (const e of st.events) onEngineEvent(e, st);
  setAlarm(st.level);
  recordSample(st, now);
  if (A.testMeta || A.test) testStep(st);
  drawOverlay(lm, st, W, H);
  if (now - A.uiT >= 100) { A.uiT = now; updateUI(st); }
}

// ---------------------------------------------------------------- overlay & light
const ov = $('ov'), octx = ov.getContext('2d');
function clearOverlay() { octx.clearRect(0, 0, ov.width, ov.height); }
function drawOverlay(p, st, W, H) {
  if (ov.width !== W || ov.height !== H) { ov.width = W; ov.height = H; }
  octx.clearRect(0, 0, W, H);
  if (!p || !$('ovOn').checked) return;
  const r = Math.max(1, W / 400);
  octx.fillStyle = 'rgba(79,209,197,.4)';
  for (let i = 0; i < p.length; i += 2) { octx.fillRect(p[i].x - r / 2, p[i].y - r / 2, r, r); }
  const col = st.eyeClosed ? '#ff5a5f' : '#3fcf73';
  for (const idx of [EYE_R, EYE_L]) {
    octx.strokeStyle = col; octx.lineWidth = 2 * r; octx.beginPath();
    [0, 1, 2, 3, 4, 5, 0].forEach((k, j) => { const q = p[idx[k]]; j ? octx.lineTo(q.x, q.y) : octx.moveTo(q.x, q.y); });
    octx.stroke();
  }
  octx.strokeStyle = st.mouthOpen ? '#f7b733' : '#3fcf73'; octx.beginPath();
  [78, 13, 308, 14, 78].forEach((k, j) => { const q = p[k]; j ? octx.lineTo(q.x, q.y) : octx.moveTo(q.x, q.y); }); octx.stroke();
  octx.strokeStyle = st.head && st.head !== 'normal' ? '#f7b733' : 'rgba(255,255,255,.6)'; octx.beginPath();
  octx.moveTo(p[10].x, p[10].y); octx.lineTo(p[1].x, p[1].y); octx.lineTo(p[152].x, p[152].y); octx.stroke();
}
// ---------------------------------------------------------------- live UI
function idleStatus(title, sub, lv) {
  A.idleKey = title; A.idleSub = sub; A.idleLv = lv;
  const s = $('status'); s.className = 'lv-' + (lv || 'idle');
  $('stT').textContent = t(title); $('stS').textContent = sub ? t(sub) : (A.idleRaw || ''); $('stR').textContent = '';
}
function setStatus(lv, title, sub, p) {
  $('status').className = 'lv-' + lv;
  $('stT').textContent = t(title, p); $('stS').textContent = sub ? t(sub, p) : (A.idleRaw || '');
}
function chip(id, txt, cls) { const c = $(id); c.className = 'chip ' + (cls || ''); c.querySelector('b').textContent = txt; }
function updateUI(st) {
  const p = { s: st.speed != null ? Math.round(st.speed) : '', l: st.limit };
  // status banner
  if (st.alert === 'a_calib') {
    const sub = st.calibWarn ? 'calibEyes' : (!st.face ? 's_noFaceCalib' : 's_calibSub');
    setStatus(st.level === 'green' ? 'idle' : st.level, 's_calib', sub, { n: st.calibLeft });
    if (st.overspeed) setStatus(st.level, 'o_overspeed', 'o_overspeedSub', p);
  } else setStatus(st.level, st.alert, st.alert + 'Sub', p);
  $('stR').textContent = st.phase === 'run'
    ? t('factors') + ' ' + (st.reasons.length ? st.reasons.map(r => `${t(r.key)} +${r.pts}`).join(' · ') : t('noFactors')) : '';

  // risk
  const calib = st.phase !== 'run', unk = !calib && st.unknown;
  $('risk').textContent = calib ? '–' : unk ? '?' : st.risk;
  $('risk').classList.toggle('nil', calib);
  $('fat').textContent = calib || unk ? '–' : st.fatigue;
  const bar = $('riskBar'); bar.style.width = (calib || unk ? 0 : st.risk) + '%';
  const lvByRisk = st.risk >= CFG.levelRed ? 'red' : st.risk >= CFG.levelYellow ? 'yellow' : 'green';
  bar.style.setProperty('--rc', `var(--${lvByRisk === 'green' ? 'ok' : lvByRisk === 'yellow' ? 'warn' : 'bad'})`);
  // Safety Level Indicator shows the real alert level (score band OR safety rule), same as the banner
  $('lvName').innerHTML = calib ? '' : (unk ? esc(t('unknown')) + ' · ' : '') + `<span class="dot ${st.level}"></span>${esc(t('lv_' + st.level))}`;
  $('dq').textContent = calib || st.dataQuality == null ? '–' : st.dataQuality + '%';

  // Research Lab: four models on the same frames
  for (const [M, v] of [['A', st.scoreA], ['B', st.scoreB], ['C0', st.scoreNow], ['C', st.fatigue]]) {
    const show = !calib && !unk, lv = show ? st.models[M] : 'green';
    $('lab' + M).style.width = (show ? v : 0) + '%';
    $('lab' + M).style.setProperty('--rc', `var(--${lv === 'green' ? 'ok' : lv === 'yellow' ? 'warn' : 'bad'})`);
    $('lab' + M + 'v').textContent = show ? v : '–';
  }

  // chips
  chip('cDriver', st.face ? t('v_detected') : t('v_notDetected'), st.face ? 'ok' : 'bad');
  if (!st.face || calib) { chip('cEyes', '–'); chip('cYawn', '–'); chip('cHead', '–'); }
  else {
    chip('cEyes', st.eyeClosed ? t('v_closed') + ' ' + (st.closedFor / 1000).toFixed(1) + ' ' + t('sec') : t('v_open'),
      st.eyeClosed ? (st.closedFor >= 1000 ? 'bad' : 'warn') : 'ok');
    chip('cYawn', st.yawning ? t('v_yawning') : st.mouthOpen ? t('v_mouthOpen') : t('v_no') + (st.yawns ? ` (${st.yawns})` : ''),
      st.yawning ? 'warn' : st.yawns >= 2 ? 'warn' : 'ok');
    chip('cHead', t('h_' + st.head) + (st.headFor > 1000 ? ' ' + (st.headFor / 1000).toFixed(0) + ' ' + t('sec') : ''),
      st.head === 'normal' ? 'ok' : st.headFor > 2000 ? 'bad' : 'warn');
  }

  // six signals with their source
  $('gEar').textContent = st.ear != null && st.face ? st.ear.toFixed(3) + (engine.base ? ` / ${engine.base.ear.toFixed(3)}` : '') : '–';
  $('gPerc').textContent = calib ? '–' : (st.perclos * 100).toFixed(1) + '%' + (st.perclosCoverage < CFG.perclosMinMs ? ' (' + t('baseline') + ')' : '');
  $('gMar').textContent = st.mar != null && st.face ? st.mar.toFixed(2) : '–';
  $('gHead').textContent = !calib && st.face && st.head ? `${t('h_' + st.head)} · Δp ${st.pitch.toFixed(2)} Δy ${st.yaw.toFixed(2)} ${Math.round(st.roll)}°` : '–';
  const hrS = SEN.hr ? SEN.hr.source : null;
  $('gHr').textContent = st.hr != null
    ? `${st.hr} ${t('bpm')}` + (st.hrDrop != null ? ` (${st.hrDrop > 0 ? '−' : ''}${(st.hrDrop * 100).toFixed(0)}%)` : ` (${t('baseline')})`)
    : (hrS ? t('stale') : t('nodata'));
  srcCell('gHrSrc', hrS === 'ble' ? 'src_ble' : hrS === 'manual' ? 'src_manual' : null);
  const spS = SEN.manualSpeed != null ? 'test' : SEN.gpsId !== null ? 'gps' : null;
  $('gSpd').textContent = st.speed != null ? `${Math.round(st.speed)} ${t('kmh')}` + (st.limit ? ` / ${st.limit}` : '') : t('nodata');
  srcCell('gSpdSrc', spS === 'test' ? 'src_test' : spS === 'gps' ? 'src_gps' : null);
  // data quality per signal
  // (each camera signal has its own quality; the weakest factor is named)
  const why = (...f) => { const [k, v] = f.filter(x => x[1] != null).sort((a, b) => a[1] - b[1])[0] || []; return v < 0.95 ? ' · ' + t(k) : ''; };
  const img = [[st.light > CFG.lightBright ? 'q_bright' : 'q_dark', st.lightQ], ['q_blur', st.sharpQ], ['q_small', st.sizeQ], ['q_lost', st.faceRatio]];
  const camTxt = (q, ...f) => !st.face ? '0%' : Math.round(q * 100) + '%' + why(...img, ...f);
  const qE = st.qEyes ?? st.camQ, qM = st.qMouth ?? st.camQ, wait = st.perclosCoverage < CFG.perclosMinMs;
  qCell('qEar', st.face || !calib ? camTxt(qE, ['q_turn', st.poseQ], ['q_noise', st.jitterQ]) : null, qE);
  qCell('qMar', st.face || !calib ? camTxt(qM, ['q_turn', st.poseQ]) : null, qM);
  qCell('qHead', calib ? null : camTxt(st.camQ), st.camQ);
  qCell('qPerc', calib ? null : wait ? t('q_wait') : Math.round(st.qPerclos * 100) + '%', wait ? 0 : st.qPerclos);
  qCell('qHr', st.hr != null ? '100%' : hrS ? '0%' : null, st.hr != null ? 1 : 0);
  qCell('qSpd', st.speedQ == null ? null : st.speedQ ? '100%' : '0%', st.speedQ);
  if (st.hrv != null) $('gHr').textContent += ` · ${t('hrv')} ${Math.round(st.hrv)} ms`;
  $('xBlink').textContent = calib ? '–' : st.blinkRate;
  $('xClosed').textContent = calib ? '–' : (st.closedFor / 1000).toFixed(1) + ' ' + t('sec');
  $('xYawn').textContent = calib ? '–' : st.yawns;
  $('xNod').textContent = calib ? '–' : st.nods;
  $('bFps').textContent = `${A.fps.toFixed(0)} FPS · ${A.del}`;
  $('bLight').textContent = A.light == null ? '' : `${t('light')}: ${A.light < 45 ? t('light_low') : A.light > 225 ? t('light_high') : t('light_ok')}`;
}
function resetLive() {        // nothing stale stays on screen after Stop
  A.st = null; A.fps = 0; A.light = null; A.sharp = null;
  ['risk', 'fat', 'dq', 'gEar', 'gPerc', 'gMar', 'gHead', 'gHr', 'gSpd', 'xBlink', 'xClosed', 'xYawn', 'xNod', 'labAv', 'labBv', 'labC0v', 'labCv'].forEach(id => $(id).textContent = '–');
  ['qEar', 'qPerc', 'qMar', 'qHead', 'qHr', 'qSpd'].forEach(id => qCell(id, null));
  ['labA', 'labB', 'labC0', 'labC'].forEach(id => $(id).style.width = '0');
  ['cDriver', 'cEyes', 'cYawn', 'cHead'].forEach(id => chip(id, '–'));
  $('risk').classList.add('nil');
  $('riskBar').style.width = '0'; $('lvName').textContent = ''; $('bFps').textContent = ''; $('bLight').textContent = '';
  srcCell('gHrSrc', SEN.hr ? (SEN.hr.source === 'ble' ? 'src_ble' : 'src_manual') : null);
  srcCell('gSpdSrc', SEN.manualSpeed != null ? 'src_test' : null);
}
function qCell(id, txt, q) {
  const c = $(id); c.textContent = txt == null ? '–' : txt;
  c.className = 'q' + (txt == null ? '' : q >= 0.8 ? ' ok' : ' lo');
}
function srcCell(id, key) { const c = $(id); c.textContent = t(key || 'src_none'); c.classList.toggle('none', !key); }

// ---------------------------------------------------------------- events, alerts list, session recording
const alerts = [];
function addEvent(key, lv, extra = {}) {
  const e = { ts: Date.now(), key, lv: lv || null, ...extra };
  alerts.unshift(e); if (alerts.length > 40) alerts.pop();
  if (A.session) A.session.events.push({ ts: e.ts, t: Math.round((performance.now() - A.session.t0) / 1000), key, lv: e.lv, ...extra });
  renderAlerts();
}
function evText(e) {
  if (e.key === 'ev_level') return t('ev_level', { lv: t('lv_' + e.lv) }) + (e.alert && !e.alert.startsWith('a_') ? ' — ' + t(e.alert) : '') +
    (e.reasons && e.reasons.length ? ' (' + e.reasons.map(r => t(r.key)).join(', ') + ')' : '') + (e.risk != null ? ` · Risk ${e.risk}` : '');
  return t(e.key);
}
function renderAlerts() {
  const ul = $('alerts');
  ul.innerHTML = alerts.length ? alerts.map(e => `<li><time>${new Date(e.ts).toLocaleTimeString(getLang())}</time>${e.lv ? `<span class="dot ${e.lv}"></span>` : ''}${esc(evText(e))}</li>`).join('')
    : `<li class="empty">${esc(t('noAlerts'))}</li>`;
}
function onEngineEvent(e, st) {
  switch (e.type) {
    case 'calibrated': addEvent('ev_calibrated'); log('baseline ' + JSON.stringify(e.base, (k, v) => typeof v === 'number' ? +v.toFixed(3) : v)); break;
    case 'yawn': addEvent('ev_yawn'); break;
    case 'nod': addEvent('ev_nod'); break;
    case 'microsleep': addEvent('ev_microsleep', 'red'); break;
    case 'faceLost': if (engine.calibrated) addEvent('ev_faceLost'); break;
    case 'level':
      if (e.to !== 'green') {
        addEvent('ev_level', e.to, { alert: e.alert, risk: e.risk, reasons: e.reasons });
        if (A.session) A.session[e.to]++;
      }
      break;
  }
}
function recordSample(st, now) {
  const s = A.session; if (!s || st.phase !== 'run' || now - s.lastSample < 1000) return;
  s.lastSample = now;
  const r2 = (v, k = 3) => v == null ? '' : +v.toFixed(k);
  s.samples.push([Math.round((now - s.t0) / 100) / 10, st.face ? 1 : 0, st.face ? r2(st.ear) : '', r2(st.perclos), st.eyeClosed ? 1 : 0, st.blinkRate,
    st.face ? r2(st.mar) : '', st.yawns, st.head || '', st.nods, st.hr ?? '', st.hr != null ? st.hrSource : '',
    st.speed != null ? Math.round(st.speed) : '', st.speed != null ? st.speedSource : '', st.limit || '',
    st.unknown ? '' : st.scoreA, st.unknown ? '' : st.scoreB, st.unknown ? '' : st.fatigue, st.unknown ? '' : st.risk, st.level, st.reasons.map(r => r.key.slice(2)).join('|'),
    st.dataQuality ?? '', st.hrv != null ? Math.round(st.hrv) : '', st.unknown ? 1 : 0, +A.fps.toFixed(1), A.del, A.errTotal || 0,
    st.unknown ? '' : st.scoreNow, r2(st.qEyes, 2), r2(st.qPerclos, 2), r2(st.qMouth, 2), r2(st.qHead, 2), A.light == null ? '' : Math.round(A.light), r2(st.sharpQ, 2)]);
  if (s.samples.length > 3 * 3600) s.samples.shift();
}
function finishSession() {
  const s = A.session; if (!s) return null;
  A.session = null;
  const num = v => typeof v === 'number';
  const risk = s.samples.map(r => r[18]).filter(num), fat = s.samples.map(r => r[17]).filter(num);
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const sum = {
    id: s.id, start: s.start, end: Date.now(), durMs: Date.now() - s.start, isTest: s.isTest, camera: s.camera,
    avgRisk: avg(risk) != null ? Math.round(avg(risk)) : null, maxRisk: risk.length ? Math.max(...risk) : null,
    avgFatigue: avg(fat) != null ? Math.round(avg(fat)) : null, yellow: s.yellow, red: s.red,
    microsleeps: s.events.filter(e => e.key === 'ev_microsleep').length, yawns: s.events.filter(e => e.key === 'ev_yawn').length,
    events: s.events.filter(e => e.lv || ['ev_yawn', 'ev_nod', 'ev_faceLost', 'ev_calibrated'].includes(e.key)),
    version: VERSION,
  };
  Store.saveSession(sum, s.samples);
  renderDash();
  return sum;
}
function showSummary(s) {
  const box = $('summary'); box.hidden = false;
  box.innerHTML = `<h2>${esc(t('sumTitle'))}</h2><div class="sumgrid">
    <div><small>${esc(t('dur'))}</small><b>${fmtDur(s.durMs)}</b></div>
    <div><small>${esc(t('avgRisk'))}</small><b>${s.avgRisk ?? '–'}</b></div>
    <div><small>${esc(t('maxRisk'))}</small><b>${s.maxRisk ?? '–'}</b></div>
    <div><small>${esc(t('yellowN'))}</small><b>${s.yellow}</b></div>
    <div><small>${esc(t('redN'))}</small><b>${s.red}</b></div></div>`;
}

// ---------------------------------------------------------------- test mode
$('tStart').onclick = async () => {
  A.testMeta = {
    participant: ($('tP').value || 'P?').replace(/[^\w-]/g, '').slice(0, 8) || 'P?',
    light: $('tL').value, glasses: $('tG').value, device: $('tD').value.slice(0, 40),
    touch: isTouch,
  };
  showTab('mon');
  $('testPrompt').hidden = false; A.testSeg = -1;
  $('tpStep').textContent = ''; $('tpText').textContent = t('t_wait'); $('tpCount').textContent = ''; $('tpBar').style.width = '0';
  window.scrollTo({ top: 0, behavior: 'smooth' });
  if (!A.run) { await start(); if (!A.run) { cancelTest(); return; } }
  else { engine.reset(); }                       // fresh calibration for a clean test
  if (A.session) A.session.isTest = true;
  speak('t_wait');
};
$('tpCancel').onclick = cancelTest;
function cancelTest() { A.test = null; A.testMeta = null; $('testPrompt').hidden = true; try { speechSynthesis.cancel(); } catch { } }
function testStep(st) {
  if (!A.test) {
    if (!engine.calibrated) { $('tpCount').textContent = st.calibLeft != null ? st.calibLeft : ''; return; }
    A.test = new TestRun(PROTOCOL); A.testSeg = -1;
  }
  const info = A.test.step(st);
  if (info.seg !== A.testSeg) {
    A.testSeg = info.seg; const g = PROTOCOL[info.seg];
    chime(); speak(g.key);
    $('tpStep').textContent = `${info.seg + 1} / ${PROTOCOL.length}`;
    $('tpText').textContent = t(g.key);
  }
  $('tpCount').textContent = Math.ceil(info.segLeft / 1000);
  $('tpBar').style.width = (info.progress * 100).toFixed(1) + '%';
  if (info.done) {
    const m = A.test.metrics(), meta = A.testMeta;
    Store.addTest({ id: Date.now().toString(36), date: Date.now(), ...meta, del: A.del, version: VERSION, metrics: m });
    A.test = null; A.testMeta = null;
    $('tpText').textContent = t('t_done'); $('tpCount').textContent = '✓';
    chime(); setTimeout(chime, 300); speak('t_done');
    setTimeout(() => { $('testPrompt').hidden = true; showTab('test'); }, 2500);
    renderTests();
  }
}

// ---------------------------------------------------------------- dashboard
let selSess = null;
function renderDash() {
  const ss = Store.sessions();
  const real = ss.filter(s => s.avgRisk != null);
  $('kN').textContent = ss.length;
  $('kT').textContent = fmtDur(ss.reduce((a, s) => a + s.durMs, 0));
  const tot = real.reduce((a, s) => a + s.durMs, 0);
  $('kA').textContent = tot ? Math.round(real.reduce((a, s) => a + s.avgRisk * s.durMs, 0) / tot) : '–';
  $('kR').textContent = ss.reduce((a, s) => a + (s.red || 0), 0);
  renderDashTests();
  const tb = $('sessTbl');
  if (!ss.length) { tb.innerHTML = `<tr><td class="empty">${esc(t('d_none'))}</td></tr>`; $('sessDetail').hidden = true; return; }
  tb.innerHTML = `<tr><th>${esc(t('d_date'))}</th><th>${esc(t('dur'))}</th><th>${esc(t('avgRisk'))}</th><th>${esc(t('maxRisk'))}</th><th><span class="dot yellow"></span>/<span class="dot red"></span></th><th></th></tr>` +
    ss.map(s => `<tr data-id="${s.id}" class="${s.id === selSess ? 'sel' : ''}"><td>${new Date(s.start).toLocaleString(getLang(), { dateStyle: 'short', timeStyle: 'short' })}${s.isTest ? ` <small>(${esc(t('d_testTag'))})</small>` : ''}</td>
      <td>${fmtDur(s.durMs)}</td><td>${s.avgRisk ?? '–'}</td><td>${s.maxRisk ?? '–'}</td><td>${s.yellow || 0} / ${s.red || 0}</td>
      <td><button class="alt" data-open="${s.id}">${esc(t('d_open'))}</button></td></tr>`).join('');
  tb.querySelectorAll('[data-open]').forEach(b => b.onclick = () => { selSess = b.dataset.open; renderDash(); $('sessDetail').scrollIntoView({ behavior: 'smooth' }); });
  const s = ss.find(x => x.id === selSess);
  $('sessDetail').hidden = !s;
  if (s) renderDetail(s);
}
function renderDetail(s) {
  $('sdTitle').textContent = new Date(s.start).toLocaleString(getLang()) + ' · ' + fmtDur(s.durMs);
  const samples = s.hasSamples ? Store.samples(s.id) : null;
  drawChart(samples);
  $('sdCsv').disabled = !samples;
  $('sdCsv').onclick = () => samples && download(`session-${s.id}.csv`, toCSV(SAMPLE_COLS, samples));
  $('sdEvCsv').disabled = !(s.events && s.events.length);
  $('sdEvCsv').onclick = () => download(`events-${s.id}.csv`, toCSV(['time', 't_s', 'event', 'level', 'risk', 'reasons'],
    (s.events || []).map(e => [new Date(e.ts).toISOString(), e.t ?? '', e.key.replace(/^ev_/, ''), e.lv || '', e.risk ?? '', (e.reasons || []).map(r => r.key.slice(2)).join('|')])));
  $('sdDel').onclick = () => { if (confirm(t('d_confirmDel'))) { Store.deleteSession(s.id); selSess = null; renderDash(); } };
  const ev = s.events || [];
  $('evTbl').innerHTML = ev.length ? `<tr><th>${esc(t('d_time'))}</th><th>${esc(t('d_event'))}</th></tr>` +
    ev.map(e => `<tr><td>${new Date(e.ts).toLocaleTimeString(getLang())}</td><td>${e.lv ? `<span class="dot ${e.lv}"></span>` : ''}${esc(evText(e))}</td></tr>`).join('')
    : `<tr><td class="empty">${esc(t('d_noEvents'))}</td></tr>`;
}
function drawChart(samples) {
  const c = $('chart'), dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth || 600, h = c.clientHeight || 200;
  c.width = w * dpr; c.height = h * dpr;
  const g = c.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
  const L = 36, R = 16, T = 16, B = 28, pw = w - L - R, ph = h - T - B;
  const y = v => T + ph * (1 - v / 100);
  const font = getComputedStyle(document.body).fontFamily, INK = '#edf3f7', MUTE = '#97adbf';
  // the same three bands as the live instrument; the risk line takes the colour of the band it is in
  const BANDS = [[0, 30.5, '63,207,115'], [30.5, 60.5, '247,183,51'], [60.5, 100, '255,90,95']];
  BANDS.forEach(([a, b, col]) => { g.fillStyle = `rgba(${col},.08)`; g.fillRect(L, y(b), pw, y(a) - y(b)); });
  g.strokeStyle = 'rgba(237,243,247,.08)'; g.lineWidth = 1;
  [30.5, 60.5].forEach(v => { const yy = Math.round(y(v)) + .5; g.beginPath(); g.moveTo(L, yy); g.lineTo(L + pw, yy); g.stroke(); });
  g.fillStyle = MUTE; g.font = `12px ${font}`; g.textAlign = 'right';
  [0, 30, 60, 100].forEach(v => g.fillText(v, L - 8, y(v) + 4));
  if (!samples || samples.length < 2) {           // wrap the message inside the plot
    g.textAlign = 'center'; g.fillStyle = MUTE; g.font = `13px ${font}`;
    const words = t('d_noSamples').split(' '), lines = []; let ln = '';
    for (const wd of words) { const tst = ln ? ln + ' ' + wd : wd; if (g.measureText(tst).width > pw - 32 && ln) { lines.push(ln); ln = wd; } else ln = tst; }
    if (ln) lines.push(ln);
    lines.forEach((l, k) => g.fillText(l, L + pw / 2, T + ph / 2 + (k - (lines.length - 1) / 2) * 18 + 4));
    return;
  }
  const t1 = samples[samples.length - 1][0], t0 = samples[0][0], x = s => L + pw * (s - t0) / Math.max(1, t1 - t0);
  for (let k = 0; k <= 4; k++) {
    const tt = t0 + (t1 - t0) * k / 4;
    g.textAlign = k === 0 ? 'left' : k === 4 ? 'right' : 'center';
    g.fillText(fmtDur(tt * 1000), x(tt), h - 8);
  }
  const line = (col, idx, wdt, dash) => {
    g.strokeStyle = col; g.lineWidth = wdt; g.lineJoin = 'round'; g.setLineDash(dash || []); g.beginPath();
    let pen = false;               // "not enough data" seconds are gaps, not zeros
    samples.forEach(r => { const v = r[idx]; if (typeof v !== 'number') { pen = false; return; } pen ? g.lineTo(x(r[0]), y(v)) : g.moveTo(x(r[0]), y(v)); pen = true; });
    g.stroke(); g.setLineDash([]);
  };
  line('rgba(151,173,191,.7)', 17, 1.25, [4, 3]);  // fatigue
  const LV = ['#3fcf73', '#f7b733', '#ff5a5f'];
  BANDS.forEach(([a, b], k) => {                   // risk, clipped band by band
    g.save(); g.beginPath(); g.rect(L, y(b), pw, y(a) - y(b)); g.clip(); line(LV[k], 18, 2); g.restore();
  });
  // legend, measured so it fits every language
  g.font = `12px ${font}`; g.textAlign = 'left';
  const rl = 'Risk Score', fl = t('fatigue'), sw = 18, gap = 6, sp = 16;
  const lw = sw + gap + g.measureText(rl).width + sp + sw + gap + g.measureText(fl).width;
  let lx = L + pw - lw - 8; const ly = T + 14;
  g.fillStyle = 'rgba(10,24,40,.8)'; g.fillRect(lx - 8, ly - 12, lw + 16, 18);
  LV.forEach((col, k) => { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(lx + k * 6, ly - 4); g.lineTo(lx + k * 6 + 6, ly - 4); g.stroke(); });
  lx += sw + gap; g.fillStyle = INK; g.fillText(rl, lx, ly); lx += g.measureText(rl).width + sp;
  g.strokeStyle = 'rgba(151,173,191,.85)'; g.lineWidth = 1.25; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + sw, ly - 4); g.stroke(); g.setLineDash([]);
  lx += sw + gap; g.fillStyle = MUTE; g.fillText(fl, lx, ly);
}
$('expAll').onclick = () => {
  const ss = Store.sessions(); if (!ss.length) return;
  download('sessions.csv', toCSV(['id', 'start', 'end', 'duration_s', 'avg_risk', 'max_risk', 'avg_fatigue', 'yellow_alerts', 'red_alerts', 'microsleeps', 'yawns', 'is_test', 'version'],
    ss.map(s => [s.id, new Date(s.start).toISOString(), new Date(s.end).toISOString(), Math.round(s.durMs / 1000), s.avgRisk, s.maxRisk, s.avgFatigue, s.yellow, s.red, s.microsleeps, s.yawns, s.isTest ? 1 : 0, s.version])));
};
$('expJson').onclick = () => download(`smart-driver-safety-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(Store.exportAll(), null, 1), 'application/json');
$('clearAll').onclick = () => {
  if (!confirm(t('d_confirmClear'))) return;
  Store.clearAll(); alerts.length = 0; SEN.limit = 0; $('limIn').value = '';
  selSess = null; renderAlerts(); renderDash(); renderTests();
};
window.addEventListener('resize', () => { if (selSess && $('v-dash').classList.contains('on')) renderDash(); });

$('dTestsGo').onclick = () => showTab('test');
function renderDashTests() {
  const rs = Store.tests(), tb = $('dTests');
  if (!rs.length) { tb.innerHTML = `<tr><td class="empty">${esc(t('t_none'))}</td></tr>`; return; }
  const a = aggregate(rs), ms = v => v == null ? '–' : (v / 1000).toFixed(2) + ' ' + t('sec');
  tb.innerHTML = `<tr><th>${esc(t('m_runs'))}</th><th>${esc(t('st_eyes'))} Acc</th><th>${esc(t('st_eyes'))} Recall</th><th>${esc(t('st_head'))} Acc</th><th>${esc(t('m_faRate'))}</th><th>${esc(t('m_lat'))}</th><th>FPS</th></tr>` +
    `<tr><td>${a.runs}</td><td>${pct(a.eyes.acc)}</td><td>${pct(a.eyes.rec)}</td><td>${pct(a.head.acc)}</td><td>${a.falseAlarmsPerMin == null ? '–' : a.falseAlarmsPerMin.toFixed(2)}</td><td>${ms(a.latencyMean)}</td><td>${a.fpsMean == null ? '–' : a.fpsMean.toFixed(1)}</td></tr>`;
}

// ---------------------------------------------------------------- test results
function renderTests() {
  const rs = Store.tests();
  const at = $('aggTbl'), rt = $('runTbl');
  if (!rs.length) { at.innerHTML = rt.innerHTML = `<tr><td class="empty">${esc(t('t_none'))}</td></tr>`; return; }
  const a = aggregate(rs);
  const row = (k, v) => `<tr><td>${esc(t(k))}</td><td>${v}</td></tr>`;
  const ms = v => v == null ? '–' : (v / 1000).toFixed(2) + ' ' + t('sec');
  at.innerHTML = `<tr><th>${esc(t('t_metric'))}</th><th>${esc(t('col_value'))}</th></tr>` +
    row('m_runs', a.runs) +
    `<tr><th colspan="2">${esc(t('m_eyes'))} — n=${a.eyes.n}</th></tr>` +
    row('m_acc', pct(a.eyes.acc)) + row('m_prec', pct(a.eyes.prec)) + row('m_rec', pct(a.eyes.rec)) + row('m_f1', pct(a.eyes.f1)) + row('m_fpr', pct(a.eyes.fpr)) +
    `<tr><th colspan="2">${esc(t('m_head'))} — n=${a.head.n}</th></tr>` +
    row('m_acc', pct(a.head.acc)) + row('m_prec', pct(a.head.prec)) + row('m_rec', pct(a.head.rec)) + row('m_fpr', pct(a.head.fpr)) +
    `<tr><th colspan="2">${esc(t('st_yawn'))} / ${esc(t('alertsTitle'))}</th></tr>` +
    row('m_yawn', `${a.yawn.found} / ${a.yawn.total} (${pct(a.yawn.total ? a.yawn.found / a.yawn.total : null)})`) + row('m_yawnFP', a.yawn.fp) +
    row('m_fa', a.falseAlarms) + row('m_faRate', a.falseAlarmsPerMin == null ? '–' : a.falseAlarmsPerMin.toFixed(2)) +
    row('m_lat', `${ms(a.latencyMean)} (max ${ms(a.latencyMax)})`) + row('m_missed', a.alarmsMissed) +
    row('m_fps', a.fpsMean == null ? '–' : a.fpsMean.toFixed(1)) +
    row('m_valid', pct(a.validRate)) + row('m_riskStd', a.riskCalmStd == null ? '–' : `σ ${a.riskCalmStd.toFixed(1)} · max ${a.riskCalmMax}`) +
    `<tr><th colspan="2">${esc(t('m_models'))}</th></tr>` +
    ['A', 'B', 'C0', 'C'].map(M => { const x = a.models[M]; return x.runs ? row('lab_' + M.toLowerCase(),
      `Acc ${pct(x.acc)} · Recall ${pct(x.rec)} · F1 ${pct(x.f1)} · ${esc(t('m_faHour'))}: ${x.falseAlarmsPerHour == null ? '–' : x.falseAlarmsPerHour.toFixed(1)} · ${esc(t('m_warnLat'))}: ${ms(x.latencyMean)} · ${esc(t('m_missed'))}: ${x.missed}`) : ''; }).join('');
  rt.innerHTML = `<tr><th>${esc(t('d_date'))}</th><th>ID</th><th>${esc(t('t_light'))}</th><th>${esc(t('t_glasses'))}</th><th>${esc(t('st_eyes'))} Acc/Rec</th><th>${esc(t('st_head'))} Acc</th><th>${esc(t('st_yawn'))}</th><th>${esc(t('m_fa'))}</th><th>${esc(t('m_lat'))}</th><th>FPS</th><th></th></tr>` +
    rs.map(r => { const m = r.metrics; return `<tr><td>${new Date(r.date).toLocaleString(getLang(), { dateStyle: 'short', timeStyle: 'short' })}</td><td>${esc(r.participant)}</td><td>${esc(t(r.light))}</td><td>${esc(t(r.glasses))}</td>
      <td>${pct(m.eyes.acc)} / ${pct(m.eyes.rec)}</td><td>${pct(m.head.acc)}</td><td>${m.yawn.found}/${m.yawn.total}${m.yawn.falsePos ? ' +' + m.yawn.falsePos + 'FP' : ''}</td><td>${m.falseAlarms}</td><td>${ms(m.alarmLatencyMs)}</td><td>${m.fps ? m.fps.toFixed(0) : '–'}</td>
      <td><button class="alt danger" data-del="${r.id}" aria-label="${esc(t('d_del'))}" title="${esc(t('d_del'))}">${ICON_DEL}</button></td></tr>`; }).join('');
  rt.querySelectorAll('[data-del]').forEach(b => b.onclick = () => { if (confirm(t('d_confirmDel'))) { Store.deleteTest(b.dataset.del); renderTests(); } });
}
$('tExp').onclick = () => {
  const rs = Store.tests(); if (!rs.length) return;
  const f = v => v == null ? '' : +v.toFixed(4);
  download('test-results.csv', toCSV(
    ['id', 'date', 'participant', 'lighting', 'glasses', 'device', 'delegate', 'version', 'frames', 'duration_s', 'fps', 'face_rate',
      'eye_tp', 'eye_fp', 'eye_fn', 'eye_tn', 'eye_accuracy', 'eye_precision', 'eye_recall', 'eye_f1', 'eye_fpr',
      'head_tp', 'head_fp', 'head_fn', 'head_tn', 'head_accuracy', 'head_precision', 'head_recall', 'head_fpr',
      'yawn_found', 'yawn_total', 'yawn_false', 'false_alarms', 'normal_minutes', 'alarm_latency_s',
      'valid_time', 'risk_calm_std', 'risk_calm_max',
      ...['A', 'B', 'C0', 'C'].flatMap(M => [`${M}_accuracy`, `${M}_recall`, `${M}_f1`, `${M}_false_alarms`, `${M}_false_alarms_per_h`, `${M}_warn_latency_s`])],
    rs.map(r => { const m = r.metrics; return [r.id, new Date(r.date).toISOString(), r.participant, r.light.slice(2), r.glasses.slice(2), r.device, r.del, r.version, m.frames, f(m.durationMs / 1000), f(m.fps), f(m.faceRate),
      m.eyes.tp, m.eyes.fp, m.eyes.fn, m.eyes.tn, f(m.eyes.acc), f(m.eyes.prec), f(m.eyes.rec), f(m.eyes.f1), f(m.eyes.fpr),
      m.head.tp, m.head.fp, m.head.fn, m.head.tn, f(m.head.acc), f(m.head.prec), f(m.head.rec), f(m.head.fpr),
      m.yawn.found, m.yawn.total, m.yawn.falsePos, m.falseAlarms, f(m.negMinutes), m.alarmLatencyMs == null ? '' : f(m.alarmLatencyMs / 1000),
      f(m.validRate), f(m.riskCalmStd), m.riskCalmMax ?? '',
      ...['A', 'B', 'C0', 'C'].flatMap(M => { const x = m.models && m.models[M];
        return x ? [f(x.acc), f(x.rec), f(x.f1), x.falseAlarms, f(x.falseAlarmsPerHour), x.latencyMs == null ? '' : f(x.latencyMs / 1000)] : ['', '', '', '', '', '']; })]; })));
};

// ---------------------------------------------------------------- boot
window.addEventListener('error', e => log('error: ' + e.message));
window.addEventListener('unhandledrejection', e => log('promise: ' + (e.reason && e.reason.message || e.reason)));
const set = Store.settings();
if (set.limit) { SEN.limit = set.limit; $('limIn').value = set.limit; }
$('camSw').disabled = true;
renderTexts();
if (NATIVE) $('tVid').hidden = true;        // the Android web view has no video picker
if (NATIVE) document.documentElement.classList.add('native');   // files are inside the APK: no service worker
else if ('serviceWorker' in navigator && window.isSecureContext && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(e => log('sw: ' + e.message));
}
if (window.speechSynthesis) speechSynthesis.getVoices();
// diagnostics hook for developers: open the page with ?debug to drive the app without a camera
if (new URLSearchParams(location.search).has('debug')) window.__sds = { A, SEN, engine, beginRun, stop, Store };
