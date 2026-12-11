import alibaba from '../assets/providers/alibaba.svg?url';
import bfl from '../assets/providers/bfl.svg?url';
import comfyui from '../assets/providers/comfyui.svg?url';
import gemma from '../assets/providers/gemma.svg?url';
import huggingface from '../assets/providers/huggingface.svg?url';
import hunyuan from '../assets/providers/hunyuan.svg?url';
import ideogram from '../assets/providers/ideogram.svg?url';
import krea from '../assets/providers/krea.svg?url';
import lmstudio from '../assets/providers/lmstudio.svg?url';
import mistral from '../assets/providers/mistral.svg?url';
import ollama from '../assets/providers/ollama.svg?url';
import openai from '../assets/providers/openai.svg?url';
import qwen from '../assets/providers/qwen.svg?url';
import stability from '../assets/providers/stability.svg?url';
import type { CatalogModel } from './types.ts';

export interface Provider {
  id: string;
  label: string;
  logo: string | null;
}

const P: Record<string, Provider> = {
  bfl: { id: 'bfl', label: 'Black Forest Labs', logo: bfl },
  qwen: { id: 'qwen', label: 'Qwen', logo: qwen },
  stability: { id: 'stability', label: 'Stability AI', logo: stability },
  alibaba: { id: 'alibaba', label: 'Alibaba', logo: alibaba },
  krea: { id: 'krea', label: 'Krea', logo: krea },
  ideogram: { id: 'ideogram', label: 'Ideogram', logo: ideogram },
  google: { id: 'google', label: 'Google', logo: gemma },
  mistral: { id: 'mistral', label: 'Mistral AI', logo: mistral },
  openai: { id: 'openai', label: 'OpenAI', logo: openai },
  tencent: { id: 'tencent', label: 'Tencent', logo: hunyuan },
};

/** Model family (manifest.arch) to maker: found files carry the app as publisher, so the family is what names the maker. */
const BY_ARCH: Record<string, string> = {
  flux: 'bfl', chroma: 'bfl', flux2klein: 'bfl', qwenimage: 'qwen', qwenimage21: 'qwen', sd15: 'stability', sdxl: 'stability', sd3: 'stability',
  zimage: 'alibaba', wan5b: 'alibaba', wan14b: 'alibaba', krea2: 'krea', ideogram4: 'ideogram', hunyuanvideo: 'tencent',
};
const BY_TEXT: [RegExp, string][] = [
  [/black forest|flux/i, 'bfl'], [/qwen/i, 'qwen'], [/stability|stable diffusion|sdxl/i, 'stability'], [/tongyi|wan-ai|alibaba/i, 'alibaba'],
  [/krea/i, 'krea'], [/ideogram/i, 'ideogram'], [/google|gemma/i, 'google'], [/mistral/i, 'mistral'], [/openai|gpt-oss/i, 'openai'], [/tencent|hunyuan/i, 'tencent'],
];
const APPS: Record<string, string> = { ComfyUI: comfyui, Ollama: ollama, 'LM Studio': lmstudio };

/** Who made a model, for its logo and the Providers filter. Falls back to the app it was found in, then to Hugging Face. */
export function providerOf(c: CatalogModel): Provider {
  const m = c.manifest;
  const id = (m.arch && BY_ARCH[m.arch]) ?? BY_TEXT.find(([re]) => re.test(`${m.publisher} ${m.name}`))?.[1];
  if (id) return P[id];
  if (c.local) return { id: `app:${c.local.app}`, label: c.local.app, logo: APPS[c.local.app] ?? null };
  return { id: `pub:${m.publisher}`, label: m.publisher, logo: m.source?.includes('huggingface.co') ? huggingface : null };
}
