import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocketSignalingAdapter, type WebSocketLike } from '../src';

class FakeSocket implements WebSocketLike {
  static instances: FakeSocket[] = [];
  readyState = 0;
  sent: string[] = [];
  closed = false;
  onopen: ((ev: unknown) => void) | null = null;
  onclose: ((ev: unknown) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;

  constructor(public url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  open(): void {
    this.readyState = 1;
    this.onopen?.({});
  }

  drop(): void {
    this.readyState = 3;
    this.onclose?.({});
  }

  receive(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
}

afterEach(() => {
  FakeSocket.instances = [];
  vi.useRealTimers();
});

describe('WebSocketSignalingAdapter', () => {
  it('shares a single socket between concurrent connect() calls', async () => {
    const adapter = new WebSocketSignalingAdapter({ url: 'ws://x', WebSocketImpl: FakeSocket });
    const a = adapter.connect();
    const b = adapter.connect();
    expect(FakeSocket.instances).toHaveLength(1);
    FakeSocket.instances[0].open();
    await Promise.all([a, b]);
    expect(adapter.state).toBe('connected');
    await adapter.disconnect();
  });

  it('drops stale queued messages after an unexpected disconnect', async () => {
    vi.useFakeTimers();
    const adapter = new WebSocketSignalingAdapter({
      url: 'ws://x',
      WebSocketImpl: FakeSocket,
      heartbeatIntervalMs: 0,
      reconnectDelayMs: 10,
    });
    const p = adapter.connect();
    FakeSocket.instances[0].open();
    await p;

    FakeSocket.instances[0].drop();
    expect(adapter.state).toBe('reconnecting');
    adapter.send({ type: 'ice-candidate', roomId: 'r', from: 'a', to: 'b', candidate: {} });
    adapter.send({ type: 'ping' });

    await vi.advanceTimersByTimeAsync(10);
    expect(FakeSocket.instances).toHaveLength(2);
    // Messages sent while the old socket was already closed are still delivered after reconnect...
    FakeSocket.instances[1].open();
    expect(FakeSocket.instances[1].sent).toHaveLength(2);

    // ...but anything queued *before* the drop is discarded.
    FakeSocket.instances[1].readyState = 0;
    adapter.send({ type: 'ping' });
    FakeSocket.instances[1].drop();
    await vi.advanceTimersByTimeAsync(20);
    FakeSocket.instances[2].open();
    expect(FakeSocket.instances[2].sent).toHaveLength(0);
    await adapter.disconnect();
  });

  it('forces a reconnect when the server stops answering heartbeats', async () => {
    vi.useFakeTimers();
    const adapter = new WebSocketSignalingAdapter({
      url: 'ws://x',
      WebSocketImpl: FakeSocket,
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 250,
      reconnectDelayMs: 10,
    });
    const states: string[] = [];
    adapter.onStateChange((s) => states.push(s));
    const p = adapter.connect();
    const first = FakeSocket.instances[0];
    first.open();
    await p;

    await vi.advanceTimersByTimeAsync(100);
    first.receive({ type: 'pong' });
    // Server goes silent.
    await vi.advanceTimersByTimeAsync(400);

    expect(first.closed).toBe(true);
    expect(states).toContain('reconnecting');
    await vi.advanceTimersByTimeAsync(20);
    expect(FakeSocket.instances.length).toBeGreaterThanOrEqual(2);
    await adapter.disconnect();
  });

  it('never enforces the heartbeat timeout against servers that do not send pong', async () => {
    vi.useFakeTimers();
    const adapter = new WebSocketSignalingAdapter({
      url: 'ws://x',
      WebSocketImpl: FakeSocket,
      heartbeatIntervalMs: 100,
      heartbeatTimeoutMs: 250,
    });
    const p = adapter.connect();
    FakeSocket.instances[0].open();
    await p;

    await vi.advanceTimersByTimeAsync(1000);
    expect(FakeSocket.instances[0].closed).toBe(false);
    expect(adapter.state).toBe('connected');
    await adapter.disconnect();
  });
});
