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

  emitState(state: SignalingState): void {
    this.state = state;
    this.stateHandlers.forEach((h) => h(state));
  }
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function joinWith(
  client: CallClient,
  signaling: MockSignalingAdapter,
  participants: { id: string; displayName?: string }[] = []
): Promise<void> {
  const joinPromise = client.join({ roomId: 'room-1', peerId: 'alice' });
  await tick();
  signaling.receive({ type: 'joined', roomId: 'room-1', peerId: 'alice', participants });
  await joinPromise;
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

  it('rejects join cleanly on joinTimeoutMs and stops captured media', async () => {
    const signaling = new MockSignalingAdapter();
    const mediaAdapter = createMockMediaAdapter();
    const client = new CallClient({ signaling, mediaAdapter });
    client.on('error', () => {});

    await expect(
      client.join({ roomId: 'timeout-room', peerId: 'alice', joinTimeoutMs: 25 })
    ).rejects.toThrow(/Timed out waiting to join room/);

    expect(client.state).toBe('failed');
    expect(client.media.localStream).toBeNull();
  });

  it('processes signals in order so offers arriving with `joined` are not dropped', async () => {
    const signaling = new MockSignalingAdapter();
    const mediaAdapter = createMockMediaAdapter();
    const client = new CallClient({ signaling, mediaAdapter });

    const joinPromise = client.join({ roomId: 'room-1', peerId: 'alice' });
    await tick();
    signaling.receive({
      type: 'joined',
      roomId: 'room-1',
      peerId: 'alice',
      participants: [{ id: 'bob' }],
    });
    signaling.receive({
      type: 'offer',
      roomId: 'room-1',
      from: 'bob',
      to: 'alice',
      sdp: { type: 'offer', sdp: 'v=0-remote' },
    });
    await joinPromise;
    await tick();

    expect(signaling.sent).toContainEqual(
      expect.objectContaining({ type: 'answer', from: 'alice', to: 'bob' })
    );
    await client.leave();
  });

  it('does not deliver sfu-signals to the driver before it has finished connecting', async () => {
    const signaling = new MockSignalingAdapter();
    const order: string[] = [];
    const driver: SfuDriver = {
      name: 'slow-driver',
      connect: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 10));
        order.push('connected');
      }),
      handleSfuSignal: vi.fn(async (action: string) => {
        order.push(`signal:${action}`);
      }),
      publishTrack: vi.fn(async () => {}),
      unpublishTrack: vi.fn(async () => {}),
      replaceTrack: vi.fn(async () => {}),
      disconnect: vi.fn(async () => {}),
    };
    const client = new CallClient({
      signaling,
      mediaAdapter: createMockMediaAdapter(),
      transport: new SfuTransport(driver),
    });

    const joinPromise = client.join({ roomId: 'room-1', peerId: 'alice' });
    await tick();
    signaling.receive({ type: 'joined', roomId: 'room-1', peerId: 'alice', participants: [] });
    signaling.receive({
      type: 'sfu-signal',
      roomId: 'room-1',
      from: 'server',
      action: 'newConsumer',
      payload: {},
    });
    await joinPromise;
    await tick();

    expect(order).toEqual(['connected', 'signal:newConsumer']);
    await client.leave();
  });

  it('broadcasts the real local mute state right after joining', async () => {
    const signaling = new MockSignalingAdapter();
    const client = new CallClient({ signaling, mediaAdapter: createMockMediaAdapter() });

    const joinPromise = client.join({
      roomId: 'room-1',
      peerId: 'alice',
      media: { audio: true, video: false },
    });
    await tick();
    signaling.receive({ type: 'joined', roomId: 'room-1', peerId: 'alice', participants: [] });
    await joinPromise;

    expect(signaling.sent.at(-1)).toMatchObject({
      type: 'media-state',
      audioEnabled: true,
      videoEnabled: false,
    });
    await client.leave();
  });

  it('tears down transport on signaling drop and re-joins + reconciles participants on reconnect', async () => {
    const signaling = new MockSignalingAdapter();
    const mediaAdapter = createMockMediaAdapter();
    const client = new CallClient({ signaling, mediaAdapter });
    const left: string[] = [];
    client.on('participantLeft', (id) => left.push(id));

    await joinWith(client, signaling, [{ id: 'bob' }, { id: 'carol' }]);
    const createPc = mediaAdapter.createPeerConnection as ReturnType<typeof vi.fn>;
    const firstPcs = createPc.mock.results.map((r) => r.value as RTCPeerConnection);
    expect(firstPcs).toHaveLength(2);

    signaling.emitState('reconnecting');
    expect(client.state).toBe('reconnecting');
    await tick();
    for (const pc of firstPcs) {
      expect(pc.close).toHaveBeenCalled();
    }

    signaling.sent = [];
    signaling.emitState('connected');
    expect(signaling.sent[0]).toMatchObject({ type: 'join', roomId: 'room-1', peerId: 'alice' });

    // Carol left while we were offline.
    signaling.receive({
      type: 'joined',
      roomId: 'room-1',
      peerId: 'alice',
      participants: [{ id: 'bob', audioEnabled: false }],
    });
    await tick();

    expect(client.state).toBe('connected');
    expect(left).toEqual(['carol']);
    expect(client.getRemoteParticipants().map((p) => p.id)).toEqual(['bob']);
    expect(client.getParticipant('bob')?.audioEnabled).toBe(false);
    // A fresh peer connection was created for bob.
    expect(createPc).toHaveBeenCalledTimes(3);
    await client.leave();
  });

  it('keeps retrying re-join while the server still holds the stale session', async () => {
    const signaling = new MockSignalingAdapter();
    const client = new CallClient({ signaling, mediaAdapter: createMockMediaAdapter() });
    const errors: Error[] = [];
    client.on('error', (e) => errors.push(e));

    await joinWith(client, signaling);
    signaling.emitState('reconnecting');
    signaling.emitState('connected');
    signaling.receive({ type: 'error', code: 'PEER_ID_IN_USE', message: 'in use' });
    await tick();

    expect(client.state).toBe('reconnecting');
    expect(errors).toHaveLength(0);
    await client.leave();
  });

  it('fails the call when re-join is rejected as unauthorized', async () => {
    const signaling = new MockSignalingAdapter();
    const client = new CallClient({ signaling, mediaAdapter: createMockMediaAdapter() });
    client.on('error', () => {});

    await joinWith(client, signaling);
    signaling.emitState('reconnecting');
    signaling.emitState('connected');
    signaling.receive({ type: 'error', code: 'UNAUTHORIZED', message: 'token expired' });
    await tick();
    await tick();

    expect(client.state).toBe('failed');
    expect(client.media.localStream).toBeNull();
  });

  it('fails the call when signaling gives up reconnecting', async () => {
    const signaling = new MockSignalingAdapter();
    const client = new CallClient({ signaling, mediaAdapter: createMockMediaAdapter() });
    const errors: Error[] = [];
    client.on('error', (e) => errors.push(e));

    await joinWith(client, signaling);
    signaling.emitState('reconnecting');
    signaling.emitState('disconnected');
    await tick();

    expect(client.state).toBe('failed');
    expect(errors[0]?.message).toMatch(/could not be re-established/);
  });

  it('aborts a pending join on leave() without reporting a failure', async () => {
    const signaling = new MockSignalingAdapter();
    const client = new CallClient({ signaling, mediaAdapter: createMockMediaAdapter() });
    const errors: Error[] = [];
    const states: string[] = [];
    client.on('error', (e) => errors.push(e));
    client.on('stateChange', (s) => states.push(s));

    const joinPromise = client.join({ roomId: 'room-1', peerId: 'alice' });
    const assertion = expect(joinPromise).rejects.toThrow(/left before join completed/);
    await tick();
    await client.leave();
    await assertion;

    expect(client.state).toBe('disconnected');
    expect(states).not.toContain('failed');
    expect(errors).toHaveLength(0);
    expect(client.media.localStream).toBeNull();
  });

  it('aborts a join whose media capture resolves after leave()', async () => {
    const signaling = new MockSignalingAdapter();
    const mediaAdapter = createMockMediaAdapter();
    const client = new CallClient({ signaling, mediaAdapter });

    const joinPromise = client.join({ roomId: 'room-1', peerId: 'alice' });
    const assertion = expect(joinPromise).rejects.toThrow(/left before join completed/);
    // leave() runs while getUserMedia is still pending
    await client.leave();
    await assertion;

    expect(client.state).toBe('disconnected');
    expect(client.media.localStream).toBeNull();
    expect(signaling.sent.find((m) => m.type === 'join')).toBeUndefined();
  });
});

describe('MeshTransport', () => {
  it('restarts ICE automatically when a peer connection fails', async () => {
    const signaling = new MockSignalingAdapter();
    const mediaAdapter = createMockMediaAdapter();
    const client = new CallClient({ signaling, mediaAdapter });
    await joinWith(client, signaling, [{ id: 'bob' }]);

    const pc = (mediaAdapter.createPeerConnection as ReturnType<typeof vi.fn>).mock.results[0]
      .value as RTCPeerConnection & { restartIce: ReturnType<typeof vi.fn> };
    pc.restartIce = vi.fn();
    (pc as { connectionState: RTCPeerConnectionState }).connectionState = 'failed';
    (pc.onconnectionstatechange as () => void)();

    expect(pc.restartIce).toHaveBeenCalledTimes(1);
    expect(client.getParticipant('bob')?.connectionState).toBe('failed');
    await client.leave();
  });

  it('polls getStats(), detects relay path + silent video freeze, and triggers restartIce()', async () => {
    vi.useFakeTimers();
    try {
      const signaling = new MockSignalingAdapter();
      const mediaAdapter = createMockMediaAdapter();
      const client = new CallClient({
        signaling,
        mediaAdapter,
        statsIntervalMs: 1000,
        autoRestartIceOnFreeze: true,
      });

      const joinPromise = client.join({ roomId: 'room-1', peerId: 'alice' });
      await vi.advanceTimersByTimeAsync(0);
      signaling.receive({
        type: 'joined',
        roomId: 'room-1',
        peerId: 'alice',
        participants: [{ id: 'bob' }],
      });
      await joinPromise;

      const pc = (mediaAdapter.createPeerConnection as ReturnType<typeof vi.fn>).mock.results[0]
        .value as RTCPeerConnection & {
        restartIce: ReturnType<typeof vi.fn>;
        getStats: ReturnType<typeof vi.fn>;
      };
      pc.restartIce = vi.fn();

      // Simulate bob connected with an incoming video track
      (pc as { connectionState: RTCPeerConnectionState }).connectionState = 'connected';
      (pc.onconnectionstatechange as () => void)();
      (pc.ontrack as (ev: { track: MediaStreamTrack }) => void)({
        track: createMockTrack('video', 'remote-vid-1', 'remote'),
      });

      let framesDecoded = 100;
      let bytesReceived = 10_000;
      pc.getStats = vi.fn(async () => {
        const entries = new Map<string, unknown>([
          [
            'pair-1',
            {
              id: 'pair-1',
              type: 'candidate-pair',
              state: 'succeeded',
              nominated: true,
              localCandidateId: 'loc-1',
              remoteCandidateId: 'rem-1',
              currentRoundTripTime: 0.085,
            },
          ],
          ['loc-1', { id: 'loc-1', type: 'local-candidate', candidateType: 'relay' }],
          ['rem-1', { id: 'rem-1', type: 'remote-candidate', candidateType: 'srflx' }],
          [
            'in-vid',
            {
              id: 'in-vid',
              type: 'inbound-rtp',
              kind: 'video',
              bytesReceived,
              packetsReceived: 200,
              packetsLost: 2,
              jitter: 0.015,
              framesDecoded,
            },
          ],
        ]);
        return entries as unknown as RTCStatsReport;
      });

      const emitted: Array<{ pathType: string; rttMs: number | null; videoFrozen: boolean; quality: string }> = [];
      client.on('peerStats', (s) => emitted.push(s));

      // Tick 1: initial sample (framesDecoded=100)
      await vi.advanceTimersByTimeAsync(1000);
      expect(emitted[0]).toMatchObject({ pathType: 'relay', rttMs: 85, videoFrozen: false, quality: 'excellent' });

      // Tick 2 & Tick 3: framesDecoded stalls at 100 -> silent freeze detected -> restartIce() called
      bytesReceived += 2000;
      await vi.advanceTimersByTimeAsync(1000);
      expect(emitted[1].videoFrozen).toBe(false);

      await vi.advanceTimersByTimeAsync(1000);
      expect(emitted[2]).toMatchObject({ videoFrozen: true, quality: 'frozen' });
      expect(pc.restartIce).toHaveBeenCalledTimes(1);
      expect(client.getPeerStats('bob')?.quality).toBe('frozen');

      await client.leave();
    } finally {
      vi.useRealTimers();
    }
  });
});
