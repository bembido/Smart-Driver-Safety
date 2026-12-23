import 'dart:math' as math;

/// AI Analysis Engine: a line-by-line Dart version of ../js/engine.js.
/// Pure logic (no camera, no UI). test/parity_test.dart compares both versions on the same input.
class Cfg {
  static const calibMs = 6000.0, minCalibFrames = 20, minBaseEar = 0.12;
  static const eyeCloseRatio = 0.70, eyeOpenRatio = 0.80;
  static const minBlinkMs = 60.0, longBlinkMs = 500.0, microsleepMs = 1500.0, distFloorMs = 500.0;
  static const perclosWinMs = 60000.0, perclosMinMs = 10000.0;
  static const yawnMarAbs = 0.55, yawnMarAboveBase = 0.30, yawnMinMs = 1200.0, yawnWinMs = 300000.0;
  static const pitchDown = 0.09, pitchUp = 0.12, yawDev = 0.14, rollDeg = 20.0;
  static const nodMinMs = 300.0, nodMaxMs = 2500.0, nodWinMs = 300000.0;
  static const faceLostWarnMs = 2500.0, faceLostDangerMs = 6000.0;
  static const hrStaleMs = 10000.0, manualHrStaleMs = 180000.0, hrBaselineMs = 300000.0, hrWinMs = 60000.0;
  static const gpsStaleMs = 5000.0;
  static const weights = {'perclos': 35.0, 'eyes': 15.0, 'yawn': 20.0, 'head': 20.0, 'hr': 10.0};
  static const levelYellow = 31, levelRed = 61;
  static const speedFrom = 40.0, speedTo = 120.0, speedBoost = 0.5;
  static const overspeedPts = 30.0, overspeedFull = 0.25, holdDownMs = 3000.0;
  static const qualityWinMs = 5000.0, minQuality = 0.5;
  static const lightDark = 20.0, lightOk = 50.0, lightBright = 235.0;
  static const confirmMs = 4000.0, confirmRelief = 0.7, shortGapMs = 400.0, manualHrQ = 0.5;
  static const fixedEarClosed = 0.20;
}

double clamp(num x, [num a = 0, num b = 1]) => math.min(b, math.max(a, x)).toDouble();
int jsRound(num x) => (x + 0.5).floor();

double median(List<double> a) {
  if (a.isEmpty) return double.nan;
  final s = [...a]..sort();
  final m = s.length >> 1;
  return s.length.isOdd ? s[m] : (s[m - 1] + s[m]) / 2;
}

/// Face landmarks in pixels: [x0, y0, x1, y1, …] (478 points of MediaPipe Face Landmarker).
typedef Landmarks = List<double>;

const eyeR = [33, 160, 158, 133, 153, 144];
const eyeL = [362, 385, 387, 263, 373, 380];

double _dist(Landmarks p, int a, int b) {
  final dx = p[a * 2] - p[b * 2], dy = p[a * 2 + 1] - p[b * 2 + 1];
  return math.sqrt(dx * dx + dy * dy);
}

double ear(Landmarks p, List<int> i) {
  final w = _dist(p, i[0], i[3]);
  return w > 0 ? (_dist(p, i[1], i[5]) + _dist(p, i[2], i[4])) / (2 * w) : 0;
}

double mar(Landmarks p) {
  final w = _dist(p, 78, 308);
  return w > 0 ? _dist(p, 13, 14) / w : 0;
}

({double pitch, double yaw, double roll}) headPose(Landmarks p) {
  double x(int i) => p[i * 2];
  double y(int i) => p[i * 2 + 1];
  final faceH = y(152) - y(10), fw = x(454) - x(234);
  return (
    pitch: faceH != 0 ? (y(1) - y(10)) / faceH : 0.5,
    yaw: fw != 0 ? (x(1) - x(234)) / fw - 0.5 : 0,
    roll: math.atan2(y(263) - y(33), x(263) - x(33)) * 180 / math.pi,
  );
}

double _angDiff(double d) => (d + 540).remainder(360) - 180;

/// HRV: RMSSD (ms) of successive RR intervals. Shown for research only.
double? rmssd(List<double> rr) {
  if (rr.length < 3) return null;
  var s = 0.0;
  for (var i = 1; i < rr.length; i++) {
    s += math.pow(rr[i] - rr[i - 1], 2);
  }
  return math.sqrt(s / (rr.length - 1));
}

double lightQuality(double? light) {
  if (light == null || !light.isFinite) return 1;
  if (light > Cfg.lightBright) return 0.8;
  return 0.5 + 0.5 * clamp((light - Cfg.lightDark) / (Cfg.lightOk - Cfg.lightDark));
}

enum Level { green, yellow, red }

Level band(num score) {
  final s = jsRound(score);
  return s >= Cfg.levelRed ? Level.red : s >= Cfg.levelYellow ? Level.yellow : Level.green;
}

class Reading {
  const Reading(this.value, this.source, this.t);
  final double value;
  final String source; // ble | manual | gps | test
  final double t;
}

class EngineInput {
  const EngineInput({required this.t, this.lm, this.hr, this.speed, this.limit = 0, this.light, this.distLimit = 0, this.phone = false});
  final double t;
  final Landmarks? lm;
  final Reading? hr, speed;
  final double limit, distLimit;
  final double? light;
  final bool phone;
}

class EngineEvent {
  const EngineEvent(this.type, {this.dur = 0, this.to, this.alert, this.risk, this.reasons = const []});
  final String type;
  final double dur;
  final Level? to;
  final String? alert;
  final int? risk;
  final List<Reason> reasons;
}

class Reason {
  const Reason(this.key, this.pts);
  final String key;
  final int pts;
}

class Baseline {
  Baseline(this.ear, this.mar, this.pitch, this.yaw, this.roll);
  double ear;
  final double mar, pitch, yaw, roll;
}

/// Result of one frame.
class EngineState {
  EngineState(this.t, this.dt, this.face);
  final double t, dt;
  final bool face;
  final List<EngineEvent> events = [];
  bool running = false;
  // sensors
  double? hr, hrBase, hrMed, hrChange, hrDrop, speed, speedQ;
  String? hrSource, speedSource;
  double limit = 0, closeLimit = Cfg.microsleepMs;
  bool phoneUse = false, attention = false;
  // camera
  double faceRatio = 0, lightQ = 1, camQ = 0;
  double? earV, marV, pitch, yaw, roll, closedM, hrv;
  String? head;
  bool mouthOpen = false, yawning = false, eyeClosed = false;
  double perclos = 0, perclosA = 0, perclosCoverage = 0, closedFor = 0, closedForA = 0, headFor = 0, faceLostFor = 0;
  int blinkRate = 0, longBlinks = 0, yawns = 0, nods = 0, calibLeft = 0;
  bool calibWarn = false;
  // score
  int fatigue = 0, scoreA = 0, scoreB = 0, risk = 0;
  int? dataQuality;
  bool unknown = false, confirmed = false, overspeed = false;
  Level level = Level.green, target = Level.green;
  String alert = 'a_calib';
  List<Reason> reasons = [];
  Map<String, Level>? models;
}

class Engine {
  Engine() {
    reset();
  }

  final _cEar = <double>[], _cMar = <double>[], _cPitch = <double>[], _cYaw = <double>[], _cRoll = <double>[];
  double _cMs = 0;
  bool _cWarn = false;
  Baseline? base;
  double? _lastT;
  bool _eyeClosed = false, _microFired = false, _distFired = false, _yawnLatched = false, _drowsyAtLoss = false;
  double _closedSince = 0, _closedSinceA = 0, _headSince = 0, _downSince = 0;
  double? _mouthSince, _faceLostSince, _hrFirstT, _lastHrT, _hrBase, _lowerSince;
  final _closeEvents = <({double t, double dur})>[];
  // time windows with running sums: [t, dt, flag]
  final _perc = _Window(Cfg.perclosWinMs), _percA = _Window(Cfg.perclosWinMs), _faceHist = _Window(Cfg.qualityWinMs);
  final _yawns = <double>[], _nods = <double>[], _hrVals = <double>[];
  final _hrWin = <(double, double)>[];
  String _headState = 'normal';
  Level level = Level.green;
  double _confirm = 0;

  bool get calibrated => base != null;

  void _clearCalib() {
    for (final l in [_cEar, _cMar, _cPitch, _cYaw, _cRoll]) {
      l.clear();
    }
    _cMs = 0;
  }

  void reset() {
    _clearCalib();
    _cWarn = false;
    base = null;
    _closeEvents.clear();
    for (final w in [_perc, _percA, _faceHist]) {
      w.clear();
    }
    for (final l in [_yawns, _nods, _hrVals]) {
      l.clear();
    }
    _hrWin.clear();
    _downSince = 0;
    _closedSinceA = 0;
    _hrFirstT = _hrBase = _lastHrT = _lowerSince = null;
    level = Level.green;
    resume();
  }

  /// After a pause: forget short-term states, keep the baseline and the history.
  void resume() {
    _lastT = null;
    _eyeClosed = _microFired = _distFired = _yawnLatched = _drowsyAtLoss = false;
    _closedSince = _headSince = 0;
    _mouthSince = _faceLostSince = null;
    _headState = 'normal';
    _confirm = 0;
  }

  EngineState update(EngineInput input) {
    final t = input.t, lm = input.lm;
    final dt = _lastT == null ? 0.0 : clamp(t - _lastT!, 0, 200);
    _lastT = t;
    final st = EngineState(t, dt, lm != null)..running = base != null;

    // ---------- sensors ----------
    final hr = input.hr;
    final hrFresh = hr != null && hr.value > 30 && hr.value < 220 && t - hr.t <= (hr.source == 'manual' ? Cfg.manualHrStaleMs : Cfg.hrStaleMs);
    if (hrFresh && hr.t != _lastHrT) {
      _lastHrT = hr.t;
      _hrFirstT ??= t;
      if (t - _hrFirstT! <= Cfg.hrBaselineMs) _hrVals.add(hr.value);
      _hrWin.add((hr.t, hr.value));
    }
    if (_hrBase == null && _hrFirstT != null && t - _hrFirstT! > Cfg.hrBaselineMs && _hrVals.isNotEmpty) _hrBase = median(_hrVals);
    while (_hrWin.length > 1 && _hrWin.first.$1 < t - Cfg.hrWinMs) {
      _hrWin.removeAt(0);
    }
    st.hr = hrFresh ? hr.value : null;
    st.hrSource = hr?.source;
    st.hrBase = _hrBase;
    if (hrFresh) {
      st.hrMed = median([for (final x in _hrWin) x.$2]);
      if (_hrBase != null) {
        st.hrChange = (st.hrMed! - _hrBase!) / _hrBase!;
        st.hrDrop = math.max(0, -st.hrChange!);
      }
    }
    final sp = input.speed;
    final spFresh = sp != null && sp.value.isFinite && (sp.source == 'test' || t - sp.t <= Cfg.gpsStaleMs);
    st.speed = spFresh ? math.max(0, sp.value) : null;
    st.speedSource = sp?.source;
    st.limit = input.limit > 0 ? input.limit : 0;
    st.closeLimit = input.distLimit > 0 && (st.speed ?? 0) > 0
        ? math.min(Cfg.microsleepMs, math.max(Cfg.distFloorMs, 3600 * input.distLimit / st.speed!))
        : Cfg.microsleepMs;
    st.phoneUse = input.phone;
    st.speedQ = spFresh ? 1 : sp != null ? 0 : null;

    // ---------- camera data quality ----------
    _faceHist.add(t, dt, lm != null);
    st.faceRatio = _faceHist.total > 0 ? _faceHist.on / _faceHist.total : (lm != null ? 1 : 0);
    st.lightQ = lightQuality(input.light);
    st.camQ = st.faceRatio * st.lightQ;

    // ---------- calibration ----------
    if (base == null) {
      if (lm != null) {
        final e = (ear(lm, eyeR) + ear(lm, eyeL)) / 2, hp = headPose(lm);
        _cEar.add(e);
        _cMar.add(mar(lm));
        _cPitch.add(hp.pitch);
        _cYaw.add(hp.yaw);
        _cRoll.add(hp.roll);
        _cMs += dt;
        st.earV = e;
        if (_cMs >= Cfg.calibMs && _cEar.length >= Cfg.minCalibFrames) {
          if (median(_cEar) < Cfg.minBaseEar) {
            _clearCalib();
            _cWarn = true;
          } else {
            base = Baseline(median(_cEar), median(_cMar), median(_cPitch), median(_cYaw), median(_cRoll));
            st.events.add(const EngineEvent('calibrated'));
          }
        }
      }
      st.calibLeft = math.max(0, ((Cfg.calibMs - _cMs) / 1000).ceil());
      st.calibWarn = _cWarn;
      st.running = base != null;
      if (base == null) return _finish(st, false);
    }

    // ---------- camera signals ----------
    final b = base!;
    if (lm != null) {
      if (_faceLostSince != null) st.events.add(EngineEvent('faceBack', dur: t - _faceLostSince!));
      _faceLostSince = null;
      final e = (ear(lm, eyeR) + ear(lm, eyeL)) / 2, m = mar(lm), hp = headPose(lm);
      st.earV = e;
      st.marV = m;

      // mouth / yawn
      final yThr = math.max(Cfg.yawnMarAbs, b.mar + Cfg.yawnMarAboveBase), mouthOpen = m > yThr;
      if (mouthOpen) {
        _mouthSince ??= t;
        if (!_yawnLatched && t - _mouthSince! >= Cfg.yawnMinMs) {
          _yawns.add(t);
          _yawnLatched = true;
          st.events.add(const EngineEvent('yawn'));
        }
      } else if (m < yThr * 0.85) {
        if (_yawnLatched && _mouthSince != null) st.events.add(EngineEvent('yawnEnd', dur: t - _mouthSince!));
        _mouthSince = null;
        _yawnLatched = false;
      }
      st.mouthOpen = mouthOpen;
      st.yawning = _yawnLatched;

      // eyes (hysteresis)
      if (!_eyeClosed && e < b.ear * Cfg.eyeCloseRatio) {
        _eyeClosed = true;
        _closedSince = t;
      } else if (_eyeClosed && e > b.ear * Cfg.eyeOpenRatio) {
        final dur = t - _closedSince;
        if (dur >= Cfg.minBlinkMs) {
          _closeEvents.add((t: t, dur: dur));
          st.events.add(EngineEvent('blink', dur: dur));
        }
        _eyeClosed = _microFired = _distFired = false;
        _closedSince = 0;
      }
      _perc.add(t, dt, _eyeClosed && !mouthOpen);   // a wide yawn squeezes the eyes: not counted
      final closedA = e < Cfg.fixedEarClosed;       // model A: fixed threshold, no baseline
      if (!closedA) {
        _closedSinceA = 0;
      } else if (_closedSinceA == 0) {
        _closedSinceA = t;
      }
      _percA.add(t, dt, closedA);

      // head
      final dp = hp.pitch - b.pitch, dy = hp.yaw - b.yaw, dr = _angDiff(hp.roll - b.roll);
      final hs = dp > Cfg.pitchDown ? 'down'
          : dp < -Cfg.pitchUp ? 'up'
          : dy.abs() > Cfg.yawDev ? 'turned'
          : dr.abs() > Cfg.rollDeg ? 'tilted' : 'normal';
      if (hs == 'down' && _headState != 'down') _downSince = t;
      if (_headState == 'down' && hs != 'down') {
        final d = t - _downSince;
        if (d >= Cfg.nodMinMs && d <= Cfg.nodMaxMs) {
          _nods.add(t);
          st.events.add(EngineEvent('nod', dur: d));
        }
      }
      if (hs != 'normal' && _headState == 'normal') _headSince = t;
      _headState = hs;
      st.head = hs;
      st.pitch = dp;
      st.yaw = dy;
      st.roll = dr;
    } else {
      if (_faceLostSince == null) {
        _faceLostSince = t;
        _drowsyAtLoss = _eyeClosed || _headState == 'down';
        st.events.add(const EngineEvent('faceLost'));
      }
      _closedSinceA = 0;
      if (t - _faceLostSince! >= Cfg.shortGapMs) {  // single dropped frames keep the timers running
        _eyeClosed = _microFired = _distFired = false;
        _closedSince = _headSince = 0;
        _mouthSince = null;
        _headState = 'normal';
      }
    }

    // windows
    _perc.trim(t);
    _percA.trim(t);
    _closeEvents.removeWhere((x) => x.t < t - 60000);
    _yawns.removeWhere((x) => x < t - Cfg.yawnWinMs);
    _nods.removeWhere((x) => x < t - Cfg.nodWinMs);
    st.perclos = _perc.total > 0 ? _perc.on / _perc.total : 0;
    st.perclosA = _percA.total > 0 ? _percA.on / _percA.total : 0;
    st.closedForA = _closedSinceA != 0 ? t - _closedSinceA : 0;
    st.perclosCoverage = _perc.total;
    st.eyeClosed = _eyeClosed;
    st.closedFor = _eyeClosed ? t - _closedSince : 0;
    st.blinkRate = jsRound(_closeEvents.length * 60000 / math.min(60000, math.max(_perc.total, 1000)));
    st.longBlinks = _closeEvents.where((x) => x.dur >= Cfg.longBlinkMs).length;
    st.yawns = _yawns.length;
    st.nods = _nods.length;
    st.headFor = _headState != 'normal' && _headSince != 0 ? t - _headSince : 0;
    st.faceLostFor = _faceLostSince != null ? t - _faceLostSince! : 0;
    st.closedM = st.speed != null ? st.speed! / 3.6 * st.closedFor / 1000 : null;
    if (st.closedFor >= st.closeLimit && st.closedFor < Cfg.microsleepMs && !st.mouthOpen && !_distFired) {
      _distFired = true;
      st.events.add(const EngineEvent('distance'));
    }
    if (st.closedFor >= Cfg.microsleepMs && !st.mouthOpen && !_microFired) {
      _microFired = true;
      st.events.add(const EngineEvent('microsleep'));
    }
    return _finish(st, true);
  }

  EngineState _finish(EngineState st, bool running) {
    const w = Cfg.weights;
    final t = st.t, reasons = <Reason>[];
    var fatigue = 0.0, scoreA = 0.0, scoreB = 0.0;
    if (running) {
      final x = {
        'perclos': clamp((st.perclos - 0.05) / 0.20),
        'eyes': math.max(clamp((st.closedFor - 300) / 1200), clamp(st.longBlinks / 4)),
        'yawn': clamp(st.yawns / 3),
        'head': math.max(clamp((st.headFor - 1000) / 4000), clamp(st.nods / 3)),
        'hr': st.hrDrop != null ? clamp(st.hrDrop! / 0.15) : 0.0,
      };
      final cq = st.camQ, percReady = st.perclosCoverage >= Cfg.perclosMinMs;
      final hrQ = st.hrDrop != null ? (st.hrSource == 'manual' ? Cfg.manualHrQ : 1.0) : 0.0;
      double q(String k) => k == 'hr' ? hrQ : k == 'perclos' && !percReady ? 0 : cq;
      // the denominator holds only the weights of available signals; quality scales the numerator
      double avail(String k) => k == 'hr' ? hrQ : k == 'perclos' && !percReady ? 0 : 1;
      var den = 0.0, raw = 0.0;
      w.forEach((k, wk) {
        den += wk * avail(k);
        raw += wk * avail(k) * x[k]!;
      });
      raw = den > 0 ? 100 * raw / den : 0;
      if (st.face) _confirm = clamp(_confirm + (band(raw) != Level.green ? 1 : -1) * st.dt, 0, Cfg.confirmMs);
      final confirmed = _confirm / Cfg.confirmMs, trust = cq + (1 - cq) * Cfg.confirmRelief * confirmed;
      double eff(String k) => k == 'hr' ? hrQ : avail(k) * trust;
      var num_ = 0.0, wq = 0.0, ws = 0.0;
      w.forEach((k, wk) {
        num_ += wk * eff(k) * x[k]!;
        scoreB += wk * x[k]! * (q(k) > 0 ? 1 : 0);
        wq += wk * q(k);
        ws += wk;
      });
      fatigue = den > 0 ? 100 * num_ / den : 0;                    // model C, used for alerts
      st.confirmed = confirmed >= 1;
      final qp = q('perclos') > 0 ? 1.0 : 0.0;                     // model A: eyes only, fixed threshold
      scoreA = 100 * (w['perclos']! * qp * clamp((st.perclosA - 0.05) / 0.20) + w['eyes']! * clamp((st.closedForA - 300) / 1200)) /
          (w['perclos']! * qp + w['eyes']!);
      w.forEach((k, wk) {
        final pts = den > 0 ? 100 * wk * eff(k) * x[k]! / den : 0.0;
        if (pts >= 3) reasons.add(Reason('r_$k', jsRound(pts)));
      });
      st.dataQuality = jsRound(100 * wq / ws);
      st.unknown = st.camQ < Cfg.minQuality;
    }
    // speed x fatigue
    var risk = fatigue;
    final sf = st.speed != null ? clamp((st.speed! - Cfg.speedFrom) / (Cfg.speedTo - Cfg.speedFrom)) : 0.0;
    final boost = fatigue * Cfg.speedBoost * sf;
    if (boost >= 3) reasons.add(Reason('r_speedFatigue', jsRound(boost)));
    risk += boost;
    final over = st.speed != null && st.limit > 0 && st.speed! > st.limit;
    if (over) {
      final op = Cfg.overspeedPts * clamp((st.speed! - st.limit) / (Cfg.overspeedFull * st.limit));
      risk += op;
      reasons.add(Reason('r_overspeed', jsRound(op)));
    }
    final r = jsRound(clamp(risk, 0, 100));
    final order = {for (var i = 0; i < reasons.length; i++) reasons[i]: i};
    reasons.sort((a, b) => b.pts != a.pts ? b.pts - a.pts : order[a]! - order[b]!);

    // level + safety rules
    var target = running && st.unknown ? (st.confirmed && band(r) != Level.green ? Level.yellow : Level.green) : band(r);
    var alert = !running ? 'a_calib' : target == Level.red ? 'a_high' : target == Level.yellow ? 'a_moderate' : 'a_low';
    void rule(Level lv, String key) {
      if (lv.index >= target.index) {
        target = lv;
        alert = key;
      }
    }
    if (over) rule(Level.yellow, 'o_overspeed');
    if (st.phoneUse) rule(Level.yellow, 'o_phone');
    if (running) {
      if (st.faceLostFor >= Cfg.faceLostDangerMs || (_drowsyAtLoss && st.faceLostFor >= Cfg.faceLostWarnMs)) {
        rule(Level.red, 'o_faceLostLong');
      } else if (st.faceLostFor >= Cfg.faceLostWarnMs) {
        rule(Level.yellow, 'o_faceLost');
      }
      if (st.closedFor >= st.closeLimit && !st.mouthOpen) rule(Level.red, 'o_distance');
      if (st.closedFor >= Cfg.microsleepMs && !st.mouthOpen) rule(Level.red, 'o_microsleep');
    }

    // raise at once, lower only after 3 s of calm
    final prev = level;
    if (target.index >= prev.index) {
      _lowerSince = null;
      level = target;
    } else {
      _lowerSince ??= t;
      if (t - _lowerSince! >= Cfg.holdDownMs) {
        level = target;
        _lowerSince = null;
      }
    }
    if (level != prev) st.events.add(EngineEvent('level', to: level, alert: alert, risk: r, reasons: reasons.take(3).toList()));
    if (level != target) alert = level == Level.red ? 'a_high' : 'a_moderate';

    return st
      ..fatigue = jsRound(fatigue)
      ..scoreA = jsRound(scoreA)
      ..scoreB = jsRound(scoreB)
      ..risk = r
      ..level = level
      ..target = target
      ..alert = alert
      ..reasons = reasons
      ..overspeed = over
      ..models = running ? {'A': band(scoreA), 'B': band(scoreB), 'C': band(fatigue)} : null;
  }
}

/// Sliding time window: total time and time with the flag on.
class _Window {
  _Window(this.ms);
  final double ms;
  final _q = <(double, double, bool)>[];
  int _head = 0;
  void clear() {
    _q.clear();
    _head = 0;
  }

  void add(double t, double dt, bool on) {
    _q.add((t, dt, on));
    trim(t);
  }

  void trim(double t) {
    while (_head < _q.length && _q[_head].$1 < t - ms) {
      _head++;
    }
    if (_head > 512) {
      _q.removeRange(0, _head);
      _head = 0;
    }
  }

  double get total => _sum((x) => true);
  double get on => _sum((x) => x.$3);
  double _sum(bool Function((double, double, bool)) f) {
    var s = 0.0;
    for (var i = _head; i < _q.length; i++) {
      if (f(_q[i])) s += _q[i].$2;
    }
    return s;
  }
}
