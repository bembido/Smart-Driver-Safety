import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_inappwebview/flutter_inappwebview.dart';
import 'package:flutter_tts/flutter_tts.dart';
import 'package:path_provider/path_provider.dart';
import 'package:permission_handler/permission_handler.dart';
import 'package:share_plus/share_plus.dart';
import 'package:vibration/vibration.dart';

import 'heart_rate.dart';
import 'local_server.dart';

/// Smart Driver Safety — Android app.
///
/// The analysis engine, interface and test mode are the same code as the website
/// (folder `assets/web`, built by `node tools/build-mobile.mjs`). The app adds what
/// the WebView cannot do itself: camera/location permissions, vibration, keeping
/// the screen on, a Bluetooth heart-rate watch, saving CSV/JSON files and speech.
/// Video is processed on the phone only; nothing is sent anywhere.
const Color kBackground = Color(0xFF0F1113);
const MethodChannel _screen = MethodChannel('sds/screen');   // MainActivity.kt: FLAG_KEEP_SCREEN_ON

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  SystemChrome.setSystemUIOverlayStyle(const SystemUiOverlayStyle(
    statusBarColor: kBackground,
    statusBarIconBrightness: Brightness.light,
    systemNavigationBarColor: kBackground,
    systemNavigationBarIconBrightness: Brightness.light,
  ));
  final server = LocalServer();
  await server.start();
  runApp(DriverSafetyApp(server: server));
}

class DriverSafetyApp extends StatelessWidget {
  const DriverSafetyApp({super.key, required this.server});
  final LocalServer server;

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'Smart Driver Safety',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF4FD1C5), brightness: Brightness.dark),
        scaffoldBackgroundColor: kBackground,
      ),
      home: MonitorPage(server: server),
    );
  }
}

class MonitorPage extends StatefulWidget {
  const MonitorPage({super.key, required this.server});
  final LocalServer server;

  @override
  State<MonitorPage> createState() => _MonitorPageState();
}

class _MonitorPageState extends State<MonitorPage> with WidgetsBindingObserver {
  InAppWebViewController? _web;
  final FlutterTts _tts = FlutterTts();
  late final HeartRate _hr = HeartRate(
    onMeasurement: (bpm, rr) => _js('window.sdsNativeHr && window.sdsNativeHr($bpm, ${jsonEncode(rr)})'),
    onLost: () => _js('window.sdsNativeHrLost && window.sdsNativeHrLost()'),
  );

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _hr.disconnect();
    _screen.invokeMethod('keepAwake', false);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    // the local server may be closed by the system while the app is in background
    if (state == AppLifecycleState.resumed) widget.server.start();
  }

  void _js(String code) => _web?.evaluateJavascript(source: code);

  // ---------------------------------------------------------------- handlers called from js/native.js
  void _registerHandlers(InAppWebViewController c) {
    c.addJavaScriptHandler(handlerName: 'vibrate', callback: (args) async {
      // web pattern [on, off, on, …] -> Android pattern [wait, on, off, on, …]
      final p = (args.isNotEmpty && args[0] is List) ? (args[0] as List).map((e) => (e as num).toInt()).toList() : <int>[300];
      if (await Vibration.hasVibrator()) {
        p.length == 1 ? Vibration.vibrate(duration: p[0]) : Vibration.vibrate(pattern: [0, ...p]);
      }
      return null;
    });
    c.addJavaScriptHandler(handlerName: 'keepAwake', callback: (args) async {
      await _screen.invokeMethod('keepAwake', args.isNotEmpty && args[0] == true);
      return null;
    });
    c.addJavaScriptHandler(handlerName: 'saveFile', callback: (args) async {
      final name = (args[0] as String).replaceAll(RegExp(r'[^\w.\-]'), '_');
      final text = args[1] as String;
      final type = args.length > 2 ? args[2] as String : 'text/csv';
      final dir = await getTemporaryDirectory();
      final f = File('${dir.path}/$name');
      await f.writeAsString(text, flush: true);
      await SharePlus.instance.share(ShareParams(files: [XFile(f.path, mimeType: type.split(';').first)], subject: name));
      return 'ok';
    });
    c.addJavaScriptHandler(handlerName: 'hrConnect', callback: (args) async {
      if (!mounted) return 'cancel';
      return _hr.connect(context);
    });
    c.addJavaScriptHandler(handlerName: 'hrDisconnect', callback: (args) async {
      await _hr.disconnect();
      return null;
    });
    c.addJavaScriptHandler(handlerName: 'speakStop', callback: (args) async {
      await _tts.stop();
      return null;
    });
    c.addJavaScriptHandler(handlerName: 'speak', callback: (args) async {
      // args: text in the interface language, language code, Russian text (fallback voice)
      final text = args[0] as String, lang = args[1] as String, ru = args.length > 2 ? args[2] as String : text;
      const locales = {'kk': 'kk-KZ', 'ru': 'ru-RU', 'en': 'en-US', 'tr': 'tr-TR'};
      final loc = locales[lang] ?? 'ru-RU';
      final ok = await _tts.isLanguageAvailable(loc) == true;
      await _tts.stop();
      await _tts.setLanguage(ok ? loc : 'ru-RU');
      await _tts.speak(ok ? text : ru);
      return null;
    });
  }

  Future<PermissionResponse> _onPermission(InAppWebViewController c, PermissionRequest r) async {
    // the page asks for the camera after the user pressed "Start monitoring"
    final wantsCamera = r.resources.contains(PermissionResourceType.CAMERA) ||
        r.resources.contains(PermissionResourceType.CAMERA_AND_MICROPHONE);
    // the microphone is asked for only when the user records an own voice message
    final wantsMic = r.resources.contains(PermissionResourceType.MICROPHONE) ||
        r.resources.contains(PermissionResourceType.CAMERA_AND_MICROPHONE);
    final granted = (!wantsCamera || (await Permission.camera.request()).isGranted) &&
        (!wantsMic || (await Permission.microphone.request()).isGranted);
    return PermissionResponse(
      resources: r.resources,
      action: granted ? PermissionResponseAction.GRANT : PermissionResponseAction.DENY,
    );
  }

  Future<GeolocationPermissionShowPromptResponse> _onGeo(InAppWebViewController c, String origin) async {
    final ok = (await Permission.locationWhenInUse.request()).isGranted;
    return GeolocationPermissionShowPromptResponse(origin: origin, allow: ok, retain: ok);
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: InAppWebView(
          initialUrlRequest: URLRequest(url: WebUri('${widget.server.origin}/index.html?app=android')),
          initialSettings: InAppWebViewSettings(
            mediaPlaybackRequiresUserGesture: false,
            allowsInlineMediaPlayback: true,
            geolocationEnabled: true,
            javaScriptEnabled: true,
            domStorageEnabled: true,
            supportZoom: false,
            transparentBackground: true,
            useHybridComposition: true,
          ),
          onWebViewCreated: (c) {
            _web = c;
            _registerHandlers(c);
          },
          onPermissionRequest: _onPermission,
          onGeolocationPermissionsShowPrompt: _onGeo,
          onConsoleMessage: (c, m) => debugPrint('[web] ${m.message}'),
        ),
      ),
    );
  }
}
