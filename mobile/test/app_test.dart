import 'dart:io';
import 'dart:typed_data';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:smart_driver_safety/core/engine.dart';
import 'package:smart_driver_safety/core/phone.dart';
import 'package:smart_driver_safety/experiments.dart';
import 'package:smart_driver_safety/i18n.dart';
import 'package:smart_driver_safety/main.dart';
import 'package:smart_driver_safety/monitor.dart';
import 'package:smart_driver_safety/services/clock.dart';
import 'package:smart_driver_safety/services/sound.dart';
import 'package:smart_driver_safety/services/store.dart';
import 'package:smart_driver_safety/services/vision.dart';

import 'synthetic.dart' as syn;

class FakeSound implements Sound {
  final log = <String>[];
  @override
  Set<String> recorded = {};
  @override
  void siren() => log.add('siren');
  @override
  void caution() => log.add('caution');
  @override
  void chime() => log.add('chime');
  @override
  void cut() {}
  @override
  void setLevel(Level lv) => log.add(lv.name);
  @override
  Future<bool> say(String key, {String? language, bool strict = false, void Function()? started}) async {
    log.add(key);
    started?.call();
    return true;
  }

  @override
  Future<void> deleteRecord([String? key]) async => recorded = {};
  @override
  dynamic noSuchMethod(Invocation i) => Future<void>.value();
}

void main() {
  late Directory dir;
  late Monitor m;
  late FakeSound sound;
  late double t;

  Future<void> setup() async {
    TestWidgetsFlutterBinding.ensureInitialized();
    for (final c in const ['sds/vision', 'sds/screen']) {
      TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger.setMockMethodCallHandler(MethodChannel(c), (_) async => null);
    }
    dir = await Directory.systemTemp.createTemp('sds');
    sound = FakeSound();
    m = Monitor(await Store.open(dir), sound);
    t = now();
  }

  tearDown(() async {
    await m.store.flush();
    dir.deleteSync(recursive: true);
  });

  void frames(double ms, List<double>? Function(double) f, {double? contrast, List<Detected>? objects, List<List<Offset>>? hands}) {
    final end = t + ms, t0 = t;
    for (; t < end; t += 40) {
      final lm = f(t - t0);
      m.process(VisionFrame(t, const Size(480, 640), lm == null ? null : Float32List.fromList(lm), 120, contrast, objects, hands));
    }
  }

  test('a drive is recorded, saved, read back and exported', () async {
    await setup();
    m.store.settings.addAll({'routeKm': 1.0, 'distOn': true});
    m.testSpeed = 90;
    m.begin();
    frames(7000, (_) => syn.face());
    frames(60000, (x) => syn.face(e: x % 4000 < 200 ? 0.05 : 0.3));
    frames(2000, (_) => syn.face(e: 0.05));
    expect(m.state!.level, Level.red);
    expect(sound.log, contains('v_eyes'));
    frames(30000, (_) => syn.face());
    await m.stop();
    await m.store.flush();
    final s = (await Store.open(dir)).sessions.single;
    expect(s['red'], greaterThan(0));
    expect((s['minutes'] as List).length, 1);
    expect(s['distKm'], closeTo(99 * 90 / 3600, 0.2));
    final rows = (await m.store.samples(s['id']))!;
    expect(rows.first.length, sampleCols.length);
    expect(toCsv(sampleCols, rows).split('\r\n').length, rows.length + 1);
    expect(((await m.store.exportAll())['sessions'] as List).single['samples']['rows'], hasLength(rows.length));
    await m.clearAll();
    expect(dir.listSync().map((f) => f.uri.pathSegments.last), ['settings.json']);
  });

  test('guided test gives a result', () async {
    await setup();
    m.testMeta = {'participant': 'P01', 'light': 'l_day', 'glasses': 'g_no', 'device': 'x'};
    m.begin();
    var n = 0;
    while (m.testMeta != null && n++ < 3000) {
      final i = m.testInfo?.seg ?? 0;
      frames(40, (_) => switch (i) { 1 => syn.face(e: 0.05), 3 => syn.face(m: 0.95), 5 => syn.face(pitch: 0.15), 7 => syn.face(yaw: 0.2), _ => syn.face() });
    }
    final x = m.store.tests.single['metrics'];
    expect(x['eyes']['acc'], greaterThan(0.95));
    expect(x['head']['acc'], greaterThan(0.95));
    expect(x['yawn'], {'found': 1, 'total': 1, 'falsePos': 0});
    expect(x['alarmLatencyMs'], closeTo(1500, 100));
    expect(x['falseAlarms'], 0);
  });

  test('experiments: baseline, labelled trial, phone, night; a participant can be deleted', () async {
    await setup();
    final x = Experiments(m);
    m.store.settings['phoneOn'] = true;
    await x.begin('base');
    expect(x.busy, isFalse, reason: 'no consent yet');
    x..setWho('p01')..set('consent', true);
    m.begin();
    frames(7000, (_) => syn.face());
    await x.begin('base');
    frames(60200, (t) => syn.face(e: t % 4000 < 200 ? 0.05 : 0.3));
    expect(x.mine('trials').single['ear'], closeTo(0.3, 0.001));
    await x.begin('label');
    frames(3000, (_) => syn.face());
    x..markDown()..markUp();
    frames(3000, (_) => syn.face(e: 0.05));
    frames(3000, (_) => syn.face());
    x.finishLabel();
    expect(x.mine('labelled').single['own']['events'], 1);
    await x.begin('phone', {'action': 'holder', 'angle': '0'});
    frames(6200, (_) => syn.face(), objects: const [], hands: const []);
    expect(x.mine('phone').single['ok'], isTrue);
    await x.begin('night', {'cam': 'ir', 'light': 'l_dim', 'lux': null});
    frames(60200, (_) => syn.face(), contrast: 20);
    expect(x.mine('night').single['pct'], 100);
    await m.stop();
    expect(m.store.sessions.single['participant'], 'P01');
    await x.deleteWho();
    expect(m.store.sessions, isEmpty);
    expect(x.mine('trials'), isEmpty);
    expect(x.consent, isFalse);
    await m.store.flush();
  });

  testWidgets('every screen fits in four languages on a narrow phone and a tablet', (tester) async {
    await tester.runAsync(() async {
      // the real font: the test font has square letters and says nothing about the width of a text
      final fonts = '${Platform.environment['FLUTTER_ROOT'] ?? 'C:/src/flutter'}/bin/cache/artifacts/material_fonts';
      for (final (family, files) in const [('Roboto', ['Roboto-Regular', 'Roboto-Medium', 'Roboto-Bold']), ('MaterialIcons', ['MaterialIcons-Regular'])]) {
        final loader = FontLoader(family);
        for (final f in files) {
          final file = [File('$fonts/$f.ttf'), File('$fonts/$f.otf')].firstWhere((x) => x.existsSync());
          loader.addFont(file.readAsBytes().then((b) => ByteData.sublistView(b)));
        }
        await loader.load();
      }
      await setup();
      m.testSpeed = 70;
      m.begin();
      frames(7000, (_) => syn.face());
      frames(70000, (x) => syn.face(e: x % 9000 < 2200 ? 0.05 : 0.3));
      await m.stop();
      m.begin();
      frames(7000, (_) => syn.face());
      frames(3000, (_) => syn.face(e: 0.05));
      m.addEvent('ev_hidden', level: Level.yellow);
    });
    addTearDown(tester.view.reset);
    tester.view.devicePixelRatio = 1;
    for (final size in const [Size(320, 640), Size(1100, 800)]) {
      tester.view.physicalSize = size;
      for (final l in langs) {
        lang = l;
        await tester.pumpWidget(App(m, key: UniqueKey()));
        for (final tab in const ['tabMon', 'tabDash', 'tabTest', 'tabLab', 'tabAbout']) {
          await tester.tap(find.descendant(of: find.byType(NavigationBar), matching: find.text(tr(tab))));
          await tester.pumpAndSettle();
          // open every section
          for (final e in find.byType(ExpansionTile, skipOffstage: false).evaluate().toList()) {
            ExpansibleController? c;
            void visit(Element x) {
              if (x.widget is Expansible) c = (x.widget as Expansible).controller;
              if (c == null) x.visitChildren(visit);
            }
            visit(e);
            if (!c!.isExpanded) c!.expand();
          }
          await tester.pumpAndSettle();
          if (tab == 'tabDash') {
            await tester.runAsync(() async {
              tester.widget<OutlinedButton>(find.widgetWithText(OutlinedButton, tr('d_open'), skipOffstage: false).first).onPressed!();
              await Future<void>.delayed(const Duration(milliseconds: 60));
            });
            await tester.pumpAndSettle();
            expect(find.text(tr('d_chart'), skipOffstage: false), findsOneWidget);
          }
          expect(tester.takeException(), isNull, reason: '$size $l $tab');
        }
      }
    }
  });
}
