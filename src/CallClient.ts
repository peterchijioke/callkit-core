import { TypedEventEmitter } from './events';
import { BrowserMediaAdapter, type MediaAdapter } from './media/MediaAdapter';
import { MediaController } from './media/MediaController';
import type { SignalingAdapter } from './signaling/SignalingAdapter';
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
}

const DEFAULT_ICE_SERVERS: IceServerConfig[] = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
];

export class CallClient extends TypedEventEmitter<CallClientEvents> {
  readonly media: MediaController;

  private readonly signaling: SignalingAdapter;
  private readonly transport: MediaTransport;
  private readonly mediaAdapter: MediaAdapter;
  private readonly defaultIceServers: IceServerConfig[];

  private _state: CallState = 'idle';
  private _roomId: string | null = null;
  private _localPeerId: string | null = null;
  private participants = new Map<string, Participant>();

  private unsubSignalMsg: (() => void) | null = null;
  private unsubSignalState: (() => void) | null = null;
  private joinResolver: (() => void) | null = null;
  private joinRejecter: ((err: Error) => void) | null = null;

  constructor(options: CallClientOptions) {
    super();
    this.signaling = options.signaling;
    this.transport = options.transport ?? new MeshTransport();
    this.mediaAdapter = options.mediaAdapter ?? new BrowserMediaAdapter();
    this.defaultIceServers = options.iceServers ?? DEFAULT_ICE_SERVERS;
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

  async join(options: JoinOptions): Promise<void> {
    if (this._state === 'connecting' || this._state === 'connected') {
      throw new Error('CallClient is already in a room. Call leave() before joining another.');
    }

    this._roomId = options.roomId;
    this._localPeerId = options.peerId;
    this.setState('connecting');

    try {
      if (options.media !== false) {
        const mediaOpts: MediaConstraintsOptions = options.media ?? { audio: true, video: true };
        await this.media.startLocalMedia(mediaOpts);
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

      const joinedPromise = new Promise<void>((resolve, reject) => {
        this.joinResolver = resolve;
        this.joinRejecter = reject;
      });

      this.signaling.send({
        type: 'join',
        roomId: options.roomId,
        peerId: options.peerId,
        displayName: options.displayName,
        metadata: options.metadata,
        token: options.token,
      });

      await joinedPromise;
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.setState('failed');
      this.emit('error', error);
      await this.cleanupRoom();
      throw error;
    }
  }

  async leave(): Promise<void> {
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
      if (this._state === 'connected') {
        void this.transport.replaceTrack(kind, track).catch((err) => {
          this.emit('error', err instanceof Error ? err : new Error(String(err)));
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
      void this.handleSignalMessage(message);
    });

    this.unsubSignalState = this.signaling.onStateChange((sigState) => {
      if (sigState === 'reconnecting' && this._state === 'connected') {
        this.setState('reconnecting');
      } else if (sigState === 'connected' && this._state === 'reconnecting') {
        this.setState('connected');
      }
    });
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
            this.joinRejecter(err);
            this.joinResolver = null;
            this.joinRejecter = null;
          } else {
            this.emit('error', err);
          }
          break;
        }
        default:
          break;
      }
    } catch (err) {
      this.emit('error', err instanceof Error ? err : new Error(String(err)));
    }
  }

  private async onJoined(
    message: Extract<SignalMessage, { type: 'joined' }>
  ): Promise<void> {
    if (!this._roomId || !this._localPeerId) return;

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

    if (this.media.currentAudioTrack) {
      await this.transport.publishTrack(this.media.currentAudioTrack, 'audio');
    }
    if (this.media.currentVideoTrack) {
      await this.transport.publishTrack(this.media.currentVideoTrack, 'video');
    }

    for (const remote of message.participants) {
      if (remote.id === this._localPeerId) continue;
      await this.onPeerJoined(remote);
    }

    this.setState('connected');
    if (this.joinResolver) {
      this.joinResolver();
      this.joinResolver = null;
      this.joinRejecter = null;
    }
  }

  private async onPeerJoined(info: RemoteParticipantInfo): Promise<void> {
    if (info.id === this._localPeerId) return;
    if (!this.participants.has(info.id)) {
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

  private async cleanupRoom(): Promise<void> {
    this.joinResolver = null;
    this.joinRejecter = null;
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
