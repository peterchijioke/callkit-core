import type { SignalMessage, TrackKind } from '../types';
import type { MediaTransport, MediaTransportContext } from './MediaTransport';

/**
 * Driver interface for plugging any SFU SDK (mediasoup-client, LiveKit, Pion, Janus, etc.)
 * into `@peterchijioke/callkit-core`'s `SfuTransport`.
 */
export interface SfuDriver {
  readonly name: string;
  connect(params: {
    roomId: string;
    localPeerId: string;
    sfuConfig?: Record<string, unknown>;
    sendSfuSignal: (action: string, payload: unknown, to?: string) => void;
    onRemoteTrack: (peerId: string, track: MediaStreamTrack, kind: TrackKind) => void;
    onRemoteTrackRemoved: (peerId: string, kind: TrackKind) => void;
    onConnectionStateChange?: (state: RTCPeerConnectionState) => void;
  }): Promise<void>;
  handleSfuSignal(action: string, payload: unknown, from: string): Promise<void>;
  publishTrack(track: MediaStreamTrack, kind: TrackKind): Promise<void>;
  unpublishTrack(kind: TrackKind): Promise<void>;
  replaceTrack(kind: TrackKind, track: MediaStreamTrack | null): Promise<void>;
  disconnect(): Promise<void>;
}

/**
 * SFU-ready MediaTransport implementation.
 * Routes `sfu-signal` protocol messages between the SignalingAdapter and any `SfuDriver`.
 */
export class SfuTransport implements MediaTransport {
  readonly name: string;
  private ctx: MediaTransportContext | null = null;

  constructor(private readonly driver: SfuDriver) {
    this.name = `sfu:${driver.name}`;
  }

  async init(context: MediaTransportContext): Promise<void> {
    this.ctx = context;
    await this.driver.connect({
      roomId: context.roomId,
      localPeerId: context.localPeerId,
      sfuConfig: context.sfuConfig,
      sendSfuSignal: (action, payload, to) => {
        context.sendSignal({
          type: 'sfu-signal',
          roomId: context.roomId,
          from: context.localPeerId,
          to,
          action,
          payload,
        });
      },
      onRemoteTrack: context.onRemoteTrack,
      onRemoteTrackRemoved: context.onRemoteTrackRemoved,
      onConnectionStateChange: (state) => {
        context.onPeerConnectionStateChange('sfu', state);
      },
    });
  }

  async handlePeerJoined(_peerId: string): Promise<void> {
    // SFU server pushes consumer notifications via `sfu-signal`
  }

  async handlePeerLeft(peerId: string): Promise<void> {
    this.ctx?.onRemoteTrackRemoved(peerId, 'audio');
    this.ctx?.onRemoteTrackRemoved(peerId, 'video');
  }

  async handleSignal(message: SignalMessage): Promise<void> {
    if (message.type !== 'sfu-signal') return;
    await this.driver.handleSfuSignal(message.action, message.payload, message.from);
  }

  async publishTrack(track: MediaStreamTrack, kind: TrackKind): Promise<void> {
    await this.driver.publishTrack(track, kind);
  }

  async unpublishTrack(kind: TrackKind): Promise<void> {
    await this.driver.unpublishTrack(kind);
  }

  async replaceTrack(kind: TrackKind, track: MediaStreamTrack | null): Promise<void> {
    await this.driver.replaceTrack(kind, track);
  }

  async destroy(): Promise<void> {
    await this.driver.disconnect();
    this.ctx = null;
  }
}
