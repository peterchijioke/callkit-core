type EventHandler = (...args: never[]) => void;
declare class TypedEventEmitter<Events extends {
    [K in keyof Events]: EventHandler;
}> {
    private listeners;
    on<K extends keyof Events>(event: K, handler: Events[K]): () => void;
    once<K extends keyof Events>(event: K, handler: Events[K]): () => void;
    off<K extends keyof Events>(event: K, handler: Events[K]): void;
    protected emit<K extends keyof Events>(event: K, ...args: Parameters<Events[K]>): void;
    removeAllListeners(): void;
}

type CallState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'disconnected' | 'failed';
type SignalingState = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';
type TrackKind = 'audio' | 'video';
type CallMediaDeviceKind = 'audioinput' | 'videoinput' | 'audiooutput';
interface CallDeviceInfo {
    deviceId: string;
    kind: CallMediaDeviceKind;
    label: string;
    groupId?: string;
}
interface MediaConstraintsOptions {
    audio?: boolean | MediaTrackConstraints;
    video?: boolean | MediaTrackConstraints;
}
interface RemoteParticipantInfo {
    id: string;
    displayName?: string;
    metadata?: Record<string, unknown>;
    audioEnabled?: boolean;
    videoEnabled?: boolean;
}
interface Participant {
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
interface JoinOptions {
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
interface SelectedDevices {
    audioInputId: string | null;
    videoInputId: string | null;
    audioOutputId: string | null;
}
interface IceServerConfig {
    urls: string | string[];
    username?: string;
    credential?: string;
}
/**
 * Signaling protocol messages exchanged between client and server.
 */
type SignalMessage = {
    type: 'join';
    roomId: string;
    peerId: string;
    displayName?: string;
    metadata?: Record<string, unknown>;
    token?: string;
} | {
    type: 'joined';
    roomId: string;
    peerId: string;
    participants: RemoteParticipantInfo[];
    iceServers?: IceServerConfig[];
    sfuConfig?: Record<string, unknown>;
} | {
    type: 'leave';
    roomId: string;
    peerId: string;
} | {
    type: 'peer-joined';
    roomId: string;
    participant: RemoteParticipantInfo;
} | {
    type: 'peer-left';
    roomId: string;
    peerId: string;
} | {
    type: 'offer';
    roomId: string;
    from: string;
    to: string;
    sdp: RTCSessionDescriptionInit;
} | {
    type: 'answer';
    roomId: string;
    from: string;
    to: string;
    sdp: RTCSessionDescriptionInit;
} | {
    type: 'ice-candidate';
    roomId: string;
    from: string;
    to: string;
    candidate: RTCIceCandidateInit;
} | {
    type: 'media-state';
    roomId: string;
    peerId: string;
    audioEnabled: boolean;
    videoEnabled: boolean;
} | {
    type: 'sfu-signal';
    roomId: string;
    from: string;
    to?: string;
    action: string;
    payload: unknown;
} | {
    type: 'ping';
    timestamp?: number;
} | {
    type: 'pong';
    timestamp?: number;
} | {
    type: 'error';
    code: string;
    message: string;
};
type ConnectionPathType = 'direct' | 'relay' | 'unknown';
type PeerQuality = 'excellent' | 'good' | 'poor' | 'frozen';
interface PeerStats {
    peerId: string;
    timestamp: number;
    /** Whether media is flowing direct P2P (`host`/`srflx`) or via a TURN `relay`. */
    pathType: ConnectionPathType;
    /** Round-trip time in milliseconds, if reported by the active ICE candidate pair. */
    rttMs: number | null;
    /** Inbound jitter in milliseconds (worst of audio/video). */
    jitterMs: number | null;
    /** Inbound packet loss percentage (0-100) over the last polling interval. */
    packetLossPct: number | null;
    /** Combined inbound audio+video bitrate in kbps over the last polling interval. */
    inboundBitrateKbps: number | null;
    /** Total video frames decoded so far for this peer. */
    framesDecoded: number | null;
    /** `true` when video is enabled & connected but `framesDecoded` has stalled across intervals. */
    videoFrozen: boolean;
    /** Derived overall connection quality rating. */
    quality: PeerQuality;
}
interface CallClientEvents {
    stateChange: (state: CallState) => void;
    participantJoined: (participant: Participant) => void;
    participantUpdated: (participant: Participant) => void;
    participantLeft: (peerId: string) => void;
    localStreamUpdated: (stream: MediaStream | null) => void;
    trackSubscribed: (payload: {
        peerId: string;
        track: MediaStreamTrack;
        kind: TrackKind;
    }) => void;
    trackUnsubscribed: (payload: {
        peerId: string;
        kind: TrackKind;
    }) => void;
    devicesChanged: (devices: CallDeviceInfo[]) => void;
    selectedDevicesChanged: (devices: SelectedDevices) => void;
    peerStats: (stats: PeerStats) => void;
    error: (error: Error) => void;
}

/**
 * Platform abstraction over WebRTC & MediaDevices APIs.
 * Defaults to BrowserMediaAdapter on web; React Native injects ReactNativeMediaAdapter.
 */
interface MediaAdapter {
    getUserMedia(constraints: MediaConstraintsOptions): Promise<MediaStream>;
    enumerateDevices(): Promise<CallDeviceInfo[]>;
    createPeerConnection(config?: RTCConfiguration): RTCPeerConnection;
    createMediaStream(tracks?: MediaStreamTrack[]): MediaStream;
    onDeviceChange?(handler: () => void): () => void;
}
declare class BrowserMediaAdapter implements MediaAdapter {
    getUserMedia(constraints: MediaConstraintsOptions): Promise<MediaStream>;
    enumerateDevices(): Promise<CallDeviceInfo[]>;
    createPeerConnection(config?: RTCConfiguration): RTCPeerConnection;
    createMediaStream(tracks?: MediaStreamTrack[]): MediaStream;
    onDeviceChange(handler: () => void): () => void;
}

interface MediaControllerEvents {
    streamUpdated: (stream: MediaStream | null) => void;
    trackChanged: (payload: {
        kind: TrackKind;
        track: MediaStreamTrack | null;
    }) => void;
    muteStateChanged: (payload: {
        audioEnabled: boolean;
        videoEnabled: boolean;
    }) => void;
    devicesChanged: (devices: CallDeviceInfo[]) => void;
    selectedDevicesChanged: (selected: SelectedDevices) => void;
}
declare class MediaController extends TypedEventEmitter<MediaControllerEvents> {
    private readonly adapter;
    private stream;
    private audioTrack;
    private videoTrack;
    private devices;
    private selectedDevices;
    private unsubDeviceChange;
    constructor(adapter: MediaAdapter);
    get localStream(): MediaStream | null;
    get currentAudioTrack(): MediaStreamTrack | null;
    get currentVideoTrack(): MediaStreamTrack | null;
    get audioEnabled(): boolean;
    get videoEnabled(): boolean;
    get availableDevices(): CallDeviceInfo[];
    get currentSelectedDevices(): SelectedDevices;
    startLocalMedia(constraints?: MediaConstraintsOptions): Promise<MediaStream>;
    stopLocalMedia(): void;
    setAudioEnabled(enabled: boolean): boolean;
    toggleAudio(): boolean;
    setVideoEnabled(enabled: boolean): boolean;
    toggleVideo(): boolean;
    refreshDevices(): Promise<CallDeviceInfo[]>;
    switchAudioInput(deviceId: string): Promise<MediaStreamTrack>;
    switchVideoInput(deviceId: string): Promise<MediaStreamTrack>;
    setAudioOutput(deviceId: string): void;
    destroy(): void;
    private mergeDeviceId;
    private syncSelectedFromTracks;
}

/**
 * Transport-agnostic signaling contract.
 * Implement this interface to plug in WebSocket, Socket.IO, Supabase Realtime,
 * Firebase, Ably, or any custom messaging transport.
 */
interface SignalingAdapter {
    readonly state: SignalingState;
    connect(): Promise<void>;
    disconnect(): Promise<void>;
    send(message: SignalMessage): void;
    onMessage(handler: (message: SignalMessage) => void): () => void;
    onStateChange(handler: (state: SignalingState) => void): () => void;
}

interface MediaTransportContext {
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
interface MediaTransport {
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

interface CallClientOptions {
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
declare class CallClient extends TypedEventEmitter<CallClientEvents> {
    readonly media: MediaController;
    private readonly signaling;
    private readonly transport;
    private readonly mediaAdapter;
    private readonly defaultIceServers;
    private readonly statsIntervalMs;
    private readonly autoRestartIceOnFreeze;
    private _state;
    private _roomId;
    private _localPeerId;
    private participants;
    private latestPeerStats;
    private peerStatsSamples;
    private statsTimer;
    private unsubSignalMsg;
    private unsubSignalState;
    private joinResolver;
    private joinRejecter;
    private joinTimer;
    private lastJoinOptions;
    /** Serializes inbound signal handling so async handlers never interleave (e.g. offers during `joined`). */
    private signalQueue;
    /** Whether `transport.init()` has completed and the transport has not been torn down since. */
    private transportActive;
    private leaving;
    private rejoinPending;
    private rejoinRetries;
    private rejoinTimer;
    constructor(options: CallClientOptions);
    get state(): CallState;
    get roomId(): string | null;
    get localPeerId(): string | null;
    get localParticipant(): Participant | null;
    getParticipants(): Participant[];
    getRemoteParticipants(): Participant[];
    getParticipant(peerId: string): Participant | undefined;
    /** Returns the latest computed `PeerStats` for a remote peer, or all peers when omitted. */
    getPeerStats(peerId: string): PeerStats | undefined;
    getPeerStats(): Record<string, PeerStats>;
    /** Triggers an ICE restart on the underlying transport (if supported) for one or all peers. */
    restartIce(peerId?: string): void;
    join(options: JoinOptions): Promise<void>;
    /** Detects `leave()`/`destroy()` being called while `join()` was awaiting media or signaling. */
    private throwIfJoinAborted;
    leave(): Promise<void>;
    setAudioEnabled(enabled: boolean): boolean;
    toggleAudio(): boolean;
    setVideoEnabled(enabled: boolean): boolean;
    toggleVideo(): boolean;
    getDevices(): Promise<CallDeviceInfo[]>;
    getSelectedDevices(): SelectedDevices;
    switchAudioInput(deviceId: string): Promise<MediaStreamTrack>;
    switchVideoInput(deviceId: string): Promise<MediaStreamTrack>;
    setAudioOutput(deviceId: string): void;
    destroy(): Promise<void>;
    private bindMediaEvents;
    private bindSignalingEvents;
    private enqueue;
    private sendJoin;
    /** Re-join the room after a signaling reconnect, bounded by `joinTimeoutMs`. */
    private startRejoin;
    private handleRejoinError;
    private failCall;
    /** Destroys the media transport (peer connections / SFU session) but keeps room membership state. */
    private suspendTransport;
    private handleSignalMessage;
    private onJoined;
    private onPeerJoined;
    private onPeerLeft;
    private onRemoteMediaState;
    private handleRemoteTrack;
    private handleRemoteTrackRemoved;
    private handlePeerConnectionStateChange;
    private broadcastMediaState;
    private clearJoinTimer;
    private startStatsPolling;
    private stopStatsPolling;
    private pollPeerStats;
    private clearRejoinTimer;
    private cleanupRoom;
    private setState;
}

interface WebSocketLike {
    readonly readyState: number;
    send(data: string): void;
    close(code?: number, reason?: string): void;
    onopen: ((ev: unknown) => void) | null;
    onclose: ((ev: unknown) => void) | null;
    onerror: ((ev: unknown) => void) | null;
    onmessage: ((ev: {
        data: unknown;
    }) => void) | null;
}
type WebSocketConstructor = new (url: string, protocols?: string | string[]) => WebSocketLike;
interface WebSocketSignalingOptions {
    /** WebSocket server URL, e.g. `wss://signal.example.com/ws` */
    url: string;
    /** Optional subprotocols */
    protocols?: string | string[];
    /** Auto-reconnect when dropped unexpectedly. Defaults to `true`. */
    reconnect?: boolean;
    /** Maximum reconnect attempts. Defaults to `10`. */
    maxReconnectAttempts?: number;
    /** Base delay in ms for exponential backoff. Defaults to `1000`. */
    reconnectDelayMs?: number;
    /** Maximum backoff delay in ms. Defaults to `15000`. */
    maxReconnectDelayMs?: number;
    /** Heartbeat ping interval in ms (`0` to disable). Defaults to `25000`. */
    heartbeatIntervalMs?: number;
    /**
     * If no frame is received for this long, the socket is considered dead and a reconnect is forced.
     * Only enforced once the server has answered at least one heartbeat `ping` with a `pong`, so
     * servers that don't implement pong are never disconnected. Defaults to `2 * heartbeatIntervalMs + 5000`
     * (`0` to disable).
     */
    heartbeatTimeoutMs?: number;
    /** Maximum queued outbound messages while connecting/reconnecting. Defaults to `100`. */
    maxQueueSize?: number;
    /** Custom WebSocket constructor (useful for Node or React Native overrides). */
    WebSocketImpl?: WebSocketConstructor;
}
declare class WebSocketSignalingAdapter implements SignalingAdapter {
    private ws;
    private _state;
    private messageHandlers;
    private stateHandlers;
    private pendingQueue;
    private manualDisconnect;
    private reconnectAttempts;
    private reconnectTimer;
    private heartbeatTimer;
    private connectPromise;
    private lastFrameAt;
    private pongSeen;
    private readonly url;
    private readonly protocols?;
    private readonly reconnect;
    private readonly maxReconnectAttempts;
    private readonly reconnectDelayMs;
    private readonly maxReconnectDelayMs;
    private readonly heartbeatIntervalMs;
    private readonly heartbeatTimeoutMs;
    private readonly maxQueueSize;
    private readonly WebSocketImpl?;
    constructor(options: WebSocketSignalingOptions);
    get state(): SignalingState;
    connect(): Promise<void>;
    private handleSocketClosed;
    disconnect(): Promise<void>;
    send(message: SignalMessage): void;
    onMessage(handler: (message: SignalMessage) => void): () => void;
    onStateChange(handler: (state: SignalingState) => void): () => void;
    private setState;
    private flushQueue;
    private scheduleReconnect;
    private startHeartbeat;
    private stopHeartbeat;
    private clearTimers;
}

interface MeshTransportOptions {
    /**
     * Automatically call `RTCPeerConnection.restartIce()` when a peer connection transitions to
     * `failed` (e.g. after a network change). Defaults to `true`.
     */
    restartIceOnFailure?: boolean;
}
/**
 * Built-in WebRTC Mesh (P2P) transport using the Perfect Negotiation pattern.
 * Works out of the box for 1-to-1 and small group calls with zero media server overhead.
 */
declare class MeshTransport implements MediaTransport {
    readonly name = "mesh";
    private ctx;
    private peers;
    private localTracks;
    private readonly restartIceOnFailure;
    constructor(options?: MeshTransportOptions);
    init(context: MediaTransportContext): Promise<void>;
    handlePeerJoined(peerId: string): Promise<void>;
    handlePeerLeft(peerId: string): Promise<void>;
    handleSignal(message: SignalMessage): Promise<void>;
    publishTrack(track: MediaStreamTrack, kind: TrackKind): Promise<void>;
    unpublishTrack(kind: TrackKind): Promise<void>;
    replaceTrack(kind: TrackKind, track: MediaStreamTrack | null): Promise<void>;
    /**
     * Returns the raw WebRTC `RTCStatsReport` for a remote peer, or `null` if unavailable.
     */
    getStats(peerId: string): Promise<RTCStatsReport | null>;
    /**
     * Triggers ICE restart for a specific peer or all connected peers.
     */
    restartIce(peerId?: string): void;
    destroy(): Promise<void>;
    private createPeerEntry;
    private attachOrReplaceTrack;
    private handleSessionDescription;
    private handleIceCandidate;
    private flushIceCandidates;
    private closePeerEntry;
}

/**
 * Driver interface for plugging any SFU SDK (mediasoup-client, LiveKit, Pion, Janus, etc.)
 * into `@peterchijioke/callkit-core`'s `SfuTransport`.
 */
interface SfuDriver {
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
declare class SfuTransport implements MediaTransport {
    private readonly driver;
    readonly name: string;
    private ctx;
    constructor(driver: SfuDriver);
    init(context: MediaTransportContext): Promise<void>;
    handlePeerJoined(_peerId: string): Promise<void>;
    handlePeerLeft(peerId: string): Promise<void>;
    handleSignal(message: SignalMessage): Promise<void>;
    publishTrack(track: MediaStreamTrack, kind: TrackKind): Promise<void>;
    unpublishTrack(kind: TrackKind): Promise<void>;
    replaceTrack(kind: TrackKind, track: MediaStreamTrack | null): Promise<void>;
    destroy(): Promise<void>;
}

export { BrowserMediaAdapter, CallClient, type CallClientEvents, type CallClientOptions, type CallDeviceInfo, type CallMediaDeviceKind, type CallState, type ConnectionPathType, type IceServerConfig, type JoinOptions, type MediaAdapter, type MediaConstraintsOptions, MediaController, type MediaControllerEvents, type MediaTransport, type MediaTransportContext, MeshTransport, type MeshTransportOptions, type Participant, type PeerQuality, type PeerStats, type RemoteParticipantInfo, type SelectedDevices, type SfuDriver, SfuTransport, type SignalMessage, type SignalingAdapter, type SignalingState, type TrackKind, TypedEventEmitter, type WebSocketConstructor, type WebSocketLike, WebSocketSignalingAdapter, type WebSocketSignalingOptions };
