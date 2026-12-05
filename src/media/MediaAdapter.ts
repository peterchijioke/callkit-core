import type { CallDeviceInfo, CallMediaDeviceKind, MediaConstraintsOptions } from '../types';

/**
 * Platform abstraction over WebRTC & MediaDevices APIs.
 * Defaults to BrowserMediaAdapter on web; React Native injects ReactNativeMediaAdapter.
 */
export interface MediaAdapter {
  getUserMedia(constraints: MediaConstraintsOptions): Promise<MediaStream>;
  enumerateDevices(): Promise<CallDeviceInfo[]>;
  createPeerConnection(config?: RTCConfiguration): RTCPeerConnection;
  createMediaStream(tracks?: MediaStreamTrack[]): MediaStream;
  onDeviceChange?(handler: () => void): () => void;
}

const VALID_KINDS = new Set<CallMediaDeviceKind>(['audioinput', 'videoinput', 'audiooutput']);

export class BrowserMediaAdapter implements MediaAdapter {
  async getUserMedia(constraints: MediaConstraintsOptions): Promise<MediaStream> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      throw new Error('navigator.mediaDevices.getUserMedia is not available in this environment.');
    }
    return navigator.mediaDevices.getUserMedia(constraints);
  }

  async enumerateDevices(): Promise<CallDeviceInfo[]> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.enumerateDevices) {
      return [];
    }
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => VALID_KINDS.has(d.kind as CallMediaDeviceKind))
      .map((d, idx) => ({
        deviceId: d.deviceId,
        kind: d.kind as CallMediaDeviceKind,
        label: d.label || `${d.kind} ${idx + 1}`,
        groupId: d.groupId,
      }));
  }

  createPeerConnection(config?: RTCConfiguration): RTCPeerConnection {
    if (typeof RTCPeerConnection === 'undefined') {
      throw new Error('RTCPeerConnection is not available in this environment.');
    }
    return new RTCPeerConnection(config);
  }

  createMediaStream(tracks?: MediaStreamTrack[]): MediaStream {
    if (typeof MediaStream === 'undefined') {
      throw new Error('MediaStream is not available in this environment.');
    }
    return tracks ? new MediaStream(tracks) : new MediaStream();
  }

  onDeviceChange(handler: () => void): () => void {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.addEventListener) {
      return () => {};
    }
    navigator.mediaDevices.addEventListener('devicechange', handler);
    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', handler);
    };
  }
}
