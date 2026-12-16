import 'dart:convert';
import 'dart:io';
import 'package:flutter/foundation.dart';

typedef InviteCallback = void Function(String desktopUrl, String? token);

/// Lightweight HTTP server so the desktop can invite this phone to connect.
///
/// Only GET /api/info and GET /api/invite are served. Invites are accepted
/// only from private network addresses, and the optional `token` query
/// parameter is forwarded to the streaming page so it can pair.
class InviteServer {
  static const int invitePort = 4748;

  HttpServer? _server;
  InviteCallback? onInvite;

  Future<void> start() async {
    if (_server != null) return;
    try {
      _server = await HttpServer.bind(
        InternetAddress.anyIPv4,
        invitePort,
        shared: true,
      );
      debugPrint('[InviteServer] Listening on :$invitePort');
      _server!.listen(_handleRequest);
    } catch (e) {
      debugPrint('[InviteServer] Failed to start: $e');
    }
  }

  Future<void> stop() async {
    await _server?.close(force: true);
    _server = null;
  }

  bool _isPrivateRemote(InternetAddress? remote) {
    if (remote == null) return false;
    if (remote.isLoopback) return true;
    if (remote.type != InternetAddressType.IPv4) return true;
    final parts = remote.address.split('.').map(int.tryParse).toList();
    if (parts.length != 4 || parts.any((p) => p == null)) return false;
    final a = parts[0]!;
    final b = parts[1]!;
    if (a == 10) return true;
    if (a == 192 && b == 168) return true;
    if (a == 172 && b >= 16 && b <= 31) return true;
    if (a == 169 && b == 254) return true;
    return false;
  }

  Future<void> _handleRequest(HttpRequest request) async {
    final path = request.uri.path;
    try {
      request.response.headers.add('Access-Control-Allow-Origin', '*');

      if (!_isPrivateRemote(request.connectionInfo?.remoteAddress)) {
        request.response.statusCode = HttpStatus.forbidden;
        request.response.write(jsonEncode({'error': 'Forbidden'}));
        await request.response.close();
        return;
      }

      if (request.method == 'OPTIONS') {
        request.response
          ..statusCode = HttpStatus.noContent
          ..headers.add('Access-Control-Allow-Methods', 'GET, OPTIONS')
          ..headers.add('Access-Control-Allow-Headers', 'Content-Type');
        await request.response.close();
        return;
      }

      request.response.headers.contentType = ContentType.json;

      if (path == '/api/info' && request.method == 'GET') {
        request.response.write(
          jsonEncode({
            'app': 'TetherCam Mobile',
            'role': 'mobile',
            'invitePort': invitePort,
            'protocolVersion': 2,
          }),
        );
      } else if (path == '/api/invite' && request.method == 'GET') {
        final url = request.uri.queryParameters['url'];
        final token = request.uri.queryParameters['token'];
        if (url == null || url.isEmpty) {
          request.response.statusCode = HttpStatus.badRequest;
          request.response.write(
            jsonEncode({'error': 'Missing url parameter'}),
          );
        } else {
          debugPrint('[InviteServer] Invite received: $url');
          onInvite?.call(url, token);
          request.response.write(
            jsonEncode({'status': 'ok', 'message': 'Connecting to desktop'}),
          );
        }
      } else {
        request.response.statusCode = HttpStatus.notFound;
        request.response.write(jsonEncode({'error': 'Not found'}));
      }
    } catch (e) {
      request.response.statusCode = HttpStatus.internalServerError;
      request.response.write(jsonEncode({'error': e.toString()}));
    }
    await request.response.close();
  }
}
