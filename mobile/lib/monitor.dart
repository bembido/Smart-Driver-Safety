import 'dart:async';
import 'dart:io';

import 'package:flutter/widgets.dart';
import 'package:geolocator/geolocator.dart';
import 'package:permission_handler/permission_handler.dart';

import 'core/engine.dart';
import 'core/forecast.dart';
import 'core/phone.dart';
import 'core/profile.dart';
import 'core/road_map.dart';
import 'core/test_protocol.dart';
import 'core/threshold.dart';
import 'core/voice_queue.dart';
import 'i18n.dart';
import 'services/clock.dart';
import 'services/heart_rate.dart';
import 'services/sound.dart';
import 'services/store.dart';
import 'services/vision.dart';

const appVersion = '2.2.0';

class LogEvent {
  LogEvent(this.key, {this.level, this.alert, this.risk, this.reasons = const [], this.t, this.km}) : ts = DateTime.now().millisecondsSinceEpoch;
  LogEvent.fromJson(Json j)
      : key = j['key'], ts = j['ts'], t = j['t'], alert = j['alert'], risk = j['risk'], km = (j['km'] as num?)?.toDouble(),
        level = j['lv'] == null ? null : Level.values.byName(j['lv']),
        reasons = [for (final r in (j['reasons'] as List? ?? const [])) Reason(r['key'], r['pts'])];
  final String key;
  final int ts;
  final int? t, risk;
  final double? km;
  final Level? level;
  final String? alert;
  final List<Reason> reasons;
  Json toJson() => {'key': key, 'ts': ts, 't': t, 'lv': level?.name, 'alert': alert, 'risk': risk, 'km': km, 'reasons': [for (final r in reasons) {'key': r.key, 'pts': r.pts}]};

  String get text => key != 'ev_level' ? tr(key)
      : tr('ev_level', {'lv': tr('lv_${level!.name}')}) + (alert != null && !alert!.startsWith('a_') ? ' — ${tr(alert!)}' : '') +
          (reasons.isEmpty ? '' : ' (${reasons.map((r) => tr(r.key)).join(', ')})') + (risk != null ? ' · Risk $risk' : '');

  /// Marked on the fatigue map (a red level caused by closed eyes is already counted as its own event).
  bool get danger => const ['ev_microsleep', 'ev_distance', 'ev_phone'].contains(key) ||
      (key == 'ev_level' && level == Level.red && !const ['o_microsleep', 'o_distance'].contains(alert));
}

class Session {
  Session(this.isTest, this.participant, this.camera);
  final start = DateTime.now().millisecondsSinceEpoch;
  final double t0 = now();
  bool isTest;
  final String participant, camera;
  final samples = <List<Object?>>[], events = <LogEvent>[];
  final road = RoadMap(), minutes = MinuteLog();
  double lastSample = 0;
  int yellow = 0, red = 0;
  String get id => start.toRadixString(36);
}

enum Phase { idle, starting, running }

/// The heart of the app: camera frames and sensors in, alerts and records out. The screens only show it.
class Monitor extends ChangeNotifier with WidgetsBindingObserver {
  Monitor(this.store, this.sound) {
    limit = (store.settings['limit'] as num? ?? 0).toDouble();
    WidgetsBinding.instance.addObserver(this);
  }

  final Store store;
  final Sound sound;
  final vision = Vision();
  final engine = Engine();
  final shadow = Engine();                   // the same frames without the pulse: camera vs camera + watch
  late final voice = VoiceQueue((k, done) => sound.say(k, language: opt('voiceKk') ? 'kk' : null).whenComplete(done), sound.cut, now);
  late final watch = HeartRate(onMeasurement: onHeartRate, onLost: _watchLost);

  Phase phase = Phase.idle;
  String idleTitle = 's_ready', idleSub = 's_readySub';
  String? error;
  CameraInfo? camera;
  EngineState? state;
  final frame = ValueNotifier<VisionFrame?>(null);        // every frame, for the points over the picture
  Session? session;
  Json? summary;
  final alerts = <LogEvent>[];

  // sensors
  Reading? hr, gps;
  double? testSpeed;
  double limit = 0;
  bool watchOn = false;
  final _rr = <(double, double)>[];
  StreamSubscription<Position>? _gpsSub;
  bool get gpsOn => _gpsSub != null;

  double fps = 0;
  int errors = 0;
  int _fpsN = 0;
  double _fpsT = 0, _uiT = 0;
  double light = 120;

  // phone
  PhoneTracker phone = PhoneTracker();
  Detected? phoneBox;
  bool phoneReady = false, _phoneWas = false, _attentionWas = false;
  Rect? _faceBox;

  // hooks for the guided test and the experiments
  Json? testMeta;
  TestRun? test;
  ({int seg, double left, bool done, double progress})? testInfo;
  void Function(EngineState st, VisionFrame f)? onState;
  void Function()? onStop;

  bool opt(String k) => store.settings[k] as bool? ?? (k == 'voiceOn');
  double get routeKm => (store.settings['routeKm'] as num? ?? 0).toDouble();
  bool get running => phase == Phase.running;
  Profile? get profile => Profile.of([for (final x in (store.lab['trials'] as List? ?? const [])) if (x['p'] == store.lab['participant']) (x as Map).cast<String, dynamic>()]);
  String get participant => store.lab['consent'] == true ? store.lab['participant'] as String? ?? '' : '';

  void changed() => notifyListeners();
  void setOpt(String k, Object? v) {
    store.set(k, v);
    if (k == 'phoneOn' && phase != Phase.idle) vision.phone(v == true);
    if (k == 'voiceOn' && v == false) {
      voice.reset();
      sound.cut();
    }
    changed();
  }

  void setLimit(double v) {
    limit = v;
    store.set('limit', v);
  }

  // ---------------------------------------------------------------- start / stop
  Future<bool> start() async {
    if (phase != Phase.idle) return phase == Phase.running;
    phase = Phase.starting;
    error = null;
    summary = null;
    idleTitle = 's_prep';
    idleSub = 's_prepSub';
    changed();
    try {
      if (!(await Permission.camera.request()).isGranted) {
        _fail('s_denied');
        return false;
      }
      idleTitle = 's_model';
      idleSub = 's_modelSub';
      changed();
      await vision.phone(opt('phoneOn'));
      final cam = await vision.start(onFrame: _onFrame, onNote: _onNote);
      if (phase != Phase.starting) {                   // cancelled while loading
        await vision.stop();
        return false;
      }
      camera = cam;
      await Vision.keepAwake(true);
      begin();
      _startGps();
      return true;
    } catch (e) {
      await vision.stop().catchError((_) {});
      if (phase != Phase.idle) _fail('', '$e');
      return false;
    }
  }

  void _fail(String sub, [String? text]) {
    phase = Phase.idle;
    idleTitle = 's_failed';
    idleSub = sub;
    error = text;
    changed();
  }

  /// Begins a session (without touching the camera, so tests can drive it).
  void begin() {
    engine.reset();
    shadow.reset();
    voice.reset();
    sound.cut();
    phone = PhoneTracker();
    phoneBox = null;
    _faceBox = null;
    phoneReady = _phoneWas = _attentionWas = false;
    errors = 0;
    session = Session(testMeta != null, participant, camera?.name ?? '');
    phase = Phase.running;
    addEvent('ev_start');
    changed();
  }

  Future<void> stop() async {
    if (phase == Phase.idle) return;
    final was = running;
    if (was) addEvent('ev_stop');
    phase = Phase.idle;
    cancelTest();
    onStop?.call();
    sound.setLevel(Level.green);
    voice.reset();
    sound.cut();
    _gpsSub?.cancel();
    _gpsSub = null;
    gps = null;
    state = null;
    frame.value = null;
    camera = null;
    fps = 0;
    idleTitle = 's_stopped';
    idleSub = 's_stoppedSub';
    changed();
    if (was) await _finish();
    changed();
    await vision.stop().catchError((_) {});
    await Vision.keepAwake(false).catchError((_) {});
  }

  Future<void> switchCamera() async {
    if (!running || (camera?.cameras ?? 0) < 2) return;
    try {
      camera = await vision.next();
      engine.reset();
      shadow.reset();
    } catch (e) {
      error = '$e';
    }
    changed();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (!running) return;
    if (state == AppLifecycleState.paused) {               // Android gives no camera in the background
      addEvent('ev_hidden', level: Level.yellow);
      sound.setLevel(Level.green);
      sound.caution();
      cancelTest();
    } else if (state == AppLifecycleState.resumed) {
      engine.resume();
      shadow.resume();
      session?.road.last = null;
      session?.minutes.last = null;
    }
  }

  void _onNote(String kind, String text) {
    if (kind == 'phoneError') {
      store.set('phoneOn', false);
      phoneBox = null;
      addEvent('ev_phoneFail');
    } else if (kind == 'error') {
      errors++;
      error = text;
      addEvent('s_lost', level: Level.yellow);
    }
    changed();
  }

  // ---------------------------------------------------------------- one frame
  void _onFrame(VisionFrame f) {
    if (!running) return;
    _fpsN++;
    if (f.t - _fpsT >= 1000) {
      fps = _fpsT == 0 ? 0 : _fpsN * 1000 / (f.t - _fpsT);
      _fpsN = 0;
      _fpsT = f.t;
    }
    light = f.light;
    process(f);
    frame.value = f;
  }

  void process(VisionFrame f) {
    final s = session!, t = f.t, lm = f.lm;
    if (lm != null) {
      final x0 = lm[234 * 2], x1 = lm[454 * 2];
      _faceBox = Rect.fromLTRB(x0 < x1 ? x0 : x1, lm[10 * 2 + 1], x0 < x1 ? x1 : x0, lm[152 * 2 + 1]);
    }
    final phoneOn = opt('phoneOn');
    if (!phoneOn) {
      phoneBox = null;
      phoneReady = false;
      phone.use = false;
    }
    if (phoneOn && f.objects != null) phoneBox = pickPhone(f.objects!);
    if (phoneOn && f.hands != null) {
      phone.observe(t, phone: phoneBox?.box, hands: f.hands!, face: _faceBox);
      phoneReady = true;
    }
    EngineInput input(Reading? pulse) => EngineInput(t: t, lm: lm, hr: pulse, speed: testSpeed != null ? Reading(testSpeed!, 'test', t) : gps, limit: limit,
        light: f.light, distLimit: opt('distOn') ? distLimitM : 0, phone: phoneOn && phone.use);
    final st = engine.update(input(hr));
    shadow.update(input(null));
    st.hrv = _hrv(t);
    st.attention = phoneOn && PhoneTracker.attention(st);
    state = st;
    for (final e in st.events) {
      _event(e);
    }
    s.road.push(st, t, s.t0);
    s.minutes.push(st, t);
    if (st.attention && !_attentionWas) addEvent('ev_attention');
    if (st.phoneUse && !_phoneWas) addEvent('ev_phone', level: Level.yellow);
    _attentionWas = st.attention;
    _phoneWas = st.phoneUse;
    sound.setLevel(st.level);
    // the guided test has its own voice; a level that is only held for 3 s has no cause any more
    if (opt('voiceOn') && testMeta == null && st.level == st.target && voiceFor[st.alert] != null) voice.request(voiceFor[st.alert]!, t);
    if (testMeta != null) _testStep(st);
    onState?.call(st, f);
    _sample(st, t);
    if (t - _uiT >= 100 || t < _uiT) {                 // ten screen updates a second are enough
      _uiT = t;
      changed();
    }
  }

  void _event(EngineEvent e) {
    switch (e.type) {
      case 'calibrated':
        final p = store.lab['useProfile'] == true ? profile : null;
        if (p != null && p.fits(engine.base!.ear)) {
          engine.base!.ear = p.ear;
          shadow.base?.ear = p.ear;
        }
        addEvent('ev_calibrated');
      case 'yawn': addEvent('ev_yawn');
      case 'nod': addEvent('ev_nod');
      case 'microsleep': addEvent('ev_microsleep', level: Level.red);
      case 'distance': addEvent('ev_distance', level: Level.red);
      case 'faceLost': addEvent('ev_faceLost');
      case 'level' when e.to != Level.green:
        addEvent('ev_level', level: e.to, alert: e.alert, risk: e.risk, reasons: e.reasons);
        e.to == Level.red ? session!.red++ : session!.yellow++;
    }
  }

  void addEvent(String key, {Level? level, String? alert, int? risk, List<Reason> reasons = const []}) {
    final s = session;
    final e = LogEvent(key, level: level, alert: alert, risk: risk, reasons: reasons, t: s == null ? null : ((now() - s.t0) / 1000).round(),
        km: s != null && state?.speed != null ? double.parse(s.road.km.toStringAsFixed(3)) : null);
    alerts.insert(0, e);
    if (alerts.length > 40) alerts.removeLast();
    s?.events.add(e);
  }

  void _sample(EngineState st, double t) {
    final s = session!;
    if (!st.running || t - s.lastSample < 1000) return;
    s.lastSample = t;
    Object? r(double? v, [int k = 3]) => v == null ? '' : double.parse(v.toStringAsFixed(k));
    Object? score(int v) => st.unknown ? '' : v;
    s.samples.add([r((t - s.t0) / 1000, 1), st.face ? 1 : 0, r(st.face ? st.earV : null), r(st.perclos), st.eyeClosed ? 1 : 0, st.blinkRate, r(st.face ? st.marV : null), st.yawns, st.head ?? '', st.nods,
      r(st.hr, 0), st.hr != null ? st.hrSource : '', r(st.speed, 0), st.speed != null ? st.speedSource : '', st.limit > 0 ? st.limit : '',
      score(st.scoreA), score(st.scoreB), score(st.fatigue), score(st.risk), st.level.name, st.reasons.map((x) => x.key.substring(2)).join('|'),
      st.dataQuality ?? '', r(st.hrv, 0), st.unknown ? 1 : 0, r(fps, 1), camera?.delegate ?? '', errors,
      st.hr != null && hr != null ? r((t - hr!.t) / 1000, 1) : '', st.speed != null ? r(s.road.km) : '', st.closedFor > 0 ? r(st.closedM, 1) : '', st.phoneUse ? 1 : 0, st.attention ? 1 : 0]);
    if (s.samples.length > 3 * 3600) s.samples.removeAt(0);
  }

  Future<void> _finish() async {
    final s = session!;
    session = null;
    s.road.flush(now(), s.t0);
    List<num> col(int i) => [for (final r in s.samples) if (r[i] is num) r[i] as num];
    int? avg(List<num> a) => a.isEmpty ? null : jsRound(a.reduce((x, y) => x + y) / a.length);
    final risk = col(18), end = DateTime.now().millisecondsSinceEpoch;
    int count(String k) => s.events.where((e) => e.key == k).length;
    final events = s.events.where((e) => e.level != null || const ['ev_yawn', 'ev_nod', 'ev_faceLost', 'ev_calibrated', 'ev_attention'].contains(e.key)).toList();
    summary = {
      'id': s.id, 'start': s.start, 'end': end, 'durMs': end - s.start, 'isTest': s.isTest, 'camera': s.camera, 'participant': s.participant,
      'avgRisk': avg(risk), 'maxRisk': risk.isEmpty ? null : risk.reduce((a, b) => a > b ? a : b), 'avgFatigue': avg(col(17)), 'yellow': s.yellow, 'red': s.red,
      'microsleeps': count('ev_microsleep'), 'yawns': count('ev_yawn'), 'version': appVersion, 'routeKm': routeKm, 'distKm': double.parse(s.road.km.toStringAsFixed(2)),
      'events': [for (final e in events.skip(events.length > 300 ? events.length - 300 : 0)) e.toJson()],
      'map': [for (final x in s.road.ticks) x.toJson()], 'minutes': s.minutes.rows,
    };
    await store.saveSession(summary!, s.samples);
  }

  // ---------------------------------------------------------------- sensors
  void onHeartRate(int bpm, List<double> rr) {
    final t = now();
    if (bpm > 30 && bpm < 220) hr = Reading(bpm.toDouble(), 'ble', t);
    for (final x in rr) {
      if (x > 270 && x < 2000) _rr.add((t, x));
    }
    _rr.removeWhere((x) => x.$1 < t - 60000);
  }

  double? _hrv(double t) => _rr.isNotEmpty && t - _rr.last.$1 <= Cfg.hrStaleMs ? rmssd([for (final x in _rr) if (x.$1 >= t - 60000) x.$2]) : null;

  void setManualHr(double? v) {
    if (v != null && v > 30 && v < 220) {
      hr = Reading(v, 'manual', now());
    } else if (hr?.source == 'manual') {
      hr = null;
    }
    changed();
  }

  /// Returns an error text or null.
  Future<String?> toggleWatch(BuildContext context) async {
    if (watchOn) {
      await watch.disconnect();
      _watchLost();
      return null;
    }
    final r = await watch.connect(context);
    if (r == 'ok') {
      watchOn = true;
      addEvent('ev_bleOn');
      changed();
    }
    return r == 'ok' || r == 'cancel' ? null : '${tr('bleFail')}\n$r';
  }

  void _watchLost() {                                  // "no data" at once: the old value leaves the calculation
    if (!watchOn) return;
    watchOn = false;
    if (hr?.source == 'ble') hr = null;
    _rr.clear();
    addEvent('ev_bleLost', level: Level.yellow);
    changed();
  }

  Future<void> _startGps() async {
    try {
      if (!(await Permission.locationWhenInUse.request()).isGranted) {
        addEvent('ev_gpsOff');
        return;
      }
      if (!running || _gpsSub != null) return;
      _gpsSub = Geolocator.getPositionStream(locationSettings: AndroidSettings(accuracy: LocationAccuracy.best, forceLocationManager: true, // plain GPS, no Google dialog
           intervalDuration: const Duration(seconds: 1))).listen(
        // only the speed is used; coordinates are dropped here
        (p) => gps = p.speed >= 0 && p.speed.isFinite && p.speedAccuracy > 0 ? Reading(p.speed * 3.6, 'gps', now()) : null,
        onError: (_) => gps = null,
      );
    } catch (_) {}
  }

  // ---------------------------------------------------------------- guided test
  Future<void> startTest(Json meta) async {
    testMeta = meta;
    test = null;
    testInfo = null;
    if (running) {
      engine.reset();                                  // fresh calibration for a clean test
      shadow.reset();
      session!.isTest = true;
    } else if (!await start()) {
      cancelTest();
      return;
    }
    voice.reset();
    sound.say('t_wait');
    changed();
  }

  void cancelTest() {
    if (testMeta == null) return;
    testMeta = null;
    test = null;
    testInfo = null;
    sound.cut();
    changed();
  }

  void _testStep(EngineState st) {
    if (!engine.calibrated) return;
    test ??= TestRun();
    final old = testInfo?.seg, i = testInfo = test!.step(st);
    if (i.done) {
      store.addTest({'id': DateTime.now().millisecondsSinceEpoch.toRadixString(36), 'date': DateTime.now().millisecondsSinceEpoch, ...testMeta!,
        'del': camera?.delegate ?? '', 'version': appVersion, 'metrics': test!.metrics()});
      testMeta = null;
      test = null;
      testInfo = null;
      sound.chime();
      sound.say('t_done');
      testsDone.value++;
    } else if (i.seg != old) {
      sound.chime();
      sound.say(protocol[i.seg].key);
    }
  }

  final testsDone = ValueNotifier(0);

  // ---------------------------------------------------------------- data
  Future<void> clearAll() async {
    await store.clear();
    await sound.deleteRecord();
    alerts.clear();
    summary = null;
    limit = 0;
    changed();
  }

  Future<void> deleteParticipant(String p) async {
    for (final k in const ['trials', 'labelled', 'phone', 'night', 'react']) {
      (store.lab[k] as List?)?.removeWhere((x) => x['p'] == p);
    }
    store.lab.remove('model');                         // it may have learned from the deleted recordings
    store.lab['consent'] = false;
    await store.saveLab();
    await store.deleteSessions((s) => s['participant'] == p);
    await store.deleteTests((t) => '${t['participant']}'.toUpperCase() == p);
    changed();
  }

  static Future<Monitor> create() async {
    final store = await Store.open();
    lang = store.settings['lang'] as String? ?? detectLang(Platform.localeName);
    final m = Monitor(store, Sound(Directory('${store.dir.parent.path}/voice')));
    unawaited(m.sound.init().catchError((_) {}));
    return m;
  }
}
