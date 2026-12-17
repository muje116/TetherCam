import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

class BluetoothDeviceInfo {
  final String name;
  final String address;

  BluetoothDeviceInfo({required this.name, required this.address});
}

/// Bluetooth pairing aid backed by the native Android bridge in
/// `BluetoothBridge.kt`.
///
/// TetherCam does not stream video over Bluetooth; the radio is only used to
/// list bonded/nearby devices so the phone can recognise the paired PC and
/// connect over Wi-Fi (mDNS) or USB. The previous `flutter_bluetooth_serial`
/// dependency was abandoned (Gradle 4.x/jcenter) and could not build against
/// the project's Android Gradle Plugin 8.
class BluetoothDiscoveryService {
  static const MethodChannel _method = MethodChannel('tethercam/bluetooth');
  static const EventChannel _events = EventChannel('tethercam/bluetooth_discovery');

  StreamSubscription<dynamic>? _discoverySub;
  StreamController<BluetoothDeviceInfo>? _discoveryController;
  bool _controllerClosed = true;

  Future<bool> get isAvailable async {
    if (!_isAndroid) return false;
    try {
      return await _method.invokeMethod<bool>('isAvailable') ?? false;
    } catch (_) {
      return false;
    }
  }

  Future<bool> get isEnabled async {
    if (!_isAndroid) return false;
    try {
      return await _method.invokeMethod<bool>('isEnabled') ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Shows the system "turn on Bluetooth" prompt (Android 13+ forbids silently
  /// enabling the adapter). Returns true when the adapter ends up enabled.
  Future<bool> requestEnable() async {
    if (!_isAndroid) return false;
    try {
      final ok = await _method.invokeMethod<bool>('requestEnable') ?? false;
      if (ok) return true;
      return await isEnabled;
    } catch (_) {
      return false;
    }
  }

  Future<String?> getLocalName() async {
    if (!_isAndroid) return null;
    try {
      return await _method.invokeMethod<String>('getLocalName');
    } catch (_) {
      return null;
    }
  }

  Future<String?> getLocalAddress() async {
    if (!_isAndroid) return null;
    try {
      return await _method.invokeMethod<String>('getLocalAddress');
    } catch (_) {
      return null;
    }
  }

  Stream<BluetoothDeviceInfo> discover() {
    stopDiscovery();
    if (!_controllerClosed) {
      _safeCloseController();
    }
    _discoveryController = StreamController<BluetoothDeviceInfo>.broadcast();
    _controllerClosed = false;

    if (!_isAndroid) {
      _safeCloseController();
      return _discoveryController!.stream;
    }

    _discoverySub = _events.receiveBroadcastStream().listen(
      (event) {
        if (event is! Map) return;
        if (event['done'] == true) {
          _safeCloseController();
          return;
        }
        final name = event['name']?.toString();
        final address = event['address']?.toString();
        if (name != null && name.isNotEmpty && address != null && address.isNotEmpty) {
          _discoveryController?.add(
            BluetoothDeviceInfo(name: name, address: address),
          );
        }
      },
      onError: (Object error) {
        debugPrint('BT discovery error: $error');
        _discoveryController?.addError(error);
      },
      onDone: _safeCloseController,
    );

    unawaited(
      _method.invokeMethod<bool>('startDiscovery').catchError((Object error) {
        debugPrint('BT start discovery error: $error');
        _discoveryController?.addError(error);
        return false;
      }),
    );

    return _discoveryController!.stream;
  }

  Future<List<BluetoothDeviceInfo>> getBondedDevices() async {
    if (!_isAndroid) return [];
    try {
      final raw = await _method.invokeMethod<List<dynamic>>('getBondedDevices');
      if (raw == null) return [];
      final result = <BluetoothDeviceInfo>[];
      for (final entry in raw) {
        if (entry is! Map) continue;
        final name = entry['name']?.toString();
        final address = entry['address']?.toString();
        if (name != null && name.isNotEmpty && address != null && address.isNotEmpty) {
          result.add(BluetoothDeviceInfo(name: name, address: address));
        }
      }
      return result;
    } catch (_) {
      return [];
    }
  }

  void stopDiscovery() {
    if (!_isAndroid) return;
    _discoverySub?.cancel();
    _discoverySub = null;
    unawaited(
      _method.invokeMethod<bool>('stopDiscovery').catchError((Object _) => false),
    );
    _safeCloseController();
  }

  void dispose() {
    stopDiscovery();
    _safeCloseController();
  }

  void _safeCloseController() {
    if (_controllerClosed) return;
    _controllerClosed = true;
    _discoveryController?.close();
  }

  static bool get _isAndroid {
    if (kIsWeb) return false;
    return defaultTargetPlatform == TargetPlatform.android;
  }
}
