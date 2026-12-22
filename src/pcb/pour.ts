// Copper pours (ground planes): the board area minus everything of other nets, with thermal
// reliefs on the pads of the poured net so they can still be soldered by hand.
import ClipperLib, { type Path, type Paths, type PolyNode } from 'clipper-lib';
import type { Design, Keepout, Layer, Pt } from './types.ts';
import { boardOutline, insidePolygon, padHole, rotate, shapeOutline, type BoardPad, type Shape } from './geometry.ts';

export interface Island { outer: Pt[]; holes: Pt[][] }
export interface Pour { layer: Layer; net: string; islands: Island[] }

const SCALE = 10000; // 0.1 µm
const MIN_WIDTH = 0.2; // slivers narrower than this are removed
const THERMAL_GAP = 0.25;
const SPOKE = 0.4;

const toPath = (pts: Pt[]): Path => pts.map(([x, y]) => ({ X: Math.round(x * SCALE), Y: Math.round(y * SCALE) }));
const fromPath = (p: Path): Pt[] => p.map(({ X, Y }) => [X / SCALE, Y / SCALE]);

function boolean(op: number, subject: Paths, clip: Paths): Paths {
  const c = new ClipperLib.Clipper();
  c.AddPaths(subject, ClipperLib.PolyType.ptSubject, true);
  if (clip.length) c.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
  const out: Paths = [];
  c.Execute(op, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  return out;
}

function grow(paths: Paths, delta: number): Paths {
  const o = new ClipperLib.ClipperOffset(2, 0.005 * SCALE);
  o.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
  const out: Paths = [];
  o.Execute(out, delta * SCALE);
  return out;
}

// clipper only fills consistently oriented paths under the non-zero rule
const oriented = (pts: Pt[]): Pt[] => {
  let area = 0;
  for (let i = 0; i < pts.length; i++) { const [a, b] = [pts[i], pts[(i + 1) % pts.length]]; area += a[0] * b[1] - b[0] * a[1]; }
  return area < 0 ? [...pts].reverse() : pts;
};
const obstacle = (s: Shape, clearance: number): Path => toPath(oriented(shapeOutline({ core: s.core, r: s.r + clearance }, 6, true)));

export const inIsland = (p: Pt, i: Island): boolean => insidePolygon(p, i.outer) && !i.holes.some(h => insidePolygon(p, h));

export interface PourItem { net: string; layers: Layer[]; shape: Shape; probes: Pt[] }

export function computePour(design: Design, layer: Layer, net: string, items: PourItem[], pads: BoardPad[], keepouts: Keepout[]): Pour {
  const { rules, board } = design;
  const base: Paths = [toPath(oriented(boardOutline(board, rules.edgeClearance)))];
  const blocked: Paths = [];
  for (const it of items) if (it.layers.includes(layer) && it.net !== net) blocked.push(obstacle(it.shape, rules.pourClearance));
  for (const p of pads) { // bare holes keep their distance too
    const hole = p.def.type === 'npth' ? padHole(p) : null;
    if (hole) blocked.push(obstacle(hole, Math.max(rules.pourClearance, 0.25)));
  }
  for (const k of keepouts) if (k.pour && k.layers.includes(layer)) blocked.push(toPath(oriented(k.pts)));

  const rings: Paths = [], spokes: Paths = [];
  const own = pads.filter(p => p.net === net && p.cu.includes(layer));
  for (const p of own) {
    const { w, h, type } = p.def;
    if (type === 'smd' && Math.min(w, h) > 2.5) continue; // heat-sinking pads connect solidly
    rings.push(obstacle(p.shape, THERMAL_GAP));
    const reach = [w / 2 + THERMAL_GAP + 0.3, h / 2 + THERMAL_GAP + 0.3];
    const s = Math.min(SPOKE, w * 0.8, h * 0.8) / 2;
    for (const box of [[reach[0], s], [s, reach[1]]]) {
      const arm: Pt[] = [[-box[0], -box[1]], [box[0], -box[1]], [box[0], box[1]], [-box[0], box[1]]];
      spokes.push(toPath(oriented(arm.map(q => { const r = rotate(q, p.rot); return [p.center[0] + r[0], p.center[1] + r[1]]; }))));
    }
  }

  const { ctDifference, ctIntersection, ctUnion } = ClipperLib.ClipType;
  const free = boolean(ctDifference, base, blocked);
  let fill = rings.length ? boolean(ctUnion, boolean(ctDifference, free, rings), boolean(ctIntersection, free, spokes)) : free;
  fill = grow(grow(fill, -MIN_WIDTH / 2), MIN_WIDTH / 2 - 0.001);

  const tree = new ClipperLib.PolyTree();
  const c = new ClipperLib.Clipper();
  c.AddPaths(fill, ClipperLib.PolyType.ptSubject, true);
  c.Execute(ctUnion, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
  const islands: Island[] = [];
  const walk = (nodes: PolyNode[]) => {
    for (const n of nodes) { // outer contours; their children are the holes
      islands.push({ outer: fromPath(n.Contour()), holes: n.Childs().map(h => fromPath(h.Contour())) });
      n.Childs().forEach(h => walk(h.Childs()));
    }
  };
  walk(tree.Childs());

  // Copper that touches nothing of its net would float: leave it out.
  const mine = items.filter(it => it.net === net && it.layers.includes(layer));
  return { layer, net, islands: islands.filter(i => mine.some(it => it.probes.some(p => inIsland(p, i)))) };
}

