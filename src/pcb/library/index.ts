import type { Design, Footprint } from '../types.ts';
import data from './footprints.json' with { type: 'json' };

export const FOOTPRINTS = data as unknown as Record<string, Footprint>;

// Footprints imported by the user travel with the design and win over the bundled ones.
export function footprintOf(design: Pick<Design, 'customFootprints'>, name: string): Footprint {
  const fp = design.customFootprints[name] ?? FOOTPRINTS[name];
  if (!fp) throw new Error(`Unknown footprint "${name}"`);
  return fp;
}

export { PARTS, CATEGORIES, partOf } from './parts.ts';
