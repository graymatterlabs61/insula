/** Builds small GGUF v3 files for tests. Values: string, boolean, { u32 }, { u32s: [] }, or string[]. Tensor dims are in GGUF order. */
export type FixtureValue = string | boolean | { u32: number } | { u32s: number[] } | string[];

export function ggufBytes(o: { meta: Record<string, FixtureValue>; tensors: { name: string; dims: number[] }[] }): Uint8Array {
  const parts: number[] = [];
  const u8 = (n: number) => parts.push(n & 0xff);
  const u32 = (n: number) => {
    for (let i = 0; i < 4; i++) u8(n >>> (8 * i));
  };
  const u64 = (n: number) => {
    u32(n % 2 ** 32);
    u32(Math.floor(n / 2 ** 32));
  };
  const str = (s: string) => {
    const b = new TextEncoder().encode(s);
    u64(b.length);
    for (const x of b) u8(x);
  };
  for (const c of 'GGUF') u8(c.charCodeAt(0));
  u32(3);
  u64(o.tensors.length);
  u64(Object.keys(o.meta).length);
  for (const [k, v] of Object.entries(o.meta)) {
    str(k);
    if (typeof v === 'string') {
      u32(8);
      str(v);
    } else if (typeof v === 'boolean') {
      u32(7);
      u8(v ? 1 : 0);
    } else if (Array.isArray(v)) {
      u32(9);
      u32(8);
      u64(v.length);
      for (const s of v) str(s);
    } else if ('u32s' in v) {
      u32(9);
      u32(4);
      u64(v.u32s.length);
      for (const n of v.u32s) u32(n);
    } else {
      u32(4);
      u32(v.u32);
    }
  }
  for (const t of o.tensors) {
    str(t.name);
    u32(t.dims.length);
    for (const d of t.dims) u64(d);
    u32(0);
    u64(0);
  }
  return Uint8Array.from(parts);
}
