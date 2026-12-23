import 'dart:math' as math;
import 'dart:ui' show Offset, Rect;

import 'engine.dart';

class Detected {
  const Detected(this.label, this.score, this.box);
  final String label;
  final double score;
  final Rect box;
}

/// Phone box, unless the same object looks more like a book / notebook / remote.
Detected? pickPhone(List<Detected> objs) {
  double overlap(Rect a, Rect b) {
    final i = a.intersect(b);
    return i.width > 0 && i.height > 0 ? i.width * i.height / math.min(a.width * a.height, b.width * b.height) : 0;
  }
  Detected? best;
  for (final o in objs.where((o) => o.label == 'cell phone')) {
    if (objs.any((q) => q.label != 'cell phone' && q.score > o.score && overlap(o.box, q.box) > 0.5)) continue;
    if (best == null || o.score > best.score) best = o;
  }
  return best;
}

/// none | seen (not in a hand) | hand | ear
String classifyPhone({Rect? phone, required List<List<Offset>> hands, Rect? face, bool phoneRecent = false}) {
  if (face == null) return phone != null ? 'seen' : 'none';
  final cx = face.center.dx;
  bool beside(Offset p) => (p.dx - cx).abs() > face.width * 0.35 && (p.dx - cx).abs() < face.width * 1.2 &&
      p.dy > face.top + face.height * 0.1 && p.dy < face.top + face.height * 1.15;
  if (phone != null) {
    double d(Offset p) {
      final dx = math.max(phone.left - p.dx, math.max(0.0, p.dx - phone.right)), dy = math.max(phone.top - p.dy, math.max(0.0, p.dy - phone.bottom));
      return math.sqrt(dx * dx + dy * dy);
    }
    final near = hands.expand((h) => h).any((p) => d(p) / face.width <= 0.25);
    return !near ? 'seen' : beside(phone.center) ? 'ear' : 'hand';
  }
  // at the ear the hand hides the phone: accepted only if the phone was seen a moment ago
  if (phoneRecent && hands.any((h) => h.where(beside).length > h.length * 0.6)) return 'ear';
  return 'none';
}

class PhoneTracker {
  double? _since, _lastUse, _lastSeen;
  String state = 'none';
  bool use = false;
  void observe(double t, {Rect? phone, required List<List<Offset>> hands, Rect? face}) {
    state = classifyPhone(phone: phone, hands: hands, face: face, phoneRecent: _lastSeen != null && t - _lastSeen! <= 5000);
    if (phone != null) _lastSeen = t;
    if (state == 'hand' || state == 'ear') {
      _since ??= t;
      _lastUse = t;
    } else if (_lastUse == null || t - _lastUse! > 900) {
      _since = null;
    }
    use = _since != null && t - _since! >= 1500;
  }

  /// Looking down / aside for a while is reported separately from the phone.
  static bool attention(EngineState st) => st.face && (st.head == 'down' || st.head == 'turned') && st.headFor >= 2000;
}

const phoneActions = {'holder': (phone: false, attention: false), 'down': (phone: false, attention: true),
  'ear': (phone: true, attention: false), 'notebook': (phone: false, attention: false)};
bool phoneOk(String action, bool phone, bool attention) {
  final a = phoneActions[action]!;
  return phone == a.phone && (!a.attention || attention);
}
