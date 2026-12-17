# TetherCam

Turn any Android or iOS phone into a low-latency live camera source for desktop
production workflows. TetherCam pairs a **Flutter mobile app** with an
**Electron + React desktop console** over your local network (Wi-Fi or USB/ADB),
with a self-hosted WebRTC signaling server and a built-in diagnostics panel.

## What It Does

- Streams mobile camera + microphone to the desktop over WebRTC (H.264 / Opus)
- Supports **Wi-Fi**, **USB (ADB port forward)**, **QR-code pairing**, **mDNS
  discovery**, **LAN subnet scan**, and **desktop-pushed invites**
- Pairing-token authentication for every WebSocket and REST control call
- Desktop production console: preview/live program buses, transitions, per-source
  stats, snapshots, recording, borderless projector window, and an opt-in
  virtual-camera / RTSP background pipeline (ffmpeg)
- Remote control from desktop to phone: camera flip, torch, camera/mic mute
  (toggle or explicit state), resolution / FPS / bitrate changes (hot-applied
  without renegotiation)
- Adaptive bitrate: the desktop reports receiver-measured packet loss back to
  the phone, which steps its encoder cap down/up without renegotiation
- ICE configuration: desktop advertises STUN + optional TURN
  (`TETHERCAM_TURN_URL`, `TETHERCAM_TURN_USERNAME`/`TETHERCAM_TURN_CREDENTIAL`,
  or ephemeral coturn credentials via `TETHERCAM_TURN_SECRET`) to the renderer,
  the background pipeline and the phone
- Stream health stats end-to-end: FPS, bitrate, jitter, packet loss, resolution,
  codec, battery, temperature
- Robust reconnects: exponential backoff + jitter, ICE restart, pending-offer
  cache, stable device IDs across reconnects, WebSocket ping/pong reaping

## Project Structure

```
tethercam_desktop/   Electron + React + Vite desktop app
  electron/main.ts           Main process, IPC, window/tray/menu, settings
  electron/preload.ts        Typed contextBridge API
  electron/server/
    protocol.ts              Shared constants, message validation, rate limiters
    signaling-server.ts      WebSocket + REST signaling server
    media-pipeline.ts        Optional WebRTC → ffmpeg virtual camera / RTSP
    discovery-service.ts     mDNS advertise + discover
    subnet-scan.ts           /22-capped LAN sweep for phones
    invite-client.ts         Desktop → phone invite over HTTP
    connection-manager.ts    Device registry, stable IDs, stats
    usb-service.ts           adb forward + app launch (execFile, no shell)
    network-utils.ts         Primary-address detection and scoring
    logger.ts                In-memory ring buffer + rotating log file
  src/                       React renderer (console UI + StreamReceiver)
  tests/                     Vitest unit + WebSocket integration tests

tethercam_mobile/    Flutter app (Android / iOS)
  lib/services/            Signaling, WebRTC, discovery, invite server,
                           mDNS advertiser, foreground service, notifications
  lib/pages/streaming_page.dart   Camera preview + stream controls
  android/ ios/ macos/     Platform configuration
  test/                    Widget + unit tests

.github/workflows/ci.yml   Desktop (typecheck, lint, test, build) + mobile (analyze, test)
```

## Requirements

### Desktop

- Node.js 20+ (CI uses 22) and npm
- `adb` in `PATH` for USB mode (optional)
- ffmpeg for the virtual-camera/RTSP pipeline (`ffmpeg-static` is bundled; you
  can also set `FFMPEG_PATH` to a system binary)

### Mobile

- Flutter SDK 3.10+
- Android device (API 24+) or iOS device (iOS 13+)
- Camera/microphone permissions

## Setup

### 1. Desktop

```bash
cd tethercam_desktop
npm install --ignore-scripts   # skips ffmpeg-static download scripts
npm run dev                    # Vite + Electron with hot reload
```

Production build / packaging:

```bash
npm run build                  # tsc -b + tsc electron + vite build
npm run electron:build         # electron-builder (NSIS / DMG / AppImage + deb)
npm run test                   # vitest (36 tests)
npm run typecheck              # renderer + electron
npm run lint
```

> `npm install --ignore-scripts` is required in sandboxed environments where the
> `ffmpeg-static` postinstall cannot verify TLS. Run `npm rebuild ffmpeg-static`
> on a normal machine to download the ffmpeg binary for the media pipeline.

### 2. Mobile

```bash
cd tethercam_mobile
flutter pub get
flutter run -d <device_id>
```

## Connection Methods

Phones always connect **to the desktop** (`ws://<pc-ip>:4747`). The desktop can
discover phones and invite them; the phone can also connect on its own.

> **Pairing token:** the desktop generates a token stored in
> `<userData>/settings.json`. The QR code embeds `?token=...`; scan it or paste
> the full URL so the phone can authenticate. Token rotation is available from
> the desktop Connection panel (existing connections are unaffected until they
> reconnect).

### 1. Desktop adds a phone (Wi-Fi)

1. Start both apps on the same network.
2. On desktop, **Scan All** — mDNS + a capped subnet sweep find phones running
   TetherCam.
3. Click **Invite** next to a phone, or enter its IP manually.
4. The phone receives the invite (with the pairing token) and connects.

### 2. Mobile finds desktop (Wi-Fi / QR / manual)

1. **Wi-Fi**: tap **Find on network** and pick a desktop.
2. **QR**: scan the desktop QR in **Connect** (includes the pairing token).
3. **Manual**: enter `ws://<pc-ip>:4747?token=<token>` or `<pc-ip>`.

### 3. USB (ADB)

1. Connect the phone with USB debugging enabled and accept the **Allow USB
   debugging** prompt on the phone (unauthorized devices are shown with a clear
   hint in the desktop USB card).
2. Desktop **USB (ADB) → Scan, Forward & Launch** (also runs at startup). It
   runs `adb start-server`, then `adb reverse tcp:4747 tcp:<desktop signaling
   port>` so the phone's `127.0.0.1:4747` reaches the desktop — even when the
   desktop fell back to another port in the 4747–4756 range — and a best-effort
   `adb forward tcp:14748 tcp:4748` for the phone invite server. It then
   launches the TetherCam app.
3. On mobile, tap **USB** or let auto-connect hit `127.0.0.1:4747`.

`adb reverse`/`forward` rules are removed when the phone disconnects from the
console or the desktop app quits. USB traffic is local to the device bridge and
is authenticated by the pairing token like any other connection.

### 4. Bluetooth (pairing aid)

Bluetooth never carries video. The mobile app lists bonded and nearby devices
via a small native Android bridge (no third-party Bluetooth plugin); tapping a
paired PC looks up its LAN address from mDNS/desktop discovery and connects
over Wi-Fi or USB. If the PC is not on the network, the app says so and offers
the manual/USB paths.

### 5. Mobile advertising

While the app is open, the phone advertises `_TetherCam._tcp` (invite port 4748)
and serves `GET /api/info` and `GET /api/invite` for private-LAN callers only.
The desktop can therefore discover phones without any manual setup.

## Security Model

- **Pairing token** (constant-time comparison) is required on every WebSocket
  `register` and on state-changing REST routes from non-loopback callers.
  Invalid tokens close the socket with code `4003` and a clear `pairing-required`
  error message in the mobile UI.
- **Origin filtering** on the WebSocket handshake rejects web pages on the LAN;
  native clients (Flutter, tests) send no Origin and are allowed.
- **Message validation** in `protocol.ts`: bounded lengths for names, SDP
  (≤180 KB), ICE candidates (≤1 KB), stream settings allow-lists, JSON payload
  cap (256 KB), per-socket token-bucket rate limiting, per-IP registration
  sliding window.
- **IPC hardening**: every `ipcMain` handler verifies the sender is a trusted
  window; navigation and window-open attempts are blocked; the projector window
  loads via `file://` only.
- **No shell**: `adb` invocations use `execFile` with argument arrays and
  validated device serials.
- **Phone invite server**: only accepts private/loopback callers on Android/iOS.
- Content-Security-Policy in `index.html` has no external origins (fonts are
  bundled via `@fontsource/space-grotesk`).

## Diagnostics

- Desktop **Diagnostics** panel: live server log lines, plus **Open log folder**
  (`<userData>/logs/tethercam.log`, 5 MB rotating).
- REST endpoints: `GET /api/info`, `/api/health`, `/api/devices`,
  `/api/connection-info` (loopback or `X-TetherCam-Token`).
- Mobile streaming page shows exact socket/signaling errors and pairing hints.

## Troubleshooting

### Desktop shows the wrong adapter IP

The desktop prefers the OS default-route interface (UDP route probe) and scores
interfaces to avoid VPN/docker/link-local adapters. Restart after changing
network interfaces.

### Mobile stuck connecting

- Confirm phone and desktop are on the same subnet.
- Try the manual endpoint `ws://<pc-ip>:4747?token=<token>`.
- Check the desktop **Diagnostics** panel and firewall (inbound TCP 4747/4748
  on the private network).
- If the QR was generated before a token rotation, scan the new QR.

### No audio

Audio is muted on preview panels by design. The projector window plays audio;
check the phone's microphone permission and the in-app mic toggle.

## Output Notes

- **Projector window**: borderless, always-on-top, snap-to-corner, suitable as
  an OBS window/browser source.
- **Recording**: `MediaRecorder` captures the live WebRTC stream (WebM/VP8/VP9 +
  Opus) and the desktop saves it to the Videos folder via IPC. File name appears
  in the Stream Output panel with a click-to-reveal link.
- **Snapshot**: PNG saved to the Pictures folder (desktop console) via IPC.
- **Virtual camera / RTSP**: the background pipeline depacketizes H.264 RTP and
  pipes it to ffmpeg (MPEG-TS on `tcp://127.0.0.1:8554`), with optional
  recording. Requires ffmpeg; without it the pipeline reports an error in the UI
  instead of crashing. Feeds to platform virtual-camera drivers remain
  driver-dependent.

## Known Network Requirements

- mDNS requires multicast on the active private network (blocked on some
  guest/corporate Wi-Fi). Manual IP, QR, and subnet scan remain available.
- Android allows cleartext only because LAN signaling is plain `ws://`; the
  pairing token still gates every connection. Do not expose port 4747 to the
  public internet.
- WebRTC uses host candidates first (direct LAN, lowest latency) with a public
  STUN server as fallback for routed/hotspot networks. Offline LANs still
  connect via host candidates.
- iOS requires the local-network permission prompt (`NSLocalNetworkUsageDescription`)
  and camera/microphone usage strings, which are preconfigured in `Info.plist`.
- Android 13+ asks for `POST_NOTIFICATIONS` to show the foreground streaming
  notification; streaming works without granting it.
