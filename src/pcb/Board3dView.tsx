// 3D preview of the finished board: faces painted from the real copper, mask and silkscreen data,
// and simple bodies with the right footprint and height for the parts.
import { useEffect, useMemo } from 'react';
import { Canvas, useThree } from '@react-three/fiber';
import { Environment, Lightformer, OrbitControls } from '@react-three/drei';
import * as THREE from 'three';
import type { Design, Layer, PcbComponent, Pt } from './types.ts';
import type { Analysis } from './analysis.ts';
import { boardOutline, footprintBox, padHole, shapeOutline, toBoard } from './geometry.ts';
import { footprintOf, partOf } from './library/index.ts';
import { isMechanical, silkscreen } from './silk.ts';
import { Glow } from '../UnoQBoard';
import type { CompResult } from '../circuit/simulator';

const THICKNESS = 1.6;
const MASK = '#0d5136', MASK_COPPER = '#187a52', GOLD = '#d8b04c', DARK = '#0a0f0d';

function paintFace(d: Design, a: Analysis, side: Layer): THREE.CanvasTexture {
  const k = Math.min(24, 3000 / Math.max(d.board.w, d.board.h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(d.board.w * k); canvas.height = Math.round(d.board.h * k);
  const g = canvas.getContext('2d')!;
  g.scale(k, k);
  const poly = (pts: Pt[]) => { pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); };
  g.fillStyle = MASK; g.fillRect(0, 0, d.board.w, d.board.h);
  g.fillStyle = g.strokeStyle = MASK_COPPER;
  for (const p of a.pours) if (p.layer === side) for (const i of p.islands) { g.beginPath(); poly(i.outer); i.holes.forEach(poly); g.fill('evenodd'); }
  g.lineCap = g.lineJoin = 'round';
  for (const t of d.tracks) if (t.layer === side) { g.lineWidth = t.w; g.beginPath(); g.moveTo(...t.a); g.lineTo(...t.b); g.stroke(); }
  for (const v of d.vias) { g.beginPath(); g.arc(v.at[0], v.at[1], v.dia / 2, 0, 7); g.fill(); }
  g.fillStyle = GOLD;
  for (const p of a.pads) if (p.cu.includes(side) && p.mask.includes(side)) { g.beginPath(); poly(shapeOutline(p.shape, 6)); g.fill(); }
  g.strokeStyle = g.fillStyle = '#eef2f0';
  for (const l of silkscreen(d, side, a.pads)) { g.lineWidth = l.w; g.beginPath(); l.pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); if (l.fill) g.fill(); g.stroke(); }
  g.fillStyle = DARK;
  for (const p of a.pads) { const h = padHole(p); if (h) { g.beginPath(); poly(shapeOutline(h, 6)); g.fill(); } }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export function Board({ design, analysis }: { design: Design; analysis: Analysis }) {
  const { w, h } = design.board;
  const shape = useMemo(() => new THREE.Shape(boardOutline(design.board).map(([x, y]) => new THREE.Vector2(x, -y))), [design.board]);
  const body = useMemo(() => new THREE.ExtrudeGeometry(shape, { depth: THICKNESS, bevelEnabled: false }), [shape]);
  const face = useMemo(() => {
    const geo = new THREE.ShapeGeometry(shape);
    const p = geo.attributes.position, uv = geo.attributes.uv;
    for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / w, 1 + p.getY(i) / h);
    return geo;
  }, [shape, w, h]);
  const front = useMemo(() => paintFace(design, analysis, 'F'), [design, analysis]);
  const back = useMemo(() => paintFace(design, analysis, 'B'), [design, analysis]);
  useEffect(() => () => { front.dispose(); back.dispose(); }, [front, back]);
  // Board frame -> scene: x right, y down becomes z towards the viewer, top face at y = 0.
  return (
    <group rotation={[-Math.PI / 2, 0, 0]}>
      <mesh geometry={body} position={[0, 0, -THICKNESS]}><meshStandardMaterial color="#b8a46a" roughness={0.8} /></mesh>
      <mesh geometry={face} position={[0, 0, 0.01]}><meshStandardMaterial map={front} roughness={0.35} metalness={0.1} /></mesh>
      <mesh geometry={face} position={[0, 0, -THICKNESS - 0.01]}><meshStandardMaterial map={back} roughness={0.35} metalness={0.1} side={THREE.BackSide} /></mesh>
    </group>
  );
}

const LED_COLORS: Record<string, string> = { red: '#ef4444', green: '#22c55e', blue: '#3b82f6', yellow: '#facc15', white: '#f8fafc' };

// A part while the board is being simulated: what it does, and how the mouse works it.
export interface PartLive { state: number; damaged?: boolean; result?: CompResult; onState: (value: number) => void; onSelect: () => void }

export function Part({ design, c, live }: { design: Design; c: PcbComponent; live?: PartLive }) {
  const controls = useThree(s => s.controls) as { enabled: boolean } | null;
  const fp = footprintOf(design, c.footprint);
  const part = partOf(c.partId);
  if (!part.height || isMechanical(design, c) || c.partId === 'UNO-SHIELD' || c.dnp) return null;
  const b = footprintBox(fp, 'fab');
  const w = b.x1 - b.x0, l = b.y1 - b.y0, h = part.height;
  const cx = (b.x0 + b.x1) / 2, cz = (b.y0 + b.y1) / 2;
  const id = c.partId;
  const isLed = id.startsWith('LED-'), isPixel = id.startsWith('WS2812B');
  // Light given off: LEDs by their current, addressable LEDs by the colour they were sent.
  const pixel = isPixel ? live?.result?.pixels?.[0] ?? 0 : 0;
  const lightColor = isPixel ? new THREE.Color((pixel >> 16) / 255, ((pixel >> 8) & 255) / 255, (pixel & 255) / 255) : new THREE.Color(live?.result?.color ?? '#ffffff');
  const light = live?.damaged ? 0 : isPixel ? Math.max(lightColor.r, lightColor.g, lightColor.b) : isLed ? Math.min(1.4, Math.sqrt(Math.max(0, live?.result?.brightness ?? 0))) : 0;
  const state = live?.state ?? 0;
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const hand = live && { onPointerOver: () => { document.body.style.cursor = 'pointer'; }, onPointerOut: () => { document.body.style.cursor = ''; } };
  // Buttons are held down until the mouse is released, wherever that happens.
  const press = live && {
    ...hand, onClick: stop,
    onPointerDown: (e: { stopPropagation: () => void }) => {
      e.stopPropagation();
      if (controls) controls.enabled = false;
      live.onState(1);
      window.addEventListener('pointerup', () => { live.onState(0); if (controls) controls.enabled = true; }, { once: true });
    },
  };
  const toggle = (next: number) => live && { ...hand, onClick: (e: { stopPropagation: () => void }) => { e.stopPropagation(); live.onState(next); } };
  const box = (size: [number, number, number], at: [number, number, number], color: string, metal = 0, rough = 0.6) => (
    <mesh position={at} key={at.join()}><boxGeometry args={size} /><meshStandardMaterial color={color} metalness={metal} roughness={rough} {...(light > 0.02 ? { emissive: lightColor, emissiveIntensity: light * 2 } : { emissive: '#000000' })} /></mesh>
  );
  let body: React.ReactNode;
  if (/^ESP32/.test(id)) {
    const y0 = b.y0 + 6.2; // the antenna end carries no shield
    body = <>{box([w, 0.8, l], [cx, 0.4, cz], '#14171a')}{box([w - 1.6, h - 0.8, b.y1 - y0 - 0.8], [cx, 0.8 + (h - 0.8) / 2, (y0 + b.y1) / 2], '#c9ced3', 0.9, 0.35)}</>;
  } else if (/^HDR/.test(id) || /^SKT/.test(id)) {
    const socket = id.startsWith('SKT');
    body = <>
      {box([w, socket ? h : 2.5, l], [cx, (socket ? h : 2.5) / 2, cz], '#15181b')}
      {!socket && fp.pads.map(p => box([0.6, h, 0.6], [p.x, h / 2, p.y], GOLD, 0.9, 0.3))}
    </>;
  } else if (/^(CP|LED-5MM)/.test(id) || id === 'BUZZER') {
    const r = Math.min(w, l) / 2, color = id === 'LED-5MM' ? LED_COLORS[c.value] ?? '#ef4444' : id === 'BUZZER' ? '#1b1e21' : '#26364f';
    body = <mesh position={[cx, h / 2, cz]}><cylinderGeometry args={[r, r, h, 32]} /><meshStandardMaterial color={color} emissive={light > 0.02 ? lightColor : '#000000'} emissiveIntensity={light * 2} roughness={0.35} transparent={id === 'LED-5MM'} opacity={id === 'LED-5MM' ? 0.8 : 1} /></mesh>;
  } else if (/^(R|C|L|LED|FUSE)-/.test(id)) {
    const main = /^R-THT|^L-THT/.test(id) ? '#d9bf94' : id.startsWith('R') ? '#1a1c1f' : id.startsWith('LED') ? LED_COLORS[c.value] ?? '#ef4444' : id.startsWith('C') ? '#b59a78' : '#3a3f45';
    const chip = /-(0|1)/.test(id);
    body = chip
      ? <>{box([w * 0.62, h, l], [cx, h / 2, cz], main)}{box([w * 0.19, h * 1.01, l], [b.x0 + w * 0.095, h / 2, cz], '#d5d9dc', 0.9, 0.3)}{box([w * 0.19, h * 1.01, l], [b.x1 - w * 0.095, h / 2, cz], '#d5d9dc', 0.9, 0.3)}</>
      : box([w, h, l], [cx, h / 2, cz], main);
  } else if (/^USB-C/.test(id)) {
    // In the simulation, a click plugs the cable in or out. The mouth of the receptacle is at +y.
    body = <group {...toggle(state > 0 ? 0 : 1)}>
      {box([w, h, l], [cx, h / 2, cz], '#cdd2d6', 0.95, 0.25)}
      {live && state > 0 && <>{box([10, 5.5, 14], [cx, h / 2, b.y1 + 8], '#22262b')}<mesh position={[cx, h / 2, b.y1 + 30]} rotation={[Math.PI / 2, 0, 0]}><cylinderGeometry args={[1.8, 1.8, 32, 16]} /><meshStandardMaterial color="#22262b" /></mesh></>}
    </group>;
  } else if (/^SW-(SLIDE|PCM12)$/.test(id)) {
    const along = w >= l, travel = Math.max(w, l) * 0.12 * (state > 0 ? 1 : -1);
    body = <group {...toggle(state > 0 ? 0 : 1)}>
      {box([w, h * 0.6, l], [cx, h * 0.3, cz], '#c4c8cc', 0.7, 0.4)}
      <mesh position={[cx + (along ? travel : 0), h * 0.8, cz + (along ? 0 : travel)]}><boxGeometry args={[Math.min(w, l) * 0.5, h * 0.9, Math.min(w, l) * 0.5]} /><meshStandardMaterial color="#22262a" /></mesh>
    </group>;
  } else if (/^SW/.test(id)) {
    body = <group {...press}>
      {box([w, h * 0.7, l], [cx, h * 0.35, cz], '#c4c8cc', 0.7, 0.4)}
      <mesh position={[cx, h * (state > 0 ? 0.62 : 0.8), cz]}><cylinderGeometry args={[Math.min(w, l) * 0.27, Math.min(w, l) * 0.27, h * 0.45, 24]} /><meshStandardMaterial color={state > 0 ? '#0ea5a5' : '#22262a'} /></mesh>
    </group>;
  }
  else if (/^TERM/.test(id)) body = box([w, h, l], [cx, h / 2, cz], '#2f9e58');
  else if (/^XT/.test(id)) body = box([w, h, l], [cx, h / 2, cz], '#e6b422');
  else if (/^(JST|QWIIC)/.test(id)) body = box([w, h, l], [cx, h / 2, cz], '#eae6da');
  else if (/^(NANO|XIAO)/.test(id)) body = box([w, 1.6, l], [cx, h - 0.8, cz], '#0f5b78');
  else if (/^POT/.test(id)) {
    const r = Math.min(w, l) * 0.3;
    body = <group {...toggle((state + 32) % 256)}>
      {box([w, h, l], [cx, h / 2, cz], '#2a5fc1')}
      <group position={[cx, h, cz]} rotation={[0, 2.35 - (state / 255) * 4.7, 0]}>
        <mesh><cylinderGeometry args={[r, r, 0.6, 24]} /><meshStandardMaterial color="#e8e4d8" /></mesh>
        <mesh position={[0, 0.3, -r * 0.4]}><boxGeometry args={[r * 0.25, 0.2, r * 1.1]} /><meshStandardMaterial color="#22262a" /></mesh>
      </group>
    </group>;
  }
  else body = box([w * 0.92, h, l * 0.92], [cx, h / 2, cz], '#1a1d20');
  const [x, y] = toBoard(c, [0, 0]);
  const back = c.side === 'B';
  // rotation about the vertical axis: counter-clockwise on the board = counter-clockwise from above
  return (
    <group position={[x, back ? -THICKNESS : 0, y]} rotation={[0, (c.rot * Math.PI) / 180, 0]} scale={back ? [-1, -1, 1] : [1, 1, 1]} onClick={live && (e => { e.stopPropagation(); live.onSelect(); })}>
      {body}
      {light > 0.02 && <Glow position={[cx, h + 0.15, cz]} size={9 + light * 9} color={lightColor} opacity={Math.min(0.95, light)} />}
      {live?.damaged && <mesh position={[cx, h + 0.05, cz]} rotation={[-Math.PI / 2, 0, 0]} raycast={() => null}><circleGeometry args={[Math.max(1, Math.min(w, l) * 0.6), 24]} /><meshBasicMaterial color="#120c08" transparent opacity={0.85} /></mesh>}
    </group>
  );
}

export default function Board3dView({ design, analysis }: { design: Design; analysis: Analysis }) {
  const { w, h } = design.board;
  const far = Math.max(w, h);
  return (
    <Canvas camera={{ position: [0, far * 1.25, far * 1.1], fov: 40, near: 0.5, far: far * 20 }} dpr={[1, 2]}>
      <ambientLight intensity={0.35} />
      <directionalLight position={[far, far * 2, far]} intensity={1.4} />
      <directionalLight position={[-far, -far * 2, far]} intensity={1.1} />
      <Environment resolution={128}>
        <Lightformer intensity={0.8} position={[0, 8, 0]} rotation-x={Math.PI / 2} scale={[12, 12, 1]} />
        <Lightformer intensity={0.5} position={[0, 2, 8]} scale={[12, 3, 1]} />
      </Environment>
      <group position={[-w / 2, 0, -h / 2]}>
        <Board design={design} analysis={analysis} />
        {design.components.map(c => <Part key={c.id} design={design} c={c} />)}
      </group>
      <OrbitControls makeDefault maxDistance={far * 6} minDistance={far * 0.15} />
    </Canvas>
  );
}
