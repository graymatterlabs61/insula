import { GRADE } from './constants.ts';
import { ACT_MB_PER_MP, BACKEND_EFF, DEFAULT_CPU_BANDWIDTH_GBS, DIFFUSION_ROLES, ENCODER_ROLES, LLM_EFF, TFLOP_PER_STEP_1MP, VAE_ROLES } from './cost.ts';
import { lookupGpu, roughGpu, type GpuSpec } from './gpus.ts';
import { variantFiles, type ModelManifest, type Variant } from './schema.ts';
import { TIER_ORDER, type Device, type Grade, type HardwareProfile, type Measurement, type ModelGrades, type Tier } from './types.ts';

const MB = 1024 * 1024;

export interface GradeOptions {
  width?: number;
  height?: number;
  frames?: number;
  ctx?: number;
  steps?: number;
  /** Extra weights loaded with the model, such as LoRAs, in MB. */
  extraMB?: number;
  measured?: Measurement;
}

export function kvBytesPerToken(llm: NonNullable<ModelManifest['llm']>): number {
  return 2 * llm.n_layers * llm.n_kv_heads * llm.head_dim * 2;
}

/** The accelerator the engines will use: largest usable discrete or unified device. Integrated GPUs are ignored. */
/**
 * The device Insula runs on: a supported backend beats an experimental one, a device with live memory
 * readings beats one we can only guess about, and only then does more memory win. Integrated GPUs never win.
 */
export function pickDevice(hw: HardwareProfile): Device | null {
  const usable = hw.devices.filter((d) => d.kind !== 'integrated' && d.backendStatus !== 'unsupported' && d.backend !== 'cpu');
  if (!usable.length) return null;
  const rank = (d: Device): [number, number, number] => [d.backendStatus === 'supported' ? 1 : 0, d.memFreeMB != null ? 1 : 0, d.memTotalMB];
  return usable.reduce((a, b) => {
    const [ra, rb] = [rank(a), rank(b)];
    for (let i = 0; i < 3; i++) if (rb[i] !== ra[i]) return rb[i] > ra[i] ? b : a;
    return a;
  });
}

export function deviceBudgetMB(d: Device, hw: HardwareProfile): number {
  if (d.kind === 'unified') return Math.max(0, Math.round(hw.ramTotalMB * GRADE.unifiedFraction - GRADE.unifiedReserveMB));
  return d.memFreeMB ?? Math.max(0, d.memTotalMB - GRADE.desktopReserveMB);
}

/** System RAM usable for models: total minus a reserve (see GRADE.ramReserveMB for why not free RAM). */
export function cpuBudgetMB(hw: HardwareProfile): number {
  return Math.max(0, Math.round(hw.ramTotalMB - Math.max(GRADE.ramReserveMB, hw.ramTotalMB * GRADE.ramReserveFraction)));
}

/** Memory a model can spread over when it does not fit the GPU. Unified memory is one pool, so RAM is not added twice. */
function spillMB(d: Device, budget: number, hw: HardwareProfile): number {
  return d.kind === 'unified' ? Math.max(budget, cpuBudgetMB(hw)) : budget + cpuBudgetMB(hw);
}

/** Reason for Not capable, stated against the same threshold the tier used. */
const notCapable = (need: number, factor: number, have: number, where: string) =>
  `Needs about ${gb(need * factor)} GB${factor > 1 ? ' with a safety margin' : ''}; this machine has about ${gb(have)} GB ${where}.`;

function specFor(d: Device): { spec: GpuSpec; rough: boolean } {
  const s = lookupGpu(d.name);
  return s ? { spec: s, rough: false } : { spec: roughGpu(d.vendor, d.memTotalMB), rough: true };
}

function cpuTflops(hw: HardwareProfile): number {
  return (hw.cpu.cores * hw.cpu.ghz * 32) / 1000;
}

const gb = (mb: number) => (mb / 1024).toFixed(1);
const range = (v: number) => ({ value: round(v), low: round(v * 0.7), high: round(v * 1.4) });
function round(v: number): number {
  return v >= 100 ? Math.round(v) : v >= 10 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100;
}

function dropTier(t: Tier): Tier {
  return TIER_ORDER[Math.min(TIER_ORDER.indexOf(t) + 1, TIER_ORDER.length - 1)];
}

function finish(g: Grade, d: Device | null, m: Measurement | undefined, unit: NonNullable<Grade['speed']>['unit'] | null): Grade {
  let out = g;
  if (d && d.backendStatus === 'experimental' && (g.tier === 'best' || g.tier === 'good')) {
    out = {
      ...out,
      tier: 'good',
      plan: [...out.plan, `${d.backend === 'vulkan' ? 'Vulkan' : d.backend} backend is experimental in this version`],
      reason: `${out.reason} Support for this GPU is experimental, so treat the numbers as rough.`,
    };
  }
  if (!m) return out;
  const where = m.source === 'community' ? `by the community on ${m.gpu ? `a ${m.gpu}` : 'the same GPU'}` : 'on this machine';
  if (m.oom) {
    return { ...out, tier: dropTier(out.tier), basis: 'measured', reason: `Ran out of memory ${m.source === 'community' ? `on ${m.gpu ? `a ${m.gpu}` : 'the same GPU'}` : 'on this machine'}, so the grade was lowered one step.` };
  }
  // A run that finished on this machine proves it can run here, whatever the estimate said.
  const ranHere = out.tier === 'none' && m.source !== 'community';
  const v = unit === 'tok/s' ? m.tokensPerSecond : m.seconds;
  return {
    ...out,
    tier: ranHere ? (d ? 'slow' : 'cpu') : out.tier,
    basis: 'measured',
    needMB: m.peakMB ?? out.needMB,
    speed: unit && v != null ? { value: v, low: v, high: v, unit } : out.speed,
    reason: ranHere ? 'It ran on this machine even though the estimate said it would not fit, so expect it to be slow. Numbers measured on this machine.' : `${out.reason} Numbers measured ${where}.`,
  };
}

function gradeLlm(m: ModelManifest, v: Variant, hw: HardwareProfile, o: GradeOptions): Grade {
  const llm = m.llm!;
  const weightsMB = variantFiles(m, v).reduce((s, f) => s + f.bytes, 0) / MB;
  const kvMB = kvBytesPerToken(llm) / MB;
  const ctxWanted = o.ctx ?? llm.ctx_default;
  const need = (ctx: number) => weightsMB + kvMB * ctx + GRADE.llmOverheadMB;
  const fitCtx = (budget: number) => {
    const c = Math.floor((budget - GRADE.llmOverheadMB - weightsMB) / kvMB / 1024) * 1024;
    return Math.min(llm.ctx_max, Math.max(0, c));
  };
  const activeGB = (weightsMB / 1024) * ((llm.active_params_b ?? m.params_b) / m.params_b);
  const moe = llm.active_params_b != null && llm.active_params_b < m.params_b ? LLM_EFF.moe : 1;
  const d = pickDevice(hw);
  const ram = cpuBudgetMB(hw);
  const minCtx = Math.min(GRADE.llmMinCtx, ctxWanted);

  if (d) {
    const { spec, rough } = specFor(d);
    const budget = deviceBudgetMB(d, hw);
    const gpuSpeed = (moe * LLM_EFF.gpu * spec.bandwidthGBs) / activeGB;
    const base = { basis: 'estimated' as const, deviceId: d.id, budgetMB: Math.round(budget), rough };
    if (need(ctxWanted) <= budget * (1 - GRADE.headroom)) {
      return { ...base, tier: 'best', needMB: Math.round(need(ctxWanted)), plan: [], speed: { ...range(gpuSpeed), unit: 'tok/s' }, ctx: { usable: Math.max(ctxWanted, fitCtx(budget)), max: llm.ctx_max }, reason: `Fits in ${d.name} with room to spare.` };
    }
    if (need(ctxWanted) <= budget) {
      return { ...base, tier: 'good', needMB: Math.round(need(ctxWanted)), plan: [], speed: { ...range(gpuSpeed), unit: 'tok/s' }, ctx: { usable: ctxWanted, max: llm.ctx_max }, reason: `Fits in ${d.name}, with little memory left over.` };
    }
    const c = fitCtx(budget);
    if (c >= minCtx) {
      return { ...base, tier: 'good', needMB: Math.round(need(c)), plan: [`Context reduced to ${Math.round(c / 1024)}K`], speed: { ...range(gpuSpeed), unit: 'tok/s' }, ctx: { usable: c, max: llm.ctx_max }, reason: `Fits in ${d.name} with a ${Math.round(c / 1024)}K context window.` };
    }
    const n = need(minCtx);
    const spill = spillMB(d, budget, hw);
    if (spill >= GRADE.slowFactor * n) {
      const f = Math.min(1, Math.max(0, (n - budget) / n));
      const w = activeGB;
      const t = (1 - f) * (w / (spec.bandwidthGBs * LLM_EFF.gpu * moe)) + f * (w / (DEFAULT_CPU_BANDWIDTH_GBS * LLM_EFF.cpu * moe));
      const unified = d.kind === 'unified';
      return {
        ...base, tier: 'slow', needMB: Math.round(n),
        plan: [unified ? 'Some layers run on the CPU' : 'Some layers run from system RAM'],
        speed: { ...range(1 / t), unit: 'tok/s' }, ctx: { usable: minCtx, max: llm.ctx_max },
        reason: unified ? `Too big for the GPU's share of ${d.name} memory. Part of it runs on the CPU, so replies come slowly.` : `Too big for ${d.name} alone. Part of it runs from system RAM, so replies come slowly.`,
      };
    }
    return { ...base, tier: 'none', needMB: Math.round(n), plan: [], speed: null, ctx: { usable: 0, max: llm.ctx_max }, reason: notCapable(n, GRADE.slowFactor, spill, 'for models') };
  }
  const n = need(minCtx);
  const cpuSpeed = (moe * LLM_EFF.cpu * DEFAULT_CPU_BANDWIDTH_GBS) / activeGB;
  const base = { basis: 'estimated' as const, deviceId: null, budgetMB: ram, rough: false };
  if (ram >= GRADE.cpuFactor * n) {
    return { ...base, tier: 'cpu', needMB: Math.round(n), plan: ['Runs on the CPU'], speed: { ...range(cpuSpeed), unit: 'tok/s' }, ctx: { usable: minCtx, max: llm.ctx_max }, reason: 'No usable GPU found, so it runs on the CPU from system RAM.' };
  }
  return { ...base, tier: 'none', needMB: Math.round(n), plan: [], speed: null, ctx: { usable: 0, max: llm.ctx_max }, reason: notCapable(n, GRADE.cpuFactor, ram, 'of RAM for models') };
}

function gradeDiffusion(m: ModelManifest, v: Variant, hw: HardwareProfile, o: GradeOptions): Grade {
  const files = variantFiles(m, v);
  const sum = (pred: (r: string) => boolean) => files.filter((f) => pred(f.role)).reduce((s, f) => s + f.bytes, 0) / MB;
  const diff = sum((r) => DIFFUSION_ROLES.has(r));
  const enc = sum((r) => ENCODER_ROLES.has(r));
  const vae = sum((r) => VAE_ROLES.has(r));
  const other = sum((r) => !DIFFUSION_ROLES.has(r) && !ENCODER_ROLES.has(r) && !VAE_ROLES.has(r));
  const arch = m.arch && ACT_MB_PER_MP[m.arch] ? m.arch : 'generic';
  const isVideo = m.modality === 'video';
  const isUpscale = m.modality === 'upscale';
  const w = o.width ?? m.sd?.defaults.width ?? 1024;
  const h = o.height ?? m.sd?.defaults.height ?? 1024;
  const mp = (w * h) / 1e6;
  const frames = o.frames ?? m.sd?.defaults.frames ?? 33;
  const vf = isVideo ? Math.ceil(frames / 4) + 1 : 1;
  const act = ACT_MB_PER_MP[arch] * mp * vf;
  const steps = isUpscale ? 1 : (o.steps ?? m.sd?.defaults.steps ?? 20);
  const passes = (m.sd?.defaults.cfg ?? 1) > 1 ? 2 : 1;
  const flop = steps * passes * TFLOP_PER_STEP_1MP[arch] * mp * vf;
  const unit = isVideo ? ('s/clip' as const) : ('s/img' as const);

  const full = diff + enc + vae + other + act + GRADE.diffusionOverheadMB + (o.extraMB ?? 0);
  const encCpu = full - enc;
  const tiled = encCpu - act * 0.4;
  const d = pickDevice(hw);
  const ram = cpuBudgetMB(hw);

  if (d) {
    const { spec, rough } = specFor(d);
    const budget = deviceBudgetMB(d, hw);
    const eff = BACKEND_EFF[d.backend] ?? 0.25;
    const secs = (extra = 0, mult = 1) => range((flop / (spec.tflops * eff)) * mult + 2 + extra);
    const base = { basis: 'estimated' as const, deviceId: d.id, budgetMB: Math.round(budget), rough };
    const untested = 'Weight streaming is untested on this backend';
    if (d.kind === 'discrete') {
      // sd.cpp under --max-vram loads one stage at a time (text encoder, then diffusion, then VAE), so the
      // peak of one stage must fit, not the sum (sd-server.log, RTX 5070 Ti Laptop, Z-Image and SDXL runs).
      const OH = GRADE.diffusionOverheadMB;
      const diffW = diff + other + (o.extraMB ?? 0);
      const encStage = enc + OH;
      const diffStage = diffW + act + OH;
      const peak = Math.max(encStage, diffStage, vae + act + OH);
      const tiledPeak = Math.max(encStage, diffStage, vae + act * 0.6 + OH);
      if (peak <= budget * (1 - GRADE.headroom))
        return { ...base, tier: 'best', needMB: Math.round(peak), plan: [], speed: { ...secs(), unit }, reason: `Fits in ${d.name} with room to spare.` };
      if (peak <= budget)
        return { ...base, tier: 'good', needMB: Math.round(peak), plan: [], speed: { ...secs(), unit }, reason: `Fits in ${d.name}, with little memory left over.` };
      if (tiledPeak <= budget)
        return { ...base, tier: 'good', needMB: Math.round(tiledPeak), plan: ['VAE tiling on'], speed: { ...secs(2), unit }, reason: `Fits in ${d.name} with VAE tiling.` };
      const overflow = tiledPeak - budget;
      if (d.backend === 'cuda') {
        // Streaming is measured on CUDA only: cap what streams, and keep RAM for it plus a margin.
        const cap = diffW * GRADE.streamMaxFraction;
        if (overflow <= cap && ram >= overflow + GRADE.streamMarginMB)
          return { ...base, tier: 'slow', needMB: Math.round(tiledPeak), plan: [`About ${gb(overflow)} GB of weights stream from system RAM`, 'VAE tiling on'], speed: { ...secs(8, 2.5), unit }, reason: `Too big for ${d.name} alone: about ${gb(overflow)} GB of the model streams from system RAM, so expect it to be slow.` };
        const reason =
          overflow > cap
            ? `Needs at least ${gb(tiledPeak - cap)} GB of GPU memory even with part of the model streamed from system RAM; ${d.name} has about ${gb(budget)} GB.`
            : `Needs about ${gb(overflow + GRADE.streamMarginMB)} GB of system RAM to stream the part that does not fit ${d.name}; this machine has about ${gb(ram)} GB.`;
        return { ...base, tier: 'none', needMB: Math.round(tiledPeak), plan: [], speed: null, reason };
      }
      if (budget + ram >= GRADE.slowFactor * full)
        return { ...base, tier: 'slow', needMB: Math.round(full), plan: ['Model weights offloaded to system RAM', 'VAE tiling on', untested], speed: { ...secs(8, 2.5), unit }, reason: `Too big for ${d.name} alone. Weights stream from system RAM, so expect it to be slow.` };
      return { ...base, tier: 'none', needMB: Math.round(full), plan: [], speed: null, reason: notCapable(full, GRADE.slowFactor, budget + ram, 'for models') };
    }
    // Unified memory from here on: the CPU and GPU share one pool, so the whole model must fit usable RAM.
    if (full <= budget * (1 - GRADE.headroom))
      return { ...base, tier: 'best', needMB: Math.round(full), plan: [], speed: { ...secs(), unit }, reason: `Fits in ${d.name} with room to spare.` };
    if (full <= budget)
      return { ...base, tier: 'good', needMB: Math.round(full), plan: [], speed: { ...secs(), unit }, reason: `Fits in ${d.name}, with little memory left over.` };
    if (enc > 0 && encCpu <= budget && ram >= full)
      return { ...base, tier: 'good', needMB: Math.round(encCpu), plan: ['Text encoder runs on the CPU'], speed: { ...secs(4), unit }, reason: `Fits in ${d.name} once the text encoder moves to the CPU.` };
    if (tiled <= budget && ram >= full)
      return { ...base, tier: 'good', needMB: Math.round(tiled), plan: [...(enc > 0 ? ['Text encoder runs on the CPU'] : []), 'VAE tiling on'], speed: { ...secs(6), unit }, reason: `Fits in ${d.name} with the text encoder on the CPU and VAE tiling.` };
    const spill = spillMB(d, budget, hw);
    if (spill >= GRADE.slowFactor * full)
      return { ...base, tier: 'slow', needMB: Math.round(full), plan: ["Part of the model runs outside the GPU's share of memory", 'VAE tiling on', untested], speed: { ...secs(8, 2.5), unit }, reason: `Too big for the GPU's share of ${d.name} memory, so expect it to be slow.` };
    return { ...base, tier: 'none', needMB: Math.round(full), plan: [], speed: null, reason: notCapable(full, GRADE.slowFactor, spill, 'for models') };
  }
  const base = { basis: 'estimated' as const, deviceId: null, budgetMB: ram, rough: false };
  if (ram >= GRADE.cpuFactor * full) {
    const s = range(flop / (cpuTflops(hw) * BACKEND_EFF.cpu) + 4);
    return { ...base, tier: 'cpu', needMB: Math.round(full), plan: ['Runs on the CPU'], speed: { ...s, unit }, reason: 'No usable GPU found, so it runs on the CPU. Expect minutes, not seconds.' };
  }
  return { ...base, tier: 'none', needMB: Math.round(full), plan: [], speed: null, reason: notCapable(full, GRADE.cpuFactor, ram, 'of RAM for models') };
}

function gradeGeneric(m: ModelManifest, v: Variant, hw: HardwareProfile): Grade {
  const weights = variantFiles(m, v).reduce((s, f) => s + f.bytes, 0) / MB;
  const need = weights + ACT_MB_PER_MP.generic + GRADE.diffusionOverheadMB;
  const d = pickDevice(hw);
  const ram = cpuBudgetMB(hw);
  if (d) {
    const budget = deviceBudgetMB(d, hw);
    const base = { basis: 'estimated' as const, deviceId: d.id, budgetMB: Math.round(budget), rough: specFor(d).rough, speed: null };
    if (need <= budget * (1 - GRADE.headroom)) return { ...base, tier: 'best', needMB: Math.round(need), plan: [], reason: `Fits in ${d.name} with room to spare.` };
    if (need <= budget) return { ...base, tier: 'good', needMB: Math.round(need), plan: [], reason: `Fits in ${d.name}, with little memory left over.` };
    const spill = spillMB(d, budget, hw);
    if (spill >= GRADE.slowFactor * need) return { ...base, tier: 'slow', needMB: Math.round(need), plan: [d.kind === 'unified' ? 'Part of the model runs on the CPU' : 'Model weights offloaded to system RAM'], reason: `Too big for ${d.name} alone, so expect it to be slow.` };
    return { ...base, tier: 'none', needMB: Math.round(need), plan: [], reason: notCapable(need, GRADE.slowFactor, spill, 'for models') };
  }
  const base = { basis: 'estimated' as const, deviceId: null, budgetMB: ram, rough: false, speed: null };
  if (ram >= GRADE.cpuFactor * need) return { ...base, tier: 'cpu', needMB: Math.round(need), plan: ['Runs on the CPU'], reason: 'No usable GPU found, so it runs on the CPU.' };
  return { ...base, tier: 'none', needMB: Math.round(need), plan: [], reason: notCapable(need, GRADE.cpuFactor, ram, 'of RAM for models') };
}

export function gradeVariant(m: ModelManifest, v: Variant, hw: HardwareProfile, o: GradeOptions = {}): Grade {
  const g =
    m.llm ? gradeLlm(m, v, hw, o)
    : m.modality === 'image' || m.modality === 'video' || m.modality === 'upscale' ? gradeDiffusion(m, v, hw, o)
    : gradeGeneric(m, v, hw);
  const d = g.deviceId ? hw.devices.find((x) => x.id === g.deviceId) ?? null : null;
  const measured = o.measured && o.measured.modelId === m.id && o.measured.variantId === v.id ? o.measured : undefined;
  return finish(g, d, measured, g.speed?.unit ?? (m.llm ? 'tok/s' : m.modality === 'video' ? 's/clip' : m.modality === 'image' || m.modality === 'upscale' ? 's/img' : null));
}

/**
 * Grades every variant and recommends the highest-quality one that is Best or Good, else the best tier available.
 * When nothing can run, it recommends the smallest variant, the one closest to fitting.
 */
export function gradeModel(m: ModelManifest, hw: HardwareProfile, measurements: Measurement[] = []): ModelGrades {
  const grades: Record<string, Grade> = {};
  for (const v of m.variants) {
    // This machine's own runs beat community files; among each, the newest wins.
    const meas = measurements
      .filter((x) => x.modelId === m.id && x.variantId === v.id)
      .sort((a, b) => Number(a.source === 'community') - Number(b.source === 'community') || b.at.localeCompare(a.at))[0];
    grades[v.id] = gradeVariant(m, v, hw, { measured: meas });
  }
  const byQuality = [...m.variants].sort((a, b) => b.quality - a.quality);
  const ok = byQuality.find((v) => grades[v.id].tier === 'best' || grades[v.id].tier === 'good');
  if (ok) return { modelId: m.id, recommended: ok.id, grades };
  const rank = (t: Tier) => TIER_ORDER.indexOf(t);
  const best = byQuality.reduce((a, b) => (rank(grades[b.id].tier) < rank(grades[a.id].tier) ? b : a));
  if (grades[best.id].tier !== 'none') return { modelId: m.id, recommended: best.id, grades };
  const smallest = byQuality.reduce((a, b) => (grades[b.id].needMB < grades[a.id].needMB ? b : a));
  return { modelId: m.id, recommended: smallest.id, grades };
}

/** Slowest speeds still worth offering on a machine with no usable GPU. */
const CPU_MIN_TOKS = 5;
const CPU_MAX_SIMG = 90;

/**
 * Whether Library should call a grade "fits this machine". Best and good always do. On a machine with no usable GPU
 * the processor tier also counts when it is fast enough to enjoy, so a laptop without a GPU never sees an empty list.
 */
export function runsWell(g: Grade, hasGpu: boolean): boolean {
  if (g.tier === 'best' || g.tier === 'good') return true;
  if (hasGpu || g.tier !== 'cpu' || !g.speed) return false;
  if (g.speed.unit === 'tok/s') return g.speed.value >= CPU_MIN_TOKS;
  if (g.speed.unit === 's/img') return g.speed.value <= CPU_MAX_SIMG;
  return false;
}
