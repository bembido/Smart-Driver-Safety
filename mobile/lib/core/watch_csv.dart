import 'engine.dart';

/// Watch recordings exported as CSV.
typedef HrRow = ({double t, double v});

List<HrRow> parseHrCsv(String text) {
  final lines = text.replaceFirst('\uFEFF', '').split(RegExp(r'\r?\n')).where((l) => l.trim().isNotEmpty).toList();
  if (lines.length < 2) return [];
  var sep = ';';
  for (final s in const ['\t', ',']) {
    if (lines[0].split(s).length > lines[0].split(sep).length) sep = s;
  }
  List<String> cells(String l) => [for (final x in l.split(sep)) x.trim().replaceAll(RegExp(r'^"|"$'), '')];
  final head = [for (final h in cells(lines[0])) h.toLowerCase()];
  final cHr = head.indexWhere(RegExp(r'heart|bpm|\bhr\b|hr_|пульс|жүрек|чсс|nab[ıi]z').hasMatch);
  final cD = head.indexWhere(RegExp(r'^(date|күні|дата|tarih)$').hasMatch);
  var cT = -1;
  for (var i = 0; i < head.length && cT < 0; i++) {
    if (i != cD && RegExp(r'time|уақыт|время|zaman|epoch').hasMatch(head[i])) cT = i;
  }
  if (cHr < 0 || (cT < 0 && cD < 0)) return [];
  final out = <HrRow>[];
  for (final l in lines.skip(1)) {
    final c = cells(l);
    String at(int i) => i >= 0 && i < c.length ? c[i] : '';
    final v = double.tryParse(at(cHr).replaceAll(',', '.'));
    final raw = cD >= 0 && cT >= 0 ? '${at(cD)} ${at(cT)}' : at(cT >= 0 ? cT : cD);
    final t = RegExp(r'^\d{9,10}(\.\d+)?$').hasMatch(raw) ? double.parse(raw) * 1000
        : RegExp(r'^\d{12,13}$').hasMatch(raw) ? double.parse(raw)
        : DateTime.tryParse(raw)?.millisecondsSinceEpoch.toDouble();
    if (t != null && v != null && v > 30 && v < 220) out.add((t: t, v: v));
  }
  return out..sort((a, b) => a.t.compareTo(b.t));
}

/// Median of the first 5 minutes against the last minute.
({double base, double last, double change})? compareHr(List<HrRow> rows) {
  if (rows.isEmpty || rows.last.t - rows.first.t < 360000) return null;
  final base = median([for (final r in rows) if (r.t - rows.first.t <= 300000) r.v]);
  final last = median([for (final r in rows) if (rows.last.t - r.t <= 60000) r.v]);
  return (base: base, last: last, change: (last - base) / base);
}

/// Nearest watch value (max 10 s away) for every camera sample.
List<double?> alignHr(List<HrRow> rows, double start, List<double> seconds) {
  var i = 0;
  return [
    for (final s in seconds)
      () {
        final t = start + s * 1000;
        while (i + 1 < rows.length && (rows[i + 1].t - t).abs() <= (rows[i].t - t).abs()) {
          i++;
        }
        return rows.isNotEmpty && (rows[i].t - t).abs() <= 10000 ? rows[i].v : null;
      }()
  ];
}
