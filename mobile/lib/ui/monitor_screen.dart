import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart' show ScrollCacheExtent;

import '../core/engine.dart';
import '../core/forecast.dart';
import '../core/test_protocol.dart';
import '../experiments.dart';
import '../i18n.dart';
import '../monitor.dart';
import 'road_view.dart';
import 'widgets.dart';

class MonitorScreen extends StatefulWidget {
  const MonitorScreen(this.m, this.lab, {super.key});
  final Monitor m;
  final Experiments lab;
  @override
  State<MonitorScreen> createState() => _MonitorScreenState();
}

class _MonitorScreenState extends State<MonitorScreen> {
  static bool points = true;
  Monitor get m => widget.m;
  // the screen is redrawn ten times a second; the map and the forecast only when their data changes
  final _memo = <String, (Object, Widget)>{};
  Widget memo(String id, Object key, Widget Function() make) {
    final old = _memo[id];
    if (old != null && old.$1 == key) return old.$2;
    final w = make();
    _memo[id] = (key, w);
    return w;
  }

  @override
  Widget build(BuildContext context) => ListenableBuilder(
      listenable: m,
      builder: (context, _) => LayoutBuilder(builder: (context, box) {
            final left = [if (m.testMeta != null) _test(), _camera(), _chips(), _controls()];
            final right = [_status(), _risk(), if (m.summary != null && !m.running) _summary(m.summary!), _signals(), _forecast(), _map(), _models(), _alerts(), _settings(), note(tr('privacy'))];
            const pad = EdgeInsets.fromLTRB(16, 12, 16, 24);
            if (box.maxWidth < 840) return ListView(padding: pad, scrollCacheExtent: const ScrollCacheExtent.pixels(2000), children: [...left.take(m.testMeta != null ? 2 : 1), _status(), _risk(), _controls(), _chips(), ...right.skip(2)]);
            return Row(children: [Expanded(child: ListView(padding: pad, children: left)), Expanded(child: ListView(padding: pad, scrollCacheExtent: const ScrollCacheExtent.pixels(2000), children: right))]);
          }));

  // ---------------------------------------------------------------- camera
  Widget _camera() {
    final cam = m.camera;
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      clipBehavior: Clip.antiAlias,
      constraints: const BoxConstraints(maxHeight: 420),
      decoration: BoxDecoration(color: C.well, borderRadius: BorderRadius.circular(20), border: Border.all(color: C.line)),
      child: AspectRatio(
        aspectRatio: 4 / 3,
        child: Stack(fit: StackFit.expand, children: [
          if (cam == null)
            const Center(child: Icon(Icons.face_retouching_natural_outlined, size: 88, color: C.mute))
          else
            ValueListenableBuilder(
              valueListenable: m.frame,
              builder: (context, f, _) => f == null ? const Center(child: CircularProgressIndicator()) : FittedBox(
                fit: BoxFit.cover,
                clipBehavior: Clip.hardEdge,
                // the face is in the upper half of a portrait picture
                alignment: f.size.height > f.size.width ? const Alignment(0, -0.2) : Alignment.center,
                child: SizedBox.fromSize(
                  size: f.size,
                  child: CustomPaint(foregroundPainter: points ? FacePainter(f.lm, f.size, m.state, m.phoneBox?.box, cam.mirror) : null, child: Texture(textureId: cam.texture)),
                ),
              ),
            ),
          if (cam != null)
            Positioned(left: 10, top: 10, right: 10, child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [
              _badge('${m.fps.toStringAsFixed(0)} FPS · ${cam.delegate}'),
              _badge('${tr('light')}: ${tr(m.light < 45 ? 'light_low' : m.light > 225 ? 'light_high' : 'light_ok')}'),
            ])),
        ]),
      ),
    );
  }

  Widget _badge(String s) => Container(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 3), decoration: BoxDecoration(color: const Color(0xB00A0B0D), borderRadius: BorderRadius.circular(8)), child: Text(s, style: const TextStyle(fontSize: 12)));

  Widget _controls() => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          FilledButton(
            key: const Key('go'),
            style: m.phase == Phase.idle ? null : FilledButton.styleFrom(backgroundColor: C.panel2, foregroundColor: C.badInk),
            onPressed: () => m.phase == Phase.idle ? m.start() : m.stop(),
            child: Text(tr(m.phase == Phase.idle ? 'start' : 'stop')),
          ),
          buttons([
            btn(tr('testAlarm'), () {
              m.sound.siren();
              Future.delayed(const Duration(milliseconds: 1200), m.sound.caution);
            }, icon: Icons.volume_up_outlined),
            btn(tr('switchCam'), m.running && (m.camera?.cameras ?? 0) > 1 ? m.switchCamera : null, icon: Icons.cameraswitch_outlined),
            FilterChip(label: Text(tr('overlay')), selected: points, onSelected: (v) => setState(() => points = v)),
          ]),
        ]),
      );

  // ---------------------------------------------------------------- guided test
  Widget _test() {
    final i = m.testInfo;
    return Panel(children: [
      Text(i == null ? '' : '${i.seg + 1} / ${protocol.length}', style: mute),
      Text(tr(i == null ? 't_wait' : protocol[i.seg].key), style: const TextStyle(fontSize: 22, fontWeight: FontWeight.w600)),
      Text(i == null ? '${m.state?.calibLeft ?? ''}' : '${(i.left / 1000).ceil()}', style: const TextStyle(fontSize: 40, fontWeight: FontWeight.w600, color: C.acc)),
      Bar(i?.progress ?? 0, C.acc),
      buttons([btn(tr('t_cancel'), m.cancelTest)]),
    ]);
  }

  // ---------------------------------------------------------------- status and risk
  Widget _status() {
    final st = m.state;
    var level = st?.level, title = tr(m.idleTitle), text = m.idleSub.isEmpty ? m.error ?? '' : tr(m.idleSub), why = '';
    if (m.phase == Phase.idle && m.idleTitle == 's_failed') level = Level.yellow;
    if (m.running && st == null) {
      title = tr('s_prep');
      text = tr('s_prepSub');
    }
    if (st != null) {
      final p = {'s': st.speed == null ? '' : jsRound(st.speed!), 'l': st.limit.round(), 'n': st.calibLeft};
      if (st.alert == 'a_calib' && !st.overspeed) {
        if (st.level == Level.green) level = null;
        title = tr('s_calib', p);
        text = tr(st.calibWarn ? 'calibEyes' : !st.face ? 's_noFaceCalib' : 's_calibSub', p);
      } else {
        final k = st.alert == 'a_calib' ? 'o_overspeed' : st.alert;
        title = tr(k, p);
        text = tr('${k}Sub', p);
      }
      if (st.running) why = '${tr('factors')} ${st.reasons.isEmpty ? tr('noFactors') : st.reasons.map((r) => '${tr(r.key)} +${r.pts}').join(' · ')}';
    }
    final fg = level == null ? C.ink : C.bg;
    return Semantics(
      liveRegion: true,
      child: Container(
        width: double.infinity,
        padding: const EdgeInsets.all(16),
        decoration: BoxDecoration(color: level == null ? C.panel2 : C.of(level), borderRadius: const BorderRadius.vertical(top: Radius.circular(20))),
        child: Row(children: [
          Icon(switch (level) { null => Icons.radio_button_checked, Level.green => Icons.check_circle_outline, Level.yellow => Icons.warning_amber_rounded, Level.red => Icons.report_outlined }, size: 40, color: fg),
          const SizedBox(width: 12),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(title, style: TextStyle(fontSize: 21, height: 1.2, fontWeight: FontWeight.w700, color: fg)),
            if (text.isNotEmpty) Text(text, style: TextStyle(color: fg)),
            if (why.isNotEmpty) Text(why, style: TextStyle(color: fg, fontSize: 12)),
          ])),
        ]),
      ),
    );
  }

  Widget _risk() {
    final st = m.state, on = st != null && st.running, known = on && !st.unknown;
    return Container(
      margin: const EdgeInsets.only(bottom: 12),
      padding: const EdgeInsets.all(16),
      decoration: const BoxDecoration(color: C.panel, borderRadius: BorderRadius.vertical(bottom: Radius.circular(20))),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.end, children: [
          Text(!on ? '–' : known ? '${st.risk}' : '?', key: const Key('risk'), style: TextStyle(fontSize: 54, height: 1, fontWeight: FontWeight.w700, color: on ? C.ink : C.mute)),
          const SizedBox(width: 10),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(tr('riskScore'), style: mute),
            if (on) Row(children: [dot(st.level), Expanded(child: Text((known ? '' : '${tr('unknown')} · ') + tr('lv_${st.level.name}')))]),
          ])),
        ]),
        const SizedBox(height: 12),
        Bar(known ? st.risk / 100 : 0, C.of(known ? band(st.risk) : Level.green), height: 14, marks: true),
        const SizedBox(height: 2),
        SizedBox(height: 18, child: Stack(children: [for (final (v, x) in const [(0, -1.0), (30, -0.39), (60, 0.21), (100, 1.0)]) Align(alignment: Alignment(x, 0), child: Text('$v', style: const TextStyle(fontSize: 12, color: C.mute)))])),
        const SizedBox(height: 8),
        stats([stat(tr('fatigue'), known ? '${st.fatigue}' : '–'), stat(tr('dataQ'), on && st.dataQuality != null ? '${st.dataQuality}%' : '–')]),
      ]),
    );
  }

  Widget _chips() {
    final st = m.state, on = st != null && st.running && st.face;
    Widget chip(IconData icon, String label, String value, Level? lv) => Container(
        padding: const EdgeInsets.all(10),
        decoration: BoxDecoration(color: C.panel, borderRadius: BorderRadius.circular(12), border: Border.all(color: lv == null || lv == Level.green ? C.line : C.of(lv))),
        child: Row(children: [
          Icon(icon, size: 22, color: C.of(lv)),
          const SizedBox(width: 8),
          Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(label, style: const TextStyle(color: C.mute, fontSize: 12), maxLines: 1, overflow: TextOverflow.ellipsis),
            Text(value, style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600), maxLines: 2, overflow: TextOverflow.ellipsis),
          ])),
        ]));
    final sec = tr('sec');
    final list = [
      chip(Icons.person_outline, tr('st_driver'), st == null ? '–' : tr(st.face ? 'v_detected' : 'v_notDetected'), st == null ? null : st.face ? Level.green : Level.red),
      if (!on) ...[
        chip(Icons.visibility_outlined, tr('st_eyes'), '–', null),
        chip(Icons.sentiment_neutral, tr('st_yawn'), '–', null),
        chip(Icons.screen_rotation_alt_outlined, tr('st_head'), '–', null),
      ] else ...[
        chip(Icons.visibility_outlined, tr('st_eyes'), st.eyeClosed ? '${tr('v_closed')} ${fix(st.closedFor / 1000)} $sec' : tr('v_open'), !st.eyeClosed ? Level.green : st.closedFor >= 1000 ? Level.red : Level.yellow),
        chip(Icons.sentiment_neutral, tr('st_yawn'), st.yawning ? tr('v_yawning') : st.mouthOpen ? tr('v_mouthOpen') : tr('v_no') + (st.yawns > 0 ? ' (${st.yawns})' : ''), st.yawning || st.yawns >= 2 ? Level.yellow : Level.green),
        chip(Icons.screen_rotation_alt_outlined, tr('st_head'), tr('h_${st.head}') + (st.headFor > 1000 ? ' ${fix(st.headFor / 1000, 0)} $sec' : ''), st.head == 'normal' ? Level.green : st.headFor > 2000 ? Level.red : Level.yellow),
      ],
    ];
    return Padding(
      padding: const EdgeInsets.only(bottom: 12),
      child: Column(children: [
        for (var i = 0; i < 4; i += 2) ...[
          if (i > 0) const SizedBox(height: 8),
          Row(children: [Expanded(child: list[i]), const SizedBox(width: 8), Expanded(child: list[i + 1])]),
        ],
      ]),
    );
  }

  Widget _summary(Map s) => Panel(title: tr('sumTitle'), children: [
        stats([stat(tr('dur'), fmtDur(s['durMs'])), stat(tr('avgRisk'), '${s['avgRisk'] ?? '–'}'), stat(tr('maxRisk'), '${s['maxRisk'] ?? '–'}'), stat(tr('yellowN'), '${s['yellow']}'), stat(tr('redN'), '${s['red']}')]),
      ]);

  // ---------------------------------------------------------------- signals
  Widget _signals() {
    final st = m.state, on = st != null && st.running, face = st != null && st.face;
    final cam = tr('src_camera'), none = tr('src_none');
    final perclosReady = on && st.perclosCoverage >= Cfg.perclosMinMs;
    String q(bool show) => !show ? '–' : !face ? '0%' : '${jsRound(st.camQ * 100)}%${st.lightQ < 1 ? ' · ${tr('q_dark')}' : ''}';
    Widget quality(String s, double? v) => Text(s, style: TextStyle(fontSize: 14, color: s == '–' ? C.mute : (v ?? 0) >= 0.8 ? C.ok : C.warn));
    final hrSrc = m.hr?.source, hrQ = st?.hr == null ? 0.0 : hrSrc == 'manual' ? Cfg.manualHrQ : 1.0;
    final drop = st?.hrDrop;
    final hr = st?.hr != null
        ? '${jsRound(st!.hr!)} ${tr('bpm')} (${drop == null ? tr('baseline') : '${drop > 0 ? '−' : ''}${fix(drop.abs() * 100, 0)}%'})${st.hrv != null ? ' · ${tr('hrv')} ${jsRound(st.hrv!)} ms' : ''}'
        : hrSrc == null ? tr('nodata') : on ? tr('stale') : '–';
    Widget name(String key, String code) => Text.rich(TextSpan(children: [TextSpan(text: '${tr(key)}\n'), TextSpan(text: code, style: const TextStyle(color: C.mute, fontSize: 12))]), style: const TextStyle(fontSize: 14));
    return Panel(title: tr('signals'), children: [
      Grid([tr('col_signal'), tr('col_value'), tr('col_source'), tr('col_q')], [
        [name('sig_ear', 'EAR'), face ? '${fix(st.earV, 3)}${m.engine.base != null ? ' / ${fix(m.engine.base!.ear, 3)}' : ''}' : '–', cam, quality(q(st != null && (face || on)), st?.camQ)],
        [name('sig_perclos', 'PERCLOS'), on ? '${fix(st.perclos * 100)}%${perclosReady ? '' : ' (${tr('baseline')})'}' : '–', cam, quality(!on ? '–' : perclosReady ? q(true) : tr('q_wait'), perclosReady ? st.camQ : 0)],
        [name('sig_mar', 'MAR'), face ? fix(st.marV, 2) : '–', cam, quality(q(st != null && (face || on)), st?.camQ)],
        [name('sig_head', 'Head Pose'), on && face && st.head != null ? '${tr('h_${st.head}')} · Δp ${fix(st.pitch, 2)} Δy ${fix(st.yaw, 2)} ${fix(st.roll, 0)}°' : '–', cam, quality(q(on), st?.camQ)],
        [name('sig_hr', 'Heart Rate'), hr, hrSrc == null ? none : tr(hrSrc == 'ble' ? 'src_ble' : 'src_manual'), quality(st != null && hrSrc != null ? '${jsRound(hrQ * 100)}%' : '–', hrQ)],
        [name('sig_speed', 'Speed'), st?.speed != null ? '${jsRound(st!.speed!)} ${tr('kmh')}${st.limit > 0 ? ' / ${st.limit.round()}' : ''}' : tr('nodata'),
          m.testSpeed != null ? tr('src_test') : m.gpsOn ? tr('src_gps') : none, quality(st?.speedQ == null ? '–' : st!.speedQ! > 0 ? '100%' : '0%', st?.speedQ)],
      ]),
      const SizedBox(height: 12),
      stats([
        stat(tr('blinkRate'), on ? '${st.blinkRate}' : '–'),
        stat(tr('closedFor'), on ? '${fix(st.closedFor / 1000)} ${tr('sec')}' : '–'),
        stat(tr('yawns5'), on ? '${st.yawns}' : '–'),
        stat(tr('nods5'), on ? '${st.nods}' : '–'),
        stat(tr('closedM'), on && st.closedM != null ? '${fix(st.closedM)} ${tr('m')}' : '–'),
        stat(tr('phone'), !m.opt('phoneOn') ? tr('ph_off') : !m.running ? '–' : !m.phoneReady ? tr('q_wait') : tr('ph_${m.phone.state}')),
      ], width: 150),
    ]);
  }

  // ---------------------------------------------------------------- forecast, map, models
  Widget _forecast() {
    final rows = m.session?.minutes.rows ?? const <MinuteRow>[];
    return memo('fc', (m.session, rows.length, lang, widget.lab.model?['date']), () {
      final fc = forecast(rows, widget.lab.model);
      return Panel(title: tr('fc_title'), children: [
        if (fc.need > 0)
          Text(m.running ? tr('fc_wait', {'n': fc.need}) : tr('fc_idle'), style: mute)
        else
          stats([
            stat(tr('fc_now'), '${fc.now}', lead: dot(band(fc.now))),
            for (final o in fc.out) stat(tr('fc_in', {'n': o.h}), '${o.v}', lead: dot(band(o.v)), foot: tr('fc_${o.method}')),
          ]),
        note(tr('fc_note')),
      ]);
    });
  }

  Widget _map() {
    final s = m.session;
    return memo('map', (s, s?.road.ticks.length, s?.events.length, m.routeKm, lang), () => Fold(title: tr('map_title'), children: [
          RoadView(ticks: s?.road.ticks ?? const [], events: s?.events ?? const [], routeKm: m.routeKm),
          note(tr('map_note')),
        ]));
  }

  Widget _models() {
    final st = m.state, show = st != null && st.running && !st.unknown;
    return Fold(title: tr('lab_title'), children: [
      for (final (k, v) in [('A', st?.scoreA), ('B', st?.scoreB), ('C', st?.fatigue)])
        Padding(
          padding: const EdgeInsets.only(bottom: 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(children: [Expanded(child: Text(tr('lab_${k.toLowerCase()}'))), Text(show ? '$v' : '–', style: const TextStyle(fontWeight: FontWeight.w600))]),
            const SizedBox(height: 4),
            Bar(show ? v! / 100 : 0, C.of(show ? (st.models?[k]) ?? Level.green : Level.green)),
          ]),
        ),
      note(tr('lab_note')),
    ]);
  }

  Widget _alerts() => Panel(title: tr('alertsTitle'), children: [
        if (m.alerts.isEmpty) Text(tr('noAlerts'), style: mute),
        for (final e in m.alerts.take(20))
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 4),
            child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              SizedBox(width: 72, child: Text(fmtTime(e.ts), style: mute)),
              if (e.level != null) Padding(padding: const EdgeInsets.only(top: 6), child: dot(e.level!)),
              Expanded(child: Text(e.text, style: const TextStyle(fontSize: 14))),
            ]),
          ),
      ]);

  // ---------------------------------------------------------------- settings
  Widget _settings() {
    String num0(double? v) => v == null || v <= 0 ? '' : v == v.roundToDouble() ? '${v.round()}' : '$v';
    return Fold(title: tr('settings'), children: [
      Fields([
        (tr('limitLbl'), Input(number: true, hint: '90', max: 3, value: num0(m.limit), onChanged: (s) => m.setLimit(parseNum(s) ?? 0))),
        (tr('testSpeedLbl'), Input(number: true, hint: '—', max: 3, value: num0(m.testSpeed), onChanged: (s) => m.testSpeed = parseNum(s))),
        (tr('hrLbl'), Input(number: true, hint: '—', max: 3, value: m.hr?.source == 'manual' ? num0(m.hr!.value) : '', onChanged: (s) => m.setManualHr(parseNum(s)))),
        (tr('routeLbl'), Input(number: true, hint: '—', max: 6, value: num0(m.routeKm), onChanged: (s) {
          final v = parseNum(s) ?? 0;
          m.setOpt('routeKm', v >= 0.1 && v <= 1000 ? v : 0);
        })),
        (tr('voiceLangLbl'), Select(value: m.opt('voiceKk') ? 'kk' : 'ui', items: {'ui': tr('vl_ui'), 'kk': tr('vl_kk')}, onChanged: (v) => m.setOpt('voiceKk', v == 'kk'))),
      ]),
      buttons([btn(tr(m.watchOn ? 'bleOff' : 'ble'), () async {
        final e = await m.toggleWatch(context);
        if (e != null && mounted) await tell(context, e);
      }, icon: Icons.bluetooth)]),
      for (final (k, label) in const [('voiceOn', 'o_voice'), ('phoneOn', 'o_phoneOn'), ('distOn', 'o_distOn')]) toggle(tr(label), m.opt(k), (v) => m.setOpt(k, v)),
      note(tr('sensorsNote')),
    ]);
  }
}


/// Face points over the picture, drawn in picture pixels.
class FacePainter extends CustomPainter {
  FacePainter(this.lm, this.size, this.st, this.phone, this.mirror);
  final List<double>? lm;
  final Size size;
  final EngineState? st;
  final Rect? phone;
  final bool mirror;

  @override
  void paint(Canvas canvas, Size s) {
    if (mirror) {
      canvas.translate(s.width, 0);
      canvas.scale(-1, 1);
    }
    final r = size.width / 400 < 1 ? 1.0 : size.width / 400;
    final line = Paint()..style = PaintingStyle.stroke..strokeWidth = 2 * r;
    if (phone != null) canvas.drawRect(phone!, line..color = C.warn);
    final p = lm, st = this.st;
    if (p == null || st == null) return;
    Offset at(int i) => Offset(p[i * 2], p[i * 2 + 1]);
    final dots = Paint()..color = C.acc.withValues(alpha: 0.4);
    for (var i = 0; i < p.length ~/ 2; i += 2) {
      canvas.drawCircle(at(i), r / 2, dots);
    }
    void poly(List<int> i, Color c, {bool close = true}) => canvas.drawPath(Path()..addPolygon([for (final k in i) at(k)], close), line..color = c);
    final eye = st.eyeClosed ? C.bad : C.ok;
    poly(eyeR, eye);
    poly(eyeL, eye);
    poly(const [78, 13, 308, 14], st.mouthOpen ? C.warn : C.ok);
    poly(const [10, 1, 152], st.head != null && st.head != 'normal' ? C.warn : Colors.white60, close: false);
  }

  @override
  bool shouldRepaint(FacePainter old) => true;
}
