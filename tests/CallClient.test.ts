import { describe, expect, it, vi } from 'vitest';
import {
  CallClient,
  SfuTransport,
  type CallDeviceInfo,
  type MediaAdapter,
  type SfuDriver,
  type SignalingAdapter,
  type SignalingState,
  type SignalMessage,
} from '../src';

function createMockTrack(kind: 'audio' | 'video', id: string, deviceId: string): MediaStreamTrack {
  return {
    id,
    kind,
    enabled: true,
    readyState: 'live',
    stop: vi.fn(),
    getSettings: () => ({ deviceId }),
    onended: null,
  } as unknown as MediaStreamTrack;
}

function createMockStream(tracks: MediaStreamTrack[]): MediaStream {
  const list = [...tracks];
  return {
    id: `stream-${Math.random().toString(36).slice(2)}`,
    getTracks: () => [...list],
    getAudioTracks: () => list.filter((t) => t.kind === 'audio'),
    getVideoTracks: () => list.filter((t) => t.kind === 'video'),
    addTrack: (t: MediaStreamTrack) => {
      list.push(t);
    },
    removeTrack: (t: MediaStreamTrack) => {
      const idx = list.indexOf(t);
      if (idx >= 0) list.splice(idx, 1);
    },
  } as unknown as MediaStream;
}

function createMockPeerConnection(): RTCPeerConnection {
  const senders: RTCRtpSender[] = [];
  const pc = {
    signalingState: 'stable' as RTCSignalingState,
    connectionState: 'new' as RTCPeerConnectionState,
    localDescription: null as RTCSessionDescription | null,
    remoteDescription: null as RTCSessionDescription | null,
    onicecandidate: null,
    onnegotiationneeded: null,
    ontrack: null,
    onconnectionstatechange: null,
    addTrack: vi.fn((track: MediaStreamTrack) => {
      const sender = {
        track,
        replaceTrack: vi.fn(async (next: MediaStreamTrack | null) => {
          (sender as { track: MediaStreamTrack | null }).track = next;
        }),
      } as unknown as RTCRtpSender;
      senders.push(sender);
      return sender;
    }),
    removeTrack: vi.fn(),
    createOffer: vi.fn(async () => ({ type: 'offer' as const, sdp: 'v=0-offer' })),
    createAnswer: vi.fn(async () => ({ type: 'answer' as const, sdp: 'v=0-answer' })),
    setLocalDescription: vi.fn(async (desc: RTCSessionDescriptionInit) => {
      (pc as { localDescription: RTCSessionDescriptionInit | null }).localDescription = desc;
    }),
    setRemoteDescription: vi.fn(async (desc: RTCSessionDescriptionInit) => {
      (pc as { remoteDescription: RTCSessionDescriptionInit | null }).remoteDescription = desc;
    }),
    addIceCandidate: vi.fn(async () => {}),
    close: vi.fn(),
  };
  return pc as unknown as RTCPeerConnection;
}

class MockSignalingAdapter implements SignalingAdapter {
  state: SignalingState = 'disconnected';
  sent: SignalMessage[] = [];
  private msgHandlers = new Set<(m: SignalMessage) => void>();
  private stateHandlers = new Set<(s: SignalingState) => void>();

  async connect(): Promise<void> {
    this.state = 'connected';
    this.stateHandlers.forEach((h) => h('connected'));
  }

  async disconnect(): Promise<void> {
    this.state = 'disconnected';
    this.stateHandlers.forEach((h) => h('disconnected'));
  }

  send(message: SignalMessage): void {
    this.sent.push(message);
  }

  onMessage(handler: (message: SignalMessage) => void): () => void {
    this.msgHandlers.add(handler);
    return () => this.msgHandlers.delete(handler);
  }

  onStateChange(handler: (state: SignalingState) => void): () => void {
    this.stateHandlers.add(handler);
    return () => this.stateHandlers.delete(handler);
  }

  receive(message: SignalMessage): void {
    this.msgHandlers.forEach((h) => h(message));
  }
}

function createMockMediaAdapter(): MediaAdapter {
  const devices: CallDeviceInfo[] = [
    { deviceId: 'mic-1', kind: 'audioinput', label: 'Built-in Mic' },
    { deviceId: 'mic-2', kind: 'audioinput', label: 'USB Mic' },
    { deviceId: 'cam-1', kind: 'videoinput', label: 'FaceTime Camera' },
    { deviceId: 'cam-2', kind: 'videoinput', label: 'External Webcam' },
    { deviceId: 'spk-1', kind: 'audiooutput', label: 'Speakers' },
  ];

  return {
    getUserMedia: vi.fn(async (constraints) => {
      const tracks: MediaStreamTrack[] = [];
      if (constraints.audio) {
        const devId =
          typeof constraints.audio === 'object' &&
          typeof constraints.audio.deviceId === 'object' &&
          'exact' in constraints.audio.deviceId
            ? String(constraints.audio.deviceId.exact)
            : 'mic-1';
        tracks.push(createMockTrack('audio', `audio-${devId}`, devId));
      }
      if (constraints.video) {
        const devId =
          typeof constraints.video === 'object' &&
          typeof constraints.video.deviceId === 'object' &&
          'exact' in constraints.video.deviceId
            ? String(constraints.video.deviceId.exact)
            : 'cam-1';
        tracks.push(createMockTrack('video', `video-${devId}`, devId));
      }
      return createMockStream(tracks);
    }),
    enumerateDevices: vi.fn(async () => devices),
    createPeerConnection: vi.fn(() => createMockPeerConnection()),
    createMediaStream: vi.fn((tracks = []) => createMockStream(tracks)),
  };
}

describe('CallClient', () => {
  it('joins a room, manages audio/video toggles, and switches devices', async () => {
    const signaling = new MockSignalingAdapter();
    const mediaAdapter = createMockMediaAdapter();
    const client = new CallClient({ signaling, mediaAdapter });

    const joinPromise = client.join({
      roomId: 'room-1',
      peerId: 'alice',
      displayName: 'Alice',
    });

    // Wait a tick for signaling.connect() & join message
    await new Promise((r) => setTimeout(r, 0));
    expect(signaling.sent[0]).toMatchObject({
      type: 'join',
      roomId: 'room-1',
      peerId: 'alice',
      displayName: 'Alice',
    });

    signaling.receive({
      type: 'joined',
      roomId: 'room-1',
      peerId: 'alice',
      participants: [{ id: 'bob', displayName: 'Bob' }],
    });

    await joinPromise;

    expect(client.state).toBe('connected');
    expect(client.getParticipants()).toHaveLength(2);
    expect(client.getRemoteParticipants()[0].id).toBe('bob');

    // Toggle audio & video
    expect(client.toggleAudio()).toBe(false);
    expect(client.toggleVideo()).toBe(false);
    expect(signaling.sent.at(-1)).toMatchObject({
      type: 'media-state',
      peerId: 'alice',
      audioEnabled: false,
      videoEnabled: false,
    });

    // Switch mic and speaker
    const nextMic = await client.switchAudioInput('mic-2');
    expect(nextMic.id).toBe('audio-mic-2');
    client.setAudioOutput('spk-1');
    expect(client.getSelectedDevices()).toMatchObject({
      audioInputId: 'mic-2',
      audioOutputId: 'spk-1',
    });

    await client.leave();
    expect(client.state).toBe('disconnected');
    expect(client.getParticipants()).toHaveLength(0);
  });

  it('routes sfu-signal messages through SfuTransport', async () => {
    const signaling = new MockSignalingAdapter();
    const mediaAdapter = createMockMediaAdapter();

    const driver: SfuDriver = {
      name: 'mock-mediasoup',
      connect: vi.fn(async ({ sendSfuSignal }) => {
        sendSfuSignal('getRouterRtpCapabilities', {});
      }),
      handleSfuSignal: vi.fn(async () => {}),
      publishTrack: vi.fn(async () => {}),
      unpublishTrack: vi.fn(async () => {}),
      replaceTrack: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
    };

    const client = new CallClient({
      signaling,
      mediaAdapter,
      transport: new SfuTransport(driver),
    });

    const joinPromise = client.join({ roomId: 'sfu-room', peerId: 'alice' });
    await new Promise((r) => setTimeout(r, 0));

    signaling.receive({
      type: 'joined',
      roomId: 'sfu-room',
      peerId: 'alice',
      participants: [],
      sfuConfig: { routerId: 'r1' },
    });

    await joinPromise;

    expect(driver.connect).toHaveBeenCalledTimes(1);
    expect(driver.publishTrack).toHaveBeenCalledTimes(2);
    expect(signaling.sent).toContainEqual(
      expect.objectContaining({
        type: 'sfu-signal',
        action: 'getRouterRtpCapabilities',
      })
    );

    signaling.receive({
      type: 'sfu-signal',
      roomId: 'sfu-room',
      from: 'server',
      action: 'routerRtpCapabilities',
      payload: { codecs: [] },
    });

    await new Promise((r) => setTimeout(r, 0));
    expect(driver.handleSfuSignal).toHaveBeenCalledWith(
      'routerRtpCapabilities',
      { codecs: [] },
      'server'
    );

    await client.leave();
    expect(driver.disconnect).toHaveBeenCalledTimes(1);
  });
});
