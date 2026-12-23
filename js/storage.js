import { NATIVE, call } from './native.js';
// Local storage of session summaries, per-second samples and test results.
// Nothing leaves the device. No video, photos, names or coordinates are stored.
const K_SESS = 'sds.sessions', K_TESTS = 'sds.tests', K_SET = 'sds.settings', K_SAMPLE = 'sds.samples.', K_LAB = 'sds.lab';
const MAX_SESS = 50, KEEP_SAMPLES = 5, MAX_EVENTS = 300, MAX_TESTS = 200;

const read = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
function write(k, v) {
  try { localStorage.setItem(k, JSON.stringify(v)); return true; }
  catch {                                   // storage full: drop the oldest detailed samples and retry once
    const s = read(K_SESS, []); const withS = s.filter(x => x.hasSamples);
    if (withS.length) { const old = withS[withS.length - 1]; localStorage.removeItem(K_SAMPLE + old.id); old.hasSamples = false; try { localStorage.setItem(K_SESS, JSON.stringify(s)); } catch { } }
    try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; }
  }
}

export const SAMPLE_COLS = ['t_s', 'face', 'ear', 'perclos', 'eye_closed', 'blinks_min', 'mar', 'yawns_5min', 'head', 'nods_5min',
  'hr_bpm', 'hr_source', 'speed_kmh', 'speed_source', 'limit_kmh', 'score_A_eyes', 'score_B_fixed', 'fatigue_C', 'risk', 'level', 'factors',
  'data_quality_pct', 'hrv_rmssd_ms', 'not_enough_data', 'fps', 'delegate', 'frame_errors',
  'hr_age_s', 'dist_km', 'closed_m', 'phone', 'attention'];

export const Store = {
  sessions: () => read(K_SESS, []),
  samples: id => read(K_SAMPLE + id, null),
  saveSession(sum, samples) {
    const s = read(K_SESS, []).filter(x => x.id !== sum.id);
    sum.events = (sum.events || []).slice(-MAX_EVENTS);
    s.unshift(sum);
    // keep samples only for the latest sessions
    s.forEach((x, i) => { if (i >= KEEP_SAMPLES && x.hasSamples) { localStorage.removeItem(K_SAMPLE + x.id); x.hasSamples = false; } });
    while (s.length > MAX_SESS) { const x = s.pop(); localStorage.removeItem(K_SAMPLE + x.id); }
    if (samples && samples.length) sum.hasSamples = write(K_SAMPLE + sum.id, samples);
    write(K_SESS, s);
  },
  deleteSession(id) { write(K_SESS, read(K_SESS, []).filter(x => x.id !== id)); localStorage.removeItem(K_SAMPLE + id); },
  tests: () => read(K_TESTS, []),
  addTest(r) { const a = read(K_TESTS, []); a.unshift(r); write(K_TESTS, a.slice(0, MAX_TESTS)); },
  deleteTest(id) { write(K_TESTS, read(K_TESTS, []).filter(x => x.id !== id)); },
  settings: () => read(K_SET, {}),
  saveSettings(v) { write(K_SET, { ...read(K_SET, {}), ...v }); },
  lab: () => read(K_LAB, {}),
  saveLab: v => write(K_LAB, v),
  deleteParticipant(p) {
    for (const x of read(K_SESS, [])) if (x.participant === p) this.deleteSession(x.id);
    write(K_TESTS, read(K_TESTS, []).filter(x => String(x.participant).toUpperCase() !== p));
  },
  clearAll() {
    for (const x of read(K_SESS, [])) localStorage.removeItem(K_SAMPLE + x.id);
    for (const k of Object.keys(localStorage)) if (k.startsWith(K_SAMPLE)) localStorage.removeItem(k);   // orphans
    localStorage.removeItem(K_SESS); localStorage.removeItem(K_TESTS); localStorage.removeItem(K_SET); localStorage.removeItem(K_LAB);
  },
  // everything stored by the app, for the JSON export (no video, no names, no coordinates)
  exportAll() {
    return { app: 'Smart Driver Safety', exported: new Date().toISOString(), settings: read(K_SET, {}),
      sessions: read(K_SESS, []).map(s => ({ ...s, samples: s.hasSamples ? { columns: SAMPLE_COLS, rows: read(K_SAMPLE + s.id, []) } : null })),
      tests: read(K_TESTS, []), experiments: read(K_LAB, {}) };
  },
};

export function toCSV(head, rows) {
  const esc = v => { if (v == null) return ''; const s = String(v); return /[",\n;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  return '﻿' + [head, ...rows].map(r => r.map(esc).join(',')).join('\r\n');
}
export function download(name, text, type = 'text/csv;charset=utf-8') {
  if (NATIVE) { call('saveFile', name, text, type); return; }    // Android app: save + share sheet
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
