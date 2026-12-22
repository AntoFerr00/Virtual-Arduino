// Reads KiCad footprints (.kicad_mod, S-expressions). Used to build the bundled library and to
// import the user's own footprints (e.g. downloaded from a part's distributor page).
import type { Footprint, Gfx, Keepout, Layer, PadDef, PadShape, Pt } from './types.ts';

export type Sexp = string | Sexp[];

export function parseSexp(text: string): Sexp[] {
  const token = /"((?:[^"\\]|\\.)*)"|([()])|([^\s()"]+)/g;
  const stack: Sexp[][] = [[]];
  for (let m = token.exec(text); m; m = token.exec(text)) {
    if (m[2] === '(') stack.push([]);
    else if (m[2] === ')') {
      const done = stack.pop();
      if (!done || !stack.length) throw new Error('Unbalanced parentheses');
      stack[stack.length - 1].push(done);
    } else stack[stack.length - 1].push(m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[3]);
  }
  if (stack.length !== 1) throw new Error('Unbalanced parentheses');
  return stack[0];
}

const isList = (x: Sexp): x is Sexp[] => Array.isArray(x);
const child = (list: Sexp[], key: string): Sexp[] | undefined => list.find((x): x is Sexp[] => isList(x) && x[0] === key);
const children = (list: Sexp[], key: string): Sexp[][] => list.filter((x): x is Sexp[] => isList(x) && x[0] === key);
const num = (x: Sexp | undefined, fallback = 0): number => {
  const v = typeof x === 'string' ? parseFloat(x) : NaN;
  return Number.isFinite(v) ? v : fallback;
};
const round = (v: number) => Math.round(v * 1e4) / 1e4;
const point = (list: Sexp[] | undefined): Pt => [num(list?.[1]), num(list?.[2])];

// Which sides a KiCad layer list ("*.Cu", "F&B.Cu", "F.Mask"...) covers for one kind of layer.
function sides(layers: string[], kind: string): Layer[] {
  const out = new Set<Layer>();
  for (const l of layers) {
    if (!l.endsWith(`.${kind}`)) continue;
    const side = l.slice(0, -(kind.length + 1));
    if (side === '*' || side === 'F&B' || side === 'F') out.add('F');
    if (side === '*' || side === 'F&B' || side === 'B') out.add('B');
  }
  return [...out];
}

function parsePad(p: Sexp[]): PadDef | null {
  const kinds: Record<string, PadDef['type']> = { smd: 'smd', connect: 'smd', thru_hole: 'tht', np_thru_hole: 'npth' };
  const type = kinds[p[2] as string];
  if (!type) return null;
  const shapes: Record<string, PadShape> = { rect: 'rect', roundrect: 'roundrect', circle: 'circle', oval: 'oval' };
  const shape = shapes[p[3] as string];
  if (!shape) throw new Error(`Pad ${p[1] || '(unnumbered)'} has the shape "${p[3]}", which is not supported`);

  const at = child(p, 'at');
  const [w, h] = point(child(p, 'size'));
  const layers = (child(p, 'layers') ?? []).slice(1) as string[];
  const pad: PadDef = {
    num: p[1] as string, type, shape,
    x: round(num(at?.[1])), y: round(num(at?.[2])), rot: num(at?.[3]),
    w: round(w), h: round(shape === 'circle' ? w : h),
    cu: type === 'npth' ? [] : sides(layers, 'Cu'),
    mask: sides(layers, 'Mask'), paste: sides(layers, 'Paste'),
  };
  if (shape === 'roundrect') pad.rr = round(num(child(p, 'roundrect_rratio')?.[1], 0.25) * Math.min(w, h));
  const drill = child(p, 'drill');
  if (drill) {
    const plain = drill.slice(1).filter((x): x is string => typeof x === 'string');
    const oval = plain[0] === 'oval';
    const dw = num(plain[oval ? 1 : 0]);
    const dh = oval ? num(plain[2], dw) : dw;
    if (dw > 0) pad.drill = [round(dw), round(dh)];
    const offset = child(drill, 'offset');
    if (offset) pad.off = [round(num(offset[1])), round(num(offset[2]))];
  }
  if (type !== 'smd' && !pad.drill) throw new Error(`Pad ${pad.num} is through-hole but has no drill`);
  return pad;
}

// Arc through three points, flattened.
function arcPoints(s: Pt, m: Pt, e: Pt): Pt[] {
  const d = 2 * (s[0] * (m[1] - e[1]) + m[0] * (e[1] - s[1]) + e[0] * (s[1] - m[1]));
  if (Math.abs(d) < 1e-9) return [s, e];
  const q = (p: Pt) => p[0] * p[0] + p[1] * p[1];
  const cx = (q(s) * (m[1] - e[1]) + q(m) * (e[1] - s[1]) + q(e) * (s[1] - m[1])) / d;
  const cy = (q(s) * (e[0] - m[0]) + q(m) * (s[0] - e[0]) + q(e) * (m[0] - s[0])) / d;
  const r = Math.hypot(s[0] - cx, s[1] - cy);
  const angle = (p: Pt) => Math.atan2(p[1] - cy, p[0] - cx);
  const a0 = angle(s);
  const turn = (a: number) => ((a - a0) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI);
  let sweep = turn(angle(e));
  if (turn(angle(m)) > sweep) sweep -= 2 * Math.PI; // the middle point is on the other way round
  const n = Math.max(2, Math.ceil(Math.abs(sweep) / (Math.PI / 12)));
  return Array.from({ length: n + 1 }, (_, i): Pt => {
    const a = a0 + (sweep * i) / n;
    return [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  });
}

const GFX_LAYERS: Record<string, Gfx['on']> = { 'F.SilkS': 'silk', 'F.Silkscreen': 'silk', 'F.Fab': 'fab', 'F.CrtYd': 'court', 'F.Courtyard': 'court' };

function parseGfx(g: Sexp[]): Gfx | null {
  const on = GFX_LAYERS[(child(g, 'layer')?.[1] as string) ?? ''];
  if (!on) return null;
  const stroke = child(g, 'stroke');
  const w = num((stroke ? child(stroke, 'width') : child(g, 'width'))?.[1], 0.12);
  const fillNode = child(g, 'fill');
  const fillValue = fillNode ? (isList(fillNode[1]) ? (fillNode[1] as Sexp[])[1] : fillNode[1]) : 'no';
  const fill = fillValue === 'solid' || fillValue === 'yes';
  const start = point(child(g, 'start')), end = point(child(g, 'end'));
  let pts: Pt[];
  switch (g[0]) {
    case 'fp_line': pts = [start, end]; break;
    case 'fp_rect': pts = [start, [end[0], start[1]], end, [start[0], end[1]], start]; break;
    case 'fp_circle': {
      const c = point(child(g, 'center'));
      const r = Math.hypot(end[0] - c[0], end[1] - c[1]);
      pts = Array.from({ length: 33 }, (_, i): Pt => [c[0] + r * Math.cos((i * Math.PI) / 16), c[1] + r * Math.sin((i * Math.PI) / 16)]);
      break;
    }
    case 'fp_arc': {
      const mid = child(g, 'mid');
      if (!mid) return null; // pre-2021 syntax (centre + angle)
      pts = arcPoints(start, point(mid), end);
      break;
    }
    case 'fp_poly': {
      pts = children(child(g, 'pts') ?? [], 'xy').map(point);
      if (pts.length) pts.push(pts[0]);
      break;
    }
    default: return null;
  }
  if (pts.length < 2) return null;
  const out: Gfx = { on, pts: pts.map(([x, y]): Pt => [round(x), round(y)]), w: round(w) };
  if (fill) out.fill = true;
  return out;
}

function parseKeepout(z: Sexp[]): Keepout | null {
  const k = child(z, 'keepout');
  if (!k) return null;
  const denied = (what: string) => child(k, what)?.[1] === 'not_allowed';
  const layers = [...(child(z, 'layers') ?? []).slice(1), ...(child(z, 'layer') ?? []).slice(1)] as string[];
  const pts = children(child(child(z, 'polygon') ?? [], 'pts') ?? [], 'xy').map(point);
  const on = sides(layers, 'Cu');
  if (!on.length || pts.length < 3) return null;
  return { layers: on, pts, tracks: denied('tracks'), vias: denied('vias'), pour: denied('copperpour') };
}

export function parseKicadFootprint(text: string): Footprint {
  const root = parseSexp(text)[0];
  if (!isList(root) || (root[0] !== 'footprint' && root[0] !== 'module')) throw new Error('This is not a KiCad footprint (.kicad_mod) file');
  const pads = children(root, 'pad').map(parsePad).filter((p): p is PadDef => p !== null);
  if (!pads.length) throw new Error('The footprint has no pads');
  const gfx = root.filter(isList).map(parseGfx).filter((g): g is Gfx => g !== null);
  const keepouts = children(root, 'zone').map(parseKeepout).filter((k): k is Keepout => k !== null);
  const fp: Footprint = { name: String(root[1]).replace(/^.*:/, ''), pads, gfx };
  const descr = child(root, 'descr')?.[1];
  if (typeof descr === 'string') fp.descr = descr;
  if (keepouts.length) fp.keepouts = keepouts;
  return fp;
}
