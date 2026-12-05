import type { SignalMessage, SignalingState } from '../types';
import type { SignalingAdapter } from './SignalingAdapter';

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((ev: unknown) => void) | null;
  onclose: ((ev: unknown) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
}

export type WebSocketConstructor = new (url: string, protocols?: string | string[]) => WebSocketLike;

export interface WebSocketSignalingOptions {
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
  /** Custom WebSocket constructor (useful for Node or React Native overrides). */
  WebSocketImpl?: WebSocketConstructor;
}

const WS_OPEN = 1;

export class WebSocketSignalingAdapter implements SignalingAdapter {
  private ws: WebSocketLike | null = null;
  private _state: SignalingState = 'disconnected';
  private messageHandlers = new Set<(message: SignalMessage) => void>();
  private stateHandlers = new Set<(state: SignalingState) => void>();
  private pendingQueue: SignalMessage[] = [];
  private manualDisconnect = false;
  private reconnectAttempts = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  private readonly url: string;
  private readonly protocols?: string | string[];
  private readonly reconnect: boolean;
  private readonly maxReconnectAttempts: number;
  private readonly reconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly WebSocketImpl?: WebSocketConstructor;

  constructor(options: WebSocketSignalingOptions) {
    this.url = options.url;
    this.protocols = options.protocols;
    this.reconnect = options.reconnect ?? true;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? 10;
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1000;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 15000;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25000;
    this.WebSocketImpl = options.WebSocketImpl;
  }

  get state(): SignalingState {
    return this._state;
  }

  connect(): Promise<void> {
    if (this._state === 'connected') {
      return Promise.resolve();
    }

    this.manualDisconnect = false;
    this.clearTimers();

    const WS = this.WebSocketImpl ?? (globalThis.WebSocket as unknown as WebSocketConstructor | undefined);
    if (!WS) {
      return Promise.reject(
        new Error('No WebSocket implementation found. Provide `WebSocketImpl` in WebSocketSignalingOptions.')
      );
    }

    this.setState(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const socket = this.protocols ? new WS(this.url, this.protocols) : new WS(this.url);
      this.ws = socket;

      socket.onopen = () => {
        this.reconnectAttempts = 0;
        this.setState('connected');
        this.startHeartbeat();
        this.flushQueue();
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      socket.onmessage = (event) => {
        try {
          const raw = typeof event.data === 'string' ? event.data : String(event.data);
          const parsed = JSON.parse(raw) as SignalMessage;
          if (parsed.type === 'ping') {
            this.send({ type: 'pong', timestamp: parsed.timestamp ?? Date.now() });
            return;
          }
          if (parsed.type === 'pong') {
            return;
          }
          for (const handler of this.messageHandlers) {
            handler(parsed);
          }
        } catch {
          // Ignore malformed JSON frames
        }
      };

      socket.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket connection failed for ${this.url}`));
        }
      };

      socket.onclose = () => {
        this.stopHeartbeat();
        this.ws = null;

        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket closed before opening for ${this.url}`));
        }

        if (this.manualDisconnect) {
          this.setState('disconnected');
          return;
        }

        if (this.reconnect && this.reconnectAttempts < this.maxReconnectAttempts) {
          this.scheduleReconnect();
        } else {
          this.setState('disconnected');
        }
      };
    });
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    this.clearTimers();
    this.pendingQueue = [];
    if (this.ws) {
      try {
        this.ws.close(1000, 'Client disconnected');
      } catch {
        // Ignore close errors
      }
      this.ws = null;
    }
    this.setState('disconnected');
  }

  send(message: SignalMessage): void {
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.ws.send(JSON.stringify(message));
    } else {
      this.pendingQueue.push(message);
    }
  }

  onMessage(handler: (message: SignalMessage) => void): () => void {
    this.messageHandlers.add(handler);
    return () => {
      this.messageHandlers.delete(handler);
    };
  }

  onStateChange(handler: (state: SignalingState) => void): () => void {
    this.stateHandlers.add(handler);
    return () => {
      this.stateHandlers.delete(handler);
    };
  }

  private setState(next: SignalingState): void {
    if (this._state === next) return;
    this._state = next;
    for (const handler of this.stateHandlers) {
      handler(next);
    }
  }

  private flushQueue(): void {
    if (!this.ws || this.ws.readyState !== WS_OPEN) return;
    while (this.pendingQueue.length > 0) {
      const msg = this.pendingQueue.shift();
      if (msg) {
        this.ws.send(JSON.stringify(msg));
      }
    }
  }

  private scheduleReconnect(): void {
    this.setState('reconnecting');
    const delay = Math.min(
      this.reconnectDelayMs * Math.pow(2, this.reconnectAttempts),
      this.maxReconnectDelayMs
    );
    this.reconnectAttempts += 1;
    this.reconnectTimer = setTimeout(() => {
      this.connect().catch(() => {
        // Reconnect loop handles further retries via onclose
      });
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    if (this.heartbeatIntervalMs <= 0) return;
    this.heartbeatTimer = setInterval(() => {
      if (this.ws && this.ws.readyState === WS_OPEN) {
        this.ws.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
      }
    }, this.heartbeatIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }
}
