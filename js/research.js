// Degraded-camera experiment on a recorded video of a person (research.html).
// The same frames are damaged in several ways and scored by the old and the new algorithm.
// Everything runs in the browser; the video is not uploaded.
import { Comparison, Tally, MODELS } from './compare.js';
import { frameQuality } from './quality.js';
import { MP_FILES } from './native.js';
import { LANGS, LANG_NAMES, detectLang, setLang } from './i18n.js';
import { toCSV, download } from './storage.js';

const $ = id => document.getElementById(id), FPS = 15, CALIB_MS = 8000;     // the first 8 s stay undamaged: personal calibration
const T = {                                   // kk, ru, en, tr
  title: ['Нашарлаған камерада тексеру', 'Проверка на ухудшенной камере', 'Degraded-camera test', 'Bozulmuş kamera testi'],
  back: ['Қолданбаға', 'В приложение', 'To the app', 'Uygulamaya'],
  intro: ['Адамның видеожазбасын таңдаңыз. Бет алғашқы 8 секундта анық көрініп, көз ашық болуы керек. Сол бір кадрлар қараңғыланады, бұлыңғырланады, жоғалады — және ескі әрі жаңа алгоритммен есептеледі. Пульс жоқ.',
    'Выберите видеозапись человека. Первые 8 секунд лицо должно быть хорошо видно, глаза открыты. Одни и те же кадры затемняются, размываются, пропадают — и считаются старым и новым алгоритмом. Пульса нет.',
    'Choose a video of a person. During the first 8 seconds the face must be clearly visible with open eyes. The same frames are darkened, blurred and dropped, and scored by the old and the new algorithm. No pulse.',
    'Bir kişinin videosunu seçin. İlk 8 saniyede yüz net görünmeli, gözler açık olmalı. Aynı kareler karartılır, bulanıklaştırılır, düşürülür ve eski ile yeni algoritmayla hesaplanır. Nabız yok.'],
  file: ['Видео', 'Видео', 'Video', 'Video'],
  kind: ['Видеода не бар', 'Что на видео', 'What the video shows', 'Videoda ne var'],
  k_alert: ['Сергек жүргізуші (кез келген дабыл — жалған)', 'Бодрый водитель (любая тревога — ложная)', 'Alert driver (every alarm is false)', 'Uyanık sürücü (her alarm yanlıştır)'],
  k_eyes: ['Көзін жұмады (уақытын жазыңыз)', 'Закрывает глаза (укажите когда)', 'Closes the eyes (give the times)', 'Gözlerini kapatır (zamanları yazın)'],
  k_drowsy: ['Шаршаған жүргізуші (бүкіл жазба)', 'Сонный водитель (вся запись)', 'Drowsy driver (whole video)', 'Uykulu sürücü (tüm video)'],
  times: ['Көз жұмулы уақыт, секунд', 'Когда глаза закрыты, секунды', 'When the eyes are closed, seconds', 'Gözlerin kapalı olduğu saniyeler'],
  privacy: ['Видео ешқайда жіберілмейді және сақталмайды. Адамның келісімін алыңыз. Қозғалып тұрған көлікте көз жұмуға болмайды.', 'Видео никуда не отправляется и не сохраняется. Получите согласие человека. Закрывать глаза за рулём движущейся машины нельзя.', 'The video is not uploaded or stored. Get the person\'s consent. Never close your eyes while driving.', 'Video hiçbir yere gönderilmez ve saklanmaz. Kişinin onayını alın. Hareket halindeki araçta gözlerinizi kapatmayın.'],
  go: ['Бастау', 'Запустить', 'Run', 'Başlat'], stop: ['Тоқтату', 'Остановить', 'Stop', 'Durdur'],
  load: ['AI моделі жүктелуде…', 'Загружается AI-модель…', 'Loading the AI model…', 'AI modeli yükleniyor…'],
  done: ['Дайын', 'Готово', 'Done', 'Tamam'],
  e_file: ['Алдымен видео таңдаңыз.', 'Сначала выберите видео.', 'Choose a video first.', 'Önce bir video seçin.'],
  e_short: ['Видео 15 секундтан ұзақ болуы керек.', 'Видео должно быть длиннее 15 секунд.', 'The video must be longer than 15 seconds.', 'Video 15 saniyeden uzun olmalı.'],
  e_times: ['8-секундтан кейінгі аралықтарды жазыңыз, мысалы: 20-24, 50-53', 'Укажите промежутки после 8-й секунды, например: 20-24, 50-53', 'Enter intervals after second 8, for example: 20-24, 50-53', '8. saniyeden sonraki aralıkları yazın, örneğin: 20-24, 50-53'],
  e_calib: ['Калибрлеу өтпеді: алғашқы секундтарда бет көрінбейді немесе көз жұмулы.', 'Калибровка не прошла: в первые секунды лицо не видно или глаза закрыты.', 'Calibration failed: the face is not visible or the eyes are closed in the first seconds.', 'Kalibrasyon başarısız: ilk saniyelerde yüz görünmüyor veya gözler kapalı.'],
  e_fail: ['Қате: ', 'Ошибка: ', 'Error: ', 'Hata: '],
  results: ['Нәтиже', 'Результат', 'Result', 'Sonuç'], csv: ['CSV жүктеу', 'Скачать CSV', 'Download CSV', 'CSV indir'],
  h_cond: ['Сурет', 'Изображение', 'Image', 'Görüntü'], h_model: ['Модель', 'Модель', 'Model', 'Model'], h_face: ['Бет табылды', 'Лицо найдено', 'Face found', 'Yüz bulundu'],
  h_fa: ['Жалған дабыл', 'Ложных тревог', 'False alarms', 'Yanlış alarm'], h_fah: ['Жалған / сағ', 'Ложных в час', 'False per hour', 'Yanlış / saat'], h_rec: ['Табылды', 'Найдено', 'Found', 'Bulunan'], h_lat: ['Кідіріс, с', 'Задержка, с', 'Delay, s', 'Gecikme, sn'],
  c_clean: ['Қалыпты', 'Обычное', 'Normal', 'Normal'], c_dark: ['Қараңғы', 'Темно', 'Dark', 'Karanlık'], c_blur: ['Бұлыңғыр', 'Размыто', 'Blurred', 'Bulanık'],
  c_far: ['Бет алыс', 'Лицо далеко', 'Face far away', 'Yüz uzak'], c_drops: ['Кадрлар жоғалады', 'Пропадают кадры', 'Dropped frames', 'Düşen kareler'], c_darkblur: ['Қараңғы және бұлыңғыр', 'Темно и размыто', 'Dark and blurred', 'Karanlık ve bulanık'],
  m_A: ['A — тек көз', 'A — только глаза', 'A — eyes only', 'A — yalnız gözler'], m_B: ['B — тұрақты салмақтар', 'B — постоянные веса', 'B — fixed weights', 'B — sabit ağırlıklar'],
  m_C0: ['C₀ — ескі формула', 'C₀ — старая формула', 'C₀ — old formula', 'C₀ — eski formül'], m_Cf: ['C₁ — жаңа өңдеу, ескі формула', 'C₁ — новая обработка, старая формула', 'C₁ — new processing, old formula', 'C₁ — yeni işleme, eski formül'], m_C: ['C — жаңа алгоритм', 'C — новый алгоритм', 'C — new algorithm', 'C — yeni algoritma'],
  legend: ['Барлық модельге бірдей қауіпсіздік ережелері қолданылады (көз 1,5 с жұмулы, бет жоғалды). Бір видео — бір адам: қорытынды жасау үшін көп жазба керек.', 'У всех моделей одинаковые правила безопасности (глаза закрыты 1,5 с, лицо пропало). Одно видео — один человек: для вывода нужно много записей.', 'All models have the same safety rules (eyes closed for 1.5 s, face lost). One video is one person: many recordings are needed for a conclusion.', 'Tüm modellerde aynı güvenlik kuralları vardır (gözler 1,5 sn kapalı, yüz kayboldu). Bir video bir kişidir: sonuç için çok kayıt gerekir.'],
};
// image damage; blur = how many times the frame is shrunk and stretched back
export const DAMAGE = {
  clean: {}, dark: { gain: 0.12, noise: 6 }, blur: { blur: 5 }, far: { scale: 0.7 }, drops: { drops: true }, darkblur: { gain: 0.2, noise: 5, blur: 4 },
};
let lang = detectLang(), busy = false, stopped = false, result = null;
const t = k => T[k][LANGS.indexOf(lang)];
const rng = s => () => { s |= 0; s = s + 0x6D2B79F5 | 0; let x = Math.imul(s ^ s >>> 15, 1 | s); x = x + Math.imul(x ^ x >>> 7, 61 | x) ^ x; return ((x ^ x >>> 14) >>> 0) / 4294967296; };

function texts() {
  document.documentElement.lang = lang;
  document.querySelectorAll('[data-r]').forEach(e => { e.textContent = t(e.dataset.r); });
  const k = $('rk').value || 'alert';
  $('rk').innerHTML = ['alert', 'eyes', 'drowsy'].map(x => `<option value="${x}">${t('k_' + x)}</option>`).join(''); $('rk').value = k;
  const on = new Set([...$('rc').querySelectorAll('input')].filter(x => !x.checked).map(x => x.value));
  $('rc').innerHTML = Object.keys(DAMAGE).map(c => `<label><input type="checkbox" value="${c}"${on.has(c) ? '' : ' checked'}>${t('c_' + c)}</label>`).join('');
  $('rgo').textContent = t(busy ? 'stop' : 'go'); $('rtl').hidden = $('rk').value !== 'eyes';
  if (result) table();
}

const cv = $('rcv'), cx = cv.getContext('2d', { willReadFrequently: true });
const sm = document.createElement('canvas'), sx = sm.getContext('2d');
function paint(v, q, rnd) {
  const W = cv.width, H = cv.height, s = q.scale || 1, w = W * s, h = H * s;
  cx.fillStyle = '#555'; cx.fillRect(0, 0, W, H);
  if (q.blur) { sm.width = Math.round(W / q.blur); sm.height = Math.round(H / q.blur); sx.imageSmoothingQuality = 'high'; sx.drawImage(v, 0, 0, sm.width, sm.height); cx.imageSmoothingQuality = 'high'; }
  cx.drawImage(q.blur ? sm : v, (W - w) / 2, (H - h) / 2, w, h);
  if (q.gain || q.noise) {
    const d = cx.getImageData(0, 0, W, H), a = d.data, g = q.gain || 1, n = (q.noise || 0) * 2;
    for (let i = 0; i < a.length; i += 4) for (let c = 0; c < 3; c++) a[i + c] = a[i + c] * g + (rnd() + rnd() + rnd() - 1.5) * n;
    cx.putImageData(d, 0, 0);
  }
}
const seek = (v, s) => new Promise((ok, bad) => {
  const to = setTimeout(() => bad(new Error('seek timeout')), 15000);
  v.addEventListener('seeked', () => { clearTimeout(to); ok(); }, { once: true }); v.currentTime = s;
});
async function openVideo(file) {
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = URL.createObjectURL(file);
  await new Promise((ok, bad) => { v.onloadeddata = ok; v.onerror = () => bad(new Error('video format')); });
  if (!isFinite(v.duration)) await seek(v, 1e7);              // recordings made in a browser have no length in the header
  return v;
}

export function parseTimes(s, dur) {
  const a = [...String(s).replace(/(\d),(\d)/g, '$1.$2').matchAll(/(\d+(?:\.\d+)?)\s*[-–—]\s*(\d+(?:\.\d+)?)/g)].map(m => [m[1] * 1000, m[2] * 1000]);
  return a.length && a.every(([x, y]) => x >= CALIB_MS && y > x && y <= dur * 1000) ? a : null;
}

async function run() {
  const file = $('rf').files[0], say = x => { $('rs').textContent = x; };
  if (!file) return say(t('e_file'));
  busy = true; stopped = false; result = null; $('rres').hidden = true; texts();
  let v;
  try {
    v = await openVideo(file); const dur = v.duration, kind = $('rk').value;
    if (dur < 15) return say(t('e_short'));
    const times = kind === 'eyes' ? parseTimes($('rt').value, dur) : [];
    if (!times) return say(t('e_times'));
    cv.width = 640; cv.height = Math.round(640 * v.videoHeight / v.videoWidth / 2) * 2; cv.hidden = false;
    say(t('load'));
    const mp = await import(MP_FILES.lib), fsr = await mp.FilesetResolver.forVisionTasks(MP_FILES.wasm);
    const conds = [...$('rc').querySelectorAll('input:checked')].map(x => x.value), out = [], n = Math.floor(dur * FPS);
    // every condition has its own tracker and its own engines; one pass over the video serves them all
    const runs = [];
    try {
      for (const c of conds) runs.push({ c, cmp: new Comparison(), frames: [], rnd: rng(1), seen: 0, all: 0, fq: { light: null, sharp: null }, gap: -1, next: CALIB_MS + 1000,
        lm: await mp.FaceLandmarker.createFromOptions(fsr, { baseOptions: { modelAssetPath: MP_FILES.model, delegate: 'CPU' }, runningMode: 'VIDEO', numFaces: 1 }) });
      const t0 = performance.now();
      for (let i = 0; i < n && !stopped; i++) {
        const ms = i * 1000 / FPS; await seek(v, ms / 1000);
        for (const r of runs) {
          const q = ms < CALIB_MS ? DAMAGE.clean : DAMAGE[r.c];
          paint(v, q, r.rnd);
          if (q.drops && ms >= r.next) { r.gap = ms + 200 + 1000 * r.rnd(); r.next = r.gap + 400 + 2000 * r.rnd(); }
          let p = null;
          if (ms >= r.gap) { const x = r.lm.detectForVideo(cv, Math.round(ms) + 1); if (x.faceLandmarks.length) p = x.faceLandmarks[0].map(z => ({ x: z.x * cv.width, y: z.y * cv.height })); }
          if (i % 8 === 0) r.fq = frameQuality(cv, p);
          const lv = r.cmp.update({ t: ms, lm: p, hr: null, limit: 0, light: r.fq.light, sharp: r.fq.sharp });
          if (ms >= CALIB_MS) { r.all++; if (p) r.seen++; }
          if (lv) r.frames.push({ t: ms, lv });
        }
        if (ms >= CALIB_MS + 2000 && !runs.every(r => r.cmp.calibrated)) return say(t('e_calib'));
        if (i % 5 === 4) say(`${Math.round(100 * i / n)}% · ≈ ${Math.ceil((performance.now() - t0) / i * (n - i) / 60000)} min`);
      }
    } finally { runs.forEach(r => r.lm.close()); }
    if (!stopped) for (const { c, frames, seen, all } of runs) {
      const T2 = new Tally();
      if (kind === 'alert') T2.calm(frames, CALIB_MS);
      else if (kind === 'drowsy') T2.drowsy(frames, CALIB_MS, Infinity);
      else {
        for (const [a, b] of times) T2.critical(frames, a, b + 1000);
        // time outside the marked intervals is calm; 60 s after a closure is skipped (PERCLOS still remembers it)
        let from = CALIB_MS; for (const [a, b] of [...times, [Infinity, Infinity]]) { if (a > from) T2.calm(frames, from, a); from = b + 60000; }
      }
      out.push({ c, face: all ? seen / all : 0, S: T2.summary() });
    }
    if (out.length) { result = { out, kind, file: file.name, dur }; table(); }
    say(stopped ? '' : t('done'));
  } catch (e) { say(t('e_fail') + (e && e.message || e)); console.error(e); }
  finally { if (v) URL.revokeObjectURL(v.src); cv.hidden = true; busy = false; texts(); }
}
const f1 = x => x == null ? '–' : x.toFixed(1);
const view = x => { const e = result.kind === 'eyes'; return { rec: e ? x.critRecall == null ? '–' : `${x.critK} / ${x.critN}` : x.recall == null ? '–' : `${x.recallK} / ${x.recallN}`, lat: e ? x.critLatency : x.latency }; };
function table() {
  $('rres').hidden = false;
  $('rtab').innerHTML = `<tr>${['h_cond', 'h_face', 'h_model', 'h_fa', 'h_fah', 'h_rec', 'h_lat'].map(k => `<th>${t(k)}</th>`).join('')}</tr>` +
    result.out.map(r => MODELS.map((m, i) => { const x = r.S[m], w = view(x);
      return `<tr>${i ? '' : `<td rowspan="${MODELS.length}">${t('c_' + r.c)}</td><td rowspan="${MODELS.length}">${Math.round(r.face * 100)}%</td>`}<td${m === 'C' ? ' class="best"' : ''}>${t('m_' + m)}</td><td>${x.calmHours ? x.falseAlarms : '–'}</td><td>${f1(x.falsePerHour)}</td><td>${w.rec}</td><td>${w.lat == null ? '–' : (w.lat / 1000).toFixed(2)}</td></tr>`; }).join('')).join('');
}
$('rcsv').onclick = () => download('degraded-camera.csv', toCSV(['video_kind', 'duration_s', 'condition', 'face_found', 'model', 'false_alarms', 'calm_minutes', 'false_alarms_per_h', 'found', 'total', 'delay_s'],
  result.out.flatMap(r => MODELS.map(m => { const x = r.S[m], e = result.kind === 'eyes', l = view(x).lat;
    return [result.kind, result.dur.toFixed(1), r.c, r.face.toFixed(3), m, x.falseAlarms, (x.calmHours * 60).toFixed(2), x.falsePerHour == null ? '' : x.falsePerHour.toFixed(2), e ? x.critK : x.recallK, e ? x.critN : x.recallN, l == null ? '' : (l / 1000).toFixed(2)]; }))));
$('rgo').onclick = () => { if (busy) stopped = true; else run(); };
$('rk').onchange = () => { $('rtl').hidden = $('rk').value !== 'eyes'; };
$('rl').innerHTML = LANGS.map((l, i) => `<option value="${l}">${Array.isArray(LANG_NAMES) ? LANG_NAMES[i] : LANG_NAMES[l]}</option>`).join(''); $('rl').value = lang;
$('rl').onchange = () => { lang = $('rl').value; setLang(lang); texts(); };
texts();
