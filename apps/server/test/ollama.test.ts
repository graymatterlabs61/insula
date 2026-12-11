import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { readOllama } from '../src/library/ollama.ts';

const dir = mkdtempSync(join(tmpdir(), 'insula-ollama-'));
const hex = (c: string) => c.repeat(64);
const manifest = (layers: { mediaType: string; digest: string; size?: number }[]) =>
  JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.docker.distribution.manifest.v2+json', config: { digest: `sha256:${hex('0')}` }, layers });
const put = (rel: string, text: string) => {
  const p = join(dir, ...rel.split('/'));
  mkdirSync(join(p, '..'), { recursive: true });
  writeFileSync(p, text);
};

beforeAll(() => {
  put(`blobs/sha256-${hex('a')}`, 'GGUF-model-bytes');
  put(`blobs/sha256-${hex('b')}`, 'GGUF-projector');
  put(`blobs/sha256-${hex('c')}`, 'GGUF-other-model');
  put('manifests/registry.ollama.ai/library/qwen3/8b', manifest([
    { mediaType: 'application/vnd.ollama.image.model', digest: `sha256:${hex('a')}` },
    { mediaType: 'application/vnd.ollama.image.projector', digest: `sha256:${hex('b')}` },
    { mediaType: 'application/vnd.ollama.image.template', digest: `sha256:${hex('d')}` },
  ]));
  put('manifests/hf.co/bartowski/Some-Model-GGUF/Q4_K_M', manifest([{ mediaType: 'application/vnd.ollama.image.model', digest: `sha256:${hex('c')}` }]));
  put('manifests/registry.ollama.ai/someone/tiny/latest', manifest([{ mediaType: 'application/vnd.ollama.image.model', digest: `sha256:${hex('c')}` }]));
  // Blob missing on disk.
  put('manifests/registry.ollama.ai/library/gone/latest', manifest([{ mediaType: 'application/vnd.ollama.image.model', digest: `sha256:${hex('e')}` }]));
  // A digest that tries to leave the blobs folder.
  put('manifests/registry.ollama.ai/library/evil/latest', manifest([{ mediaType: 'application/vnd.ollama.image.model', digest: 'sha256:../../../etc/passwd' }]));
  // Newer safetensors-style models have no single model layer.
  put('manifests/registry.ollama.ai/library/tensors/latest', manifest([{ mediaType: 'application/vnd.ollama.image.tensor; name=x', digest: `sha256:${hex('a')}` }]));
  put('manifests/registry.ollama.ai/library/broken/latest', '{not json');
});

describe('readOllama', () => {
  it('turns each manifest into a model file named like Ollama names it, with its vision projector', async () => {
    const files = await readOllama(dir);
    expect(files.map((f) => [f.name, f.path === join(dir, 'blobs', `sha256-${hex(f.name === 'qwen3:8b' ? 'a' : 'c')}`)]).sort()).toEqual([
      ['hf.co/bartowski/Some-Model-GGUF:Q4_K_M', true],
      ['qwen3:8b', true],
      ['someone/tiny:latest', true],
    ]);
    const q = files.find((f) => f.name === 'qwen3:8b')!;
    expect(q).toMatchObject({ category: 'llm', format: 'gguf', root: dir, size: 'GGUF-model-bytes'.length, mmproj: join(dir, 'blobs', `sha256-${hex('b')}`) });
  });

  it('returns nothing for a folder without manifests', async () => {
    expect(await readOllama(join(dir, 'blobs'))).toEqual([]);
  });
});
