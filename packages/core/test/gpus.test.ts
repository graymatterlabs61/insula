import { describe, it, expect } from 'vitest';
import { lookupGpu } from '../src/index.ts';

describe('GPU table', () => {
  it('knows RTX 50-series desktop and laptop GPUs', () => {
    const ti = lookupGpu('NVIDIA GeForce RTX 5070 Ti Laptop GPU');
    expect(ti?.key).toBe('rtx 5070 ti laptop');
    expect(ti?.memGB).toBe(12);
    expect(lookupGpu('NVIDIA GeForce RTX 5070 Laptop GPU')?.key).toBe('rtx 5070 laptop');
    expect(lookupGpu('NVIDIA GeForce RTX 5070 Ti')?.key).toBe('rtx 5070 ti');
    expect(lookupGpu('NVIDIA GeForce RTX 5090')?.memGB).toBe(32);
    expect(lookupGpu('NVIDIA GeForce RTX 5060 Ti')?.key).toBe('rtx 5060 ti');
    expect(lookupGpu('NVIDIA GeForce RTX 5090 Laptop GPU')?.memGB).toBe(24);
  });
});
