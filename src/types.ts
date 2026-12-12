export type CallState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'failed';

export type SignalingState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

export type TrackKind = 'audio' | 'video';

export type CallMediaDeviceKind = 'audioinput' | 'videoinput' | 'audiooutput';

export interface CallDeviceInfo {
  deviceId: string;
  kind: CallMediaDeviceKind;
  label: string;
  groupId?: string;
}

export interface MediaConstraintsOptions {
  audio?: boolean | MediaTrackConstraints;
  video?: boolean | MediaTrackConstraints;
}

export interface RemoteParticipantInfo {
  id: string;
  displayName?: string;
  metadata?: Record<string, unknown>;
  audioEnabled?: boolean;
  videoEnabled?: boolean;
}

export interface Participant {
  id: string;
  displayName?: string;
  metadata?: Record<string, unknown>;
  isLocal: boolean;
  audioEnabled: boolean;
  videoEnabled: boolean;
  audioTrack: MediaStreamTrack | null;
  videoTrack: MediaStreamTrack | null;
  stream: MediaStream | null;
  connectionState: RTCPeerConnectionState | 'connected';
}

export interface JoinOptions {
  roomId: string;
  peerId: string;
  displayName?: string;
  metadata?: Record<string, unknown>;
  token?: string;
  /** Initial media capture options. Defaults to `{ audio: true, video: true }`. Pass `false` to join without capturing local media. */
  media?: MediaConstraintsOptions | false;
  /** Maximum time in ms to wait for server `joined` confirmation. Defaults to `15000`. */
  joinTimeoutMs?: number;
}

export interface SelectedDevices {
  audioInputId: string | null;
  videoInputId: string | null;
  audioOutputId: string | null;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}

/**
 * Signaling protocol messages exchanged between client and server.
 */
export type SignalMessage =
  | {
      type: 'join';
      roomId: string;
      peerId: string;
      displayName?: string;
      metadata?: Record<string, unknown>;
      token?: string;
    }
  | {
      type: 'joined';
      roomId: string;
      peerId: string;
      participants: RemoteParticipantInfo[];
      iceServers?: IceServerConfig[];
      sfuConfig?: Record<string, unknown>;
    }
  | {
      type: 'leave';
      roomId: string;
      peerId: string;
    }
  | {
      type: 'peer-joined';
      roomId: string;
      participant: RemoteParticipantInfo;
    }
  | {
      type: 'peer-left';
      roomId: string;
      peerId: string;
    }
  | {
      type: 'offer';
      roomId: string;
      from: string;
      to: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'answer';
      roomId: string;
      from: string;
      to: string;
      sdp: RTCSessionDescriptionInit;
    }
  | {
      type: 'ice-candidate';
      roomId: string;
      from: string;
      to: string;
      candidate: RTCIceCandidateInit;
    }
  | {
      type: 'media-state';
      roomId: string;
      peerId: string;
      audioEnabled: boolean;
      videoEnabled: boolean;
    }
  | {
      type: 'sfu-signal';
      roomId: string;
      from: string;
      to?: string;
      action: string;
      payload: unknown;
    }
  | {
      type: 'ping';
      timestamp?: number;
    }
  | {
      type: 'pong';
      timestamp?: number;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    };

export interface CallClientEvents {
  stateChange: (state: CallState) => void;
  participantJoined: (participant: Participant) => void;
  participantUpdated: (participant: Participant) => void;
  participantLeft: (peerId: string) => void;
  localStreamUpdated: (stream: MediaStream | null) => void;
  trackSubscribed: (payload: { peerId: string; track: MediaStreamTrack; kind: TrackKind }) => void;
  trackUnsubscribed: (payload: { peerId: string; kind: TrackKind }) => void;
  devicesChanged: (devices: CallDeviceInfo[]) => void;
  selectedDevicesChanged: (devices: SelectedDevices) => void;
  error: (error: Error) => void;
}
