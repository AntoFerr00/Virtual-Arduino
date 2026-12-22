// Manufacturing files: Gerber X2 (RS-274X) for the copper, mask, paste, silkscreen and outline,
// and Excellon for the drills. Coordinates in mm with the origin at the bottom-left corner.
import type { Design, Layer, Pt } from './types.ts';
import { analyze, type Analysis } from './analysis.ts';
import { boardOutline, padShape, rotate, shapeOutline, type BoardPad } from './geometry.ts';
import { silkscreen } from './silk.ts';

const MASK_EXPANSION = 0.05; // solder mask opening around the pads, each side

class Gerber {
  private apertures = new Map<string, number>();
  private macros: string[] = [];
  private body: string[] = [];
  private current = 0;
  private region = false;
  private readonly height: number;
  private readonly fileFunction: string;
  constructor(height: number, fileFunction: string) { this.height = height; this.fileFunction = fileFunction; }

  private xy([x, y]: Pt): string {
    return `X${Math.round(x * 1e6)}Y${Math.round((this.height - y) * 1e6)}`;
  }
  private use(definition: string) {
    let code = this.apertures.get(definition);
    if (!code) { code = 10 + this.apertures.size; this.apertures.set(definition, code); }
    if (this.current !== code) { this.body.push(`D${code}*`); this.current = code; }
  }
  private f(v: number): string { return String(Math.round(v * 1e6) / 1e6); }

  flash(pad: BoardPad, grow = 0) {
    const { shape, w, h } = pad.def;
    const W = w + 2 * grow, H = h + 2 * grow;
    const turn = ((pad.rot % 180) + 180) % 180;
    const square = Math.abs(turn) < 1e-6 || Math.abs(turn - 180) < 1e-6 ? 0 : Math.abs(turn - 90) < 1e-6 ? 1 : 2;
    if (shape === 'circle' || (shape === 'oval' && w === h)) this.use(`C,${this.f(W)}`);
    else if (square < 2 && shape === 'rect' && !grow) this.use(`R,${this.f(square ? H : W)}X${this.f(square ? W : H)}`);
    else if (square < 2 && shape === 'oval') this.use(`O,${this.f(square ? H : W)}X${this.f(square ? W : H)}`);
    else {
      // Any other shape: a polygon macro, already rotated (y up in Gerber)
      const pts = shapeOutline(padShape(pad.def, [0, 0], pad.rot, grow), 6).map(([x, y]) => `${this.f(x)},${this.f(-y)}`);
      const outline = `4,1,${pts.length},${[...pts, pts[0]].join(',')},0`;
      let i = this.macros.indexOf(outline);
      if (i < 0) i = this.macros.push(outline) - 1;
      this.use(`P${i}`);
    }
    this.body.push(`${this.xy(pad.center)}D03*`);
  }
  disk(at: Pt, dia: number) { this.use(`C,${this.f(dia)}`); this.body.push(`${this.xy(at)}D03*`); }
  line(pts: Pt[], w: number) {
    this.use(`C,${this.f(w)}`);
    this.body.push(`${this.xy(pts[0])}D02*`);
    if (pts.length === 1) this.body.push(`${this.xy(pts[0])}D01*`);
    for (const p of pts.slice(1)) this.body.push(`${this.xy(p)}D01*`);
  }
  polygon(pts: Pt[], dark = true) {
    if (dark !== !this.region) { this.body.push(dark ? '%LPD*%' : '%LPC*%'); this.region = !dark; }
    this.body.push('G36*', `${this.xy(pts[0])}D02*`, ...pts.slice(1).map(p => `${this.xy(p)}D01*`), `${this.xy(pts[0])}D01*`, 'G37*');
  }
  dark() { if (this.region) { this.body.push('%LPD*%'); this.region = false; } }

  toString(): string {
    return [
      '%TF.GenerationSoftware,Virtual Arduino,PCB designer,1.0*%', `%TF.FileFunction,${this.fileFunction}*%`, '%TF.FilePolarity,Positive*%',
      '%FSLAX46Y46*%', '%MOMM*%',
      ...this.macros.map((m, i) => `%AMP${i}*${m}*%`),
      ...[...this.apertures].map(([def, code]) => `%ADD${code}${def}*%`),
      'G01*', '%LPD*%', ...this.body, 'M02*', '',
    ].join('\n');
  }
}

function copper(d: Design, a: Analysis, layer: Layer): string {
  const g = new Gerber(d.board.h, layer === 'F' ? 'Copper,L1,Top' : 'Copper,L2,Bot');
  for (const pour of a.pours) {
    if (pour.layer !== layer) continue;
    // Outer contours first, then their holes; an island inside a hole comes after it, because the
    // islands are listed from the outside in.
    for (const island of pour.islands) {
      g.polygon(island.outer);
      island.holes.forEach(h => g.polygon(h, false));
    }
    g.dark();
  }
  for (const t of d.tracks) if (t.layer === layer) g.line([t.a, t.b], t.w);
  for (const v of d.vias) g.disk(v.at, v.dia);
  for (const p of a.pads) if (p.cu.includes(layer)) g.flash(p);
  return g.toString();
}

function mask(d: Design, a: Analysis, layer: Layer): string { // vias stay covered (tented)
  const g = new Gerber(d.board.h, `Soldermask,${layer === 'F' ? 'Top' : 'Bot'}`);
  for (const p of a.pads) if (p.mask.includes(layer)) g.flash(p, MASK_EXPANSION);
  return g.toString().replace('FilePolarity,Positive', 'FilePolarity,Negative');
}
function paste(d: Design, a: Analysis, layer: Layer): string {
  const g = new Gerber(d.board.h, `Paste,${layer === 'F' ? 'Top' : 'Bot'}`);
  for (const p of a.pads) if (p.paste.includes(layer) && !p.comp.dnp) g.flash(p);
  return g.toString();
}
function silk(d: Design, a: Analysis, layer: Layer): string {
  const g = new Gerber(d.board.h, `Legend,${layer === 'F' ? 'Top' : 'Bot'}`);
  for (const l of silkscreen(d, layer, a.pads)) { if (l.fill && l.pts.length > 3) g.polygon(l.pts.slice(0, -1)); g.line(l.pts, l.w); }
  return g.toString();
}
function edges(d: Design): string {
  const g = new Gerber(d.board.h, 'Profile,NP');
  const o = boardOutline(d.board, 0, 24);
  g.line([...o, o[0]], 0.1);
  return g.toString();
}

function drills(d: Design, a: Analysis, plated: boolean): string {
  const holes: { dia: number; from: Pt; to?: Pt }[] = [];
  for (const p of a.pads) {
    if (!p.def.drill || (p.def.type === 'tht') !== plated) continue;
    const [w, h] = p.def.drill;
    if (Math.abs(w - h) < 1e-6) { holes.push({ dia: w, from: p.at }); continue; }
    const half = Math.abs(w - h) / 2; // slot, along the longer side
    const v = rotate(w > h ? [half, 0] : [0, half], p.rot);
    holes.push({ dia: Math.min(w, h), from: [p.at[0] - v[0], p.at[1] - v[1]], to: [p.at[0] + v[0], p.at[1] + v[1]] });
  }
  if (plated) for (const v of d.vias) holes.push({ dia: v.drill, from: v.at });
  const tools = [...new Set(holes.map(h => h.dia.toFixed(3)))].sort((x, y) => Number(x) - Number(y));
  const xy = (p: Pt) => `X${p[0].toFixed(3)}Y${(d.board.h - p[1]).toFixed(3)}`;
  return [
    'M48', '; DRILL file {Virtual Arduino} format={-:-/ absolute / metric / decimal}', `; #@! TF.FileFunction,${plated ? 'Plated,1,2,PTH' : 'NonPlated,1,2,NPTH'}`,
    'FMAT,2', 'METRIC,TZ', ...tools.map((t, i) => `T${i + 1}C${t}`), '%', 'G90', 'G05',
    ...tools.flatMap((t, i) => [`T${i + 1}`, ...holes.filter(h => h.dia.toFixed(3) === t).map(h => (h.to ? `${xy(h.from)}G85${xy(h.to)}` : xy(h.from)))]),
    'M30', '',
  ].join('\n');
}

const slug = (name: string) => name.trim().replace(/[^\w-]+/g, '_').replace(/^_+|_+$/g, '') || 'board';

export function fabricationFiles(d: Design, a: Analysis = analyze(d)): Record<string, string> {
  const n = slug(d.name);
  const files: Record<string, string> = {
    [`${n}-F_Cu.gtl`]: copper(d, a, 'F'), [`${n}-B_Cu.gbl`]: copper(d, a, 'B'),
    [`${n}-F_Mask.gts`]: mask(d, a, 'F'), [`${n}-B_Mask.gbs`]: mask(d, a, 'B'),
    [`${n}-F_Silkscreen.gto`]: silk(d, a, 'F'), [`${n}-B_Silkscreen.gbo`]: silk(d, a, 'B'),
    [`${n}-F_Paste.gtp`]: paste(d, a, 'F'), [`${n}-B_Paste.gbp`]: paste(d, a, 'B'),
    [`${n}-Edge_Cuts.gm1`]: edges(d),
    [`${n}-PTH.drl`]: drills(d, a, true),
  };
  if (a.pads.some(p => p.def.type === 'npth')) files[`${n}-NPTH.drl`] = drills(d, a, false);
  return files;
}
export { slug };
