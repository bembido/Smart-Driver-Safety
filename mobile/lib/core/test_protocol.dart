import 'dart:math' as math;

import 'engine.dart';

/// Guided 65 s test: the expected result of each step is known (port of ../js/testmode.js).
class Step {
  const Step(this.key, this.ms, {this.eyes, this.head, this.yawn = false, this.yawnNeg = false, this.noAlarm = false, this.alarm = false});
  final String key;
  final double ms;
  final String? eyes, head;
  final bool yawn, yawnNeg, noAlarm, alarm;
}

const protocol = [
  Step('t_normal', 15000, eyes: 'open', head: 'normal', yawnNeg: true, noAlarm: true),
  Step('t_close', 4000, eyes: 'closed', alarm: true),
  Step('t_open', 6000, eyes: 'open', head: 'normal'),
  Step('t_yawn', 5000, yawn: true),
  Step('t_talk', 10000, eyes: 'open', head: 'normal', yawnNeg: true, noAlarm: true),
  Step('t_down', 5000, head: 'abnormal'),
  Step('t_back', 5000, eyes: 'open', head: 'normal'),
  Step('t_side', 4000, head: 'abnormal'),
  Step('t_end', 6000, eyes: 'open', head: 'normal'),
];
const _eyeSkip = 800, _headSkip = 1200, _skipEnd = 200, _yawnGrace = 1500, _blinkMax = 500;

class Confusion {
  int tp = 0, fp = 0, fn = 0, tn = 0;
  void add(bool pred, bool act) => pred ? (act ? tp++ : fp++) : (act ? fn++ : tn++);
  void addAll(Map m) {
    tp += m['tp'] as int;
    fp += m['fp'] as int;
    fn += m['fn'] as int;
    tn += m['tn'] as int;
  }

  Map<String, dynamic> toJson() {
    double? r(num a, num b) => b > 0 ? a / b : null;
    final prec = r(tp, tp + fp), rec = r(tp, tp + fn);
    return {'tp': tp, 'fp': fp, 'fn': fn, 'tn': tn, 'n': tp + fp + fn + tn, 'acc': r(tp + tn, tp + fp + fn + tn), 'prec': prec, 'rec': rec, 'fpr': r(fp, fp + tn),
      'f1': prec != null && rec != null && prec + rec > 0 ? 2 * prec * rec / (prec + rec) : null};
  }
}

class _Frame {
  _Frame(this.rt, this.seg, EngineState s)
      : face = s.face, closed = s.eyeClosed, unknown = s.unknown, head = s.head, level = s.level, models = s.models, risk = s.risk;
  final double rt;
  final int seg, risk;
  final bool face, closed, unknown;
  final String? head;
  final Level level;
  final Map<String, Level>? models;
}

class TestRun {
  double? _t0;
  final _frames = <_Frame>[], _yawnT = <double>[], _ups = <double>[];
  final starts = <double>[];
  double total = 0;
  Level _last = Level.green;
  TestRun() {
    for (final g in protocol) {
      starts.add(total);
      total += g.ms;
    }
  }

  ({int seg, double left, bool done, double progress}) step(EngineState st) {
    _t0 ??= st.t;
    final rt = st.t - _t0!;
    var i = starts.lastIndexWhere((s) => rt >= s);
    if (i < 0) i = 0;
    _frames.add(_Frame(rt, i, st));
    if (st.events.any((e) => e.type == 'yawn')) _yawnT.add(rt);
    if (st.level.index > _last.index) _ups.add(rt);
    _last = st.level;
    return (seg: i, left: math.max(0, starts[i] + protocol[i].ms - rt), done: rt >= total, progress: math.min(1, rt / total));
  }

  Map<String, dynamic> metrics() {
    final f = _frames, n = f.length, e = Confusion(), h = Confusion();
    // natural blinks (< 0.5 s) in "eyes open" steps are real closures, not detector errors
    final blink = List.filled(n, false);
    for (var i = 0; i < n;) {
      if (!f[i].closed) {
        i++;
        continue;
      }
      var j = i;
      while (j + 1 < n && f[j + 1].closed) {
        j++;
      }
      if (f[math.min(j + 1, n - 1)].rt - f[i].rt < _blinkMax) blink.fillRange(i, j + 1, true);
      i = j + 1;
    }
    for (var i = 0; i < n; i++) {
      final x = f[i], g = protocol[x.seg], st = x.rt - starts[x.seg];
      if (!x.face || st > g.ms - _skipEnd) continue;
      if (g.eyes != null && st >= _eyeSkip && !(g.eyes == 'open' && blink[i])) e.add(x.closed, g.eyes == 'closed');
      if (g.head != null && st >= _headSkip) h.add(x.head != null && x.head != 'normal', g.head == 'abnormal');
    }
    var yawnPos = 0, yawnHit = 0, yawnFP = 0, falseAlarms = 0, negMs = 0.0;
    double? latency;
    final models = {for (final m in const ['A', 'B', 'C']) m: <String, dynamic>{'falseAlarms': 0, 'latencyMs': null}};
    double? firstHit(double a, double b, bool Function(_Frame) ok) {
      for (final x in f) {
        if (x.rt >= a && x.rt <= b + 2000 && ok(x)) return x.rt - a;
      }
      return null;
    }
    for (var k = 0; k < protocol.length; k++) {
      final g = protocol[k], a = starts[k], b = a + g.ms;
      if (g.yawn) {
        yawnPos++;
        if (_yawnT.any((x) => x >= a && x <= b + _yawnGrace)) yawnHit++;
      }
      if (g.yawnNeg) yawnFP += _yawnT.where((x) => x >= a && x < b).length;
      if (g.noAlarm) {
        negMs += g.ms;
        falseAlarms += _ups.where((x) => x >= a && x < b).length;
      }
      if (g.alarm) {
        latency = firstHit(a, b, (x) => x.level == Level.red);
        models.forEach((m, v) => v['latencyMs'] = firstHit(a, b, (x) => x.models != null && x.models![m] != Level.green));
      }
    }
    final firstAlarm = protocol.indexWhere((g) => g.alarm);
    models.forEach((m, v) {
      final cm = Confusion();
      var prev = Level.green;
      for (final x in f) {
        final lv = x.models?[m] ?? Level.green, g = protocol[x.seg], st = x.rt - starts[x.seg];
        if (lv != Level.green && prev == Level.green && g.noAlarm) v['falseAlarms']++;
        prev = lv;
        if (x.models == null || st > g.ms - _skipEnd) continue;
        if (g.alarm && st >= _eyeSkip) {
          cm.add(lv != Level.green, true);
        } else if (g.noAlarm && x.seg < firstAlarm) {
          cm.add(lv != Level.green, false);
        }
      }
      v['falseAlarmsPerHour'] = v['falseAlarms'] * 3600000 / negMs;
      v.addAll(cm.toJson());
    });
    final calm = [for (final x in f) if (protocol[x.seg].noAlarm && x.seg < firstAlarm) x.risk];
    final mean = calm.isEmpty ? null : calm.reduce((a, b) => a + b) / calm.length;
    final dur = n > 1 ? f.last.rt - f.first.rt : 0.0;
    double? share(bool Function(_Frame) ok) => n > 0 ? f.where(ok).length / n : null;
    return {
      'models': models, 'eyes': e.toJson(), 'head': h.toJson(),
      'yawn': {'found': yawnHit, 'total': yawnPos, 'falsePos': yawnFP},
      'falseAlarms': falseAlarms, 'negMinutes': negMs / 60000, 'alarmLatencyMs': latency,
      'validRate': share((x) => x.face && !x.unknown), 'faceRate': share((x) => x.face),
      'riskCalmStd': mean == null ? null : math.sqrt(calm.fold(0.0, (a, b) => a + (b - mean) * (b - mean)) / calm.length),
      'riskCalmMax': calm.isEmpty ? null : calm.reduce(math.max),
      'fps': dur > 0 ? (n - 1) * 1000 / dur : null, 'frames': n, 'durationMs': dur,
    };
  }
}

double? avgOf(Iterable<num?> a) {
  final v = a.nonNulls.toList();
  return v.isEmpty ? null : v.reduce((x, y) => x + y) / v.length;
}

/// Many runs in one table (sums of the confusion matrices).
Map<String, dynamic> aggregate(List<Map<String, dynamic>> runs) {
  final ms = [for (final r in runs) r['metrics'] as Map];
  Map<String, dynamic> sum(Map Function(Map) of) {
    final c = Confusion();
    for (final m in ms) {
      c.addAll(of(m));
    }
    return c.toJson();
  }
  int total(num Function(Map) of) => ms.fold(0, (a, m) => a + of(m).toInt());
  num? top(Iterable<num?> a) => a.nonNulls.isEmpty ? null : a.nonNulls.reduce(math.max);
  final neg = ms.fold(0.0, (a, m) => a + (m['negMinutes'] as num)), fa = total((m) => m['falseAlarms']);
  return {
    'runs': runs.length, 'eyes': sum((m) => m['eyes']), 'head': sum((m) => m['head']),
    'yawnFound': total((m) => m['yawn']['found']), 'yawnTotal': total((m) => m['yawn']['total']), 'yawnFP': total((m) => m['yawn']['falsePos']),
    'falseAlarms': fa, 'faPerMin': neg > 0 ? fa / neg : null,
    'latMean': avgOf(ms.map((m) => m['alarmLatencyMs'])), 'latMax': top(ms.map((m) => m['alarmLatencyMs'])),
    'missed': ms.where((m) => m['alarmLatencyMs'] == null).length,
    'fps': avgOf(ms.map((m) => m['fps'])), 'valid': avgOf(ms.map((m) => m['validRate'])),
    'riskStd': avgOf(ms.map((m) => m['riskCalmStd'])), 'riskMax': top(ms.map((m) => m['riskCalmMax'])),
    'models': {for (final k in const ['A', 'B', 'C']) k: {
      ...sum((m) => m['models'][k]),
      'faHour': neg > 0 ? total((m) => m['models'][k]['falseAlarms']) * 60 / neg : null,
      'latMean': avgOf(ms.map((m) => m['models'][k]['latencyMs'])),
      'missed': ms.where((m) => m['models'][k]['latencyMs'] == null).length,
    }},
  };
}
