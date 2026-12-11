import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** One model slot of an engine recipe, as sd-server's /sdcpp/v1/recipes lists it. */
export interface RecipeSlot {
  id: string;
  category: string;
  categories: string[];
  required: boolean;
  label: string;
}

/** An image engine recipe: the files a model family needs and its default settings. */
export interface EngineRecipe {
  id: string;
  name: string;
  slots: RecipeSlot[];
  /** Groups where at least one slot must be filled, such as [vae, tae]. */
  required_any: string[][];
  defaults: { steps?: number; cfg_scale?: number; width?: number; height?: number; video_frames?: number; fps?: number; [k: string]: unknown };
}

/** The snapshot scripts/engine-recipes.ts takes of the bundled engine. Missing or unreadable gives none. */
export function loadRecipes(catalogDir: string): EngineRecipe[] {
  try {
    return (JSON.parse(readFileSync(join(catalogDir, 'engine', 'sd-recipes.json'), 'utf8')) as { recipes: EngineRecipe[] }).recipes;
  } catch {
    return [];
  }
}
