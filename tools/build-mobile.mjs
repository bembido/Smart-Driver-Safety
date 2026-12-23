// Prepares the web part of the Android app (mobile/assets/web):
// 1) builds dist/ (only the website files), 2) copies it into the Flutter assets,
// 3) adds the MediaPipe library, WebAssembly runtime and face model, so the app
//    works offline from the very first start. Downloads are cached in tools/.mp-cache.
// Run: node tools/build-mobile.mjs   (then: cd mobile && flutter build apk --release)
import { execFileSync } from 'node:child_process';
import { rmSync, mkdirSync, cpSync, existsSync, writeFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const MP = '0.10.14';
const NPM = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP}`;
const FILES = {
  'vision_bundle.js': `${NPM}/vision_bundle.mjs`,          // renamed .mjs -> .js (plain JS MIME type)
  'wasm/vision_wasm_internal.js': `${NPM}/wasm/vision_wasm_internal.js`,
  'wasm/vision_wasm_internal.wasm': `${NPM}/wasm/vision_wasm_internal.wasm`,
  'wasm/vision_wasm_nosimd_internal.js': `${NPM}/wasm/vision_wasm_nosimd_internal.js`,
  'wasm/vision_wasm_nosimd_internal.wasm': `${NPM}/wasm/vision_wasm_nosimd_internal.wasm`,
  'face_landmarker.task': 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
  'efficientdet_lite0.tflite': 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite',
  'hand_landmarker.task': 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
};

execFileSync(process.execPath, [join(root, 'tools', 'build-site.mjs')], { stdio: 'inherit' });
const out = join(root, 'mobile', 'assets', 'web');
rmSync(out, { recursive: true, force: true });
cpSync(join(root, 'dist'), out, { recursive: true });

const cache = join(root, 'tools', '.mp-cache', MP);
for (const [name, url] of Object.entries(FILES)) {
  const c = join(cache, name);
  if (!existsSync(c) || statSync(c).size === 0) {
    process.stdout.write(`download ${name} … `);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    mkdirSync(dirname(c), { recursive: true });
    writeFileSync(c, Buffer.from(await r.arrayBuffer()));
    console.log((statSync(c).size / 1e6).toFixed(1) + ' MB');
  }
  mkdirSync(dirname(join(out, 'mp', name)), { recursive: true });
  cpSync(c, join(out, 'mp', name));
}
console.log('mobile/assets/web ready');
