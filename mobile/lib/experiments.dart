import 'dart:async';
import 'dart:isolate';
import 'dart:math' as math;

import 'package:flutter/foundation.dart';

import 'core/engine.dart';
import 'core/forecast.dart';
import 'core/phone.dart';
import 'core/profile.dart';
import 'i18n.dart';
import 'monitor.dart';
import 'services/clock.dart';
import 'services/store.dart';
import 'services/vision.dart';

class _Trial {
  _Trial(this.kind, this.data);
  final String kind;                                   // base | label | phone | night
  final Json data;
  double? t0, last, open;
  final base = BaselineTrial();
  ClosureDetector? fixed, own;
  final full = LevelIntervals(), cam = LevelIntervals(), marks = <Interval>[];
  bool hr = false, use = false, attention = false;
  int n = 0, visible = 0;
}

/// Research tasks of the guide. One runs at a time, driven by the camera frames of [Monitor].
class Experiments extends ChangeNotifier {
  Experiments(this.m) {
    m.onState = _frame;
    m.onStop = _stopped;
  }

  final Monitor m;
  Json get data => m.store.lab;
  final messages = <String, String>{};
  static const attemptMs = 6000, nightMs = 60000, reactions = 12;
  static const answers = ['v_eyes', 'v_fatigue', 'v_face'];
  _Trial? _x;
  String? recording;
  bool training = false;

  String get who => data['participant'] as String? ?? '';
  bool get consent => data['consent'] == true;
  bool get allowed => who.isNotEmpty && consent;
  bool get busy => _x != null || _react != null;
  bool get labelling => _x?.kind == 'label';
  bool get marking => _x?.open != null;
  bool get reacting => _react != null;
  Json? get model => (data['model'] as Map?)?.cast<String, dynamic>();
  List<Json> list(String k) => [for (final x in data[k] as List? ?? const []) (x as Map).cast<String, dynamic>()];
  List<Json> mine(String k) => list(k).where((x) => x['p'] == who).toList();

  void _say(String kind, String key, [Map<String, Object?> p = const {}]) {
    final s = tr(key, p);
    if (messages[kind] == s) return;
    messages[kind] = s;
    notifyListeners();
  }

  void setWho(String v) {
    final code = v.replaceAll(RegExp(r'[^\w-]'), '').toUpperCase();
    if (code == who) return;
    data['participant'] = code;
    data['consent'] = false;                           // consent is personal
    m.store.saveLab();
    notifyListeners();
  }

  void set(String key, Object? v) {
    data[key] = v;
    m.store.saveLab();
    notifyListeners();
  }

  void _add(String k, Json v) {
    final a = [...list(k), {'p': who, 'date': DateTime.now().millisecondsSinceEpoch, ...v}];
    set(k, a.skip(math.max(0, a.length - 300)).toList());
  }

  Future<void> deleteWho() async {
    await m.deleteParticipant(who);
    notifyListeners();
  }

  void reload() {
    messages.clear();
    _x = null;
    _react?.timer?.cancel();
    _react = null;
    notifyListeners();
  }

  // ---------------------------------------------------------------- trials with the camera
  Future<void> begin(String kind, [Json d = const {}]) async {
    if (busy || !allowed || m.testMeta != null) return;
    final x = _x = _Trial(kind, d);
    _say(kind, 'x_wait');
    notifyListeners();
    if (!m.running && !await m.start()) {
      if (_x == x) _x = null;
      _say(kind, 's_failed');
      notifyListeners();
      return;
    }
    if (kind == 'phone') m.phone = PhoneTracker();
    if (kind == 'night') m.vision.contrast(true).ignore();
  }

  void _end(String key) {
    final x = _x!;
    _x = null;
    if (x.kind == 'night') m.vision.contrast(false).ignore();
    _say(x.kind, key);
    notifyListeners();
  }

  void _stopped() {
    if (_x != null) labelling && _x!.last != null ? finishLabel() : _end('x_cancel');
  }

  void _frame(EngineState st, VisionFrame f) {
    final x = _x;
    if (x == null || !st.running) return;
    final t = st.t, el = t - (x.t0 ??= t);
    void left(num total) => _say(x.kind, 'x_left', {'n': math.max(0, ((total - el) / 1000).ceil())});
    switch (x.kind) {
      case 'base':
        x.base.push(st, m.engine.base!);
        left(BaselineTrial.ms);
        if (el >= BaselineTrial.ms) {
          final r = x.base.result();
          if (r != null) _add('trials', r);
          _end(r != null ? 'x_saved' : 'x_little');
        }
      case 'label':
        final e = st.face ? st.earV : null;
        (x.fixed ??= ClosureDetector(Cfg.fixedEarClosed)).push(t, e);
        (x.own ??= ClosureDetector((m.profile?.ear ?? m.engine.base!.ear) * Cfg.eyeCloseRatio)).push(t, e);
        x.full.push(t, st.level);
        x.cam.push(t, m.shadow.level);
        x.hr |= st.hrDrop != null;
        x.last = t;
        _say('label', 'x_rec', {'n': (el / 1000).floor(), 'k': x.marks.length});
      case 'phone':
        if (el >= attemptMs) {
          final a = x.data['action'] as String, ok = phoneOk(a, x.use, x.attention);
          _add('phone', {...x.data, 'phone': x.use, 'attention': x.attention, 'ok': ok});
          _end(ok ? 'x_right' : 'x_wrong');
          return;
        }
        x.use |= m.phone.use;
        x.attention |= PhoneTracker.attention(st);
        left(attemptMs);
      case 'night':
        x.n++;
        if (eyesVisible(f.lm, f.contrast)) x.visible++;
        left(nightMs);
        if (el >= nightMs) {
          _add('night', {...x.data, 'n': x.n, 'vis': x.visible, 'pct': 100 * x.visible / x.n});
          _end('x_saved');
        }
    }
  }

  // the observer holds the button while a dangerous event lasts
  void markDown() {
    if (labelling && _x!.t0 != null && _x!.open == null) {
      _x!.open = now();
      notifyListeners();
    }
  }

  void markUp() {
    final x = _x;
    if (x?.open == null) return;
    x!.marks.add((x.open!, now()));
    x.open = null;
    notifyListeners();
  }

  void finishLabel() {
    markUp();
    final x = _x!;
    if (x.last == null) {
      _end('x_cancel');
      return;
    }
    Json score(List<Interval> iv) => scoreAlarms(iv, x.marks);
    _add('labelled', {'ms': x.last! - x.t0!, 'fixed': score(x.fixed!.iv), 'own': score(x.own!.iv), 'cam': score(x.cam.iv), 'full': x.hr ? score(x.full.iv) : null, 'byProfile': m.profile != null});
    _end('x_saved');
  }

  // ---------------------------------------------------------------- beep vs Kazakh message
  _Reaction? _react;
  void beep(String key) => switch (key) { 'v_eyes' => m.sound.siren(), 'v_fatigue' => m.sound.caution(), _ => m.sound.chime() };

  void startReact() {
    if (busy || m.phase != Phase.idle || !allowed) return;
    _react = _Reaction();
    _nextReact();
    notifyListeners();
  }

  void stopReact(String key) {
    _react?.timer?.cancel();
    _react = null;
    m.sound.cut();
    _say('react', key);
    notifyListeners();
  }

  void _nextReact() {
    final r = _react!;
    if (r.n >= reactions) {
      Json sum(String mode) {
        final a = r.res.where((x) => x.mode == mode).toList(), ok = [for (final x in a) if (x.ok) x.ms];
        return {'n': a.length, 'err': a.length - ok.length, 'ms': ok.isEmpty ? null : median(ok)};
      }
      _add('react', {'tone': sum('tone'), 'voice': sum('voice')});
      stopReact('x_saved');
      return;
    }
    _say('react', 'x_ready', {'n': r.n + 1, 'k': reactions});
    r.timer = Timer(Duration(milliseconds: 2000 + r.rnd.nextInt(2000)), () async {
      final n = r.n;
      r.key = answers[r.rnd.nextInt(3)];
      r.mode = r.n.isOdd ? 'voice' : 'tone';
      void begun() {
        if (_react != r || r.n != n || r.key == null) return;
        r.t0 ??= now();
        _say('react', 'x_now');
      }
      if (r.mode == 'tone') {
        beep(r.key!);
        begun();
      } else if (!await m.sound.say(r.key!, language: 'kk', strict: true, started: begun) && _react == r && r.n == n) {
        stopReact('x_noVoice');
      }
    });
  }

  /// Before the test the buttons play their beep, so the participant can learn it.
  void answer(String key) {
    final r = _react;
    if (r == null) {
      beep(key);
      return;
    }
    if (r.t0 == null) return;
    r.res.add((mode: r.mode, ok: key == r.key, ms: now() - r.t0!));
    r.key = r.t0 = null;
    r.n++;
    m.sound.cut();
    _nextReact();
  }

  // ---------------------------------------------------------------- own recordings of the phrases
  Timer? _recTimer;
  Future<bool> record(String key) async {
    if (recording != null) {
      if (recording == key) await _stopRecord();
      return true;
    }
    if (!await m.sound.record(key)) return false;
    recording = key;
    _recTimer = Timer(const Duration(seconds: 10), _stopRecord);
    notifyListeners();
    return true;
  }

  Future<void> _stopRecord() async {
    _recTimer?.cancel();
    if (recording == null) return;
    await m.sound.stopRecord();
    recording = null;
    notifyListeners();
  }

  Future<void> deleteRecord(String key) async {
    await m.sound.deleteRecord(key);
    notifyListeners();
  }

  // ---------------------------------------------------------------- forecast training
  List<Recording> get recordings => [
        for (final s in m.store.sessions)
          if (s['isTest'] != true && s['minutes'] != null)
            (participant: s['participant'] as String? ?? '', minutes: [for (final r in s['minutes'] as List) (r as List).cast<num?>()]),
      ];

  static Future<Json> _evaluate(List<Recording> r) => Isolate.run(() => evaluate(r));

  Future<void> train() async {
    if (training) return;
    training = true;
    _say('train', 'x_training');
    try {
      final r = await _evaluate(recordings);
      if (r['ok'] == true) {
        set('model', {'date': DateTime.now().millisecondsSinceEpoch, ...r});
        _say('train', 'x_saved');
      } else {
        _say('train', 'x_trNeed', {'r': r['recs'], 'p': r['people']});
      }
    } finally {
      training = false;
      notifyListeners();
    }
  }

  Future<void> exportMinutes() async {
    final rows = <List<Object?>>[
      for (final s in m.store.sessions)
        if (s['isTest'] != true && s['minutes'] != null)
          for (final (i, r) in (s['minutes'] as List).indexed)
            [s['participant'] ?? '', s['id'], ...r as List, for (final h in horizons) i + h < (s['minutes'] as List).length ? s['minutes'][i + h][1] : ''],
    ];
    if (rows.isEmpty) {
      _say('train', 'x_none');
      return;
    }
    await shareFile('minutes.csv', toCsv(['participant', 'session', ...minuteCols, for (final h in horizons) 'risk_after_${h}min'], rows));
  }
}

class _Reaction {
  final rnd = math.Random();
  int n = 0;
  Timer? timer;
  String? key;
  String mode = 'tone';
  double? t0;
  final res = <({String mode, bool ok, double ms})>[];
}
