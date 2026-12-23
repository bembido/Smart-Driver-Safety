// Bridge to the Flutter Android app (folder mobile/). The app opens the page as
// http://localhost:<port>/index.html?app=android. On the website nothing here is active.
export const NATIVE = new URLSearchParams(location.search).get('app') === 'android';

const ready = NATIVE ? new Promise(res => {
  if (window.flutter_inappwebview && window.flutter_inappwebview.callHandler) res();
  else window.addEventListener('flutterInAppWebViewPlatformReady', () => res(), { once: true });
}) : null;

// call a Dart handler registered in mobile/lib/main.dart
export async function call(name, ...args) {
  if (!NATIVE) return null;
  await ready;
  return window.flutter_inappwebview.callHandler(name, ...args);
}

// MediaPipe files: bundled inside the APK (works offline from the first start) or from the CDN on the web
const MP = '0.10.14';
const local = p => new URL(p, location.href).href;
export const MP_FILES = NATIVE ? {
  lib: local('mp/vision_bundle.js'), wasm: local('mp/wasm'), model: local('mp/face_landmarker.task'),
  object: local('mp/efficientdet_lite0.tflite'), hand: local('mp/hand_landmarker.task'),
} : {
  lib: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP}/vision_bundle.mjs`,
  wasm: `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP}/wasm`,
  model: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
  // phone detection (optional, loaded only when it is switched on)
  object: 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0/float16/1/efficientdet_lite0.tflite',
  hand: 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
};
