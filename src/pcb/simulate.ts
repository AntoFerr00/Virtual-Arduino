// Turns a designed board into something the simulator can run: every soldered part becomes its
// electrical model, the copper (tracks, vias, pours) becomes the wiring, the microcontroller is what
// the sketch is compiled for, and the pads of the connectors can be wired to external parts.
import type { CompType, ExternalComponent, Wire } from '../App.tsx';
import { NANO_ESP32_ELECTRICAL, UNO_Q_ELECTRICAL, XIAO_ESP32C3_ELECTRICAL, type BoardElectrical, type McuModel } from '../circuit/board.ts';
import { DIODE_MODELS } from '../circuit/components.ts';
import { parseValue } from '../circuit/units.ts';
import { analyze, connectedGroups, copperItems, groupByNet, type Analysis, type CopperItem } from './analysis.ts';
import { MAIN_BOARDS, mapPart } from './fromCircuit.ts';
import { boxGap, gap, type BoardPad } from './geometry.ts';
import { partOf } from './library/index.ts';
import { pinName } from './netlist.ts';
import type { Design, PcbComponent } from './types.ts';

export interface CustomPin { id: string; label: string; pos: [number, number, number]; pinType: 'pad' | 'smd'; showLabel: false }

export interface CustomBoard {
  design: Design;
  analysis: Analysis;
  name: string;
  target: string | null; // what the sketch is compiled for (electron/runner.js); null = no microcontroller
  chip: string; // "U1 (ESP32-S3-WROOM-1)"
  electrical: BoardElectrical;
  pins: CustomPin[]; // connector pads, in scene units
  parts: ExternalComponent[]; // soldered parts, with the design's component ids
  wires: Wire[];
  attached: { components: ExternalComponent[]; wires: Wire[] }; // what the connectors are meant for
  notes: string[];
  missing: number; // connections without a track
  complete: boolean; // true = those are simulated as if they were routed
  lift: number; // height of the board's top face over the table, scene units
  example: string;
}

// ---------------------------------------------------------------------------
// Microcontrollers
// ---------------------------------------------------------------------------

interface Chip {
  target: string;
  gpio(name: string): number | undefined; // from the library's pin name
  vdd: RegExp;
  reset: string;
  model: Pick<McuModel, 'vMin' | 'vMax' | 'vAbsMax' | 'iRun' | 'resetPullup' | 'boot' | 'adcRatiometric' | 'inputOnly'>;
  io: Pick<BoardElectrical, 'gpioROut' | 'iRated' | 'iSourceMax' | 'iSinkMax' | 'pullR' | 'maxGpio' | 'i2c'>;
  vInMax: number;
}

const espIo = (extra: Record<string, number>) => (name: string) => {
  if (name in extra) return extra[name];
  const m = name.match(/IO(\d+)/);
  return m ? Number(m[1]) : undefined;
};
const ESP_IO = { gpioROut: 30, iRated: 0.020, iSourceMax: 0.040, iSinkMax: 0.028, pullR: 45e3 };
const AVR: Chip = {
  target: 'atmega328p',
  gpio(name) {
    const d = name.match(/\/D(\d+)$/), a = name.match(/\/A(\d)$/);
    if (d) return Number(d[1]);
    if (a) return 14 + Number(a[1]);
    return ({ 'PD0/RX': 0, 'PD1/TX': 1, ADC6: 20, ADC7: 21 } as Record<string, number>)[name];
  },
  vdd: /^A?VCC$/, reset: 'RESET',
  model: { vMin: 2.7, vMax: 5.5, vAbsMax: 6, iRun: 0.010, resetPullup: 45e3, adcRatiometric: true, inputOnly: [20, 21] },
  io: { gpioROut: 25, iRated: 0.020, iSourceMax: 0.040, iSinkMax: 0.040, pullR: 35e3, maxGpio: 21, i2c: { sda: 18, scl: 19 } },
  vInMax: 5.5,
};
const CHIPS: Record<string, Chip> = {
  'ESP32-S3-WROOM-1': {
    target: 'esp32s3', gpio: espIo({ RXD0: 44, TXD0: 43 }), vdd: /^3V3$/, reset: 'EN',
    model: { vMin: 3.0, vMax: 3.6, vAbsMax: 3.7, iRun: 0.08, boot: { pin: 0, name: 'IO0' } },
    io: { ...ESP_IO, maxGpio: 48, i2c: { sda: 8, scl: 9 } }, vInMax: 3.6,
  },
  'ESP32-C3-WROOM-02': {
    target: 'esp32c3', gpio: espIo({}), vdd: /^3V3$/, reset: 'EN',
    model: { vMin: 3.0, vMax: 3.6, vAbsMax: 3.7, iRun: 0.04, boot: { pin: 9, name: 'IO9' } },
    io: { ...ESP_IO, maxGpio: 21, i2c: { sda: 8, scl: 9 } }, vInMax: 3.6,
  },
  'ESP32-WROOM-32E': {
    target: 'esp32', gpio: espIo({ SENSOR_VP: 36, SENSOR_VN: 39 }), vdd: /^3V3$/, reset: 'EN',
    model: { vMin: 3.0, vMax: 3.6, vAbsMax: 3.7, iRun: 0.06, boot: { pin: 0, name: 'IO0' }, inputOnly: [34, 35, 36, 39] },
    io: { ...ESP_IO, maxGpio: 39, i2c: { sda: 21, scl: 22 } }, vInMax: 3.6,
  },
  'ATmega328P-AU': AVR,
  'ATmega328P-PU': AVR,
};

// Whole development boards soldered on the design: they power themselves from their own USB.
const DEV_BOARDS: Record<string, { target: string; electrical: BoardElectrical }> = {
  'NANO-ESP32': { target: 'nanoesp32', electrical: NANO_ESP32_ELECTRICAL },
  'XIAO-ESP32C3': { target: 'xiaoc3', electrical: XIAO_ESP32C3_ELECTRICAL },
  'UNO-SHIELD': { target: 'unoq', electrical: UNO_Q_ELECTRICAL },
};

// ---------------------------------------------------------------------------
// Parts
// ---------------------------------------------------------------------------

interface Model { type: CompType; terms: Record<string, string>; value?: string; state?: number; spec?: ExternalComponent['spec'] }

const CHIP_POWER: Record<string, number> = { '0402': 1 / 16, '0603': 1 / 10, '0805': 1 / 8, '1206': 1 / 4 };
const LED_NAMES: [RegExp, string][] = [[/red|ross/i, 'red'], [/green|verd/i, 'green'], [/blue|blu/i, 'blue'], [/yellow|gial|orange|amber|aranc/i, 'yellow'], [/white|bianc/i, 'white']];
const isConnector = (c: PcbComponent) => partOf(c.partId).category === 'Connectors' && !/^USB-C/.test(c.partId);

// Value as the simulator reads it: "4R7", "10k 1%", "500mA" -> "4.7", "10k", "500m".
function plainValue(text: string): string {
  const first = text.trim().split(/[\s/,;]+/)[0].replace(/^(\d+)R(\d*)$/i, (_, a, b) => (b ? `${a}.${b}` : a));
  return /^[\d.]+m?A$/.test(first) ? first.slice(0, -1) : first;
}

function modelOf(c: PcbComponent): Model | null {
  const part = partOf(c.partId), id = c.partId, value = plainValue(c.value);
  // Terminal of every pad whose name is listed ("VSS" -> "GND").
  const named = (map: Record<string, string>) => Object.fromEntries(Object.entries(part.pins ?? {}).flatMap(([pad, p]) => (map[p.name] ? [[pad, map[p.name]]] : [])));
  const same = (...names: string[]) => named(Object.fromEntries(names.map(n => [n, n])));
  if (CHIPS[id]) {
    const chip = CHIPS[id];
    const terms: Record<string, string> = {};
    for (const [pad, p] of Object.entries(part.pins!)) {
      const gpio = chip.gpio(p.name);
      if (chip.vdd.test(p.name)) terms[pad] = 'VDD';
      else if (p.name === 'GND') terms[pad] = 'GND';
      else if (p.name === chip.reset) terms[pad] = 'RST';
      else if (gpio !== undefined) terms[pad] = `#${gpio}`;
    }
    return { type: 'Mcu', terms, spec: { vMax: chip.model.vAbsMax } };
  }
  if (/^USB-C/.test(id)) return { type: 'UsbPort', terms: same('VBUS', 'GND', 'CC1', 'CC2'), state: 1 };
  if (/^(AMS1117|AP2112K)/.test(id)) return { type: 'Regulator', terms: same('VIN', 'VOUT', 'GND', 'EN'), value: id };
  if (id === 'MCP73831') return { type: 'Charger', terms: named({ STAT: 'STAT', VSS: 'GND', VBAT: 'VBAT', VDD: 'VDD', PROG: 'PROG' }) };
  if (id === 'FUSE-1206') return { type: 'Fuse', terms: { 1: '1', 2: '2' }, value };
  if (id === 'CH340C') return { type: 'UsbUart', terms: same('GND', 'VCC', 'TXD', 'DTR', 'RTS') };
  if (/^R-/.test(id)) return { type: 'Resistor', terms: { 1: '1', 2: '2' }, value: parseValue(value) === 0 ? '0.01' : value, spec: { pMax: CHIP_POWER[id.slice(2)] ?? 0.25 } };
  if (/^C-/.test(id)) return { type: 'Capacitor', terms: { 1: '+', 2: '-' }, value, spec: { polarised: false } };
  if (/^CP-/.test(id)) return { type: 'Capacitor', terms: { 1: '+', 2: '-' }, value, spec: { polarised: true } };
  if (/^L-/.test(id)) return { type: 'Inductor', terms: { 1: '1', 2: '2' }, value };
  if (/^POT-/.test(id)) return { type: 'Potentiometer', terms: { 1: '1', 2: '2', 3: '3' }, value, state: 128 };
  if (/^LED-/.test(id)) return { type: 'LED', terms: { 1: 'C', 2: 'A' }, value: LED_NAMES.find(([re]) => re.test(c.value))?.[1] ?? 'red' };
  if (/^WS2812B/.test(id)) return { type: 'Pixel', terms: same('VDD', 'DOUT', 'GND', 'DIN') };
  if (/^D-/.test(id)) return { type: 'Diode', terms: { 1: 'K', 2: 'A' }, value: id.slice(2) in DIODE_MODELS ? id.slice(2) : '1N4007' };
  if (/2222A$/.test(id)) return { type: 'Transistor', terms: same('B', 'E', 'C'), spec: { pMax: id === 'PN2222A' ? 0.625 : 0.3 } };
  if (/^AO340/.test(id)) return { type: 'Mosfet', terms: same('G', 'S', 'D'), value: id };
  if (/^SW-(TL3342|6MM)$/.test(id)) return { type: 'Button', terms: { 1: '1', 2: '2' } };
  if (/^SW-/.test(id)) return { type: 'Switch', terms: { 1: '1', 2: '2', 3: '3' } };
  if (id === 'BUZZER') return { type: 'Buzzer', terms: { 1: '+', 2: '-' } };
  return null;
}
const NEEDS_VALUE = ['Resistor', 'Capacitor', 'Inductor', 'Potentiometer', 'Fuse'];
const joinedPads = (c: PcbComponent): string[][] => (c.partId === 'USBLC6-2SC6' ? [['1', '6'], ['3', '4']] : []); // same line inside the part

// ---------------------------------------------------------------------------
// Copper -> nodes
// ---------------------------------------------------------------------------

class Sets {
  private parent = new Map<string, string>();
  find(k: string): string {
    let r = k;
    while ((this.parent.get(r) ?? r) !== r) r = this.parent.get(r)!;
    this.parent.set(k, r);
    return r;
  }
  join(a: string, b: string) { this.parent.set(this.find(a), this.find(b)); }
}

// Node of every pad. `complete` joins the pads of a net even where their track is still missing.
function copperNodes(d: Design, a: Analysis, complete: boolean): { nodeOf: Map<BoardPad, string>; shorts: string[] } {
  const items = copperItems(d, a.pads);
  const sets = new Sets();
  const key = new Map<CopperItem, string>();
  let n = 0;
  for (const [net, list] of groupByNet(items)) {
    for (const group of connectedGroups(list, a.pours)) {
      const k = `n${n++}`;
      group.forEach(i => key.set(i, k));
      if (complete) sets.join(k, `net:${net}`);
    }
  }
  for (const i of items) if (!key.has(i)) key.set(i, `n${n++}`);
  // Copper of different nets that touches is a short circuit, on the bench as well as here.
  const shorts = new Set<string>();
  const sorted = [...items].sort((p, q) => p.box.x0 - q.box.x0);
  for (let i = 0; i < sorted.length; i++) {
    for (let j = i + 1; j < sorted.length && sorted[j].box.x0 <= sorted[i].box.x1; j++) {
      const p = sorted[i], q = sorted[j];
      if ((p.net && p.net === q.net) || !p.layers.some(l => q.layers.includes(l)) || boxGap(p.box, q.box) > 0 || gap(p.shape, q.shape) > 0) continue;
      sets.join(key.get(p)!, key.get(q)!);
      if (p.net && q.net) shorts.add([p.net, q.net].sort().join(' and '));
    }
  }
  return { nodeOf: new Map(items.filter(i => i.pad).map(i => [i.pad!, sets.find(key.get(i)!)])), shorts: [...shorts] };
}

// ---------------------------------------------------------------------------

const wire = (i: number, a: [string, string], b: [string, string]): Wire => ({ id: `pcb${i}`, startCompId: a[0], startPinId: a[1], endCompId: b[0], endPinId: b[1] });
const list = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0] ?? '');

export function buildCustomBoard(design: Design, analysis: Analysis = analyze(design), complete = true): CustomBoard {
  const notes: string[] = [];
  const placed = design.components.filter(c => !c.dnp);
  const { nodeOf, shorts } = copperNodes(design, analysis, complete);
  for (const s of shorts) notes.push(`Short circuit on the board: the copper of ${s} touches.`);

  // The part that runs the sketch
  const brains = placed.filter(c => CHIPS[c.partId] || DEV_BOARDS[c.partId]);
  const brain = brains[0];
  const chip = brain && CHIPS[brain.partId], dev = brain && DEV_BOARDS[brain.partId];
  if (brains.length > 1) notes.push(`Only ${brain.ref} runs a sketch: ${list(brains.slice(1).map(c => c.ref))} ${brains.length > 2 ? 'are' : 'is'} not simulated.`);
  const devPin = dev ? Object.fromEntries(Object.entries(Object.values(MAIN_BOARDS).find(b => b.part === brain.partId)!.pads).map(([pin, pad]) => [pad, pin])) : {};

  // Terminals on each node
  const parts: ExternalComponent[] = [];
  const terminals = new Map<string, [comp: string, term: string][]>();
  const unknown: string[] = [], unread: string[] = [];
  const pads = new Map<string, BoardPad[]>();
  for (const p of analysis.pads) { const l = pads.get(p.comp.id); if (l) l.push(p); else pads.set(p.comp.id, [p]); }
  const at = (node: string, comp: string, term: string) => {
    const l = terminals.get(node) ?? [];
    if (!l.some(([c, t]) => c === comp && t === term)) l.push([comp, term]);
    terminals.set(node, l);
  };
  for (const c of placed) {
    const own = (pads.get(c.id) ?? []).filter(p => nodeOf.has(p));
    const other = brains.includes(c) && c !== brain;
    if (dev && c === brain) {
      for (const p of own) if (devPin[p.def.num] !== undefined) at(nodeOf.get(p)!, 'BOARD', devPin[p.def.num]);
      continue;
    }
    if (isConnector(c)) {
      for (const p of own) if (p.def.num && p.def.num !== 'MP') at(nodeOf.get(p)!, 'BOARD', `${c.id}.${p.def.num}`);
      continue;
    }
    for (const [i, group] of joinedPads(c).entries()) for (const p of own) if (group.includes(p.def.num)) at(nodeOf.get(p)!, c.id, `join${i}`);
    const m = other ? null : modelOf(c);
    if (!m) {
      if (!other && !joinedPads(c).length && !/^(HOLE|XTAL)/.test(c.partId)) unknown.push(c.ref);
      continue;
    }
    if (NEEDS_VALUE.includes(m.type) && isNaN(parseValue(m.value))) unread.push(`${c.ref} (${c.value || 'no value'})`);
    parts.push({ id: c.id, type: m.type, x: 0, z: 0, state: m.state ?? 0, value: m.value, name: c.ref, spec: m.spec });
    for (const p of own) {
      const term = m.terms[p.def.num];
      if (term === undefined) continue;
      if (term.startsWith('#')) at(nodeOf.get(p)!, 'BOARD', term); else at(nodeOf.get(p)!, c.id, term);
    }
  }
  if (unknown.length) notes.push(`No electrical model for ${list(unknown)}: ${unknown.length > 1 ? 'they are' : 'it is'} simulated as an open circuit.`);
  if (unread.length) notes.push(`Value not understood for ${list(unread)}: a typical one is used.`);
  if (!brain) notes.push('There is no microcontroller on the board: the circuit is simulated, but there is no sketch to run.');
  const missing = analysis.airwires.length;

  // Ground: where the simulator measures from. The microcontroller's own, or else the busiest one.
  const wires: Wire[] = [];
  if (!dev) {
    const score = (l: [string, string][]) => l.reduce((s, [comp, term]) => s + (term === 'GND' ? (comp === brain?.id ? 1000 : 10) : term === '-' || term === 'E' || term === 'S' ? 1 : 0), 0);
    const nets = new Map(analysis.pads.filter(p => nodeOf.has(p)).map(p => [nodeOf.get(p)!, p.net]));
    const ground = [...terminals].map(([node, l]) => ({ node, s: score(l) + (/^([AP]?GND|VSS|0V)$/i.test(nets.get(node) ?? '') ? 100 : 0) })).sort((p, q) => q.s - p.s)[0];
    if (ground) at(ground.node, 'BOARD', 'REF');
  }
  for (const [node, l] of terminals) if (l.length > 1) l.forEach(t => wires.push(wire(wires.length, ['NET', node], t)));

  // Connector pads, to wire external parts to
  const { w, h } = design.board;
  const under = Math.max(0, ...placed.filter(c => c.side === 'B').map(c => partOf(c.partId).height));
  const lift = 0.16 + Math.max(0.12, under / 10);
  const pins: CustomPin[] = [];
  const kinds = new Map<string, 'gnd' | '5v' | '3v3'>();
  for (const c of placed.filter(isConnector)) {
    for (const p of pads.get(c.id) ?? []) {
      const id = `${c.id}.${p.def.num}`;
      if (!p.def.num || p.def.num === 'MP' || pins.some(x => x.id === id)) continue;
      const name = pinName(c, p.def.num), tall = partOf(c.partId).height / 10;
      pins.push({
        id, label: `${c.ref}.${p.def.num}${p.net || name !== p.def.num ? `: ${p.net || name}` : ''}`,
        pos: [(p.center[0] - w / 2) / 10, c.side === 'F' ? lift + tall : lift - 0.16 - tall, (p.center[1] - h / 2) / 10], pinType: c.partId === 'QWIIC' ? 'smd' : 'pad', showLabel: false,
      });
      if (/^([AP]?GND|VSS|0V)$/i.test(p.net)) kinds.set(id, 'gnd');
      else if (/^\+?3V3/i.test(p.net)) kinds.set(id, '3v3');
      else if (/^(\+?5V|VBUS|VIN|VBAT|BAT)/i.test(p.net)) kinds.set(id, '5v');
    }
  }

  const connected = [...new Set([...terminals.values()].filter(l => l.length > 1).flat().filter(([c, t]) => c === 'BOARD' && t.startsWith('#')).map(([, t]) => Number(t.slice(1))))];
  const chipName = brain ? `${brain.ref} (${partOf(brain.partId).name.replace(/ module$/, '')})` : '';
  const gpioName = !chip ? dev?.electrical.gpioName ?? (p => String(p)) : chip === AVR ? (p: number) => (p >= 14 ? `A${p - 14}` : `D${p}`) : (p: number) => `IO${p}`;
  const base: Omit<BoardElectrical, 'pinRole' | 'gpioName' | 'maxInputVoltage'> = chip ? { ...chip.io, vddIo: 3.3, rails: {} } : dev ? dev.electrical : { ...ESP_IO, vddIo: 3.3, rails: {}, maxGpio: -1, i2c: { sda: -1, scl: -1 } };
  const electrical: BoardElectrical = {
    ...base,
    pinRole(id, label) {
      if (id === 'REF') return { kind: 'gnd' };
      if (id.startsWith('#')) return { kind: 'gpio', pin: Number(id.slice(1)) };
      if (id.includes('.') || !dev) return { kind: 'nc' };
      return dev.electrical.pinRole(id, label);
    },
    gpioName,
    maxInputVoltage: chip ? () => chip.vInMax : dev?.electrical.maxInputVoltage ?? (() => Infinity),
    overVoltageNote: chip && chip !== AVR ? () => ' (ESP32 pins are 3.3 V only)' : dev?.electrical.overVoltageNote,
    mcu: chip ? { ...chip.model, compId: brain.id, name: chipName, resetName: chip.reset, connected } : undefined,
    supply: id => kinds.get(id),
  };

  return {
    design, analysis, name: design.name || 'My board', target: chip?.target ?? dev?.target ?? null, chip: chipName, electrical, pins, parts, wires,
    attached: attachments(placed, pins, w, h), notes, missing, complete, lift,
    example: exampleSketch(design.name, chipName, parts, terminals, dev?.electrical ?? electrical, chip === AVR),
  };
}

// ---------------------------------------------------------------------------
// External parts a connector says it is for ("Servo SG90", "OLED I2C", "LiPo"...)
// ---------------------------------------------------------------------------

const PLUGS: [CompType, string][] = [['LiPo', '1S'], ['LiPo', '3S'], ['Servo', ''], ['OLED', ''], ['IMU', ''], ['ELRS', ''], ['FSR', ''], ['NeoPixel', ''], ['Vibro', ''], ['Motor', '']];

function attachments(placed: PcbComponent[], pins: CustomPin[], w: number, h: number): CustomBoard['attached'] {
  const components: ExternalComponent[] = [], wires: Wire[] = [];
  for (const c of placed.filter(isConnector)) {
    for (const [type, value] of PLUGS) {
      const [m] = mapPart({ id: '', type, x: 0, z: 0, state: 0, value }, true);
      const label = m.value!.split(' ')[0].toLowerCase();
      if (m.part !== c.partId.replace(/^(JST-PH-2)-SMD$/, '$1') || !c.value.toLowerCase().startsWith(label === 'gy-521' || type === 'LiPo' || type === 'Servo' ? label : m.value!.toLowerCase())) continue;
      const id = `${type}_${c.id}`;
      const text = type === 'LiPo' || type === 'Servo' ? c.value.replace(/^\S+\s*/, '') : '';
      // Beyond the board edge nearest to the connector, clear of the parts already there
      const x = (c.x - w / 2) / 10, z = (c.y - h / 2) / 10;
      const sides: [number, number, number][] = [[w - c.x, 1, 0], [c.x, -1, 0], [h - c.y, 0, 1], [c.y, 0, -1]];
      const [, dx, dz] = sides.sort((p, q) => p[0] - q[0])[0];
      const spot = { x: dx ? dx * (w / 20 + 2) : x, z: dz ? dz * (h / 20 + 2) : z };
      while (components.some(o => Math.hypot(o.x - spot.x, o.z - spot.z) < 2)) { if (dx) spot.z += 0.5; else spot.x += 0.5; }
      components.push({ id, type, ...spot, state: 0, value: text || (type === 'LiPo' ? `${value} 3.8V 1000mAh` : type === 'Servo' ? 'SG90' : '') });
      for (const [pin, pad] of Object.entries(m.pads)) {
        if (pins.some(p => p.id === `${c.id}.${pad}`)) wires.push({ id: `w_${id}_${pin}`, startCompId: 'BOARD', startPinId: `${c.id}.${pad}`, endCompId: id, endPinId: pin });
      }
      break;
    }
  }
  return { components, wires };
}

// ---------------------------------------------------------------------------
// First sketch: uses the LED and the button it finds on the board
// ---------------------------------------------------------------------------

function exampleSketch(name: string, chip: string, parts: ExternalComponent[], terminals: Map<string, [string, string][]>, electrical: BoardElectrical, avr: boolean): string {
  if (!chip) return '// This board has no microcontroller: there is no sketch to run.\n// The circuit is simulated all the same.\n';
  const nodeOf = new Map([...terminals].flatMap(([node, l]) => l.map(([c, t]): [string, string] => [`${c}:${t}`, node])));
  const kind = (node?: string) => {
    const l = terminals.get(node ?? '') ?? [];
    for (const [c, t] of l) {
      if (c !== 'BOARD') continue;
      if (t === 'REF') return 'gnd';
      const role = electrical.pinRole(t, '');
      if (role.kind === 'gnd') return 'gnd';
      if (role.kind === 'gpio') return role.pin;
    }
    return l.some(([, t]) => t === 'VDD' || t === 'VOUT' || t === 'VBUS') ? 'vcc' : undefined;
  };
  // Other end of the resistor in series, if there is one
  const through = (node?: string) => {
    const direct = kind(node);
    if (direct !== undefined) return direct;
    for (const r of parts) {
      if (r.type !== 'Resistor') continue;
      const a = nodeOf.get(`${r.id}:1`), b = nodeOf.get(`${r.id}:2`);
      if (a === node && b !== node) return kind(b);
      if (b === node && a !== node) return kind(a);
    }
    return undefined;
  };
  const literal = (pin: number) => (avr && pin >= 14 ? `A${pin - 14}` : String(pin));
  let led: { pin: number; high: boolean; ref: string } | undefined, button: { pin: number; ref: string } | undefined;
  for (const p of parts) {
    if (p.type === 'LED' && !led) {
      const a = through(nodeOf.get(`${p.id}:A`)), k = through(nodeOf.get(`${p.id}:C`));
      if (typeof a === 'number' && k === 'gnd') led = { pin: a, high: true, ref: p.name! };
      else if (typeof k === 'number' && a === 'vcc') led = { pin: k, high: false, ref: p.name! };
    }
    if (p.type === 'Button' && !button) {
      const a = kind(nodeOf.get(`${p.id}:1`)), b = kind(nodeOf.get(`${p.id}:2`));
      const pin = typeof a === 'number' && b === 'gnd' ? a : typeof b === 'number' && a === 'gnd' ? b : undefined;
      if (pin !== undefined) button = { pin, ref: p.name! };
    }
  }
  const lines = [`// ${name || 'My board'}: first test of ${chip}.`];
  if (led) lines.push(`const int LED = ${literal(led.pin)};     // ${led.ref}, lights when the pin is ${led.high ? 'HIGH' : 'LOW'}`);
  if (button) lines.push(`const int BUTTON = ${literal(button.pin)};  // ${button.ref}, connects the pin to GND`);
  lines.push('', 'void setup() {', '  Serial.begin(115200);');
  if (led) lines.push('  pinMode(LED, OUTPUT);');
  if (button) lines.push('  pinMode(BUTTON, INPUT_PULLUP);');
  lines.push('  Serial.println("Board started");', '}', '', 'void loop() {');
  if (button) {
    lines.push('  static bool wasPressed = false;', '  bool pressed = digitalRead(BUTTON) == LOW;',
      '  if (pressed != wasPressed) {', '    Serial.println(pressed ? "Button pressed" : "Button released");', '    wasPressed = pressed;', '  }');
  }
  if (led) {
    lines.push(`  // ${button ? 'Blinks; stays on while the button is held' : 'Blinks once a second'}`, `  bool on = ${button ? 'pressed || ' : ''}(millis() / 500) % 2 == 0;`,
      `  digitalWrite(LED, on ? ${led.high ? 'HIGH : LOW' : 'LOW : HIGH'});`, '  delay(10);');
  } else if (button) lines.push('  delay(10);');
  else lines.push('  Serial.println(millis() / 1000);', '  delay(1000);');
  lines.push('}', '');
  return lines.join('\n');
}
