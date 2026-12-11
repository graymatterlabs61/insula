import { simulatedMachine } from './machines.ts';
import { describe, it, expect } from 'vitest';
import { parseSafetensorsHeader, loraInfo, loraCompatible, gradeVariant, ManifestSchema } from '../src/index.ts';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';

/** Builds the first bytes of a safetensors file: u64 little-endian header length, then the JSON header. */
export function header(meta: Record<string, string>, tensors: string[] = ['lora_unet_x.lora_down.weight']): Uint8Array {
  const obj: Record<string, unknown> = { __metadata__: meta };
  for (const t of tensors) obj[t] = { dtype: 'F16', shape: [4, 4], data_offsets: [0, 32] };
  const json = new TextEncoder().encode(JSON.stringify(obj));
  const out = new Uint8Array(8 + json.length);
  new DataView(out.buffer).setBigUint64(0, BigInt(json.length), true);
  out.set(json, 8);
  return out;
}

describe('LoRA files', () => {
  it('parses a safetensors header', () => {
    const h = parseSafetensorsHeader(header({ a: 'b' }, ['t1', 't2']));
    expect(h?.metadata).toEqual({ a: 'b' });
    expect(h?.tensors).toEqual(['t1', 't2']);
    expect(parseSafetensorsHeader(new Uint8Array([1, 2, 3]))).toBeNull();
    const bad = header({});
    new DataView(bad.buffer).setBigUint64(0, 10n ** 12n, true);
    expect(parseSafetensorsHeader(bad)).toBeNull();
  });

  it('keeps each tensor shape, and skips shapes that are not number lists', () => {
    const h = parseSafetensorsHeader(header({}, ['t1']));
    expect(h?.shapes).toEqual({ t1: [4, 4] });
    const json = new TextEncoder().encode(JSON.stringify({ odd: { dtype: 'F16', shape: 'nope' } }));
    const buf = new Uint8Array(8 + json.length);
    new DataView(buf.buffer).setBigUint64(0, BigInt(json.length), true);
    buf.set(json, 8);
    expect(parseSafetensorsHeader(buf)?.shapes).toEqual({});
  });

  it('reads arch from ss_base_model_version and modelspec.architecture', () => {
    expect(loraInfo(parseSafetensorsHeader(header({ ss_base_model_version: 'sdxl_base_v1-0' }))!).arch).toBe('sdxl');
    expect(loraInfo(parseSafetensorsHeader(header({ ss_base_model_version: 'sd_v1' }))!).arch).toBe('sd15');
    expect(loraInfo(parseSafetensorsHeader(header({ 'modelspec.architecture': 'flux-1-dev/lora' }))!).arch).toBe('flux');
    expect(loraInfo(parseSafetensorsHeader(header({ 'modelspec.architecture': 'z-image-turbo/lora' }))!).arch).toBe('zimage');
  });

  it('falls back to tensor names', () => {
    const arch = (t: string[]) => loraInfo(parseSafetensorsHeader(header({}, t))!).arch;
    expect(arch(['lora_te2_text_model_encoder_layers_0.lora_up.weight'])).toBe('sdxl');
    expect(arch(['lora_unet_double_blocks_0_img_attn_proj.lora_down.weight'])).toBe('flux');
    expect(arch(['lora_unet_down_blocks_0_attentions_0.lora_up.weight'])).toBe('sd15');
    expect(arch(['diffusion_model.blocks.0.cross_attn.k.lora_A.weight', 'diffusion_model.blocks.0.self_attn.q.lora_A.weight'])).toBe('wan');
    expect(arch(['something_else.weight'])).toBeNull();
  });

  it('takes the top trigger words from ss_tag_frequency', () => {
    const freq = JSON.stringify({ '10_set': { 'mxstyle': 40, 'outdoors': 3, 'red coat': 12 }, '5_other': { 'mxstyle': 5, 'night': 9 } });
    expect(loraInfo(parseSafetensorsHeader(header({ ss_tag_frequency: freq }))!).triggers.slice(0, 3)).toEqual(['mxstyle', 'red coat', 'night']);
    expect(loraInfo(parseSafetensorsHeader(header({ 'modelspec.trigger_phrase': 'ohwx, studio light' }))!).triggers).toEqual(['ohwx', 'studio light']);
    expect(loraInfo(parseSafetensorsHeader(header({ ss_tag_frequency: '{not json' }))!).triggers).toEqual([]);
  });

  it('compatibility is null when either side is unknown', () => {
    expect(loraCompatible('sdxl', 'sdxl')).toBe(true);
    expect(loraCompatible('sd15', 'sdxl')).toBe(false);
    expect(loraCompatible(null, 'sdxl')).toBeNull();
    expect(loraCompatible('flux', undefined)).toBeNull();
    expect(loraCompatible('flux', 'chroma')).toBeNull();
    expect(loraCompatible('wan', 'wan5b')).toBeNull();
  });

  it('adds LoRA size to the memory need', () => {
    const m = ManifestSchema.parse(parse(readFileSync(new URL('../../../catalog/sdxl-base-1.0.yaml', import.meta.url), 'utf8')));
    const hw = simulatedMachine('desk-3090-24gb').profile;
    const base = gradeVariant(m, m.variants[0], hw);
    const withLora = gradeVariant(m, m.variants[0], hw, { extraMB: 800 });
    expect(withLora.needMB - base.needMB).toBe(800);
  });
});

describe('Krea 2 LoRAs', () => {
  it('are told from ai-toolkit metadata or from tensor names, and fit Krea 2 models only', () => {
    expect(loraInfo(parseSafetensorsHeader(header({ ss_base_model_version: 'krea2' }))!).arch).toBe('krea2');
    const arch = (t: string[]) => loraInfo(parseSafetensorsHeader(header({}, t))!).arch;
    expect(arch(['transformer.text_fusion.layerwise_blocks.0.attn.to_gate.lora_A.weight'])).toBe('krea2');
    expect(arch(['lora_unet_blocks_0_attn_gate.lora_down.weight'])).toBe('krea2');
    expect(loraCompatible('krea2', 'krea2')).toBe(true);
    expect(loraCompatible('krea2', 'zimage')).toBe(false);
  });
});

describe('MOSS Image LoRAs', () => {
  it('are told from base_model metadata or tensor names, carry their trigger, and flag adult LoRAs as Unfiltered', () => {
    const meta = { base_model: 'OpenMOSS-Team/MOSS-Image-SFT', trigger: 'moss_xvstyle', format: 'comfyui-native-moss-image-lora' };
    const info = loraInfo(parseSafetensorsHeader(header(meta))!);
    expect(info).toEqual({ arch: 'moss', triggers: ['moss_xvstyle'], unfiltered: false });
    expect(loraInfo(parseSafetensorsHeader(header({}, ['diffusion_model.layers.0.proj.ffn_up_gate.lora_A.weight']))!).arch).toBe('moss');
    expect(loraInfo(parseSafetensorsHeader(header({ ...meta, note: 'NSFW uncensored' }))!).unfiltered).toBe(true);
    expect(loraCompatible('moss', 'moss-image')).toBe(true);
    expect(loraCompatible('moss', 'zimage')).toBe(false);
  });
});
