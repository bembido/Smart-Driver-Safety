final _watch = Stopwatch()..start();

/// Monotonic time in milliseconds: the only clock of the analysis (wall time may jump).
double now() => _watch.elapsedMicroseconds / 1000;
