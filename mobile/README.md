# Smart Driver Safety — Android (Flutter)

Нативное приложение: экраны, анализ, тревоги и хранение данных написаны на Dart, работа с камерой и моделями MediaPipe на Kotlin. WebView и HTML не используются.

## Устройство

```
lib/main.dart            запуск, 5 вкладок, выбор языка, экран «О проекте»
lib/monitor.dart         главный контроллер: кадры и датчики → уровень, тревоги, запись сессии
lib/experiments.dart     опыты: профиль, разметка, телефон, ночная камера, реакция, обучение прогноза
lib/i18n.dart            выбор языка; тексты в strings.g.dart
lib/core/                чистая логика без Flutter-виджетов
  engine.dart            EAR, MAR, PERCLOS, положение головы, пульс, Risk Score, уровни
  forecast.dart          прогноз на 5, 10, 15 минут (тренд, случайный лес, логистическая регрессия)
  road_map.dart, threshold.dart, profile.dart, phone.dart, watch_csv.dart, voice_queue.dart, test_protocol.dart
lib/services/            vision (связь с Kotlin), sound, heart_rate (Bluetooth), store (файлы JSON, CSV)
lib/ui/                  экраны и общие элементы
android/…/Vision.kt      CameraX + MediaPipe: лицо на каждом кадре, телефон и руки 5 раз в секунду
android/…/MainActivity.kt
test/                    проверки
```

Путь кадра: CameraX → поворот → Face Landmarker → 478 точек → `Engine.update` → уровень → звук, вибрация, экран. В Dart приходят только числа. На экран выводится тот же кадр, который был проанализирован.

**Приватность:** кадры не сохраняются. В release-версии нет разрешения `INTERNET`, служба статистики MediaPipe исключена из манифеста. Данные лежат в закрытой папке приложения и выходят наружу только через кнопку «Поделиться».

## Сборка

Нужны Flutter 3.x, Android SDK, Node.js 18+. Один раз скачайте модели (около 19 МБ):

```powershell
node ../tools/get-models.mjs
```
```powershell
flutter build apk --release --split-per-abi
```

Для обычного телефона нужен файл `build/app/outputs/flutter-apk/app-arm64-v8a-release.apk`. Отладка на подключённом телефоне: `flutter run`.

## Проверки

```powershell
flutter test
```

`parity_test.dart` прогоняет одну и ту же поездку через движок сайта и движок приложения и сравнивает каждый кадр. После изменения `js/engine.js`, `js/testmode.js` или `js/forecast.js` внесите то же изменение в `lib/core/` и обновите эталон: `node ../tools/gen-parity.mjs`. После изменения текстов в `js/i18n.js`: `node ../tools/gen-dart-strings.mjs`.

## Ограничения

- Только Android 7.0 (API 24) и новее.
- Когда приложение свёрнуто, Android отключает камеру, и мониторинг приостанавливается.
- Сессии, сохранённые старой версией на WebView, не переносятся.
- `flutter_blue_plus` бесплатен для личного, некоммерческого и учебного использования (`License.nonprofit`); для коммерческого продукта нужна платная лицензия.
- Release-APK подписан отладочным ключом Flutter: для Google Play нужен свой ключ.
