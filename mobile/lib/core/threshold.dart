import 'dart:math' as math;

/// Speed-dependent threshold: A = time, B = distance, AB = whichever is first.
/// 25 m is an assumed value for the experiment, not a proven safe limit.
const timeLimitS = 1.5, distLimitM = 25.0;
const _eps = 1e-9;

double distance(double kmh, double s) => kmh / 3.6 * s;
double? timeToLimit(double? kmh, [double d = distLimitM]) => kmh != null && kmh > 0 ? 3.6 * d / kmh : null;
double? alarmA(double dur) => dur > timeLimitS + _eps ? timeLimitS : null;
double? alarmB(double? kmh, double dur, [double d = distLimitM]) {
  final x = timeToLimit(kmh, d);
  return x != null && dur >= x - _eps ? x : null;
}

double? alarmAB(double? kmh, double dur, [double d = distLimitM]) {
  final a = alarmA(dur), b = alarmB(kmh, dur, d);
  return a == null ? b : b == null ? a : math.min(a, b);
}

List<({double v, double s, double dist, double? a, double? b, double? ab})> cases([double d = distLimitM]) => [
      for (final v in const [30.0, 60.0, 90.0, 120.0])
        for (final s in const [0.5, 1.0, 1.5, 2.0])
          (v: v, s: s, dist: distance(v, s), a: alarmA(s), b: alarmB(v, s, d), ab: alarmAB(v, s, d)),
    ];
