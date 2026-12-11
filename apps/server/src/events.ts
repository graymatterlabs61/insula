export type EventType =
  | 'job.queued' | 'job.progress' | 'job.done' | 'job.failed' | 'job.cancelled'
  | 'download.progress' | 'download.done' | 'download.failed'
  | 'engine.status' | 'hardware.sample' | 'library.changed' | 'settings.changed' | 'outputs.changed';

export interface BusEvent {
  type: EventType;
  payload: unknown;
  at: number;
}

export class EventBus {
  private subs = new Set<(e: BusEvent) => void>();
  emit(type: EventType, payload: unknown): void {
    const e = { type, payload, at: Date.now() };
    for (const s of this.subs) {
      try {
        s(e);
      } catch {
        /* a broken subscriber must not break the emitter */
      }
    }
  }
  subscribe(fn: (e: BusEvent) => void): () => void {
    this.subs.add(fn);
    return () => this.subs.delete(fn);
  }
  get size(): number {
    return this.subs.size;
  }
}
