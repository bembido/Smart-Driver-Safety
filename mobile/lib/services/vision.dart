import 'dart:async';
import 'dart:typed_data';

import 'package:flutter/services.dart';

import '../core/phone.dart';
import 'clock.dart';

class VisionFrame {
  VisionFrame(this.t, this.size, this.lm, this.light, this.contrast, this.objects, this.hands);
  final double t;
  final Size size;
  final Float32List? lm;                // 478 x, y pairs in pixels
  final double light;
  final double? contrast;               // of the eye area, only while the visibility test runs
  final List<Detected>? objects;        // null = the detector did not run on this frame
  final List<List<Offset>>? hands;
}

class CameraInfo {
  CameraInfo(Map m) : texture = m['texture'], cameras = m['cameras'], delegate = m['delegate'], mirror = m['mirror'], name = m['name'];
  final int texture, cameras;
  final String delegate, name;
  final bool mirror;
}

/// Dart side of Vision.kt (CameraX + MediaPipe). Only numbers arrive here, never pictures.
class Vision {
  static const _ch = MethodChannel('sds/vision'), _ev = EventChannel('sds/frames');
  static const _screen = MethodChannel('sds/screen');
  StreamSubscription? _sub;
  double _offset = 0;

  Future<CameraInfo> start({required void Function(VisionFrame) onFrame, required void Function(String kind, String text) onNote}) async {
    await _sub?.cancel();
    final native = await _ch.invokeMethod<double>('clock');
    _offset = now() - native!;           // frame times are moved to the Dart clock
    _sub = _ev.receiveBroadcastStream().listen((e) {
      final m = e as Map;
      if (m['lm'] == null && m['t'] == null) {
        for (final k in m.keys) {
          onNote(k as String, '${m[k]}');
        }
        return;
      }
      onFrame(VisionFrame((m['t'] as double) + _offset, Size((m['w'] as int).toDouble(), (m['h'] as int).toDouble()), m['lm'] as Float32List?, m['light'] as double, m['contrast'] as double?,
        m['objects'] == null ? null : [for (final o in m['objects'] as List) Detected(o[0], o[1], Rect.fromLTWH(o[2], o[3], o[4], o[5]))],
        m['hands'] == null ? null : [for (final Float32List h in m['hands'] as List) [for (var i = 0; i < h.length; i += 2) Offset(h[i], h[i + 1])]],
      ));
    });
    return CameraInfo(await _ch.invokeMethod('start') as Map);
  }

  Future<void> stop() async {
    await _sub?.cancel();
    _sub = null;
    await _ch.invokeMethod('stop');
  }

  Future<CameraInfo> next() async => CameraInfo(await _ch.invokeMethod('switch') as Map);
  Future<void> phone(bool on) => _ch.invokeMethod('phone', on);
  Future<void> contrast(bool on) => _ch.invokeMethod('contrast', on);
  static Future<void> keepAwake(bool on) => _screen.invokeMethod('keepAwake', on);
}
