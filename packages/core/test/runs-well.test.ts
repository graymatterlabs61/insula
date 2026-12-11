import { describe, expect, it } from 'vitest';
import { runsWell, type Grade, type Tier } from '../src/index.ts';

const g = (tier: Tier, speed: Grade['speed'] = null): Grade => ({ tier, basis: 'estimated', needMB: 1, budgetMB: 1, deviceId: null, plan: [], speed, reason: '', rough: false });
const sp = (value: number, unit: NonNullable<Grade['speed']>['unit']) => ({ value, low: value, high: value, unit });

describe('runsWell', () => {
  it('best and good run well with or without a GPU', () => {
    for (const t of ['best', 'good'] as const) for (const gpu of [true, false]) expect(runsWell(g(t), gpu)).toBe(true);
  });

  it('slow and none never run well', () => {
    for (const t of ['slow', 'none'] as const) for (const gpu of [true, false]) expect(runsWell(g(t, sp(100, 'tok/s')), gpu)).toBe(false);
  });

  it('cpu tier counts on a machine with no GPU when chat reaches 5 tok/s', () => {
    expect(runsWell(g('cpu', sp(5, 'tok/s')), false)).toBe(true);
    expect(runsWell(g('cpu', sp(4.9, 'tok/s')), false)).toBe(false);
  });

  it('cpu tier counts on a machine with no GPU when an image takes 90 s or less', () => {
    expect(runsWell(g('cpu', sp(90, 's/img')), false)).toBe(true);
    expect(runsWell(g('cpu', sp(91, 's/img')), false)).toBe(false);
  });

  it('cpu tier never counts when the machine has a GPU', () => {
    expect(runsWell(g('cpu', sp(6, 'tok/s')), true)).toBe(false);
  });

  it('cpu tier with a video speed or no speed does not count', () => {
    expect(runsWell(g('cpu', sp(10, 's/clip')), false)).toBe(false);
    expect(runsWell(g('cpu'), false)).toBe(false);
  });
});
