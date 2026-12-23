import 'dart:math' as math;

import 'engine.dart';

/// Forecast of the app's own Risk Score 5, 10 and 15 minutes ahead (port of ../js/forecast.js).
/// It predicts the score, NOT real sleepiness and NOT the probability of an accident.
const horizons = [5, 10, 15];
const minuteCols = ['minute', 'risk', 'valid_pct', 'blink_n', 'blink_ms', 'perclos_pct', 'yawn_n', 'yawn_ms', 'nod_n', 'nod_ms', 'hr_change_pct', 'trip_min'];
const needMin = 5, winMin = 15, longRec = 30;
typedef MinuteRow = List<num?>;

double? _r1(double? v) => v == null ? null : double.parse(v.toStringAsFixed(1));

class MinuteLog {
  final rows = <MinuteRow>[];
  double? last;
  double _ms = 0, _valid = 0, _risk = 0, _closed = 0, _yawnMs = 0, _nodMs = 0;
  int _yawns = 0, _nods = 0;
  var _blinks = <double>[], _hr = <double>[];

  void push(EngineState st, double now) {
    final dt = last == null ? 0.0 : clamp(now - last!, 0, 1000);
    last = now;
    _ms += dt;
    if (st.running && st.face && !st.unknown) {
      _valid += dt;
      _risk += dt * st.risk;
      if (st.eyeClosed && !st.mouthOpen) _closed += dt;
    }
    if (st.hrChange != null) _hr.add(st.hrChange!);
    for (final e in st.events) {
      switch (e.type) {
        case 'blink': _blinks.add(e.dur);
        case 'yawn': _yawns++;
        case 'yawnEnd': _yawnMs += e.dur;
        case 'nod':
          _nods++;
          _nodMs += e.dur;
      }
    }
    if (_ms >= 60000) _flush();
  }

  void _flush() {
    final ok = _valid / _ms >= 0.5, k = rows.length;
    double? avg(List<double> a) => a.isEmpty ? null : a.reduce((x, y) => x + y) / a.length;
    final hr = avg(_hr);
    rows.add([k, ok ? _r1(_risk / _valid) : null, jsRound(100 * _valid / _ms), _blinks.length, _r1(avg(_blinks)), ok ? _r1(100 * _closed / _valid) : null,
      _yawns, jsRound(_yawnMs), _nods, jsRound(_nodMs), hr == null ? null : _r1(100 * hr), k + 1]);
    _ms = _valid = _risk = _closed = _yawnMs = _nodMs = 0;
    _yawns = _nods = 0;
    _blinks = [];
    _hr = [];
  }
}

List<MinuteRow> _past(List<MinuteRow> rows, int i) => [for (var k = math.max(0, i - winMin + 1); k <= i; k++) if (rows[k][1] != null) rows[k]];
({double k, double mx, double my}) _line(List<MinuteRow> p) {
  final mx = p.fold(0.0, (a, r) => a + r[0]!) / p.length, my = p.fold(0.0, (a, r) => a + r[1]!) / p.length;
  var sxy = 0.0, sxx = 0.0;
  for (final r in p) {
    sxy += (r[0]! - mx) * (r[1]! - my);
    sxx += (r[0]! - mx) * (r[0]! - mx);
  }
  return (k: sxx != 0 ? sxy / sxx : 0, mx: mx, my: my);
}

/// Features of minute i: only minutes up to i are read.
List<double>? features(List<MinuteRow> rows, int i) {
  if (i < 0 || i >= rows.length || rows[i][1] == null) return null;
  final p = _past(rows, i);
  if (p.length < needMin) return null;
  final l5 = p.sublist(p.length - 5);
  double av(List<MinuteRow> a, int c) => a.fold(0.0, (s, r) => s + (r[c] ?? 0)) / a.length;
  return [rows[i][1]!.toDouble(), av(l5, 1), av(p, 1), _line(p).k, av(l5, 3), av(l5, 4), av(l5, 5), av(p, 6), av(p, 7), av(p, 8), av(p, 9), av(l5, 10), rows[i][11]!.toDouble()];
}

double persist(List<MinuteRow> rows, int i) => rows[i][1]!.toDouble();
double trend(List<MinuteRow> rows, int i, int h) {
  final l = _line(_past(rows, i));
  return clamp(l.my + l.k * (rows[i][0]! + h - l.mx), 0, 100);
}

class Sample {
  const Sample(this.x, this.y, [this.group = '', this.p0 = 0, this.p1 = 0]);
  final List<double> x;
  final double y, p0, p1;
  final String group;
}

typedef Recording = ({String participant, List<MinuteRow> minutes});

List<Sample> dataset(List<Recording> recs, int h) => [
      for (final s in recs)
        for (var i = 0; i + h < s.minutes.length; i++)
          if (s.minutes[i + h][1] != null)
            if (features(s.minutes, i) case final x?) Sample(x, s.minutes[i + h][1]!.toDouble(), s.participant, persist(s.minutes, i), trend(s.minutes, i, h)),
    ];

/// mulberry32: the same random numbers as the web version.
double Function() _rng(int seed) {
  int imul(int a, int b) => (a * b) & 0xFFFFFFFF;
  return () {
    seed = (seed + 0x6D2B79F5) & 0xFFFFFFFF;
    var t = imul(seed ^ (seed >> 15), 1 | seed);
    t = ((t + imul(t ^ (t >> 7), 61 | t)) & 0xFFFFFFFF) ^ t;
    return ((t ^ (t >> 14)) & 0xFFFFFFFF) / 4294967296;
  };
}

/// A tree is a number (leaf) or [feature, threshold, left, right].
List<Object> trainForest(List<Sample> data, {int trees = 40, int depth = 6, int leaf = 5, int maxRows = 1500}) {
  final rnd = _rng(7), nf = data[0].x.length, mtry = (nf / 2).ceil(), n = math.min(data.length, maxRows);
  double mean(List<Sample> a) => double.parse((a.fold(0.0, (s, r) => s + r.y) / a.length).toStringAsFixed(2));
  Object grow(List<Sample> a, int d) {
    if (d >= depth || a.length < leaf * 2) return mean(a);
    double best = 1e-9, bt = 0;
    var bf = -1;
    for (var m = 0; m < mtry; m++) {
      final f = (rnd() * nf).floor();
      for (var k = 0; k < 12; k++) {
        final thr = a[(rnd() * a.length).floor()].x[f];
        var nl = 0, sl = 0.0, st = 0.0;
        for (final r in a) {
          st += r.y;
          if (r.x[f] <= thr) {
            nl++;
            sl += r.y;
          }
        }
        final nr = a.length - nl;
        if (nl < leaf || nr < leaf) continue;
        final gain = sl * sl / nl + (st - sl) * (st - sl) / nr - st * st / a.length;
        if (gain > best) {
          best = gain;
          bf = f;
          bt = thr;
        }
      }
    }
    if (bf < 0) return mean(a);
    return [bf, double.parse(bt.toStringAsFixed(4)), grow(a.where((r) => r.x[bf] <= bt).toList(), d + 1), grow(a.where((r) => r.x[bf] > bt).toList(), d + 1)];
  }
  return [for (var i = 0; i < trees; i++) grow([for (var k = 0; k < n; k++) data[(rnd() * data.length).floor()]], 0)];
}

double forestPredict(List forest, List<double> x) {
  var s = 0.0;
  for (Object? t in forest) {
    while (t is List) {
      t = x[t[0] as int] <= (t[1] as num) ? t[2] : t[3];
    }
    s += t as num;
  }
  return clamp(s / forest.length, 0, 100);
}

/// Logistic regression: "will the score be above 60?"
double Function(List<double>) trainLogit(List<Sample> data) {
  final nf = data[0].x.length, n = data.length, mu = List.filled(nf, 0.0), sd = List.filled(nf, 1.0);
  for (var f = 0; f < nf; f++) {
    mu[f] = data.fold(0.0, (s, r) => s + r.x[f]) / n;
    final v = math.sqrt(data.fold(0.0, (s, r) => s + math.pow(r.x[f] - mu[f], 2)) / n);
    if (v > 0) sd[f] = v;
  }
  List<double> norm(List<double> x) => [for (var f = 0; f < nf; f++) (x[f] - mu[f]) / sd[f]];
  final xs = [for (final r in data) norm(r.x)], w = List.filled(nf, 0.0);
  var b = 0.0;
  double p(List<double> x) {
    var z = b;
    for (var f = 0; f < nf; f++) {
      z += x[f] * w[f];
    }
    return 1 / (1 + math.exp(-z));
  }
  for (var k = 0; k < 400; k++) {
    final g = List.filled(nf, 0.0);
    var gb = 0.0;
    for (var i = 0; i < n; i++) {
      final e = p(xs[i]) - (data[i].y > 60 ? 1 : 0);
      gb += e;
      for (var f = 0; f < nf; f++) {
        g[f] += e * xs[i][f];
      }
    }
    b -= 0.3 * gb / n;
    for (var f = 0; f < nf; f++) {
      w[f] -= 0.3 * (g[f] / n + 0.001 * w[f]);
    }
  }
  return (x) => p(norm(x));
}

List<Recording> usable(List<Recording> recs) => [for (final r in recs) if (r.participant.isNotEmpty && r.minutes.length >= longRec) r];

/// Train and test; training and test rows never share a participant. The result is JSON-ready.
Map<String, dynamic> evaluate(List<Recording> recs) {
  final use = usable(recs), people = {for (final r in use) r.participant}.toList();
  Map<String, dynamic> no() => {'ok': false, 'recs': use.length, 'people': people.length};
  if (people.length < 2) return no();
  final k = math.min(5, people.length), res = <Map<String, dynamic>>[], forests = <String, dynamic>{};
  for (final h in horizons) {
    final d = dataset(use, h), err = {'persist': 0.0, 'trend': 0.0, 'forest': 0.0};
    var n = 0, tp = 0, fp = 0, fn = 0, tn = 0;
    for (var f = 0; f < k; f++) {
      final out = {for (var i = 0; i < people.length; i++) if (i % k == f) people[i]};
      final tr = d.where((r) => !out.contains(r.group)).toList(), te = d.where((r) => out.contains(r.group)).toList();
      if (tr.length < 10 || te.isEmpty) continue;
      final rf = trainForest(tr), lg = trainLogit(tr);
      for (final r in te) {
        n++;
        err['persist'] = err['persist']! + (r.p0 - r.y).abs();
        err['trend'] = err['trend']! + (r.p1 - r.y).abs();
        err['forest'] = err['forest']! + (forestPredict(rf, r.x) - r.y).abs();
        final p = lg(r.x) >= 0.5, a = r.y > 60;
        p ? (a ? tp++ : fp++) : (a ? fn++ : tn++);
      }
    }
    if (n == 0) return no();
    final mae = err.map((key, v) => MapEntry(key, v / n));
    var best = 'persist';                              // ties keep the simpler method
    for (final m in const ['trend', 'forest']) {
      if (mae[m]! < mae[best]!) best = m;
    }
    if (best == 'forest') forests['$h'] = trainForest(d);
    res.add({'h': h, 'n': n, 'mae': mae, 'best': best, 'above': tp + fn, 'acc': (tp + tn) / n, 'recall': tp + fn > 0 ? tp / (tp + fn) : null});
  }
  return {'ok': true, 'recs': use.length, 'people': people.length, 'res': res, 'forests': forests};
}

class Forecast {
  const Forecast(this.need, this.now, this.out);
  final int need, now;
  final List<({int h, int v, String method})> out;
}

/// Live forecast. Until a model has been tested, the plain trend is used.
Forecast forecast(List<MinuteRow> rows, Map<String, dynamic>? model) {
  final i = rows.length - 1, x = features(rows, i);
  if (x == null) return Forecast(math.max(1, needMin - (i >= 0 ? _past(rows, i).length : 0)), 0, const []);
  return Forecast(0, jsRound(rows[i][1]!), [
    for (final h in horizons)
      () {
        final best = model == null ? 'trend' : (model['res'] as List).firstWhere((r) => r['h'] == h)['best'] as String;
        final v = best == 'forest' ? forestPredict(model!['forests']['$h'], x) : best == 'persist' ? persist(rows, i) : trend(rows, i, h);
        return (h: h, v: jsRound(v), method: best);
      }()
  ]);
}
