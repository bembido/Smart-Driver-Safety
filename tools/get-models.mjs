// Downloads the MediaPipe models into the Android app (about 19 MB, once). Run: node tools/get-models.mjs
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = join(dirname(fileURLToPath(import.meta.url)), '..', 'mobile', 'android', 'app', 'src', 'main', 'assets', 'models');
const B = 'https://storage.googleapis.com/mediapipe-models/';
mkdirSync(dir, { recursive: true });
await Promise.all(['face_landmarker/face_landmarker/float16/1/face_landmarker.task', 'object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite',
  'hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task'].map(async p => {
  const f = join(dir, p.split('/').pop());
  if (!existsSync(f) || statSync(f).size === 0) {
    const r = await fetch(B + p); if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`);
    writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  }
  console.log(f.split(/[\\/]/).pop(), (statSync(f).size / 1e6).toFixed(1) + ' MB');
}));
