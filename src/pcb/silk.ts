// Silkscreen of the board: the footprints' own drawings plus the reference designators, kept
// clear of the pads (ink on a pad would spoil the soldering).
import type { Design, Layer, PcbComponent, Pt } from './types.ts';
import { boardGfx, boxOf, courtyard, gap, type BoardPad } from './geometry.ts';
import { bodyFootprint } from './analysis.ts';
import { footprintOf } from './library/index.ts';
import { strokeText } from './strokeFont.ts';

export interface SilkLine { pts: Pt[]; w: number; fill?: boolean }
export const REF_SIZE = 0.9;
const REF_WIDTH = 0.14;

export const isMechanical = (d: Design, c: PcbComponent) => footprintOf(d, c.footprint).pads.every(p => p.type === 'npth');

// Centre of the reference text, always upright: above the part, else the first free side.
export function refPosition(d: Design, c: PcbComponent, pads: BoardPad[]): Pt {
  if (c.partId === 'UNO-SHIELD') return [c.x + 14, c.y - 4];
  const b = boxOf(courtyard(c, bodyFootprint(d, c)));
  const mx = (b.x0 + b.x1) / 2, my = (b.y0 + b.y1) / 2;
  const half = (c.ref.length * 0.93 - 0.27) * REF_SIZE / 2, v = REF_SIZE / 2 + 0.15;
  const spots: Pt[] = [[mx, b.y0 - v], [mx, b.y1 + v], [b.x0 - half - 0.15, my], [b.x1 + half + 0.15, my], [mx, my]];
  const free = ([x, y]: Pt) =>
    x - half > 0.3 && x + half < d.board.w - 0.3 && y - v > 0.2 && y + v < d.board.h - 0.2 &&
    !pads.some(p => p.mask.includes(c.side) && gap(p.shape, { core: [[x - half, y], [x + half, y]], r: REF_SIZE / 2 + 0.1 }) < 0);
  return spots.find(free) ?? spots[0];
}

export function silkscreen(d: Design, side: Layer, pads: BoardPad[]): SilkLine[] {
  const out: SilkLine[] = [];
  for (const c of d.components) {
    if (c.side !== side) continue;
    for (const g of boardGfx(c, footprintOf(d, c.footprint), 'silk')) out.push({ pts: g.pts, w: Math.max(g.w, 0.1), fill: g.fill });
    if (isMechanical(d, c)) continue;
    for (const pts of strokeText(c.ref, refPosition(d, c, pads), REF_SIZE, 0, side === 'B')) out.push({ pts, w: REF_WIDTH });
  }
  return out;
}
