/// Which voice message is spoken first. A higher priority interrupts a lower one.
const voiceMessages = {
  'v_eyes': (prio: 3, every: 4000.0), 'v_phone': (prio: 2, every: 20000.0),
  'v_fatigue': (prio: 1, every: 60000.0), 'v_face': (prio: 1, every: 10000.0),
};
const voiceFor = {'o_microsleep': 'v_eyes', 'o_distance': 'v_eyes', 'a_moderate': 'v_fatigue', 'a_high': 'v_fatigue',
  'o_faceLost': 'v_face', 'o_faceLostLong': 'v_face', 'o_phone': 'v_phone'};

class VoiceQueue {
  VoiceQueue(this.play, this.cut, this.clock);
  final void Function(String key, void Function() done) play;
  final void Function() cut;
  final double Function() clock;
  String? _cur;
  var _wait = <(String, double)>[];
  final _said = <String, double>{};
  int _id = 0;

  void reset() {
    _cur = null;
    _wait = [];
    _said.clear();
    _id++;
  }

  void request(String key, double t) {
    final m = voiceMessages[key]!;
    if (_cur == key || _wait.any((x) => x.$1 == key)) return;
    if (_said[key] != null && t - _said[key]! < m.every) return;
    if (_cur != null && m.prio > voiceMessages[_cur]!.prio) {
      _cur = null;
      _id++;
      cut();
    }
    _wait.add((key, t));
    _wait.sort((a, b) {
      final p = voiceMessages[b.$1]!.prio - voiceMessages[a.$1]!.prio;
      return p != 0 ? p : a.$2.compareTo(b.$2);
    });
    _next(t);
  }

  void _next(double t) {
    if (_cur != null) return;
    _wait.removeWhere((x) => t - x.$2 > 5000);         // a warning that waited longer is no longer true
    if (_wait.isEmpty) return;
    final key = _cur = _wait.removeAt(0).$1, id = ++_id;
    _said[key] = t;
    play(key, () {
      if (id != _id) return;
      _cur = null;
      _next(clock());
    });
  }
}
