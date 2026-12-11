import { describe, expect, it } from 'vitest';
import { posix, win32 } from 'node:path';
import { findOtherApps, parseExtraModelPaths, type SourceFs } from '../src/library/sources.ts';

/** An in-memory file system. Keys are absolute paths; a string value is a file, null is a folder. */
function fakeFs(platform: 'win32' | 'linux' | 'darwin', entries: Record<string, string | null>): SourceFs {
  const p = platform === 'win32' ? win32 : posix;
  const norm = (x: string) => {
    const r = p.resolve(x);
    return platform === 'win32' ? r.toLowerCase() : r;
  };
  const map = new Map<string, { real: string; content: string | null }>();
  for (const [k, v] of Object.entries(entries)) {
    map.set(norm(k), { real: p.resolve(k), content: v });
    // every parent of an entry is a folder
    let d = p.dirname(p.resolve(k));
    while (d !== p.dirname(d)) {
      if (!map.has(norm(d))) map.set(norm(d), { real: d, content: null });
      d = p.dirname(d);
    }
  }
  return {
    exists: (x) => map.has(norm(x)),
    isDir: (x) => map.get(norm(x))?.content === null,
    read: (x) => map.get(norm(x))?.content ?? null,
    list: (x) => [...map.entries()].filter(([k, e]) => e.content === null && k !== norm(x) && p.dirname(k) === norm(x)).map(([, e]) => p.basename(e.real)),
  };
}

const WIN_ENV = { APPDATA: 'C:\\Users\\nil\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\nil\\AppData\\Local', USERPROFILE: 'C:\\Users\\nil' };
const WIN_HOME = 'C:\\Users\\nil';

describe('findOtherApps on Windows', () => {
  it('finds a portable ComfyUI on another drive', () => {
    const fs = fakeFs('win32', { 'E:\\ComfyUI_windows_portable\\ComfyUI\\models\\checkpoints': null });
    const found = findOtherApps({ platform: 'win32', home: WIN_HOME, env: WIN_ENV, fs });
    expect(found).toEqual([expect.objectContaining({ app: 'ComfyUI', path: 'E:\\ComfyUI_windows_portable\\ComfyUI\\models', kind: 'folder' })]);
  });

  it('follows the ComfyUI Desktop basePath setting', () => {
    const fs = fakeFs('win32', {
      'C:\\Users\\nil\\AppData\\Roaming\\ComfyUI\\config.json': JSON.stringify({ installState: 'installed', basePath: 'D:\\Comfy Data\\' }),
      'D:\\Comfy Data\\models\\loras': null,
    });
    const found = findOtherApps({ platform: 'win32', home: WIN_HOME, env: WIN_ENV, fs });
    expect(found).toEqual([expect.objectContaining({ app: 'ComfyUI', path: 'D:\\Comfy Data\\models', via: 'ComfyUI Desktop settings' })]);
  });

  it('follows the newer Comfy Desktop installs list and its shared models folder', () => {
    const fs = fakeFs('win32', {
      'C:\\Users\\nil\\AppData\\Roaming\\Comfy Desktop\\installations.json': JSON.stringify([{ id: 'inst-1', installPath: 'E:\\Comfy-Desktop\\ComfyUI-Installs\\ComfyUI' }]),
      'C:\\Users\\nil\\AppData\\Roaming\\Comfy Desktop\\shared_model_paths.yaml': "comfy.desktop_0:\n  base_path: 'E:\\Comfy-Desktop\\ComfyUI-Shared\\models'\n  is_default: true\n  'checkpoints': 'checkpoints/'\n  'loras': 'loras/'\n",
      'E:\\Comfy-Desktop\\ComfyUI-Installs\\ComfyUI\\ComfyUI\\models\\loras': null,
      'E:\\Comfy-Desktop\\ComfyUI-Shared\\models\\checkpoints': null,
      'E:\\Comfy-Desktop\\ComfyUI-Shared\\models\\loras': null,
    });
    const found = findOtherApps({ platform: 'win32', home: WIN_HOME, env: WIN_ENV, fs });
    expect(found.map((f) => f.path)).toEqual(expect.arrayContaining([
      'E:\\Comfy-Desktop\\ComfyUI-Installs\\ComfyUI\\ComfyUI\\models',
      'E:\\Comfy-Desktop\\ComfyUI-Shared\\models\\checkpoints',
      'E:\\Comfy-Desktop\\ComfyUI-Shared\\models\\loras',
    ]));
  });

  it('adds the folders an extra_model_paths.yaml points to, with their category', () => {
    const yaml = [
      '#config for a1111 ui',
      'a111:',
      '    base_path: D:\\Art\\webui\\',
      '    checkpoints: models/Stable-diffusion',
      '    configs: models/Stable-diffusion',
      '    loras: |',
      '         models/Lora',
      '         models/LyCORIS',
      '    vae: models/VAE',
    ].join('\n');
    const fs = fakeFs('win32', {
      'C:\\ComfyUI_windows_portable\\ComfyUI\\models\\vae': null,
      'C:\\ComfyUI_windows_portable\\ComfyUI\\extra_model_paths.yaml': yaml,
      'D:\\Art\\webui\\models\\Stable-diffusion': null,
      'D:\\Art\\webui\\models\\Lora': null,
    });
    const found = findOtherApps({ platform: 'win32', home: WIN_HOME, env: WIN_ENV, fs });
    expect(found.map((f) => [f.app, f.path, f.category ?? null])).toEqual([
      ['ComfyUI', 'C:\\ComfyUI_windows_portable\\ComfyUI\\models', null],
      ['ComfyUI', 'D:\\Art\\webui\\models\\Stable-diffusion', 'checkpoints'],
      ['ComfyUI', 'D:\\Art\\webui\\models\\Lora', 'loras'],
    ]);
    expect(found[1].via).toBe('extra_model_paths.yaml');
  });

  it('scans a whole app folder once when a ComfyUI yaml also points into it', () => {
    const yaml = ['a111:', '    base_path: D:\\stable-diffusion-webui\\', '    checkpoints: models/Stable-diffusion', '    loras: models/Lora'].join('\n');
    const fs = fakeFs('win32', {
      'C:\\ComfyUI_windows_portable\\ComfyUI\\models\\vae': null,
      'C:\\ComfyUI_windows_portable\\ComfyUI\\extra_model_paths.yaml': yaml,
      'D:\\stable-diffusion-webui\\models\\Stable-diffusion': null,
      'D:\\stable-diffusion-webui\\models\\Lora': null,
    });
    const found = findOtherApps({ platform: 'win32', home: WIN_HOME, env: WIN_ENV, fs });
    expect(found.map((f) => [f.app, f.path])).toEqual([
      ['ComfyUI', 'C:\\ComfyUI_windows_portable\\ComfyUI\\models'],
      ['A1111/Forge', 'D:\\stable-diffusion-webui\\models'],
    ]);
  });

  it('follows the LM Studio home pointer and keeps LM Studio away from the image engine', () => {
    const fs = fakeFs('win32', {
      'C:\\Users\\nil\\.lmstudio-home-pointer': 'X:\\LM Studio\r\n',
      'X:\\LM Studio\\models\\lmstudio-community': null,
    });
    const found = findOtherApps({ platform: 'win32', home: WIN_HOME, env: WIN_ENV, fs });
    expect(found).toEqual([expect.objectContaining({ app: 'LM Studio', path: 'X:\\LM Studio\\models', llmOnly: true, category: 'llm' })]);
  });

  it('finds Ollama from OLLAMA_MODELS and from its default folder, once each', () => {
    const fs = fakeFs('win32', {
      'D:\\ollama\\manifests\\registry.ollama.ai': null,
      'D:\\ollama\\blobs': null,
      'C:\\Users\\nil\\.ollama\\models\\manifests\\registry.ollama.ai': null,
    });
    const found = findOtherApps({ platform: 'win32', home: WIN_HOME, env: { ...WIN_ENV, OLLAMA_MODELS: 'D:\\ollama' }, fs });
    expect(found.map((f) => [f.app, f.path, f.kind, f.via])).toEqual([
      ['Ollama', 'D:\\ollama', 'ollama', 'OLLAMA_MODELS'],
      ['Ollama', 'C:\\Users\\nil\\.ollama\\models', 'ollama', 'default folder'],
    ]);
  });

  it('ignores an Ollama folder that has no manifests', () => {
    const fs = fakeFs('win32', { 'C:\\Users\\nil\\.ollama\\models\\blobs': null });
    expect(findOtherApps({ platform: 'win32', home: WIN_HOME, env: WIN_ENV, fs })).toEqual([]);
  });

  it('finds GPT4All and Jan chat models', () => {
    const fs = fakeFs('win32', {
      'C:\\Users\\nil\\AppData\\Local\\nomic.ai\\GPT4All\\x.gguf': 'g',
      'C:\\Users\\nil\\AppData\\Roaming\\Jan\\data\\llamacpp\\models': null,
    });
    const found = findOtherApps({ platform: 'win32', home: WIN_HOME, env: WIN_ENV, fs });
    expect(found.map((f) => [f.app, f.category, f.llmOnly])).toEqual([
      ['Jan', 'llm', true],
      ['GPT4All', 'llm', true],
    ]);
  });

  it('lists a folder found two ways only once', () => {
    const fs = fakeFs('win32', {
      'C:\\Users\\nil\\AppData\\Roaming\\ComfyUI\\config.json': JSON.stringify({ basePath: 'C:\\Users\\nil\\Documents\\ComfyUI' }),
      'C:\\Users\\nil\\Documents\\ComfyUI\\models\\checkpoints': null,
    });
    const found = findOtherApps({ platform: 'win32', home: WIN_HOME, env: WIN_ENV, fs });
    expect(found).toHaveLength(1);
  });

  it('survives a broken config file', () => {
    const fs = fakeFs('win32', { 'C:\\Users\\nil\\AppData\\Roaming\\ComfyUI\\config.json': '{not json' });
    expect(findOtherApps({ platform: 'win32', home: WIN_HOME, env: WIN_ENV, fs })).toEqual([]);
  });
});

describe('findOtherApps on Linux and macOS', () => {
  it('finds the Ollama service folder, Pinokio ComfyUI and the Hugging Face cache', () => {
    const fs = fakeFs('linux', {
      '/usr/share/ollama/.ollama/models/manifests': null,
      '/home/nil/pinokio/api/comfy.git/app/models/checkpoints': null,
      '/home/nil/.cache/huggingface/hub/models--x--y': null,
    });
    const found = findOtherApps({ platform: 'linux', home: '/home/nil', env: {}, fs });
    expect(found.map((f) => [f.app, f.path])).toEqual([
      ['Pinokio', '/home/nil/pinokio/api/comfy.git/app/models'],
      ['Ollama', '/usr/share/ollama/.ollama/models'],
      ['Hugging Face', '/home/nil/.cache/huggingface/hub'],
    ]);
    expect(found[2]).toMatchObject({ only: ['gguf'], llmOnly: true });
  });

  it('finds LM Studio in its default folder on macOS', () => {
    const fs = fakeFs('darwin', { '/Users/nil/.lmstudio/models/a/b/c.gguf': 'x' });
    expect(findOtherApps({ platform: 'darwin', home: '/Users/nil', env: {}, fs })).toEqual([expect.objectContaining({ app: 'LM Studio', path: '/Users/nil/.lmstudio/models' })]);
  });
});

describe('parseExtraModelPaths', () => {
  it('reads every section, resolves relative bases against the file, and skips settings that are not model folders', () => {
    const text = [
      'comfyui:',
      '  base_path: ../shared',
      '  is_default: true',
      '  checkpoints: models/checkpoints/',
      '  text_encoders: |',
      '    models/text_encoders',
      '    models/clip',
      '  custom_nodes: custom_nodes/',
      '  download_model_base: models/',
      'other:',
      '  loras: /abs/loras # my loras',
    ].join('\n');
    expect(parseExtraModelPaths(text, '/opt/ComfyUI', 'linux')).toEqual([
      { path: '/opt/shared/models/checkpoints', category: 'checkpoints' },
      { path: '/opt/shared/models/text_encoders', category: 'text_encoders' },
      { path: '/opt/shared/models/clip', category: 'text_encoders' },
      { path: '/abs/loras', category: 'loras' },
    ]);
  });

  it('returns nothing for text that is not YAML', () => {
    expect(parseExtraModelPaths('a: [', '/x', 'linux')).toEqual([]);
  });
});
