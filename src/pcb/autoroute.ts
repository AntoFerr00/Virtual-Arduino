// Two-layer autorouter: A* on a 0.1 mm grid with negotiated congestion (PathFinder). Nets may
// first share space; every pass makes contested cells dearer and re-routes the nets in conflict,
// until nobody overlaps. What cannot be solved is left unrouted, never shorted.
import type { Design, Layer, Pt, Track, Via } from './types.ts';
import { allKeepouts, allPads, connectedGroups, copperItems, groupByNet, type CopperItem } from './analysis.ts';
import { edgeDistance, insidePolygon, padHole, pointGap, roundMm, shapeBox, type Shape } from './geometry.ts';
import { netWidth, newId } from './netlist.ts';

export interface RouteProgress { pass: number; conflicts: number; done: number; total: number }
export interface RouteResult { tracks: Track[]; vias: Via[]; failed: string[]; passes: number }
export interface RouteOptions {
  keep: boolean; // keep the existing tracks and add only what is missing
  onProgress?: (p: RouteProgress) => void;
  isCancelled?: () => boolean;
}

const LAYERS: Layer[] = ['F', 'B'];
const MARGIN = 0.012; // the grid only approximates distances: stay a little further away
const VIA_COST = 35; // in cells
const MAX_PASSES = 40;

class Heap {
  private keys = new Float64Array(1 << 16);
  private vals = new Int32Array(1 << 16);
  size = 0;
  clear() { this.size = 0; }
  push(key: number, val: number) {
    if (this.size === this.vals.length) {
      const k = new Float64Array(this.size * 2); k.set(this.keys); this.keys = k;
      const v = new Int32Array(this.size * 2); v.set(this.vals); this.vals = v;
    }
    let i = this.size++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.keys[p] <= key) break;
      this.keys[i] = this.keys[p]; this.vals[i] = this.vals[p]; i = p;
    }
    this.keys[i] = key; this.vals[i] = val;
  }
  pop(): number {
    const top = this.vals[0];
    const key = this.keys[--this.size], val = this.vals[this.size];
    let i = 0;
    for (;;) {
      let c = 2 * i + 1;
      if (c >= this.size) break;
      if (c + 1 < this.size && this.keys[c + 1] < this.keys[c]) c++;
      if (this.keys[c] >= key) break;
      this.keys[i] = this.keys[c]; this.vals[i] = this.vals[c]; i = c;
    }
    this.keys[i] = key; this.vals[i] = val;
    return top;
  }
}

// Lets the screen update. Not setTimeout: browsers slow timers down to one a second while the
// window is minimised or covered, and the router pauses hundreds of times.
export const pause = () => new Promise<void>(r => {
  const { port1, port2 } = new MessageChannel();
  port1.onmessage = () => { port1.close(); r(); };
  port2.postMessage(0);
});

interface Leg { cells: Int32Array; from: Pt; to: Pt; w: number } // cells carry the layer: layer * N + cell
interface NetRoute {
  net: string;
  id: number;
  width: number; // preferred track width
  groups: { cells: number[]; at: Map<number, Pt> }[]; // copper already joined, as entry cells
  legs: Leg[];
  marks: { map: Uint8Array; cells: Int32Array }[]; // what this net added to the occupancy maps
  failed: boolean;
}

export async function autoroute(design: Design, options: RouteOptions): Promise<RouteResult> {
  const { board, rules } = design;
  const area = board.w * board.h;
  const step = area <= 16000 ? 0.1 : area <= 40000 ? 0.15 : 0.2;
  const W = Math.floor(board.w / step) + 1, H = Math.floor(board.h / step) + 1;
  const N = W * H;
  const cellAt = (p: Pt) => Math.min(H - 1, Math.max(0, Math.round(p[1] / step))) * W + Math.min(W - 1, Math.max(0, Math.round(p[0] / step)));
  const pointAt = (c: number): Pt => [(c % W) * step, Math.floor(c / W) * step];

  const kept: Design = options.keep ? design : { ...design, tracks: [], vias: [] };
  const pads = allPads(kept);
  const items = copperItems(kept, pads);
  const byNet = groupByNet(items);

  // Width classes. Each one has its own map of where the centre of a track may run.
  const widths = [...new Set([rules.trackWidth, rules.powerWidth, rules.minTrack])].sort((a, b) => a - b);
  const viaR = rules.viaDia / 2;
  const netIds = new Map<string, number>();
  const idOf = (net: string) => { if (!net) return -1; let id = netIds.get(net); if (!id) { id = netIds.size + 1; netIds.set(net, id); } return id; };

  // Static obstacles: 0 = free, n = only net n may pass, -1 = nobody.
  const owner = widths.map(() => LAYERS.map(() => new Int16Array(N)));
  const viaOwner = new Int16Array(N);
  const block = (map: Int16Array, shape: Shape, dist: number, id: number) => {
    const b = shapeBox({ core: shape.core, r: shape.r + dist });
    const cx0 = Math.max(0, Math.ceil(b.x0 / step)), cx1 = Math.min(W - 1, Math.floor(b.x1 / step));
    const cy0 = Math.max(0, Math.ceil(b.y0 / step)), cy1 = Math.min(H - 1, Math.floor(b.y1 / step));
    for (let y = cy0; y <= cy1; y++) {
      for (let x = cx0; x <= cx1; x++) {
        const c = y * W + x;
        if (map[c] === -1 || map[c] === id) continue;
        if (pointGap([x * step, y * step], shape) < dist) map[c] = map[c] === 0 ? id : -1;
      }
    }
  };
  for (const it of items) {
    const id = idOf(it.net);
    for (const l of it.layers) {
      const li = LAYERS.indexOf(l);
      widths.forEach((w, k) => block(owner[k][li], it.shape, w / 2 + rules.clearance + MARGIN, id));
      block(viaOwner, it.shape, viaR + rules.clearance + MARGIN, id);
    }
    // No vias inside pads: solder would run down the hole. Through pads join the layers anyway.
    if (it.kind === 'pad') block(viaOwner, it.shape, viaR + 0.05, -1);
    if (it.kind === 'via') block(viaOwner, { core: it.shape.core, r: it.via!.drill / 2 }, rules.viaDrill / 2 + rules.holeToHole, -1);
  }
  for (const p of pads) {
    const hole = padHole(p);
    if (!hole) continue;
    block(viaOwner, hole, rules.viaDrill / 2 + rules.holeToHole, -1);
    if (p.def.type !== 'npth') continue;
    for (let li = 0; li < 2; li++) widths.forEach((w, k) => block(owner[k][li], hole, w / 2 + 0.2 + MARGIN, -1));
    block(viaOwner, hole, viaR + 0.2 + MARGIN, -1);
  }
  const keepouts = allKeepouts(kept).map(k => k.keepout);
  for (let c = 0; c < N; c++) {
    const p = pointAt(c);
    const e = edgeDistance(p, board) - rules.edgeClearance;
    widths.forEach((w, k) => { if (e < w / 2) owner[k][0][c] = owner[k][1][c] = -1; });
    if (e < viaR) viaOwner[c] = -1;
    for (const ko of keepouts) {
      if (!insidePolygon(p, ko.pts)) continue;
      if (ko.tracks) ko.layers.forEach(l => widths.forEach((_, k) => { owner[k][LAYERS.indexOf(l)][c] = -1; }));
      if (ko.vias) viaOwner[c] = -1;
    }
  }

  // Nets to route
  const routes: NetRoute[] = [];
  let total = 0;
  for (const [net, list] of byNet) {
    const groups = connectedGroups(list, []).filter(g => g.some(i => i.pad));
    if (groups.length < 2) continue;
    total += groups.length - 1;
    routes.push({
      net, id: idOf(net), width: netWidth(design, net), legs: [], marks: [], failed: false,
      groups: groups.map(g => entryCells(g)),
    });
  }
  function entryCells(group: CopperItem[]) {
    const at = new Map<number, Pt>();
    for (const it of group) {
      for (const probe of it.kind === 'track' ? [it.probes[0], it.probes[it.probes.length - 1]] : [it.probes[0]]) {
        const c = cellAt(probe);
        for (const l of it.layers) at.set(LAYERS.indexOf(l) * N + c, probe);
      }
    }
    return { cells: [...at.keys()], at };
  }
  // Short nets first: they have the fewest ways around. Ground last, it can go anywhere.
  const span = (r: NetRoute) => {
    const pts = r.groups.map(g => pointAt(g.cells[0] % N));
    return Math.max(...pts.map(p => p[0])) - Math.min(...pts.map(p => p[0])) + Math.max(...pts.map(p => p[1])) - Math.min(...pts.map(p => p[1]));
  };
  const poured = new Set([design.pours.F, design.pours.B].filter(Boolean));
  routes.sort((a, b) => Number(poured.has(a.net)) - Number(poured.has(b.net)) || span(a) - span(b));

  // Occupancy by other nets' new tracks, counted per width class (and for vias), so that a cell
  // says at once whether a track of that width could be centred there.
  const occ = widths.map(() => LAYERS.map(() => new Uint8Array(N)));
  const viaOcc = new Uint8Array(N);
  const history = LAYERS.map(() => new Float32Array(N));
  const stamp = new Int32Array(N);
  let stampId = 0;
  const disk = (r: number) => {
    const n = Math.floor(r / step), out: [number, number][] = [];
    for (let y = -n; y <= n; y++) for (let x = -n; x <= n; x++) if (Math.hypot(x, y) * step < r) out.push([x, y]);
    return out;
  };
  const disks = new Map<string, [number, number][]>();
  const diskOf = (r: number) => { const k = r.toFixed(4); let d = disks.get(k); if (!d) { d = disk(r); disks.set(k, d); } return d; };

  const viaCells = (leg: Leg): number[] => {
    const out: number[] = [];
    for (let i = 1; i < leg.cells.length; i++) if (Math.floor(leg.cells[i] / N) !== Math.floor(leg.cells[i - 1] / N)) out.push(leg.cells[i] % N);
    return out;
  };

  const occupy = (r: NetRoute) => {
    const paint = (map: Uint8Array, sources: { cells: number[]; radius: number }[]) => {
      stampId++;
      const cells: number[] = [];
      for (const { cells: from, radius } of sources) {
        const d = diskOf(radius);
        for (const c of from) {
          const x = c % W, y = (c - x) / W;
          for (const [dx, dy] of d) {
            const nx = x + dx, ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
            const n = ny * W + nx;
            if (stamp[n] === stampId) continue;
            stamp[n] = stampId; map[n]++; cells.push(n);
          }
        }
      }
      r.marks.push({ map, cells: Int32Array.from(cells) });
    };
    const vias = r.legs.flatMap(viaCells);
    const on = (li: number) => r.legs.map(l => ({ cells: Array.from(l.cells).filter(c => Math.floor(c / N) === li).map(c => c % N), w: l.w }));
    const layers = [on(0), on(1)];
    for (let li = 0; li < 2; li++) {
      widths.forEach((w, k) => paint(occ[k][li], [
        ...layers[li].map(l => ({ cells: l.cells, radius: l.w / 2 + w / 2 + rules.clearance + MARGIN })),
        { cells: vias, radius: viaR + w / 2 + rules.clearance + MARGIN },
      ]));
    }
    paint(viaOcc, [
      ...layers.flat().map(l => ({ cells: l.cells, radius: l.w / 2 + viaR + rules.clearance + MARGIN })),
      { cells: vias, radius: rules.viaDia + rules.clearance + MARGIN },
    ]);
  };
  const release = (r: NetRoute) => {
    for (const { map, cells } of r.marks) for (let i = 0; i < cells.length; i++) map[cells[i]]--;
    r.marks = [];
  };

  // A* from one group of copper to the nearest other group.
  const gCost = new Float32Array(2 * N), seen = new Int32Array(2 * N), parent = new Int32Array(2 * N);
  const isGoal = new Int32Array(2 * N);
  let run = 0;
  const heap = new Heap();
  const MOVES: [number, number, number][] = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];
  const backCost = poured.has(design.pours.B) && design.pours.B ? 1.25 : 1; // spare the ground plane

  // `aim` steers the search; reaching any of the `goals` ends it.
  const search = (r: NetRoute, sources: Iterable<number>, goals: number[], aim: number[], k: number, pressure: number, hard: boolean): Int32Array | null => {
    run++;
    heap.clear();
    let gx0 = Infinity, gy0 = Infinity, gx1 = -Infinity, gy1 = -Infinity;
    for (const g of goals) isGoal[g] = run;
    for (const g of aim) {
      const c = g % N, x = c % W, y = (c - x) / W;
      gx0 = Math.min(gx0, x); gx1 = Math.max(gx1, x); gy0 = Math.min(gy0, y); gy1 = Math.max(gy1, y);
    }
    const h = (x: number, y: number) => {
      const dx = Math.max(gx0 - x, 0, x - gx1), dy = Math.max(gy0 - y, 0, y - gy1);
      return Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy);
    };
    for (const s of sources) {
      const c = s % N, x = c % W, y = (c - x) / W;
      gCost[s] = 0; seen[s] = run; parent[s] = -1;
      heap.push(h(x, y), s);
    }
    const closed = -run;
    const ownVias = r.legs.flatMap(viaCells); // two holes of the same net still need some board between them
    const minHoles = (rules.viaDrill + rules.holeToHole) / step;
    while (heap.size) {
      const s = heap.pop();
      if (seen[s] === closed) continue;
      seen[s] = closed;
      if (isGoal[s] === run && parent[s] !== -1) {
        const path: number[] = [];
        for (let c = s; c !== -1; c = parent[c]) path.push(c);
        return Int32Array.from(path.reverse());
      }
      const li = s >= N ? 1 : 0, c = s - li * N;
      const x = c % W, y = (c - x) / W, g = gCost[s];
      const own = owner[k][li], used = occ[k][li], hist = history[li];
      const p = parent[s];
      const pdx = p >= 0 && Math.floor(p / N) === li ? x - ((p % N) % W) : 0, pdy = p >= 0 && Math.floor(p / N) === li ? y - Math.floor((p % N) / W) : 0;
      for (let m = 0; m < 8; m++) {
        const [dx, dy, len] = MOVES[m];
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const n = ny * W + nx, ns = li * N + n;
        if (seen[ns] === closed) continue;
        const o = own[n];
        if (o !== 0 && o !== r.id) continue;
        const busy = used[n];
        if (busy && hard) continue;
        const bend = (pdx || pdy) && (pdx !== dx || pdy !== dy) ? (pdx * dx + pdy * dy > 0 ? 0.3 : 3) : 0;
        const cost = g + len * (li ? backCost : 1) * (1 + hist[n]) * (1 + busy * pressure) + bend;
        if (seen[ns] === run && gCost[ns] <= cost) continue;
        gCost[ns] = cost; seen[ns] = run; parent[ns] = s;
        heap.push(cost + h(nx, ny), ns);
      }
      // change layer
      const vo = viaOwner[c];
      if ((vo === 0 || vo === r.id) && !(hard && viaOcc[c]) && !ownVias.some(v => v !== c && Math.hypot((v % W) - x, Math.floor(v / W) - y) < minHoles)) {
        const ns = (1 - li) * N + c;
        const oo = owner[k][1 - li][c];
        if (seen[ns] !== closed && (oo === 0 || oo === r.id)) {
          const cost = g + VIA_COST * (1 + viaOcc[c] * pressure) * (1 + history[0][c] + history[1][c]);
          if (seen[ns] !== run || gCost[ns] > cost) {
            gCost[ns] = cost; seen[ns] = run; parent[ns] = s;
            heap.push(cost + h(x, y), ns);
          }
        }
      }
    }
    return null;
  };

  const nearest = (from: Iterable<number>, groups: NetRoute['groups']): number[] => {
    let best = Infinity, cells: number[] = [];
    const starts = [...from].filter((_, i, all) => all.length < 400 || i % Math.ceil(all.length / 400) === 0).map(s => pointAt(s % N));
    for (const g of groups) {
      for (const c of g.cells) {
        const p = pointAt(c % N);
        for (const q of starts) { const d = Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]); if (d < best) { best = d; cells = [c]; } }
      }
    }
    return cells;
  };

  // Joins all the groups of a net, always reaching for the nearest one.
  const routeNet = (r: NetRoute, pressure: number, hard: boolean) => {
    release(r);
    r.legs = []; r.failed = false;
    const tree = new Map<number, Pt>(r.groups[0].at);
    const rest = r.groups.slice(1);
    const wanted = widths.filter(w => w <= r.width).reverse(); // narrower only when it does not fit
    while (rest.length) {
      let path: Int32Array | null = null;
      let w = r.width;
      const goals = rest.flatMap(g => g.cells);
      const aim = nearest(tree.keys(), rest);
      for (const cand of wanted) {
        path = search(r, tree.keys(), goals, aim, widths.indexOf(cand), pressure, hard);
        if (path) { w = cand; break; }
      }
      if (!path) { r.failed = true; break; }
      const end = path[path.length - 1];
      const k = rest.findIndex(g => g.at.has(end));
      const leg: Leg = { cells: path, from: tree.get(path[0])!, to: rest[k].at.get(end)!, w };
      r.legs.push(leg);
      rest[k].at.forEach((p, c) => tree.set(c, p));
      path.forEach(c => { if (!tree.has(c)) tree.set(c, pointAt(c % N)); });
      rest.splice(k, 1);
    }
    occupy(r);
  };

  const inConflict = (r: NetRoute): boolean => {
    let bad = false;
    for (const leg of r.legs) {
      const k = widths.indexOf(leg.w);
      for (const s of leg.cells) {
        const li = s >= N ? 1 : 0, c = s - li * N;
        if (occ[k][li][c] > 1) { history[li][c] += 0.4; bad = true; }
      }
      for (const c of viaCells(leg)) if (viaOcc[c] > 1) { history[0][c] += 0.4; history[1][c] += 0.4; bad = true; }
    }
    return bad;
  };

  let clock = performance.now();
  const breathe = async (progress: RouteProgress) => {
    if (performance.now() - clock < 30) return false;
    options.onProgress?.(progress);
    await pause();
    clock = performance.now();
    return options.isCancelled?.() ?? false;
  };

  let todo = routes, pass = 0, pressure = 0.6, conflicts = routes.length, cancelled = false;
  let best = Infinity, stale = 0;
  while (todo.length && pass < MAX_PASSES && stale < 14 && !cancelled) {
    pass++;
    let i = 0;
    for (const r of todo) {
      routeNet(r, pressure, false);
      if (await breathe({ pass, conflicts, done: ++i, total: todo.length })) { cancelled = true; break; }
    }
    todo = routes.filter(inConflict);
    conflicts = todo.length;
    if (conflicts < best) { best = conflicts; stale = 0; } else stale++;
    pressure = Math.min(60, pressure * 1.5);
  }

  // Whatever still overlaps is taken off the board and tried once more around the others.
  if (conflicts || cancelled) {
    const offenders = routes.filter(inConflict);
    offenders.forEach(release);
    for (const r of offenders) {
      routeNet(r, 1, true);
      await breathe({ pass, conflicts: offenders.length, done: 0, total: offenders.length });
    }
  }

  const tracks: Track[] = [], vias: Via[] = [];
  for (const r of routes) {
    for (const leg of r.legs) {
      const pts: { p: Pt; li: number }[] = Array.from(leg.cells, s => ({ p: pointAt(s % N), li: s >= N ? 1 : 0 }));
      pts[0].p = leg.from;
      pts[pts.length - 1].p = leg.to;
      // Keep the corners only. The first and last cell move to the exact pad centre, so the short
      // piece up to the next cell is its own segment.
      let start = pts[0].p;
      const emit = (li: number, b: Pt) => {
        if (Math.hypot(b[0] - start[0], b[1] - start[1]) > 1e-6) {
          tracks.push({ id: newId('t'), layer: LAYERS[li], a: start.map(roundMm) as Pt, b: b.map(roundMm) as Pt, w: leg.w, net: r.net });
        }
        start = b;
      };
      for (let i = 1; i < pts.length; i++) {
        const prev = pts[i - 1], cur = pts[i], next = pts[i + 1];
        if (cur.li !== prev.li) {
          emit(prev.li, cur.p);
          vias.push({ id: newId('v'), at: cur.p.map(roundMm) as Pt, dia: rules.viaDia, drill: rules.viaDrill, net: r.net });
          continue;
        }
        const straight = next && next.li === cur.li && Math.abs((cur.p[0] - prev.p[0]) * (next.p[1] - cur.p[1]) - (cur.p[1] - prev.p[1]) * (next.p[0] - cur.p[0])) < 1e-9
          && (cur.p[0] - prev.p[0]) * (next.p[0] - cur.p[0]) + (cur.p[1] - prev.p[1]) * (next.p[1] - cur.p[1]) > 0;
        if (!straight) emit(cur.li, cur.p);
      }
    }
  }
  // Two legs of a net may put a via in the same place
  const unique = vias.filter((v, i) => vias.findIndex(o => o.net === v.net && Math.hypot(o.at[0] - v.at[0], o.at[1] - v.at[1]) < 0.01) === i);
  options.onProgress?.({ pass, conflicts: 0, done: total, total });
  return {
    tracks: options.keep ? [...design.tracks, ...tracks] : tracks,
    vias: options.keep ? [...design.vias, ...unique] : unique,
    failed: routes.filter(r => r.failed).map(r => r.net),
    passes: pass,
  };
}
