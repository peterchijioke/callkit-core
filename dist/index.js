"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// src/index.ts
var index_exports = {};
__export(index_exports, {
  BrowserMediaAdapter: () => BrowserMediaAdapter,
  CallClient: () => CallClient,
  MediaController: () => MediaController,
  MeshTransport: () => MeshTransport,
  SfuTransport: () => SfuTransport,
  TypedEventEmitter: () => TypedEventEmitter,
  WebSocketSignalingAdapter: () => WebSocketSignalingAdapter
});
module.exports = __toCommonJS(index_exports);

// src/events.ts
var TypedEventEmitter = class {
  listeners = /* @__PURE__ */ new Map();
  on(event, handler) {
    let set = this.listeners.get(event);
    if (!set) {
      set = /* @__PURE__ */ new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
    return () => this.off(event, handler);
  }
  once(event, handler) {
    const wrapper = ((...args) => {
      this.off(event, wrapper);
      handler(...args);
    });
    return this.on(event, wrapper);
  }
  off(event, handler) {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) {
      this.listeners.delete(event);
    }
  }
  emit(event, ...args) {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const handler of Array.from(set)) {
      handler(...args);
    }
  }
  removeAllListeners() {
    this.listeners.clear();
  }
};

// src/media/MediaAdapter.ts
var VALID_KINDS = /* @__PURE__ */ new Set(["audioinput", "videoinput", "audiooutput"]);
var BrowserMediaAdapter = class {
  async getUserMedia(constraints) {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      throw new Error("navigator.mediaDevices.getUserMedia is not available in this environment.");
    }
    return navigator.mediaDevices.getUserMedia(constraints);
  }
  async enumerateDevices() {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter((d) => VALID_KINDS.has(d.kind)).map((d, idx) => ({
      deviceId: d.deviceId,
      kind: d.kind,
      label: d.label || `${d.kind} ${idx + 1}`,
      groupId: d.groupId
    }));
  }
  createPeerConnection(config) {
    if (typeof RTCPeerConnection === "undefined") {
      throw new Error("RTCPeerConnection is not available in this environment.");
    }
    return new RTCPeerConnection(config);
  }
  createMediaStream(tracks) {
    if (typeof MediaStream === "undefined") {
      throw new Error("MediaStream is not available in this environment.");
    }
    return tracks ? new MediaStream(tracks) : new MediaStream();
  }
  onDeviceChange(handler) {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.addEventListener) {
      return () => {
      };
    }
    navigator.mediaDevices.addEventListener("devicechange", handler);
    return () => {
      navigator.mediaDevices.removeEventListener("devicechange", handler);
    };
  }
};

// src/media/MediaController.ts
var MediaController = class extends TypedEventEmitter {
  constructor(adapter) {
    super();
    this.adapter = adapter;
    if (this.adapter.onDeviceChange) {
      this.unsubDeviceChange = this.adapter.onDeviceChange(() => {
        void this.refreshDevices();
      });
    }
  }
  adapter;
  stream = null;
  audioTrack = null;
  videoTrack = null;
  devices = [];
  selectedDevices = {
    audioInputId: null,
    videoInputId: null,
    audioOutputId: null
  };
  unsubDeviceChange = null;
  get localStream() {
    return this.stream;
  }
  get currentAudioTrack() {
    return this.audioTrack;
  }
  get currentVideoTrack() {
    return this.videoTrack;
  }
  get audioEnabled() {
    return Boolean(this.audioTrack && this.audioTrack.enabled);
  }
  get videoEnabled() {
    return Boolean(this.videoTrack && this.videoTrack.enabled);
  }
  get availableDevices() {
    return this.devices;
  }
  get currentSelectedDevices() {
    return { ...this.selectedDevices };
  }
  async startLocalMedia(constraints = { audio: true, video: true }) {
    this.stopLocalMedia();
    const resolvedConstraints = {
      audio: this.mergeDeviceId(constraints.audio, this.selectedDevices.audioInputId),
      video: this.mergeDeviceId(constraints.video, this.selectedDevices.videoInputId)
    };
    const captured = await this.adapter.getUserMedia(resolvedConstraints);
    this.stream = captured;
    this.audioTrack = captured.getAudioTracks()[0] ?? null;
    this.videoTrack = captured.getVideoTracks()[0] ?? null;
    this.syncSelectedFromTracks();
    await this.refreshDevices();
    this.emit("streamUpdated", this.stream);
    this.emit("muteStateChanged", {
      audioEnabled: this.audioEnabled,
      videoEnabled: this.videoEnabled
    });
    return captured;
  }
  stopLocalMedia() {
    if (this.audioTrack) {
      this.audioTrack.stop();
      this.audioTrack = null;
    }
    if (this.videoTrack) {
      this.videoTrack.stop();
      this.videoTrack = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
      this.emit("streamUpdated", null);
    }
    this.emit("muteStateChanged", { audioEnabled: false, videoEnabled: false });
  }
  setAudioEnabled(enabled) {
    if (!this.audioTrack) return false;
    this.audioTrack.enabled = enabled;
    this.emit("muteStateChanged", {
      audioEnabled: this.audioEnabled,
      videoEnabled: this.videoEnabled
    });
    return this.audioEnabled;
  }
  toggleAudio() {
    return this.setAudioEnabled(!this.audioEnabled);
  }
  setVideoEnabled(enabled) {
    if (!this.videoTrack) return false;
    this.videoTrack.enabled = enabled;
    this.emit("muteStateChanged", {
      audioEnabled: this.audioEnabled,
      videoEnabled: this.videoEnabled
    });
    return this.videoEnabled;
  }
  toggleVideo() {
    return this.setVideoEnabled(!this.videoEnabled);
  }
  async refreshDevices() {
    this.devices = await this.adapter.enumerateDevices();
    this.emit("devicesChanged", this.devices);
    return this.devices;
  }
  async switchAudioInput(deviceId) {
    const newStream = await this.adapter.getUserMedia({
      audio: { deviceId: { exact: deviceId } },
      video: false
    });
    const nextTrack = newStream.getAudioTracks()[0];
    if (!nextTrack) {
      throw new Error(`No audio track returned for deviceId "${deviceId}".`);
    }
    const wasEnabled = this.audioTrack ? this.audioTrack.enabled : true;
    nextTrack.enabled = wasEnabled;
    if (this.audioTrack) {
      this.stream?.removeTrack(this.audioTrack);
      this.audioTrack.stop();
    }
    if (!this.stream) {
      this.stream = this.adapter.createMediaStream([nextTrack]);
    } else {
      this.stream.addTrack(nextTrack);
    }
    this.audioTrack = nextTrack;
    this.selectedDevices = { ...this.selectedDevices, audioInputId: deviceId };
    this.emit("selectedDevicesChanged", this.currentSelectedDevices);
    this.emit("trackChanged", { kind: "audio", track: nextTrack });
    this.emit("streamUpdated", this.stream);
    return nextTrack;
  }
  async switchVideoInput(deviceId) {
    const newStream = await this.adapter.getUserMedia({
      audio: false,
      video: { deviceId: { exact: deviceId } }
    });
    const nextTrack = newStream.getVideoTracks()[0];
    if (!nextTrack) {
      throw new Error(`No video track returned for deviceId "${deviceId}".`);
    }
    const wasEnabled = this.videoTrack ? this.videoTrack.enabled : true;
    nextTrack.enabled = wasEnabled;
    if (this.videoTrack) {
      this.stream?.removeTrack(this.videoTrack);
      this.videoTrack.stop();
    }
    if (!this.stream) {
      this.stream = this.adapter.createMediaStream([nextTrack]);
    } else {
      this.stream.addTrack(nextTrack);
    }
    this.videoTrack = nextTrack;
    this.selectedDevices = { ...this.selectedDevices, videoInputId: deviceId };
    this.emit("selectedDevicesChanged", this.currentSelectedDevices);
    this.emit("trackChanged", { kind: "video", track: nextTrack });
    this.emit("streamUpdated", this.stream);
    return nextTrack;
  }
  setAudioOutput(deviceId) {
    this.selectedDevices = { ...this.selectedDevices, audioOutputId: deviceId };
    this.emit("selectedDevicesChanged", this.currentSelectedDevices);
  }
  destroy() {
    this.unsubDeviceChange?.();
    this.unsubDeviceChange = null;
    this.stopLocalMedia();
    this.removeAllListeners();
  }
  mergeDeviceId(constraint, deviceId) {
    if (!deviceId || constraint === false || constraint === void 0) {
      return constraint;
    }
    if (constraint === true) {
      return { deviceId: { ideal: deviceId } };
    }
    if (constraint.deviceId) {
      return constraint;
    }
    return { ...constraint, deviceId: { ideal: deviceId } };
  }
  syncSelectedFromTracks() {
    const audioId = this.audioTrack?.getSettings?.()?.deviceId ?? this.selectedDevices.audioInputId;
    const videoId = this.videoTrack?.getSettings?.()?.deviceId ?? this.selectedDevices.videoInputId;
    this.selectedDevices = {
      ...this.selectedDevices,
      audioInputId: audioId || null,
      videoInputId: videoId || null
    };
    this.emit("selectedDevicesChanged", this.currentSelectedDevices);
  }
};

// src/stats.ts
function computePeerStats(participant, report, prev, now) {
  const byId = /* @__PURE__ */ new Map();
  const records = [];
  report.forEach((raw) => {
    const rec = raw;
    records.push(rec);
    if (rec.id) byId.set(rec.id, rec);
  });
  let selectedPairId;
  for (const rec of records) {
    if (rec.type === "transport" && rec.selectedCandidatePairId) {
      selectedPairId = rec.selectedCandidatePairId;
      break;
    }
  }
  let activePair = selectedPairId ? byId.get(selectedPairId) : void 0;
  if (!activePair) {
    activePair = records.find(
      (r) => r.type === "candidate-pair" && r.state === "succeeded" && (r.nominated || r.selected)
    );
  }
  if (!activePair) {
    activePair = records.find((r) => r.type === "candidate-pair" && r.state === "succeeded");
  }
  let pathType = "unknown";
  let rttMs = null;
  if (activePair) {
    if (typeof activePair.currentRoundTripTime === "number" && Number.isFinite(activePair.currentRoundTripTime)) {
      rttMs = Math.round(activePair.currentRoundTripTime * 1e3);
    }
    const localCand = activePair.localCandidateId ? byId.get(activePair.localCandidateId) : void 0;
    const remoteCand = activePair.remoteCandidateId ? byId.get(activePair.remoteCandidateId) : void 0;
    if (localCand?.candidateType === "relay" || remoteCand?.candidateType === "relay") {
      pathType = "relay";
    } else if (localCand?.candidateType || remoteCand?.candidateType) {
      pathType = "direct";
    }
  }
  let totalBytes = 0;
  let totalPacketsReceived = 0;
  let totalPacketsLost = 0;
  let worstJitterMs = null;
  let framesDecoded = null;
  for (const rec of records) {
    if (rec.type !== "inbound-rtp") continue;
    const kind = rec.kind ?? rec.mediaType;
    if (kind !== "audio" && kind !== "video") continue;
    if (typeof rec.bytesReceived === "number") totalBytes += rec.bytesReceived;
    if (typeof rec.packetsReceived === "number") totalPacketsReceived += rec.packetsReceived;
    if (typeof rec.packetsLost === "number") totalPacketsLost += Math.max(0, rec.packetsLost);
    if (typeof rec.jitter === "number" && Number.isFinite(rec.jitter)) {
      const ms = Math.round(rec.jitter * 1e3);
      worstJitterMs = worstJitterMs === null ? ms : Math.max(worstJitterMs, ms);
    }
    if (kind === "video" && typeof rec.framesDecoded === "number") {
      framesDecoded = rec.framesDecoded;
    }
  }
  let inboundBitrateKbps = null;
  let packetLossPct = null;
  if (prev && now > prev.timestamp) {
    const dtSec = (now - prev.timestamp) / 1e3;
    const dBytes = Math.max(0, totalBytes - prev.bytesReceived);
    inboundBitrateKbps = Math.round(dBytes * 8 / dtSec / 1e3);
    const dRecv = Math.max(0, totalPacketsReceived - prev.packetsReceived);
    const dLost = Math.max(0, totalPacketsLost - prev.packetsLost);
    const dTotal = dRecv + dLost;
    packetLossPct = dTotal > 0 ? Number((dLost / dTotal * 100).toFixed(1)) : 0;
  }
  const expectingVideo = participant.connectionState === "connected" && participant.videoEnabled && participant.videoTrack !== null;
  let stalledTicks = 0;
  if (expectingVideo && framesDecoded !== null && prev && prev.framesDecoded !== null) {
    if (framesDecoded <= prev.framesDecoded) {
      stalledTicks = prev.stalledTicks + 1;
    }
  }
  const videoFrozen = stalledTicks >= 2;
  let quality = "excellent";
  if (videoFrozen) {
    quality = "frozen";
  } else if (rttMs !== null && rttMs > 300 || packetLossPct !== null && packetLossPct >= 5 || worstJitterMs !== null && worstJitterMs > 60) {
    quality = "poor";
  } else if (rttMs !== null && rttMs > 150 || packetLossPct !== null && packetLossPct >= 2 || worstJitterMs !== null && worstJitterMs > 30) {
    quality = "good";
  }
  const nextState = {
    timestamp: now,
    bytesReceived: totalBytes,
    packetsReceived: totalPacketsReceived,
    packetsLost: totalPacketsLost,
    framesDecoded,
    stalledTicks,
    lastRestartAt: prev?.lastRestartAt ?? 0
  };
  const stats = {
    peerId: participant.id,
    timestamp: now,
    pathType,
    rttMs,
    jitterMs: worstJitterMs,
    packetLossPct,
    inboundBitrateKbps,
    framesDecoded,
    videoFrozen,
    quality
  };
  return { stats, nextState };
}

// src/transport/MeshTransport.ts
var MeshTransport = class {
  name = "mesh";
  ctx = null;
  peers = /* @__PURE__ */ new Map();
  localTracks = {};
  restartIceOnFailure;
  constructor(options = {}) {
    this.restartIceOnFailure = options.restartIceOnFailure ?? true;
  }
  async init(context) {
    this.ctx = context;
  }
  async handlePeerJoined(peerId) {
    if (!this.ctx || peerId === this.ctx.localPeerId) return;
    if (this.peers.has(peerId)) return;
    this.createPeerEntry(peerId);
  }
  async handlePeerLeft(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    this.closePeerEntry(entry);
    this.peers.delete(peerId);
  }
  async handleSignal(message) {
    if (!this.ctx) return;
    if (message.type === "offer" || message.type === "answer") {
      const entry = this.peers.get(message.from) ?? this.createPeerEntry(message.from);
      await this.handleSessionDescription(entry, message.sdp);
      return;
    }
    if (message.type === "ice-candidate") {
      const entry = this.peers.get(message.from) ?? this.createPeerEntry(message.from);
      await this.handleIceCandidate(entry, message.candidate);
    }
  }
  async publishTrack(track, kind) {
    this.localTracks[kind] = track;
    for (const entry of this.peers.values()) {
      await this.attachOrReplaceTrack(entry, kind, track);
    }
  }
  async unpublishTrack(kind) {
    delete this.localTracks[kind];
    for (const entry of this.peers.values()) {
      const sender = entry.senders[kind];
      if (sender) {
        try {
          entry.pc.removeTrack(sender);
        } catch {
        }
        delete entry.senders[kind];
      }
    }
  }
  async replaceTrack(kind, track) {
    if (track) {
      this.localTracks[kind] = track;
    } else {
      delete this.localTracks[kind];
    }
    for (const entry of this.peers.values()) {
      await this.attachOrReplaceTrack(entry, kind, track);
    }
  }
  /**
   * Returns the raw WebRTC `RTCStatsReport` for a remote peer, or `null` if unavailable.
   */
  async getStats(peerId) {
    const entry = this.peers.get(peerId);
    if (!entry || typeof entry.pc.getStats !== "function") return null;
    try {
      return await entry.pc.getStats();
    } catch {
      return null;
    }
  }
  /**
   * Triggers ICE restart for a specific peer or all connected peers.
   */
  restartIce(peerId) {
    const targets = peerId ? [this.peers.get(peerId)].filter(Boolean) : Array.from(this.peers.values());
    for (const entry of targets) {
      if (typeof entry.pc.restartIce === "function") {
        entry.pc.restartIce();
      }
    }
  }
  async destroy() {
    for (const entry of this.peers.values()) {
      this.closePeerEntry(entry);
    }
    this.peers.clear();
    this.localTracks = {};
    this.ctx = null;
  }
  createPeerEntry(remotePeerId) {
    if (!this.ctx) {
      throw new Error("MeshTransport has not been initialized.");
    }
    const pc = this.ctx.mediaAdapter.createPeerConnection({
      iceServers: this.ctx.iceServers
    });
    const polite = this.ctx.localPeerId.localeCompare(remotePeerId) < 0;
    const entry = {
      peerId: remotePeerId,
      pc,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      pendingCandidates: [],
      senders: {}
    };
    pc.onicecandidate = (event) => {
      if (!event.candidate || !this.ctx) return;
      const candidateInit = typeof event.candidate.toJSON === "function" ? event.candidate.toJSON() : event.candidate;
      this.ctx.sendSignal({
        type: "ice-candidate",
        roomId: this.ctx.roomId,
        from: this.ctx.localPeerId,
        to: remotePeerId,
        candidate: candidateInit
      });
    };
    pc.onnegotiationneeded = async () => {
      if (!this.ctx) return;
      try {
        entry.makingOffer = true;
        const offer = await pc.createOffer();
        if (pc.signalingState !== "stable") return;
        await pc.setLocalDescription(offer);
        if (pc.localDescription) {
          this.ctx.sendSignal({
            type: "offer",
            roomId: this.ctx.roomId,
            from: this.ctx.localPeerId,
            to: remotePeerId,
            sdp: {
              type: pc.localDescription.type,
              sdp: pc.localDescription.sdp
            }
          });
        }
      } catch (err) {
        this.ctx.onError(err instanceof Error ? err : new Error(String(err)));
      } finally {
        entry.makingOffer = false;
      }
    };
    pc.ontrack = (event) => {
      if (!this.ctx) return;
      const track = event.track;
      const kind = track.kind === "video" ? "video" : "audio";
      this.ctx.onRemoteTrack(remotePeerId, track, kind);
      track.onended = () => {
        this.ctx?.onRemoteTrackRemoved(remotePeerId, kind);
      };
    };
    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      this.ctx?.onPeerConnectionStateChange(remotePeerId, state);
      if (state === "failed" && this.restartIceOnFailure && typeof pc.restartIce === "function") {
        pc.restartIce();
      }
    };
    this.peers.set(remotePeerId, entry);
    for (const kind of ["audio", "video"]) {
      const track = this.localTracks[kind];
      if (track) {
        entry.senders[kind] = pc.addTrack(track);
      }
    }
    return entry;
  }
  async attachOrReplaceTrack(entry, kind, track) {
    const existingSender = entry.senders[kind];
    if (existingSender) {
      await existingSender.replaceTrack(track);
      return;
    }
    if (track) {
      entry.senders[kind] = entry.pc.addTrack(track);
    }
  }
  async handleSessionDescription(entry, description) {
    if (!this.ctx) return;
    const { pc } = entry;
    const offerCollision = description.type === "offer" && (entry.makingOffer || pc.signalingState !== "stable");
    entry.ignoreOffer = !entry.polite && offerCollision;
    if (entry.ignoreOffer) {
      return;
    }
    if (description.type === "answer" && pc.signalingState !== "have-local-offer") {
      return;
    }
    if (offerCollision && pc.signalingState !== "stable") {
      await Promise.all([
        pc.setLocalDescription({ type: "rollback" }),
        pc.setRemoteDescription(description)
      ]);
    } else {
      await pc.setRemoteDescription(description);
    }
    await this.flushIceCandidates(entry);
    if (description.type === "offer") {
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (pc.localDescription) {
        this.ctx.sendSignal({
          type: "answer",
          roomId: this.ctx.roomId,
          from: this.ctx.localPeerId,
          to: entry.peerId,
          sdp: {
            type: pc.localDescription.type,
            sdp: pc.localDescription.sdp
          }
        });
      }
    }
  }
  async handleIceCandidate(entry, candidate) {
    if (!entry.pc.remoteDescription) {
      entry.pendingCandidates.push(candidate);
      return;
    }
    try {
      await entry.pc.addIceCandidate(candidate);
    } catch (err) {
      if (!entry.ignoreOffer) {
        this.ctx?.onError(err instanceof Error ? err : new Error(String(err)));
      }
    }
  }
  async flushIceCandidates(entry) {
    while (entry.pendingCandidates.length > 0) {
      const next = entry.pendingCandidates.shift();
      if (next) {
        try {
          await entry.pc.addIceCandidate(next);
        } catch {
        }
      }
    }
  }
  closePeerEntry(entry) {
    entry.pc.onicecandidate = null;
    entry.pc.onnegotiationneeded = null;
    entry.pc.ontrack = null;
    entry.pc.onconnectionstatechange = null;
    try {
      entry.pc.close();
    } catch {
    }
  }
};

// src/CallClient.ts
var DEFAULT_ICE_SERVERS = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" }
];
var DEFAULT_JOIN_TIMEOUT_MS = 15e3;
var DEFAULT_STATS_INTERVAL_MS = 2e3;
var FREEZE_RESTART_COOLDOWN_MS = 15e3;
var REJOIN_RETRY_DELAY_MS = 2e3;
var MAX_REJOIN_RETRIES = 30;
var FATAL_JOIN_ERROR_CODES = /* @__PURE__ */ new Set(["UNAUTHORIZED", "ROOM_FULL", "INVALID_JOIN"]);
var ABORTED_ERROR_NAME = "CallAbortedError";
function toError(err) {
  return err instanceof Error ? err : new Error(String(err));
}
var CallClient = class extends TypedEventEmitter {
  media;
  signaling;
  transport;
  mediaAdapter;
  defaultIceServers;
  statsIntervalMs;
  autoRestartIceOnFreeze;
  _state = "idle";
  _roomId = null;
  _localPeerId = null;
  participants = /* @__PURE__ */ new Map();
  latestPeerStats = /* @__PURE__ */ new Map();
  peerStatsSamples = /* @__PURE__ */ new Map();
  statsTimer = null;
  unsubSignalMsg = null;
  unsubSignalState = null;
  joinResolver = null;
  joinRejecter = null;
  joinTimer = null;
  lastJoinOptions = null;
  /** Serializes inbound signal handling so async handlers never interleave (e.g. offers during `joined`). */
  signalQueue = Promise.resolve();
  /** Whether `transport.init()` has completed and the transport has not been torn down since. */
  transportActive = false;
  leaving = false;
  rejoinPending = false;
  rejoinRetries = 0;
  rejoinTimer = null;
  constructor(options) {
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
  get state() {
    return this._state;
  }
  get roomId() {
    return this._roomId;
  }
  get localPeerId() {
    return this._localPeerId;
  }
  get localParticipant() {
    if (!this._localPeerId) return null;
    return this.participants.get(this._localPeerId) ?? null;
  }
  getParticipants() {
    return Array.from(this.participants.values());
  }
  getRemoteParticipants() {
    return Array.from(this.participants.values()).filter((p) => !p.isLocal);
  }
  getParticipant(peerId) {
    return this.participants.get(peerId);
  }
  getPeerStats(peerId) {
    if (peerId !== void 0) {
      return this.latestPeerStats.get(peerId);
    }
    return Object.fromEntries(this.latestPeerStats.entries());
  }
  /** Triggers an ICE restart on the underlying transport (if supported) for one or all peers. */
  restartIce(peerId) {
    this.transport.restartIce?.(peerId);
  }
  async join(options) {
    if (this._state === "connecting" || this._state === "connected" || this._state === "reconnecting") {
      throw new Error("CallClient is already in a room. Call leave() before joining another.");
    }
    this._roomId = options.roomId;
    this._localPeerId = options.peerId;
    this.lastJoinOptions = options;
    this.setState("connecting");
    const joinTimeoutMs = options.joinTimeoutMs ?? DEFAULT_JOIN_TIMEOUT_MS;
    try {
      if (options.media !== false) {
        const mediaOpts = options.media ?? { audio: true, video: true };
        await this.media.startLocalMedia(mediaOpts);
        this.throwIfJoinAborted(options);
      }
      const localParticipant = {
        id: options.peerId,
        displayName: options.displayName,
        metadata: options.metadata,
        isLocal: true,
        audioEnabled: this.media.audioEnabled,
        videoEnabled: this.media.videoEnabled,
        audioTrack: this.media.currentAudioTrack,
        videoTrack: this.media.currentVideoTrack,
        stream: this.media.localStream,
        connectionState: "connected"
      };
      this.participants.set(options.peerId, localParticipant);
      await this.signaling.connect();
      this.throwIfJoinAborted(options);
      const joinedPromise = new Promise((resolve, reject) => {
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
        throw error;
      }
      this.setState("failed");
      this.emit("error", error);
      await this.cleanupRoom();
      throw error;
    }
  }
  /** Detects `leave()`/`destroy()` being called while `join()` was awaiting media or signaling. */
  throwIfJoinAborted(options) {
    if (this.lastJoinOptions === options) return;
    if (this.lastJoinOptions === null) {
      this.media.stopLocalMedia();
      this.participants.delete(options.peerId);
    }
    const aborted = new Error("Call left before join completed.");
    aborted.name = ABORTED_ERROR_NAME;
    throw aborted;
  }
  async leave() {
    this.leaving = true;
    try {
      if (this._roomId && this._localPeerId && this.signaling.state === "connected") {
        this.signaling.send({
          type: "leave",
          roomId: this._roomId,
          peerId: this._localPeerId
        });
      }
      await this.cleanupRoom();
      await this.signaling.disconnect();
      this.setState("disconnected");
    } finally {
      this.leaving = false;
    }
  }
  // --- Audio & Video Controls ---
  setAudioEnabled(enabled) {
    const next = this.media.setAudioEnabled(enabled);
    this.broadcastMediaState();
    return next;
  }
  toggleAudio() {
    const next = this.media.toggleAudio();
    this.broadcastMediaState();
    return next;
  }
  setVideoEnabled(enabled) {
    const next = this.media.setVideoEnabled(enabled);
    this.broadcastMediaState();
    return next;
  }
  toggleVideo() {
    const next = this.media.toggleVideo();
    this.broadcastMediaState();
    return next;
  }
  // --- Device Management ---
  async getDevices() {
    return this.media.refreshDevices();
  }
  getSelectedDevices() {
    return this.media.currentSelectedDevices;
  }
  async switchAudioInput(deviceId) {
    return this.media.switchAudioInput(deviceId);
  }
  async switchVideoInput(deviceId) {
    return this.media.switchVideoInput(deviceId);
  }
  setAudioOutput(deviceId) {
    this.media.setAudioOutput(deviceId);
  }
  async destroy() {
    await this.leave();
    this.unsubSignalMsg?.();
    this.unsubSignalState?.();
    this.media.destroy();
    this.removeAllListeners();
  }
  // --- Internal Event Wiring ---
  bindMediaEvents() {
    this.media.on("streamUpdated", (stream) => {
      const local = this.localParticipant;
      if (local) {
        const updated = {
          ...local,
          stream,
          audioTrack: this.media.currentAudioTrack,
          videoTrack: this.media.currentVideoTrack,
          audioEnabled: this.media.audioEnabled,
          videoEnabled: this.media.videoEnabled
        };
        this.participants.set(local.id, updated);
        this.emit("participantUpdated", updated);
      }
      this.emit("localStreamUpdated", stream);
    });
    this.media.on("trackChanged", ({ kind, track }) => {
      if (this._state === "connected" && this.transportActive) {
        void this.transport.replaceTrack(kind, track).catch((err) => {
          this.emit("error", toError(err));
        });
      }
    });
    this.media.on("muteStateChanged", ({ audioEnabled, videoEnabled }) => {
      const local = this.localParticipant;
      if (local) {
        const updated = { ...local, audioEnabled, videoEnabled };
        this.participants.set(local.id, updated);
        this.emit("participantUpdated", updated);
      }
    });
    this.media.on("devicesChanged", (devices) => {
      this.emit("devicesChanged", devices);
    });
    this.media.on("selectedDevicesChanged", (selected) => {
      this.emit("selectedDevicesChanged", selected);
    });
  }
  bindSignalingEvents() {
    this.unsubSignalMsg = this.signaling.onMessage((message) => {
      this.enqueue(() => this.handleSignalMessage(message));
    });
    this.unsubSignalState = this.signaling.onStateChange((sigState) => {
      if (sigState === "reconnecting" && this._state === "connected") {
        this.setState("reconnecting");
        this.enqueue(() => this.suspendTransport());
      } else if (sigState === "connected" && this._state === "reconnecting" && this.lastJoinOptions) {
        this.rejoinRetries = 0;
        this.startRejoin();
      } else if (sigState === "disconnected" && !this.leaving && (this._state === "reconnecting" || this._state === "connected")) {
        void this.failCall(new Error("Signaling connection lost and could not be re-established."));
      }
    });
  }
  enqueue(task) {
    this.signalQueue = this.signalQueue.then(task).catch((err) => {
      this.emit("error", toError(err));
    });
  }
  sendJoin(options) {
    this.signaling.send({
      type: "join",
      roomId: options.roomId,
      peerId: options.peerId,
      displayName: options.displayName,
      metadata: options.metadata,
      token: options.token
    });
  }
  /** Re-join the room after a signaling reconnect, bounded by `joinTimeoutMs`. */
  startRejoin() {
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
  handleRejoinError(code, err) {
    if (code === "PEER_ID_IN_USE" && this.rejoinRetries < MAX_REJOIN_RETRIES) {
      this.rejoinRetries += 1;
      this.clearJoinTimer();
      this.clearRejoinTimer();
      this.rejoinTimer = setTimeout(() => {
        this.rejoinTimer = null;
        if (this._state === "reconnecting" && this.signaling.state === "connected") {
          this.startRejoin();
        }
      }, REJOIN_RETRY_DELAY_MS);
      return;
    }
    if (code === "PEER_ID_IN_USE" || FATAL_JOIN_ERROR_CODES.has(code)) {
      void this.failCall(err);
      return;
    }
    this.emit("error", err);
  }
  async failCall(error) {
    if (this._state === "failed" || this._state === "disconnected" || this._state === "idle") return;
    this.setState("failed");
    this.emit("error", error);
    await this.cleanupRoom();
    this.leaving = true;
    try {
      await this.signaling.disconnect();
    } finally {
      this.leaving = false;
    }
  }
  /** Destroys the media transport (peer connections / SFU session) but keeps room membership state. */
  async suspendTransport() {
    this.stopStatsPolling();
    if (!this.transportActive) return;
    this.transportActive = false;
    await this.transport.destroy();
    for (const participant of Array.from(this.participants.values())) {
      if (participant.isLocal) continue;
      const updated = {
        ...participant,
        audioTrack: null,
        videoTrack: null,
        stream: null,
        connectionState: "disconnected"
      };
      this.participants.set(participant.id, updated);
      this.emit("participantUpdated", updated);
    }
  }
  async handleSignalMessage(message) {
    try {
      switch (message.type) {
        case "joined":
          await this.onJoined(message);
          break;
        case "peer-joined":
          await this.onPeerJoined(message.participant);
          break;
        case "peer-left":
          await this.onPeerLeft(message.peerId);
          break;
        case "media-state":
          this.onRemoteMediaState(message.peerId, message.audioEnabled, message.videoEnabled);
          break;
        case "offer":
        case "answer":
        case "ice-candidate":
        case "sfu-signal":
          await this.transport.handleSignal(message);
          break;
        case "error": {
          const err = new Error(`[${message.code}] ${message.message}`);
          if (this.joinRejecter) {
            this.clearJoinTimer();
            this.joinRejecter(err);
            this.joinResolver = null;
            this.joinRejecter = null;
          } else if (this.rejoinPending) {
            this.handleRejoinError(message.code, err);
          } else {
            this.emit("error", err);
          }
          break;
        }
        default:
          break;
      }
    } catch (err) {
      this.emit("error", toError(err));
    }
  }
  async onJoined(message) {
    if (!this._roomId || !this._localPeerId) return;
    if (message.roomId !== this._roomId) return;
    const isRejoin = this._state === "reconnecting";
    if (isRejoin) {
      this.rejoinPending = false;
      this.rejoinRetries = 0;
      this.clearRejoinTimer();
    }
    await this.suspendTransport();
    const iceServers = message.iceServers && message.iceServers.length > 0 ? message.iceServers : this.defaultIceServers;
    await this.transport.init({
      roomId: this._roomId,
      localPeerId: this._localPeerId,
      iceServers,
      sfuConfig: message.sfuConfig,
      mediaAdapter: this.mediaAdapter,
      sendSignal: (msg) => this.signaling.send(msg),
      onRemoteTrack: (peerId, track, kind) => this.handleRemoteTrack(peerId, track, kind),
      onRemoteTrackRemoved: (peerId, kind) => this.handleRemoteTrackRemoved(peerId, kind),
      onPeerConnectionStateChange: (peerId, state) => this.handlePeerConnectionStateChange(peerId, state),
      onError: (err) => this.emit("error", err)
    });
    this.transportActive = true;
    if (this.media.currentAudioTrack) {
      await this.transport.publishTrack(this.media.currentAudioTrack, "audio");
    }
    if (this.media.currentVideoTrack) {
      await this.transport.publishTrack(this.media.currentVideoTrack, "video");
    }
    if (isRejoin) {
      const present = new Set(message.participants.map((p) => p.id));
      for (const participant of this.getRemoteParticipants()) {
        if (!present.has(participant.id)) {
          this.participants.delete(participant.id);
          this.emit("participantLeft", participant.id);
        }
      }
    }
    for (const remote of message.participants) {
      if (remote.id === this._localPeerId) continue;
      await this.onPeerJoined(remote);
    }
    this.setState("connected");
    this.startStatsPolling();
    this.clearJoinTimer();
    if (this.joinResolver) {
      this.joinResolver();
      this.joinResolver = null;
      this.joinRejecter = null;
    }
    this.broadcastMediaState();
  }
  async onPeerJoined(info) {
    if (info.id === this._localPeerId) return;
    const existing = this.participants.get(info.id);
    if (existing) {
      const updated = {
        ...existing,
        displayName: info.displayName ?? existing.displayName,
        metadata: info.metadata ?? existing.metadata,
        audioEnabled: info.audioEnabled ?? existing.audioEnabled,
        videoEnabled: info.videoEnabled ?? existing.videoEnabled
      };
      this.participants.set(info.id, updated);
      this.emit("participantUpdated", updated);
    } else {
      const participant = {
        id: info.id,
        displayName: info.displayName,
        metadata: info.metadata,
        isLocal: false,
        audioEnabled: info.audioEnabled ?? true,
        videoEnabled: info.videoEnabled ?? true,
        audioTrack: null,
        videoTrack: null,
        stream: null,
        connectionState: "new"
      };
      this.participants.set(info.id, participant);
      this.emit("participantJoined", participant);
    }
    await this.transport.handlePeerJoined(info.id);
  }
  async onPeerLeft(peerId) {
    await this.transport.handlePeerLeft(peerId);
    this.latestPeerStats.delete(peerId);
    this.peerStatsSamples.delete(peerId);
    if (this.participants.delete(peerId)) {
      this.emit("participantLeft", peerId);
    }
  }
  onRemoteMediaState(peerId, audioEnabled, videoEnabled) {
    const existing = this.participants.get(peerId);
    if (!existing) return;
    const updated = { ...existing, audioEnabled, videoEnabled };
    this.participants.set(peerId, updated);
    this.emit("participantUpdated", updated);
  }
  handleRemoteTrack(peerId, track, kind) {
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
        connectionState: "connected"
      };
    }
    const audioTrack = kind === "audio" ? track : participant.audioTrack;
    const videoTrack = kind === "video" ? track : participant.videoTrack;
    const tracks = [audioTrack, videoTrack].filter((t) => t !== null);
    const stream = tracks.length > 0 ? this.mediaAdapter.createMediaStream(tracks) : null;
    const updated = {
      ...participant,
      audioTrack,
      videoTrack,
      stream
    };
    this.participants.set(peerId, updated);
    if (isNew) {
      this.emit("participantJoined", updated);
    }
    this.emit("trackSubscribed", { peerId, track, kind });
    this.emit("participantUpdated", updated);
  }
  handleRemoteTrackRemoved(peerId, kind) {
    const participant = this.participants.get(peerId);
    if (!participant) return;
    const audioTrack = kind === "audio" ? null : participant.audioTrack;
    const videoTrack = kind === "video" ? null : participant.videoTrack;
    const tracks = [audioTrack, videoTrack].filter((t) => t !== null);
    const stream = tracks.length > 0 ? this.mediaAdapter.createMediaStream(tracks) : null;
    const updated = {
      ...participant,
      audioTrack,
      videoTrack,
      stream
    };
    this.participants.set(peerId, updated);
    this.emit("trackUnsubscribed", { peerId, kind });
    this.emit("participantUpdated", updated);
  }
  handlePeerConnectionStateChange(peerId, state) {
    const participant = this.participants.get(peerId);
    if (!participant) return;
    const updated = { ...participant, connectionState: state };
    this.participants.set(peerId, updated);
    this.emit("participantUpdated", updated);
  }
  broadcastMediaState() {
    if (!this._roomId || !this._localPeerId || this._state !== "connected") return;
    this.signaling.send({
      type: "media-state",
      roomId: this._roomId,
      peerId: this._localPeerId,
      audioEnabled: this.media.audioEnabled,
      videoEnabled: this.media.videoEnabled
    });
  }
  clearJoinTimer() {
    if (this.joinTimer) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }
  }
  startStatsPolling() {
    this.stopStatsPolling();
    if (this.statsIntervalMs <= 0 || typeof this.transport.getStats !== "function") return;
    this.statsTimer = setInterval(() => {
      void this.pollPeerStats();
    }, this.statsIntervalMs);
  }
  stopStatsPolling() {
    if (this.statsTimer) {
      clearInterval(this.statsTimer);
      this.statsTimer = null;
    }
  }
  async pollPeerStats() {
    if (this._state !== "connected" || !this.transportActive || typeof this.transport.getStats !== "function") {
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
        if (stats.videoFrozen && this.autoRestartIceOnFreeze && now - nextState.lastRestartAt >= FREEZE_RESTART_COOLDOWN_MS && typeof this.transport.restartIce === "function") {
          nextState.lastRestartAt = now;
          this.transport.restartIce(participant.id);
        }
        this.peerStatsSamples.set(participant.id, nextState);
        this.latestPeerStats.set(participant.id, stats);
        this.emit("peerStats", stats);
      })
    );
  }
  clearRejoinTimer() {
    if (this.rejoinTimer) {
      clearTimeout(this.rejoinTimer);
      this.rejoinTimer = null;
    }
  }
  async cleanupRoom() {
    this.stopStatsPolling();
    this.latestPeerStats.clear();
    this.peerStatsSamples.clear();
    this.clearJoinTimer();
    this.clearRejoinTimer();
    this.rejoinPending = false;
    this.rejoinRetries = 0;
    if (this.joinRejecter) {
      const aborted = new Error("Call left before join completed.");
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
  setState(next) {
    if (this._state === next) return;
    this._state = next;
    this.emit("stateChange", next);
  }
};

// src/signaling/WebSocketSignalingAdapter.ts
var WS_OPEN = 1;
var WebSocketSignalingAdapter = class {
  ws = null;
  _state = "disconnected";
  messageHandlers = /* @__PURE__ */ new Set();
  stateHandlers = /* @__PURE__ */ new Set();
  pendingQueue = [];
  manualDisconnect = false;
  reconnectAttempts = 0;
  reconnectTimer = null;
  heartbeatTimer = null;
  connectPromise = null;
  lastFrameAt = 0;
  pongSeen = false;
  url;
  protocols;
  reconnect;
  maxReconnectAttempts;
  reconnectDelayMs;
  maxReconnectDelayMs;
  heartbeatIntervalMs;
  heartbeatTimeoutMs;
  maxQueueSize;
  WebSocketImpl;
  constructor(options) {
    this.url = options.url;
    this.protocols = options.protocols;
    this.reconnect = options.reconnect ?? true;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? 10;
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1e3;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 15e3;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25e3;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? (this.heartbeatIntervalMs > 0 ? this.heartbeatIntervalMs * 2 + 5e3 : 0);
    this.maxQueueSize = options.maxQueueSize ?? 100;
    this.WebSocketImpl = options.WebSocketImpl;
  }
  get state() {
    return this._state;
  }
  connect() {
    if (this._state === "connected") {
      return Promise.resolve();
    }
    if (this.connectPromise) {
      return this.connectPromise;
    }
    this.manualDisconnect = false;
    this.clearTimers();
    const WS = this.WebSocketImpl ?? globalThis.WebSocket;
    if (!WS) {
      return Promise.reject(
        new Error("No WebSocket implementation found. Provide `WebSocketImpl` in WebSocketSignalingOptions.")
      );
    }
    this.setState(this.reconnectAttempts > 0 ? "reconnecting" : "connecting");
    const attempt = new Promise((resolve, reject) => {
      let settled = false;
      const socket = this.protocols ? new WS(this.url, this.protocols) : new WS(this.url);
      this.ws = socket;
      socket.onopen = () => {
        this.reconnectAttempts = 0;
        this.lastFrameAt = Date.now();
        this.pongSeen = false;
        this.setState("connected");
        this.startHeartbeat();
        this.flushQueue();
        if (!settled) {
          settled = true;
          resolve();
        }
      };
      socket.onmessage = (event) => {
        this.lastFrameAt = Date.now();
        try {
          const raw = typeof event.data === "string" ? event.data : String(event.data);
          const parsed = JSON.parse(raw);
          if (parsed.type === "ping") {
            this.send({ type: "pong", timestamp: parsed.timestamp ?? Date.now() });
            return;
          }
          if (parsed.type === "pong") {
            this.pongSeen = true;
            return;
          }
          for (const handler of this.messageHandlers) {
            handler(parsed);
          }
        } catch {
        }
      };
      socket.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket connection failed for ${this.url}`));
        }
      };
      socket.onclose = () => {
        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket closed before opening for ${this.url}`));
        }
        if (this.ws !== socket) return;
        this.handleSocketClosed();
      };
    });
    const tracked = attempt.finally(() => {
      if (this.connectPromise === tracked) {
        this.connectPromise = null;
      }
    });
    this.connectPromise = tracked;
    return tracked;
  }
  handleSocketClosed() {
    this.stopHeartbeat();
    this.ws = null;
    if (this.manualDisconnect) {
      this.setState("disconnected");
      return;
    }
    this.pendingQueue = [];
    if (this.reconnect && this.reconnectAttempts < this.maxReconnectAttempts) {
      this.scheduleReconnect();
    } else {
      this.setState("disconnected");
    }
  }
  async disconnect() {
    this.manualDisconnect = true;
    this.clearTimers();
    this.pendingQueue = [];
    this.connectPromise = null;
    if (this.ws) {
      try {
        this.ws.close(1e3, "Client disconnected");
      } catch {
      }
      this.ws = null;
    }
    this.setState("disconnected");
  }
  send(message) {
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.ws.send(JSON.stringify(message));
    } else {
      if (this.pendingQueue.length >= this.maxQueueSize) {
        this.pendingQueue.shift();
      }
      this.pendingQueue.push(message);
    }
  }
  onMessage(handler) {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }
  onStateChange(handler) {
    this.stateHandlers.add(handler);
    return () => {
      this.stateHandlers.delete(handler);
    };
  }
  setState(next) {
    if (this._state === next) return;
    this._state = next;
    for (const handler of this.stateHandlers) {
      handler(next);
    }
  }
  flushQueue() {
    if (!this.ws || this.ws.readyState !== WS_OPEN) return;
    while (this.pendingQueue.length > 0) {
      const msg = this.pendingQueue.shift();
      if (msg) {
        this.ws.send(JSON.stringify(msg));
      }
    }
  }
  scheduleReconnect() {
    this.setState("reconnecting");
    const delay = Math.min(
      this.reconnectDelayMs * Math.pow(2, this.reconnectAttempts),
      this.maxReconnectDelayMs
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.connect().catch(() => {
      });
    }, delay);
  }
  startHeartbeat() {
    this.stopHeartbeat();
    if (this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      const socket = this.ws;
      if (!socket || socket.readyState !== WS_OPEN) return;
      if (this.pongSeen && this.heartbeatTimeoutMs > 0 && Date.now() - this.lastFrameAt > this.heartbeatTimeoutMs) {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        try {
          socket.close(4e3, "Heartbeat timeout");
        } catch {
        }
        this.handleSocketClosed();
        return;
      }
      socket.send(JSON.stringify({ type: "ping", timestamp: Date.now() }));
    }, this.heartbeatIntervalMs);
  }
  stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }
  clearTimers() {
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
};

// src/transport/SfuTransport.ts
var SfuTransport = class {
  constructor(driver) {
    this.driver = driver;
    this.name = `sfu:${driver.name}`;
  }
  driver;
  name;
  ctx = null;
  async init(context) {
    this.ctx = context;
    await this.driver.connect({
      roomId: context.roomId,
      localPeerId: context.localPeerId,
      sfuConfig: context.sfuConfig,
      sendSfuSignal: (action, payload, to) => {
        context.sendSignal({
          type: "sfu-signal",
          roomId: context.roomId,
          from: context.localPeerId,
          to,
          action,
          payload
        });
      },
      onRemoteTrack: context.onRemoteTrack,
      onRemoteTrackRemoved: context.onRemoteTrackRemoved,
      onConnectionStateChange: (state) => {
        context.onPeerConnectionStateChange("sfu", state);
      }
    });
  }
  async handlePeerJoined(_peerId) {
  }
  async handlePeerLeft(peerId) {
    this.ctx?.onRemoteTrackRemoved(peerId, "audio");
    this.ctx?.onRemoteTrackRemoved(peerId, "video");
  }
  async handleSignal(message) {
    if (message.type !== "sfu-signal") return;
    await this.driver.handleSfuSignal(message.action, message.payload, message.from);
  }
  async publishTrack(track, kind) {
    await this.driver.publishTrack(track, kind);
  }
  async unpublishTrack(kind) {
    await this.driver.unpublishTrack(kind);
  }
  async replaceTrack(kind, track) {
    await this.driver.replaceTrack(kind, track);
  }
  async destroy() {
    await this.driver.disconnect();
    this.ctx = null;
  }
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BrowserMediaAdapter,
  CallClient,
  MediaController,
  MeshTransport,
  SfuTransport,
  TypedEventEmitter,
  WebSocketSignalingAdapter
});
//# sourceMappingURL=index.js.map