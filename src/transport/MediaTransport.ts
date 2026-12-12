import type { IceServerConfig, SignalMessage, TrackKind } from '../types';
import type { MediaAdapter } from '../media/MediaAdapter';

export interface MediaTransportContext {
  roomId: string;
  localPeerId: string;
  iceServers: IceServerConfig[];
  sfuConfig?: Record<string, unknown>;
  mediaAdapter: MediaAdapter;
  sendSignal: (message: SignalMessage) => void;
  onRemoteTrack: (peerId: string, track: MediaStreamTrack, kind: TrackKind) => void;
  onRemoteTrackRemoved: (peerId: string, kind: TrackKind) => void;
  onPeerConnectionStateChange: (peerId: string, state: RTCPeerConnectionState) => void;
  onError: (error: Error) => void;
}

/**
 * Pluggable media transport contract.
 * Swap between `MeshTransport` (P2P) and `SfuTransport` (mediasoup, LiveKit, Pion, Janus, etc.)
 * without changing application code.
 */
export interface MediaTransport {
  readonly name: string;
  init(context: MediaTransportContext): Promise<void>;
  handlePeerJoined(peerId: string): Promise<void>;
  handlePeerLeft(peerId: string): Promise<void>;
  handleSignal(message: SignalMessage): Promise<void>;
  publishTrack(track: MediaStreamTrack, kind: TrackKind): Promise<void>;
  unpublishTrack(kind: TrackKind): Promise<void>;
  replaceTrack(kind: TrackKind, track: MediaStreamTrack | null): Promise<void>;
  /** Optional: returns raw WebRTC stats report for a remote peer (used for call quality telemetry). */
  getStats?(peerId: string): Promise<RTCStatsReport | null>;
  /** Optional: triggers ICE restart for a specific peer or all peers. */
  restartIce?(peerId?: string): void;
  destroy(): Promise<void>;
}
