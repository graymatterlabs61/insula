import { EngineError, type EngineAdapter, type EngineId } from './types.ts';

/**
 * One GPU lane. Leases are granted one at a time; before granting, any other engine that still
 * holds memory is unloaded if both would not fit in the device budget.
 */
export class Arbiter {
  private holders = new Map<EngineId, { engine: EngineAdapter; mb: number }>();
  private tail: Promise<void> = Promise.resolve();

  constructor(private o: { budgetMB: () => number }) {}

  note(id: EngineId, engine: EngineAdapter, mb: number): void {
    this.holders.set(id, { engine, mb });
  }

  async acquire(id: EngineId, engine: EngineAdapter, needMB: number, signal?: AbortSignal): Promise<() => void> {
    let release!: () => void;
    const mine = new Promise<void>((r) => (release = r));
    const prev = this.tail;
    this.tail = prev.then(() => mine);
    // A cancelled waiter leaves at once; the chain still holds later waiters until the current holder releases.
    const aborted = new Promise<'aborted'>((r) => {
      if (signal?.aborted) r('aborted');
      signal?.addEventListener('abort', () => r('aborted'), { once: true });
    });
    const won = await Promise.race([prev.then(() => 'ready' as const), aborted]);
    if (won === 'aborted' || signal?.aborted) {
      release();
      throw new EngineError('Cancelled', 'cancelled');
    }
    try {
      for (const [other, h] of this.holders) {
        if (other === id) continue;
        if (!h.engine.holdsMemory()) {
          this.holders.delete(other);
          continue;
        }
        if (h.mb + needMB > this.o.budgetMB()) {
          await h.engine.unload();
          this.holders.delete(other);
        }
      }
      this.holders.set(id, { engine, mb: needMB });
    } catch (e) {
      release();
      throw e;
    }
    let done = false;
    return () => {
      if (!done) {
        done = true;
        release();
      }
    };
  }
}
