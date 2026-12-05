import type { SignalMessage, SignalingState } from '../types';

/**
 * Transport-agnostic signaling contract.
 * Implement this interface to plug in WebSocket, Socket.IO, Supabase Realtime,
 * Firebase, Ably, or any custom messaging transport.
 */
export interface SignalingAdapter {
  readonly state: SignalingState;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  send(message: SignalMessage): void;
  onMessage(handler: (message: SignalMessage) => void): () => void;
  onStateChange(handler: (state: SignalingState) => void): () => void;
}
