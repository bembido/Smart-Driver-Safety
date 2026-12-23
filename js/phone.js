// Phone use: detected phone + hand + head. Pure logic (no DOM, no models).
export const PH = { nearHand: 0.25, holdMs: 1500, gapMs: 900, recentMs: 5000, attentionMs: 2000 };

const boxDist = (p, b) => Math.hypot(Math.max(b.x - p.x, 0, p.x - b.x - b.w), Math.max(b.y - p.y, 0, p.y - b.y - b.h));
const overlap = (a, b) => {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h / Math.min(a.w * a.h, b.w * b.h) : 0;
};
// a phone box is dropped when the same object looks more like a book / notebook / remote
export function pickPhone(objs) {
  const ph = objs.filter(o => o.label === 'cell phone' && !objs.some(q => q.label !== 'cell phone' && q.score > o.score && overlap(o, q) > 0.5));
  return ph.sort((a, b) => b.score - a.score)[0] || null;
}
// face: {x, y, w, h} (pixels). Returns where the phone is in this frame.
export function classify({ phone, hands, face, phoneRecent }) {
  if (!face) return { state: phone ? 'seen' : 'none', handDist: null };
  const cx = face.x + face.w / 2;
  const beside = p => Math.abs(p.x - cx) > face.w * 0.35 && Math.abs(p.x - cx) < face.w * 1.2 && p.y > face.y + face.h * 0.1 && p.y < face.y + face.h * 1.15;
  if (phone) {
    const d = hands.length ? Math.min(...hands.flat().map(p => boxDist(p, phone))) / face.w : null;
    if (d == null || d > PH.nearHand) return { state: 'seen', handDist: d };       // on a holder / on the seat
    return { state: beside({ x: phone.x + phone.w / 2, y: phone.y + phone.h / 2 }) ? 'ear' : 'hand', handDist: d };
  }
  // at the ear the hand hides the phone: accept it only if the phone was seen a moment ago
  if (phoneRecent && hands.some(h => h.filter(beside).length > h.length * 0.6)) return { state: 'ear', handDist: 0 };
  return { state: 'none', handDist: null };
}
export class PhoneTracker {
  constructor() { this.since = null; this.lastUse = null; this.lastSeen = null; this.fired = false; this.attFired = false; this.out = { state: 'none', held: 0, use: false, handDist: null }; }
  observe(t, obs) {                                     // called when the detectors have run
    const c = classify({ ...obs, phoneRecent: this.lastSeen != null && t - this.lastSeen <= PH.recentMs });
    if (obs.phone) this.lastSeen = t;
    if (c.state === 'hand' || c.state === 'ear') { this.since ??= t; this.lastUse = t; }
    else if (this.lastUse == null || t - this.lastUse > PH.gapMs) this.since = null;
    const held = this.since == null ? 0 : t - this.since;
    this.out = { ...c, held, use: held >= PH.holdMs };
    return this.out;
  }
  // looking down / aside for a while is reported separately from the phone
  static attention(st) { return !!st.face && (st.head === 'down' || st.head === 'turned') && st.headFor >= PH.attentionMs; }
}

export const PHONE_ACTIONS = [
  { key: 'holder', phone: false }, { key: 'down', phone: false, attention: true },
  { key: 'ear', phone: true }, { key: 'notebook', phone: false },
];
export const phoneOk = (a, r) => r.phone === a.phone && (!a.attention || r.attention);
