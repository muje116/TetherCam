import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { SignalingServer } from '../electron/server/signaling-server';
import { ConnectionManager } from '../electron/server/connection-manager';

type Server = { server: SignalingServer; port: number; baseUrl: string };

async function startServer(options: {
  pairingToken?: string;
  allowAnyOrigin?: boolean;
} = {}): Promise<Server> {
  const manager = new ConnectionManager();
  const token = options.pairingToken ?? '';
  const server = new SignalingServer(0, manager, {
    portRange: 1,
    getPairingToken: () => token,
    allowAnyOrigin: options.allowAnyOrigin ?? true,
  });
  // Port 0 lets the OS pick a free ephemeral port.
  await server.start();
  const port = server.getPort();
  return { server, port, baseUrl: `http://127.0.0.1:${port}` };
}

interface TestClient {
  ws: WebSocket;
  messages: Record<string, unknown>[];
  waitFor: (predicate: (message: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>;
  send: (payload: unknown) => void;
  close: () => Promise<void>;
  closeInfo: () => Promise<{ code: number | undefined; reason: string }>;
}

function connectClient(url: string, headers: Record<string, string> = {}): Promise<TestClient> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers });
    const messages: Record<string, unknown>[] = [];
    const waiters: Array<{
      predicate: (message: Record<string, unknown>) => boolean;
      resolve: (message: Record<string, unknown>) => void;
    }> = [];
    let closeCode: number | undefined;
    let closeReason = '';
    let closed = false;

    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString()) as Record<string, unknown>;
      messages.push(parsed);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i].predicate(parsed)) {
          waiters[i].resolve(parsed);
          waiters.splice(i, 1);
        }
      }
    });
    ws.on('close', (code, reason) => {
      closed = true;
      closeCode = code;
      closeReason = reason.toString();
    });
    ws.on('error', reject);
    ws.on('open', () => {
      resolve({
        ws,
        messages,
        waitFor: (predicate, timeoutMs = 4000) =>
          new Promise((res, rej) => {
            const existing = messages.find(predicate);
            if (existing) return res(existing);
            const timer = setTimeout(() => {
              rej(new Error(`Timed out waiting for message. Got: ${JSON.stringify(messages)}`));
            }, timeoutMs);
            waiters.push({
              predicate,
              resolve: (message) => {
                clearTimeout(timer);
                res(message);
              },
            });
          }),
        send: (payload) => ws.send(JSON.stringify(payload)),
        close: () =>
          new Promise<void>((res) => {
            if (closed) return res();
            ws.once('close', () => res());
            ws.close();
          }),
        closeInfo: () =>
          new Promise((res, rej) => {
            if (closed) return res({ code: closeCode, reason: closeReason });
            const timer = setTimeout(() => rej(new Error('Socket did not close')), 4000);
            ws.once('close', (code, reason) => {
              clearTimeout(timer);
              res({ code, reason: reason.toString() });
            });
          }),
      });
    });
  });
}

async function waitUntil(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) throw new Error('waitUntil timed out');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const servers: Server[] = [];

afterEach(() => {
  for (const entry of servers.splice(0)) entry.server.stop();
});

describe('SignalingServer', () => {
  it('exposes info and health endpoints and guards control routes', async () => {
    const srv = await startServer({ pairingToken: '' });
    servers.push(srv);

    const info = await fetch(`${srv.baseUrl}/api/info`).then((r) => r.json());
    expect(info.app).toBe('TetherCam');
    expect(info.protocolVersion).toBe(2);
    expect(info.version).toBe('2.0.0');
    expect(info.pairingRequired).toBe(false);
    expect(info.capabilities).toContain('webrtc');

    const health = await fetch(`${srv.baseUrl}/api/health`).then((r) => r.json());
    expect(health.status).toBe('ok');
    expect(health.connectedDevices).toBe(0);

    // Loopback callers are allowed to read device state.
    const devicesResponse = await fetch(`${srv.baseUrl}/api/devices`);
    expect(devicesResponse.status).toBe(200);
    expect(await devicesResponse.json()).toEqual([]);

    const connectionInfo = await fetch(`${srv.baseUrl}/api/connection-info`).then((r) => r.json());
    expect(connectionInfo.port).toBe(srv.port);
    // ICE config is shared with clients (STUN at minimum).
    expect(Array.isArray(connectionInfo.iceServers)).toBe(true);
    expect(connectionInfo.iceServers.length).toBeGreaterThan(0);
    expect(connectionInfo.iceServers[0].urls[0]).toMatch(/^stun:/);
    expect(Array.isArray(connectionInfo.addresses)).toBe(true);
    // The URL must point at one of the machine's advertised addresses on the
    // active signaling port (which address wins is environment-dependent).
    expect(connectionInfo.url).toMatch(/^ws:\/\/[^:]+:\d+$/);
    expect(connectionInfo.url.endsWith(`:${srv.port}`)).toBe(true);
    const urlHost = connectionInfo.url.split('://')[1].split(':')[0];
    expect([...connectionInfo.addresses, '127.0.0.1']).toContain(urlHost);
    expect(typeof connectionInfo.pairingRequired).toBe('boolean');

    const badCommand = await fetch(`${srv.baseUrl}/api/devices/unknown/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: '' }),
    });
    expect(badCommand.status).toBe(400);

    const missingDevice = await fetch(`${srv.baseUrl}/api/devices/unknown/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'toggle-torch' }),
    });
    expect(missingDevice.status).toBe(404);

    const deleteResponse = await fetch(`${srv.baseUrl}/api/devices/unknown`, { method: 'DELETE' });
    expect(deleteResponse.status).toBe(200);

    const notFound = await fetch(`${srv.baseUrl}/api/nope`);
    expect(notFound.status).toBe(404);
  });

  it('rejects requests carrying a disallowed Origin header', async () => {
    const srv = await startServer({ allowAnyOrigin: false });
    servers.push(srv);

    await expect(
      connectClient(`ws://127.0.0.1:${srv.port}`, { Origin: 'https://evil.example' }),
    ).resolves.toBeDefined();

    const client = await connectClient(`ws://127.0.0.1:${srv.port}`, { Origin: 'https://evil.example' });
    const info = await client.closeInfo();
    expect(info.code).toBe(1008);
  });

  it('completes register → sdp-offer → ice-candidate → device-status → stream-stats', async () => {
    const srv = await startServer();
    servers.push(srv);

    const offers: unknown[] = [];
    const candidates: unknown[] = [];
    srv.server.on('sdp-offer', (data) => offers.push(data));
    srv.server.on('ice-candidate', (data) => candidates.push(data));

    const client = await connectClient(`ws://127.0.0.1:${srv.port}`);
    const hello = await client.waitFor((m) => m.type === 'server-info');
    expect(hello.protocolVersion).toBe(2);
    expect(hello.pairingRequired).toBe(false);
    expect(Array.isArray(hello.iceServers)).toBe(true);

    client.send({
      type: 'register',
      name: 'Test Phone',
      model: 'Pixel',
      platform: 'android',
      connectionType: 'wifi',
      clientId: 'test-client-1',
      appVersion: '2.0.0',
      protocolVersion: 2,
    });

    const registered = await client.waitFor((m) => m.type === 'registered');
    const deviceId = registered.deviceId as string;
    expect(typeof deviceId).toBe('string');
    expect(registered.protocolVersion).toBe(2);

    const requestStream = await client.waitFor(
      (m) => m.type === 'command' && m.command === 'request-stream',
    );
    expect(requestStream.command).toBe('request-stream');

    const devices = await fetch(`${srv.baseUrl}/api/devices`).then((r) => r.json());
    expect(devices).toHaveLength(1);
    expect(devices[0].name).toBe('Test Phone');
    expect(devices[0].ip).toBeTruthy();

    const sdp = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\n';
    client.send({ type: 'sdp-offer', deviceId, sdp });
    await waitUntil(() => offers.length > 0);
    expect((offers[0] as { deviceId: string }).deviceId).toBe(deviceId);

    // Offer is cached for late-attaching renderers.
    expect(srv.server.getPendingOffer(deviceId)?.sdp).toBe(sdp);
    srv.server.clearPendingOffer(deviceId);
    expect(srv.server.getPendingOffer(deviceId)).toBeNull();

    client.send({
      type: 'ice-candidate',
      deviceId,
      candidate: { candidate: 'candidate:1 1 udp 1 192.168.1.4 5000 typ host', sdpMid: '0', sdpMLineIndex: 0 },
    });
    await waitUntil(() => candidates.length > 0);
    expect((candidates[0] as { candidate: { candidate: string } }).candidate.candidate).toContain('typ host');

    // Invalid SDP is rejected without killing the socket.
    client.send({ type: 'sdp-offer', deviceId, sdp: 'garbage' });
    const error = await client.waitFor((m) => m.type === 'error' && String(m.message).includes('sdp'));
    expect(error).toBeDefined();

    client.send({
      type: 'device-status',
      deviceId,
      battery: 0.55,
      temperature: 41.2,
      streamSettings: { resolution: '720p', fps: 60, bitrate: 5000, codec: 'H.264' },
    });
    client.send({
      type: 'stream-stats',
      deviceId,
      fps: 59.5,
      bitrate: 4800,
      packetLoss: 0.5,
      latencyMs: 40,
      resolution: '1280x720',
      codec: 'H.264',
    });

    // Give the server a moment to process both async messages.
    await new Promise((resolve) => setTimeout(resolve, 100));
    const updated = await fetch(`${srv.baseUrl}/api/devices`).then((r) => r.json());
    expect(updated[0].battery).toBe(55);
    expect(updated[0].temperature).toBe(41.2);
    expect(updated[0].streamSettings).toEqual({
      resolution: '720p',
      fps: 60,
      bitrate: 5000,
      codec: 'H.264',
    });
    expect(updated[0].stats.fps).toBe(59.5);

    // Commands dispatched over REST arrive on the phone socket.
    const commandResponse = await fetch(`${srv.baseUrl}/api/devices/${deviceId}/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: 'toggle-torch', payload: { enabled: true } }),
    });
    expect(commandResponse.status).toBe(200);
    const command = await client.waitFor((m) => m.command === 'toggle-torch');
    expect(command.payload).toEqual({ enabled: true });

    await client.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterDisconnect = await fetch(`${srv.baseUrl}/api/devices`).then((r) => r.json());
    expect(afterDisconnect).toHaveLength(0);
  });

  it('spoofed deviceId values cannot target another connection', async () => {
    const srv = await startServer();
    servers.push(srv);

    const victim = await connectClient(`ws://127.0.0.1:${srv.port}`);
    victim.send({ type: 'register', name: 'Victim', model: 'X', platform: 'android', connectionType: 'wifi', clientId: 'victim-1' });
    const victimId = (await victim.waitFor((m) => m.type === 'registered')).deviceId as string;
    victim.send({ type: 'ping' });
    await victim.waitFor((m) => m.type === 'pong');

    const attacker = await connectClient(`ws://127.0.0.1:${srv.port}`);
    attacker.send({
      type: 'register',
      name: 'Attacker',
      model: 'X',
      platform: 'android',
      connectionType: 'wifi',
      clientId: 'attacker-1',
    });
    const attackerId = (await attacker.waitFor((m) => m.type === 'registered')).deviceId as string;

    attacker.send({ type: 'device-status', deviceId: victimId, battery: 1 });
    await new Promise((resolve) => setTimeout(resolve, 100));

    const devices = await fetch(`${srv.baseUrl}/api/devices`).then((r) => r.json());
    const victimState = devices.find((d: { id: string }) => d.id === victimId);
    expect(victimState.battery).toBeNull();
    expect(devices.some((d: { id: string }) => d.id === attackerId)).toBe(true);

    await Promise.all([victim.close(), attacker.close()]);
  });

  it('keeps a stable device id across reconnects with the same clientId', async () => {
    const srv = await startServer();
    servers.push(srv);

    const first = await connectClient(`ws://127.0.0.1:${srv.port}`);
    first.send({ type: 'register', name: 'Phone', model: 'X', platform: 'android', connectionType: 'wifi', clientId: 'stable-1' });
    const firstId = (await first.waitFor((m) => m.type === 'registered')).deviceId as string;
    await first.close();
    await new Promise((resolve) => setTimeout(resolve, 80));

    const second = await connectClient(`ws://127.0.0.1:${srv.port}`);
    second.send({ type: 'register', name: 'Phone', model: 'X', platform: 'android', connectionType: 'usb', clientId: 'stable-1' });
    const secondId = (await second.waitFor((m) => m.type === 'registered')).deviceId as string;
    expect(secondId).toBe(firstId);

    const devices = await fetch(`${srv.baseUrl}/api/devices`).then((r) => r.json());
    expect(devices).toHaveLength(1);
    expect(devices[0].connectionType).toBe('usb');
    await second.close();
  });

  it('enforces the pairing token and allows rotation', async () => {
    const srv = await startServer({ pairingToken: 'secret-token-123' });
    servers.push(srv);

    const info = await fetch(`${srv.baseUrl}/api/info`).then((r) => r.json());
    expect(info.pairingRequired).toBe(true);

    const rejected = await connectClient(`ws://127.0.0.1:${srv.port}`);
    rejected.send({ type: 'register', name: 'Phone', model: 'X', platform: 'android', connectionType: 'wifi' });
    const rejection = await rejected.closeInfo();
    expect(rejection.code).toBe(4003);

    const wrongToken = await connectClient(`ws://127.0.0.1:${srv.port}`);
    wrongToken.send({
      type: 'register',
      name: 'Phone',
      model: 'X',
      platform: 'android',
      connectionType: 'wifi',
      token: 'not-the-token',
    });
    expect((await wrongToken.closeInfo()).code).toBe(4003);

    const accepted = await connectClient(`ws://127.0.0.1:${srv.port}`);
    accepted.send({
      type: 'register',
      name: 'Phone',
      model: 'X',
      platform: 'android',
      connectionType: 'wifi',
      token: 'secret-token-123',
    });
    const registered = await accepted.waitFor((m) => m.type === 'registered');
    expect(registered.deviceId).toBeTruthy();
    await accepted.close();
  });

  it('rejects malformed JSON and unknown message types gracefully', async () => {
    const srv = await startServer();
    servers.push(srv);

    const client = await connectClient(`ws://127.0.0.1:${srv.port}`);
    await client.waitFor((m) => m.type === 'server-info');
    client.ws.send('not-json');
    const invalid = await client.waitFor((m) => m.type === 'error');
    expect(invalid.message).toBe('Invalid message');

    client.send({ type: 'totally-unknown' });
    const unknown = await client.waitFor((m) => m.type === 'error' && String(m.message).includes('Unknown'));
    expect(unknown).toBeDefined();

    client.send({ type: 'ping' });
    const pong = await client.waitFor((m) => m.type === 'pong');
    expect(typeof pong.timestamp).toBe('number');
    await client.close();
  });
});
