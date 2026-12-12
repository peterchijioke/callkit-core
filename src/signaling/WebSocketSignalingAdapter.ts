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
  private connectPromise: Promise<void> | null = null;
  private lastFrameAt = 0;
  private pongSeen = false;

  private readonly url: string;
  private readonly protocols?: string | string[];
  private readonly reconnect: boolean;
  private readonly maxReconnectAttempts: number;
  private readonly reconnectDelayMs: number;
  private readonly maxReconnectDelayMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly maxQueueSize: number;
  private readonly WebSocketImpl?: WebSocketConstructor;

  constructor(options: WebSocketSignalingOptions) {
    this.url = options.url;
    this.protocols = options.protocols;
    this.reconnect = options.reconnect ?? true;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? 10;
    this.reconnectDelayMs = options.reconnectDelayMs ?? 1000;
    this.maxReconnectDelayMs = options.maxReconnectDelayMs ?? 15000;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 25000;
    this.heartbeatTimeoutMs =
      options.heartbeatTimeoutMs ??
      (this.heartbeatIntervalMs > 0 ? this.heartbeatIntervalMs * 2 + 5000 : 0);
    this.maxQueueSize = options.maxQueueSize ?? 100;
    this.WebSocketImpl = options.WebSocketImpl;
  }

  get state(): SignalingState {
    return this._state;
  }

  connect(): Promise<void> {
    if (this._state === 'connected') {
      return Promise.resolve();
    }
    // Share an in-flight attempt instead of opening a second socket.
    if (this.connectPromise) {
      return this.connectPromise;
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

    const attempt = new Promise<void>((resolve, reject) => {
      let settled = false;
      const socket = this.protocols ? new WS(this.url, this.protocols) : new WS(this.url);
      this.ws = socket;

      socket.onopen = () => {
        this.reconnectAttempts = 0;
        this.lastFrameAt = Date.now();
        this.pongSeen = false;
        this.setState('connected');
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
          const raw = typeof event.data === 'string' ? event.data : String(event.data);
          const parsed = JSON.parse(raw) as SignalMessage;
          if (parsed.type === 'ping') {
            this.send({ type: 'pong', timestamp: parsed.timestamp ?? Date.now() });
            return;
          }
          if (parsed.type === 'pong') {
            this.pongSeen = true;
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
        if (!settled) {
          settled = true;
          reject(new Error(`WebSocket closed before opening for ${this.url}`));
        }
        // Ignore late close events from sockets we already replaced or manually closed.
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

  private handleSocketClosed(): void {
    this.stopHeartbeat();
    this.ws = null;

    if (this.manualDisconnect) {
      this.setState('disconnected');
      return;
    }

    // Messages queued while the link was down belong to the old session (stale offers/candidates);
    // the call layer re-syncs by re-joining after reconnect.
    this.pendingQueue = [];

    if (this.reconnect && this.reconnectAttempts < this.maxReconnectAttempts) {
      this.scheduleReconnect();
    } else {
      this.setState('disconnected');
    }
  }

  async disconnect(): Promise<void> {
    this.manualDisconnect = true;
    this.clearTimers();
    this.pendingQueue = [];
    this.connectPromise = null;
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
      if (this.pendingQueue.length >= this.maxQueueSize) {
        this.pendingQueue.shift();
      }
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
      const socket = this.ws;
      if (!socket || socket.readyState !== WS_OPEN) return;

      if (
        this.pongSeen &&
        this.heartbeatTimeoutMs > 0 &&
        Date.now() - this.lastFrameAt > this.heartbeatTimeoutMs
      ) {
        // Half-open connection: browsers may take minutes to fire `onclose` on their own.
        socket.onopen = null;
        socket.onmessage = null;
        socket.onerror = null;
        socket.onclose = null;
        try {
          socket.close(4000, 'Heartbeat timeout');
        } catch {
          // Ignore close errors
        }
        this.handleSocketClosed();
        return;
      }

      socket.send(JSON.stringify({ type: 'ping', timestamp: Date.now() }));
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
