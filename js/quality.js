// Image quality of a camera frame: mean brightness (0..255) and sharpness (relative unit).
// Measured on the face only (a bright window or a moving road behind the driver must not count);
// without a face: brightness of the whole frame, sharpness unknown.
// Sharpness = mean |Laplacian| / brightness. The engine compares it with the value measured
// during calibration, so the camera model does not matter.
const W = 256, H = 256;
let cv = null, cx = null;
// lm: landmarks in pixels of src, or null
export function faceBox(lm) {
  if (!lm) return null;
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of lm) { if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x; if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y; }
  return [x0, y0, Math.max(8, x1 - x0), Math.max(8, y1 - y0)];
}
export function frameQuality(src, lm = null) {
  try {
    if (!cv) { cv = document.createElement('canvas'); cv.width = W; cv.height = H; cx = cv.getContext('2d', { willReadFrequently: true }); }
    const box = faceBox(lm);
    if (box) { cx.fillRect(0, 0, W, H); cx.drawImage(src, ...box, 0, 0, W, H); } else cx.drawImage(src, 0, 0, W, H);
    const d = cx.getImageData(0, 0, W, H).data, g = new Float32Array(W * H);
    let s = 0;
    for (let i = 0, j = 0; j < g.length; i += 4, j++) s += g[j] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    const light = s / g.length;
    if (!box) return { light, sharp: null };
    let l = 0, n = 0;
    for (let y = 1; y < H - 1; y += 2) for (let x = 1; x < W - 1; x += 2) {
      const k = y * W + x; l += Math.abs(4 * g[k] - g[k - 1] - g[k + 1] - g[k - W] - g[k + W]); n++;
    }
    return { light, sharp: l / n / (light + 5) };
  } catch { return { light: null, sharp: null }; }
}
