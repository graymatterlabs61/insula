import { open } from 'node:fs/promises';
import { headerLength, loraInfo, parseSafetensorsHeader, type LoraArch } from '@graymatterlabs/core';

export interface LoraEntry {
  path: string;
  name: string;
  /** Path relative to its loras folder, as engines list it. */
  rel: string;
  sizeBytes: number;
  arch: LoraArch | null;
  triggers: string[];
  /** Made for adult content (by name or metadata): any model it is used with counts as Unfiltered. */
  unfiltered: boolean;
  /** The app whose folder holds the LoRA; absent for Insula's own folders. */
  app?: string;
}

/** Reads only the safetensors header of a LoRA file. Unreadable or non-safetensors files give arch null, no triggers. */
export async function readLoraInfo(path: string): Promise<{ arch: LoraArch | null; triggers: string[]; unfiltered: boolean }> {
  const none = { arch: null, triggers: [], unfiltered: false };
  let fh;
  try {
    fh = await open(path, 'r');
    const first = new Uint8Array(8);
    const { bytesRead } = await fh.read(first, 0, 8, 0);
    const len = bytesRead === 8 ? headerLength(first) : null;
    if (!len) return none;
    const buf = new Uint8Array(len);
    await fh.read(buf, 0, len, 0);
    const h = parseSafetensorsHeader(buf);
    return h ? loraInfo(h) : none;
  } catch {
    return none;
  } finally {
    await fh?.close();
  }
}
