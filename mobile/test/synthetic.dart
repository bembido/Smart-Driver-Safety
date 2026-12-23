import 'dart:math' as math;

import 'package:smart_driver_safety/core/engine.dart';

/// Synthetic face with known values (the same as in tests/run-tests.mjs).
Landmarks face({double e = 0.30, double m = 0.10, double pitch = 0, double yaw = 0, double roll = 0}) {
  final p = List.filled(478 * 2, 0.0), h = e * 40;
  void put(int i, double x, double y) {
    p[i * 2] = x;
    p[i * 2 + 1] = y;
  }
  for (final (i, x0) in [(eyeR, 100.0), (eyeL, 180.0)]) {
    put(i[0], x0, 100);
    put(i[3], x0 + 40, 100);
    put(i[1], x0 + 13, 100 - h / 2);
    put(i[5], x0 + 13, 100 + h / 2);
    put(i[2], x0 + 27, 100 - h / 2);
    put(i[4], x0 + 27, 100 + h / 2);
  }
  put(78, 130, 200);
  put(308, 190, 200);
  put(13, 160, 200 - m * 30);
  put(14, 160, 200 + m * 30);
  put(10, 160, 40);
  put(152, 160, 260);
  put(1, 160 + yaw * 160, 160 + pitch * 220);
  put(234, 80, 150);
  put(454, 240, 150);
  final a = roll * math.pi / 180;
  for (var i = 0; i < 478; i++) {
    final dx = p[i * 2] - 160, dy = p[i * 2 + 1] - 150;
    put(i, 160 + dx * math.cos(a) - dy * math.sin(a), 150 + dx * math.sin(a) + dy * math.cos(a));
  }
  return p;
}

/// Feeds an engine at 30 FPS.
class Sim {
  Sim() {
    run(6500, (_) => face());
  }
  final e = Engine();
  double t = 1000;
  List<EngineState> run(double ms, Landmarks? Function(double) f, {double? speed, double dist = 0, bool phone = false, double limit = 0, Reading? Function(double)? hr}) {
    final out = <EngineState>[], t0 = t;
    for (; t < t0 + ms; t += 1000 / 30) {
      out.add(e.update(EngineInput(t: t, lm: f(t - t0), speed: speed == null ? null : Reading(speed, 'test', 0), distLimit: dist, phone: phone, limit: limit, hr: hr?.call(t))));
    }
    return out;
  }
}
