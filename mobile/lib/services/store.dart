import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';

typedef Json = Map<String, dynamic>;

/// Everything the app remembers: JSON files in the private folder of the app.
/// No video, photos, names or coordinates. Nothing leaves the phone except by the Share button.
class Store {
  Store(this.dir);
  final Directory dir;
  static const maxSessions = 50, keepSamples = 5, maxTests = 200;
  List<Json> sessions = [], tests = [];
  Json settings = {}, lab = {};
  final _pending = <String, Future<void>>{};

  static Future<Store> open([Directory? d]) async {
    final s = Store(d ?? Directory('${(await getApplicationSupportDirectory()).path}/data'));
    await s.dir.create(recursive: true);
    List<Json> list(Object? x) => [for (final e in (x as List? ?? const [])) (e as Map).cast<String, dynamic>()];
    s.sessions = list(await s._read('sessions'));
    s.tests = list(await s._read('tests'));
    s.settings = ((await s._read('settings')) as Map? ?? {}).cast<String, dynamic>();
    s.lab = ((await s._read('lab')) as Map? ?? {}).cast<String, dynamic>();
    return s;
  }

  File _f(String name) => File('${dir.path}/$name.json');
  Future<Object?> _read(String name) async {
    try {
      return jsonDecode(await _f(name).readAsString());
    } catch (_) {
      return null;                                     // first start or a damaged file
    }
  }

  /// Writes go one after another, through a temporary file: a killed app never leaves half a file.
  Future<void> _write(String name, Object data) {
    final text = jsonEncode(data);
    return _pending[name] = (_pending[name] ?? Future.value()).then((_) async {
      final tmp = File('${dir.path}/$name.tmp');
      await tmp.writeAsString(text, flush: true);
      await tmp.rename(_f(name).path);
    }).catchError((_) {});
  }

  Future<void> flush() => Future.wait(_pending.values);

  Future<void> saveSession(Json s, List<List<Object?>> samples) async {
    s['hasSamples'] = samples.isNotEmpty;
    sessions.insert(0, s);
    if (samples.isNotEmpty) await _write('samples_${s['id']}', samples);
    for (var i = keepSamples; i < sessions.length; i++) {
      if (sessions[i]['hasSamples'] == true) {
        sessions[i]['hasSamples'] = false;
        await _drop(sessions[i]['id']);
      }
    }
    if (sessions.length > maxSessions) sessions.removeRange(maxSessions, sessions.length);
    await _write('sessions', sessions);
  }

  Future<void> _drop(String id) async {
    await _pending['samples_$id'];
    final f = _f('samples_$id');
    if (await f.exists()) await f.delete();
  }

  Future<List<List<Object?>>?> samples(String id) async {
    await _pending['samples_$id'];
    final r = await _read('samples_$id') as List?;
    return r == null ? null : [for (final x in r) (x as List).cast<Object?>()];
  }

  Future<void> deleteSessions(bool Function(Json) which) async {
    for (final s in sessions.where(which)) {
      await _drop(s['id']);
    }
    sessions.removeWhere(which);
    await _write('sessions', sessions);
  }

  Future<void> addTest(Json t) {
    tests.insert(0, t);
    if (tests.length > maxTests) tests.removeRange(maxTests, tests.length);
    return _write('tests', tests);
  }

  Future<void> deleteTests(bool Function(Json) which) {
    tests.removeWhere(which);
    return _write('tests', tests);
  }

  Future<void> set(String key, Object? v) {
    settings[key] = v;
    return _write('settings', settings);
  }

  Future<void> saveLab() => _write('lab', lab);

  Future<void> clear() async {
    final language = settings['lang'];
    sessions = [];
    tests = [];
    lab = {};
    settings = {'lang': ?language};
    await flush();
    _pending.clear();
    await for (final f in dir.list()) {
      if (f is File) await f.delete();
    }
    await _write('settings', settings);
  }

  Future<Json> exportAll() async => {
        'app': 'Smart Driver Safety', 'exported': DateTime.now().toUtc().toIso8601String(), 'settings': settings,
        'sessions': [for (final s in sessions) {...s, 'samples': s['hasSamples'] == true ? {'columns': sampleCols, 'rows': await samples(s['id'])} : null}],
        'tests': tests, 'experiments': lab,
      };
}

const sampleCols = ['t_s', 'face', 'ear', 'perclos', 'eye_closed', 'blinks_min', 'mar', 'yawns_5min', 'head', 'nods_5min', 'hr_bpm', 'hr_source', 'speed_kmh', 'speed_source', 'limit_kmh',
  'score_A_eyes', 'score_B_fixed', 'fatigue_C', 'risk', 'level', 'factors', 'data_quality_pct', 'hrv_rmssd_ms', 'not_enough_data', 'fps', 'delegate', 'frame_errors',
  'hr_age_s', 'dist_km', 'closed_m', 'phone', 'attention'];

String toCsv(List<String> head, List<List<Object?>> rows) {
  String esc(Object? v) {
    final s = '${v ?? ''}';
    return s.contains(RegExp('[",\n;]')) ? '"${s.replaceAll('"', '""')}"' : s;
  }
  return '\uFEFF${[head, ...rows].map((r) => r.map(esc).join(',')).join('\r\n')}';
}

/// Opens the Android "Share" sheet: the user decides where the file goes.
Future<void> shareFile(String name, String text, [String type = 'text/csv']) async {
  final f = File('${(await getTemporaryDirectory()).path}/$name');
  await f.writeAsString(text, flush: true);
  await SharePlus.instance.share(ShareParams(files: [XFile(f.path, mimeType: type)], subject: name));
}
