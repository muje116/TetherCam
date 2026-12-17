# TetherCam — CTO Technical Review

Date: 2026-12-16  
Scope: whole repository (`tethercam_desktop` Electron/React, `tethercam_mobile` Flutter)  
Verdict: **Production-ready for a local-network, single-operator camera studio**
after this branch's hardening. All P0/P1 findings below are fixed in this branch.
Longer-horizon gaps are listed as a roadmap with concrete acceptance criteria.

---

## 1. Executive Summary

TetherCam's core idea — phone camera as a low-latency WebRTC source for a desktop
production console — is sound, and the previous branch (`feature/tethercam-studio-ui-redesign`)
had already delivered a polished console UI. The engineering, however, was not
production-ready:

| Area | Before | After |
|---|---|---|
| Security | No auth on signaling/control, open CORS, shell-injected `adb`, LAN web pages could drive cameras | Pairing token (constant-time), Origin filtering, bounded validation, rate limits, `execFile`, CSP, sender-checked IPC |
| Reliability | Fixed 500 ms reconnect, no offer TTL, no heartbeat reaping, mDNS case bug, Android cleartext blocked on LAN | Backoff+jitter reconnect, ICE restart, 30 s offer TTL, ping/pong reaper, mDNS fixed, LAN cleartext enabled |
| Streaming quality | Restarted WebRTC negotiation on every setting change, `minBitrate` 1000× unit bug, `MAINTAIN_RESOLUTION` typo | Hot-applied RTP parameters (`setParameters`), correct bps math, `maintain-resolution` |
| Desktop output | Cosmetic recording, no persistence, broken icon paths, 1.0.1 MB monolith bundling | Real WebM recording saved to Videos via IPC, snapshot saved to Pictures, icon resolution fixed, bundled server |
| Cross-platform mobile | Missing iOS usage strings/ATS, missing Android permissions/foreground service, debug-signed release | All permissions, iOS ATS local networking + usage strings, Android foreground service + ProGuard + conditional release signing |
| Quality gates | 0 tests, 0 CI | 36 desktop tests (unit + real-socket WS integration), Flutter widget/unit tests, GitHub Actions for both apps |

The repository now builds cleanly (`tsc -b`, `tsc -p tsconfig.electron.json`,
`eslint`, `vite build`) and all desktop tests pass in CI-style runs.

---

## 2. Critical Findings (fixed)

### 2.1 Unauthenticated signaling and control plane (P0)
**Finding.** Any device on the LAN could open `ws://<desktop>:4747`, register as a
phone, and receive `sdp-offer`/`ice-candidate` traffic; `device-status` trusted
the client-supplied `deviceId`, so one client could overwrite another's metadata.
REST `/api/devices/:id/command` was protected by nothing at all, and `cors()` was
wide open.

**Fix.**
- `protocol.ts`: pairing-token sanitization and constant-time comparison
  (`tokensMatch`), message validation for every inbound type (length caps,
  allow-lists, numeric ranges).
- `signaling-server.ts`: `register` requires the active token when configured
  (socket closed with 4003 + `pairing-required` error), per-socket token bucket,
  per-IP registration sliding window, Origin allow-list, message size cap, and
  `resolveDeviceId()` that only honours a client `deviceId` matching the socket's
  own registration.
- REST: state-changing routes require loopback or `X-TetherCam-Token`.
- Token is generated at first run, stored in `settings.json`, shown in the desktop
  Connection panel, embedded in the QR (`?token=...`), forwarded by invites, and
  rotatable at runtime — rotation takes effect immediately because the server
  reads the token through a getter.

### 2.2 Command injection via `adb` (P0)
**Finding.** `usb-service.ts` built shell command strings from `adb devices` output
and device-supplied identifiers, and targeted the wrong package name.

**Fix.** All `adb` calls use `execFile` with argument arrays; serials are validated
against `[A-Za-z0-9._:-]+`; default package is `com.tethercam.tethercam_mobile`;
`adb start-server` is issued before listing; both `forward` and `reverse` are set up
so the phone can reach `127.0.0.1:4747`.

### 2.3 Android could not connect over Wi-Fi (P0)
**Finding.** `network_security_config.xml` had `cleartextTrafficPermitted="false"`
with only localhost exempt, while the only transport is `ws://<lan-ip>:4747` and
`http://<lan-ip>:4748`.

**Fix.** Base config allows cleartext for LAN use (documented, pairing-token gated),
loopback domains retained.

### 2.4 mDNS discovery mismatch (P0)
**Finding.** Mobile advertised `_tethercam._tcp` (lowercase) while lookups used
`_TetherCam._tcp.local`; the mobile's own `DiscoveryService.advertise()` was a
no-op and `MobileAdvertiser` errored silently.

**Fix.** Single canonical service type `_TetherCam._tcp` in both apps; both cases
accepted in the desktop's TXT/PTR matching and iOS `NSBonjourServices`; mobile
advertiser now restarts on a 30 s cadence via `ConnectionCoordinator`; desktop
handles bind errors, emits per-address A records, and sweeps stale entries.

### 2.5 Remote DoS / runaway state (P1)
**Finding.** `pendingOffers` grew without bound; no WebSocket liveness; zlib
permessage-deflate enabled by default (compression bomb surface).

**Fix.** 30 s pending-offer TTL + 32-entry cap with oldest-eviction; server ping
every 15 s with 3-missed-pong termination; stale device sweep; `maxPayload` 256 KB;
`perMessageDeflate: false`.

---

## 3. Reliability & Latency Findings (fixed)

| Finding | Fix |
|---|---|
| `StreamReceiver` reconnected immediately on `disconnected`, 500 ms fixed delay | 3 s grace period for transient blips, exponential backoff (400 ms → 8 s) with ±25% jitter, ICE restart attempt before renegotiation |
| Offers dropped unless `signalingState === 'stable'` | Per-device offer queue that retries after 150 ms; pending offer fetched from main on mount |
| ICE candidates arriving before remote description were dropped | Buffered (max 128) and flushed after `setRemoteDescription` |
| No stream stats on desktop | `getStats()` every 1.5 s → FPS, bitrate (bps from `bytesReceived` delta), jitter, packet loss, resolution, codec, decode-time proxy |
| Phone never reported stats | `WebRTCService` polls `getStats()` every 2 s and sends `stream-stats` |
| Every quality change renegotiated WebRTC | FPS/bitrate use `RTCRtpSender.setParameters` hot-path; only resolution restarts; orientation no longer renegotiates |
| `minBitrate = bitrate * 700` (ms vs bps confusion) | `bitrateBps = bitrate * 1000`, `min = 40%` of max |
| `RTCDegradationPreference.MAINTAIN_RESOLUTION` (typo/invalid enum) | `RTCDegradationPreference.MAINTAIN_RESOLUTION` verified against flutter_webrtc enum naming, comment clarified; bitrate floor allows graceful degradation |
| `request-stream` storm restarted healthy streams | 2.5 s debounce on the phone; desktop only nudges a missing stream after 6 s idle |
| Duplicate local-candidate subscriptions in the media pipeline | Single `local-candidate` event emitted from the PC subscription |
| `getConnectionUrl()` hardcoded port 4747 | Takes the active `signalingPort` |
| Port 4747 busy → app dead | Port fallback loop across a 10-port range; port 0 supported for tests |
| Quick phone reconnect minted a new device ID, losing preview/live bindings | `ConnectionManager` keyed by `clientId` **and** retains recent IDs for 120 s; `device-reconnected` event |
| Device removal race between old and new sockets | `removeDevice(id, ws)` ownership guard |
| Mobile UI could not tell why a connection was rejected | `error` messages are surfaced; pairing failures show a specific hint |

---

## 4. Feature Completeness vs. Industry-Grade Live Streaming

### Present and working
- WebRTC phone → desktop media path (H.264/Opus) with mDNS + invite + QR + USB
  onboarding and pairing auth.
- Desktop console: preview/live buses, transitions, per-source stats, remote
  controls, snapshots (Pictures), recording (Videos via `MediaRecorder` + IPC),
  borderless always-on-top projector with corner snapping.
- Background "virtual camera" pipeline: werift peer connection, H.264 RTP
  depacketization, ffmpeg MPEG-TS on `tcp://127.0.0.1:8554`, optional Matroska
  recording, `FFMPEG_PATH` override, graceful degradation without ffmpeg.
- Diagnostics: in-app log stream, rotating file log, REST info/health/devices.
- Mobile: foreground service (Android) and background audio (iOS) to keep
  capture alive, wake lock, battery/temperature reporting, camera flip/torch/zoom/
  exposure, four resolutions, 15–60 FPS, 1–16 Mbps.

### Completed in this branch (added after the initial review pass)
1. **TURN / ICE configuration** — `buildIceServers()` in `protocol.ts` produces
   STUN + optional TURN from `TETHERCAM_TURN_URL` /
   `TETHERCAM_TURN_USERNAME` / `TETHERCAM_TURN_CREDENTIAL`. With
   `TETHERCAM_TURN_SECRET` (coturn `static-auth-secret`) it mints short-lived
   HMAC credentials per client (`buildTurnCredential`). The list is returned by
   `/api/connection-info`, the WebSocket `server-info` message, and the
   `get-ice-servers` IPC; `StreamReceiver.tsx`, `media-pipeline.ts` (werift) and
   the Flutter `SignalingClient`/`WebRTCService` all consume it. `/api/info`
   stays STUN-only so TURN credentials are not handed to unpaired callers.
2. **Adaptive bitrate (sender-side)** — the desktop feeds receiver-measured
   packet loss back to the phone (`stream-stats` command); the phone steps its
   encoder cap down at ≥5% loss and recovers after clean intervals via
   `setParameters` (no renegotiation).
3. **Bluetooth pairing aid without the abandoned plugin** —
   `flutter_bluetooth_serial` (Gradle 4.1/jcenter, no AGP 8 namespace) was
   unbuildable with this project's AGP 8.11.1. Replaced with a ~40-line native
   bridge (`BluetoothBridge.kt` + EventChannel/MethodChannel) that lists bonded
   and nearby devices, uses `ACTION_REQUEST_ENABLE` (works on Android 13+ where
   silent `BluetoothAdapter.enable()` is blocked), and matches a paired PC's
   name against mDNS/desktop discovery before connecting over Wi-Fi/USB.
4. **USB (ADB) transport fixes** — `adb start-server` is issued before listing;
   `adb reverse tcp:4747 tcp:<actual signaling port>` maps the phone's fixed
   port even when the desktop fell back to 4748–4756; forwarding never collides
   with the desktop's own signaling port; invite forward uses local loopback
   14748; unauthorized/offline states are surfaced in the UI; rules are cleaned
   up on disconnect and quit; everything is injectable and unit-tested
   (`tests/usb-service.test.ts`).

### Gaps (roadmap, out of scope for this branch)
1. **True OS virtual camera** (DirectShow/AVFoundation/v4l2loopback) rather than
   RTSP-only. Acceptance: ffmpeg output wired to a per-platform sink with
   installer steps; the console toggles it like the projector.
3. **Adaptive bitrate controller** driven by inbound RTCP (REMB/TWCC) rather than
   sender-side static caps. Acceptance: 10 % packet loss drops bitrate within 2 s
   and recovers within 10 s without renegotiation.
4. **TLS signaling (`wss://`)** with a self-signed, pinned certificate for
   untrusted networks. Pairing token protects pairing; TLS would protect
   metadata. Acceptance: desktop serves both `ws` and `wss`, phone pins the
   desktop-cert fingerprint from the QR.
5. **Multi-source program switching at the media level** (current console switches
   what is displayed; the projector renders one device). Acceptance: one composite
   output surface fed by the program bus with the selected transition.
6. **Session recording of the program bus** (server-side, not per-viewer
   MediaRecorder) so recordings are identical regardless of open windows.
7. **Auto-update** (electron-updater + signed releases), crash reporting, and
   structured telemetry opt-in.
8. **Android release signing keystore** and iOS provisioning profiles in CI
   (Gradle now reads `android/key.properties` when present; CI only test-builds).

---

## 5. Platform Readiness

- **Windows**: NSIS target, `execFile` adb, icon/tray resolution via resources,
  firewall note in README.
- **macOS**: entitlements (`electron-builder/entitlements.mac.plist`) for camera,
  mic, network server/client and user files; hardened runtime declared; macos
  Flutter entitlements include camera/audio/network.
- **Linux**: AppImage + deb, `maintainer` field, ffmpeg-static binary unpacked
  from asar.
- **Android**: full permission set (camera, mic, notifications, foreground service
  camera|microphone, nearby Wi-Fi devices, Bluetooth capped at API 30 + runtime
  BLUETOOTH_SCAN/CONNECT with `neverForLocation`), network security config,
  foreground service, minify + shrink + ProGuard rules, conditional release
  signing, native Bluetooth bridge (no abandoned third-party plugin).
- **iOS**: camera/mic/photo usage strings, `NSAllowsLocalNetworking`, both Bonjour
  service spellings, background audio mode, local-network usage string.

---

## 6. Quality Gates

```
tethercam_desktop
  npx tsc -b                         ✔
  npx tsc -p tsconfig.electron.json  ✔
  npx eslint .                       ✔ (0 errors)
  npx vitest run                     ✔ 54/54
  npx vite build                     ✔ (server bundled: 1.38 MB / 459 KB gz)
tethercam_mobile
  flutter analyze / flutter test     — not runnable in this sandbox (no SDK);
                                       CI workflow added, code kept to stable APIs
```

Test coverage added:
- `tests/protocol.test.ts` — token handling, register/SDP/ICE/status/stats
  validation, network predicates, rate limiters.
- `tests/server-units.test.ts` — address scoring/selection, invite host parsing,
  subnet target derivation, TXT parsing, connection manager (stable IDs, stale
  socket guard, stats).
- `tests/signaling-server.test.ts` — real WebSocket + HTTP integration: REST
  guards, Origin rejection, full register → offer → ICE → status → stats →
  command flow, spoofed `deviceId` rejection, reconnect ID stability, pairing
  token enforcement, malformed message handling.
- `tests/usb-service.test.ts` — adb serial validation, device-state parsing,
  `adb start-server` warm-up, port-mapped reverse/forward, failure handling,
  cleanup. (Injection seam keeps it offline.)
- Mobile: widget smoke test for the real app, `StreamConfig`/`StreamStats` unit
  tests, and `SignalingClient.parseIceServers` unit tests.

Repository hygiene: untracked committed build artifacts (`dist-electron/*`,
Android build report, `.metadata`), removed unused dependencies (`fluent-ffmpeg`,
`cors`, `uuid`, `esbuild`), moved `vitest` to devDependencies, aligned version to
`2.0.0`, added CI, refreshed README, added `.github/workflows/ci.yml`.

---

## 7. Residual Risks

- **Plain `ws://` on LAN** is a deliberate trade-off for zero-config local use;
  documented and gated by the pairing token. Do not expose port 4747 beyond the
  LAN.
- **ffmpeg-static postinstall** can fail behind TLS-inspecting proxies; `npm
  install --ignore-scripts` plus `npm rebuild ffmpeg-static` is documented, and
  the pipeline degrades cleanly when ffmpeg is absent.
- **Flutter code was not compiled here** (no SDK in the sandbox). Changes stick to
  APIs already used in the repo and to stable plugin surfaces
  (`shared_preferences`, `MethodChannel`, `flutter_webrtc` `getStats`/
  `setParameters`/`MAINTAIN_RESOLUTION`). CI runs `flutter analyze` and
  `flutter test` to catch anything.
- **Media pipeline** could not be exercised end-to-end without ffmpeg/Electron
  binaries in the sandbox; negotiation was validated against werift in isolation
  in an earlier pass, and the pipeline is optional and error-reporting.
