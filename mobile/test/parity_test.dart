import 'dart:convert';
import 'dart:io';
import 'dart:math' as math;

import 'package:flutter_test/flutter_test.dart';
import 'package:smart_driver_safety/core/engine.dart';
import 'package:smart_driver_safety/core/forecast.dart';
import 'package:smart_driver_safety/core/test_protocol.dart';

import 'synthetic.dart';

/// The app and the website must give the same numbers: test/parity.json is written by tools/gen-parity.mjs.
void main() {
  final j = jsonDecode(File('test/parity.json').readAsStringSync()) as Map;
  double? d(Object? v) => (v as num?)?.toDouble();

  test('engine: every frame equals the web engine', () {
    final e = Engine(), run = TestRun(), frames = j['frames'] as List, out = j['out'] as List;
    for (var i = 0; i < frames.length; i++) {
      final f = frames[i] as List, t = d(f[0])!;
      final s = e.update(EngineInput(t: t, lm: f[1] == null ? null : face(e: d(f[1])!, m: d(f[2])!, pitch: d(f[3])!, yaw: d(f[4])!, roll: d(f[5])!), light: d(f[6]),
          hr: Reading(d(f[7])!, 'ble', (t / 1000).floor() * 1000.0), speed: f[8] == null ? null : Reading(d(f[8])!, 'test', 0), limit: d(f[9])!, distLimit: d(f[10])!, phone: f[11] == 1));
      run.step(s);
      final got = [s.risk, s.fatigue, s.scoreA, s.scoreB, s.level.name, s.alert, s.dataQuality ?? -1, s.unknown ? 1 : 0,
        s.events.where((x) => x.type != 'faceBack').map((x) => x.type).join('+'), s.reasons.map((r) => '${r.key}${r.pts}').join('+')];
      expect(got, out[i], reason: 'frame $i, t=$t');
    }
    void same(Object? a, Object? b, String path) {
      if (b is Map) {
        for (final k in b.keys) {
          if ((a as Map).containsKey(k)) same(a[k], b[k], '$path.$k');
        }
      } else if (b is num) {
        expect(a as num, closeTo(b, 1e-6 * math.max(1, b.abs())), reason: path);
      } else {
        expect(a, b, reason: path);
      }
    }
    same(run.metrics(), j['metrics'], 'metrics');
  });

  test('random forest and logistic regression equal the web version', () {
    List<double> x(List l) => [for (final v in l) (v as num).toDouble()];
    final data = [for (final r in j['data']) Sample(x(r['x']), d(r['y'])!)], rf = trainForest(data), lg = trainLogit(data);
    for (final p in j['pr'] as List) {
      expect(forestPredict(rf, x(p[0])), closeTo(p[1], 1e-6));
      expect(lg(x(p[0])), closeTo(p[2], 1e-6));
    }
  });
}
