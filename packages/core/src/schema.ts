import { z } from 'zod';

export const Modality = z.enum(['llm', 'image', 'video', 'audio', '3d', 'upscale', 'safety']);
export const Task = z.enum([
  'chat', 'vision', 'reasoning', 't2i', 'i2i', 'edit', 'upscale', 't2v', 'i2v', 'tts', 'asr', 'music', 't2-3d', 'i2-3d', 'classify', 'tools', 'embedding',
]);
export const Engine = z.enum(['llama', 'sd', 'comfyui', 'onnx']);
export const Commercial = z.enum(['yes', 'conditional', 'no']);

export const ModelFileSchema = z.object({
  role: z.string().min(1),
  repo: z.string().min(1),
  path: z.string().min(1),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  revision: z.string().optional(),
  /** Destination category under models/, e.g. diffusion_models, text_encoders, llm/<id> */
  /** Folder inside models/, such as "checkpoints" or "llm/qwen3". Never absolute, never "..". */
  dest: z
    .string()
    .min(1)
    .max(200)
    .regex(/^(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_][A-Za-z0-9_\-./]*$/, 'dest must be a folder inside models/'),
});

export const VariantSchema = z.object({
  id: z.string().min(1),
  label: z.string().optional(),
  /** Relative quality 0-100; the grader recommends the highest that fits. */
  quality: z.number().min(0).max(100),
  files: z.array(ModelFileSchema).min(1),
});

export const LicenseSchema = z.object({
  id: z.string().min(1),
  url: z.string().url(),
  commercial_use: Commercial,
  outputs_commercial: Commercial,
  note: z.string().optional(),
});

export const LlmShape = z.object({
  n_layers: z.number().int().positive(),
  n_kv_heads: z.number().int().positive(),
  head_dim: z.number().int().positive(),
  ctx_default: z.number().int().positive(),
  ctx_max: z.number().int().positive(),
  /** For MoE models: parameters active per token (drives speed). */
  active_params_b: z.number().positive().optional(),
});

export const SdShape = z.object({
  recipe: z.string().min(1),
  defaults: z.object({
    steps: z.number().int().positive(),
    cfg: z.number().nonnegative(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    frames: z.number().int().positive().optional(),
    fps: z.number().positive().optional(),
    sampler: z.string().optional(),
  }),
});

export const ManifestSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/),
    name: z.string().min(1),
    publisher: z.string().min(1),
    description: z.string().optional(),
    modality: Modality,
    tasks: z.array(Task).min(1),
    engine: Engine,
    status: z.enum(['ready', 'roadmap']).default('ready'),
    roadmap_release: z.string().optional(),
    sd: SdShape.optional(),
    llm: LlmShape.optional(),
    arch: z.string().optional(),
    params_b: z.number().positive(),
    content: z.enum(['filtered', 'unfiltered', 'unknown']),
    content_note: z.string().optional(),
    license: LicenseSchema,
    gated: z.boolean(),
    source: z.string().url(),
    common_files: z.array(ModelFileSchema).default([]),
    variants: z.array(VariantSchema).min(1),
    tags: z.array(z.string()).default([]),
    verified: z.boolean().default(false),
    /** Outputs made with this model in Insula, each with its full recipe. Shown on the Image page's Discover wall.
     *  The browser fetches `url`, so adding examples adds a row to the privacy "what goes online" list. */
    examples: z
      .array(
        z.object({
          url: z.string().url(),
          prompt: z.string().min(1),
          negative: z.string().optional(),
          width: z.number().int().positive(),
          height: z.number().int().positive(),
          seed: z.number().int(),
          steps: z.number().int().positive(),
          cfg: z.number().nonnegative(),
          variant: z.string().optional(),
          /** One-word style for the wall's filter chips: "photo", "illustration", "3d", ... */
          style: z.string().optional(),
        }),
      )
      .optional(),
  })
  .superRefine((m, ctx) => {
    if (m.modality === 'llm' && !m.llm) ctx.addIssue({ code: 'custom', message: 'llm manifests need an llm block' });
    if (m.engine === 'sd' && !m.sd && m.modality !== 'upscale') ctx.addIssue({ code: 'custom', message: 'engine sd needs an sd block' });
    if ((m.modality === 'image' || m.modality === 'video') && !m.arch)
      ctx.addIssue({ code: 'custom', message: 'image and video manifests need an arch' });
    const ids = new Set<string>();
    for (const v of m.variants) {
      if (ids.has(v.id)) ctx.addIssue({ code: 'custom', message: `duplicate variant ${v.id}` });
      ids.add(v.id);
    }
  });

export type ModelManifest = z.infer<typeof ManifestSchema>;
export type Variant = z.infer<typeof VariantSchema>;
export type ModelFile = z.infer<typeof ModelFileSchema>;

/** All files a variant needs, shared files first. */
export function variantFiles(m: ModelManifest, v: Variant): ModelFile[] {
  return [...m.common_files, ...v.files];
}

export function variantBytes(m: ModelManifest, v: Variant): number {
  return variantFiles(m, v).reduce((s, f) => s + f.bytes, 0);
}
