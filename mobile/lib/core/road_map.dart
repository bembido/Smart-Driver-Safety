import 'dart:math' as math;

import 'engine.dart';

/// Fatigue map: 10-second ticks along the distance driven (speed x time). No coordinates.
class Tick {
  const Tick(this.t, this.km, this.risk, this.max, this.quality);
  final int t, quality;
  final double? km;
  final int? risk, max;
  List<Object?> toJson() => [t, km, risk, max, quality];
  factory Tick.fromJson(List j) => Tick(j[0], (j[1] as num?)?.toDouble(), j[2], j[3], j[4]);
  static const cols = ['t_s', 'km', 'risk', 'risk_max', 'quality_pct'];
}

class RoadMap {
  static const tickMs = 10000.0, minValid = 0.5;
  final ticks = <Tick>[];
  double km = 0;
  double? last;
  double _ms = 0, _valid = 0, _moving = 0, _sum = 0, _q = 0, _km0 = 0;
  int _max = 0;

  void push(EngineState st, double now, double t0) {
    final dt = last == null ? 0.0 : clamp(now - last!, 0, 1000);
    last = now;
    _ms += dt;
    if (st.speed != null) {
      _moving += dt;
      km += st.speed! * dt / 3600000;
    }
    if (st.face) _q += dt * st.camQ;
    if (st.running && st.face && !st.unknown) {
      _valid += dt;
      _sum += dt * st.risk;
      _max = math.max(_max, st.risk);
    }
    if (_ms >= tickMs) flush(now, t0);
  }

  void flush(double now, double t0) {
    if (_ms < 1000) return;
    final ok = _valid / _ms >= minValid, known = _moving / _ms >= minValid;
    ticks.add(Tick(jsRound((now - t0) / 1000), known ? double.parse(((_km0 + km) / 2).toStringAsFixed(3)) : null,
        ok ? jsRound(_sum / _valid) : null, ok ? _max : null, jsRound(100 * _q / _ms)));
    _ms = _valid = _moving = _sum = _q = 0;
    _max = 0;
    _km0 = km;
  }
}

class Segment {
  Segment(this.lap, this.seg);
  final int lap, seg;
  final ticks = <Tick>[];
  int events = 0;
  int? avg, max;
  Level? state; // null = not enough data
}

/// Ticks -> 1 km segments. With a route length, driving it again starts a new lap.
List<Segment> segments(List<Tick> ticks, List<double> eventKm, double routeKm) {
  final m = <(int, int), Segment>{};
  Segment at(double km) {
    final lap = routeKm > 0 ? (km / routeKm).floor() : 0;
    final seg = (km - lap * routeKm + 1e-9).floor();
    return m.putIfAbsent((lap, seg), () => Segment(lap, seg));
  }
  for (final x in ticks) {
    if (x.km != null) at(x.km!).ticks.add(x);
  }
  for (final k in eventKm) {
    at(k).events++;
  }
  final out = m.values.toList()..sort((a, b) => a.lap != b.lap ? a.lap - b.lap : a.seg - b.seg);
  for (final s in out) {
    final v = s.ticks.where((x) => x.risk != null).toList();
    if (v.isEmpty || v.length / s.ticks.length < RoadMap.minValid) continue;
    s.avg = jsRound(v.fold(0, (a, x) => a + x.risk!) / v.length);
    s.max = v.map((x) => x.max!).reduce(math.max);
    s.state = band(s.avg!);
  }
  return out;
}
