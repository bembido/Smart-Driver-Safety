// "Experiments" tab: the student research tasks of the guide (profile, labelled trial, phone, night
// camera, voice vs beep, threshold table, forecast training). The live monitoring stays in app.js.
import { CFG, median } from './engine.js';
import { t, tIn, getLang } from './i18n.js';
import { Store, toCSV, download } from './storage.js';
import { cases, D_LIMIT } from './threshold.js';
import { BaselineTrial, buildProfile, TRIAL_MS, ClosureDetector, LevelIntervals, scoreAlarms, eyeBox, eyesVisible, stdOf } from './profile.js';
import { PHONE_ACTIONS, phoneOk, PhoneTracker } from './phone.js';
import { MSG, Recs } from './voice.js';
import { evaluate, usable, HORIZONS, MIN_COLS } from './forecast.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const f = (v, k = 1) => v == null ? '–' : (+v).toFixed(k);
const code = s => String(s || '').replace(/[^\w-]/g, '').slice(0, 8).toUpperCase();
const table = (head, rows) => rows.length ? `<tr>${head.map(h => `<th>${esc(h)}</th>`).join('')}</tr>` + rows.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')
  : `<tr><td class="empty">${esc(t('x_none'))}</td></tr>`;
const ATTEMPT_MS = 6000, REACT_N = 12;
const EVENTS = ['v_eyes', 'v_fatigue', 'v_face'];

// ctx: { A, engine, shadow, start, say, sounds, ensureAudio, phoneReady }
export function initLab(ctx) {
  const { A } = ctx;
  let L = Store.lab(), X = null, R = null, recKeys = new Set(), recorder = null;
  const save = () => { if (!Store.saveLab(L)) alert(t('x_full')); };
  const mine = k => (L[k] || []).filter(x => x.p === L.participant);
  const add = (k, v) => { L[k] = [...(L[k] || []), { p: L.participant, date: Date.now(), ...v }].slice(-300); save(); };
  const profile = () => buildProfile(mine('trials'));
  const say = (id, key, p) => { $(id).textContent = key ? t(key, p) : ''; };

  // ---- participant
  $('xP').value = L.participant || ''; $('xOk').checked = !!L.consent;
  $('xP').onchange = e => { e.target.value = L.participant = code(e.target.value); L.consent = $('xOk').checked = false; save(); render(); };  // consent is personal
  $('xOk').onchange = e => { L.consent = e.target.checked; save(); };
  $('xDel').onclick = () => {
    if (!L.participant || !confirm(t('x_delAsk', { p: L.participant }))) return;
    const p = L.participant;
    for (const k of ['trials', 'labelled', 'phone', 'night', 'react']) L[k] = (L[k] || []).filter(x => x.p !== p);
    delete L.model;                                     // it may have learned from the deleted recordings
    L.consent = $('xOk').checked = false; save(); Store.deleteParticipant(p); render(); ctx.changed();
  };
  const allowed = () => { if (L.participant && L.consent) return true; alert(t('x_need')); $('xP').focus(); return false; };

  // ---- one experiment at a time, driven by frame()
  async function begin(kind, msg, data) {
    if (X || R || !allowed()) return false;
    X = { kind, msg, t0: null, ...data }; render(); say(msg, 'x_wait');
    if (!A.run) await ctx.start();
    if (!A.run) { X = null; say(msg, 's_failed'); render(); return false; }
    return true;
  }
  function end(key, p) { const m = X.msg; X = null; render(); say(m, key, p); }

  const cv = document.createElement('canvas'); cv.width = 48; cv.height = 16;
  const g = cv.getContext('2d', { willReadFrequently: true });
  function contrast(v, lm) {
    const b = eyeBox(lm); g.drawImage(v, b.x, b.y, b.w, b.h, 0, 0, 48, 16);
    const d = g.getImageData(0, 0, 48, 16).data, a = [];
    for (let i = 0; i < d.length; i += 4) a.push(0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]);
    return stdOf(a);
  }
  function frame(st, lm, now, video) {
    if (st.ear != null && $('v-lab').classList.contains('on')) {
      const pr = profile(); $('xRatio').textContent = pr ? `EAR ${st.ear.toFixed(2)} / ${pr.ear.toFixed(2)} = ${Math.round(100 * st.ear / pr.ear)}%` : '';
    }
    if (!X || st.phase !== 'run') return;
    X.t0 ??= now; const el = now - X.t0;
    if (X.kind === 'base') {
      X.tr.push(st, ctx.engine.base); say(X.msg, 'x_left', { n: Math.ceil((TRIAL_MS - el) / 1000) });
      if (el >= TRIAL_MS) { const r = X.tr.result(); if (r) add('trials', r); end(r ? 'x_saved' : 'x_little'); }
    } else if (X.kind === 'label') {
      X.fixed ??= new ClosureDetector(CFG.fixedEarClosed);
      X.own ??= new ClosureDetector((profile()?.ear ?? ctx.engine.base.ear) * CFG.eyeCloseRatio);
      const e = st.face ? st.ear : null; X.fixed.push(now, e); X.own.push(now, e);
      X.full.push(now, st.level); X.cam.push(now, ctx.shadow.level); X.hr ||= st.hrDrop != null; X.last = now;
      say(X.msg, 'x_rec', { n: Math.floor(el / 1000), k: X.marks.length });
    } else if (X.kind === 'phone') {
      if (el >= ATTEMPT_MS) {
        const a = PHONE_ACTIONS.find(q => q.key === X.action), r = { phone: X.use, attention: X.att }, ok = phoneOk(a, r);
        add('phone', { action: a.key, angle: X.angle, ...r, ok }); end(ok ? 'x_right' : 'x_wrong'); return;
      }
      X.use ||= !!(A.phoneOut && A.phoneOut.use); X.att ||= PhoneTracker.attention(st);
      say(X.msg, 'x_left', { n: Math.ceil((ATTEMPT_MS - el) / 1000) });
    } else if (X.kind === 'night') {
      X.n++; if (lm && eyesVisible(lm, contrast(video, lm))) X.vis++;
      say(X.msg, 'x_left', { n: Math.ceil((60000 - el) / 1000) });
      if (el >= 60000) { const pct = 100 * X.vis / X.n; add('night', { cam: X.cam, light: X.light, lux: X.lux, n: X.n, vis: X.vis, pct }); end('x_saved'); }
    }
  }
  function stopped() { if (X) { X.kind === 'label' && X.last ? finishLabel() : end('x_cancel'); } }

  $('xBase').onclick = () => begin('base', 'xBaseMsg', { tr: new BaselineTrial() });
  $('xUse').checked = !!L.useProfile; $('xUse').onchange = e => { L.useProfile = e.target.checked; save(); };

  // ---- labelled trial: the observer holds the button while a dangerous event lasts
  $('xLab').onclick = () => X && X.kind === 'label' ? (X.last ? finishLabel() : end('x_cancel'))
    : begin('label', 'xLabMsg', { marks: [], open: null, full: new LevelIntervals(), cam: new LevelIntervals(), hr: false });
  const down = () => { if (X && X.kind === 'label' && X.t0 != null && X.open == null) { X.open = performance.now(); $('xMark').classList.add('on'); } };
  const up = () => { if (X && X.open != null) { X.marks.push([X.open, performance.now()]); X.open = null; } $('xMark').classList.remove('on'); };
  $('xMark').addEventListener('pointerdown', e => { e.preventDefault(); try { $('xMark').setPointerCapture(e.pointerId); } catch { } down(); });
  for (const n of ['pointerup', 'pointercancel', 'blur']) $('xMark').addEventListener(n, up);
  $('xMark').addEventListener('keydown', e => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); down(); } });
  $('xMark').addEventListener('keyup', up);
  function finishLabel() {
    up(); const ms = X.last - X.t0, s = d => scoreAlarms(d.iv, X.marks, ms);
    add('labelled', { ms, fixed: s(X.fixed), own: s(X.own), cam: s(X.cam), full: X.hr ? s(X.full) : null, byProfile: !!profile() });
    end('x_saved');
  }

  // ---- phone attempts, night camera
  $('xPh').onclick = async () => {
    if (!allowed()) return;
    if (!ctx.phoneReady()) { alert(t('x_phOff')); return; }
    if (await begin('phone', 'xPhMsg', { action: $('xPhA').value, angle: $('xPhC').value.slice(0, 20), use: false, att: false })) ctx.phoneReset();
  };
  $('xNi').onclick = () => begin('night', 'xNiMsg', { cam: $('xNiC').value, light: $('xNiL').value, lux: $('xNiX').value === '' ? null : +$('xNiX').value, n: 0, vis: 0 });

  // ---- beep vs Kazakh message: reaction time and errors
  $('xRe').onclick = () => {
    if (R) { stopReact('x_cancel'); return; }
    if (A.run) { alert(t('x_stopFirst')); return; }
    if (X || !allowed()) return;
    ctx.ensureAudio(); R = { n: 0, res: [], timer: null, cur: null }; render(); nextReact();
  };
  function stopReact(key) { clearTimeout(R.timer); R = null; ctx.cut(); render(); say('xReMsg', key); }
  function nextReact() {
    if (R.n >= REACT_N) {
      const sum = m => { const a = R.res.filter(x => x.mode === m), c = a.filter(x => x.ok).map(x => x.ms); return { n: a.length, err: a.length - c.length, ms: c.length ? median(c) : null }; };
      add('react', { tone: sum('tone'), voice: sum('voice') }); stopReact('x_saved'); return;
    }
    say('xReMsg', 'x_ready', { n: R.n + 1, k: REACT_N }); const run = R;
    R.timer = setTimeout(async () => {
      const key = EVENTS[Math.floor(Math.random() * 3)], mode = R.n % 2 ? 'voice' : 'tone', cur = R.cur = { key, mode, t0: null };
      const begun = () => { if (R === run && run.cur === cur) { cur.t0 ??= performance.now(); say('xReMsg', 'x_now'); } };
      if (mode === 'tone') { ctx.sounds[key](); begun(); }
      else if (!await ctx.say(key, null, begun, 'kk', true) && R === run) stopReact('x_noVoice');
    }, 2000 + Math.random() * 2000);
  }
  document.querySelectorAll('[data-react]').forEach(b => b.onclick = () => {
    if (!R) { ctx.ensureAudio(); ctx.sounds[b.dataset.react](); return; }      // before the test: learn the beeps
    if (!R.cur || R.cur.t0 == null) return;
    R.res.push({ mode: R.cur.mode, ok: b.dataset.react === R.cur.key, ms: performance.now() - R.cur.t0 });
    R.cur = null; R.n++; ctx.cut(); nextReact();
  });

  // ---- own recordings of the Kazakh phrases
  const refreshRecs = () => Recs.keys().then(k => { recKeys = new Set(k); renderRecs(); }).catch(() => { });
  function renderRecs() {
    $('xRecs').innerHTML = Object.keys(MSG).map(k => `<tr><td lang="kk">${esc(tIn('kk', k))}</td><td><button class="alt" data-rec="${k}">${esc(t(recorder && recorder.key === k ? 'x_recStop' : 'x_recStart'))}</button>
      <button class="alt" data-say="${k}">${esc(t('x_play'))}</button>${recKeys.has(k) ? ` <button class="alt danger" data-rdel="${k}">${esc(t('d_del'))}</button>` : ''}</td></tr>`).join('');
    $('xRecs').querySelectorAll('[data-rec]').forEach(b => b.onclick = () => record(b.dataset.rec));
    $('xRecs').querySelectorAll('[data-say]').forEach(b => b.onclick = async () => { ctx.ensureAudio(); if (!await ctx.say(b.dataset.say, null, null, 'kk', true)) alert(t('x_noVoice')); });
    $('xRecs').querySelectorAll('[data-rdel]').forEach(b => b.onclick = async () => { if (confirm(t('x_recDel'))) { await Recs.del(b.dataset.rdel); refreshRecs(); } });
  }
  async function record(key) {
    if (recorder) { if (recorder.key === key) recorder.r.stop(); return; }
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true }), r = new MediaRecorder(s), parts = [];
      recorder = { key, r }; renderRecs();
      r.ondataavailable = e => parts.push(e.data);
      r.onstop = async () => {
        s.getTracks().forEach(x => x.stop()); recorder = null;
        try { await Recs.put(key, new Blob(parts, { type: r.mimeType })); } catch { alert(t('x_full')); }
        refreshRecs();
      };
      r.start(); setTimeout(() => { if (r.state === 'recording') r.stop(); }, 10000);
    } catch { recorder = null; renderRecs(); alert(t('x_noMic')); }
  }

  // ---- forecast: train and test on long recordings
  const recs = () => Store.sessions().filter(s => !s.isTest && s.minutes);
  $('xTr').onclick = async () => {
    $('xTr').disabled = true; say('xTrMsg', 'x_training'); await new Promise(r => setTimeout(r, 50));
    try {
      const m = await evaluate(recs(), () => new Promise(r => setTimeout(r)));
      if (m.ok) { L.model = { date: Date.now(), ...m }; save(); render(); say('xTrMsg', 'x_saved'); }
      else say('xTrMsg', 'x_trNeed', { r: m.recs, p: m.people });
    } finally { $('xTr').disabled = false; }
  };
  $('xTrCsv').onclick = () => {
    const rows = recs().flatMap(s => s.minutes.map((r, i) => [s.participant || '', s.id, ...r, ...HORIZONS.map(h => s.minutes[i + h]?.[1] ?? '')]));
    if (rows.length) download('minutes.csv', toCSV(['participant', 'session', ...MIN_COLS, ...HORIZONS.map(h => `risk_after_${h}min`)], rows)); else say('xTrMsg', 'x_none');
  };

  // ---- threshold table
  $('xD').value = D_LIMIT; $('xD').oninput = renderCases;
  const dLim = () => { const v = +$('xD').value; return v >= 5 && v <= 100 ? v : D_LIMIT; };
  function renderCases() {
    const c = v => v == null ? `<span class="mut">${esc(t('x_noAlarm'))}</span>` : v.toFixed(2);
    $('xCases').innerHTML = table([t('sig_speed') + ', ' + t('kmh'), t('x_closure'), t('x_dist'), 'A', 'B', 'A + B'], cases(dLim()).map(r => [r.v, r.s.toFixed(1), r.dist.toFixed(1), c(r.A), c(r.B), c(r.AB)]));
  }
  $('xCsv').onclick = () => download('threshold-16-cases.csv', toCSV(['speed_kmh', 'closure_s', 'distance_m', 'alarm_A_s', 'alarm_B_s', 'alarm_first_of_AB_s'],
    cases(dLim()).map(r => [r.v, r.s, +r.dist.toFixed(2), ...[r.A, r.B, r.AB].map(x => x == null ? t('x_noAlarm') : +x.toFixed(2))])));

  function options(id, list) { const e = $(id), v = e.value; e.innerHTML = list.map(([k, s]) => `<option value="${k}">${esc(t(s))}</option>`).join(''); if (v) e.value = v; }
  const day = ms => new Date(ms).toLocaleDateString(getLang(), { dateStyle: 'short' });
  function render() {
    options('xPhA', PHONE_ACTIONS.map(a => [a.key, 'pa_' + a.key]));
    options('xNiC', [['normal', 'x_camN'], ['ir', 'x_camIR']]);
    options('xNiL', ['l_day', 'l_room', 'l_dim'].map(k => [k, k]));
    const busy = !!(X || R);
    for (const id of ['xBase', 'xPh', 'xNi', 'xP', 'xDel']) $(id).disabled = busy;
    $('xLab').disabled = busy && !(X && X.kind === 'label'); $('xRe').disabled = !!X;
    $('xLab').textContent = t(X && X.kind === 'label' ? 'x_labStop' : 'x_labStart');
    $('xRe').textContent = t(R ? 't_cancel' : 'x_reStart'); $('xMark').disabled = !(X && X.kind === 'label');
    renderCases(); renderRecs();
    const pr = profile();
    $('xProf').innerHTML = table([t('d_date'), 'EAR', t('x_blinkMs'), t('x_pitch')], [...mine('trials').map(x => [day(x.date), f(x.ear, 3), f(x.blinkMs, 0), f(x.pitch, 3)]),
      ...(pr ? [[`<b>${esc(t('x_median'))} (n=${pr.n})</b>`, `<b>${f(pr.ear, 3)}</b>`, `<b>${f(pr.blinkMs, 0)}</b>`, `<b>${f(pr.pitch, 3)}</b>`]] : [])]);
    const lab = L.labelled || [], M = [['fixed', 'x_mFixed'], ['own', 'x_mOwn'], ['cam', 'x_mCam'], ['full', 'x_mFull']];
    $('xLabT').innerHTML = table([t('m_model'), t('x_min'), t('x_events'), t('x_false10'), t('x_missed')], lab.length ? M.map(([k, n]) => {
      const a = lab.filter(x => x[k]), ms = a.reduce((s, x) => s + x.ms, 0), sum = c => a.reduce((s, x) => s + x[k][c], 0);
      return a.length ? [esc(t(n)), f(ms / 60000), sum('events'), `${f(sum('falseN') * 600000 / ms)} (${sum('falseN')})`, sum('missed')] : [esc(t(n)), '–', '–', '–', '–'];
    }) : []);
    const ph = L.phone || [], keys = [...new Set(ph.map(x => x.action + '|' + x.angle))].sort();
    $('xPhT').innerHTML = table([t('x_action'), t('x_angle'), t('x_correct'), t('x_asPhone')], keys.map(k => {
      const [a, c] = k.split('|'), r = ph.filter(x => x.action === a && x.angle === c);
      return [esc(t('pa_' + a)), esc(c) || '–', `${r.filter(x => x.ok).length} / ${r.length}`, r.filter(x => x.phone).length];
    }));
    const ni = L.night || [], nk = [...new Set(ni.map(x => x.light + '|' + x.cam))].sort();
    $('xNiT').innerHTML = table([t('t_light'), t('x_cam'), t('x_lux'), 'n', t('x_visible')], nk.map(k => {
      const [l, c] = k.split('|'), r = ni.filter(x => x.light === l && x.cam === c), lx = r.map(x => x.lux).filter(x => x != null);
      return [esc(t(l)), esc(t(c === 'ir' ? 'x_camIR' : 'x_camN')), lx.length ? f(median(lx), 0) : '–', r.length, f(100 * r.reduce((s, x) => s + x.vis, 0) / r.reduce((s, x) => s + x.n, 0)) + '%'];
    }));
    $('xReT').innerHTML = table([t('d_date'), 'ID', t('x_beep'), t('x_voiceMsg')], (L.react || []).map(r => [day(r.date), esc(r.p),
      ...[r.tone, r.voice].map(m => `${m.ms == null ? '–' : (m.ms / 1000).toFixed(2)} ${esc(t('sec'))} · ${esc(t('x_errors'))} ${m.err}/${m.n}`)]));
    const all = recs(), us = usable(all);
    say('xTrInfo', 'x_trInfo', { r: us.length, p: new Set(us.map(s => s.participant)).size });
    $('xTrT').innerHTML = table([t('x_ahead'), 'n', t('fc_persist'), t('fc_trend'), t('fc_forest'), t('x_logit')], (L.model?.res || []).map(r => [`${r.h} ${esc(t('x_minShort'))}`, r.n,
      ...['persist', 'trend', 'forest'].map(k => r.best === k ? `<b>${f(r.mae[k])}</b>` : f(r.mae[k])), `Acc ${f(100 * r.acc, 0)}% · Recall ${r.recall == null ? '–' : f(100 * r.recall, 0) + '%'} · ${r.above}/${r.n}`]));
  }
  refreshRecs();
  return {
    frame, stopped, render,
    reload() { L = Store.lab(); X = null; if (R) { clearTimeout(R.timer); R = null; } $('xP').value = ''; $('xOk').checked = $('xUse').checked = false; refreshRecs(); render(); },
    participant: () => L.consent ? L.participant || '' : '',
    profile: () => L.useProfile ? profile() : null,
    model: () => L.model || null,
  };
}
