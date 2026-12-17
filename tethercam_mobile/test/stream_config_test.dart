import 'package:flutter_test/flutter_test.dart';
import 'package:tethercam_mobile/services/webrtc_service.dart';

void main() {
  group('StreamConfig', () {
    test('converts kbps to bps correctly', () {
      expect(const StreamConfig(bitrate: 8000).bitrateBps, 8000000);
      expect(const StreamConfig(bitrate: 1000).bitrateBps, 1000000);
    });

    test('labels resolutions', () {
      expect(const StreamConfig(width: 640, height: 480).resolutionLabel, '480p');
      expect(const StreamConfig(width: 1280, height: 720).resolutionLabel, '720p');
      expect(const StreamConfig(width: 1920, height: 1080).resolutionLabel, '1080p');
      expect(const StreamConfig(width: 3840, height: 2160).resolutionLabel, '4K');
    });

    test('copyWith preserves unspecified fields', () {
      const base = StreamConfig(width: 1280, height: 720, fps: 30, bitrate: 4000);
      final updated = base.copyWith(fps: 60);
      expect(updated.width, 1280);
      expect(updated.height, 720);
      expect(updated.bitrate, 4000);
      expect(updated.fps, 60);
    });
  });

  group('StreamStats', () {
    test('serializes to the signaling payload format', () {
      const stats = StreamStats(
        fps: 29.94,
        bitrateBps: 4200000,
        jitterMs: 12.34,
        packetLossPercent: 0.42,
        resolution: '1920x1080',
        codec: 'video/H264',
      );
      final json = stats.toJson('device-1');
      expect(json['type'], 'stream-stats');
      expect(json['deviceId'], 'device-1');
      expect(json['fps'], 29.9);
      expect(json['bitrate'], 4200000);
      expect(json['jitterMs'], 12.3);
      expect(json['packetLoss'], 0.4);
      expect(json['resolution'], '1920x1080');
      expect(json['codec'], 'video/H264');
    });

    test('omits null fields', () {
      expect(const StreamStats().toJson(null), {'type': 'stream-stats'});
    });
  });
}
