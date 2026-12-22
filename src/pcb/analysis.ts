// Everything derived from a design: copper items, pours, which pins are really joined by copper,
// the missing connections (ratsnest) and the design rule check.
import type { Design, Keepout, Layer, PcbComponent, Pt, Track, Via } from './types.ts';
import {
  boardKeepouts, boardPads, boxGap, edgeDistance, footprintBox, gap, insidePolygon, overlap, padHole, shapeBox,
  toBoard, trackShape, viaShape, type BoardPad, type Box, type Shape,
} from './geometry.ts';
import { computePour, inIsland, type Pour, type PourItem } from './pour.ts';
import { footprintOf, partOf } from './library/index.ts';
import { describePin, netsOf, pinName } from './netlist.ts';

export interface CopperItem extends PourItem {
  kind: 'pad' | 'track' | 'via';
  box: Box;
  pad?: BoardPad;
  track?: Track;
  via?: Via;
}

export interface Violation {
  level: 'error' | 'warn';
  rule: string;
  text: string;
  at?: Pt;
  comps?: string[]; // component ids to highlight
}

export interface Airwire { net: string; a: Pt; b: Pt; pads: [BoardPad, BoardPad] }

export interface Analysis {
  pads: BoardPad[];
  items: CopperItem[];
  keepouts: { comp: PcbComponent; keepout: Keepout }[];
  pours: Pour[];
  airwires: Airwire[];
  connections: number; // pin-to-pin connections the netlist asks for
  violations: Violation[];
}

const EPS = 1e-3;

export const allPads = (d: Design): BoardPad[] => d.components.flatMap(c => boardPads(c, footprintOf(d, c.footprint)));
export const allKeepouts = (d: Design) => d.components.flatMap(comp => boardKeepouts(comp, footprintOf(d, comp.footprint)).map(keepout => ({ comp, keepout })));

function trackProbes(t: Track): Pt[] {
  const n = Math.max(1, Math.ceil(Math.hypot(t.b[0] - t.a[0], t.b[1] - t.a[1]) / 0.5));
  return Array.from({ length: n + 1 }, (_, i): Pt => [t.a[0] + ((t.b[0] - t.a[0]) * i) / n, t.a[1] + ((t.b[1] - t.a[1]) * i) / n]);
}

export function copperItems(d: Design, pads: BoardPad[]): CopperItem[] {
  const items: CopperItem[] = [];
  for (const pad of pads) {
    if (pad.cu.length) items.push({ kind: 'pad', net: pad.net, layers: pad.cu, shape: pad.shape, box: shapeBox(pad.shape), probes: [pad.center], pad });
  }
  for (const track of d.tracks) {
    const shape = trackShape(track);
    items.push({ kind: 'track', net: track.net, layers: [track.layer], shape, box: shapeBox(shape), probes: trackProbes(track), track });
  }
  for (const via of d.vias) {
    const shape = viaShape(via);
    items.push({ kind: 'via', net: via.net, layers: ['F', 'B'], shape, box: shapeBox(shape), probes: [via.at], via });
  }
  return items;
}

const shareLayer = (a: Layer[], b: Layer[]) => a.some(l => b.includes(l));

class Groups {
  private parent: number[];
  constructor(n: number) { this.parent = Array.from({ length: n }, (_, i) => i); }
  find(i: number): number {
    while (this.parent[i] !== i) { this.parent[i] = this.parent[this.parent[i]]; i = this.parent[i]; }
    return i;
  }
  join(a: number, b: number) { this.parent[this.find(a)] = this.find(b); }
}

// Items of one net, grouped by actual copper contact (including through the pours).
export function connectedGroups(items: CopperItem[], pours: Pour[]): CopperItem[][] {
  const islands = pours.flatMap(p => (p.net === items[0]?.net ? p.islands.map(island => ({ layer: p.layer, island })) : []));
  const g = new Groups(items.length + islands.length);
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      if (g.find(i) !== g.find(j) && shareLayer(a.layers, b.layers) && boxGap(a.box, b.box) <= EPS && gap(a.shape, b.shape) <= EPS) g.join(i, j);
    }
    islands.forEach(({ layer, island }, k) => {
      if (items[i].layers.includes(layer) && items[i].probes.some(p => inIsland(p, island))) g.join(i, items.length + k);
    });
  }
  const out = new Map<number, CopperItem[]>();
  items.forEach((it, i) => { const r = g.find(i); const l = out.get(r); if (l) l.push(it); else out.set(r, [it]); });
  return [...out.values()];
}

// Shortest set of straight lines that would join the separate groups of a net.
function airwiresOf(net: string, groups: CopperItem[][]): Airwire[] {
  const sets = groups.map(g => g.filter(i => i.pad).map(i => i.pad!)).filter(g => g.length);
  const out: Airwire[] = [];
  const joined = sets.splice(0, 1);
  while (sets.length) {
    let best = { d: Infinity, k: 0, a: joined[0][0], b: sets[0][0] };
    sets.forEach((s, k) => s.forEach(b => joined.forEach(js => js.forEach(a => {
      const dist = Math.hypot(a.center[0] - b.center[0], a.center[1] - b.center[1]);
      if (dist < best.d) best = { d: dist, k, a, b };
    }))));
    out.push({ net, a: best.a.center, b: best.b.center, pads: [best.a, best.b] });
    joined.push(...sets.splice(best.k, 1));
  }
  return out;
}

export function groupByNet(items: CopperItem[]): Map<string, CopperItem[]> {
  const byNet = new Map<string, CopperItem[]>();
  for (const it of items) if (it.net) { const l = byNet.get(it.net); if (l) l.push(it); else byNet.set(it.net, [it]); }
  return byNet;
}

const label = (it: CopperItem): string => (it.pad ? `${it.pad.comp.ref} pad ${it.pad.def.num || '-'}` : it.track ? `track ${it.net || '(no net)'}` : `via ${it.net || '(no net)'}`);
const mm = (v: number) => `${v.toFixed(2)} mm`;

// Closest point of an item, to mark a violation on the board.
const midpoint = (a: CopperItem, b: CopperItem): Pt => {
  let best = Infinity, at: Pt = a.probes[0];
  for (const p of a.probes) for (const q of b.probes) { const d = Math.hypot(p[0] - q[0], p[1] - q[1]); if (d < best) { best = d; at = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2]; } }
  return at;
};

function checkRules(d: Design, pads: BoardPad[], items: CopperItem[], keepouts: Analysis['keepouts'], airwires: Airwire[]): Violation[] {
  const { rules, board } = d;
  const out: Violation[] = [];
  const add = (level: Violation['level'], rule: string, text: string, at?: Pt, comps?: string[]) => out.push({ level, rule, text, at, comps });

  // Copper of different nets
  const sorted = [...items].sort((a, b) => a.box.x0 - b.box.x0);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    for (let j = i + 1; j < sorted.length && sorted[j].box.x0 < a.box.x1 + rules.clearance; j++) {
      const b = sorted[j];
      if ((a.net && a.net === b.net) || (a.pad && b.pad && a.pad.comp === b.pad.comp) || !shareLayer(a.layers, b.layers)) continue;
      if (boxGap(a.box, b.box) >= rules.clearance) continue;
      const g = gap(a.shape, b.shape);
      if (g < rules.clearance - EPS) {
        add('error', g <= EPS ? 'Short circuit' : 'Clearance', g <= EPS ? `${label(a)} touches ${label(b)}` : `${label(a)} is ${mm(g)} from ${label(b)} (min ${mm(rules.clearance)})`,
          midpoint(a, b), [a, b].flatMap(x => (x.pad ? [x.pad.comp.id] : [])));
      }
    }
  }

  // A part still lying beside the board gets one message, not one for each of its pads.
  const centre = (c: PcbComponent): Pt => { const b = footprintBox(footprintOf(d, c.footprint), 'fab'); return toBoard(c, [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2]); };
  const beside = new Set(d.components.filter(c => edgeDistance(centre(c), board) < 0));

  // Copper to the board edge and in forbidden areas
  for (const it of items) {
    if (it.pad && beside.has(it.pad.comp)) continue;
    const e = Math.min(...it.shape.core.map(p => edgeDistance(p, board))) - it.shape.r;
    if (e < rules.edgeClearance - EPS) {
      add('error', 'Board edge', e < 0 ? `${label(it)} is outside the board` : `${label(it)} is ${mm(e)} from the board edge (min ${mm(rules.edgeClearance)})`, it.probes[0], it.pad && [it.pad.comp.id]);
    }
    for (const { comp, keepout } of keepouts) {
      if (it.pad?.comp === comp || !shareLayer(it.layers, keepout.layers)) continue;
      if (it.track ? !keepout.tracks : it.via ? !keepout.vias : !keepout.pour) continue;
      if (it.probes.some(p => insidePolygon(p, keepout.pts))) {
        add(it.pad ? 'warn' : 'error', 'Antenna area', `${label(it)} is in the area ${comp.ref} needs free of copper`, it.probes[0], [comp.id, ...(it.pad ? [it.pad.comp.id] : [])]);
      }
    }
  }

  // Sizes the fab can make
  for (const t of d.tracks) if (t.w < rules.minTrack - EPS) add('error', 'Track width', `Track ${t.net} is ${mm(t.w)} wide (min ${mm(rules.minTrack)})`, t.a);
  for (const v of d.vias) {
    if (v.drill < rules.minDrill - EPS) add('error', 'Drill size', `Via ${v.net} has a ${mm(v.drill)} drill (min ${mm(rules.minDrill)})`, v.at);
    if ((v.dia - v.drill) / 2 < rules.minAnnular - EPS) add('error', 'Via ring', `Via ${v.net} has a ${mm((v.dia - v.drill) / 2)} copper ring (min ${mm(rules.minAnnular)})`, v.at);
  }

  // Holes too close to each other break the drill bit
  const holes: { shape: Shape; box: Box; comp?: PcbComponent; name: string; plated: boolean; at: Pt }[] = [];
  for (const p of pads) { const s = padHole(p); if (s) holes.push({ shape: s, box: shapeBox(s), comp: p.comp, name: `${p.comp.ref} hole`, plated: p.def.type === 'tht', at: p.at }); }
  for (const v of d.vias) { const s: Shape = { core: [v.at], r: v.drill / 2 }; holes.push({ shape: s, box: shapeBox(s), name: `via ${v.net}`, plated: true, at: v.at }); }
  for (let i = 0; i < holes.length; i++) {
    const a = holes[i];
    for (let j = i + 1; j < holes.length; j++) {
      const b = holes[j];
      if ((a.comp && a.comp === b.comp) || boxGap(a.box, b.box) >= rules.holeToHole) continue;
      const g = gap(a.shape, b.shape);
      if (g < rules.holeToHole - EPS) add('error', 'Hole spacing', `${a.name} is ${mm(g)} from ${b.name} (min ${mm(rules.holeToHole)})`, a.at);
    }
    if (a.plated) continue;
    for (const it of items) { // copper around a non-plated hole
      if ((it.pad && it.pad.comp === a.comp) || boxGap(a.box, it.box) >= 0.2) continue;
      const g = gap(a.shape, it.shape);
      if (g < 0.2 - EPS) add('error', 'Hole clearance', `${label(it)} is ${mm(Math.max(0, g))} from ${a.name} (min 0.20 mm)`, a.at);
    }
  }

  // Parts
  const yards = d.components.map(c => ({
    c, polys: bodyBoxes(d, c).map(b => ([[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]] as Pt[]).map(p => toBoard(c, p))),
  }));
  for (let i = 0; i < yards.length; i++) {
    const { c, polys } = yards[i];
    const mid = centre(c);
    if (beside.has(c)) add('error', 'Placement', `${c.ref} is outside the board`, mid, [c.id]);
    for (let j = i + 1; j < yards.length; j++) {
      const o = yards[j];
      const through = [c, o.c].some(x => footprintOf(d, x.footprint).pads.some(p => p.type !== 'smd'));
      if (c.side !== o.c.side && !through) continue;
      if (polys.some(p => o.polys.some(q => overlap(p, q) > 0.05))) add('warn', 'Placement', `${c.ref} and ${o.c.ref} overlap`, mid, [c.id, o.c.id]);
    }
  }
  const refs = new Set<string>();
  for (const c of d.components) { if (refs.has(c.ref)) add('error', 'Reference', `${c.ref} is used by more than one part`, [c.x, c.y], [c.id]); refs.add(c.ref); }

  // Schematic
  for (const c of d.components) {
    for (const [pad, info] of Object.entries(partOf(c.partId).pins ?? {})) {
      if (info.kind === 'pwr' && !c.nets[pad]) add('warn', 'Supply pin', `${describePin(c, pad)} is not connected`, [c.x, c.y], [c.id]);
      if (info.kind === 'nc' && c.nets[pad]) add('warn', 'NC pin', `${c.ref} pin ${pad} must be left open but is on ${c.nets[pad]}`, [c.x, c.y], [c.id]);
    }
  }
  for (const n of netsOf(d)) {
    if (n.pins.length === 1) {
      const c = d.components.find(x => x.id === n.pins[0].comp)!;
      add('warn', 'Net', `${n.name} reaches only ${describePin(c, n.pins[0].pad)}`, [c.x, c.y], [c.id]);
    }
  }
  for (const w of airwires) {
    const [a, b] = w.pads;
    const name = (p: BoardPad) => `${p.comp.ref} ${pinName(p.comp, p.def.num)}`;
    add('error', 'Not routed', `${w.net}: ${name(a)} to ${name(b)}`, a.center, [a.comp.id, b.comp.id]);
  }
  return out.sort((a, b) => Number(b.level === 'error') - Number(a.level === 'error'));
}

// Modules with an antenna have a courtyard that covers the whole area around it. That area is
// checked for copper separately: for the parts' spacing only the module itself counts.
export function bodyFootprint(d: Design, c: PcbComponent) {
  const fp = footprintOf(d, c.footprint);
  return fp.keepouts ? { ...fp, gfx: fp.gfx.filter(g => g.on === 'fab').map(g => ({ ...g, on: 'court' as const })) } : fp;
}

// Areas of the board surface a part takes, in its own frame. A shield sits on top of the UNO, so
// there only the two header rows are taken.
export function bodyBoxes(d: Design, c: PcbComponent): Box[] {
  const fp = bodyFootprint(d, c);
  if (c.partId !== 'UNO-SHIELD') return [footprintBox(fp)];
  const top = fp.pads.filter(p => p.y < 24), bottom = fp.pads.filter(p => p.y >= 24);
  return [top, bottom].map(row => footprintBox({ ...fp, gfx: [], pads: row }));
}

export function analyze(d: Design): Analysis {
  const pads = allPads(d);
  const items = copperItems(d, pads);
  const keepouts = allKeepouts(d);
  const pours: Pour[] = [];
  for (const layer of ['F', 'B'] as Layer[]) {
    if (d.pours[layer]) pours.push(computePour(d, layer, d.pours[layer], items, pads, keepouts.map(k => k.keepout)));
  }
  const airwires: Airwire[] = [];
  let connections = 0;
  for (const [net, list] of groupByNet(items)) {
    connections += Math.max(0, list.filter(i => i.pad).length - 1);
    airwires.push(...airwiresOf(net, connectedGroups(list, pours)));
  }
  return { pads, items, keepouts, pours, airwires, connections, violations: checkRules(d, pads, items, keepouts, airwires) };
}

// Would this new copper respect the clearances? Used while drawing tracks by hand.
export function copperConflict(d: Design, items: CopperItem[], pads: BoardPad[], shape: Shape, layers: Layer[], net: string): string | null {
  const box = shapeBox(shape);
  for (const it of items) {
    if (it.net === net || !shareLayer(it.layers, layers) || boxGap(box, it.box) >= d.rules.clearance) continue;
    if (gap(shape, it.shape) < d.rules.clearance - EPS) return `Too close to ${label(it)}`;
  }
  for (const p of pads) {
    const hole = p.def.type === 'npth' ? padHole(p) : null;
    if (hole && gap(shape, hole) < 0.2 - EPS) return `Too close to a hole of ${p.comp.ref}`;
  }
  if (Math.min(...shape.core.map(p => edgeDistance(p, d.board))) - shape.r < d.rules.edgeClearance - EPS) return 'Too close to the board edge';
  return null;
}

