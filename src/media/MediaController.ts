import { TypedEventEmitter } from '../events';
import type {
  CallDeviceInfo,
  MediaConstraintsOptions,
  SelectedDevices,
  TrackKind,
} from '../types';
import type { MediaAdapter } from './MediaAdapter';

export interface MediaControllerEvents {
  streamUpdated: (stream: MediaStream | null) => void;
  trackChanged: (payload: { kind: TrackKind; track: MediaStreamTrack | null }) => void;
  muteStateChanged: (payload: { audioEnabled: boolean; videoEnabled: boolean }) => void;
  devicesChanged: (devices: CallDeviceInfo[]) => void;
  selectedDevicesChanged: (selected: SelectedDevices) => void;
}

export class MediaController extends TypedEventEmitter<MediaControllerEvents> {
  private stream: MediaStream | null = null;
  private audioTrack: MediaStreamTrack | null = null;
  private videoTrack: MediaStreamTrack | null = null;
  private devices: CallDeviceInfo[] = [];
  private selectedDevices: SelectedDevices = {
    audioInputId: null,
    videoInputId: null,
    audioOutputId: null,
  };
  private unsubDeviceChange: (() => void) | null = null;

  constructor(private readonly adapter: MediaAdapter) {
    super();
    if (this.adapter.onDeviceChange) {
      this.unsubDeviceChange = this.adapter.onDeviceChange(() => {
        void this.refreshDevices();
      });
    }
  }

  get localStream(): MediaStream | null {
    return this.stream;
  }

  get currentAudioTrack(): MediaStreamTrack | null {
    return this.audioTrack;
  }

  get currentVideoTrack(): MediaStreamTrack | null {
    return this.videoTrack;
  }

  get audioEnabled(): boolean {
    return Boolean(this.audioTrack && this.audioTrack.enabled);
  }

  get videoEnabled(): boolean {
    return Boolean(this.videoTrack && this.videoTrack.enabled);
  }

  get availableDevices(): CallDeviceInfo[] {
    return this.devices;
  }

  get currentSelectedDevices(): SelectedDevices {
    return { ...this.selectedDevices };
  }

  async startLocalMedia(
    constraints: MediaConstraintsOptions = { audio: true, video: true }
  ): Promise<MediaStream> {
    this.stopLocalMedia();

    const resolvedConstraints: MediaConstraintsOptions = {
      audio: this.mergeDeviceId(constraints.audio, this.selectedDevices.audioInputId),
      video: this.mergeDeviceId(constraints.video, this.selectedDevices.videoInputId),
    };

    const captured = await this.adapter.getUserMedia(resolvedConstraints);
    this.stream = captured;
    this.audioTrack = captured.getAudioTracks()[0] ?? null;
    this.videoTrack = captured.getVideoTracks()[0] ?? null;

    this.syncSelectedFromTracks();
    await this.refreshDevices();

    this.emit('streamUpdated', this.stream);
    this.emit('muteStateChanged', {
      audioEnabled: this.audioEnabled,
      videoEnabled: this.videoEnabled,
    });
    return captured;
  }

  stopLocalMedia(): void {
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
      this.emit('streamUpdated', null);
    }
    this.emit('muteStateChanged', { audioEnabled: false, videoEnabled: false });
  }

  setAudioEnabled(enabled: boolean): boolean {
    if (!this.audioTrack) return false;
    this.audioTrack.enabled = enabled;
    this.emit('muteStateChanged', {
      audioEnabled: this.audioEnabled,
      videoEnabled: this.videoEnabled,
    });
    return this.audioEnabled;
  }

  toggleAudio(): boolean {
    return this.setAudioEnabled(!this.audioEnabled);
  }

  setVideoEnabled(enabled: boolean): boolean {
    if (!this.videoTrack) return false;
    this.videoTrack.enabled = enabled;
    this.emit('muteStateChanged', {
      audioEnabled: this.audioEnabled,
      videoEnabled: this.videoEnabled,
    });
    return this.videoEnabled;
  }

  toggleVideo(): boolean {
    return this.setVideoEnabled(!this.videoEnabled);
  }

  async refreshDevices(): Promise<CallDeviceInfo[]> {
    this.devices = await this.adapter.enumerateDevices();
    this.emit('devicesChanged', this.devices);
    return this.devices;
  }

  async switchAudioInput(deviceId: string): Promise<MediaStreamTrack> {
    const newStream = await this.adapter.getUserMedia({
      audio: { deviceId: { exact: deviceId } },
      video: false,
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
    this.emit('selectedDevicesChanged', this.currentSelectedDevices);
    this.emit('trackChanged', { kind: 'audio', track: nextTrack });
    this.emit('streamUpdated', this.stream);
    return nextTrack;
  }

  async switchVideoInput(deviceId: string): Promise<MediaStreamTrack> {
    const newStream = await this.adapter.getUserMedia({
      audio: false,
      video: { deviceId: { exact: deviceId } },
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
    this.emit('selectedDevicesChanged', this.currentSelectedDevices);
    this.emit('trackChanged', { kind: 'video', track: nextTrack });
    this.emit('streamUpdated', this.stream);
    return nextTrack;
  }

  setAudioOutput(deviceId: string): void {
    this.selectedDevices = { ...this.selectedDevices, audioOutputId: deviceId };
    this.emit('selectedDevicesChanged', this.currentSelectedDevices);
  }

  destroy(): void {
    this.unsubDeviceChange?.();
    this.unsubDeviceChange = null;
    this.stopLocalMedia();
    this.removeAllListeners();
  }

  private mergeDeviceId(
    constraint: boolean | MediaTrackConstraints | undefined,
    deviceId: string | null
  ): boolean | MediaTrackConstraints | undefined {
    if (!deviceId || constraint === false || constraint === undefined) {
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

  private syncSelectedFromTracks(): void {
    const audioId = this.audioTrack?.getSettings?.()?.deviceId ?? this.selectedDevices.audioInputId;
    const videoId = this.videoTrack?.getSettings?.()?.deviceId ?? this.selectedDevices.videoInputId;
    this.selectedDevices = {
      ...this.selectedDevices,
      audioInputId: audioId || null,
      videoInputId: videoId || null,
    };
    this.emit('selectedDevicesChanged', this.currentSelectedDevices);
  }
}
