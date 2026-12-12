import type { SignalMessage, TrackKind } from '../types';
import type { MediaTransport, MediaTransportContext } from './MediaTransport';

interface PeerEntry {
  peerId: string;
  pc: RTCPeerConnection;
  polite: boolean;
  makingOffer: boolean;
  ignoreOffer: boolean;
  pendingCandidates: RTCIceCandidateInit[];
  senders: Partial<Record<TrackKind, RTCRtpSender>>;
}

export interface MeshTransportOptions {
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
export class MeshTransport implements MediaTransport {
  readonly name = 'mesh';
  private ctx: MediaTransportContext | null = null;
  private peers = new Map<string, PeerEntry>();
  private localTracks: Partial<Record<TrackKind, MediaStreamTrack>> = {};
  private readonly restartIceOnFailure: boolean;

  constructor(options: MeshTransportOptions = {}) {
    this.restartIceOnFailure = options.restartIceOnFailure ?? true;
  }

  async init(context: MediaTransportContext): Promise<void> {
    this.ctx = context;
  }

  async handlePeerJoined(peerId: string): Promise<void> {
    if (!this.ctx || peerId === this.ctx.localPeerId) return;
    if (this.peers.has(peerId)) return;
    this.createPeerEntry(peerId);
  }

  async handlePeerLeft(peerId: string): Promise<void> {
    const entry = this.peers.get(peerId);
    if (!entry) return;
    this.closePeerEntry(entry);
    this.peers.delete(peerId);
  }

  async handleSignal(message: SignalMessage): Promise<void> {
    if (!this.ctx) return;

    if (message.type === 'offer' || message.type === 'answer') {
      const entry = this.peers.get(message.from) ?? this.createPeerEntry(message.from);
      await this.handleSessionDescription(entry, message.sdp);
      return;
    }

    if (message.type === 'ice-candidate') {
      const entry = this.peers.get(message.from) ?? this.createPeerEntry(message.from);
      await this.handleIceCandidate(entry, message.candidate);
    }
  }

  async publishTrack(track: MediaStreamTrack, kind: TrackKind): Promise<void> {
    this.localTracks[kind] = track;
    for (const entry of this.peers.values()) {
      await this.attachOrReplaceTrack(entry, kind, track);
    }
  }

  async unpublishTrack(kind: TrackKind): Promise<void> {
    delete this.localTracks[kind];
    for (const entry of this.peers.values()) {
      const sender = entry.senders[kind];
      if (sender) {
        try {
          entry.pc.removeTrack(sender);
        } catch {
          // Ignore if already closed
        }
        delete entry.senders[kind];
      }
    }
  }

  async replaceTrack(kind: TrackKind, track: MediaStreamTrack | null): Promise<void> {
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
  async getStats(peerId: string): Promise<RTCStatsReport | null> {
    const entry = this.peers.get(peerId);
    if (!entry || typeof entry.pc.getStats !== 'function') return null;
    try {
      return await entry.pc.getStats();
    } catch {
      return null;
    }
  }

  /**
   * Triggers ICE restart for a specific peer or all connected peers.
   */
  restartIce(peerId?: string): void {
    const targets = peerId
      ? ([this.peers.get(peerId)].filter(Boolean) as PeerEntry[])
      : Array.from(this.peers.values());

    for (const entry of targets) {
      if (typeof entry.pc.restartIce === 'function') {
        entry.pc.restartIce();
      }
    }
  }

  async destroy(): Promise<void> {
    for (const entry of this.peers.values()) {
      this.closePeerEntry(entry);
    }
    this.peers.clear();
    this.localTracks = {};
    this.ctx = null;
  }

  private createPeerEntry(remotePeerId: string): PeerEntry {
    if (!this.ctx) {
      throw new Error('MeshTransport has not been initialized.');
    }

    const pc = this.ctx.mediaAdapter.createPeerConnection({
      iceServers: this.ctx.iceServers,
    });

    // Deterministic polite/impolite assignment avoids offer glare.
    const polite = this.ctx.localPeerId.localeCompare(remotePeerId) < 0;

    const entry: PeerEntry = {
      peerId: remotePeerId,
      pc,
      polite,
      makingOffer: false,
      ignoreOffer: false,
      pendingCandidates: [],
      senders: {},
    };

    pc.onicecandidate = (event) => {
      if (!event.candidate || !this.ctx) return;
      const candidateInit =
        typeof event.candidate.toJSON === 'function'
          ? event.candidate.toJSON()
          : (event.candidate as unknown as RTCIceCandidateInit);
      this.ctx.sendSignal({
        type: 'ice-candidate',
        roomId: this.ctx.roomId,
        from: this.ctx.localPeerId,
        to: remotePeerId,
        candidate: candidateInit,
      });
    };

    pc.onnegotiationneeded = async () => {
      if (!this.ctx) return;
      try {
        entry.makingOffer = true;
        const offer = await pc.createOffer();
        if (pc.signalingState !== 'stable') return;
        await pc.setLocalDescription(offer);
        if (pc.localDescription) {
          this.ctx.sendSignal({
            type: 'offer',
            roomId: this.ctx.roomId,
            from: this.ctx.localPeerId,
            to: remotePeerId,
            sdp: {
              type: pc.localDescription.type,
              sdp: pc.localDescription.sdp,
            },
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
      const kind: TrackKind = track.kind === 'video' ? 'video' : 'audio';
      this.ctx.onRemoteTrack(remotePeerId, track, kind);

      track.onended = () => {
        this.ctx?.onRemoteTrackRemoved(remotePeerId, kind);
      };
    };

    pc.onconnectionstatechange = () => {
      const state = pc.connectionState;
      this.ctx?.onPeerConnectionStateChange(remotePeerId, state);
      // Recover from transient network failures (Wi-Fi <-> cellular, NAT rebinding, etc.).
      // Perfect negotiation resolves glare if both sides restart simultaneously.
      if (state === 'failed' && this.restartIceOnFailure && typeof pc.restartIce === 'function') {
        pc.restartIce();
      }
    };

    this.peers.set(remotePeerId, entry);

    // Attach already-published local tracks to this new peer connection
    for (const kind of ['audio', 'video'] as TrackKind[]) {
      const track = this.localTracks[kind];
      if (track) {
        entry.senders[kind] = pc.addTrack(track);
      }
    }

    return entry;
  }

  private async attachOrReplaceTrack(
    entry: PeerEntry,
    kind: TrackKind,
    track: MediaStreamTrack | null
  ): Promise<void> {
    const existingSender = entry.senders[kind];
    if (existingSender) {
      await existingSender.replaceTrack(track);
      return;
    }
    if (track) {
      entry.senders[kind] = entry.pc.addTrack(track);
    }
  }

  private async handleSessionDescription(
    entry: PeerEntry,
    description: RTCSessionDescriptionInit
  ): Promise<void> {
    if (!this.ctx) return;
    const { pc } = entry;

    const offerCollision =
      description.type === 'offer' && (entry.makingOffer || pc.signalingState !== 'stable');

    entry.ignoreOffer = !entry.polite && offerCollision;
    if (entry.ignoreOffer) {
      return;
    }

    // Drop stale/duplicate answers (e.g. for an offer we rolled back during glare).
    if (description.type === 'answer' && pc.signalingState !== 'have-local-offer') {
      return;
    }

    if (offerCollision && pc.signalingState !== 'stable') {
      await Promise.all([
        pc.setLocalDescription({ type: 'rollback' }),
        pc.setRemoteDescription(description),
      ]);
    } else {
      await pc.setRemoteDescription(description);
    }

    await this.flushIceCandidates(entry);

    if (description.type === 'offer') {
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      if (pc.localDescription) {
        this.ctx.sendSignal({
          type: 'answer',
          roomId: this.ctx.roomId,
          from: this.ctx.localPeerId,
          to: entry.peerId,
          sdp: {
            type: pc.localDescription.type,
            sdp: pc.localDescription.sdp,
          },
        });
      }
    }
  }

  private async handleIceCandidate(
    entry: PeerEntry,
    candidate: RTCIceCandidateInit
  ): Promise<void> {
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

  private async flushIceCandidates(entry: PeerEntry): Promise<void> {
    while (entry.pendingCandidates.length > 0) {
      const next = entry.pendingCandidates.shift();
      if (next) {
        try {
          await entry.pc.addIceCandidate(next);
        } catch {
          // Ignore stale candidates
        }
      }
    }
  }

  private closePeerEntry(entry: PeerEntry): void {
    entry.pc.onicecandidate = null;
    entry.pc.onnegotiationneeded = null;
    entry.pc.ontrack = null;
    entry.pc.onconnectionstatechange = null;
    try {
      entry.pc.close();
    } catch {
      // Ignore close errors
    }
  }
}
