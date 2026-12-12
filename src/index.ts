export { CallClient, type CallClientOptions } from './CallClient';
export { TypedEventEmitter } from './events';

export type { SignalingAdapter } from './signaling/SignalingAdapter';
export {
  WebSocketSignalingAdapter,
  type WebSocketSignalingOptions,
  type WebSocketLike,
  type WebSocketConstructor,
} from './signaling/WebSocketSignalingAdapter';

export { BrowserMediaAdapter, type MediaAdapter } from './media/MediaAdapter';
export { MediaController, type MediaControllerEvents } from './media/MediaController';

export type { MediaTransport, MediaTransportContext } from './transport/MediaTransport';
export { MeshTransport, type MeshTransportOptions } from './transport/MeshTransport';
export { SfuTransport, type SfuDriver } from './transport/SfuTransport';

export type {
  CallState,
  SignalingState,
  TrackKind,
  CallMediaDeviceKind,
  CallDeviceInfo,
  MediaConstraintsOptions,
  RemoteParticipantInfo,
  Participant,
  JoinOptions,
  SelectedDevices,
  IceServerConfig,
  SignalMessage,
  ConnectionPathType,
  PeerQuality,
  PeerStats,
  CallClientEvents,
} from './types';
