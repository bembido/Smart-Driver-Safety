import 'package:flutter/material.dart';

import '../core/engine.dart';
import '../i18n.dart';

/// Night theme: one loud element (status + risk), everything around it stays dark and quiet.
abstract final class C {
  static const bg = Color(0xFF0F1113), well = Color(0xFF0A0B0D), panel = Color(0xFF17191C), panel2 = Color(0xFF212429), line = Color(0xFF2B2F34);
  static const ink = Color(0xFFECEEF0), mute = Color(0xFF9BA1A8), acc = Color(0xFF4FD1C5), accInk = Color(0xFF062C29);
  static const ok = Color(0xFF3FCF73), warn = Color(0xFFF7B733), bad = Color(0xFFFF5A5F), badInk = Color(0xFFFF9EA1);
  static Color of(Level? l) => switch (l) { Level.green => ok, Level.yellow => warn, Level.red => bad, null => mute };
}

ThemeData theme() {
  final border = OutlineInputBorder(borderRadius: BorderRadius.circular(10), borderSide: const BorderSide(color: C.line));
  final shape = RoundedRectangleBorder(borderRadius: BorderRadius.circular(12));
  return ThemeData(
    brightness: Brightness.dark,
    scaffoldBackgroundColor: C.bg,
    colorScheme: const ColorScheme.dark(primary: C.acc, onPrimary: C.accInk, secondary: C.acc, surface: C.panel, onSurface: C.ink, error: C.bad),
    textTheme: const TextTheme(bodyMedium: TextStyle(fontSize: 15, height: 1.4, color: C.ink)),
    filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(minimumSize: const Size(64, 48), shape: shape, textStyle: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600))),
    outlinedButtonTheme: OutlinedButtonThemeData(style: OutlinedButton.styleFrom(minimumSize: const Size(48, 44), shape: shape, backgroundColor: C.panel2, foregroundColor: C.ink,
        disabledForegroundColor: C.mute, side: const BorderSide(color: C.line), textStyle: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600))),
    inputDecorationTheme: InputDecorationTheme(filled: true, fillColor: C.well, isDense: true, border: border, enabledBorder: border, hintStyle: const TextStyle(color: C.mute)),
    navigationBarTheme: NavigationBarThemeData(backgroundColor: C.panel, indicatorColor: const Color(0x244FD1C5), height: 68,
        iconTheme: WidgetStateProperty.resolveWith((s) => IconThemeData(color: s.contains(WidgetState.selected) ? C.acc : C.mute)),
        labelTextStyle: WidgetStateProperty.resolveWith((s) => TextStyle(fontSize: 11, overflow: TextOverflow.ellipsis, color: s.contains(WidgetState.selected) ? C.acc : C.mute))),
    dividerColor: Colors.transparent,
  );
}

const mute = TextStyle(color: C.mute, fontSize: 13);

class Panel extends StatelessWidget {
  const Panel({super.key, this.title, required this.children});
  final String? title;
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Material(
          color: C.panel,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: const BorderSide(color: C.line)),
          child: Container(
            width: double.infinity,
            padding: const EdgeInsets.all(16),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              if (title != null) Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(title!, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600))),
              ...children,
            ]),
          ),
        ),
      );
}

/// A panel that opens on tap.
class Fold extends StatelessWidget {
  Fold({required this.title, required this.children}) : super(key: ValueKey(title));
  static final _open = <String>{};                     // stays open after switching tabs
  final String title;
  final List<Widget> children;
  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.only(bottom: 12),
        child: Material(
          color: C.panel,
          clipBehavior: Clip.antiAlias,
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16), side: const BorderSide(color: C.line)),
          child: ExpansionTile(
            title: Text(title, style: const TextStyle(fontSize: 17, fontWeight: FontWeight.w600)),
            iconColor: C.mute,
            initiallyExpanded: _open.contains(title),
            onExpansionChanged: (v) => v ? _open.add(title) : _open.remove(title),
            collapsedIconColor: C.mute,
            childrenPadding: const EdgeInsets.fromLTRB(16, 0, 16, 16),
            expandedCrossAxisAlignment: CrossAxisAlignment.start,
            children: children,
          ),
        ),
      );
}

Widget note(String text) => Padding(padding: const EdgeInsets.only(top: 8), child: Text(text, style: mute));
Widget para(String text) => Padding(padding: const EdgeInsets.only(bottom: 12), child: Text(text));
Widget sub(String text) => Padding(padding: const EdgeInsets.only(top: 16, bottom: 8), child: Text(text, style: const TextStyle(color: C.mute, fontSize: 14, fontWeight: FontWeight.w600)));
Widget buttons(List<Widget> children) => Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Wrap(spacing: 8, runSpacing: 8, crossAxisAlignment: WrapCrossAlignment.center, children: children));
Widget btn(String text, VoidCallback? on, {IconData? icon, bool danger = false}) {
  final style = danger ? OutlinedButton.styleFrom(foregroundColor: C.badInk) : null;
  return icon == null ? OutlinedButton(onPressed: on, style: style, child: Text(text)) : OutlinedButton.icon(onPressed: on, style: style, icon: Icon(icon, size: 18), label: Text(text));
}

Widget dot(Level l) => Container(width: 9, height: 9, margin: const EdgeInsets.only(right: 6), decoration: BoxDecoration(color: C.of(l), shape: BoxShape.circle));

/// Table that scrolls sideways when it is wider than the screen. A cell is a widget or a text.
class Grid extends StatelessWidget {
  const Grid(this.head, this.rows, {super.key, this.empty});
  final List<String> head;
  final List<List<Object?>> rows;
  final String? empty;
  @override
  Widget build(BuildContext context) {
    if (rows.isEmpty) return Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(empty ?? tr('x_none'), style: mute));
    Widget cell(Object? v, TextStyle style) => Padding(
        padding: const EdgeInsets.fromLTRB(0, 9, 16, 9), child: v is Widget ? v : ConstrainedBox(constraints: const BoxConstraints(maxWidth: 260), child: Text('${v ?? '–'}', style: style)));
    return LayoutBuilder(builder: (context, box) => SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: ConstrainedBox(
            constraints: BoxConstraints(minWidth: box.maxWidth),
            child: Table(
              defaultColumnWidth: const IntrinsicColumnWidth(flex: 1),
              defaultVerticalAlignment: TableCellVerticalAlignment.middle,
              children: [
                if (head.isNotEmpty) TableRow(children: [for (final h in head) cell(h, mute)]),
                for (final r in rows)
                  TableRow(decoration: const BoxDecoration(border: Border(top: BorderSide(color: C.line))), children: [for (final c in r) cell(c, const TextStyle(fontSize: 14))]),
              ],
            ),
          ),
        ));
  }
}

/// Label above a control, two in a row when there is room.
class Fields extends StatelessWidget {
  const Fields(this.children, {super.key});
  final List<(String, Widget)> children;
  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, box) {
        final w = box.maxWidth >= 420 ? (box.maxWidth - 12) / 2 : box.maxWidth;
        return Wrap(spacing: 12, runSpacing: 12, children: [
          for (final (label, child) in children)
            SizedBox(width: w, child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [Text(label, style: mute), const SizedBox(height: 4), child])),
        ]);
      });
}

class Input extends StatefulWidget {
  const Input({super.key, this.value = '', this.hint = '', this.number = false, this.max = 40, this.enabled = true, required this.onChanged});
  final String value, hint;
  final bool number, enabled;
  final int max;
  final ValueChanged<String> onChanged;
  @override
  State<Input> createState() => _InputState();
}

class _InputState extends State<Input> {
  late final c = TextEditingController(text: widget.value);
  @override
  void dispose() {
    c.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => TextField(
        controller: c,
        enabled: widget.enabled,
        maxLength: widget.max,
        keyboardType: widget.number ? const TextInputType.numberWithOptions(decimal: true) : TextInputType.text,
        autocorrect: false,
        onTapOutside: (_) => FocusManager.instance.primaryFocus?.unfocus(),
        decoration: InputDecoration(hintText: widget.hint, counterText: ''),
        onChanged: widget.onChanged,
      );
}

double? parseNum(String s) => double.tryParse(s.trim().replaceAll(',', '.'));

class Select extends StatelessWidget {
  const Select({super.key, required this.value, required this.items, required this.onChanged});
  final String value;
  final Map<String, String> items;
  final ValueChanged<String>? onChanged;
  @override
  Widget build(BuildContext context) => DropdownButtonFormField<String>(
        initialValue: value,
        isExpanded: true,
        dropdownColor: C.panel2,
        items: [for (final e in items.entries) DropdownMenuItem(value: e.key, child: Text(e.value, overflow: TextOverflow.ellipsis))],
        onChanged: onChanged == null ? null : (v) => onChanged!(v!),
      );
}

Widget toggle(String text, bool value, ValueChanged<bool> on) => SwitchListTile(
    value: value, onChanged: on, contentPadding: EdgeInsets.zero, dense: true, title: Text(text, style: const TextStyle(fontSize: 15)));

class Bar extends StatelessWidget {
  const Bar(this.value, this.color, {super.key, this.height = 8, this.marks = false});
  final double value, height;
  final Color color;
  final bool marks;
  @override
  Widget build(BuildContext context) => ClipRRect(
        borderRadius: BorderRadius.circular(height / 2),
        child: SizedBox(
          height: height,
          width: double.infinity,
          child: Stack(children: [
            const Positioned.fill(child: ColoredBox(color: C.well)),
            FractionallySizedBox(widthFactor: clamp(value), heightFactor: 1, child: ColoredBox(color: color)),
            if (marks)
              for (final x in const [0.305, 0.605])
                Align(alignment: Alignment(x * 2 - 1, 0), child: Container(width: 2, color: C.mute.withValues(alpha: 0.6))),
          ]),
        ),
      );
}

/// Small label with a big value.
Widget stat(String label, String value, {Widget? lead, String? foot}) => Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(label, style: mute),
      Row(mainAxisSize: MainAxisSize.min, children: [?lead, Text(value, style: const TextStyle(fontSize: 20, fontWeight: FontWeight.w600))]),
      if (foot != null) Text(foot, style: mute),
    ]);

Widget stats(List<Widget> children, {double width = 130}) => LayoutBuilder(builder: (context, box) {
      final n = (box.maxWidth / width).floor().clamp(1, children.length);
      return Wrap(runSpacing: 12, children: [for (final c in children) SizedBox(width: box.maxWidth / n, child: c)]);
    });

// ---------------------------------------------------------------- dialogs
Future<bool> ask(BuildContext context, String text) async =>
    await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(content: Text(text), actions: [
              TextButton(onPressed: () => Navigator.pop(c, false), child: Text(tr('cancel'))),
              TextButton(onPressed: () => Navigator.pop(c, true), child: Text(tr('ok'))),
            ])) ??
    false;
Future<void> tell(BuildContext context, String text) =>
    showDialog<void>(context: context, builder: (c) => AlertDialog(content: Text(text), actions: [TextButton(onPressed: () => Navigator.pop(c), child: Text(tr('ok')))]));

// ---------------------------------------------------------------- formats
String _two(int v) => '$v'.padLeft(2, '0');
String fmtDur(num ms) {
  final s = (ms / 1000).round(), h = s ~/ 3600, m = s % 3600 ~/ 60;
  return h > 0 ? '$h:${_two(m)}:${_two(s % 60)}' : '$m:${_two(s % 60)}';
}

String fmtDay(int ms) {
  final d = DateTime.fromMillisecondsSinceEpoch(ms);
  return '${_two(d.day)}.${_two(d.month)}.${d.year}';
}

String fmtTime(int ms, {bool seconds = true}) {
  final d = DateTime.fromMillisecondsSinceEpoch(ms);
  return '${_two(d.hour)}:${_two(d.minute)}${seconds ? ':${_two(d.second)}' : ''}';
}

String fmtDate(int ms) => '${fmtDay(ms)} ${fmtTime(ms, seconds: false)}';
String fix(num? v, [int k = 1]) => v == null ? '–' : v.toStringAsFixed(k);
String pct(num? v) => v == null ? '–' : '${(v * 100).toStringAsFixed(1)}%';
String secs(num? ms) => ms == null ? '–' : '${(ms / 1000).toStringAsFixed(2)} ${tr('sec')}';
String iso(int ms) => DateTime.fromMillisecondsSinceEpoch(ms).toUtc().toIso8601String();
