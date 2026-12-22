// Editing operations on a design. They never change their input: every step can be undone.
import type { Design, Layer, PcbComponent, Pt, Track, Via } from './types.ts';
import { allPads, copperItems } from './analysis.ts';
import { gap, trackShape } from './geometry.ts';
import { boardSizeFor } from './placement.ts';
import { UNO_BELOW } from './templates.ts';
import { convertCircuit, type Assembly, type SimCircuit } from './fromCircuit.ts';
import { emptyDesign } from './types.ts';

const near = (a: Pt, b: Pt) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-3;

// Removes the tracks of the given nets that lead nowhere: an end touching no other copper.
export function pruneDangling(d: Design, nets: Set<string>): Design {
  let tracks = d.tracks, vias = d.vias;
  const pads = allPads(d);
  for (;;) {
    const items = copperItems({ ...d, tracks, vias }, pads).filter(i => nets.has(i.net));
    const touches = (p: Pt, layer: Layer, self: Track | Via) => items.some(i => (i.track ?? i.via) !== self && i.layers.includes(layer) && gap({ core: [p], r: 0 }, i.shape) <= 1e-3);
    const keepT = tracks.filter(t => !nets.has(t.net) || (touches(t.a, t.layer, t) && touches(t.b, t.layer, t)));
    const alive = new Set(keepT);
    const keepV = vias.filter(v => {
      if (!nets.has(v.net)) return true;
      const on = (l: Layer) => d.pours[l] === v.net || items.some(i => i.layers.includes(l) && i.via !== v && (!i.track || alive.has(i.track)) && gap({ core: [v.at], r: v.dia / 2 }, i.shape) <= 1e-3);
      return on('F') && on('B');
    });
    if (keepT.length === tracks.length && keepV.length === vias.length) return { ...d, tracks, vias };
    tracks = keepT; vias = keepV;
  }
}

// Moves, turns or flips parts. Tracks that ended on them are removed: they would point at nothing,
// or worse, short something.
export function transformComponents(d: Design, ids: Set<string>, change: (c: PcbComponent) => PcbComponent): Design {
  const moving = allPads(d).filter(p => ids.has(p.comp.id) && p.net && p.cu.length);
  const nets = new Set(moving.map(p => p.net));
  const loose = (t: Track) => moving.some(p => p.net === t.net && p.cu.includes(t.layer) && gap(trackShape(t), p.shape) <= 1e-3);
  const next = { ...d, components: d.components.map(c => (ids.has(c.id) ? change(c) : c)) };
  const tracks = d.tracks.filter(t => !loose(t));
  return tracks.length === d.tracks.length ? next : pruneDangling({ ...next, tracks }, nets);
}

export function removeComponents(d: Design, ids: Set<string>): Design {
  const nets = new Set(d.components.filter(c => ids.has(c.id)).flatMap(c => Object.values(c.nets)));
  return pruneDangling({ ...d, components: d.components.filter(c => !ids.has(c.id)) }, nets);
}

// Tracks of nets that no longer exist would be meaningless copper.
export function dropOrphanTracks(d: Design): Design {
  const nets = new Set(d.components.flatMap(c => Object.values(c.nets)));
  const ok = (x: { net: string }) => nets.has(x.net);
  return d.tracks.every(ok) && d.vias.every(ok) ? d : { ...d, tracks: d.tracks.filter(ok), vias: d.vias.filter(ok) };
}

// 45-degree path between two points: the diagonal part first or last.
export function elbow(a: Pt, b: Pt, diagonalFirst: boolean): Pt[] {
  const dx = b[0] - a[0], dy = b[1] - a[1], m = Math.min(Math.abs(dx), Math.abs(dy));
  if (m < 1e-6 || Math.abs(Math.abs(dx) - Math.abs(dy)) < 1e-6) return near(a, b) ? [a] : [a, b];
  const sx = Math.sign(dx) * m, sy = Math.sign(dy) * m;
  const corner: Pt = diagonalFirst ? [a[0] + sx, a[1] + sy] : [b[0] - sx, b[1] - sy];
  return [a, corner, b];
}

// New design from the simulator's circuit, on a board big enough for its parts.
export function designFromCircuit(sim: SimCircuit, assembly: Assembly, name = 'From the simulator'): { design: Design; notes: string[] } {
  const { components, notes } = convertCircuit(sim, assembly);
  const design: Design = { ...emptyDesign(), name, components };
  const uno = components.find(c => c.partId === 'UNO-SHIELD');
  if (uno) { // the board is a shield: real UNO outline, headers in their fixed position
    design.board = { w: 68.58, h: 53.34, radius: 1 };
    Object.assign(uno, UNO_BELOW);
    const others = boardSizeFor(design, components.filter(c => c !== uno));
    if (others.w * others.h > 60 * 38) { design.board = { ...design.board, h: 53.34, w: Math.ceil((68.58 + (others.w * others.h - 60 * 38) / 50) / 5) * 5 }; notes.push('The parts do not fit on an UNO-size shield: the board was made longer.'); }
  } else design.board = { ...design.board, ...boardSizeFor(design, components) };
  return { design, notes };
}

// Checks a loaded file enough to fail with a clear message instead of a broken screen.
export function readDesign(text: string): Design {
  const data = JSON.parse(text) as Partial<Design> & { format?: string };
  if (!data || !Array.isArray(data.components) || !data.board || !(Number(data.board.w) > 0) || !(Number(data.board.h) > 0)) throw new Error('This is not a PCB project file');
  const base = emptyDesign();
  const design: Design = {
    ...base, ...data, board: { ...base.board, ...data.board }, rules: { ...base.rules, ...data.rules }, pours: { ...base.pours, ...data.pours },
    components: data.components.map(c => ({ ...c, nets: c.nets ?? {} })), tracks: data.tracks ?? [], vias: data.vias ?? [], netClass: data.netClass ?? {}, customFootprints: data.customFootprints ?? {},
  };
  allPads(design); // throws on an unknown footprint
  return design;
}
export const writeDesign = (d: Design): string => JSON.stringify({ format: 'virtual-arduino-pcb', version: 1, ...d }, null, 1);
