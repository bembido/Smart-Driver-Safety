import 'dart:math' as math;

import 'engine.dart';

/// Normal values of an alert participant (one 60 s trial).
class BaselineTrial {
  static const ms = 60000.0;
  final _ear = <double>[], _pitch = <double>[], _blink = <double>[];
  void push(EngineState st, Baseline base) {
    if (!st.running || !st.face) return;
    if (!st.eyeClosed) {
      _ear.add(st.earV!);
      _pitch.add(base.pitch + st.pitch!);
    }
    for (final e in st.events) {
      if (e.type == 'blink' && e.dur < 500) _blink.add(e.dur);
    }
  }

  Map<String, dynamic>? result() => _ear.length < 100 ? null
      : {'ear': median(_ear), 'pitch': median(_pitch), 'blinkMs': _blink.isEmpty ? null : median(_blink), 'blinks': _blink.length};
}

class Profile {
  const Profile(this.n, this.ear, this.pitch, this.blinkMs);
  final int n;
  final double ear, pitch;
  final double? blinkMs;
  static Profile? of(List<Map<String, dynamic>> trials) {
    if (trials.isEmpty) return null;
    List<double> col(String k) => [for (final x in trials) if (x[k] != null) (x[k] as num).toDouble()];
    final b = col('blinkMs');
    return Profile(trials.length, median(col('ear')), median(col('pitch')), b.isEmpty ? null : median(b));
  }

  /// A profile measured by a very different camera must not replace the calibration.
  bool fits(double calibEar) => ear / calibEar > 0.6 && ear / calibEar < 1.6;
}

typedef Interval = (double, double);

/// "Eyes closed longer than 1.5 s" with a given EAR threshold.
class ClosureDetector {
  ClosureDetector(this.thr);
  final double thr;
  final iv = <Interval>[];
  double? _since, _lost;
  bool _on = false;
  void push(double t, double? ear) {
    if (ear == null) {
      _lost ??= t;
      if (t - _lost! >= Cfg.shortGapMs) {
        _since = null;
        _on = false;
      }
      return;
    }
    _lost = null;
    if (ear >= thr) {
      _since = null;
      _on = false;
      return;
    }
    _since ??= t;
    if (t - _since! < Cfg.microsleepMs) return;
    if (!_on) iv.add((t, t));
    _on = true;
    iv.last = (iv.last.$1, t);
  }
}

class LevelIntervals {
  final iv = <Interval>[];
  bool _on = false;
  void push(double t, Level level) {
    if (level == Level.green) {
      _on = false;
      return;
    }
    if (!_on) iv.add((t, t));
    _on = true;
    iv.last = (iv.last.$1, t);
  }
}

/// Alarms against the events marked by an independent observer.
Map<String, dynamic> scoreAlarms(List<Interval> iv, List<Interval> marks, {double tol = 2000}) {
  bool hit(Interval a, Interval m) => a.$1 <= m.$2 + tol && a.$2 >= m.$1;
  return {
    'falseN': iv.where((a) => !marks.any((m) => hit(a, m))).length,
    'missed': marks.where((m) => !iv.any((a) => hit(a, m))).length,
    'events': marks.length,
  };
}

/// Eyes are clearly visible: wide enough and with contrast (measured by the camera side).
bool eyesVisible(Landmarks? lm, double? contrast) {
  if (lm == null || contrast == null) return false;
  double w(List<int> i) => math.sqrt(math.pow(lm[i[0] * 2] - lm[i[3] * 2], 2) + math.pow(lm[i[0] * 2 + 1] - lm[i[3] * 2 + 1], 2));
  return math.min(w(eyeR), w(eyeL)) >= 16 && contrast >= 8;
}
