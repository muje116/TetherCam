import { describe, expect, it } from 'vitest';
import {
  MAX_SDP_LENGTH,
  MAX_TOKEN_LENGTH,
  RateLimiter,
  SlidingWindowCounter,
  isAllowedWebSocketOrigin,
  isLoopbackAddress,
  isPrivateNetworkAddress,
  parseDeviceStatus,
  parseIceCandidate,
  parseRegisterMessage,
  buildIceServers,
  buildTurnCredential,
  isAllowedIceUrl,
  parseSdpOffer,
  parseStreamStats,
  sanitizeStreamSettings,
  sanitizeToken,
  tokensMatch,
} from '../electron/server/protocol';

describe('token helpers', () => {
  it('sanitizes and length-limits tokens', () => {
    expect(sanitizeToken('  abc123  ')).toBe('abc123');
    expect(sanitizeToken(123)).toBe('');
    expect(sanitizeToken('x'.repeat(200))).toHaveLength(MAX_TOKEN_LENGTH);
  });

  it('compares tokens and treats an empty expectation as open', () => {
    expect(tokensMatch('', 'anything')).toBe(true);
    expect(tokensMatch('secret', '')).toBe(false);
    expect(tokensMatch('secret', 'secret')).toBe(true);
    expect(tokensMatch('secret', 'secreT')).toBe(false);
    expect(tokensMatch('short', 'longer-token')).toBe(false);
  });
});

describe('parseRegisterMessage', () => {
  it('normalizes fields and clamps lengths', () => {
    const result = parseRegisterMessage({
      type: 'register',
      name: `  ${'n'.repeat(300)}  `,
      model: 'Pixel 9',
      platform: 'ANDROID',
      connectionType: 'usb',
      clientId: 'client-1',
      token: ' tok ',
      appVersion: '2.0.0',
      protocolVersion: 2,
      capabilities: ['h264', 42, 'x'.repeat(80)],
    });
    expect(result.ok).toBe(true);
    const value = result.value!;
    expect(value.name).toHaveLength(120);
    expect(value.platform).toBe('android');
    expect(value.connectionType).toBe('usb');
    expect(value.clientId).toBe('client-1');
    expect(value.token).toBe('tok');
    expect(value.protocolVersion).toBe(2);
    expect(value.capabilities).toEqual(['h264', 'x'.repeat(32)]);
  });

  it('falls back to safe defaults for invalid values', () => {
    const result = parseRegisterMessage({
      type: 'register',
      platform: 'windows',
      connectionType: 'carrier-pigeon',
      name: '   ',
    });
    expect(result.value?.platform).toBe('android');
    expect(result.value?.connectionType).toBe('wifi');
    expect(result.value?.name).toBe('Unknown Device');
    expect(result.value?.model).toBe('Unknown');
  });
});

describe('parseSdpOffer', () => {
  it('accepts a minimal valid offer', () => {
    const sdp = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\n';
    expect(parseSdpOffer({ type: 'sdp-offer', sdp }).ok).toBe(true);
  });

  it('rejects non-session descriptions and oversized payloads', () => {
    expect(parseSdpOffer({ type: 'sdp-offer', sdp: 'not an sdp' }).ok).toBe(false);
    expect(parseSdpOffer({ type: 'sdp-offer', sdp: 123 }).ok).toBe(false);
    expect(parseSdpOffer({ type: 'sdp-offer', sdp: `v=0${'a'.repeat(MAX_SDP_LENGTH)}` }).ok).toBe(false);
  });
});

describe('parseIceCandidate', () => {
  it('parses and bounds candidate fields', () => {
    const parsed = parseIceCandidate({
      type: 'ice-candidate',
      candidate: {
        candidate: 'candidate:1 1 udp 1 192.168.1.2 5000 typ host',
        sdpMid: 'video',
        sdpMLineIndex: 0.9,
        usernameFragment: 'abcd',
      },
    });
    expect(parsed.ok).toBe(true);
    expect(parsed.value).toEqual({
      candidate: 'candidate:1 1 udp 1 192.168.1.2 5000 typ host',
      sdpMid: 'video',
      sdpMLineIndex: 0,
      usernameFragment: 'abcd',
    });
  });

  it('rejects malformed candidates', () => {
    expect(parseIceCandidate({ type: 'ice-candidate', candidate: null }).ok).toBe(false);
    expect(parseIceCandidate({ type: 'ice-candidate', candidate: {} }).ok).toBe(false);
    expect(
      parseIceCandidate({ type: 'ice-candidate', candidate: { candidate: 'x'.repeat(2000) } }).ok,
    ).toBe(false);
  });
});

describe('sanitizeStreamSettings and parseDeviceStatus', () => {
  it('accepts known resolutions/codecs and rejects bogus values', () => {
    expect(sanitizeStreamSettings({ resolution: '1080p', fps: 30, bitrate: 8000, codec: 'h.264' }))
      .toEqual({ resolution: '1080p', fps: 30, bitrate: 8000, codec: 'h.264' });
    expect(sanitizeStreamSettings({ resolution: '999p', fps: 30, bitrate: 8000, codec: 'H.264' })).toBeNull();
    expect(sanitizeStreamSettings({ resolution: '720p', fps: 0, bitrate: 8000, codec: 'H.264' })).toBeNull();
    expect(sanitizeStreamSettings({ resolution: '720p', fps: 30, bitrate: 999999, codec: 'H.264' })).toBeNull();
    expect(sanitizeStreamSettings({ resolution: '720p', fps: 30, bitrate: 8000, codec: 'MPEG' })).toBeNull();
    expect(sanitizeStreamSettings({ resolution: '720p', fps: 30, bitrate: 8000, codec: 'H.264', orientation: 'portrait' })?.orientation)
      .toBe('portrait');
  });

  it('clamps battery/temperature and normalizes fractional battery readings', () => {
    expect(parseDeviceStatus({ type: 'device-status', battery: 0.42, temperature: 41.26 })).toMatchObject({
      battery: 42,
      temperature: 41.3,
    });
    expect(parseDeviceStatus({ type: 'device-status', battery: 250, temperature: -100 })).toEqual({
      battery: 100,
    });
    expect(parseDeviceStatus({ type: 'device-status', battery: 'full' })).toEqual({});
  });
});

describe('parseStreamStats', () => {
  it('keeps valid numeric fields and clamps to sane ranges', () => {
    const stats = parseStreamStats({
      type: 'stream-stats',
      fps: 29.97,
      bitrate: 4200.5,
      jitterMs: 12.4,
      packetLoss: 3.2,
      latencyMs: 85,
      resolution: '1920x1080',
      codec: 'H.264',
      framesDropped: 5,
    });
    expect(stats.fps).toBeCloseTo(29.97, 2);
    expect(stats.bitrate).toBe(4200.5);
    expect(stats.resolution).toBe('1920x1080');
    expect(stats.framesDropped).toBe(5);
    expect(parseStreamStats({ type: 'stream-stats', fps: -5, packetLoss: 200 })).toEqual({});
  });
});

describe('network predicates', () => {
  it('classifies loopback and private addresses', () => {
    expect(isLoopbackAddress('127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
    expect(isLoopbackAddress('::1')).toBe(true);
    expect(isLoopbackAddress('192.168.1.5')).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);

    expect(isPrivateNetworkAddress('192.168.1.5')).toBe(true);
    expect(isPrivateNetworkAddress('10.0.0.7')).toBe(true);
    expect(isPrivateNetworkAddress('172.16.4.2')).toBe(true);
    expect(isPrivateNetworkAddress('172.32.4.2')).toBe(false);
    expect(isPrivateNetworkAddress('8.8.8.8')).toBe(false);
    expect(isPrivateNetworkAddress('::1')).toBe(true);
    expect(isPrivateNetworkAddress('fe80::1')).toBe(true);
  });

  it('allows only trusted websocket origins', () => {
    expect(isAllowedWebSocketOrigin(undefined)).toBe(true);
    expect(isAllowedWebSocketOrigin('http://localhost:5173')).toBe(true);
    expect(isAllowedWebSocketOrigin('http://localhost')).toBe(true);
    expect(isAllowedWebSocketOrigin('http://127.0.0.1:4173')).toBe(true);
    expect(isAllowedWebSocketOrigin('file://')).toBe(true);
    expect(isAllowedWebSocketOrigin('https://evil.example')).toBe(false);
    expect(isAllowedWebSocketOrigin('http://192.168.1.9:4747')).toBe(false);
    expect(isAllowedWebSocketOrigin('http://not-local.example')).toBe(false);
  });
});

describe('rate limiters', () => {
  it('RateLimiter enforces burst and refills over time', () => {
    const limiter = new RateLimiter(2, 2);
    expect(limiter.allow()).toBe(true);
    expect(limiter.allow()).toBe(true);
    expect(limiter.allow()).toBe(false);
    // Simulate elapsed time by rewinding the internal timestamp.
    (limiter as unknown as { lastRefill: number }).lastRefill -= 1000;
    // 1s at 2 tokens/sec refills one token; the burst stays capped at 2.
    expect(limiter.allow()).toBe(true);
    expect(limiter.allow()).toBe(true);
    expect(limiter.allow()).toBe(false);
  });

  it('SlidingWindowCounter caps hits within a window', () => {
    const counter = new SlidingWindowCounter(20, 3);
    expect(counter.hit()).toBe(true);
    expect(counter.hit()).toBe(true);
    expect(counter.hit()).toBe(true);
    expect(counter.hit()).toBe(false);
    // Rewind recorded timestamps to simulate the window elapsing.
    (counter as unknown as { hits: number[] }).hits = [];
    expect(counter.hit()).toBe(true);
  });
});

describe('ICE server configuration', () => {
  it('falls back to public STUN when no TURN is configured', () => {
    const previous = process.env.TETHERCAM_TURN_URL;
    delete process.env.TETHERCAM_TURN_URL;
    try {
      const servers = buildIceServers();
      expect(servers).toEqual([{ urls: ['stun:stun.l.google.com:19302'] }]);
    } finally {
      if (previous !== undefined) process.env.TETHERCAM_TURN_URL = previous;
    }
  });

  it('appends a TURN relay with credentials when configured', () => {
    const servers = buildIceServers({
      turnUrl: 'turn:turn.example.org:3478,turns:turn.example.org:5349',
      turnUsername: 'tethercam',
      turnCredential: 's3cret',
    });
    expect(servers).toHaveLength(2);
    expect(servers[1]).toEqual({
      urls: ['turn:turn.example.org:3478', 'turns:turn.example.org:5349'],
      username: 'tethercam',
      credential: 's3cret',
    });
  });

  it('rejects ICE URLs with unsafe schemes or whitespace', () => {
    expect(isAllowedIceUrl('stun:stun.l.google.com:19302')).toBe(true);
    expect(isAllowedIceUrl('turns:turn.example.org:5349?transport=tcp')).toBe(true);
    expect(isAllowedIceUrl('http://evil.example')).toBe(false);
    expect(isAllowedIceUrl('turn:bad host:3478')).toBe(false);
    expect(isAllowedIceUrl('')).toBe(false);
    const servers = buildIceServers({ turnUrl: 'http://evil.example' });
    expect(servers).toHaveLength(1);
  });
});

describe('ephemeral TURN credentials', () => {
  it('mints RFC coturn-style HMAC credentials with an expiry', () => {
    const now = 1_700_000_000_000;
    const result = buildTurnCredential('top-secret', '192.168.1.9', now, 3600);
    expect(result).not.toBeNull();
    expect(result!.username).toBe('1700003600:192.168.1.9');
    // credential = base64(HMAC-SHA1(secret, username))
    expect(result!.credential).toMatch(/^[A-Za-z0-9+/=]+$/);
    expect(result!.credential.length).toBeGreaterThan(20);
    expect(buildTurnCredential('', 'x')).toBeNull();
  });

  it('prefixes labels safely and clamps the TTL', () => {
    const now = 1_700_000_000_000;
    const result = buildTurnCredential('secret', 'bad label!!;drop', now, 5);
    expect(result).not.toBeNull();
    expect(result!.username).toBe('1700000060:badlabeldrop');
  });

  it('uses the ephemeral credentials when a TURN secret is configured', () => {
    const servers = buildIceServers({
      turnUrl: 'turn:turn.example.org:3478',
      turnSecret: 'top-secret',
      turnLabel: 'phone-1',
    });
    expect(servers).toHaveLength(2);
    expect(servers[1].urls).toEqual(['turn:turn.example.org:3478']);
    expect(servers[1].username).toMatch(/^\d+:phone-1$/);
    expect(servers[1].credential).toBeTruthy();
  });
});
