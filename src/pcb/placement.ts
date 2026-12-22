// Automatic placement: simulated annealing that shortens the connections while keeping the parts
// apart, connectors at the board edge and antennas free.
import type { Design, PcbComponent, Pt } from './types.ts';
import { pause } from './autoroute.ts';
import { bodyBoxes, bodyFootprint } from './analysis.ts';
import { boxOf, footprintBox, toBoard, type Box } from './geometry.ts';
import { footprintOf, partOf } from './library/index.ts';
import { isPower } from './netlist.ts';

const GRID = 0.5;
const SPACING = 0.5; // room for the solder and at least one track

// Parts that must look outwards: local direction of the opening / antenna.
const FACING: Record<string, Pt> = { 'USB-C': [0, 1], 'USB-C-GCT': [0, 1], QWIIC: [0, 1], 'JST-PH-2-SMD': [0, 1], 'ESP32-S3-WROOM-1': [0, -1], 'ESP32-C3-WROOM-02': [0, -1], 'ESP32-WROOM-32E': [0, -1] };
const wantsEdge = (c: PcbComponent) => partOf(c.partId).category === 'Connectors' || c.partId in FACING;

// Repeatable pseudo-random numbers: the same design always gives the same placement.
function random(seed: number) {
  return () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

interface Body { c: PcbComponent; box: Box[]; parts: Box[][]; through: boolean; pads: { net: string; at: Pt[] }[]; edge: boolean; facing?: Pt[] } // per quarter turn

export function boardSizeFor(d: Design, components: PcbComponent[]): { w: number; h: number } {
  let area = 0, side = 0;
  for (const c of components) {
    const b = footprintBox(bodyFootprint(d, c));
    const w = b.x1 - b.x0 + 2 * SPACING, h = b.y1 - b.y0 + 2 * SPACING;
    area += w * h; side = Math.max(side, Math.min(w, h) + 2, Math.max(w, h) * 0.75);
  }
  const w = Math.max(25, Math.ceil(Math.sqrt(area * 2 * 1.4) / 5) * 5, Math.ceil(side / 5) * 5);
  return { w, h: Math.max(20, Math.ceil((area * 2) / w / 5) * 5, Math.ceil((side * 0.75) / 5) * 5) };
}

// New parts wait on the right of the board, in columns, each in the first free spot.
export function placeBeside(d: Design, added: PcbComponent[]): Design {
  const taken: Box[] = d.components.map(c => {
    const pts = bodyBoxes(d, c).flatMap(b => ([[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]] as Pt[]).map(p => toBoard(c, p)));
    return boxOf(pts);
  });
  const bottom = Math.max(d.board.h, 40), left = d.board.w + 5;
  const placed = added.map(c => {
    const b = footprintBox(bodyFootprint(d, c));
    const w = b.x1 - b.x0, h = b.y1 - b.y0;
    for (let x = left; ; x += 1) {
      for (let y = 0; y === 0 || y + h <= bottom; y += 1) {
        if (taken.some(t => x < t.x1 + 1 && x + w > t.x0 - 1 && y < t.y1 + 1 && y + h > t.y0 - 1)) continue;
        taken.push({ x0: x, y0: y, x1: x + w, y1: y + h });
        return { ...c, x: Math.round((x - b.x0) * 10) / 10, y: Math.round((y - b.y0) * 10) / 10 };
      }
    }
  });
  return { ...d, components: [...d.components, ...placed] };
}

export async function arrange(d: Design, onProgress?: (share: number) => void): Promise<{ components: PcbComponent[]; overlaps: number }> {
  const { w: W, h: H } = d.board;
  const poured = new Set([d.pours.F, d.pours.B].filter(Boolean));
  const bodies: Body[] = d.components.map(c => {
    const fp = footprintOf(d, c.footprint), body = footprintBox(bodyFootprint(d, c));
    const turnBox = (rot: number, b: Box) => boxOf(([[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]] as Pt[]).map(p => turn(rot, p)));
    const turn = (rot: number, p: Pt) => toBoard({ x: 0, y: 0, rot, side: c.side }, p);
    const base = Math.round(c.rot / 90) * 90;
    const rots = [0, 90, 180, 270].map(r => base + r);
    const dir = FACING[c.partId];
    const padsByNet = new Map<string, Pt[]>();
    for (const p of fp.pads) { const net = c.nets[p.num]; if (net && !poured.has(net)) padsByNet.set(net, [...(padsByNet.get(net) ?? []), [p.x, p.y]]); }
    return {
      c, edge: wantsEdge(c), through: fp.pads.some(p => p.type !== 'smd'),
      box: rots.map(r => turnBox(r, body)),
      parts: rots.map(r => bodyBoxes(d, c).map(b => turnBox(r, b))),
      pads: [...padsByNet].map(([net, pts]) => ({ net, at: rots.map(r => { const q = pts.map(p => turn(r, p)); return [q.reduce((s, p) => s + p[0], 0) / q.length, q.reduce((s, p) => s + p[1], 0) / q.length] as Pt; }) })),
      facing: dir && rots.map(r => turn(r, dir)),
    };
  });
  const n = bodies.length;
  const free = bodies.map((_, i) => i).filter(i => !bodies[i].c.locked);
  if (!free.length) return { components: d.components, overlaps: 0 };
  const rnd = random(7);
  const x = bodies.map(b => b.c.x), y = bodies.map(b => b.c.y), r = bodies.map(() => 0);
  const nets = new Map<string, { i: number; k: number }[]>();
  bodies.forEach((b, i) => b.pads.forEach((p, k) => nets.set(p.net, [...(nets.get(p.net) ?? []), { i, k }])));
  const netList = [...nets].filter(([, l]) => l.length > 1).map(([net, pins]) => ({ pins, weight: isPower(d, net) ? 0.5 : 1 }));
  const netsAt = bodies.map((_, i) => netList.filter(l => l.pins.some(p => p.i === i)));

  // Big parts start spread out, small ones near what they connect to.
  for (const i of free) { x[i] = W * (0.15 + 0.7 * rnd()); y[i] = H * (0.15 + 0.7 * rnd()); }

  const wire = (l: (typeof netList)[number]) => {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const { i, k } of l.pins) { const p = bodies[i].pads[k].at[r[i]]; const px = x[i] + p[0], py = y[i] + p[1]; x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py); }
    return (x1 - x0 + y1 - y0) * l.weight;
  };
  const clash = (i: number, j: number) => {
    if (bodies[i].c.side !== bodies[j].c.side && !bodies[i].through && !bodies[j].through) return 0;
    let e = 0;
    for (const a of bodies[i].parts[r[i]]) {
      for (const b of bodies[j].parts[r[j]]) {
        const ox = Math.min(x[i] + a.x1, x[j] + b.x1) - Math.max(x[i] + a.x0, x[j] + b.x0) + SPACING;
        const oy = Math.min(y[i] + a.y1, y[j] + b.y1) - Math.max(y[i] + a.y0, y[j] + b.y0) + SPACING;
        if (ox > 0 && oy > 0) e += Math.min(ox, oy) + 0.1 * Math.max(ox, oy) + 0.3;
      }
    }
    return e;
  };
  const place = (i: number) => {
    const b = bodies[i].box[r[i]], m = 0.6, f = bodies[i].facing?.[r[i]];
    const gaps = [x[i] + b.x0, y[i] + b.y0, W - x[i] - b.x1, H - y[i] - b.y1]; // left, top, right, bottom
    // the side that looks outwards may reach the very edge
    const front = f ? (Math.abs(f[0]) > 0.5 ? (f[0] < 0 ? 0 : 2) : f[1] < 0 ? 1 : 3) : -1;
    let e = 0;
    gaps.forEach((g, s) => { const need = s === front ? 0 : m; if (g < need) e += (need - g) * 20; });
    if (front >= 0) e += Math.max(0, gaps[front]) * 3;
    else if (bodies[i].edge) e += Math.max(0, Math.min(...gaps) - m) * 0.8;
    return e;
  };
  const local = (i: number, hard: number) => {
    let e = place(i);
    for (let j = 0; j < n; j++) if (j !== i) e += clash(i, j) * hard;
    for (const l of netsAt[i]) e += wire(l);
    return e;
  };

  const steps = Math.min(400000, 12000 + free.length * 9000);
  const snap = (v: number) => Math.round(v / GRID) * GRID;
  let clock = performance.now();
  for (let s = 0; s < steps; s++) {
    const t = s / steps;
    const temp = 12 * Math.pow(0.004, t), hard = 3 + 40 * t;
    const reach = Math.max(1, Math.max(W, H) * 0.5 * (1 - t));
    const i = free[Math.floor(rnd() * free.length)];
    const kind = rnd();
    const j = kind < 0.12 ? free[Math.floor(rnd() * free.length)] : i;
    const was = [x[i], y[i], r[i], x[j], y[j]];
    const before = local(i, hard) + (j !== i ? local(j, hard) : 0);
    if (j !== i) { [x[i], x[j]] = [x[j], x[i]]; [y[i], y[j]] = [y[j], y[i]]; } else if (kind < 0.35) r[i] = (r[i] + 1 + Math.floor(rnd() * 3)) % 4;
    else { x[i] = snap(Math.min(W, Math.max(0, x[i] + (rnd() * 2 - 1) * reach))); y[i] = snap(Math.min(H, Math.max(0, y[i] + (rnd() * 2 - 1) * reach))); }
    const delta = local(i, hard) + (j !== i ? local(j, hard) : 0) - before;
    if (delta > 0 && rnd() >= Math.exp(-delta / temp)) { [x[i], y[i], r[i]] = was; if (j !== i) [x[j], y[j]] = [was[3], was[4]]; }
    if ((s & 1023) === 0 && performance.now() - clock > 30) { onProgress?.(t); await pause(); clock = performance.now(); }
  }
  let overlaps = 0;
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (clash(i, j) > SPACING + 0.35) overlaps++;
  return {
    overlaps,
    components: d.components.map((c, i) => (c.locked ? c : { ...c, x: snap(x[i]), y: snap(y[i]), rot: (((Math.round(c.rot / 90) * 90 + r[i] * 90) % 360) + 360) % 360 })),
  };
}
