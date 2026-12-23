// Voice assistant: which message is spoken first, and recordings of the Kazakh phrases on this device.
export const MSG = {                                    // higher prio is spoken first and interrupts lower ones
  v_eyes: { prio: 3, every: 4000 }, v_phone: { prio: 2, every: 20000 },
  v_fatigue: { prio: 1, every: 60000 }, v_face: { prio: 1, every: 10000 },
};
const STALE = 5000;                                     // a warning that waited longer is no longer true

export class VoiceQueue {
  // play(key, done) starts a message; cut() stops the current one
  constructor(play, cut) { this.play = play; this.cut = cut; this.reset(); }
  reset() { this.cur = null; this.wait = []; this.said = {}; this.id = (this.id || 0) + 1; }
  request(key, t) {
    const m = MSG[key];
    if (this.cur && this.cur.key === key || this.wait.some(x => x.key === key)) return;
    if (this.said[key] != null && t - this.said[key] < m.every) return;
    if (this.cur && m.prio > MSG[this.cur.key].prio) { this.cur = null; this.id++; this.cut(); }
    this.wait.push({ key, t }); this.wait.sort((a, b) => MSG[b.key].prio - MSG[a.key].prio || a.t - b.t);
    this.next(t);
  }
  next(t) {
    if (this.cur) return;
    this.wait = this.wait.filter(x => t - x.t <= STALE);
    const x = this.wait.shift(); if (!x) return;
    this.cur = x; this.said[x.key] = t; const id = ++this.id, t0 = Date.now();
    this.play(x.key, () => { if (id !== this.id) return; this.cur = null; this.next(t + Date.now() - t0); });
  }
}

// ---- recordings: IndexedDB, never uploaded
function db() {
  return new Promise((res, rej) => { const r = indexedDB.open('sds-voice', 1); r.onupgradeneeded = () => r.result.createObjectStore('rec'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
}
async function tx(mode, fn) {
  const d = await db();
  try { return await new Promise((res, rej) => { const r = fn(d.transaction('rec', mode).objectStore('rec')); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
  finally { d.close(); }
}
export const Recs = {
  get: k => tx('readonly', s => s.get(k)), keys: () => tx('readonly', s => s.getAllKeys()),
  put: (k, blob) => tx('readwrite', s => s.put(blob, k)), del: k => tx('readwrite', s => s.delete(k)), clear: () => tx('readwrite', s => s.clear()),
};
