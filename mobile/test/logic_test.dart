import 'dart:ui';

import 'package:flutter_test/flutter_test.dart';
import 'package:smart_driver_safety/core/engine.dart';
import 'package:smart_driver_safety/core/forecast.dart';
import 'package:smart_driver_safety/core/phone.dart';
import 'package:smart_driver_safety/core/profile.dart';
import 'package:smart_driver_safety/core/road_map.dart';
import 'package:smart_driver_safety/core/threshold.dart';
import 'package:smart_driver_safety/core/voice_queue.dart';
import 'package:smart_driver_safety/core/watch_csv.dart';
import 'package:smart_driver_safety/i18n.dart';
import 'package:smart_driver_safety/strings.g.dart';

import 'synthetic.dart';

void main() {
  test('distance rule: 1.0 s at 90 km/h, 1.5 s at 30 km/h and without speed', () {
    double red(double? v, double dist) {
      final s = Sim()..run(1000, (_) => face());
      return s.run(2500, (_) => face(e: 0.05), speed: v, dist: dist).indexWhere((x) => x.level == Level.red) / 30;
    }
    expect(red(90, 25), closeTo(1.0, 0.05));
    expect(red(30, 25), closeTo(1.5, 0.05));
    expect(red(null, 25), closeTo(1.5, 0.05));
    expect(red(90, 0), closeTo(1.5, 0.05));
  });
  test('16 cases of the guide', () {
    expect(cases().length, 16);
    expect(distance(90, 1.5), closeTo(37.5, 1e-9));
    expect(alarmA(1.5), isNull);
    expect(alarmB(30, 2), isNull);
    expect(alarmB(120, 1), closeTo(0.75, 1e-9));
    expect(alarmAB(30, 2), 1.5);
    expect(alarmAB(null, 2), 1.5);
  });
  test('fatigue map: laps, grey part with a covered camera, no invented position', () {
    RoadMap drive(double ms, double? v, bool Function(double) covered) {
      final m = RoadMap();
      for (var t = 0.0; t <= ms; t += 100) {
        final face = !covered(t);
        m.push(EngineState(t, 100, face)..running = true..unknown = !face..camQ = face ? 1 : 0..risk = 20..speed = v, t, 0);
      }
      return m;
    }
    final s = segments(drive(240000, 60, (t) => t > 121000 && t < 179000).ticks, [1.5], 2);
    expect([for (final x in s) (x.lap, x.state)], [(0, Level.green), (0, Level.green), (1, null), (1, Level.green)]);
    expect(s[1].events, 1);
    expect(segments(drive(30000, null, (_) => false).ticks, [], 0), isEmpty);
  });
  test('profile, shared vs personal threshold', () {
    final p = Profile.of([{'ear': 0.30, 'pitch': 0.5, 'blinkMs': 150}, {'ear': 0.28, 'pitch': 0.52, 'blinkMs': null}, {'ear': 0.34, 'pitch': 0.51, 'blinkMs': 250}])!;
    expect((p.ear, p.pitch, p.blinkMs), (0.30, 0.51, 200));
    final fixed = ClosureDetector(0.20), own = ClosureDetector(0.19 * 0.7);
    for (var t = 0.0; t < 60000; t += 33) {
      final x = t > 30000 && t < 32500 ? 0.04 : t % 10000 < 200 ? 0.25 : 0.19;
      fixed.push(t, x);
      own.push(t, x);
    }
    expect(scoreAlarms(fixed.iv, [(30000, 32500)])['falseN'], greaterThanOrEqualTo(4));
    expect(scoreAlarms(own.iv, [(30000, 32500)]), {'falseN': 0, 'missed': 0, 'events': 1});
    final sim = Sim(), b = BaselineTrial();
    sim.run(20000, (t) => face(e: t % 4000 < 200 ? 0.05 : 0.30)).forEach((s) => b.push(s, sim.e.base!));
    expect(b.result()!['blinkMs'], closeTo(200, 40));
  });
  test('phone: holder, hand, ear, notebook, 1.5 s', () {
    const f = Rect.fromLTWH(200, 100, 100, 140);
    Rect box(double x, double y) => Rect.fromLTWH(x, y, 30, 60);
    List<Offset> hand(double x, double y) => [for (var i = 0; i < 21; i++) Offset(x + i % 5, y + i)];
    expect(classifyPhone(phone: box(400, 250), hands: [], face: f), 'seen');
    expect(classifyPhone(phone: box(230, 260), hands: [hand(240, 300)], face: f), 'hand');
    expect(classifyPhone(phone: box(300, 140), hands: [hand(310, 170)], face: f), 'ear');
    expect(classifyPhone(hands: [hand(310, 160)], face: f), 'none');
    expect(pickPhone([Detected('cell phone', .6, box(0, 0)), Detected('book', .8, box(0, 0))]), isNull);
    final k = PhoneTracker();
    k.observe(0, phone: box(230, 260), hands: [hand(240, 300)], face: f);
    expect(k.use, isFalse);
    k.observe(800, hands: [], face: f);
    k.observe(1600, phone: box(230, 260), hands: [hand(240, 300)], face: f);
    expect(k.use, isTrue);
    expect(Sim().run(200, (_) => face(), phone: true).last.alert, 'o_phone');
  });
  test('watch CSV and the -8 % example', () {
    expect(parseHrCsv('timestamp,heart_rate\n2026-12-23T10:00:00Z,75\nbad,1').length, 1);
    expect(parseHrCsv('Дата;Время;Пульс\n2026-12-23;10:00:00;75\n2026-12-23;10:00:05;74').length, 2);
    final c = compareHr([for (var i = 0; i < 600; i++) (t: i * 1000.0, v: i < 480 ? 75.0 : 69.0)])!;
    expect((c.base, c.last), (75, 69));
    expect(c.change, closeTo(-0.08, 1e-9));
    expect(alignHr([(t: 5000, v: 70)], 0, [0, 6, 16]), [70, 70, null]);
  });
  test('forecast: waits, follows the trend, participants are never mixed', () {
    List<MinuteRow> rec(int n, double Function(int) f) => [for (var i = 0; i < n; i++) [i, f(i), 100, 15, 200, 5, 0, 0, 0, 0, null, i + 1]];
    expect(forecast(rec(3, (i) => 10), null).need, 2);
    expect(forecast(rec(20, (i) => 10.0 + i), null).out.map((x) => x.v), [34, 39, 44]);
    expect(evaluate([(participant: 'P01', minutes: rec(40, (i) => 5))])['ok'], isFalse);
    final e = evaluate([for (var k = 0; k < 3; k++) (participant: 'P0$k', minutes: rec(45, (_) => 30.0 + k))]);
    expect([for (final r in e['res']) r['best']], everyElement('persist'));
  });
  test('urgent voice message interrupts', () {
    final log = <String>[];
    late void Function() done;
    final q = VoiceQueue((k, d) { log.add(k); done = d; }, () => log.add('cut'), () => 100);
    q..request('v_face', 0)..request('v_fatigue', 10)..request('v_eyes', 20);
    expect(log, ['v_face', 'cut', 'v_eyes']);
    done();
    expect(log.last, 'v_fatigue');
  });
  test('every text exists in four languages', () {
    for (final e in strings.entries) {
      expect(e.value.length, 4, reason: e.key);
    }
    lang = 'ru';
    expect(tr('x_left', {'n': 5}), 'Осталось 5 с');
  });
}
