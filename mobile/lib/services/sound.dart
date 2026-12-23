import 'dart:async';
import 'dart:io';
import 'dart:math' as math;
import 'dart:typed_data';

import 'package:audioplayers/audioplayers.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:record/record.dart';
import 'package:vibration/vibration.dart';

import '../core/engine.dart';
import '../i18n.dart';

/// (frequency, start s, length s, volume, square wave?)
typedef Tone = (double, double, double, double, bool);

/// WAV file with a few beeps, so no sound files are needed.
Uint8List beepWav(List<Tone> tones) {
  const rate = 22050;
  final n = (tones.map((t) => t.$2 + t.$3).reduce(math.max) * rate).ceil() + 400, pcm = Int16List(n);
  for (final (f, start, len, vol, square) in tones) {
    final a = (start * rate).round(), m = (len * rate).round();
    for (var i = 0; i < m; i++) {
      final s = math.sin(2 * math.pi * f * i / rate), edge = math.min(1.0, math.min(i, m - i) / (0.01 * rate));
      pcm[a + i] = (32767 * vol * edge * (square ? s.sign * 0.8 : s)).round();
    }
  }
  final h = ByteData(44);
  void str(int o, String s) {
    for (var i = 0; i < 4; i++) {
      h.setUint8(o + i, s.codeUnitAt(i));
    }
  }
  str(0, 'RIFF');
  h.setUint32(4, 36 + n * 2, Endian.little);
  str(8, 'WAVE');
  str(12, 'fmt ');
  h.setUint32(16, 16, Endian.little);
  h.setUint16(20, 1, Endian.little);
  h.setUint16(22, 1, Endian.little);
  h.setUint32(24, rate, Endian.little);
  h.setUint32(28, rate * 2, Endian.little);
  h.setUint16(32, 2, Endian.little);
  h.setUint16(34, 16, Endian.little);
  str(36, 'data');
  h.setUint32(40, n * 2, Endian.little);
  return (BytesBuilder()..add(h.buffer.asUint8List())..add(pcm.buffer.asUint8List())).toBytes();
}

/// Siren, beeps, vibration and spoken messages.
class Sound {
  Sound(this.dir);
  final Directory dir;                                 // own recordings of the Kazakh phrases
  final _players = <String, AudioPlayer>{};
  final _clip = AudioPlayer(), _tts = FlutterTts(), _rec = AudioRecorder();
  Timer? _repeat;
  Level _level = Level.green;
  bool _duck = false;
  int _id = 0;
  Completer<void>? _playing;                           // completed by cut()
  void Function()? _onSpeech;
  Set<String> recorded = {};

  static const _beeps = {
    'siren': [(880.0, 0.0, 0.25, 0.9, true), (1250.0, 0.3, 0.25, 0.9, true)],
    'caution': [(660.0, 0.0, 0.12, 0.8, false), (660.0, 0.2, 0.12, 0.8, false)],
    'chime': [(1046.0, 0.0, 0.1, 0.7, false), (1318.0, 0.13, 0.15, 0.7, false)],
  };

  Future<void> init() async {
    // beeps and speech may sound together
    final ctx = AudioContext(android: const AudioContextAndroid(audioFocus: AndroidAudioFocus.none, usageType: AndroidUsageType.media, contentType: AndroidContentType.sonification));
    await dir.create(recursive: true);
    for (final e in _beeps.entries) {
      final f = File('${dir.path}/${e.key}.wav');
      await f.writeAsBytes(beepWav(e.value));
      final p = _players[e.key] = AudioPlayer();
      await p.setAudioContext(ctx);
      await p.setReleaseMode(ReleaseMode.stop);
      await p.setSource(DeviceFileSource(f.path));
    }
    await _clip.setAudioContext(ctx);
    await _tts.awaitSpeakCompletion(true);
    _tts.setStartHandler(() => _onSpeech?.call());
    await refresh();
  }

  Future<void> _beep(String k) async {
    final p = _players[k];
    if (p == null) return;
    try {
      await p.setVolume(_duck ? 0.15 : 1);             // the spoken warning must be heard over the siren
      await p.stop();
      await p.resume();
    } catch (_) {}
  }

  Future<void> _vibrate(List<int> pattern) async {
    try {
      if (await Vibration.hasVibrator()) await Vibration.vibrate(pattern: [0, ...pattern]);
    } catch (_) {}
  }

  void siren() {
    _beep('siren');
    _vibrate([400, 150, 400]);
  }

  void caution() {
    _beep('caution');
    _vibrate([200]);
  }

  void chime() => _beep('chime');

  void setLevel(Level lv) {
    if (lv == _level) return;
    _level = lv;
    _repeat?.cancel();
    if (lv == Level.red) {
      siren();
      _repeat = Timer.periodic(const Duration(seconds: 1), (_) => siren());
    } else if (lv == Level.yellow) {
      caution();
      _repeat = Timer.periodic(const Duration(seconds: 12), (_) => caution());
    }
  }

  // ---------------------------------------------------------------- speech
  void cut() {
    _id++;
    _duck = false;
    _onSpeech = null;
    if (_playing?.isCompleted == false) _playing!.complete();
    _clip.stop().catchError((_) {});
    _tts.stop().catchError((_) => null);
  }

  /// Own recording first, then the voice of the phone. A phone without a Kazakh voice reads the Russian
  /// text in Russian (unless [strict]). Completes when the message has ended; false = nothing could be said.
  Future<bool> say(String key, {String? language, bool strict = false, void Function()? started}) async {
    cut();
    final id = _id, l = language ?? lang;
    final cancelled = _playing = Completer<void>();
    var begun = false;
    void begin() {
      if (id != _id || begun) return;
      begun = true;
      _duck = true;
      started?.call();
    }
    try {
      if (l == 'kk' && recorded.contains(key)) {
        final done = _clip.onPlayerComplete.first;
        await _clip.play(DeviceFileSource(_file(key).path));
        begin();
        await Future.any([done, cancelled.future]).timeout(const Duration(seconds: 12), onTimeout: () {});
        return true;
      }
      const locales = {'kk': 'kk-KZ', 'ru': 'ru-RU', 'en': 'en-US', 'tr': 'tr-TR'};
      var use = l;
      if (await _tts.isLanguageAvailable(locales[l]!) != true) {
        if (strict || l != 'kk' || await _tts.isLanguageAvailable('ru-RU') != true) return false;
        use = 'ru';
      }
      if (id != _id) return true;
      await _tts.setLanguage(locales[use]!);
      _onSpeech = begin;                               // called when the voice really starts
      _duck = true;
      await Future.any([_tts.speak(tIn(use, key)), cancelled.future]).timeout(const Duration(seconds: 12), onTimeout: () => null);
      begin();
      return true;
    } catch (_) {
      return false;
    } finally {
      if (id == _id) _duck = false;
    }
  }

  // ---------------------------------------------------------------- recordings
  File _file(String key) => File('${dir.path}/$key.m4a');
  Future<void> refresh() async => recorded = {
        await for (final f in dir.list())
          if (f.path.endsWith('.m4a')) f.uri.pathSegments.last.replaceAll('.m4a', '')
      };
  Future<bool> record(String key) async {
    if (!await _rec.hasPermission()) return false;
    await _rec.start(const RecordConfig(), path: _file(key).path);
    return true;
  }

  Future<void> stopRecord() async {
    await _rec.stop();
    await refresh();
  }

  Future<void> deleteRecord([String? key]) async {
    for (final k in key == null ? recorded.toList() : [key]) {
      final f = _file(k);
      if (await f.exists()) await f.delete();
    }
    await refresh();
  }
}
