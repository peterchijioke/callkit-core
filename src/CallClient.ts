import { TypedEventEmitter } from './events';
import { BrowserMediaAdapter, type MediaAdapter } from './media/MediaAdapter';
import { MediaController } from './media/MediaController';
import type { SignalingAdapter } from './signaling/SignalingAdapter';
import { computePeerStats, type PeerStatsSampleState } from './stats';
import type { MediaTransport } from './transport/MediaTransport';
import { MeshTransport } from './transport/MeshTransport';
import type {
  CallClientEvents,
  CallDeviceInfo,
  CallState,
  IceServerConfig,
  JoinOptions,
  MediaConstraintsOptions,
  Participant,
  PeerStats,
  RemoteParticipantInfo,
  SelectedDevices,
  SignalMessage,
  TrackKind,
} from './types';

export interface CallClientOptions {
  signaling: SignalingAdapter;
  /** Defaults to `MeshTransport`. Pass `new SfuTransport(driver)` or a custom `MediaTransport` for SFU rooms. */
  transport?: MediaTransport;
  /** Defaults to `BrowserMediaAdapter`. React Native passes `ReactNativeMediaAdapter`. */
  mediaAdapter?: MediaAdapter;
  /** Default ICE servers (STUN/TURN). Server-provided `iceServers` in `joined` merge on top of these. */
  iceServers?: IceServerConfig[];
  /** WebRTC `getStats()` polling interval in ms for `peerStats` events (`0` to disable). Defaults to `2000`. */
  statsIntervalMs?: number;
  /** Automatically call `transport.restartIce(peerId)` when a peer's video silently freezes. Defaults to `true`. */
  autoRestartIceOnFreeze?: boolean;
}

const DEFAULT_ICE_SERVERS: IceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

const DEFAULT_JOIN_TIMEOUT_MS = 15_000;
const DEFAULT_STATS_INTERVAL_MS = 2_000;
const FREEZE_RESTART_COOLDOWN_MS = 15_000;
/** Delay between re-join attempts while the server still holds our previous (stale) session. */
const REJOIN_RETRY_DELAY_MS = 2_000;
/** ~60s of retries: covers the default server heartbeat window for detecting the dead socket. */
const MAX_REJOIN_RETRIES = 30;
const FATAL_JOIN_ERROR_CODES = new Set(['UNAUTHORIZED', 'ROOM_FULL', 'INVALID_JOIN']);
const ABORTED_ERROR_NAME = 'CallAbortedError';

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}

export class CallClient extends TypedEventEmitter<CallClientEvents> {
  readonly media: MediaController;

  private readonly signaling: SignalingAdapter;
  private readonly transport: MediaTransport;
  private readonly mediaAdapter: MediaAdapter;
  private readonly defaultIceServers: IceServerConfig[];
  private readonly statsIntervalMs: number;
  private readonly autoRestartIceOnFreeze: boolean;

  private _state: CallState = 'idle';
  private _roomId: string | null = null;
  private _localPeerId: string | null = null;
  private participants = new Map<string, Participant>();
  private latestPeerStats = new Map<string, PeerStats>();
  private peerStatsSamples = new Map<string, PeerStatsSampleState>();
  private statsTimer: ReturnType<typeof setInterval> | null = null;

  private unsubSignalMsg: (() => void) | null = null;
  private unsubSignalState: (() => void) | null = null;
  private joinResolver: (() => void) | null = null;
  private joinRejecter: ((err: Error) => void) | null = null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;
  private lastJoinOptions: JoinOptions | null = null;

  /** Serializes inbound signal handling so async handlers never interleave (e.g. offers during `joined`). */
  private signalQueue: Promise<void> = Promise.resolve();
  /** Whether `transport.init()` has completed and the transport has not been torn down since. */
  private transportActive = false;
  private leaving = false;
  private rejoinPending = false;
  private rejoinRetries = 0;
  private rejoinTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: CallClientOptions) {
    super();
    this.signaling = options.signaling;
    this.transport = options.transport ?? new MeshTransport();
    this.mediaAdapter = options.mediaAdapter ?? new BrowserMediaAdapter();
    this.defaultIceServers = options.iceServers ?? DEFAULT_ICE_SERVERS;
    this.statsIntervalMs = options.statsIntervalMs ?? DEFAULT_STATS_INTERVAL_MS;
    this.autoRestartIceOnFreeze = options.autoRestartIceOnFreeze ?? true;
    this.media = new MediaController(this.mediaAdapter);

    this.bindMediaEvents();
    this.bindSignalingEvents();
  }

  get state(): CallState {
    return this._state;
  }

  get roomId(): string | null {
    return this._roomId;
  }

  get localPeerId(): string | null {
    return this._localPeerId;
  }

  get localParticipant(): Participant | null {
    if (!this._localPeerId) return null;
    return this.participants.get(this._localPeerId) ?? null;
  }

  getParticipants(): Participant[] {
    return Array.from(this.participants.values());
  }

  getRemoteParticipants(): Participant[] {
    return Array.from(this.participants.values()).filter((p) => !p.isLocal);
  }

  getParticipant(peerId: string): Participant | undefined {
    return this.participants.get(peerId);
  }

  /** Returns the latest computed `PeerStats` for a remote peer, or all peers when omitted. */
  getPeerStats(peerId: string): PeerStats | undefined;
  getPeerStats(): Record<string, PeerStats>;
  getPeerStats(peerId?: string): PeerStats | undefined | Record<string, PeerStats> {
    if (peerId !== undefined) {
      return this.latestPeerStats.get(peerId);
    }
    return Object.fromEntries(this.latestPeerStats.entries());
  }

  /** Triggers an ICE restart on the underlying transport (if supported) for one or all peers. */
  restartIce(peerId?: string): void {
    this.transport.restartIce?.(peerId);
  }

  async join(options: JoinOptions): Promise<void> {
    if (
      this._state === 'connecting' ||
      this._state === 'connected' ||
      this._state === 'reconnecting'
    ) {
      throw new Error('CallClient is already in a room. Call leave() before joining another.');
    }

    this._roomId = options.roomId;
    this._localPeerId = options.peerId;
    this.lastJoinOptions = options;
    this.setState('connecting');

    const joinTimeoutMs = options.joinTimeoutMs ?? DEFAULT_JOIN_TIMEOUT_MS;

    try {
      if (options.media !== false) {
        const mediaOpts: MediaConstraintsOptions = options.media ?? { audio: true, video: true };
        await this.media.startLocalMedia(mediaOpts);
        this.throwIfJoinAborted(options);
      }

      const localParticipant: Participant = {
        id: options.peerId,
        displayName: options.displayName,
        metadata: options.metadata,
        isLocal: true,
        audioEnabled: this.media.audioEnabled,
        videoEnabled: this.media.videoEnabled,
        audioTrack: this.media.currentAudioTrack,
        videoTrack: this.media.currentVideoTrack,
        stream: this.media.localStream,
        connectionState: 'connected',
      };
      this.participants.set(options.peerId, localParticipant);

      await this.signaling.connect();
      this.throwIfJoinAborted(options);

      const joinedPromise = new Promise<void>((resolve, reject) => {
        this.joinResolver = resolve;
        this.joinRejecter = reject;
        if (joinTimeoutMs > 0) {
          this.joinTimer = setTimeout(() => {
            this.joinTimer = null;
            this.joinResolver = null;
            this.joinRejecter = null;
            reject(new Error(`Timed out waiting to join room "${options.roomId}" after ${joinTimeoutMs}ms.`));
          }, joinTimeoutMs);
        }
      });

      this.sendJoin(options);

      await joinedPromise;
    } catch (err) {
      const error = toError(err);
      if (error.name === ABORTED_ERROR_NAME) {
        // leave()/destroy() was called mid-join: it owns cleanup and the final state.
        throw error;
      }
      this.setState('failed');
      this.emit('error', error);
      await this.cleanupRoom();
      throw error;
    }
  }

  /** Detects `leave()`/`destroy()` being called while `join()` was awaiting media or signaling. */
  private throwIfJoinAborted(options: JoinOptions): void {
    if (this.lastJoinOptions === options) return;
    if (this.lastJoinOptions === null) {
      // Media may have been captured after cleanup ran; release it.
      this.media.stopLocalMedia();
      this.participants.delete(options.peerId);
    }
    const aborted = new Error('Call left before join completed.');
    aborted.name = ABORTED_ERROR_NAME;
    throw aborted;
  }

  async leave(): Promise<void> {
    this.leaving = true;
    try {
      if (this._roomId && this._localPeerId && this.signaling.state === 'connected') {
        this.signaling.send({
          type: 'leave',
          roomId: this._roomId,
          peerId: this._localPeerId,
        });
      }

      await this.cleanupRoom();
      await this.signaling.disconnect();
      this.setState('disconnected');
    } finally {
      this.leaving = false;
    }
  }

  // --- Audio & Video Controls ---

  setAudioEnabled(enabled: boolean): boolean {
    const next = this.media.setAudioEnabled(enabled);
    this.broadcastMediaState();
    return next;
  }

  toggleAudio(): boolean {
    const next = this.media.toggleAudio();
    this.broadcastMediaState();
    return next;
  }

  setVideoEnabled(enabled: boolean): boolean {
    const next = this.media.setVideoEnabled(enabled);
    this.broadcastMediaState();
    return next;
  }

  toggleVideo(): boolean {
    const next = this.media.toggleVideo();
    this.broadcastMediaState();
    return next;
  }

  // --- Device Management ---

  async getDevices(): Promise<CallDeviceInfo[]> {
    return this.media.refreshDevices();
  }

  getSelectedDevices(): SelectedDevices {
    return this.media.currentSelectedDevices;
  }

  async switchAudioInput(deviceId: string): Promise<MediaStreamTrack> {
    return this.media.switchAudioInput(deviceId);
  }

  async switchVideoInput(deviceId: string): Promise<MediaStreamTrack> {
    return this.media.switchVideoInput(deviceId);
  }

  setAudioOutput(deviceId: string): void {
    this.media.setAudioOutput(deviceId);
  }

  async destroy(): Promise<void> {
    await this.leave();
    this.unsubSignalMsg?.();
    this.unsubSignalState?.();
    this.media.destroy();
    this.removeAllListeners();
  }

  // --- Internal Event Wiring ---

  private bindMediaEvents(): void {
    this.media.on('streamUpdated', (stream) => {
      const local = this.localParticipant;
      if (local) {
        const updated: Participant = {
          ...local,
          stream,
          audioTrack: this.media.currentAudioTrack,
          videoTrack: this.media.currentVideoTrack,
          audioEnabled: this.media.audioEnabled,
          videoEnabled: this.media.videoEnabled,
        };
        this.participants.set(local.id, updated);
        this.emit('participantUpdated', updated);
      }
      this.emit('localStreamUpdated', stream);
    });

    this.media.on('trackChanged', ({ kind, track }) => {
      if (this._state === 'connected' && this.transportActive) {
        void this.transport.replaceTrack(kind, track).catch((err) => {
          this.emit('error', toError(err));
        });
      }
    });

    this.media.on('muteStateChanged', ({ audioEnabled, videoEnabled }) => {
      const local = this.localParticipant;
      if (local) {
        const updated: Participant = { ...local, audioEnabled, videoEnabled };
        this.participants.set(local.id, updated);
        this.emit('participantUpdated', updated);
      }
    });

    this.media.on('devicesChanged', (devices) => {
      this.emit('devicesChanged', devices);
    });

    this.media.on('selectedDevicesChanged', (selected) => {
      this.emit('selectedDevicesChanged', selected);
    });
  }

  private bindSignalingEvents(): void {
    this.unsubSignalMsg = this.signaling.onMessage((message) => {
      this.enqueue(() => this.handleSignalMessage(message));
    });

    this.unsubSignalState = this.signaling.onStateChange((sigState) => {
      if (sigState === 'reconnecting' && this._state === 'connected') {
        this.setState('reconnecting');
        // The server drops our session (and notifies peers with `peer-left`) when the socket closes,
        // so the current peer connections / SFU session are dead. Tear them down now so stale
        // offers/candidates are not replayed, and rebuild them once we are re-joined.
        this.enqueue(() => this.suspendTransport());
      } else if (sigState === 'connected' && this._state === 'reconnecting' && this.lastJoinOptions) {
        this.rejoinRetries = 0;
        this.startRejoin();
      } else if (
        sigState === 'disconnected' &&
        !this.leaving &&
        (this._state === 'reconnecting' || this._state === 'connected')
      ) {
        // The signaling adapter gave up reconnecting; don't leave the call stuck in `reconnecting`.
        void this.failCall(new Error('Signaling connection lost and could not be re-established.'));
      }
    });
  }

  private enqueue(task: () => Promise<void>): void {
    this.signalQueue = this.signalQueue.then(task).catch((err) => {
      this.emit('error', toError(err));
    });
  }

  private sendJoin(options: JoinOptions): void {
    this.signaling.send({
      type: 'join',
      roomId: options.roomId,
      peerId: options.peerId,
      displayName: options.displayName,
      metadata: options.metadata,
      token: options.token,
    });
  }

  /** Re-join the room after a signaling reconnect, bounded by `joinTimeoutMs`. */
  private startRejoin(): void {
    const opts = this.lastJoinOptions;
    if (!opts) return;
    this.rejoinPending = true;
    this.clearRejoinTimer();
    this.clearJoinTimer();
    const timeoutMs = opts.joinTimeoutMs ?? DEFAULT_JOIN_TIMEOUT_MS;
    if (timeoutMs > 0) {
      this.joinTimer = setTimeout(() => {
        this.joinTimer = null;
        if (this.rejoinPending) {
          void this.failCall(
            new Error(`Timed out re-joining room "${opts.roomId}" after ${timeoutMs}ms.`)
          );
        }
      }, timeoutMs);
    }
    this.sendJoin(opts);
  }

  private handleRejoinError(code: string, err: Error): void {
    if (code === 'PEER_ID_IN_USE' && this.rejoinRetries < MAX_REJOIN_RETRIES) {
      // The server has not yet noticed our previous socket died; retry shortly.
      this.rejoinRetries += 1;
      this.clearJoinTimer();
      this.clearRejoinTimer();
      this.rejoinTimer = setTimeout(() => {
        this.rejoinTimer = null;
        if (this._state === 'reconnecting' && this.signaling.state === 'connected') {
          this.startRejoin();
        }
      }, REJOIN_RETRY_DELAY_MS);
      return;
    }
    if (code === 'PEER_ID_IN_USE' || FATAL_JOIN_ERROR_CODES.has(code)) {
      void this.failCall(err);
      return;
    }
    this.emit('error', err);
  }

  private async failCall(error: Error): Promise<void> {
    if (this._state === 'failed' || this._state === 'disconnected' || this._state === 'idle') return;
    this.setState('failed');
    this.emit('error', error);
    await this.cleanupRoom();
    // Stop any further automatic reconnect attempts for this session.
    this.leaving = true;
    try {
      await this.signaling.disconnect();
    } finally {
      this.leaving = false;
    }
  }

  /** Destroys the media transport (peer connections / SFU session) but keeps room membership state. */
  private async suspendTransport(): Promise<void> {
    this.stopStatsPolling();
    if (!this.transportActive) return;
    this.transportActive = false;
    await this.transport.destroy();
    for (const participant of Array.from(this.participants.values())) {
      if (participant.isLocal) continue;
      const updated: Participant = {
        ...participant,
        audioTrack: null,
        videoTrack: null,
        stream: null,
        connectionState: 'disconnected',
      };
      this.participants.set(participant.id, updated);
      this.emit('participantUpdated', updated);
    }
  }

  private async handleSignalMessage(message: SignalMessage): Promise<void> {
    try {
      switch (message.type) {
        case 'joined':
          await this.onJoined(message);
          break;
        case 'peer-joined':
          await this.onPeerJoined(message.participant);
          break;
        case 'peer-left':
          await this.onPeerLeft(message.peerId);
          break;
        case 'media-state':
          this.onRemoteMediaState(message.peerId, message.audioEnabled, message.videoEnabled);
          break;
        case 'offer':
        case 'answer':
        case 'ice-candidate':
        case 'sfu-signal':
          await this.transport.handleSignal(message);
          break;
        case 'error': {
          const err = new Error(`[${message.code}] ${message.message}`);
          if (this.joinRejecter) {
            this.clearJoinTimer();
            this.joinRejecter(err);
            this.joinResolver = null;
            this.joinRejecter = null;
          } else if (this.rejoinPending) {
            this.handleRejoinError(message.code, err);
          } else {
            this.emit('error', err);
          }
          break;
        }
        default:
          break;
      }
    } catch (err) {
      this.emit('error', toError(err));
    }
  }

  private async onJoined(
    message: Extract<SignalMessage, { type: 'joined' }>
  ): Promise<void> {
    if (!this._roomId || !this._localPeerId) return;
    if (message.roomId !== this._roomId) return;

    const isRejoin = this._state === 'reconnecting';
    if (isRejoin) {
      this.rejoinPending = false;
      this.rejoinRetries = 0;
      this.clearRejoinTimer();
    }

    // Defensive: never init a transport twice without tearing it down first.
    await this.suspendTransport();

    const iceServers =
      message.iceServers && message.iceServers.length > 0
        ? message.iceServers
        : this.defaultIceServers;

    await this.transport.init({
      roomId: this._roomId,
      localPeerId: this._localPeerId,
      iceServers,
      sfuConfig: message.sfuConfig,
      mediaAdapter: this.mediaAdapter,
      sendSignal: (msg) => this.signaling.send(msg),
      onRemoteTrack: (peerId, track, kind) => this.handleRemoteTrack(peerId, track, kind),
      onRemoteTrackRemoved: (peerId, kind) => this.handleRemoteTrackRemoved(peerId, kind),
      onPeerConnectionStateChange: (peerId, state) =>
        this.handlePeerConnectionStateChange(peerId, state),
      onError: (err) => this.emit('error', err),
    });
    this.transportActive = true;

    if (this.media.currentAudioTrack) {
      await this.transport.publishTrack(this.media.currentAudioTrack, 'audio');
    }
    if (this.media.currentVideoTrack) {
      await this.transport.publishTrack(this.media.currentVideoTrack, 'video');
    }

    if (isRejoin) {
      // Reconcile presence: drop anyone who left while we were disconnected.
      const present = new Set(message.participants.map((p) => p.id));
      for (const participant of this.getRemoteParticipants()) {
        if (!present.has(participant.id)) {
          this.participants.delete(participant.id);
          this.emit('participantLeft', participant.id);
        }
      }
    }

    for (const remote of message.participants) {
      if (remote.id === this._localPeerId) continue;
      await this.onPeerJoined(remote);
    }

    this.setState('connected');
    this.startStatsPolling();
    this.clearJoinTimer();
    if (this.joinResolver) {
      this.joinResolver();
      this.joinResolver = null;
      this.joinRejecter = null;
    }

    // The server assumes audio/video are enabled on join; publish our real mute state.
    this.broadcastMediaState();
  }

  private async onPeerJoined(info: RemoteParticipantInfo): Promise<void> {
    if (info.id === this._localPeerId) return;
    const existing = this.participants.get(info.id);
    if (existing) {
      const updated: Participant = {
        ...existing,
        displayName: info.displayName ?? existing.displayName,
        metadata: info.metadata ?? existing.metadata,
        audioEnabled: info.audioEnabled ?? existing.audioEnabled,
        videoEnabled: info.videoEnabled ?? existing.videoEnabled,
      };
      this.participants.set(info.id, updated);
      this.emit('participantUpdated', updated);
    } else {
      const participant: Participant = {
        id: info.id,
        displayName: info.displayName,
        metadata: info.metadata,
        isLocal: false,
        audioEnabled: info.audioEnabled ?? true,
        videoEnabled: info.videoEnabled ?? true,
        audioTrack: null,
        videoTrack: null,
        stream: null,
        connectionState: 'new',
      };
      this.participants.set(info.id, participant);
      this.emit('participantJoined', participant);
    }
    await this.transport.handlePeerJoined(info.id);
  }

  private async onPeerLeft(peerId: string): Promise<void> {
    await this.transport.handlePeerLeft(peerId);
    this.latestPeerStats.delete(peerId);
    this.peerStatsSamples.delete(peerId);
    if (this.participants.delete(peerId)) {
      this.emit('participantLeft', peerId);
    }
  }

  private onRemoteMediaState(peerId: string, audioEnabled: boolean, videoEnabled: boolean): void {
    const existing = this.participants.get(peerId);
    if (!existing) return;
    const updated: Participant = { ...existing, audioEnabled, videoEnabled };
    this.participants.set(peerId, updated);
    this.emit('participantUpdated', updated);
  }

  private handleRemoteTrack(peerId: string, track: MediaStreamTrack, kind: TrackKind): void {
    let participant = this.participants.get(peerId);
    const isNew = !participant;
    if (!participant) {
      participant = {
        id: peerId,
        isLocal: false,
        audioEnabled: true,
        videoEnabled: true,
        audioTrack: null,
        videoTrack: null,
        stream: null,
        connectionState: 'connected',
      };
    }

    const audioTrack = kind === 'audio' ? track : participant.audioTrack;
    const videoTrack = kind === 'video' ? track : participant.videoTrack;
    const tracks = [audioTrack, videoTrack].filter((t): t is MediaStreamTrack => t !== null);
    const stream = tracks.length > 0 ? this.mediaAdapter.createMediaStream(tracks) : null;

    const updated: Participant = {
      ...participant,
      audioTrack,
      videoTrack,
      stream,
    };

    this.participants.set(peerId, updated);
    if (isNew) {
      this.emit('participantJoined', updated);
    }
    this.emit('trackSubscribed', { peerId, track, kind });
    this.emit('participantUpdated', updated);
  }

  private handleRemoteTrackRemoved(peerId: string, kind: TrackKind): void {
    const participant = this.participants.get(peerId);
    if (!participant) return;

    const audioTrack = kind === 'audio' ? null : participant.audioTrack;
    const videoTrack = kind === 'video' ? null : participant.videoTrack;
    const tracks = [audioTrack, videoTrack].filter((t): t is MediaStreamTrack => t !== null);
    const stream = tracks.length > 0 ? this.mediaAdapter.createMediaStream(tracks) : null;

    const updated: Participant = {
      ...participant,
      audioTrack,
      videoTrack,
      stream,
    };

    this.participants.set(peerId, updated);
    this.emit('trackUnsubscribed', { peerId, kind });
    this.emit('participantUpdated', updated);
  }

  private handlePeerConnectionStateChange(peerId: string, state: RTCPeerConnectionState): void {
    const participant = this.participants.get(peerId);
    if (!participant) return;
    const updated: Participant = { ...participant, connectionState: state };
    this.participants.set(peerId, updated);
    this.emit('participantUpdated', updated);
  }

  private broadcastMediaState(): void {
    if (!this._roomId || !this._localPeerId || this._state !== 'connected') return;
    this.signaling.send({
      type: 'media-state',
      roomId: this._roomId,
      peerId: this._localPeerId,
      audioEnabled: this.media.audioEnabled,
      videoEnabled: this.media.videoEnabled,
    });
  }

  private clearJoinTimer(): void {
    if (this.joinTimer) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }
  }

  private startStatsPolling(): void {
    this.stopStatsPolling();
    if (this.statsIntervalMs <= 0 || typeof this.transport.getStats !== 'function') return;
    this.statsTimer = setInterval(() => {
      void this.pollPeerStats();
    }, this.statsIntervalMs);
  }

  private stopStatsPolling(): void {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }

  private async pollPeerStats(): Promise<void> {
    if (this._state !== 'connected' || !this.transportActive || typeof this.transport.getStats !== 'function') {
      return;
    }
    const remotes = this.getRemoteParticipants();
    if (remotes.length === 0) return;

    const now = Date.now();
    await Promise.all(
      remotes.map(async (participant) => {
        const report = await this.transport.getStats?.(participant.id);
        if (!report) return;
        const prev = this.peerStatsSamples.get(participant.id);
        const { stats, nextState } = computePeerStats(participant, report, prev, now);

        if (
          stats.videoFrozen &&
          this.autoRestartIceOnFreeze &&
          now - nextState.lastRestartAt >= FREEZE_RESTART_COOLDOWN_MS &&
          typeof this.transport.restartIce === 'function'
        ) {
          nextState.lastRestartAt = now;
          this.transport.restartIce(participant.id);
        }

        this.peerStatsSamples.set(participant.id, nextState);
        this.latestPeerStats.set(participant.id, stats);
        this.emit('peerStats', stats);
      })
    );
  }

  private clearRejoinTimer(): void {
    if (this.rejoinTimer) {
      clearTimeout(this.rejoinTimer);
      this.rejoinTimer = null;
    }
  }

  private async cleanupRoom(): Promise<void> {
    this.stopStatsPolling();
    this.latestPeerStats.clear();
    this.peerStatsSamples.clear();
    this.clearJoinTimer();
    this.clearRejoinTimer();
    this.rejoinPending = false;
    this.rejoinRetries = 0;
    if (this.joinRejecter) {
      const aborted = new Error('Call left before join completed.');
      aborted.name = ABORTED_ERROR_NAME;
      this.joinRejecter(aborted);
    }
    this.joinResolver = null;
    this.joinRejecter = null;
    this.lastJoinOptions = null;
    this.transportActive = false;
    await this.transport.destroy();
    this.media.stopLocalMedia();
    this.participants.clear();
    this._roomId = null;
    this._localPeerId = null;
  }

  private setState(next: CallState): void {
    if (this._state === next) return;
    this._state = next;
    this.emit('stateChange', next);
  }
}
