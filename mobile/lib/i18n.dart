import 'strings.g.dart';

const langs = ['kk', 'ru', 'en', 'tr'];
const langNames = {'kk': 'Қазақша', 'ru': 'Русский', 'en': 'English', 'tr': 'Türkçe'};
String lang = 'kk';

/// Texts that differ from the website.
const _app = <String, List<String>>{
  's_denied': ['Камераға рұқсат берілмеді. Телефон баптауларынан рұқсат беріңіз.', 'Доступ к камере запрещён. Разрешите его в настройках телефона.', 'Camera access denied. Allow it in the phone settings.', 'Kamera izni reddedildi. Telefon ayarlarından izin verin.'],
  'ab_1': ['Камера кадрлары MediaPipe Face Landmarker моделімен телефонның ішінде өңделеді: беттің 478 нүктесі табылады. Нүктелерден EAR (көз ашықтығы), PERCLOS (соңғы 60 с ішінде көз жабық болған үлес), MAR (ауыз ашылуы, есінеу) және бас қалпы есептеледі. Алғашқы 6 секундта жеке калибрлеу жасалады.', 'Кадры камеры обрабатываются моделью MediaPipe Face Landmarker прямо в телефоне: находится 478 точек лица. По ним считаются EAR (открытость глаз), PERCLOS (доля времени с закрытыми глазами за 60 с), MAR (открытие рта, зевота) и положение головы. Первые 6 секунд — личная калибровка.', 'Camera frames are processed by the MediaPipe Face Landmarker model on the phone: 478 face points are found. From them the app computes EAR (eye openness), PERCLOS (share of time with closed eyes over 60 s), MAR (mouth opening, yawns) and head pose. The first 6 seconds are a personal calibration.', 'Kamera görüntüsü telefonda MediaPipe Face Landmarker modeliyle işlenir: yüzde 478 nokta bulunur. Bunlardan EAR (göz açıklığı), PERCLOS (60 sn içinde gözlerin kapalı olduğu oran), MAR (ağız açıklığı, esneme) ve baş pozisyonu hesaplanır. İlk 6 saniye kişisel kalibrasyondur.'],
  'ab_offline': ['Барлық модель қолданбаның ішінде, интернет қажет емес. Қолданбаның интернетке шығу рұқсаты жоқ.', 'Все модели находятся внутри приложения, интернет не нужен. Разрешения на выход в интернет у приложения нет.', 'All models are inside the app, so no internet is needed. The app has no permission to use the internet.', 'Tüm modeller uygulamanın içindedir, internet gerekmez. Uygulamanın internet izni yoktur.'],
  'o_phoneOn': ['Телефон қолдануды анықтау', 'Распознавать использование телефона', 'Detect phone use', 'Telefon kullanımını algıla'],
};

/// Texts that exist only in the app.
const _own = <String, List<String>>{
  'hrOkBtn': ['Сақтау', 'Готово', 'Done', 'Tamam'],
  'cancel': ['Болдырмау', 'Отмена', 'Cancel', 'İptal'],
  'ok': ['Жарайды', 'Хорошо', 'OK', 'Tamam'],
  'choose': ['Файл таңдау', 'Выбрать файл', 'Choose file', 'Dosya seç'],
  'bleScan': ['Сағат ізделуде…', 'Ищу часы…', 'Searching for a watch…', 'Saat aranıyor…'],
  'back': ['Артқа', 'Назад', 'Back', 'Geri'],
};

String tIn(String l, String key, [Map<String, Object?> p = const {}]) {
  final row = _app[key] ?? _own[key] ?? strings[key];
  if (row == null) return key;
  final s = row[langs.indexOf(l)];
  return p.isEmpty ? s : s.replaceAllMapped(RegExp(r'\{(\w+)\}'), (m) => '${p[m[1]] ?? ''}');
}

String tr(String key, [Map<String, Object?> p = const {}]) => tIn(lang, key, p);
String detectLang(String locale) {
  final n = locale.toLowerCase().split(RegExp('[_-]')).first;
  return langs.contains(n) ? n : n == 'uz' || n == 'ky' ? 'ru' : 'kk';
}
