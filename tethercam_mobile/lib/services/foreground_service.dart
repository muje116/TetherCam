import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

/// Keeps the app alive in the background while streaming (Android foreground
/// service). On iOS, background audio mode keeps the capture session running.
class ForegroundService {
  static const MethodChannel _channel = MethodChannel(
    'tethercam/foreground',
  );

  static bool _running = false;

  static Future<void> start() async {
    if (!Platform.isAndroid || _running) return;
    try {
      await _channel.invokeMethod<bool>('start');
      _running = true;
    } catch (error) {
      debugPrint('[ForegroundService] start failed: $error');
    }
  }

  static Future<void> stop() async {
    if (!Platform.isAndroid || !_running) return;
    try {
      await _channel.invokeMethod<bool>('stop');
    } catch (error) {
      debugPrint('[ForegroundService] stop failed: $error');
    }
    _running = false;
  }
}
