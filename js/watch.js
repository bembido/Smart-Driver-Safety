// Watch recordings exported as CSV (when a direct Bluetooth link is not possible). Pure logic.
import { median } from './engine.js';

export function parseHrCsv(text) {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
  if (lines.length < 2) return [];
  const sep = [';', '\t', ','].map(s => [s, lines[0].split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const cells = l => l.split(sep).map(x => x.trim().replace(/^"|"$/g, ''));
  const head = cells(lines[0]).map(x => x.toLowerCase());
  const find = re => head.findIndex(h => re.test(h));
  const cHr = find(/heart|bpm|\bhr\b|hr_|пульс|жүрек|чсс|nab[ıi]z/), cD = find(/^date$|^күні$|^дата$|^tarih$/);
  const cT = head.findIndex((h, i) => i !== cD && /time|уақыт|время|zaman|epoch/.test(h));
  if (cHr < 0 || (cT < 0 && cD < 0)) return [];
  const out = [];
  for (const l of lines.slice(1)) {
    const c = cells(l), v = parseFloat(String(c[cHr]).replace(',', '.'));
    const raw = cD >= 0 && cT >= 0 ? c[cD] + ' ' + c[cT] : c[cT >= 0 ? cT : cD];
    const t = /^\d{9,10}(\.\d+)?$/.test(raw) ? +raw * 1000 : /^\d{12,13}$/.test(raw) ? +raw : Date.parse(raw);
    if (isFinite(t) && v > 30 && v < 220) out.push({ t, v });
  }
  return out.sort((a, b) => a.t - b.t);
}
// first 5 calm minutes vs the last minute of the recording
export function compareHr(rows, baseMs = 300000, lastMs = 60000) {
  if (!rows.length) return null;
  const t0 = rows[0].t, t1 = rows[rows.length - 1].t;
  if (t1 - t0 < baseMs + lastMs) return null;
  const base = median(rows.filter(r => r.t - t0 <= baseMs).map(r => r.v));
  const last = median(rows.filter(r => t1 - r.t <= lastMs).map(r => r.v));
  return { base, last, change: (last - base) / base };
}
// nearest watch value (max 10 s away) for every camera sample; start = session start, t in seconds
export function alignHr(rows, start, times, maxMs = 10000) {
  let i = 0;
  return times.map(s => {
    const t = start + s * 1000;
    while (i + 1 < rows.length && Math.abs(rows[i + 1].t - t) <= Math.abs(rows[i].t - t)) i++;
    return rows.length && Math.abs(rows[i].t - t) <= maxMs ? rows[i].v : null;
  });
}
