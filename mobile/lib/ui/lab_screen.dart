import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollCacheExtent;

import '../core/engine.dart';
import '../core/forecast.dart';
import '../core/phone.dart';
import '../core/threshold.dart';
import '../core/voice_queue.dart';
import '../experiments.dart';
import '../i18n.dart';
import '../monitor.dart';
import '../services/store.dart';
import 'widgets.dart';

class LabScreen extends StatefulWidget {
  const LabScreen(this.m, this.x, {super.key});
  final Monitor m;
  final Experiments x;
  @override
  State<LabScreen> createState() => _LabScreenState();
}

class _LabScreenState extends State<LabScreen> {
  Monitor get m => widget.m;
  Experiments get x => widget.x;
  static double limit = distLimitM;
  static String action = 'holder', angle = '', cam = 'normal', light = 'l_day';
  static double? lux;

  /// Runs only for a participant with a code and consent.
  void guard(VoidCallback f) => x.allowed ? f() : tell(context, tr('x_need'));
  Widget msg(String k) => x.messages[k]?.isNotEmpty == true ? Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(x.messages[k]!, style: const TextStyle(color: C.acc, fontWeight: FontWeight.w600))) : const SizedBox.shrink();

  @override
  Widget build(BuildContext context) => ListenableBuilder(
      listenable: x,
      builder: (context, _) => ListView(padding: const EdgeInsets.fromLTRB(16, 12, 16, 24), scrollCacheExtent: const ScrollCacheExtent.pixels(4000), children: [
            Panel(title: tr('x_title'), children: [
              para(tr('x_intro')),
              Fields([(tr('t_participant'), Input(value: x.who, hint: 'P01', max: 8, enabled: !x.busy, onChanged: x.setWho))]),
              toggle(tr('x_consent'), x.consent, (v) => x.set('consent', v)),
              buttons([btn(tr('x_del'), x.busy || x.who.isEmpty ? null : () async {
                if (await ask(context, tr('x_delAsk', {'p': x.who}))) await x.deleteWho();
              }, danger: true)]),
            ]),
            _threshold(), _profile(), _label(), _phone(), _night(), _voice(), _train(),
          ]));

  Widget _threshold() {
    final rows = cases(limit);
    Object c(double? v) => v == null ? Text(tr('x_noAlarm'), style: mute) : v.toStringAsFixed(2);
    return Fold(title: tr('x_thr'), children: [
      const Padding(padding: EdgeInsets.only(bottom: 8), child: Text('d = (v / 3.6) × t    ·    t = 3.6 × d / v', style: TextStyle(color: C.acc))),
      para(tr('x_thrText')),
      Fields([(tr('x_limit'), Input(value: '${limit.round()}', number: true, max: 3, onChanged: (s) {
        final v = parseNum(s);
        setState(() => limit = v != null && v >= 5 && v <= 100 ? v : distLimitM);
      }))]),
      Grid(['${tr('sig_speed')}, ${tr('kmh')}', tr('x_closure'), tr('x_dist'), 'A', 'B', 'A + B'], [for (final r in rows) [r.v.round(), fix(r.s), fix(r.dist), c(r.a), c(r.b), c(r.ab)]]),
      buttons([btn(tr('x_csv'), () => shareFile('threshold-16-cases.csv', toCsv(['speed_kmh', 'closure_s', 'distance_m', 'alarm_A_s', 'alarm_B_s', 'alarm_first_of_AB_s'],
          [for (final r in rows) [r.v.round(), r.s, fix(r.dist, 2), for (final v in [r.a, r.b, r.ab]) v == null ? tr('x_noAlarm') : fix(v, 2)]])))]),
    ]);
  }

  Widget _profile() {
    final p = m.profile;
    return Fold(title: tr('x_prof'), children: [
      para(tr('x_profText')),
      buttons([btn(tr('x_baseStart'), x.busy ? null : () => guard(() => x.begin('base')))]),
      toggle(tr('x_use'), x.data['useProfile'] == true, (v) => x.set('useProfile', v)),
      msg('base'),
      if (p != null)
        ListenableBuilder(listenable: m, builder: (context, _) {
          final e = m.state?.earV;
          return e == null ? const SizedBox.shrink() : Text('EAR ${fix(e, 2)} / ${fix(p.ear, 2)} = ${jsRound(100 * e / p.ear)}%', style: mute);
        }),
      Grid([tr('d_date'), 'EAR', tr('x_blinkMs'), tr('x_pitch')], [
        for (final t in x.mine('trials')) [fmtDay(t['date']), fix(t['ear'], 3), fix(t['blinkMs'], 0), fix(t['pitch'], 3)],
        if (p != null) ['${tr('x_median')} (n=${p.n})', fix(p.ear, 3), fix(p.blinkMs, 0), fix(p.pitch, 3)],
      ]),
    ]);
  }

  Widget _label() {
    final all = x.list('labelled');
    return Fold(title: tr('x_label'), children: [
      para(tr('x_labelText')),
      buttons([
        btn(tr(x.labelling ? 'x_labStop' : 'x_labStart'), x.busy && !x.labelling ? null : () => x.labelling ? x.finishLabel() : guard(() => x.begin('label'))),
        Listener(
          onPointerDown: (_) => x.markDown(),
          onPointerUp: (_) => x.markUp(),
          onPointerCancel: (_) => x.markUp(),
          child: OutlinedButton(onPressed: x.labelling ? () {} : null, style: x.marking ? OutlinedButton.styleFrom(backgroundColor: C.bad, foregroundColor: C.bg) : null, child: Text(tr('x_mark'))),
        ),
      ]),
      msg('label'),
      Grid([tr('m_model'), tr('x_min'), tr('x_events'), tr('x_false10'), tr('x_missed')], [
        if (all.isNotEmpty)
          for (final (k, name) in const [('fixed', 'x_mFixed'), ('own', 'x_mOwn'), ('cam', 'x_mCam'), ('full', 'x_mFull')])
            () {
              final a = all.where((r) => r[k] != null).toList(), ms = a.fold<num>(0, (s, r) => s + r['ms']);
              num sum(String c) => a.fold<num>(0, (s, r) => s + r[k][c]);
              return a.isEmpty ? [tr(name), '–', '–', '–', '–'] : [tr(name), fix(ms / 60000), sum('events'), '${fix(sum('falseN') * 600000 / ms)} (${sum('falseN')})', sum('missed')];
            }(),
      ]),
    ]);
  }

  Widget _phone() {
    final all = x.list('phone'), keys = {for (final r in all) (r['action'] as String, r['angle'] as String)}.toList()..sort((a, b) => '$a'.compareTo('$b'));
    return Fold(title: tr('x_phone'), children: [
      para(tr('x_phoneText')),
      Fields([
        (tr('x_action'), Select(value: action, items: {for (final k in phoneActions.keys) k: tr('pa_$k')}, onChanged: (v) => action = v)),
        (tr('x_angle'), Input(value: angle, hint: '0°', max: 20, onChanged: (v) => angle = v)),
      ]),
      buttons([btn(tr('x_attempt'), x.busy ? null : () => guard(() => m.phoneReady ? x.begin('phone', {'action': action, 'angle': angle}) : tell(context, tr('x_phOff'))))]),
      msg('phone'),
      Grid([tr('x_action'), tr('x_angle'), tr('x_correct'), tr('x_asPhone')], [
        for (final (a, c) in keys)
          () {
            final r = all.where((q) => q['action'] == a && q['angle'] == c);
            return [tr('pa_$a'), c.isEmpty ? '–' : c, '${r.where((q) => q['ok'] == true).length} / ${r.length}', r.where((q) => q['phone'] == true).length];
          }(),
      ]),
    ]);
  }

  Widget _night() {
    final all = x.list('night'), keys = {for (final r in all) (r['light'] as String, r['cam'] as String)}.toList()..sort((a, b) => '$a'.compareTo('$b'));
    String camName(String c) => tr(c == 'ir' ? 'x_camIR' : 'x_camN');
    return Fold(title: tr('x_night'), children: [
      para(tr('x_nightText')),
      Fields([
        (tr('x_cam'), Select(value: cam, items: {'normal': tr('x_camN'), 'ir': tr('x_camIR')}, onChanged: (v) => cam = v)),
        (tr('t_light'), Select(value: light, items: {for (final k in const ['l_day', 'l_room', 'l_dim']) k: tr(k)}, onChanged: (v) => light = v)),
        (tr('x_lux'), Input(number: true, hint: '—', max: 7, value: lux == null ? '' : '$lux', onChanged: (v) => lux = parseNum(v))),
      ]),
      buttons([btn(tr('x_nightStart'), x.busy ? null : () => guard(() => x.begin('night', {'cam': cam, 'light': light, 'lux': lux})))]),
      msg('night'),
      Grid([tr('t_light'), tr('x_cam'), tr('x_lux'), 'n', tr('x_visible')], [
        for (final (l, c) in keys)
          () {
            final r = all.where((q) => q['light'] == l && q['cam'] == c).toList(), lx = [for (final q in r) if (q['lux'] != null) (q['lux'] as num).toDouble()];
            return [tr(l), camName(c), lx.isEmpty ? '–' : fix(median(lx), 0), r.length, '${fix(100 * r.fold<num>(0, (s, q) => s + q['vis']) / r.fold<num>(0, (s, q) => s + q['n']))}%'];
          }(),
      ]),
    ]);
  }

  Widget _voice() => Fold(title: tr('x_voice'), children: [
        para(tr('x_voiceText')),
        for (final k in voiceMessages.keys) ...[
          Text(tIn('kk', k), style: const TextStyle(fontWeight: FontWeight.w600)),
          buttons([
            btn(tr(x.recording == k ? 'x_recStop' : 'x_recStart'), x.reacting || (x.recording != null && x.recording != k) ? null : () async {
              if (!await x.record(k) && mounted) await tell(context, tr('x_noMic'));
            }, icon: x.recording == k ? Icons.stop : Icons.mic_none),
            btn(tr('x_play'), x.reacting || x.recording != null ? null : () async {
              if (!await m.sound.say(k, language: 'kk', strict: true) && mounted) await tell(context, tr('x_noVoice'));
            }, icon: Icons.play_arrow),
            if (m.sound.recorded.contains(k)) btn(tr('d_del'), () async {
              if (await ask(context, tr('x_recDel'))) await x.deleteRecord(k);
            }, danger: true),
          ]),
        ],
        sub(tr('x_react')),
        para(tr('x_reactText')),
        buttons([btn(tr(x.reacting ? 't_cancel' : 'x_reStart'), x.busy && !x.reacting ? null : () {
          if (x.reacting) {
            x.stopReact('x_cancel');
          } else if (m.phase != Phase.idle) {
            tell(context, tr('x_stopFirst'));
          } else {
            guard(x.startReact);
          }
        })]),
        msg('react'),
        buttons([for (final (k, label) in const [('v_eyes', 'x_ansEyes'), ('v_fatigue', 'x_ansRest'), ('v_face', 'x_ansCam')]) btn(tr(label), () => x.answer(k))]),
        Grid([tr('d_date'), 'ID', tr('x_beep'), tr('x_voiceMsg')], [
          for (final r in x.list('react'))
            [fmtDay(r['date']), r['p'], for (final k in const ['tone', 'voice']) '${secs(r[k]['ms'])} · ${tr('x_errors')} ${r[k]['err']}/${r[k]['n']}'],
        ]),
      ]);

  Widget _train() {
    final u = usable(x.recordings);
    return Fold(title: tr('x_train'), children: [
      para(tr('x_trainText')),
      Text(tr('x_trInfo', {'r': u.length, 'p': {for (final r in u) r.participant}.length}), style: mute),
      buttons([btn(tr('x_trainGo'), x.training ? null : x.train), btn(tr('x_minCsv'), x.exportMinutes)]),
      msg('train'),
      Grid([tr('x_ahead'), 'n', tr('fc_persist'), tr('fc_trend'), tr('fc_forest'), tr('x_logit')], [
        for (final r in x.model?['res'] as List? ?? const [])
          ['${r['h']} ${tr('x_minShort')}', r['n'],
            for (final k in const ['persist', 'trend', 'forest']) Text(fix(r['mae'][k]), style: TextStyle(fontSize: 14, fontWeight: r['best'] == k ? FontWeight.w700 : FontWeight.w400, color: r['best'] == k ? C.acc : C.ink)),
            'Acc ${fix(100 * r['acc'], 0)}% · Recall ${r['recall'] == null ? '–' : '${fix(100 * r['recall'], 0)}%'} · ${r['above']}/${r['n']}'],
      ]),
    ]);
  }
}
