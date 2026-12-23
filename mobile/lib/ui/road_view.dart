import 'dart:math' as math;

import 'package:flutter/material.dart';

import '../core/engine.dart';
import '../core/road_map.dart';
import '../i18n.dart';
import '../monitor.dart';
import 'widgets.dart';

/// The level is told by shape as well as by colour.
Widget sign(Level? l, [double size = 24]) => Icon(
    switch (l) { Level.green => Icons.circle, Level.yellow => Icons.warning_rounded, Level.red => Icons.priority_high_rounded, null => Icons.question_mark_rounded },
    size: size, color: C.of(l), semanticLabel: tr(l == null ? 'map_nodata' : 'lv_${l.name}'));

/// Fatigue map: the road in 1 km parts.
class RoadView extends StatelessWidget {
  const RoadView({super.key, required this.ticks, required this.events, required this.routeKm});
  final List<Tick> ticks;
  final List<LogEvent> events;
  final double routeKm;

  @override
  Widget build(BuildContext context) {
    final segs = segments(ticks, [for (final e in events) if (e.danger && e.km != null) e.km!], routeKm);
    if (segs.isEmpty) return Text(tr(ticks.isEmpty ? 'map_empty' : 'map_noSpeed'), style: mute);
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      for (final lap in {for (final s in segs) s.lap}) ...[
        if (routeKm > 0) sub(tr('map_lap', {'n': lap + 1})),
        SizedBox(
          height: 152,
          child: ListView(scrollDirection: Axis.horizontal, children: [for (final s in segs) if (s.lap == lap) _segment(s)]),
        ),
      ],
      const SizedBox(height: 8),
      Wrap(spacing: 14, runSpacing: 6, children: [
        for (final l in const [Level.green, Level.yellow, Level.red, null])
          Row(mainAxisSize: MainAxisSize.min, children: [sign(l, 16), const SizedBox(width: 4), Text(tr(l == null ? 'map_nodata' : 'lv_${l.name}'), style: mute)]),
      ]),
    ]);
  }

  Widget _segment(Segment s) => Container(
        width: 104,
        margin: const EdgeInsets.only(right: 6),
        padding: const EdgeInsets.all(8),
        decoration: BoxDecoration(color: C.well, borderRadius: BorderRadius.circular(10), border: Border(top: BorderSide(color: C.of(s.state), width: 3))),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [sign(s.state, 20), const SizedBox(width: 6), Text('${s.avg ?? '–'}', style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600))]),
          Text('${s.seg}–${s.seg + 1} ${tr('km')}', style: mute),
          Text('${tr('map_max')} ${s.max ?? '–'}', style: mute, maxLines: 1, overflow: TextOverflow.ellipsis),
          const SizedBox(height: 4),
          Row(children: [for (final t in s.ticks) Expanded(child: Container(height: 6, color: C.of(t.risk == null ? null : band(t.risk!))))]),
          if (s.events > 0) Text(tr('map_events', {'n': s.events}), style: const TextStyle(color: C.badInk, fontSize: 12), maxLines: 2, overflow: TextOverflow.ellipsis),
        ]),
      );
}

/// Risk (coloured by level) and fatigue (dashed) over the session.
class RiskChart extends StatelessWidget {
  const RiskChart(this.samples, {super.key});
  final List<List<Object?>>? samples;
  @override
  Widget build(BuildContext context) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        SizedBox(height: 200, width: double.infinity, child: CustomPaint(painter: _Chart(samples, tr('d_noSamples')))),
        Row(children: [
          for (final l in Level.values) Container(width: 8, height: 3, color: C.of(l)),
          const SizedBox(width: 6),
          const Text('Risk Score', style: mute),
          const SizedBox(width: 16),
          Container(width: 9, height: 2, color: C.mute),
          const SizedBox(width: 4),
          Container(width: 9, height: 2, color: C.mute),
          const SizedBox(width: 6),
          Flexible(child: Text(tr('fatigue'), style: mute, overflow: TextOverflow.ellipsis)),
        ]),
      ]);
}

class _Chart extends CustomPainter {
  _Chart(this.samples, this.empty);
  final List<List<Object?>>? samples;
  final String empty;

  @override
  void paint(Canvas canvas, Size size) {
    const l = 32.0, top = 8.0;
    final w = size.width - l - 8, h = size.height - top - 26;
    double y(num v) => top + h * (1 - v / 100);
    void text(String s, Offset at, {double ax = 0, double max = 80}) {
      final p = TextPainter(text: TextSpan(text: s, style: const TextStyle(color: C.mute, fontSize: 12)), textDirection: TextDirection.ltr, textAlign: TextAlign.center)..layout(maxWidth: max);
      p.paint(canvas, at - Offset(p.width * ax, p.height / 2));
    }
    const bands = [(0.0, 30.5, Level.green), (30.5, 60.5, Level.yellow), (60.5, 100.0, Level.red)];
    for (final (a, b, lv) in bands) {
      canvas.drawRect(Rect.fromLTRB(l, y(b), l + w, y(a)), Paint()..color = C.of(lv).withValues(alpha: 0.09));
    }
    for (final v in const [0, 30, 60, 100]) {
      text('$v', Offset(l - 6, y(v)), ax: 1);
    }
    final s = samples;
    if (s == null || s.length < 2) {
      text(empty, Offset(l + w / 2, top + h / 2), ax: 0.5, max: w - 24);
      return;
    }
    final t0 = s.first[0] as num, t1 = s.last[0] as num;
    double x(num t) => l + w * (t - t0) / math.max(1, t1 - t0);
    for (var k = 0; k <= 4; k++) {
      final t = t0 + (t1 - t0) * k / 4;
      text(fmtDur(t * 1000), Offset(x(t), size.height - 10), ax: k == 0 ? 0 : k == 4 ? 1 : 0.5);
    }
    Path line(int col) {
      final p = Path();
      var pen = false;                                 // "not enough data" seconds are gaps, not zeros
      for (final r in s) {
        final v = r[col];
        if (v is! num) {
          pen = false;
          continue;
        }
        pen ? p.lineTo(x(r[0] as num), y(v)) : p.moveTo(x(r[0] as num), y(v));
        pen = true;
      }
      return p;
    }
    final stroke = Paint()..style = PaintingStyle.stroke..strokeJoin = StrokeJoin.round;
    for (final m in line(17).computeMetrics()) {
      for (var d = 0.0; d < m.length; d += 7) {
        canvas.drawPath(m.extractPath(d, d + 4), stroke..color = C.mute.withValues(alpha: 0.7)..strokeWidth = 1.2);
      }
    }
    final risk = line(18);
    for (final (a, b, lv) in bands) {
      canvas.save();
      canvas.clipRect(Rect.fromLTRB(l, y(b) - (b == 100 ? 2 : 0), l + w, y(a) + (a == 0 ? 2 : 0)));
      canvas.drawPath(risk, stroke..color = C.of(lv)..strokeWidth = 2);
      canvas.restore();
    }
  }

  @override
  bool shouldRepaint(_Chart old) => old.samples != samples || old.empty != empty;
}
