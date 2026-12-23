import 'package:flutter/material.dart';

import '../core/test_protocol.dart';
import '../i18n.dart';
import '../monitor.dart';
import '../services/store.dart';
import 'widgets.dart';

class Testing extends StatefulWidget {
  const Testing(this.m, this.openMonitor, {super.key});
  final Monitor m;
  final VoidCallback openMonitor;
  @override
  State<Testing> createState() => _TestingState();
}

class _TestingState extends State<Testing> {
  static String who = '', light = 'l_room', glasses = 'g_no', device = '';
  Monitor get m => widget.m;
  List<Json> get runs => m.store.tests;

  void start() {
    final p = who.replaceAll(RegExp(r'[^\w-]'), '');
    m.startTest({'participant': p.isEmpty ? 'P?' : p, 'light': light, 'glasses': glasses, 'device': device, 'touch': true});
    widget.openMonitor();
  }

  @override
  Widget build(BuildContext context) => ListView(padding: const EdgeInsets.fromLTRB(16, 12, 16, 24), children: [
        Panel(title: tr('t_title'), children: [
          para(tr('t_intro')),
          Fields([
            (tr('t_participant'), Input(value: who, hint: 'P01', max: 8, onChanged: (v) => who = v)),
            (tr('t_light'), Select(value: light, items: {for (final k in const ['l_day', 'l_room', 'l_dim', 'l_back', 'l_night']) k: tr(k)}, onChanged: (v) => light = v)),
            (tr('t_glasses'), Select(value: glasses, items: {for (final k in const ['g_no', 'g_yes', 'g_sun']) k: tr(k)}, onChanged: (v) => glasses = v)),
            (tr('t_device'), Input(value: device, onChanged: (v) => device = v)),
          ]),
          const SizedBox(height: 16),
          SizedBox(width: double.infinity, child: FilledButton(onPressed: m.testMeta != null ? null : start, child: Text(tr('t_start')))),
        ]),
        Panel(title: tr('t_agg'), children: [_total(), note(tr('t_note'))]),
        Panel(title: tr('t_results'), children: [
          Grid([tr('d_date'), 'ID', tr('t_light'), tr('t_glasses'), '${tr('st_eyes')} Acc/Rec', '${tr('st_head')} Acc', tr('st_yawn'), tr('m_fa'), tr('m_lat'), 'FPS', ''], empty: tr('t_none'), [
            for (final r in runs) _run(r),
          ]),
          buttons([btn(tr('t_export'), runs.isEmpty ? null : export)]),
        ]),
      ]);

  List<Object?> _run(Json r) {
    final x = r['metrics'], y = x['yawn'];
    return [fmtDate(r['date']), r['participant'], tr(r['light']), tr(r['glasses']), '${pct(x['eyes']['acc'])} / ${pct(x['eyes']['rec'])}', pct(x['head']['acc']),
      '${y['found']}/${y['total']}${y['falsePos'] > 0 ? ' +${y['falsePos']}FP' : ''}', x['falseAlarms'], secs(x['alarmLatencyMs']), fix(x['fps'], 0),
      IconButton(tooltip: tr('d_del'), icon: const Icon(Icons.delete_outline, color: C.badInk), onPressed: () async {
        if (!await ask(context, tr('d_confirmDel'))) return;
        await m.store.deleteTests((t) => t['id'] == r['id']);
        if (mounted) setState(() {});
      })];
  }

  Widget _total() {
    if (runs.isEmpty) return Text(tr('t_none'), style: mute);
    final a = aggregate(runs), e = a['eyes'], h = a['head'];
    List<Object?> title(String s) => [Text(s, style: const TextStyle(fontSize: 14, color: C.acc, fontWeight: FontWeight.w600)), ''];
    return Grid([tr('t_metric'), tr('col_value')], [
      [tr('m_runs'), a['runs']],
      title('${tr('m_eyes')}, n=${e['n']}'),
      for (final (k, v) in const [('m_acc', 'acc'), ('m_prec', 'prec'), ('m_rec', 'rec'), ('m_f1', 'f1'), ('m_fpr', 'fpr')]) [tr(k), pct(e[v])],
      title('${tr('m_head')}, n=${h['n']}'),
      for (final (k, v) in const [('m_acc', 'acc'), ('m_prec', 'prec'), ('m_rec', 'rec'), ('m_fpr', 'fpr')]) [tr(k), pct(h[v])],
      title('${tr('st_yawn')} / ${tr('alertsTitle')}'),
      [tr('m_yawn'), '${a['yawnFound']} / ${a['yawnTotal']} (${pct(a['yawnTotal'] > 0 ? a['yawnFound'] / a['yawnTotal'] : null)})'],
      [tr('m_yawnFP'), a['yawnFP']],
      [tr('m_fa'), a['falseAlarms']],
      [tr('m_faRate'), fix(a['faPerMin'], 2)],
      [tr('m_lat'), '${secs(a['latMean'])} (max ${secs(a['latMax'])})'],
      [tr('m_missed'), a['missed']],
      [tr('m_fps'), fix(a['fps'])],
      [tr('m_valid'), pct(a['valid'])],
      [tr('m_riskStd'), a['riskStd'] == null ? '–' : 'σ ${fix(a['riskStd'])} · max ${a['riskMax']}'],
      title(tr('m_models')),
      for (final k in const ['A', 'B', 'C'])
        if (a['models'][k] case final Map x)
          [tr('lab_${k.toLowerCase()}'), 'Acc ${pct(x['acc'])} · Recall ${pct(x['rec'])} · F1 ${pct(x['f1'])} · ${tr('m_faHour')}: ${fix(x['faHour'])} · ${tr('m_warnLat')}: ${secs(x['latMean'])} · ${tr('m_missed')}: ${x['missed']}'],
    ]);
  }

  void export() {
    Object? f(Object? v) => v is num ? double.parse(v.toStringAsFixed(4)) : null;
    const cm = ['tp', 'fp', 'fn', 'tn'], models = ['A', 'B', 'C'];
    shareFile('test-results.csv', toCsv([
      'id', 'date', 'participant', 'lighting', 'glasses', 'device', 'delegate', 'version', 'frames', 'duration_s', 'fps', 'face_rate',
      'eye_tp', 'eye_fp', 'eye_fn', 'eye_tn', 'eye_accuracy', 'eye_precision', 'eye_recall', 'eye_f1', 'eye_fpr',
      'head_tp', 'head_fp', 'head_fn', 'head_tn', 'head_accuracy', 'head_precision', 'head_recall', 'head_fpr',
      'yawn_found', 'yawn_total', 'yawn_false', 'false_alarms', 'normal_minutes', 'alarm_latency_s', 'valid_time', 'risk_calm_std', 'risk_calm_max',
      for (final k in models) ...['${k}_accuracy', '${k}_recall', '${k}_f1', '${k}_false_alarms', '${k}_false_alarms_per_h', '${k}_warn_latency_s'],
    ], [
      for (final r in runs)
        if (r['metrics'] case final Map x)
          [r['id'], iso(r['date']), r['participant'], '${r['light']}'.substring(2), '${r['glasses']}'.substring(2), r['device'], r['del'], r['version'], x['frames'], f(x['durationMs'] / 1000), f(x['fps']), f(x['faceRate']),
            for (final k in cm) x['eyes'][k], for (final k in const ['acc', 'prec', 'rec', 'f1', 'fpr']) f(x['eyes'][k]),
            for (final k in cm) x['head'][k], for (final k in const ['acc', 'prec', 'rec', 'fpr']) f(x['head'][k]),
            x['yawn']['found'], x['yawn']['total'], x['yawn']['falsePos'], x['falseAlarms'], f(x['negMinutes']), x['alarmLatencyMs'] == null ? null : f(x['alarmLatencyMs'] / 1000),
            f(x['validRate']), f(x['riskCalmStd']), x['riskCalmMax'],
            for (final k in models) if (x['models'][k] case final Map q) ...[f(q['acc']), f(q['rec']), f(q['f1']), q['falseAlarms'], f(q['falseAlarmsPerHour']), q['latencyMs'] == null ? null : f(q['latencyMs'] / 1000)]],
    ]));
  }
}
