# `@peterchijioke/callkit-core`

Framework-agnostic, SFU-ready WebRTC audio and video call engine with transport-agnostic signaling, pluggable media transports, and full audio/video device controls.

> **Live Demo:** Try a real-time WebRTC call in your browser at **[packages-site.vercel.app/demo/callkit](https://packages-site.vercel.app/demo/callkit)** (powered by [`callkit-backend`](https://github.com/peterchijioke/callkit-backend)).

## Companion Packages

| Package | Purpose |
| --- | --- |
| `@peterchijioke/callkit-core` | Shared WebRTC call engine (this package) |
| `@peterchijioke/callkit-server` | Standalone Node.js signaling & room management server |
| `@peterchijioke/callkit-react` | SSR-safe React & Next.js App Router hooks + `<VideoView>` / `<AudioView>` |
| `@peterchijioke/callkit-react-native` | React Native adapter, camera flip, speakerphone routing & `<NativeVideoView>` |

## Installation

```bash
npm install @peterchijioke/callkit-core
```

## Quick Start

```ts
import { CallClient, WebSocketSignalingAdapter } from '@peterchijioke/callkit-core';

const client = new CallClient({
  signaling: new WebSocketSignalingAdapter({
    url: 'wss://signal.example.com/ws',
  }),
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
});

// Listen to room & media events
client.on('stateChange', (state) => console.log('Call state:', state));
client.on('participantJoined', (p) => console.log('Joined:', p.id, p.displayName));
client.on('participantLeft', (peerId) => console.log('Left:', peerId));
client.on('trackSubscribed', ({ peerId, track, kind }) => {
  console.log(`Subscribed to ${kind} track from ${peerId}`, track);
});

// Join a room (captures mic + camera by default)
await client.join({
  roomId: 'standup-123',
  peerId: 'user-1',
  displayName: 'Alice',
  token: 'optional-auth-jwt',
});

// Audio & video controls
client.toggleAudio();        // mute/unmute microphone
client.setVideoEnabled(false); // turn camera off

// Device enumeration & hot-swapping
const devices = await client.getDevices();
const usbMic = devices.find((d) => d.kind === 'audioinput');
if (usbMic) {
  await client.switchAudioInput(usbMic.deviceId);
}

// Leave cleanly
await client.leave();
```

---

## API Reference

### `CallClient`

High-level orchestrator managing room lifecycle, signaling, media capture, device switching, and transport negotiation.

#### Constructor: `new CallClient(options)`

| Option | Type | Required | Description |
| --- | --- | --- | --- |
| `signaling` | `SignalingAdapter` | Yes | Signaling transport (e.g. `WebSocketSignalingAdapter` or custom). |
| `transport` | `MediaTransport` | No | Media transport. Defaults to `new MeshTransport()`. Pass `new SfuTransport(driver)` for SFU rooms. |
| `mediaAdapter` | `MediaAdapter` | No | Platform WebRTC/MediaDevices bridge. Defaults to `new BrowserMediaAdapter()`. |
| `iceServers` | `IceServerConfig[]` | No | Fallback STUN/TURN servers. Server-provided `iceServers` override these when present. |
| `statsIntervalMs` | `number` | No | WebRTC `getStats()` polling interval in ms for `peerStats` events (`0` to disable). Defaults to `2000`. |
| `autoRestartIceOnFreeze` | `boolean` | No | Automatically triggers `restartIce(peerId)` if a remote peer's video silently freezes. Defaults to `true`. |

#### Properties

- `client.state: CallState` — Current lifecycle state: `'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'failed'`.
- `client.roomId: string | null` — Active room ID, or `null` when not in a room.
- `client.localPeerId: string | null` — Local peer ID.
- `client.localParticipant: Participant | null` — Local participant snapshot with stream & mute flags.
- `client.media: MediaController` — Direct access to the underlying `MediaController`.

#### Methods

| Method | Description |
| --- | --- |
| `join(options: JoinOptions): Promise<void>` | Captures local media (unless `media: false`), connects signaling, sends `join`, initializes the media transport, and resolves once the server confirms `joined` (configurable via `joinTimeoutMs`, default `15000`). |
| `leave(): Promise<void>` | Sends `leave`, closes peer connections / SFU session, stops local tracks, and disconnects signaling. |
| `destroy(): Promise<void>` | Calls `leave()`, unsubscribes all listeners, and tears down the `MediaController`. |
| `getParticipants(): Participant[]` | Returns all participants (local + remote). |
| `getRemoteParticipants(): Participant[]` | Returns only remote participants. |
| `getParticipant(peerId: string): Participant \| undefined` | Looks up a single participant by ID. |
| `getPeerStats(peerId?: string)` | Returns the latest `PeerStats` (path `direct`/`relay`, RTT, jitter, packet loss %, bitrate, `videoFrozen`, `quality`) for a peer or all peers. |
| `restartIce(peerId?: string): void` | Manually triggers ICE restart on the underlying transport for a peer or all peers. |
| `setAudioEnabled(enabled: boolean): boolean` | Enables or disables the local microphone track and broadcasts `media-state`. |
| `toggleAudio(): boolean` | Toggles microphone mute state and returns the new `audioEnabled` value. |
| `setVideoEnabled(enabled: boolean): boolean` | Enables or disables the local camera track and broadcasts `media-state`. |
| `toggleVideo(): boolean` | Toggles camera state and returns the new `videoEnabled` value. |
| `getDevices(): Promise<CallDeviceInfo[]>` | Refreshes and returns all available `audioinput`, `videoinput`, and `audiooutput` devices. |
| `getSelectedDevices(): SelectedDevices` | Returns `{ audioInputId, videoInputId, audioOutputId }`. |
| `switchAudioInput(deviceId: string): Promise<MediaStreamTrack>` | Captures a new mic track and hot-swaps it on all active senders via `replaceTrack()` without renegotiation. |
| `switchVideoInput(deviceId: string): Promise<MediaStreamTrack>` | Captures a new camera track and hot-swaps it on all active senders via `replaceTrack()`. |
| `setAudioOutput(deviceId: string): void` | Updates the preferred speaker output device ID and emits `selectedDevicesChanged`. |
| `on(event, handler): () => void` | Subscribes to a typed event and returns an unsubscribe function. |
| `once(event, handler): () => void` | Subscribes to the next emission of an event. |
| `off(event, handler): void` | Removes a previously registered event listener. |

#### Events (`CallClientEvents`)

| Event | Payload | Fired When |
| --- | --- | --- |
| `stateChange` | `CallState` | Connection state changes (`connecting`, `connected`, `reconnecting`, `disconnected`, `failed`). |
| `participantJoined` | `Participant` | A remote participant joins the room. |
| `participantUpdated` | `Participant` | A participant's stream, mute state, or connection state updates. |
| `participantLeft` | `string` (`peerId`) | A remote participant leaves the room. |
| `localStreamUpdated` | `MediaStream \| null` | Local camera/mic stream starts, stops, or swaps a track. |
| `trackSubscribed` | `{ peerId, track, kind }` | A remote audio or video track is received. |
| `trackUnsubscribed` | `{ peerId, kind }` | A remote track ends or is removed. |
| `devicesChanged` | `CallDeviceInfo[]` | Available media devices change (e.g. headset plugged in). |
| `selectedDevicesChanged` | `SelectedDevices` | Active mic, camera, or speaker selection changes. |
| `peerStats` | `PeerStats` | Periodic per-peer WebRTC quality & relay telemetry (`direct`/`relay`, RTT, packet loss, jitter, `videoFrozen`, `quality`). |
| `error` | `Error` | An asynchronous signaling, media, or transport error occurs. |

---

### `WebSocketSignalingAdapter`

Built-in WebSocket implementation of `SignalingAdapter` with bounded message queueing, heartbeat ping/pong with half-open socket detection, concurrent `connect()` deduplication, and exponential-backoff reconnection (with automatic room re-join and participant reconciliation in `CallClient`).

```ts
const signaling = new WebSocketSignalingAdapter({
  url: 'wss://signal.example.com/ws',
  reconnect: true,            // default: true
  maxReconnectAttempts: 10,   // default: 10
  reconnectDelayMs: 1000,     // default: 1000
  maxReconnectDelayMs: 15000, // default: 15000
  heartbeatIntervalMs: 25000, // default: 25000 (0 to disable)
  heartbeatTimeoutMs: 55000,  // default: 2 * heartbeatIntervalMs + 5000 (0 to disable)
  maxQueueSize: 100,          // default: 100
});
```

#### Custom `SignalingAdapter`

Implement the 6-member `SignalingAdapter` interface to use Socket.IO, Supabase Realtime, Firebase, or Ably:

```ts
import type { SignalingAdapter, SignalMessage, SignalingState } from '@peterchijioke/callkit-core';

export class MyCustomSignaling implements SignalingAdapter {
  state: SignalingState = 'disconnected';
  async connect() { /* open transport */ }
  async disconnect() { /* close transport */ }
  send(message: SignalMessage) { /* publish message */ }
  onMessage(handler: (msg: SignalMessage) => void) { /* subscribe & return unsubscribe fn */ return () => {}; }
  onStateChange(handler: (state: SignalingState) => void) { return () => {}; }
}
```

---

### Pluggable Transports (`MeshTransport` & `SfuTransport`)

- **`MeshTransport`** (default) — Peer-to-peer mesh using the WebRTC Perfect Negotiation pattern (polite/impolite glare resolution, ICE candidate buffering, and automatic ICE restart on connection failure via `new MeshTransport({ restartIceOnFailure: true })` or manual `transport.restartIce(peerId?)`). Ideal for 1-to-1 and small group calls (~2–6 peers) with zero media server.
- **`SfuTransport`** — Routes `sfu-signal` protocol frames between your `SignalingAdapter` and any `SfuDriver` (mediasoup-client, LiveKit, Pion, Janus) for large rooms:

```ts
import {
  CallClient,
  SfuTransport,
  WebSocketSignalingAdapter,
  type SfuDriver,
} from '@peterchijioke/callkit-core';

const mediasoupDriver: SfuDriver = {
  name: 'mediasoup',
  async connect({ roomId, localPeerId, sfuConfig, sendSfuSignal, onRemoteTrack }) {
    sendSfuSignal('getRouterRtpCapabilities', { roomId });
  },
  async handleSfuSignal(action, payload, from) { /* handle server SFU responses */ },
  async publishTrack(track, kind) { /* sendTransport.produce({ track }) */ },
  async unpublishTrack(kind) { /* close producer */ },
  async replaceTrack(kind, track) { /* producer.replaceTrack({ track }) */ },
  async disconnect() { /* close transports */ },
};

const client = new CallClient({
  signaling: new WebSocketSignalingAdapter({ url: 'wss://signal.example.com/ws' }),
  transport: new SfuTransport(mediasoupDriver),
});
```

---

## License

MIT — see the [LICENSE](./LICENSE) file for details.
