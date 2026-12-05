type EventHandler = (...args: never[]) => void;

export class TypedEventEmitter<Events extends { [K in keyof Events]: EventHandler }> {
  private listeners = new Map<keyof Events, Set<EventHandler>>();

  on<K extends keyof Events>(event: K, handler: Events[K]): () => void {
    let set = this.listeners.get(event);
    if (!set) {
      set = new Set();
      this.listeners.set(event, set);
    }
    set.add(handler);
    return () => this.off(event, handler);
  }

  once<K extends keyof Events>(event: K, handler: Events[K]): () => void {
    const wrapper = ((...args: Parameters<Events[K]>) => {
      this.off(event, wrapper);
      (handler as (...a: Parameters<Events[K]>) => void)(...args);
    }) as Events[K];
    return this.on(event, wrapper);
  }

  off<K extends keyof Events>(event: K, handler: Events[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    set.delete(handler);
    if (set.size === 0) {
      this.listeners.delete(event);
    }
  }

  protected emit<K extends keyof Events>(event: K, ...args: Parameters<Events[K]>): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const handler of Array.from(set)) {
      (handler as (...a: Parameters<Events[K]>) => void)(...args);
    }
  }

  removeAllListeners(): void {
    this.listeners.clear();
  }
}
