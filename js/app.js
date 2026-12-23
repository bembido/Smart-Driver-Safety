// Smart Driver Safety — web application (camera, alerts, sensors, sessions, test mode)
import { Engine, CFG, EYE_R, EYE_L, rmssd, band } from './engine.js';
import { TestRun, PROTOCOL, aggregate } from './testmode.js';
import { t, tIn, setLang, getLang, detectLang, LANGS, LANG_NAMES } from './i18n.js';
import { Store, toCSV, download, SAMPLE_COLS } from './storage.js';
import { NATIVE, call, MP_FILES } from './native.js';
import { RoadMap, segments, TICK_COLS } from './roadmap.js';
import { D_LIMIT } from './threshold.js';
import { profileFits } from './profile.js';
import { PhoneTracker, pickPhone } from './phone.js';
import { MinuteLog, forecast } from './forecast.js';
import { VoiceQueue, Recs } from './voice.js';
import { parseHrCsv, compareHr, alignHr } from './watch.js';
import { initLab } from './lab.js';

const VERSION = '2.2.0';
const MP_URL = MP_FILES.lib, WASM = MP_FILES.wasm, MODEL = MP_FILES.model;

const $ = id => document.getElementById(id);
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isTouch = navigator.maxTouchPoints > 0 && matchMedia('(pointer:coarse)').matches;
const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error('Timeout: ' + label)), ms))]);
const fmtDur = ms => { const s = Math.round(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`; };
const pct = v => v == null ? '–' : (v * 100).toFixed(1) + '%';
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const ICON_OK = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9.5"/><path d="M7.6 12.4l3 3 5.8-6.4"/></svg>';
const ICON_DEL = '<svg class="bi" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.5h15M9.5 6.5V4.5h5v2M6.5 6.5l.9 13h9.2l.9-13M10.2 10.5v5.5M13.8 10.5v5.5"/></svg>';
function log(m) { const p = $('diagLog'); if (p) p.textContent += new Date().toLocaleTimeString() + '  ' + m + '\n'; console.log(m); }

// ---------------------------------------------------------------- state
const engine = new Engine();
const shadow = new Engine();             // same frames without the pulse: camera-only vs camera + watch
const A = {
  run: false, starting: false, stream: null, lm: null, mp: null, fsr: null, del: 'CPU',
  st: null, lastVT: -1, errN: 0, recovering: false, wake: null,
  devices: [], camIdx: -1, mirror: true,
  fps: 0, fpsN: 0, fpsT: 0, lightT: 0, light: null, uiT: 0,
  road: null, mins: null, det: null, hand: null, phoneLoad: null, phoneTr: new PhoneTracker(), phoneOut: null, phT: 0, phTurn: false, phErr: 0, phone: null, attOn: false,
  session: null, test: null, testMeta: null, testSeg: -1,
};
const OPT = { phoneOn: false, distOn: false, voiceOn: true, voiceLang: 'ui', routeKm: 0, ...Store.settings() };
const SEN = { hr: null, rr: [], bleDev: null, gps: null, gpsId: null, gpsErr: false, manualSpeed: null, limit: 0 };

// ---------------------------------------------------------------- i18n / render static texts
function renderTexts() {
  document.documentElement.lang = getLang();
  document.querySelectorAll('[data-i]').forEach(e => { e.textContent = t(e.dataset.i); });
  $('go').textContent = A.run || A.starting ? t('stop') : t('start');
  $('go').classList.toggle('stop', A.run);
  fillSelect($('tL'), ['l_day', 'l_room', 'l_dim', 'l_back', 'l_night'], 'l_room');
  fillSelect($('voiceLang'), ['vl_ui', 'vl_kk'], 'vl_' + OPT.voiceLang);
  fillSelect($('tG'), ['g_no', 'g_yes', 'g_sun'], 'g_no');
  $('ver').textContent = 'v' + VERSION;
  if (!A.run) { idleStatus(A.idleKey || 's_ready', A.idleSub === undefined ? 's_readySub' : A.idleSub, A.idleLv); if (!A.st) resetLive(); }
  else if (A.st) updateUI(A.st, true);
  renderAlerts(); renderDash(); renderTests(); renderLive(); lab.render();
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
  if (id === 'lab') lab.render();
}

// ---------------------------------------------------------------- sound, vibration, speech
let ctx = null, duck = false;
function tone(freq, dur, type = 'sine', gain = 0.3, when = 0) {
  if (!ctx) return;
  if (duck) gain *= 0.2;                 // the spoken warning must be heard over the siren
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
// cb: { start, end } (optional). Returns false when this device has no suitable voice.
function speak(key, lang = getLang(), cb = {}, only = false) {
  const text = tIn(lang, key);
  if (NATIVE) {                              // native text-to-speech reports no end: estimate it
    call('speak', text, lang, only ? text : tIn('ru', key)); cb.start && cb.start(); cb.end && setTimeout(cb.end, 800 + text.length * 75); return true;
  }
  try {
    if (!window.speechSynthesis) return false;
    speechSynthesis.cancel();
    const voices = speechSynthesis.getVoices();
    let v = null, vl = lang;
    for (const p of only ? [lang] : VOICE_LANG[lang]) { v = voices.find(x => x.lang.toLowerCase().startsWith(p)); if (v) { vl = p; break; } }
    if (!v && (voices.length || only)) return false;          // no suitable voice: rely on chimes + screen
    // no Kazakh voice: a Russian voice reads the Russian text instead of mispronouncing Kazakh
    const u = new SpeechSynthesisUtterance(tIn(vl, key));
    if (v) { u.voice = v; u.lang = v.lang; }
    if (cb.start) u.onstart = cb.start;
    if (cb.end) u.onend = u.onerror = cb.end;
    u.rate = 1.05; speechSynthesis.speak(u); return true;
  } catch { return false; }
}
// one spoken message: own Kazakh recording first, then a synthetic voice
let clip = null, sayId = 0;
function cutVoice() {
  sayId++; duck = false;
  if (clip) { clip.pause(); clip = null; }
  if (NATIVE) call('speakStop'); else try { speechSynthesis.cancel(); } catch { }
}
async function say(key, done, started, lang = OPT.voiceLang === 'kk' ? 'kk' : getLang(), only = false) {
  cutVoice(); const id = sayId;
  let over = false;
  const end = () => { if (over) return; over = true; if (id === sayId) duck = false; done && done(); };
  const start = () => { if (id === sayId) { duck = true; started && started(); } };
  const blob = lang === 'kk' ? await Recs.get(key).catch(() => null) : null;
  if (id !== sayId) { end(); return true; }
  setTimeout(end, 12000);                    // a browser that never reports the end must not block the queue
  if (blob) {
    const url = URL.createObjectURL(blob), a = clip = new Audio(url);
    a.onended = a.onerror = () => { URL.revokeObjectURL(url); end(); };
    try { await a.play(); start(); return true; } catch { URL.revokeObjectURL(url); }
    if (id !== sayId) return true;
  }
  const ok = speak(key, lang, { start, end }, only);
  if (!ok) end();
  return ok;
}
const voice = new VoiceQueue((k, done) => say(k, done), cutVoice);
const VOICE_FOR = { o_microsleep: 'v_eyes', o_distance: 'v_eyes', a_moderate: 'v_fatigue', a_high: 'v_fatigue', o_faceLost: 'v_face', o_faceLostLong: 'v_face', o_phone: 'v_phone' };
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
// link lost: "no data" at once, the old value leaves the calculation
function bleState(on) {
  SEN.ble = on; const s = $('ble').querySelector('[data-i]'); s.dataset.i = on ? 'bleOff' : 'ble'; s.textContent = t(s.dataset.i);
  if (!on) { if (SEN.hr && SEN.hr.source === 'ble') SEN.hr = null; SEN.rr = []; SEN.bleDev = null; }
}
function bleLost() { if (!SEN.ble) return; bleState(false); addEvent('ev_bleLost', 'yellow'); }
window.sdsNativeHrLost = bleLost;
$('ble').onclick = async () => {
  if (SEN.ble) { if (NATIVE) call('hrDisconnect'); else if (SEN.bleDev) SEN.bleDev.gatt.disconnect(); bleLost(); return; }
  if (NATIVE) {
    const r = await call('hrConnect');
    if (r === 'ok') { bleState(true); addEvent('ev_bleOn'); }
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
    dev.addEventListener('gattserverdisconnected', bleLost, { once: true });
    bleState(true); SEN.bleDev = dev; addEvent('ev_bleOn');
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

// ---------------------------------------------------------------- phone detection (optional: two more models)
function loadPhone() {
  if (A.det && A.hand) return Promise.resolve();
  return A.phoneLoad ??= (async () => {
    const make = async (T, path, del, o) => withTimeout(T.createFromOptions(A.fsr, { baseOptions: { modelAssetPath: path, delegate: del }, runningMode: 'VIDEO', ...o }), 90000, 'phone model');
    const any = async (T, path, o) => { try { return await make(T, path, A.del, o); } catch (e) { log(A.del + ' failed: ' + e.message); return make(T, path, 'CPU', o); } };
    try {
      A.det = await any(A.mp.ObjectDetector, MP_FILES.object, { scoreThreshold: 0.35, maxResults: 6, categoryAllowlist: ['cell phone', 'book', 'remote'] });
      A.hand = await any(A.mp.HandLandmarker, MP_FILES.hand, { numHands: 2 });
      A.phErr = 0; log('phone models ready');
    } catch (e) { log('phone models: ' + e.message); phoneOff(); }
    finally { A.phoneLoad = null; }
  })();
}
function phoneOff() {                        // the main monitoring goes on without it
  OPT.phoneOn = $('phoneOn').checked = false; A.phoneOut = null; A.phone = null; addEvent('ev_phoneFail');
}
function phoneStep(v, lm, now, W, H) {
  if (!OPT.phoneOn || !A.det || !A.hand) { A.phoneOut = null; A.phone = null; return; }
  if (now - A.phT < 200) return;             // the two models take turns, so the frame rate stays high
  A.phT = now;
  try {
    if (A.phTurn = !A.phTurn) {
      A.phone = pickPhone(A.det.detectForVideo(v, now).detections.map(d => ({ label: d.categories[0].categoryName, score: d.categories[0].score,
        x: d.boundingBox.originX, y: d.boundingBox.originY, w: d.boundingBox.width, h: d.boundingBox.height })));
    } else {
      const hands = A.hand.detectForVideo(v, now).landmarks.map(h => h.map(q => ({ x: q.x * W, y: q.y * H })));
      if (lm) A.faceBox = { x: Math.min(lm[234].x, lm[454].x), y: lm[10].y, w: Math.abs(lm[454].x - lm[234].x), h: lm[152].y - lm[10].y };
      A.phoneOut = A.phoneTr.observe(now, { phone: A.phone, hands, face: A.faceBox });
    }
    A.phErr = 0;
  } catch (e) { log('phone: ' + e.message); if (++A.phErr >= 5) phoneOff(); }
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
    if (OPT.phoneOn) loadPhone();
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
function resetEngines() { engine.reset(); shadow.reset(); }
function beginRun() {
  resetEngines(); setAlarm('green'); voice.reset(); cutVoice();
  A.road = new RoadMap(); A.mins = new MinuteLog(); A.phoneTr = new PhoneTracker(); A.phoneOut = null; A.phone = null; A.faceBox = null; A.attOn = A.phOn = false;
  const tr = A.stream && A.stream.getVideoTracks()[0];
  A.session = { id: Date.now().toString(36), start: Date.now(), t0: performance.now(), samples: [], events: [], lastSample: 0,
    yellow: 0, red: 0, isTest: !!A.testMeta, participant: lab.participant(), camera: ((tr && tr.label) || '').slice(0, 40) };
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
  stopGPS(); setAlarm('green'); voice.reset(); cutVoice(); lab.stopped();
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
  try { await openCamera(); resetEngines(); A.lastVT = -1; } catch (e) { log('switch: ' + e.message); }
};
document.addEventListener('visibilitychange', () => {
  if (!A.run) return;
  if (document.hidden) {
    addEvent('ev_hidden', 'yellow'); caution();
    if (A.test) cancelTest();
  } else {
    engine.resume(); shadow.resume(); if (A.road) A.road.last = null; if (A.mins) A.mins.last = null; requestWake(); A.lastVT = -1; requestAnimationFrame(loop);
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
  phoneStep(v, lm, now, W, H);
  const input = { t: now, lm, hr: SEN.hr, speed: speedInput(), limit: SEN.limit, light: A.light,
    distLimit: OPT.distOn ? D_LIMIT : 0, phone: !!(A.phoneOut && A.phoneOut.use) };
  const st = engine.update(input);
  shadow.update({ ...input, hr: null });
  handleState(st, lm, now, v);
  drawOverlay(lm, st, W, H);
}
// everything that follows from one engine state
function handleState(st, lm, now, v) {
  st.hrv = hrvNow();
  A.st = st;

  // fps / light
  A.fpsN++; if (now - A.fpsT >= 1000) { A.fps = A.fpsN * 1000 / (now - A.fpsT); A.fpsN = 0; A.fpsT = now; }
  if (v && now - A.lightT >= 1000) { A.lightT = now; A.light = measureLight(v); }

  for (const e of st.events) onEngineEvent(e, st);
  setAlarm(st.level);
  if (A.session) {
    const n = A.road.ticks.length, m = A.mins.rows.length;
    A.road.push(st, now, A.session.t0); A.mins.push(st, now);
    if (A.road.ticks.length !== n || A.mins.rows.length !== m) renderLive();
  }
  st.attention = OPT.phoneOn && PhoneTracker.attention(st);
  if (st.attention && !A.attOn) addEvent('ev_attention');
  if (st.phoneUse && !A.phOn) addEvent('ev_phone', 'yellow');
  A.attOn = st.attention; A.phOn = st.phoneUse;
  // the guided test has its own voice; a level that is only held for 3 s has no cause any more
  if (OPT.voiceOn && !A.test && !A.testMeta && st.level === st.target && VOICE_FOR[st.alert]) voice.request(VOICE_FOR[st.alert], now);
  lab.frame(st, lm, now, v);
  recordSample(st, now);
  if (A.testMeta || A.test) testStep(st);
  if (now - A.uiT >= 100) { A.uiT = now; updateUI(st); }
}

// ---------------------------------------------------------------- overlay & light
const ov = $('ov'), octx = ov.getContext('2d');
function clearOverlay() { octx.clearRect(0, 0, ov.width, ov.height); }
function drawOverlay(p, st, W, H) {
  if (ov.width !== W || ov.height !== H) { ov.width = W; ov.height = H; }
  octx.clearRect(0, 0, W, H);
  if (!$('ovOn').checked) return;
  const r = Math.max(1, W / 400);
  if (A.phone) { octx.strokeStyle = '#f7b733'; octx.lineWidth = 2 * r; octx.strokeRect(A.phone.x, A.phone.y, A.phone.w, A.phone.h); }
  if (!p) return;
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
const lc = document.createElement('canvas'); lc.width = 32; lc.height = 24;
const lctx = lc.getContext('2d', { willReadFrequently: true });
function measureLight(v) {
  try {
    lctx.drawImage(v, 0, 0, 32, 24);
    const d = lctx.getImageData(0, 0, 32, 24).data; let s = 0;
    for (let i = 0; i < d.length; i += 4) s += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    return s / (d.length / 4);
  } catch { return null; }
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

  // Research Lab: three models on the same frames
  for (const [M, v] of [['A', st.scoreA], ['B', st.scoreB], ['C', st.fatigue]]) {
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
  const camTxt = !st.face ? '0%' : Math.round(st.camQ * 100) + '%' + (st.lightQ < 1 ? ' · ' + t('q_dark') : '');
  qCell('qEar', st.face || !calib ? camTxt : null, st.camQ);
  qCell('qMar', st.face || !calib ? camTxt : null, st.camQ);
  qCell('qHead', calib ? null : camTxt, st.camQ);
  qCell('qPerc', calib ? null : st.perclosCoverage < CFG.perclosMinMs ? t('q_wait') : camTxt, st.perclosCoverage < CFG.perclosMinMs ? 0 : st.camQ);
  const hrQ = st.hr == null ? 0 : hrS === 'manual' ? CFG.manualHrQ : 1;   // the same weight the engine uses
  qCell('qHr', hrS ? Math.round(hrQ * 100) + '%' : null, hrQ);
  qCell('qSpd', st.speedQ == null ? null : st.speedQ ? '100%' : '0%', st.speedQ);
  if (st.hrv != null) $('gHr').textContent += ` · ${t('hrv')} ${Math.round(st.hrv)} ms`;
  $('xClosedM').textContent = calib || st.closedM == null ? '–' : st.closedM.toFixed(1) + ' ' + t('m');
  $('xPhone').textContent = !OPT.phoneOn ? t('ph_off') : !A.phoneOut ? t('q_wait') : t('ph_' + A.phoneOut.state);
  $('xBlink').textContent = calib ? '–' : st.blinkRate;
  $('xClosed').textContent = calib ? '–' : (st.closedFor / 1000).toFixed(1) + ' ' + t('sec');
  $('xYawn').textContent = calib ? '–' : st.yawns;
  $('xNod').textContent = calib ? '–' : st.nods;
  $('bFps').textContent = `${A.fps.toFixed(0)} FPS · ${A.del}`;
  $('bLight').textContent = A.light == null ? '' : `${t('light')}: ${A.light < 45 ? t('light_low') : A.light > 225 ? t('light_high') : t('light_ok')}`;
}
function resetLive() {        // nothing stale stays on screen after Stop
  A.st = null; A.fps = 0; A.light = null;
  ['risk', 'fat', 'dq', 'gEar', 'gPerc', 'gMar', 'gHead', 'gHr', 'gSpd', 'xBlink', 'xClosed', 'xYawn', 'xNod', 'xClosedM', 'xPhone', 'labAv', 'labBv', 'labCv'].forEach(id => $(id).textContent = '–');
  ['qEar', 'qPerc', 'qMar', 'qHead', 'qHr', 'qSpd'].forEach(id => qCell(id, null));
  ['labA', 'labB', 'labC'].forEach(id => $(id).style.width = '0');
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
  if (A.session) A.session.events.push({ ts: e.ts, t: Math.round((performance.now() - A.session.t0) / 1000), key, lv: e.lv, ...(A.st && A.st.speed != null && A.road ? { km: +A.road.km.toFixed(3) } : {}), ...extra });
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
    case 'calibrated': {
      const p = lab.profile();
      if (p && profileFits(p, e.base.ear)) { engine.base.ear = p.ear; if (shadow.base) shadow.base.ear = p.ear; log('personal profile: EAR ' + p.ear.toFixed(3)); }
      else if (p) log('personal profile does not fit this camera: calibration is used');
    }
      addEvent('ev_calibrated'); log('baseline ' + JSON.stringify(e.base, (k, v) => typeof v === 'number' ? +v.toFixed(3) : v)); break;
    case 'yawn': addEvent('ev_yawn'); break;
    case 'nod': addEvent('ev_nod'); break;
    case 'microsleep': addEvent('ev_microsleep', 'red'); break;
    case 'distance': addEvent('ev_distance', 'red'); break;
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
    st.hr != null ? r2((now - SEN.hr.t) / 1000, 1) : '', A.road && st.speed != null ? r2(A.road.km) : '', st.closedM ? r2(st.closedM, 1) : '', st.phoneUse ? 1 : 0, st.attention ? 1 : 0]);
  if (s.samples.length > 3 * 3600) s.samples.shift();
}
function finishSession() {
  const s = A.session; if (!s) return null;
  A.session = null;
  A.road.flush(performance.now(), s.t0);
  const num = v => typeof v === 'number';
  const risk = s.samples.map(r => r[18]).filter(num), fat = s.samples.map(r => r[17]).filter(num);
  const avg = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  const sum = {
    id: s.id, start: s.start, end: Date.now(), durMs: Date.now() - s.start, isTest: s.isTest, camera: s.camera,
    avgRisk: avg(risk) != null ? Math.round(avg(risk)) : null, maxRisk: risk.length ? Math.max(...risk) : null,
    avgFatigue: avg(fat) != null ? Math.round(avg(fat)) : null, yellow: s.yellow, red: s.red,
    microsleeps: s.events.filter(e => e.key === 'ev_microsleep').length, yawns: s.events.filter(e => e.key === 'ev_yawn').length,
    events: s.events.filter(e => e.lv || ['ev_yawn', 'ev_nod', 'ev_faceLost', 'ev_calibrated', 'ev_attention'].includes(e.key)),
    version: VERSION, participant: s.participant, routeKm: OPT.routeKm, distKm: +A.road.km.toFixed(2), map: A.road.ticks, minutes: A.mins.rows,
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
  else { resetEngines(); }                       // fresh calibration for a clean test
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
    $('tpText').textContent = t('t_done'); $('tpCount').innerHTML = ICON_OK;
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
  mapHtml($('sdMap'), s.map || [], s.events || [], s.routeKm);
  $('sdMapCsv').disabled = !(s.map && s.map.length);
  $('sdMapCsv').onclick = () => download(`map-${s.id}.csv`, toCSV(TICK_COLS, s.map));
  if (A.watchFor !== s.id) { $('sdWatchOut').textContent = ''; $('sdWatch').value = ''; }
  $('sdWatch').onchange = e => importWatch(s, samples, e.target.files[0]);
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
// watch CSV recorded without a direct link: compared with the camera data after the trial
async function importWatch(s, samples, file) {
  if (!file) return;
  A.watchFor = s.id; const out = $('sdWatchOut');
  const all = parseHrCsv(await file.text()), rows = all.filter(r => r.t >= s.start - 10000 && r.t <= s.end + 10000);
  if (!rows.length) { out.textContent = t(all.length ? 'w_noOverlap' : 'w_bad'); return; }
  const c = compareHr(rows);
  out.textContent = c ? t('w_result', { b: Math.round(c.base), l: Math.round(c.last), d: (c.change > 0 ? '+' : c.change < 0 ? '−' : '') + Math.abs(c.change * 100).toFixed(0) }) : t('w_short', { n: rows.length });
  if (samples) {
    const hr = alignHr(rows, s.start, samples.map(r => r[0]));
    const b = document.createElement('button'); b.className = 'alt'; b.textContent = t('w_csv');
    b.onclick = () => download(`session-watch-${s.id}.csv`, toCSV([...SAMPLE_COLS, 'watch_hr_bpm'], samples.map((r, i) => [...Array.from({ length: SAMPLE_COLS.length }, (_, k) => r[k] ?? ''), hr[i]])));
    out.append(document.createElement('br'), b);
  }
}

// ---------------------------------------------------------------- fatigue map + forecast
const SIGN = {                               // shape as well as colour
  green: '<circle cx="12" cy="12" r="9"/>', yellow: '<path d="M12 3 22 20.5H2z"/>',
  red: '<path d="M10 2.5h4l-.7 12h-2.6z"/><circle cx="12" cy="19" r="2.3"/>',
  nodata: '<path d="M8 8.5a4 4 0 1 1 6 3.5c-1.4.8-2 1.6-2 3.2" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/><circle cx="12" cy="20" r="1.9"/>',
};
const sign = s => `<svg class="sg ${s}" viewBox="0 0 24 24" width="24" height="24" fill="currentColor" aria-hidden="true">${SIGN[s]}</svg>`;
const DANGER = e => ['ev_microsleep', 'ev_distance', 'ev_phone'].includes(e.key) ||
  (e.key === 'ev_level' && e.lv === 'red' && !['o_microsleep', 'o_distance'].includes(e.alert));   // those are already counted above
function mapHtml(el, ticks, events, routeKm) {
  const segs = segments(ticks, events.filter(DANGER), routeKm || 0);
  if (!segs.length) { el.innerHTML = `<p class="note">${esc(t(ticks.length ? 'map_noSpeed' : 'map_empty'))}</p>`; return; }
  const laps = [...new Set(segs.map(s => s.lap))];
  el.innerHTML = laps.map(l => (routeKm > 0 ? `<h3>${esc(t('map_lap', { n: l + 1 }))}</h3>` : '') + `<ol class="road">` + segs.filter(s => s.lap === l).map(s => {
    const lv = t(s.state === 'nodata' ? 'map_nodata' : 'lv_' + s.state);
    return `<li>${sign(s.state)}<b>${s.avg ?? '–'}</b><small>${s.seg}–${s.seg + 1} ${esc(t('km'))}</small><small>${esc(t('map_max'))} ${s.max ?? '–'}</small>` +
      `<span class="tk">${s.ticks.map(x => `<i class="${x[2] == null ? 'nodata' : band(x[2])}"></i>`).join('')}</span>` +
      (s.events.length ? `<small class="ev">${esc(t('map_events', { n: s.events.length }))}</small>` : '') + `<span class="vh">${esc(lv)}</span></li>`;
  }).join('') + '</ol>').join('') + `<p class="legend">${['green', 'yellow', 'red', 'nodata'].map(k => `<span>${sign(k)}${esc(t(k === 'nodata' ? 'map_nodata' : 'lv_' + k))}</span>`).join('')}</p>`;
}
function renderLive() {
  mapHtml($('mapLive'), A.road ? A.road.ticks : [], A.session ? A.session.events : [], OPT.routeKm);
  const fc = forecast(A.run && A.mins ? A.mins.rows : [], lab.model()), box = $('fcBox');
  if (fc.need) { box.innerHTML = `<p class="note">${esc(A.run ? t('fc_wait', { n: fc.need }) : t('fc_idle'))}</p>`; return; }
  const cell = (h, v, m) => `<div><small>${esc(h)}</small><b><span class="dot ${band(v)}"></span>${v}</b><small>${esc(m)}</small></div>`;
  box.innerHTML = `<div class="sumgrid">${cell(t('fc_now'), fc.now, '')}${fc.out.map(o => cell(t('fc_in', { n: o.h }), o.v, t('fc_' + o.method))).join('')}</div>`;
}

function drawChart(samples) {
  const c = $('chart'), dpr = window.devicePixelRatio || 1;
  const w = c.clientWidth || 600, h = c.clientHeight || 200;
  c.width = w * dpr; c.height = h * dpr;
  const g = c.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, w, h);
  const L = 36, R = 16, T = 16, B = 28, pw = w - L - R, ph = h - T - B;
  const y = v => T + ph * (1 - v / 100);
  const font = getComputedStyle(document.body).fontFamily, INK = '#eceef0', MUTE = '#9ba1a8';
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
  line('rgba(155,161,168,.7)', 17, 1.25, [4, 3]);  // fatigue
  const LV = ['#3fcf73', '#f7b733', '#ff5a5f'];
  BANDS.forEach(([a, b], k) => {                   // risk, clipped band by band
    g.save(); g.beginPath(); g.rect(L, y(b), pw, y(a) - y(b)); g.clip(); line(LV[k], 18, 2); g.restore();
  });
  // legend, measured so it fits every language
  g.font = `12px ${font}`; g.textAlign = 'left';
  const rl = 'Risk Score', fl = t('fatigue'), sw = 18, gap = 6, sp = 16;
  const lw = sw + gap + g.measureText(rl).width + sp + sw + gap + g.measureText(fl).width;
  let lx = L + pw - lw - 8; const ly = T + 14;
  g.fillStyle = 'rgba(10,11,13,.8)'; g.fillRect(lx - 8, ly - 12, lw + 16, 18);
  LV.forEach((col, k) => { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(lx + k * 6, ly - 4); g.lineTo(lx + k * 6 + 6, ly - 4); g.stroke(); });
  lx += sw + gap; g.fillStyle = INK; g.fillText(rl, lx, ly); lx += g.measureText(rl).width + sp;
  g.strokeStyle = 'rgba(155,161,168,.85)'; g.lineWidth = 1.25; g.setLineDash([4, 3]); g.beginPath(); g.moveTo(lx, ly - 4); g.lineTo(lx + sw, ly - 4); g.stroke(); g.setLineDash([]);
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
  Store.clearAll(); Recs.clear().catch(() => { }); Object.assign(OPT, { phoneOn: false, distOn: false, voiceOn: true, voiceLang: 'ui', routeKm: 0 }); showOpts(); lab.reload(); alerts.length = 0; SEN.limit = 0; $('limIn').value = '';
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
    ['A', 'B', 'C'].map(M => { const x = a.models[M]; return x.runs ? row('lab_' + M.toLowerCase(),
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
      ...['A', 'B', 'C'].flatMap(M => [`${M}_accuracy`, `${M}_recall`, `${M}_f1`, `${M}_false_alarms`, `${M}_false_alarms_per_h`, `${M}_warn_latency_s`])],
    rs.map(r => { const m = r.metrics; return [r.id, new Date(r.date).toISOString(), r.participant, r.light.slice(2), r.glasses.slice(2), r.device, r.del, r.version, m.frames, f(m.durationMs / 1000), f(m.fps), f(m.faceRate),
      m.eyes.tp, m.eyes.fp, m.eyes.fn, m.eyes.tn, f(m.eyes.acc), f(m.eyes.prec), f(m.eyes.rec), f(m.eyes.f1), f(m.eyes.fpr),
      m.head.tp, m.head.fp, m.head.fn, m.head.tn, f(m.head.acc), f(m.head.prec), f(m.head.rec), f(m.head.fpr),
      m.yawn.found, m.yawn.total, m.yawn.falsePos, m.falseAlarms, f(m.negMinutes), m.alarmLatencyMs == null ? '' : f(m.alarmLatencyMs / 1000),
      f(m.validRate), f(m.riskCalmStd), m.riskCalmMax ?? '',
      ...['A', 'B', 'C'].flatMap(M => { const x = m.models && m.models[M];
        return x ? [f(x.acc), f(x.rec), f(x.f1), x.falseAlarms, f(x.falseAlarmsPerHour), x.latencyMs == null ? '' : f(x.latencyMs / 1000)] : ['', '', '', '', '', '']; })]; })));
};

// ---------------------------------------------------------------- boot
const lab = initLab({ A, engine, shadow, start, say, cut: cutVoice, ensureAudio,
  sounds: { v_eyes: () => siren(), v_fatigue: () => caution(), v_face: () => chime() },
  phoneReady: () => OPT.phoneOn, phoneReset: () => { A.phoneTr = new PhoneTracker(); A.phoneOut = null; },
  changed: () => { selSess = null; renderDash(); renderTests(); } });
function showOpts() {
  for (const k of ['phoneOn', 'distOn', 'voiceOn']) $(k).checked = OPT[k];
  $('routeKm').value = OPT.routeKm || ''; $('voiceLang').value = 'vl_' + OPT.voiceLang;
}
for (const k of ['phoneOn', 'distOn', 'voiceOn']) $(k).onchange = e => {
  OPT[k] = e.target.checked; Store.saveSettings({ [k]: OPT[k] });
  if (k === 'phoneOn' && OPT[k] && A.run) loadPhone();
  if (k === 'voiceOn' && !OPT[k]) { voice.reset(); cutVoice(); }
};
$('voiceLang').onchange = e => { OPT.voiceLang = e.target.value.slice(3); Store.saveSettings({ voiceLang: OPT.voiceLang }); };
$('routeKm').onchange = e => { const v = +e.target.value; OPT.routeKm = v >= 1 ? v : 0; if (!OPT.routeKm) e.target.value = ''; Store.saveSettings({ routeKm: OPT.routeKm }); renderLive(); };
window.addEventListener('error', e => log('error: ' + e.message));
window.addEventListener('unhandledrejection', e => log('promise: ' + (e.reason && e.reason.message || e.reason)));
const set = Store.settings();
if (set.limit) { SEN.limit = set.limit; $('limIn').value = set.limit; }
$('camSw').disabled = true;
renderTexts(); showOpts();
if (NATIVE) document.documentElement.classList.add('native');   // files are inside the APK: no service worker
else if ('serviceWorker' in navigator && window.isSecureContext && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').catch(e => log('sw: ' + e.message));
}
if (window.speechSynthesis) speechSynthesis.getVoices();
// diagnostics hook for developers: open the page with ?debug to drive the app without a camera
if (new URLSearchParams(location.search).has('debug')) window.__sds = { A, SEN, OPT, engine, shadow, beginRun, stop, Store, lab, handleState, renderLive, voice };
