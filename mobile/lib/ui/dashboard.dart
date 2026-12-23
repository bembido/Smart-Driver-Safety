import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';

import '../core/engine.dart';
import '../core/road_map.dart';
import '../core/test_protocol.dart';
import '../core/watch_csv.dart';
import '../experiments.dart';
import '../i18n.dart';
import '../monitor.dart';
import '../services/store.dart';
import 'road_view.dart';
import 'widgets.dart';

class Dashboard extends StatefulWidget {
  const Dashboard(this.m, this.lab, this.openTests, {super.key});
  final Monitor m;
  final Experiments lab;
  final VoidCallback openTests;
  @override
  State<Dashboard> createState() => _DashboardState();
}

class _DashboardState extends State<Dashboard> {
  Json? sel;
  List<List<Object?>>? samples;
  String watchText = '';
  List<double?>? watch;
  final detail = GlobalKey();
  Store get store => widget.m.store;

  Future<void> open(Json s) async {
    final x = s['hasSamples'] == true ? await store.samples(s['id']) : null;
    if (!mounted) return;
    setState(() {
      sel = s;
      samples = x;
      watch = null;
      watchText = '';
    });
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (detail.currentContext != null) Scrollable.ensureVisible(detail.currentContext!, duration: const Duration(milliseconds: 300));
    });
  }

  @override
  Widget build(BuildContext context) {
    final ss = store.sessions, real = ss.where((s) => s['avgRisk'] != null).toList();
    final total = real.fold<num>(0, (a, s) => a + s['durMs']);
    return SingleChildScrollView(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 24),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Panel(children: [
          stats([
            stat(tr('d_sessions'), '${ss.length}'),
            stat(tr('d_total'), fmtDur(ss.fold<num>(0, (a, s) => a + s['durMs']))),
            stat(tr('d_avg'), total > 0 ? '${jsRound(real.fold<num>(0, (a, s) => a + s['avgRisk'] * s['durMs']) / total)}' : '–'),
            stat(tr('d_red'), '${ss.fold<num>(0, (a, s) => a + s['red'])}'),
          ], width: 150),
        ]),
        Panel(title: tr('d_tests'), children: [_tests(), buttons([btn(tr('d_testsGo'), widget.openTests)])]),
        Panel(title: tr('d_list'), children: [
          Grid(['', tr('d_date'), tr('dur'), tr('avgRisk'), tr('maxRisk'), '${tr('yellowN')} / ${tr('redN')}'], empty: tr('d_none'), [
            for (final s in ss)
              [btn(tr('d_open'), () => open(s)), '${fmtDate(s['start'])}${s['isTest'] == true ? ' (${tr('d_testTag')})' : ''}', fmtDur(s['durMs']), s['avgRisk'], s['maxRisk'], '${s['yellow']} / ${s['red']}'],
          ]),
          buttons([
            btn(tr('d_exportAll'), ss.isEmpty ? null : _exportSessions),
            btn(tr('d_json'), () async => shareFile('smart-driver-safety-${DateTime.now().toIso8601String().substring(0, 10)}.json', const JsonEncoder.withIndent(' ').convert(await store.exportAll()), 'application/json')),
          ]),
        ]),
        if (sel != null) KeyedSubtree(key: detail, child: _detail(sel!)),
        buttons([btn(tr('d_clear'), () async {
          if (!await ask(context, tr('d_confirmClear'))) return;
          await widget.m.clearAll();
          widget.lab.reload();
          if (mounted) setState(() => sel = null);
        }, danger: true)]),
      ]),
    );
  }

  Widget _tests() {
    if (store.tests.isEmpty) return Text(tr('t_none'), style: mute);
    final a = aggregate(store.tests), eyes = tr('st_eyes');
    return Grid([tr('m_runs'), '$eyes Acc', '$eyes Recall', '${tr('st_head')} Acc', tr('m_faRate'), tr('m_lat'), 'FPS'],
        [[a['runs'], pct(a['eyes']['acc']), pct(a['eyes']['rec']), pct(a['head']['acc']), fix(a['faPerMin'], 2), secs(a['latMean']), fix(a['fps'])]]);
  }

  void _exportSessions() => shareFile('sessions.csv', toCsv(
      ['id', 'start', 'end', 'duration_s', 'avg_risk', 'max_risk', 'avg_fatigue', 'yellow_alerts', 'red_alerts', 'microsleeps', 'yawns', 'is_test', 'version'],
      [for (final s in store.sessions) [s['id'], iso(s['start']), iso(s['end']), jsRound(s['durMs'] / 1000), s['avgRisk'], s['maxRisk'], s['avgFatigue'], s['yellow'], s['red'], s['microsleeps'], s['yawns'], s['isTest'] == true ? 1 : 0, s['version']]]));

  Widget _detail(Json s) {
    final id = s['id'], events = [for (final e in s['events'] as List) LogEvent.fromJson((e as Map).cast<String, dynamic>())];
    final ticks = [for (final x in s['map'] as List? ?? const []) Tick.fromJson(x)];
    return Panel(title: '${fmtDate(s['start'])} · ${fmtDur(s['durMs'])}', children: [
      sub(tr('d_chart')),
      RiskChart(samples),
      sub(tr('map_title')),
      RoadView(ticks: ticks, events: events, routeKm: (s['routeKm'] as num? ?? 0).toDouble()),
      buttons([
        btn(tr('d_csv'), samples == null ? null : () => shareFile('session-$id.csv', toCsv(sampleCols, samples!))),
        btn(tr('d_evCsv'), events.isEmpty ? null : () => shareFile('events-$id.csv', toCsv(['time', 't_s', 'event', 'level', 'risk', 'reasons'],
            [for (final e in events) [iso(e.ts), e.t, e.key.replaceFirst('ev_', ''), e.level?.name, e.risk, e.reasons.map((r) => r.key.substring(2)).join('|')]]))),
        btn(tr('map_csv'), ticks.isEmpty ? null : () => shareFile('map-$id.csv', toCsv(Tick.cols, [for (final t in ticks) t.toJson()]))),
        btn(tr('d_del'), () async {
          if (!await ask(context, tr('d_confirmDel'))) return;
          await store.deleteSessions((x) => x['id'] == id);
          if (mounted) setState(() => sel = null);
        }, danger: true),
      ]),
      Text(tr('w_import'), style: mute),
      buttons([btn(tr('choose'), () => _watch(s), icon: Icons.upload_file)]),
      if (watchText.isNotEmpty) Text(watchText),
      if (watch != null && samples != null)
        buttons([btn(tr('w_csv'), () => shareFile('session-watch-$id.csv', toCsv([...sampleCols, 'watch_hr_bpm'], [for (var i = 0; i < samples!.length; i++) [...samples![i], watch![i]]])))]),
      sub(tr('d_events')),
      Grid([tr('d_time'), tr('d_event')], empty: tr('d_noEvents'), [
        for (final e in events) [fmtTime(e.ts), Row(mainAxisSize: MainAxisSize.min, children: [if (e.level != null) dot(e.level!), ConstrainedBox(constraints: const BoxConstraints(maxWidth: 260), child: Text(e.text, style: const TextStyle(fontSize: 14)))])],
      ]),
    ]);
  }

  /// Watch recording made without a direct link: compared with the camera data after the trial.
  Future<void> _watch(Json s) async {
    final String text;
    try {
      final r = await FilePicker.pickFile();
      if (r == null) return;
      text = utf8.decode(await r.readAsBytes(), allowMalformed: true);
    } catch (_) {
      if (mounted) setState(() => watchText = tr('w_bad'));
      return;
    }
    final all = parseHrCsv(text), rows = all.where((r) => r.t >= s['start'] - 10000 && r.t <= s['end'] + 10000).toList();
    if (!mounted || sel != s) return;
    setState(() {
      watch = null;
      if (rows.isEmpty) {
        watchText = tr(all.isEmpty ? 'w_bad' : 'w_noOverlap');
        return;
      }
      final c = compareHr(rows);
      watchText = c == null ? tr('w_short', {'n': rows.length})
          : tr('w_result', {'b': jsRound(c.base), 'l': jsRound(c.last), 'd': '${c.change > 0 ? '+' : c.change < 0 ? '−' : ''}${fix(c.change.abs() * 100, 0)}'});
      if (samples != null) watch = alignHr(rows, (s['start'] as num).toDouble(), [for (final r in samples!) (r[0] as num).toDouble()]);
    });
  }
}
