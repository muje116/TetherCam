import 'package:flutter_test/flutter_test.dart';
import 'package:tethercam_mobile/services/signaling_client.dart';

void main() {
  group('SignalingClient.parseIceServers', () {
    test('normalises string and list urls with credentials', () {
      final parsed = SignalingClient.parseIceServers([
        {
          'urls': ['stun:stun.l.google.com:19302'],
        },
        {
          'urls': ['turn:turn.example.org:3478', 'turns:turn.example.org:5349'],
          'username': '1700003600:phone',
          'credential': 'abc123',
        },
      ]);
      expect(parsed, hasLength(2));
      expect(parsed[0], {
        'urls': ['stun:stun.l.google.com:19302'],
      });
      expect(parsed[1]['urls'], [
        'turn:turn.example.org:3478',
        'turns:turn.example.org:5349',
      ]);
      expect(parsed[1]['username'], '1700003600:phone');
      expect(parsed[1]['credential'], 'abc123');
    });

    test('accepts a single-string urls field', () {
      final parsed = SignalingClient.parseIceServers([
        {'urls': 'stun:stun.example.org', 'username': 42, 'credential': null},
      ]);
      expect(parsed, hasLength(1));
      expect(parsed[0]['urls'], ['stun:stun.example.org']);
      expect(parsed[0].containsKey('username'), isFalse);
      expect(parsed[0].containsKey('credential'), isFalse);
    });

    test('drops malformed and empty entries', () {
      final parsed = SignalingClient.parseIceServers([
        null,
        'nope',
        {'urls': []},
        {'urls': ['']},
        {
          'urls': ['stun:ok.example.org'],
        },
      ]);
      expect(parsed, hasLength(1));
      expect(parsed[0]['urls'], ['stun:ok.example.org']);
    });
  });
}
