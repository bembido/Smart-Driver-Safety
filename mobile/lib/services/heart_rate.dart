import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_blue_plus/flutter_blue_plus.dart';
import 'package:permission_handler/permission_handler.dart';

import '../i18n.dart';

/// Bluetooth heart-rate watch / chest strap (standard Heart Rate Service 0x180D).
///
/// Every measurement is reported as bpm + RR intervals in ms.
class HeartRate {
  static final Guid _service = Guid('180d');
  static final Guid _measurement = Guid('2a37');

  final void Function(int bpm, List<double> rrMs) onMeasurement;
  final void Function() onLost;

  BluetoothDevice? _device;
  StreamSubscription<List<int>>? _valueSub;
  StreamSubscription<BluetoothConnectionState>? _stateSub;

  HeartRate({required this.onMeasurement, required this.onLost});

  /// Returns 'ok', 'cancel' or a short error text for the diagnostics log.
  Future<String> connect(BuildContext context) async {
    final perms = await [
      Permission.bluetoothScan,
      Permission.bluetoothConnect,
      Permission.locationWhenInUse, // needed for BLE scans on Android 11 and older
    ].request();
    if (perms[Permission.bluetoothConnect]?.isPermanentlyDenied == true) {
      return 'bluetooth permission denied';
    }
    if (!await FlutterBluePlus.isSupported) return 'bluetooth not supported';
    if (FlutterBluePlus.adapterStateNow != BluetoothAdapterState.on) {
      try {
        await FlutterBluePlus.turnOn();
      } catch (_) {
        return 'bluetooth is off';
      }
    }

    // scan 6 s for devices that advertise the Heart Rate Service
    final found = <String, ScanResult>{};
    final scanSub = FlutterBluePlus.onScanResults.listen((list) {
      for (final r in list) {
        found[r.device.remoteId.str] = r;
      }
    });
    try {
      await FlutterBluePlus.startScan(withServices: [_service], timeout: const Duration(seconds: 6));
      await FlutterBluePlus.isScanning.where((s) => s == false).first;
    } catch (e) {
      await scanSub.cancel();
      return 'scan failed: $e';
    }
    await scanSub.cancel();
    if (found.isEmpty) return 'no heart-rate device found';

    BluetoothDevice? device;
    if (found.length == 1) {
      device = found.values.first.device;
    } else {
      if (!context.mounted) return 'cancel';
      device = await showDialog<BluetoothDevice>(
        context: context,
        builder: (ctx) => SimpleDialog(
          title: Text(tr('sig_hr')),
          children: [
            for (final r in found.values)
              SimpleDialogOption(
                onPressed: () => Navigator.pop(ctx, r.device),
                child: Text(r.device.platformName.isNotEmpty ? r.device.platformName : r.device.remoteId.str),
              ),
          ],
        ),
      );
      if (device == null) return 'cancel';
    }

    try {
      await disconnect();
      // FlutterBluePlus licence: free for personal, nonprofit and educational use (this school project);
      // a commercial product needs License.commercial (paid).
      await device.connect(license: License.nonprofit, timeout: const Duration(seconds: 15));
      final services = await device.discoverServices();
      final ch = services
          .firstWhere((s) => s.uuid == _service)
          .characteristics
          .firstWhere((c) => c.uuid == _measurement);
      _valueSub = ch.onValueReceived.listen(_parse);
      device.cancelWhenDisconnected(_valueSub!);
      await ch.setNotifyValue(true);
      _stateSub = device.connectionState.listen((s) {
        if (s == BluetoothConnectionState.disconnected && _device != null) {
          _device = null;
          onLost();
        }
      });
      _device = device;
      return 'ok';
    } catch (e) {
      await device.disconnect().catchError((_) {});
      return 'connect failed: $e';
    }
  }

  /// Heart Rate Measurement (Bluetooth SIG 0x2A37): flags, bpm (uint8 or uint16),
  /// optional energy expended (uint16), optional RR intervals (uint16, 1/1024 s).
  void _parse(List<int> v) {
    if (v.length < 2) return;
    final flags = v[0];
    final wide = flags & 0x01 != 0;
    final bpm = wide && v.length >= 3 ? v[1] | (v[2] << 8) : v[1];
    var o = wide ? 3 : 2;
    if (flags & 0x08 != 0) o += 2;
    final rr = <double>[];
    if (flags & 0x10 != 0) {
      for (; o + 1 < v.length; o += 2) {
        rr.add((v[o] | (v[o + 1] << 8)) * 1000 / 1024);
      }
    }
    onMeasurement(bpm, rr);
  }

  Future<void> disconnect() async {
    await _valueSub?.cancel();
    await _stateSub?.cancel();
    _valueSub = null;
    _stateSub = null;
    final d = _device;
    _device = null;
    if (d != null) await d.disconnect().catchError((_) {});
  }
}
