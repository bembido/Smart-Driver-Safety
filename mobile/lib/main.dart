import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'core/engine.dart';
import 'experiments.dart';
import 'i18n.dart';
import 'monitor.dart';
import 'ui/dashboard.dart';
import 'ui/lab_screen.dart';
import 'ui/monitor_screen.dart';
import 'ui/testing.dart';
import 'ui/widgets.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(App(await Monitor.create()));
}

class App extends StatelessWidget {
  const App(this.m, {super.key});
  final Monitor m;
  @override
  Widget build(BuildContext context) => MaterialApp(title: 'Smart Driver Safety', debugShowCheckedModeBanner: false, theme: theme(), home: Home(m));
}

class Home extends StatefulWidget {
  const Home(this.m, {super.key});
  final Monitor m;
  @override
  State<Home> createState() => _HomeState();
}

class _HomeState extends State<Home> {
  Monitor get m => widget.m;
  late final lab = Experiments(m);
  int tab = 0;

  @override
  void initState() {
    super.initState();
    m.testsDone.addListener(_testDone);
  }

  @override
  void dispose() {
    m.testsDone.removeListener(_testDone);
    super.dispose();
  }

  void _testDone() {
    setState(() => tab = 2);
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(tr('t_done'))));
  }

  void go(int i) => setState(() => tab = i);

  @override
  Widget build(BuildContext context) => PopScope(
        canPop: false,
        onPopInvokedWithResult: (popped, _) {
          if (popped) return;
          if (tab != 0) {
            go(0);
          } else if (m.phase == Phase.idle) {          // Back never closes the app during a drive
            SystemNavigator.pop();
          }
        },
        child: Scaffold(
          appBar: AppBar(
            backgroundColor: C.bg,
            surfaceTintColor: Colors.transparent,
            titleSpacing: 16,
            title: Row(children: [
              const Icon(Icons.remove_red_eye_outlined, color: C.acc),
              const SizedBox(width: 10),
              Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(tr('app'), style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w700), overflow: TextOverflow.ellipsis),
                Text(tr('tagline'), style: const TextStyle(fontSize: 12, color: C.mute), overflow: TextOverflow.ellipsis),
              ])),
            ]),
            actions: [
              PopupMenuButton<String>(
                key: const Key('lang'),
                tooltip: langNames[lang],
                color: C.panel2,
                onSelected: (l) {
                  setState(() => lang = l);
                  m.store.set('lang', l);
                },
                itemBuilder: (_) => [for (final l in langs) CheckedPopupMenuItem(value: l, checked: l == lang, child: Text(langNames[l]!))],
                child: Padding(padding: const EdgeInsets.all(14), child: Row(children: [const Icon(Icons.language, size: 20, color: C.mute), const SizedBox(width: 4), Text(lang.toUpperCase())])),
              ),
            ],
          ),
          body: Stack(children: [
            SafeArea(
              top: false,
              child: KeyedSubtree(
                key: ValueKey((tab, lang)),
                child: switch (tab) {
                  0 => MonitorScreen(m, lab),
                  1 => Dashboard(m, lab, () => go(2)),
                  2 => Testing(m, () => go(0)),
                  3 => LabScreen(m, lab),
                  _ => const About(),
                },
              ),
            ),
            // red frame on every tab during a red alert
            Positioned.fill(child: IgnorePointer(child: ListenableBuilder(listenable: m, builder: (context, _) =>
                m.running && m.state?.level == Level.red ? DecoratedBox(decoration: BoxDecoration(border: Border.all(color: C.bad, width: 8))) : const SizedBox.shrink()))),
          ]),
          bottomNavigationBar: NavigationBar(selectedIndex: tab, onDestinationSelected: go, destinations: [
            for (final (icon, key) in const [(Icons.videocam_outlined, 'tabMon'), (Icons.bar_chart, 'tabDash'), (Icons.fact_check_outlined, 'tabTest'), (Icons.science_outlined, 'tabLab'), (Icons.info_outline, 'tabAbout')])
              NavigationDestination(icon: Icon(icon), label: tr(key)),
          ]),
        ),
      );
}

class About extends StatelessWidget {
  const About({super.key});
  @override
  Widget build(BuildContext context) => ListView(padding: const EdgeInsets.fromLTRB(16, 12, 16, 24), children: [
        Panel(title: tr('ab_title'), children: [
          para(tr('ab_1')),
          para(tr('ab_2')),
          for (final (l, range) in const [(Level.green, '0–30'), (Level.yellow, '31–60'), (Level.red, '61–100')])
            Padding(padding: const EdgeInsets.only(bottom: 8), child: Row(children: [dot(l), Expanded(child: Text(tr('lv_${l.name}'))), Text(range, style: mute)])),
          const SizedBox(height: 8),
          for (final k in const ['ab_3', 'ab_new', 'ab_offline', 'ab_4']) para(tr(k)),
          note('${tr('ab_motto')} · v$appVersion'),
        ]),
      ]);
}
