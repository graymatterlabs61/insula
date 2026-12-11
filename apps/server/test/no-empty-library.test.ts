import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gradeModel, pickDevice, runsWell } from '@graymatterlabs/core';
import { SIMULATED_MACHINES } from '../../../packages/core/test/machines.ts';
import { loadCatalog } from '../src/catalog.ts';

// Whoever installs Insula, Library's "Fits my PC" must never be empty for chat or images.
describe('no empty Library', async () => {
  const { manifests } = await loadCatalog(join(import.meta.dirname, '..', '..', '..', 'catalog'));
  const models = manifests.filter((m) => m.modality !== 'safety');

  for (const machine of SIMULATED_MACHINES) {
    it(`${machine.id} has a chat model and an image model that run well`, () => {
      const gpu = !!pickDevice(machine.profile);
      const fit = models.filter((m) => {
        const g = gradeModel(m, machine.profile);
        return runsWell(g.grades[g.recommended], gpu);
      });
      expect(fit.filter((m) => m.modality === 'llm').length, `${machine.id}: chat`).toBeGreaterThan(0);
      expect(fit.filter((m) => m.modality === 'image').length, `${machine.id}: image`).toBeGreaterThan(0);
    });
  }
});
