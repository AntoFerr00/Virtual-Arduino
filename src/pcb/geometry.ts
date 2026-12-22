// Geometry of the PCB designer. Every copper shape (pad, track, via) is a convex "core" (point,
// segment or polygon) grown by a radius, so the exact gap between two shapes is the distance
// between their cores minus the radii.
import type { Design, Footprint, Gfx, Keepout, Layer, PadDef, PcbComponent, Pt, Track, Via } from './types.ts';

export const RAD = Math.PI / 180;

// Rotation as KiCad does it: counter-clockwise on screen, with y pointing down.
export function rotate([x, y]: Pt, deg: number): Pt {
  if (!deg) return [x, y];
  const c = Math.cos(deg * RAD), s = Math.sin(deg * RAD);
  return [x * c + y * s, -x * s + y * c];
}

// Footprint frame -> board frame. Parts on the back are mirrored left-right, then rotated.
export function toBoard(c: Pick<PcbComponent, 'x' | 'y' | 'rot' | 'side'>, p: Pt): Pt {
  const [x, y] = rotate([c.side === 'B' ? -p[0] : p[0], p[1]], c.rot);
  return [c.x + x, c.y + y];
}

const flipLayer = (side: Layer, l: Layer): Layer => (side === 'F' ? l : l === 'F' ? 'B' : 'F');

export interface Shape { core: Pt[]; r: number }

export interface Box { x0: number; y0: number; x1: number; y1: number }
export const boxOf = (pts: Pt[], grow = 0): Box => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  return { x0: x0 - grow, y0: y0 - grow, x1: x1 + grow, y1: y1 + grow };
};
export const boxGap = (a: Box, b: Box): number => Math.max(a.x0 - b.x1, b.x0 - a.x1, a.y0 - b.y1, b.y0 - a.y1);

// A pad in board coordinates.
export interface BoardPad {
  comp: PcbComponent;
  def: PadDef;
  index: number;
  at: Pt; // hole / pad position
  center: Pt; // copper centre
  rot: number;
  net: string;
  cu: Layer[];
  mask: Layer[];
  paste: Layer[];
  shape: Shape;
}

// Core + radius of a w x h pad shape centred on `center`, with an optional growth on every side.
export function padShape(def: Pick<PadDef, 'shape' | 'w' | 'h' | 'rr'>, center: Pt, rot: number, grow = 0): Shape {
  const w = def.w / 2, h = def.h / 2;
  const place = (pts: Pt[]): Pt[] => pts.map(p => { const q = rotate(p, rot); return [center[0] + q[0], center[1] + q[1]]; });
  if (def.shape === 'circle') return { core: [center], r: w + grow };
  if (def.shape === 'oval') {
    const r = Math.min(w, h);
    return w === h ? { core: [center], r: r + grow } : { core: place(w > h ? [[-(w - r), 0], [w - r, 0]] : [[0, -(h - r)], [0, h - r]]), r: r + grow };
  }
  const r = def.shape === 'roundrect' ? Math.min(def.rr ?? 0, w, h) : 0;
  const x = w - r, y = h - r;
  return { core: place([[-x, -y], [x, -y], [x, y], [-x, y]]), r: r + grow };
}

export function boardPads(comp: PcbComponent, fp: Footprint): BoardPad[] {
  const back = comp.side === 'B';
  return fp.pads.map((def, index) => {
    const rot = (back ? -def.rot : def.rot) + comp.rot;
    const at = toBoard(comp, [def.x, def.y]);
    const off = def.off ? rotate([back ? -def.off[0] : def.off[0], def.off[1]], rot) : [0, 0];
    const center: Pt = [at[0] + off[0], at[1] + off[1]];
    const flip = (l: Layer[]) => l.map(x => flipLayer(comp.side, x));
    return {
      comp, def, index, at, center, rot, net: (def.num && comp.nets[def.num]) || '',
      cu: flip(def.cu), mask: flip(def.mask), paste: flip(def.paste),
      shape: padShape(def, center, rot),
    };
  });
}

// Hole of a pad: a point (round) or a segment (slot) plus the radius.
export function padHole(p: BoardPad): Shape | null {
  if (!p.def.drill) return null;
  const [w, h] = p.def.drill;
  return padShape({ shape: 'oval', w, h }, p.at, p.rot);
}

export const trackShape = (t: Pick<Track, 'a' | 'b' | 'w'>): Shape => ({ core: t.a[0] === t.b[0] && t.a[1] === t.b[1] ? [t.a] : [t.a, t.b], r: t.w / 2 });
export const viaShape = (v: Pick<Via, 'at' | 'dia'>): Shape => ({ core: [v.at], r: v.dia / 2 });

// ---------------------------------------------------------------------------
// Distances
// ---------------------------------------------------------------------------

export function pointSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

const cross = (o: Pt, a: Pt, b: Pt) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
function segmentsCross(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const d1 = cross(c, d, a), d2 = cross(c, d, b), d3 = cross(a, b, c), d4 = cross(a, b, d);
  return ((d1 > 0) !== (d2 > 0)) && ((d3 > 0) !== (d4 > 0)) && d1 !== d2 && d3 !== d4;
}

export function insidePolygon(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const edges = (core: Pt[]): [Pt, Pt][] =>
  core.length === 1 ? [[core[0], core[0]]] : core.length === 2 ? [[core[0], core[1]]] : core.map((p, i): [Pt, Pt] => [p, core[(i + 1) % core.length]]);

function coreDistance(a: Pt[], b: Pt[]): number {
  if (a.length > 2 && insidePolygon(b[0], a)) return 0;
  if (b.length > 2 && insidePolygon(a[0], b)) return 0;
  let best = Infinity;
  for (const [p, q] of edges(a)) {
    for (const [r, s] of edges(b)) {
      if (segmentsCross(p, q, r, s)) return 0;
      best = Math.min(best, pointSegment(p, r, s), pointSegment(q, r, s), pointSegment(r, p, q), pointSegment(s, p, q));
    }
  }
  return best;
}

// Copper gap between two shapes; negative or zero when they touch.
export const gap = (a: Shape, b: Shape): number => coreDistance(a.core, b.core) - a.r - b.r;
export const pointGap = (p: Pt, s: Shape): number => (s.core.length > 2 && insidePolygon(p, s.core) ? 0 : Math.min(...edges(s.core).map(([a, b]) => pointSegment(p, a, b)))) - s.r;
export const shapeBox = (s: Shape): Box => boxOf(s.core, s.r);

// Outline of a shape as a polygon; the circle segments are circumscribed when `outer`, so an
// obstacle is never smaller than the real shape.
export function shapeOutline(s: Shape, segments = 8, outer = false): Pt[] {
  if (s.r <= 0) return s.core;
  const step = (Math.PI / 2) / segments;
  const r = outer ? s.r / Math.cos(step / 2) : s.r;
  const n = s.core.length;
  if (n === 1) return Array.from({ length: segments * 4 }, (_, i): Pt => [s.core[0][0] + r * Math.cos(i * step), s.core[0][1] + r * Math.sin(i * step)]);
  // Walk the core with y down: positive area = clockwise on screen = outward normal (dy, -dx).
  let core = s.core;
  if (n > 2 && core.reduce((sum, p, i) => sum + cross([0, 0], p, core[(i + 1) % n]), 0) < 0) core = [...core].reverse();
  const out: Pt[] = [];
  for (let i = 0; i < n; i++) {
    const prev = core[(i + n - 1) % n], cur = core[i], next = core[(i + 1) % n];
    const a0 = Math.atan2(-(cur[0] - prev[0]), cur[1] - prev[1]);
    let a1 = Math.atan2(-(next[0] - cur[0]), next[1] - cur[1]);
    while (a1 <= a0) a1 += 2 * Math.PI;
    const k = Math.max(1, Math.ceil((a1 - a0) / step - 1e-6));
    for (let j = 0; j <= k; j++) {
      const a = a0 + ((a1 - a0) * j) / k;
      out.push([cur[0] + r * Math.cos(a), cur[1] + r * Math.sin(a)]);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Board and component outlines
// ---------------------------------------------------------------------------

export function boardOutline(b: Design['board'], inset = 0, segments = 12): Pt[] {
  const r = Math.max(0, Math.min(b.radius, b.w / 2, b.h / 2) - inset);
  const x0 = inset, y0 = inset, x1 = b.w - inset, y1 = b.h - inset;
  if (r < 1e-6) return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const corner = (cx: number, cy: number, from: number) => Array.from({ length: segments + 1 }, (_, i): Pt => {
    const a = (from + (90 * i) / segments) * RAD;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
  return [...corner(x1 - r, y0 + r, -90), ...corner(x1 - r, y1 - r, 0), ...corner(x0 + r, y1 - r, 90), ...corner(x0 + r, y0 + r, 180)];
}

// Distance from a point to the board edge, positive inside the board.
export function edgeDistance([x, y]: Pt, b: Design['board']): number {
  const r = Math.min(b.radius, b.w / 2, b.h / 2);
  const dx = Math.abs(x - b.w / 2) - (b.w / 2 - r), dy = Math.abs(y - b.h / 2) - (b.h / 2 - r);
  return r - (dx > 0 && dy > 0 ? Math.hypot(dx, dy) : Math.max(dx, dy));
}

// Extent of a footprint in its own frame: courtyard, or pads and body when it has none.
export function footprintBox(fp: Footprint, kind: 'court' | 'fab' = 'court'): Box {
  const pts = fp.gfx.filter(g => g.on === kind).flatMap(g => g.pts);
  if (pts.length) return boxOf(pts);
  return boxOf(fp.pads.flatMap(p => shapeOutline(padShape(p, [p.x, p.y], p.rot))), kind === 'court' ? 0.25 : 0);
}

export function courtyard(comp: PcbComponent, fp: Footprint): Pt[] {
  const b = footprintBox(fp);
  return ([[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]] as Pt[]).map(p => toBoard(comp, p));
}

// Separating-axis test: overlap depth of two rectangles, 0 when apart.
export function overlap(a: Pt[], b: Pt[]): number {
  let depth = Infinity;
  for (const poly of [a, b]) {
    for (let i = 0; i < 2; i++) {
      const [p, q] = [poly[i], poly[i + 1]];
      const len = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      const nx = (q[1] - p[1]) / len, ny = -(q[0] - p[0]) / len;
      const pr = (pts: Pt[]) => pts.map(v => v[0] * nx + v[1] * ny);
      const pa = pr(a), pb = pr(b);
      depth = Math.min(depth, Math.min(Math.max(...pa), Math.max(...pb)) - Math.max(Math.min(...pa), Math.min(...pb)));
      if (depth <= 0) return 0;
    }
  }
  return depth;
}

export const boardKeepouts = (comp: PcbComponent, fp: Footprint): Keepout[] =>
  (fp.keepouts ?? []).map(k => ({ ...k, layers: k.layers.map(l => flipLayer(comp.side, l)), pts: k.pts.map(p => toBoard(comp, p)) }));

export const boardGfx = (comp: PcbComponent, fp: Footprint, on: Gfx['on']): Gfx[] =>
  fp.gfx.filter(g => g.on === on).map(g => ({ ...g, pts: g.pts.map(p => toBoard(comp, p)) }));

export const roundMm = (v: number) => Math.round(v * 1e4) / 1e4;
