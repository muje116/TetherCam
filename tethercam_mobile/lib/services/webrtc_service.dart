import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:flutter_webrtc/flutter_webrtc.dart';
import 'signaling_client.dart';

enum VideoCodec { h264, h265 }

class StreamConfig {
  final int width;
  final int height;
  final int fps;
  /// Target video bitrate in kilobits per second (kbps).
  final int bitrate;
  final VideoCodec codec;

  const StreamConfig({
    this.width = 1920,
    this.height = 1080,
    this.fps = 30,
    this.bitrate = 8000,
    this.codec = VideoCodec.h264,
  });

  /// Encoder cap in bits per second (WebRTC RTP parameters use bps).
  int get bitrateBps => bitrate * 1000;

  String get resolutionLabel {
    if (width >= 3840) return '4K';
    if (width >= 1920) return '1080p';
    if (width >= 1280) return '720p';
    return '480p';
  }

  StreamConfig copyWith({
    int? width,
    int? height,
    int? fps,
    int? bitrate,
    VideoCodec? codec,
  }) {
    return StreamConfig(
      width: width ?? this.width,
      height: height ?? this.height,
      fps: fps ?? this.fps,
      bitrate: bitrate ?? this.bitrate,
      codec: codec ?? this.codec,
    );
  }
}

class StreamStats {
  final double? fps;
  final int? bitrateBps;
  final double? jitterMs;
  final double? packetLossPercent;
  final String? resolution;
  final String? codec;

  const StreamStats({
    this.fps,
    this.bitrateBps,
    this.jitterMs,
    this.packetLossPercent,
    this.resolution,
    this.codec,
  });

  Map<String, dynamic> toJson(String? deviceId) => {
    'type': 'stream-stats',
    if (deviceId != null) 'deviceId': deviceId,
    if (fps != null) 'fps': double.parse(fps!.toStringAsFixed(1)),
    if (bitrateBps != null) 'bitrate': bitrateBps,
    if (jitterMs != null) 'jitterMs': double.parse(jitterMs!.toStringAsFixed(1)),
    if (packetLossPercent != null)
      'packetLoss': double.parse(packetLossPercent!.toStringAsFixed(1)),
    if (resolution != null) 'resolution': resolution,
    if (codec != null) 'codec': codec,
  };
}

class WebRTCService {
  RTCPeerConnection? _peerConnection;
  MediaStream? _localStream;
  final SignalingClient _signalingClient;
  StreamConfig _config = const StreamConfig();
  ValueChanged<MediaStream?>? onLocalStream;
  ValueChanged<StreamStats>? onStats;
  ValueChanged<String>? onConnectionStateChanged;
  bool _torchEnabled = false;
  bool _videoMuted = false;
  bool _audioMuted = false;
  Timer? _statsTimer;

  final List<RTCIceCandidate> _pendingIceCandidates = [];
  bool _isRemoteDescriptionSet = false;

  StreamConfig get config => _config;
  bool get torchEnabled => _torchEnabled;
  MediaStream? get localStream => _localStream;
  RTCPeerConnection? get peerConnection => _peerConnection;

  WebRTCService(this._signalingClient);

  /// Update the target quality. If a stream is running this hot-applies the
  /// new bitrate/framerate to the encoder without renegotiating the session.
  Future<void> updateConfig(StreamConfig config) async {
    final previous = _config;
    _config = config;
    if (_peerConnection == null) return;
    if (previous.fps == config.fps &&
        previous.bitrate == config.bitrate &&
        previous.width == config.width &&
        previous.height == config.height) {
      return;
    }
    await applyEncodingParameters();
  }

  /// ICE servers supplied by the desktop (STUN + optional TURN), with a
  /// public STUN fallback when the server did not advertise any.
  Map<String, dynamic> get _iceConfiguration {
    final fromServer = _signalingClient.iceServers;
    if (fromServer.isNotEmpty) {
      return {'iceServers': fromServer};
    }
    return {
      'iceServers': [
        {'urls': ['stun:stun.l.google.com:19302']},
      ],
    };
  }

  Map<String, dynamic> get _configConstraints => {
    'mandatory': {'OfferToReceiveAudio': false, 'OfferToReceiveVideo': false},
    'optional': [],
  };

  Future<void> startStreaming({bool useFrontCamera = false}) async {
    await stop();

    _isRemoteDescriptionSet = false;
    _pendingIceCandidates.clear();
    _videoMuted = false;
    _audioMuted = false;

    debugPrint('[PHASE] WEBRTC START');
    _peerConnection = await createPeerConnection(
      _iceConfiguration,
      _configConstraints,
    );

    final Map<String, dynamic> mediaConstraints = {
      'audio': true,
      'video': {
        'mandatory': {
          'minWidth': _config.width,
          'minHeight': _config.height,
          'maxWidth': _config.width,
          'maxHeight': _config.height,
          'minFrameRate': _config.fps,
          'maxFrameRate': _config.fps,
        },
        'facingMode': useFrontCamera ? 'user' : 'environment',
        'optional': [],
      },
    };

    _localStream = await navigator.mediaDevices.getUserMedia(mediaConstraints);
    onLocalStream?.call(_localStream);

    for (final track in _localStream!.getTracks()) {
      await _peerConnection!.addTrack(track, _localStream!);
    }

    await applyEncodingParameters();

    _peerConnection!.onIceCandidate = (candidate) {
      if (candidate.candidate == null) return;
      debugPrint('[PHASE] ICE SEND');
      _signalingClient.send({
        'type': 'ice-candidate',
        'deviceId': _signalingClient.deviceId,
        'candidate': {
          'sdpMLineIndex': candidate.sdpMLineIndex,
          'sdpMid': candidate.sdpMid,
          'candidate': candidate.candidate,
        },
      });
    };

    _peerConnection!.onIceConnectionState = (state) {
      debugPrint('[ICE] Connection state: $state');
      onConnectionStateChanged?.call(state.toString());
      if (state == RTCIceConnectionState.RTCIceConnectionStateDisconnected ||
          state == RTCIceConnectionState.RTCIceConnectionStateFailed) {
        _signalingClient.onConnectionLost();
      }
      if (state == RTCIceConnectionState.RTCIceConnectionStateConnected) {
        _startStatsReporting();
      }
    };

    final offer = await _peerConnection!.createOffer(_configConstraints);
    if (offer.sdp == null || offer.sdp!.isEmpty) {
      throw StateError('WebRTC createOffer returned an empty SDP.');
    }

    // Use the native offer unchanged. Manual SDP munging was producing
    // invalid session descriptions on Android and breaking setLocalDescription.
    await _peerConnection!.setLocalDescription(offer);
    debugPrint('[PHASE] OFFER SEND');

    final localDescription = await _peerConnection!.getLocalDescription();
    final localSdp = localDescription?.sdp;
    if (localSdp == null || localSdp.isEmpty) {
      throw StateError(
        'WebRTC localDescription SDP is empty after setLocalDescription.',
      );
    }

    _signalingClient.send({
      'type': 'sdp-offer',
      'deviceId': _signalingClient.deviceId,
      'sdp': localSdp,
    });
  }

  /// Hot-applies bitrate / framerate caps to the active video sender.
  Future<void> applyEncodingParameters() async {
    final pc = _peerConnection;
    if (pc == null) return;
    try {
      final senders = await pc.getSenders();
      RTCRtpSender? videoSender;
      for (final sender in senders) {
        if (sender.track?.kind == 'video') {
          videoSender = sender;
          break;
        }
      }
      if (videoSender == null) return;
      final parameters = videoSender.parameters;
      final bps = ((_config.bitrateBps * _adaptiveBitrateScale) / 100).round();
      // Keep a healthy floor so low-bandwidth links degrade resolution/fps
      // instead of collapsing to a frozen frame.
      final minBps = (bps * 0.4).round();
      for (final encoding in parameters.encodings ?? <RTCRtpEncoding>[]) {
        encoding.maxBitrate = bps;
        encoding.minBitrate = minBps;
        encoding.maxFramerate = _config.fps;
      }
      parameters.degradationPreference =
          RTCDegradationPreference.MAINTAIN_RESOLUTION;
      await videoSender.setParameters(parameters);
    } catch (error) {
      // Some platform camera codecs do not allow runtime RTP tuning. The
      // source constraints still remain active in that case.
      debugPrint('[WebRTC] Could not apply RTP quality parameters: $error');
    }
  }

  void _startStatsReporting() {
    _statsTimer?.cancel();
    _statsTimer = Timer.periodic(const Duration(seconds: 2), (_) async {
      await _reportStats();
    });
  }

  // --- Lightweight adaptive bitrate -------------------------------------
  // When the desktop reports heavy packet loss (inbound at the receiver), we
  // step the encoder cap down; when the link is clean for a while we step it
  // back up toward the configured target. This is sender-side and needs no
  // renegotiation, complementing the transport's own REMB/TWCC controller.
  int _adaptiveBitrateScale = 100;
  int _cleanTicks = 0;

  void handleRemoteStatsReport(Map<String, dynamic> report) {
    final loss = report['packetLoss'];
    if (loss is! num) return;
    if (loss >= 5) {
      _cleanTicks = 0;
      if (_adaptiveBitrateScale > 35) {
        _adaptiveBitrateScale = (_adaptiveBitrateScale * 0.75).round().clamp(35, 100).toInt();
        unawaited(applyEncodingParameters());
      }
    } else if (loss < 1) {
      _cleanTicks++;
      if (_cleanTicks >= 3 && _adaptiveBitrateScale < 100) {
        _cleanTicks = 0;
        _adaptiveBitrateScale = (_adaptiveBitrateScale + 10).clamp(35, 100).toInt();
        unawaited(applyEncodingParameters());
      }
    }
  }

  Future<void> _reportStats() async {
    final pc = _peerConnection;
    if (pc == null) return;
    try {
      final reports = await pc.getStats();
      double? fps;
      int? bitrateBps;
      double? jitterMs;
      double? packetLoss;
      String? codec;
      for (final report in reports) {
        if (report.type != 'outbound-rtp') continue;
        final values = report.values;
        final kind = values['kind'] ?? values['mediaType'];
        if (kind != null && kind.toString() != 'video') continue;
        final framesPerSecond = values['framesPerSecond'];
        if (framesPerSecond is num) fps = framesPerSecond.toDouble();
        final targetBitrate = values['targetBitrate'];
        if (targetBitrate is num) bitrateBps = targetBitrate.round();
        final jitter = values['jitter'];
        if (jitter is num) jitterMs = jitter.toDouble() * 1000;
        final packetsLost = values['packetsLost'];
        final packetsSent = values['packetsSent'];
        if (packetsLost is num && packetsSent is num && packetsSent > 0) {
          packetLoss = (packetsLost / (packetsSent + packetsLost)) * 100;
        }
        final codecId = values['codecId'];
        if (codecId != null) {
          for (final codecReport in reports) {
            if (codecReport.id == codecId) {
              final mime = codecReport.values['mimeType'];
              if (mime != null) codec = mime.toString();
            }
          }
        }
      }
      final stats = StreamStats(
        fps: fps,
        bitrateBps: bitrateBps,
        jitterMs: jitterMs,
        packetLossPercent: packetLoss,
        resolution: '${_config.width}x${_config.height}',
        codec: codec,
      );
      onStats?.call(stats);
      _signalingClient.send(stats.toJson(_signalingClient.deviceId));
    } catch (error) {
      debugPrint('[WebRTC] Stats collection failed: $error');
    }
  }

  Future<void> handleAnswer(String sdp) async {
    if (_peerConnection == null || sdp.isEmpty) return;
    debugPrint('[PHASE] ANSWER RECV');
    await _peerConnection!.setRemoteDescription(
      RTCSessionDescription(sdp, 'answer'),
    );
    _isRemoteDescriptionSet = true;
    for (final candidate in _pendingIceCandidates) {
      debugPrint('[PHASE] Applying queued remote ICE candidate');
      await _peerConnection!.addCandidate(candidate);
    }
    _pendingIceCandidates.clear();
  }

  Future<void> handleIceCandidate(Map<String, dynamic> candidate) async {
    if (_peerConnection == null) return;
    final rtcCandidate = RTCIceCandidate(
      candidate['candidate'],
      candidate['sdpMid'],
      candidate['sdpMLineIndex'],
    );
    if (!_isRemoteDescriptionSet) {
      debugPrint(
        '[PHASE] Queuing remote ICE candidate (SDP answer not yet set)',
      );
      _pendingIceCandidates.add(rtcCandidate);
      return;
    }
    debugPrint('[PHASE] ICE RECV');
    await _peerConnection!.addCandidate(rtcCandidate);
  }

  Future<void> switchCamera() async {
    if (_localStream == null) return;
    final videoTracks = _localStream!.getVideoTracks();
    if (videoTracks.isNotEmpty) {
      await Helper.switchCamera(videoTracks.first);
      _torchEnabled = false;
    }
  }

  Future<bool?> toggleTorch() async {
    final videoTracks = _localStream?.getVideoTracks() ?? [];
    if (videoTracks.isEmpty) return null;

    final track = videoTracks.first;
    try {
      if (!await track.hasTorch()) return null;
      final nextState = !_torchEnabled;
      await track.setTorch(nextState);
      _torchEnabled = nextState;
      return _torchEnabled;
    } catch (error) {
      debugPrint('WebRTC torch toggle error: $error');
      return null;
    }
  }

  void toggleVideoMute(bool muted) {
    _videoMuted = muted;
    if (_localStream == null) return;
    for (final track in _localStream!.getVideoTracks()) {
      track.enabled = !muted;
    }
  }

  void toggleAudioMute(bool muted) {
    _audioMuted = muted;
    if (_localStream == null) return;
    for (final track in _localStream!.getAudioTracks()) {
      track.enabled = !muted;
    }
  }

  bool get videoMuted => _videoMuted;
  bool get audioMuted => _audioMuted;

  Future<void> stop() async {
    _statsTimer?.cancel();
    _statsTimer = null;
    _isRemoteDescriptionSet = false;
    _pendingIceCandidates.clear();
    _torchEnabled = false;
    onLocalStream?.call(null);
    await _localStream?.dispose();
    _localStream = null;
    await _peerConnection?.close();
    _peerConnection = null;
  }
}
