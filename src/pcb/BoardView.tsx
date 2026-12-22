// 2D view of the board (SVG): pan, zoom, select, drag, connect pins and draw tracks.
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Design, Layer, PcbComponent, Pt, Track, Via } from './types.ts';
import { bodyBoxes, copperConflict, type Analysis, type CopperItem } from './analysis.ts';
import { boardGfx, boardOutline, boxOf, padHole, pointGap, roundMm, shapeOutline, toBoard, trackShape, viaShape, type BoardPad } from './geometry.ts';
import type { Pour } from './pour.ts';
import { footprintOf } from './library/index.ts';
import { netWidth, newId, pinName, type PinRef } from './netlist.ts';
import { silkscreen } from './silk.ts';
import { elbow } from './edit.ts';

export type Tool = 'select' | 'connect' | 'route';
export interface Selection { comps: string[]; track?: string; via?: string }
export interface Visibility { F: boolean; B: boolean; silk: boolean; pours: boolean; airwires: boolean }
export interface Focus { at: Pt; key: number } // "zoom here" request

export const COLORS = { F: '#d0463c', B: '#4a7fd4', pad: '#d9a441', silk: '#e8ecef', via: '#c9a45c', edge: '#d8c94a', air: '#e2e8f0' };

const path = (pts: Pt[], close = false) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${roundMm(x)} ${roundMm(y)}`).join('') + (close ? 'Z' : '');

interface Props {
  design: Design;
  analysis: Analysis;
  tool: Tool;
  layer: Layer;
  onLayer: (l: Layer) => void;
  visible: Visibility;
  selection: Selection;
  onSelect: (s: Selection) => void;
  highlight: string | null; // net to emphasise
  focus: Focus | null;
  grid: number;
  onMove: (ids: string[], dx: number, dy: number) => void;
  onConnect: (a: PinRef, b: PinRef) => void;
  onRoute: (tracks: Track[], vias: Via[]) => void;
  onStatus: (text: string) => void;
  active: boolean; // keyboard shortcuts on
}

// Copper of one side, as few SVG elements as possible.
const Copper = memo(function Copper({ design, pads, pours, layer, highlight, showPours, dim }: { design: Design; pads: BoardPad[]; pours: Pour[]; layer: Layer; highlight: string | null; showPours: boolean; dim: boolean }) {
  const color = COLORS[layer];
  const pour = useMemo(() => pours.filter(p => p.layer === layer).flatMap(p => p.islands.flatMap(i => [path(i.outer, true), ...i.holes.map(h => path(h, true))])).join(''), [pours, layer]);
  const faded = (net: string) => (highlight && net !== highlight ? 0.25 : 1);
  return (
    <g opacity={dim ? 0.45 : 1}>
      {showPours && pour && <path d={pour} fill={color} fillRule="evenodd" opacity={0.28} />}
      <g strokeLinecap="round">
        {design.tracks.map(t => t.layer === layer && (
          <line key={t.id} x1={t.a[0]} y1={t.a[1]} x2={t.b[0]} y2={t.b[1]} stroke={highlight === t.net ? '#ffe08a' : color} strokeWidth={t.w} opacity={faded(t.net)} />
        ))}
      </g>
      {pads.map(p => p.def.type === 'smd' && p.cu.includes(layer) && (
        <path key={p.comp.id + p.index} d={path(shapeOutline(p.shape, 4), true)} fill={highlight && p.net === highlight ? '#ffe08a' : color} opacity={faded(p.net)} />
      ))}
    </g>
  );
});

const Holes = memo(function Holes({ design, pads, highlight }: { design: Design; pads: BoardPad[]; highlight: string | null }) {
  return (
    <g>
      {pads.map(p => {
        const hole = padHole(p);
        if (!hole) return null;
        return (
          <g key={p.comp.id + p.index} opacity={highlight && p.net !== highlight ? 0.35 : 1}>
            {p.def.type === 'tht' && <path d={path(shapeOutline(p.shape, 6), true)} fill={highlight && p.net === highlight ? '#ffe08a' : COLORS.pad} />}
            <path d={path(shapeOutline(hole, 6), true)} fill="#0b1014" stroke={p.def.type === 'npth' ? '#94a3b8' : 'none'} strokeWidth={0.08} />
          </g>
        );
      })}
      {design.vias.map(v => (
        <g key={v.id} opacity={highlight && v.net !== highlight ? 0.35 : 1}>
          <circle cx={v.at[0]} cy={v.at[1]} r={v.dia / 2} fill={highlight === v.net ? '#ffe08a' : COLORS.via} />
          <circle cx={v.at[0]} cy={v.at[1]} r={v.drill / 2} fill="#0b1014" />
        </g>
      ))}
    </g>
  );
});

const Silk = memo(function Silk({ design, pads, side }: { design: Design; pads: BoardPad[]; side: Layer }) {
  const lines = useMemo(() => silkscreen(design, side, pads), [design.components, design.customFootprints, design.board, side, pads]);
  return (
    <g fill="none" stroke={side === 'F' ? COLORS.silk : '#a78bfa'} strokeLinecap="round" strokeLinejoin="round" opacity={0.85}>
      {lines.map((l, i) => <path key={i} d={path(l.pts, l.fill)} strokeWidth={l.w} fill={l.fill ? 'currentColor' : 'none'} />)}
    </g>
  );
});

const bodyCorners = (d: Design, c: PcbComponent): Pt[][] =>
  bodyBoxes(d, c).map(b => ([[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]] as Pt[]).map(p => toBoard(c, p)));

interface Route { net: string; layer: Layer; from: Pt; tracks: Track[]; vias: Via[]; flip: boolean }

export default function BoardView(props: Props) {
  const { design, analysis, tool, layer, visible, selection, highlight, grid } = props;
  const svg = useRef<SVGSVGElement>(null);
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [cam, setCam] = useState<{ k: number; x: number; y: number } | null>(null); // px per mm, offset px
  const [drag, setDrag] = useState<{ ids: string[]; from: Pt; dx: number; dy: number } | null>(null);
  const [band, setBand] = useState<{ a: Pt; b: Pt } | null>(null);
  const [link, setLink] = useState<{ pad: BoardPad; to: Pt } | null>(null);
  const [route, setRoute] = useState<Route | null>(null);
  const [cursor, setCursor] = useState<Pt>([0, 0]);
  const pan = useRef<{ x: number; y: number; cx: number; cy: number } | null>(null);

  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const ro = new ResizeObserver(() => { if (el.clientWidth) setSize({ w: el.clientWidth, h: el.clientHeight }); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitBox = (x0: number, y0: number, x1: number, y1: number) => {
    const k = Math.min(size.w / (x1 - x0 + 12), size.h / (y1 - y0 + 12));
    return { k, x: (size.w - (x0 + x1) * k) / 2, y: (size.h - (y0 + y1) * k) / 2 };
  };
  const fit = useMemo(() => fitBox(0, 0, design.board.w, design.board.h), [size, design.board.w, design.board.h]);
  const fitAll = () => { // the board and the parts still waiting beside it
    const pts = design.components.flatMap(c => bodyCorners(design, c)).flat();
    const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
    setCam(fitBox(Math.min(0, ...xs), Math.min(0, ...ys), Math.max(design.board.w, ...xs), Math.max(design.board.h, ...ys)));
  };
  const view = cam ?? fit;
  useEffect(() => { setCam(null); }, [design.board.w, design.board.h]);
  // New parts appear beside the board: bring them into view if they are not.
  const known = useRef(new Set<string>());
  useEffect(() => {
    const hidden = design.components.some(c => {
      if (known.current.has(c.id)) return false;
      const x = c.x * view.k + view.x, y = c.y * view.k + view.y;
      return x < 0 || y < 0 || x > size.w || y > size.h;
    });
    known.current = new Set(design.components.map(c => c.id));
    if (hidden) fitAll();
  }, [design.components.length]);
  useEffect(() => {
    if (!props.focus) return;
    const k = Math.max(view.k, 26);
    setCam({ k, x: size.w / 2 - props.focus.at[0] * k, y: size.h / 2 - props.focus.at[1] * k });
  }, [props.focus?.key]);

  const toMm = useCallback((e: { clientX: number; clientY: number }): Pt => {
    const r = svg.current!.getBoundingClientRect();
    return [(e.clientX - r.left - view.x) / view.k, (e.clientY - r.top - view.y) / view.k];
  }, [view]);

  // React attaches wheel listeners as passive, which cannot stop the page zoom.
  useEffect(() => {
    const el = svg.current!;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left, py = e.clientY - r.top;
      const k = Math.min(200, Math.max(1.5, view.k * Math.exp(-e.deltaY * 0.0015)));
      setCam({ k, x: px - ((px - view.x) / view.k) * k, y: py - ((py - view.y) / view.k) * k });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [view]);

  const tol = 5 / view.k;
  const padAt = (p: Pt, l?: Layer): BoardPad | undefined => {
    const hits = analysis.pads.filter(q => q.def.num && q.cu.length && (!l || q.cu.includes(l)) && pointGap(p, q.shape) <= tol * 0.4);
    return hits.sort((a, b) => Number(b.cu.includes(layer)) - Number(a.cu.includes(layer)) || pointGap(p, a.shape) - pointGap(p, b.shape))[0];
  };
  const copperAt = (p: Pt, l: Layer): CopperItem | undefined =>
    analysis.items.filter(i => i.kind !== 'pad' && i.layers.includes(l) && pointGap(p, i.shape) <= tol * 0.5).sort((a, b) => Number(b.kind === 'via') - Number(a.kind === 'via'))[0];
  const compAt = (p: Pt): PcbComponent | undefined => {
    const inside = design.components.filter(c => bodyCorners(design, c).some(poly => pointGap(p, { core: poly, r: 0 }) <= 0));
    const area = (c: PcbComponent) => bodyCorners(design, c).reduce((s, q) => { const b = boxOf(q); return s + (b.x1 - b.x0) * (b.y1 - b.y0); }, 0);
    return inside.sort((a, b) => area(a) - area(b))[0];
  };

  const snap = (v: number) => Math.round(v / grid) * grid;

  // --- drawing tracks -----------------------------------------------------------------------
  const targetOf = (p: Pt, r: Route): Pt => {
    const pad = padAt(p, r.layer);
    if (pad && pad.net === r.net) return pad.center;
    const via = analysis.items.find(i => i.kind === 'via' && i.net === r.net && pointGap(p, i.shape) <= tol * 0.5);
    if (via) return via.via!.at;
    return [roundMm(Math.round(p[0] / 0.1) * 0.1), roundMm(Math.round(p[1] / 0.1) * 0.1)];
  };
  const legs = (r: Route, to: Pt): Track[] => {
    const pts = elbow(r.from, to, r.flip);
    const w = netWidth(design, r.net);
    return pts.slice(1).map((b, i) => ({ id: newId('t'), layer: r.layer, a: pts[i].map(roundMm) as Pt, b: b.map(roundMm) as Pt, w, net: r.net }));
  };
  const conflictOf = (tracks: Track[]) => {
    for (const t of tracks) { const c = copperConflict(design, analysis.items, analysis.pads, trackShape(t), [t.layer], t.net); if (c) return c; }
    return null;
  };
  // A wide power track may not fit between fine pads: fall back to the signal width there.
  const fitLegs = (r: Route, to: Pt) => {
    const wide = legs(r, to);
    const problem = conflictOf(wide);
    if (!problem || !wide.length || wide[0].w <= design.rules.trackWidth) return { tracks: wide, problem };
    const thin = wide.map(t => ({ ...t, w: design.rules.trackWidth }));
    const still = conflictOf(thin);
    return still ? { tracks: wide, problem } : { tracks: thin, problem: null };
  };
  const finishRoute = (r: Route | null) => {
    if (r && (r.tracks.length || r.vias.length)) props.onRoute(r.tracks, r.vias);
    setRoute(null);
  };
  const preview = route ? fitLegs(route, targetOf(cursor, route)) : null;

  const addVia = () => {
    if (!route || !preview) return;
    const at = targetOf(cursor, route);
    const via: Via = { id: newId('v'), at, dia: design.rules.viaDia, drill: design.rules.viaDrill, net: route.net };
    const problem = preview.problem ?? copperConflict(design, analysis.items, analysis.pads, viaShape(via), ['F', 'B'], route.net)
      ?? (analysis.pads.some(p => p.def.type === 'smd' && pointGap(at, p.shape) < via.dia / 2) ? 'A via inside a pad would drain its solder' : null);
    if (problem) { props.onStatus(`Cannot put a via here: ${problem}`); return; }
    const next: Layer = route.layer === 'F' ? 'B' : 'F';
    setRoute({ ...route, layer: next, from: at, tracks: [...route.tracks, ...preview.tracks], vias: [...route.vias, via] });
    props.onLayer(next);
  };

  useEffect(() => { setRoute(null); setLink(null); setBand(null); setDrag(null); }, [tool]);
  useEffect(() => {
    if (!props.active) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return;
      if (e.key === 'Escape') { if (route) finishRoute(route); setLink(null); setBand(null); setDrag(null); }
      else if (route && e.key.toLowerCase() === 'v') { e.preventDefault(); addVia(); }
      else if (route && e.key === '/') setRoute({ ...route, flip: !route.flip });
      else if (route && e.key === 'Backspace') {
        e.preventDefault(); e.stopPropagation();
        const last = route.tracks[route.tracks.length - 1];
        const via = route.vias[route.vias.length - 1];
        if (!last) { setRoute(null); return; }
        const undoVia = via && via.at[0] === route.from[0] && via.at[1] === route.from[1];
        setRoute({ ...route, from: last.a, layer: last.layer, tracks: route.tracks.slice(0, -1), vias: undoVia ? route.vias.slice(0, -1) : route.vias });
        props.onLayer(last.layer);
      } else if (e.key === 'f' && !selection.comps.length) fitAll();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  // --- pointer --------------------------------------------------------------------------------
  const down = (e: React.PointerEvent) => {
    svg.current!.setPointerCapture(e.pointerId);
    (document.activeElement as HTMLElement | null)?.blur?.();
    const p = toMm(e);
    if (e.button !== 0) { pan.current = { x: e.clientX, y: e.clientY, cx: view.x, cy: view.y }; return; }
    if (tool === 'connect') {
      const pad = padAt(p);
      if (!pad) { setLink(null); props.onStatus('Click a pad to start a connection'); return; }
      if (link) {
        if (link.pad.comp.id !== pad.comp.id || link.pad.def.num !== pad.def.num) props.onConnect({ comp: link.pad.comp.id, pad: link.pad.def.num }, { comp: pad.comp.id, pad: pad.def.num });
        setLink(null);
      } else setLink({ pad, to: p });
      return;
    }
    if (tool === 'route') {
      if (!route) {
        const pad = padAt(p), item = pad ? undefined : copperAt(p, layer);
        const net = pad?.net ?? item?.net;
        if (!pad && !item) { props.onStatus('Start a track from a pad, a track or a via'); return; }
        if (!net) { props.onStatus(`${pad!.comp.ref} pin ${pad!.def.num} is on no net: use Connect first, or type a net name in its pin table`); return; }
        const on = pad && !pad.cu.includes(layer) ? pad.cu[0] : layer;
        if (on !== layer) props.onLayer(on);
        const from: Pt = pad ? pad.center : item!.via ? item!.via.at : [roundMm(snap(p[0])), roundMm(snap(p[1]))];
        setRoute({ net, layer: on, from, tracks: [], vias: [], flip: false });
        props.onStatus(`Drawing ${net}: click to add corners, V for a via, / to flip the bend, Esc to stop`);
        return;
      }
      const to = targetOf(p, route);
      const { tracks, problem } = fitLegs(route, to);
      if (problem) { props.onStatus(problem); return; }
      const done = { ...route, from: to, tracks: [...route.tracks, ...tracks] };
      const pad = padAt(p, route.layer), reached = (pad && pad.net === route.net) || copperAt(p, route.layer)?.net === route.net;
      if (reached && tracks.length) finishRoute(done); else setRoute(done);
      return;
    }
    // select
    const pad = padAt(p);
    const item = pad ? undefined : (visible[layer] ? copperAt(p, layer) : undefined) ?? (visible[layer === 'F' ? 'B' : 'F'] ? copperAt(p, layer === 'F' ? 'B' : 'F') : undefined);
    const comp = pad?.comp ?? compAt(p);
    if (comp && !(item && pointGap(p, item.shape) <= 0)) {
      const already = selection.comps.includes(comp.id);
      const comps = e.shiftKey ? (already ? selection.comps.filter(i => i !== comp.id) : [...selection.comps, comp.id]) : already ? selection.comps : [comp.id];
      props.onSelect({ comps });
      const ids = comps.filter(id => !design.components.find(c => c.id === id)?.locked);
      if (ids.length && comps.includes(comp.id)) setDrag({ ids, from: p, dx: 0, dy: 0 });
      else if (comp.locked) props.onStatus(`${comp.ref} is locked: unlock it in its properties to move it`);
      return;
    }
    if (item) { props.onSelect({ comps: [], track: item.track?.id, via: item.via?.id }); return; }
    if (!e.shiftKey) props.onSelect({ comps: [] });
    setBand({ a: p, b: p });
  };
  const move = (e: React.PointerEvent) => {
    if (pan.current) { setCam({ k: view.k, x: pan.current.cx + e.clientX - pan.current.x, y: pan.current.cy + e.clientY - pan.current.y }); return; }
    const p = toMm(e);
    setCursor(p);
    if (drag) {
      const lead = design.components.find(c => c.id === drag.ids[0])!;
      setDrag({ ...drag, dx: snap(lead.x + p[0] - drag.from[0]) - lead.x, dy: snap(lead.y + p[1] - drag.from[1]) - lead.y });
    } else if (band) setBand({ ...band, b: p });
    else if (link) setLink({ ...link, to: p });
    if (!drag && !route) {
      const pad = padAt(p);
      props.onStatus(pad ? `${pad.comp.ref} ${pad.comp.value} · pin ${pad.def.num} ${pinName(pad.comp, pad.def.num)} · ${pad.net ? `net ${pad.net}` : 'not connected'}` : `${p[0].toFixed(1)}, ${p[1].toFixed(1)} mm`);
    } else if (preview?.problem) props.onStatus(preview.problem);
  };
  const up = () => {
    pan.current = null;
    if (drag) {
      if (Math.abs(drag.dx) > 1e-6 || Math.abs(drag.dy) > 1e-6) props.onMove(drag.ids, drag.dx, drag.dy);
      setDrag(null);
    }
    if (band) {
      const b = boxOf([band.a, band.b]);
      if (b.x1 - b.x0 > 1 || b.y1 - b.y0 > 1) props.onSelect({ comps: design.components.filter(c => c.x > b.x0 && c.x < b.x1 && c.y > b.y0 && c.y < b.y1).map(c => c.id) });
      setBand(null);
    }
  };

  // While dragging, the moved parts are drawn on top and their airwires follow.
  const moving = useMemo(() => new Set(drag?.ids ?? []), [drag?.ids]);
  const shown = useMemo(() => (moving.size ? { still: analysis.pads.filter(p => !moving.has(p.comp.id)), moved: analysis.pads.filter(p => moving.has(p.comp.id)) } : { still: analysis.pads, moved: [] }), [analysis.pads, moving]);
  const stillDesign = useMemo(() => (moving.size ? { ...design, components: design.components.filter(c => !moving.has(c.id)) } : design), [design, moving]);
  const movedDesign = useMemo(() => ({ ...design, tracks: [], vias: [], components: design.components.filter(c => moving.has(c.id)) }), [design, moving]);
  const shift = (p: BoardPad): Pt => (drag && moving.has(p.comp.id) ? [p.center[0] + drag.dx, p.center[1] + drag.dy] : p.center);

  const outline = useMemo(() => path(boardOutline(design.board), true), [design.board]);
  const order: Layer[] = layer === 'F' ? ['B', 'F'] : ['F', 'B'];
  const px = 1 / view.k;
  const selected = design.components.filter(c => selection.comps.includes(c.id));
  const track = design.tracks.find(t => t.id === selection.track), via = design.vias.find(v => v.id === selection.via);

  return (
    <svg
      ref={svg} className="pcb-canvas" data-tool={tool}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
      onContextMenu={e => { e.preventDefault(); if (route) finishRoute(route); }}
      onDoubleClick={() => { if (route) finishRoute(route); }}
    >
      <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
        <path d={outline} fill="#13231c" />
        <Grid board={design.board} step={view.k > 14 ? 1 : 5} px={px} />
        {order.map(l => visible[l] && <Copper key={l} design={design} pads={shown.still} pours={analysis.pours} layer={l} highlight={highlight} showPours={visible.pours && !drag} dim={l !== layer} />)}
        <Holes design={design} pads={shown.still} highlight={highlight} />
        {visible.silk && order.map(l => visible[l] && <Silk key={l} design={stillDesign} pads={shown.still} side={l} />)}
        {analysis.keepouts.map(({ comp, keepout }, i) => !moving.has(comp.id) && <path key={i} d={path(keepout.pts, true)} fill="none" stroke="#f59e0b" strokeWidth={px} strokeDasharray={`${6 * px} ${4 * px}`} opacity={0.5} clipPath="url(#pcb-outline)" />)}
        <clipPath id="pcb-outline"><path d={outline} /></clipPath>
        <path d={outline} fill="none" stroke={COLORS.edge} strokeWidth={0.15} />

        {drag && (
          <g transform={`translate(${drag.dx} ${drag.dy})`}>
            {(['B', 'F'] as Layer[]).map(l => <Copper key={l} design={movedDesign} pads={shown.moved} pours={[]} layer={l} highlight={null} showPours={false} dim={false} />)}
            <Holes design={movedDesign} pads={shown.moved} highlight={null} />
            {movedDesign.components.map(c => boardGfx(c, footprintOf(design, c.footprint), 'silk').map((g, i) => <path key={c.id + i} d={path(g.pts)} fill="none" stroke={COLORS.silk} strokeWidth={g.w} />))}
          </g>
        )}

        {visible.airwires && (
          <g stroke={COLORS.air} strokeWidth={px * 1.1} opacity={0.65}>
            {analysis.airwires.map((w, i) => { const a = shift(w.pads[0]), b = shift(w.pads[1]); return <line key={i} x1={a[0]} y1={a[1]} x2={b[0]} y2={b[1]} stroke={highlight === w.net ? '#ffe08a' : undefined} />; })}
          </g>
        )}

        {selected.map(c => bodyCorners(design, c).map((poly, i) => (
          <path key={c.id + i} d={path(poly, true)} fill="rgba(0,181,188,0.12)" stroke="#00d5dd" strokeWidth={1.5 * px} transform={drag && moving.has(c.id) ? `translate(${drag.dx} ${drag.dy})` : undefined} />
        )))}
        {track && <line x1={track.a[0]} y1={track.a[1]} x2={track.b[0]} y2={track.b[1]} stroke="#fff" strokeWidth={track.w} strokeLinecap="round" />}
        {via && <circle cx={via.at[0]} cy={via.at[1]} r={via.dia / 2} fill="none" stroke="#fff" strokeWidth={0.12} />}

        {analysis.violations.map((v, i) => v.at && v.rule !== 'Not routed' && v.level === 'error' && <circle key={i} cx={v.at[0]} cy={v.at[1]} r={Math.max(0.6, 7 * px)} fill="none" stroke="#ff3b6b" strokeWidth={2 * px} />)}

        {route && (
          <g strokeLinecap="round">
            {route.tracks.map(t => <line key={t.id} x1={t.a[0]} y1={t.a[1]} x2={t.b[0]} y2={t.b[1]} stroke={COLORS[t.layer]} strokeWidth={t.w} />)}
            {preview!.tracks.map((t, i) => <line key={i} x1={t.a[0]} y1={t.a[1]} x2={t.b[0]} y2={t.b[1]} stroke={preview!.problem ? '#ff3b6b' : '#fff'} strokeWidth={t.w} opacity={0.75} />)}
            {route.vias.map(v => <circle key={v.id} cx={v.at[0]} cy={v.at[1]} r={v.dia / 2} fill={COLORS.via} />)}
          </g>
        )}
        {link && <line x1={link.pad.center[0]} y1={link.pad.center[1]} x2={link.to[0]} y2={link.to[1]} stroke="#22d3ee" strokeWidth={2 * px} />}
        {band && (() => { const b = boxOf([band.a, band.b]); return <rect x={b.x0} y={b.y0} width={b.x1 - b.x0} height={b.y1 - b.y0} fill="rgba(0,181,188,0.1)" stroke="#00d5dd" strokeWidth={px} />; })()}
      </g>
    </svg>
  );
}

const Grid = memo(function Grid({ board, step, px }: { board: Design['board']; step: number; px: number }) {
  return (
    <>
      <pattern id="pcb-grid" width={step} height={step} patternUnits="userSpaceOnUse"><circle cx={0} cy={0} r={px * 0.9} fill="#3d5a4c" /><circle cx={step} cy={0} r={px * 0.9} fill="#3d5a4c" /><circle cx={0} cy={step} r={px * 0.9} fill="#3d5a4c" /><circle cx={step} cy={step} r={px * 0.9} fill="#3d5a4c" /></pattern>
      <rect width={board.w} height={board.h} fill="url(#pcb-grid)" />
    </>
  );
});
