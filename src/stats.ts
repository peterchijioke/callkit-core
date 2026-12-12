import type { ConnectionPathType, Participant, PeerQuality, PeerStats } from './types';

export interface PeerStatsSampleState {
  timestamp: number;
  bytesReceived: number;
  packetsReceived: number;
  packetsLost: number;
  framesDecoded: number | null;
  stalledTicks: number;
  lastRestartAt: number;
}

interface RawStatRecord {
  id?: string;
  type?: string;
  state?: string;
  nominated?: boolean;
  selected?: boolean;
  selectedCandidatePairId?: string;
  localCandidateId?: string;
  remoteCandidateId?: string;
  candidateType?: string;
  currentRoundTripTime?: number;
  kind?: string;
  mediaType?: string;
  bytesReceived?: number;
  packetsReceived?: number;
  packetsLost?: number;
  jitter?: number;
  framesDecoded?: number;
}

/**
 * Computes normalized `PeerStats` from a browser/RN `RTCStatsReport` and previous sample state.
 */
export function computePeerStats(
  participant: Participant,
  report: RTCStatsReport,
  prev: PeerStatsSampleState | undefined,
  now: number
): { stats: PeerStats; nextState: PeerStatsSampleState } {
  const byId = new Map<string, RawStatRecord>();
  const records: RawStatRecord[] = [];
  report.forEach((raw) => {
    const rec = raw as RawStatRecord;
    records.push(rec);
    if (rec.id) byId.set(rec.id, rec);
  });

  // 1. Find the active ICE candidate pair
  let selectedPairId: string | undefined;
  for (const rec of records) {
    if (rec.type === 'transport' && rec.selectedCandidatePairId) {
      selectedPairId = rec.selectedCandidatePairId;
      break;
    }
  }

  let activePair: RawStatRecord | undefined = selectedPairId ? byId.get(selectedPairId) : undefined;
  if (!activePair) {
    activePair = records.find(
      (r) => r.type === 'candidate-pair' && r.state === 'succeeded' && (r.nominated || r.selected)
    );
  }
  if (!activePair) {
    activePair = records.find((r) => r.type === 'candidate-pair' && r.state === 'succeeded');
  }

  let pathType: ConnectionPathType = 'unknown';
  let rttMs: number | null = null;
  if (activePair) {
    if (typeof activePair.currentRoundTripTime === 'number' && Number.isFinite(activePair.currentRoundTripTime)) {
      rttMs = Math.round(activePair.currentRoundTripTime * 1000);
    }
    const localCand = activePair.localCandidateId ? byId.get(activePair.localCandidateId) : undefined;
    const remoteCand = activePair.remoteCandidateId ? byId.get(activePair.remoteCandidateId) : undefined;
    if (localCand?.candidateType === 'relay' || remoteCand?.candidateType === 'relay') {
      pathType = 'relay';
    } else if (localCand?.candidateType || remoteCand?.candidateType) {
      pathType = 'direct';
    }
  }

  // 2. Aggregate inbound RTP audio/video metrics
  let totalBytes = 0;
  let totalPacketsReceived = 0;
  let totalPacketsLost = 0;
  let worstJitterMs: number | null = null;
  let framesDecoded: number | null = null;

  for (const rec of records) {
    if (rec.type !== 'inbound-rtp') continue;
    const kind = rec.kind ?? rec.mediaType;
    if (kind !== 'audio' && kind !== 'video') continue;

    if (typeof rec.bytesReceived === 'number') totalBytes += rec.bytesReceived;
    if (typeof rec.packetsReceived === 'number') totalPacketsReceived += rec.packetsReceived;
    if (typeof rec.packetsLost === 'number') totalPacketsLost += Math.max(0, rec.packetsLost);
    if (typeof rec.jitter === 'number' && Number.isFinite(rec.jitter)) {
      const ms = Math.round(rec.jitter * 1000);
      worstJitterMs = worstJitterMs === null ? ms : Math.max(worstJitterMs, ms);
    }
    if (kind === 'video' && typeof rec.framesDecoded === 'number') {
      framesDecoded = rec.framesDecoded;
    }
  }

  let inboundBitrateKbps: number | null = null;
  let packetLossPct: number | null = null;
  if (prev && now > prev.timestamp) {
    const dtSec = (now - prev.timestamp) / 1000;
    const dBytes = Math.max(0, totalBytes - prev.bytesReceived);
    inboundBitrateKbps = Math.round((dBytes * 8) / dtSec / 1000);

    const dRecv = Math.max(0, totalPacketsReceived - prev.packetsReceived);
    const dLost = Math.max(0, totalPacketsLost - prev.packetsLost);
    const dTotal = dRecv + dLost;
    packetLossPct = dTotal > 0 ? Number(((dLost / dTotal) * 100).toFixed(1)) : 0;
  }

  // 3. Detect silent video freeze: connected + remote video enabled, but framesDecoded stops advancing
  const expectingVideo =
    participant.connectionState === 'connected' &&
    participant.videoEnabled &&
    participant.videoTrack !== null;

  let stalledTicks = 0;
  if (expectingVideo && framesDecoded !== null && prev && prev.framesDecoded !== null) {
    if (framesDecoded <= prev.framesDecoded) {
      stalledTicks = prev.stalledTicks + 1;
    }
  }
  const videoFrozen = stalledTicks >= 2;

  // 4. Derive quality rating
  let quality: PeerQuality = 'excellent';
  if (videoFrozen) {
    quality = 'frozen';
  } else if (
    (rttMs !== null && rttMs > 300) ||
    (packetLossPct !== null && packetLossPct >= 5) ||
    (worstJitterMs !== null && worstJitterMs > 60)
  ) {
    quality = 'poor';
  } else if (
    (rttMs !== null && rttMs > 150) ||
    (packetLossPct !== null && packetLossPct >= 2) ||
    (worstJitterMs !== null && worstJitterMs > 30)
  ) {
    quality = 'good';
  }

  const nextState: PeerStatsSampleState = {
    timestamp: now,
    bytesReceived: totalBytes,
    packetsReceived: totalPacketsReceived,
    packetsLost: totalPacketsLost,
    framesDecoded,
    stalledTicks,
    lastRestartAt: prev?.lastRestartAt ?? 0,
  };

  const stats: PeerStats = {
    peerId: participant.id,
    timestamp: now,
    pathType,
    rttMs,
    jitterMs: worstJitterMs,
    packetLossPct,
    inboundBitrateKbps,
    framesDecoded,
    videoFrozen,
    quality,
  };

  return { stats, nextState };
}
