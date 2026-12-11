// Starts every browser-test run from a clean Insula home, and writes a fake user home with LM Studio and ComfyUI
// model folders so the tests can check that Insula finds them.
import { mkdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const root = join(process.cwd(), '.insula-test-e2e');
rmSync(root, { recursive: true, force: true });
const home = join(root, 'fake-home');

function gguf(meta) {
  const out = [];
  const u32 = (n) => { for (let i = 0; i < 4; i++) out.push((n >>> (8 * i)) & 0xff); };
  const u64 = (n) => { u32(n % 2 ** 32); u32(Math.floor(n / 2 ** 32)); };
  const str = (s) => { const b = Buffer.from(s); u64(b.length); out.push(...b); };
  out.push(...Buffer.from('GGUF'));
  u32(3); u64(0); u64(Object.keys(meta).length);
  for (const [k, v] of Object.entries(meta)) {
    str(k);
    if (typeof v === 'string') { u32(8); str(v); } else { u32(4); u32(v); }
  }
  return Buffer.from(out);
}

function safetensors(path, tensors, meta = {}, size = 0) {
  const obj = { __metadata__: meta };
  for (const [k, shape] of Object.entries(tensors)) obj[k] = { dtype: 'F16', shape, data_offsets: [0, 2] };
  const json = Buffer.from(JSON.stringify(obj));
  const head = Buffer.alloc(8);
  head.writeBigUInt64LE(BigInt(json.length));
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, Buffer.concat([head, json, Buffer.alloc(2)]));
  if (size) truncateSync(path, size);
}

const lms = join(home, '.lmstudio', 'models', 'insula-test', 'Tiny-GGUF');
mkdirSync(lms, { recursive: true });
writeFileSync(join(lms, 'Tiny-Llama-Q4_K_M.gguf'), gguf({
  'general.architecture': 'llama', 'general.name': 'Tiny Llama', 'general.size_label': '1B', 'general.file_type': 15,
  'llama.block_count': 16, 'llama.context_length': 8192, 'llama.embedding_length': 2048, 'llama.attention.head_count': 32,
  'llama.attention.head_count_kv': 8, 'tokenizer.ggml.model': 'gpt2', 'tokenizer.chat_template': '{{ messages }}',
}));

const comfy = join(home, 'ComfyUI', 'models');
safetensors(join(comfy, 'checkpoints', 'myStudioXL.safetensors'), {
  'model.diffusion_model.input_blocks.0.0.weight': [320, 4, 3, 3], 'model.diffusion_model.label_emb.0.0.weight': [1280, 2816],
  'conditioner.embedders.0.transformer.x': [1], 'conditioner.embedders.1.model.x': [1], 'first_stage_model.decoder.x': [1],
}, {}, 150_000_000);
safetensors(join(comfy, 'loras', 'paper-cut-xl.safetensors'), { 'lora_unet_input_blocks_1.lora_down.weight': [4, 4] }, { ss_base_model_version: 'sdxl_base_v1-0' });
console.log(`e2e fixtures in ${home}`);
