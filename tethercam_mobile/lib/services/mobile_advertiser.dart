import 'package:bonsoir/bonsoir.dart';
import 'package:flutter/foundation.dart';
import 'invite_server.dart';

/// Advertises this phone on the LAN so the desktop can discover and invite it.
///
/// The service type must match the desktop listener exactly:
/// `_TetherCam._tcp` (case-sensitive).
class MobileAdvertiser {
  static const String serviceType = '_TetherCam._tcp';

  BonsoirBroadcast? _broadcast;
  bool _running = false;

  Future<void> start({
    required String deviceName,
    required String ipAddress,
    String? bluetoothAddress,
  }) async {
    if (_running) return;

    try {
      final service = BonsoirService(
        name: deviceName,
        type: serviceType,
        port: InviteServer.invitePort,
        attributes: {
          'role': 'mobile',
          'ip': ipAddress,
          'app': 'TetherCam',
          if (bluetoothAddress != null && bluetoothAddress.isNotEmpty)
            'bt': bluetoothAddress,
        },
      );

      _broadcast = BonsoirBroadcast(service: service);
      await _broadcast!.start();
      _running = true;
      debugPrint('[MobileAdvertiser] Broadcasting $deviceName at $ipAddress');
    } catch (e) {
      debugPrint('[MobileAdvertiser] Failed: $e');
      _broadcast = null;
      _running = false;
    }
  }

  Future<void> stop() async {
    if (!_running) return;
    try {
      await _broadcast?.stop();
    } catch (_) {}
    _broadcast = null;
    _running = false;
  }
}
