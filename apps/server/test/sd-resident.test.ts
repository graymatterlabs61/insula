import { describe, expect, it } from 'vitest';
import { Arbiter } from '../src/engines/arbiter.ts';
import type { EngineAdapter } from '../src/engines/types.ts';
import { sdResidentMB } from '../src/jobs/queue.ts';

const engine = (id: 'sd' | 'llama') => {
  let held = false;
  const e = { id, unloads: 0, holdsMemory: () => held, unload: async () => { held = false; e.unloads++; }, hold: () => (held = true) };
  return e as typeof e & EngineAdapter;
};

describe('image engine memory accounting', () => {
  it('counts the weights sd-server keeps resident, not just the largest stage', () => {
    expect(sdResidentMB(13798, 19732, 0)).toBe(19732);
    expect(sdResidentMB(9000, 6624, 150.4)).toBe(9000);
  });

  it('a chat after an image job unloads the image engine when weights + chat exceed the budget', async () => {
    // 3090: Z-Image bf16 peak 13798 MB, weights 19732 MB; chat 7699 MB; budget 23500 MB. Peak + chat fits, weights + chat do not.
    const arbiter = new Arbiter({ budgetMB: () => 23500 });
    const sd = engine('sd');
    const llama = engine('llama');
    (await arbiter.acquire('sd', sd, sdResidentMB(13798, 19732, 0)))();
    sd.hold();
    (await arbiter.acquire('llama', llama, 7699))();
    expect(sd.unloads).toBe(1);
  });
});
