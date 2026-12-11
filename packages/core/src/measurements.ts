import { z } from 'zod';
import { lookupGpu } from './gpus.ts';
import type { Device, Measurement } from './types.ts';

/**
 * Measurement files: what `insula bench` writes and what people contribute to catalog/measurements/.
 * Keyed by GPU model and backend, never by machine, so one RTX 4060 laptop's numbers help every other one.
 */
export const MeasurementFileSchema = z
  .object({
    version: z.literal(1),
    app: z.string().max(60),
    gpu: z.object({ name: z.string().min(1).max(120), memTotalMB: z.number().int().positive().max(2_000_000), backend: z.enum(['cuda', 'metal', 'vulkan', 'rocm', 'cpu']) }).strict(),
    os: z.string().max(40).optional(),
    measurements: z
      .array(
        z
          .object({
            modelId: z.string().min(1).max(200),
            variantId: z.string().min(1).max(200),
            settingsKey: z.string().max(60),
            peakMB: z.number().nonnegative().max(10_000_000).nullable(),
            seconds: z.number().nonnegative().max(1_000_000).nullable(),
            tokensPerSecond: z.number().nonnegative().max(100_000).nullable().optional(),
            oom: z.boolean(),
            at: z.string().max(40),
          })
          .strict(),
      )
      .max(5000),
  })
  .strict();

export type MeasurementFile = z.infer<typeof MeasurementFileSchema>;

/** Community measurements that apply to this device: same GPU model (by the GPU table's key) and same backend. */
export function measurementsFor(files: MeasurementFile[], device: Device | null): Measurement[] {
  if (!device) return [];
  const key = lookupGpu(device.name)?.key;
  if (!key) return [];
  return files
    .filter((f) => f.gpu.backend === device.backend && lookupGpu(f.gpu.name)?.key === key)
    .flatMap((f) =>
      f.measurements.map((x) => ({
        ...x,
        tokensPerSecond: x.tokensPerSecond ?? null,
        deviceId: device.id,
        backend: f.gpu.backend,
        source: 'community' as const,
        gpu: f.gpu.name,
      })),
    );
}

/** A measurement file from this machine's own runs, ready to share. */
export function toMeasurementFile(local: Measurement[], device: Device, app: string, os?: string): MeasurementFile {
  return MeasurementFileSchema.parse({
    version: 1,
    app,
    gpu: { name: device.name, memTotalMB: device.memTotalMB, backend: device.backend },
    ...(os ? { os } : {}),
    measurements: local
      .filter((m) => m.source !== 'community')
      .map((m) => ({ modelId: m.modelId, variantId: m.variantId, settingsKey: m.settingsKey, peakMB: m.peakMB, seconds: m.seconds, tokensPerSecond: m.tokensPerSecond ?? null, oom: m.oom, at: m.at })),
  });
}
