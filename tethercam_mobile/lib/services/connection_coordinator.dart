import 'dart:async';
import 'package:device_info_plus/device_info_plus.dart';
import 'package:flutter/foundation.dart';
import 'dart:io';
import 'bluetooth_discovery_service.dart';
import 'invite_server.dart';
import 'mobile_advertiser.dart';

typedef DesktopInviteHandler = void Function(String rawEndpoint, String? token);

/// Keeps invite HTTP + mDNS advertisement running while the app is open.
class ConnectionCoordinator {
  final InviteServer _inviteServer = InviteServer();
  final MobileAdvertiser _advertiser = MobileAdvertiser();
  final BluetoothDiscoveryService _bluetooth = BluetoothDiscoveryService();
  DesktopInviteHandler? onDesktopInvite;
  Timer? _refreshTimer;

  Future<void> start() async {
    _inviteServer.onInvite = (url, token) {
      onDesktopInvite?.call(url, token);
    };
    await _inviteServer.start();
    await _refreshAdvertisement();
    // Re-announce periodically so desktops joining later still find us.
    _refreshTimer?.cancel();
    _refreshTimer = Timer.periodic(const Duration(seconds: 30), (_) {
      _refreshAdvertisement();
    });
  }

  Future<void> _refreshAdvertisement() async {
    final ip = await _resolveIp();
    if (ip == null) {
      debugPrint(
        '[ConnectionCoordinator] No LAN IP — mDNS advertisement skipped',
      );
      return;
    }

    final name = await _resolveDeviceName();
    final btAddress = await _resolveBluetoothAddress();

    await _advertiser.stop();
    await _advertiser.start(
      deviceName: name,
      ipAddress: ip,
      bluetoothAddress: btAddress,
    );
  }

  Future<String?> _resolveIp() async {
    try {
      final interfaces = await NetworkInterface.list();
      for (final iface in interfaces) {
        final lower = iface.name.toLowerCase();
        if (lower.contains('wlan') ||
            lower.contains('wifi') ||
            lower.contains('eth')) {
          for (final addr in iface.addresses) {
            if (addr.type == InternetAddressType.IPv4 &&
                !addr.isLoopback &&
                !addr.address.startsWith('169.254.')) {
              return addr.address;
            }
          }
        }
      }
      for (final iface in interfaces) {
        for (final addr in iface.addresses) {
          if (addr.type == InternetAddressType.IPv4 &&
              !addr.isLoopback &&
              !addr.address.startsWith('169.254.')) {
            return addr.address;
          }
        }
      }
    } catch (_) {}
    return null;
  }

  Future<String> _resolveDeviceName() async {
    final info = DeviceInfoPlugin();
    if (Platform.isAndroid) {
      final android = await info.androidInfo;
      return android.model;
    }
    if (Platform.isIOS) {
      final ios = await info.iosInfo;
      return ios.name;
    }
    return 'TetherCam Phone';
  }

  Future<String?> _resolveBluetoothAddress() async {
    if (!Platform.isAndroid) return null;
    try {
      return await _bluetooth.getLocalAddress();
    } catch (_) {
      return null;
    }
  }

  Future<void> stop() async {
    _refreshTimer?.cancel();
    _refreshTimer = null;
    await _advertiser.stop();
    await _inviteServer.stop();
  }
}
