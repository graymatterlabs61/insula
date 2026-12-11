import { describe, it, expect } from 'vitest';
import { ManifestSchema, Task, lookupGpu } from '../src/index.ts';

const example = {
  id: 'z-image-turbo',
  name: 'Z-Image Turbo',
  publisher: 'Tongyi-MAI',
  modality: 'image',
  tasks: ['t2i'],
  engine: 'sd',
  sd: { recipe: 'z-image-turbo', defaults: { steps: 9, cfg: 1, width: 1024, height: 1024 } },
  arch: 'zimage',
  params_b: 6.15,
  content: 'filtered',
  license: { id: 'apache-2.0', url: 'https://www.apache.org/licenses/LICENSE-2.0', commercial_use: 'yes', outputs_commercial: 'yes' },
  gated: false,
  source: 'https://huggingface.co/Tongyi-MAI/Z-Image-Turbo',
  variants: [
    {
      id: 'bf16',
      quality: 100,
      files: [
        { role: 'diffusion_model', repo: 'Comfy-Org/z_image_turbo', path: 'split_files/diffusion_models/z_image_turbo_bf16.safetensors', bytes: 12309866400, dest: 'diffusion_models' },
      ],
    },
  ],
  verified: true,
};

describe('ManifestSchema', () => {
  it('accepts the spec example', () => {
    const r = ManifestSchema.safeParse(example);
    expect(r.success).toBe(true);
  });
  it('rejects a manifest without a license', () => {
    const { license, ...rest } = example;
    expect(ManifestSchema.safeParse(rest).success).toBe(false);
  });
  it('rejects an llm manifest without llm shape', () => {
    const r = ManifestSchema.safeParse({ ...example, modality: 'llm', engine: 'llama', tasks: ['chat'], sd: undefined });
    expect(r.success).toBe(false);
  });
});

describe('lookupGpu', () => {
  it('matches the longest key case-insensitively', () => {
    expect(lookupGpu('NVIDIA GeForce RTX 4060 Ti')?.key).toBe('rtx 4060 ti');
    expect(lookupGpu('NVIDIA GeForce RTX 4060 Laptop GPU')?.key).toBe('rtx 4060 laptop');
    expect(lookupGpu('AMD Radeon RX 7800 XT')?.bandwidthGBs).toBe(624);
    expect(lookupGpu('Apple M3 Pro')?.key).toBe('m3 pro');
    expect(lookupGpu('Mystery GPU 9000')).toBeNull();
  });
});

describe('Task', () => {
  it('accepts tools and embedding tasks', () => {
    expect(Task.parse('tools')).toBe('tools');
    expect(Task.parse('embedding')).toBe('embedding');
  });
});
