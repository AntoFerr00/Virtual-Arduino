// Turns a circuit wired in the simulator into the netlist and parts of a PCB. Breadboards vanish
// (their rows become nets); parts that hang on wires become connectors.
import type { ExternalComponent, Wire } from '../App.tsx';
import type { BoardElectrical } from '../circuit/board.ts';
import type { PcbComponent } from './types.ts';
import { PARTS } from './library/index.ts';
import { makeComponent } from './netlist.ts';

export interface SimCircuit { boardId: string; electrical: BoardElectrical; pinLabel: (id: string) => string; components: ExternalComponent[]; wires: Wire[] }
export type Assembly = 'smd' | 'tht';

interface Mapping { part: string; pads: Record<string, string>; value?: string }
const AK = { A: '2', K: '1' };
const same = (...pins: string[]) => Object.fromEntries(pins.map(p => [p, p]));
const seq = (...pins: string[]) => Object.fromEntries(pins.map((p, i) => [p, String(i + 1)]));

export function mapPart(c: ExternalComponent, smd: boolean): Mapping[] {
  const value = (c.value ?? '').replace(/[µμ]/g, 'u').replace(/\s*Ω$/, '').trim();
  switch (c.type) {
    case 'Resistor': return [{ part: smd ? 'R-0603' : 'R-THT', pads: same('1', '2'), value }];
    case 'Capacitor': {
      const big = /u/i.test(value) && parseFloat(value) >= 1;
      const huge = /u/i.test(value) && parseFloat(value) > 100;
      return [{ part: huge ? 'CP-D8' : big ? (smd && parseFloat(value) <= 22 ? 'C-0805' : 'CP-D5') : smd ? 'C-0603' : 'C-DISC', pads: { '+': '1', '-': '2' }, value }];
    }
    case 'Inductor': return [{ part: smd ? 'L-4018' : 'L-THT', pads: same('1', '2'), value }];
    case 'LED': return [{ part: smd ? 'LED-0603' : 'LED-5MM', pads: { A: '2', C: '1' }, value: value || 'red' }];
    case 'Diode': return [{ part: smd ? 'D-M7' : 'D-1N4007', pads: AK }];
    case 'Transistor': return [smd ? { part: 'MMBT2222A', pads: { B: '1', E: '2', C: '3' } } : { part: 'PN2222A', pads: { E: '1', B: '2', C: '3' } }];
    case 'Button': return [{ part: smd ? 'SW-TL3342' : 'SW-6MM', pads: same('1', '2') }];
    case 'Switch': return [{ part: 'SW-SLIDE', pads: same('1', '2', '3') }];
    case 'Potentiometer': return [{ part: 'POT-3386P', pads: same('1', '2', '3'), value }];
    case 'Buzzer': return [{ part: 'BUZZER', pads: { '+': '1', '-': '2' } }];
    case 'Motor': return [{ part: 'TERM-2', pads: same('1', '2'), value: 'DC motor' }];
    case 'Servo': return [{ part: 'HDR-1x3', pads: seq('S', 'VCC', 'GND'), value: `Servo ${value}`.trim() }];
    case 'OLED': return [{ part: 'SKT-1x4', pads: seq('GND', 'VCC', 'SCL', 'SDA'), value: 'OLED I2C' }];
    case 'IMU': return [{ part: 'SKT-1x8', pads: { VCC: '1', GND: '2', SCL: '3', SDA: '4', INT: '8' }, value: 'GY-521 IMU' }];
    case 'ELRS': return [{ part: 'HDR-1x4', pads: seq('GND', '5V', 'TX', 'RX'), value: 'ELRS receiver' }];
    case 'FSR': return [{ part: 'HDR-1x2', pads: same('1', '2'), value: 'FSR' }];
    case 'NeoPixel': return [{ part: 'HDR-1x3', pads: seq('5V', 'DIN', 'GND'), value: 'LED strip' }];
    case 'Vibro': return [{ part: 'HDR-1x2', pads: { '+': '1', '-': '2' }, value: 'Vibration motor' }];
    case 'LiPo': return [/^1S/i.test(value) || !value ? { part: 'JST-PH-2', pads: { '+': '1', '-': '2' }, value: 'LiPo 1S' } : { part: 'XT60', pads: { '+': '2', '-': '1' }, value: `LiPo ${value}` }];
    case 'ESC': return [{ part: 'HDR-1x3', pads: seq('S', '5V', 'GND'), value: 'ESC signal' }, { part: 'XT30', pads: { '+': '2', '-': '1' }, value: 'ESC power' }];
    default: return [];
  }
}

const span = (from: number, count: number, firstPad: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [String(from + i), String(firstPad + i)]));
export const MAIN_BOARDS: Record<string, { part: string; pads: Record<string, string> }> = {
  unoq: { part: 'UNO-SHIELD', pads: { BOOT: '1', IOREF: '2', RESET: '3', '3V3': '4', '5V': '5', GND_1: '6', GND_2: '7', VIN: '8', ...span(14, 6, 9), ...span(0, 14, 15), GND: '29', AREF: '30', 20: '31', 21: '32' } },
  nanoesp32: { part: 'NANO-ESP32', pads: { 1: '1', 0: '2', RST: '3', GND_1: '4', ...span(2, 12, 5), '3V3': '17', B0: '18', ...span(17, 8, 19), VBUS: '27', B1: '28', GND_2: '29', VIN: '30' } },
  xiaoc3: { part: 'XIAO-ESP32C3', pads: { 2: '1', 3: '2', 4: '3', 5: '4', 6: '5', 7: '6', 21: '7', 20: '8', 8: '9', 9: '10', 10: '11', '3V3': '12', GND: '13', '5V': '14' } },
};

export function convertCircuit(sim: SimCircuit, assembly: Assembly): { components: PcbComponent[]; notes: string[] } {
  const notes: string[] = [];
  const smd = assembly === 'smd';
  const parent = new Map<string, string>();
  const find = (k: string): string => { const p = parent.get(k); if (p === undefined) { parent.set(k, k); return k; } if (p === k) return k; const r = find(p); parent.set(k, r); return r; };
  const types = new Map(sim.components.map(c => [c.id, c.type]));
  const boardKey = (pin: string): string => {
    const role = sim.electrical.pinRole(pin, sim.pinLabel(pin));
    return role.kind === 'gnd' ? 'BOARD:GND' : role.kind === 'rail' ? `BOARD:${role.rail}` : role.kind === 'gpio' ? `BOARD:#${role.pin}` : `BOARD:=${pin}`;
  };
  // Every hole of a breadboard strip is the same node: drop the position along the strip.
  const key = (comp: string, pin: string) => (comp === 'BOARD' ? boardKey(pin) : `${comp}:${types.get(comp) === 'Breadboard' ? pin.replace(/_\d+$/, '') : pin}`);
  for (const w of sim.wires) parent.set(find(key(w.startCompId, w.startPinId)), find(key(w.endCompId, w.endPinId)));

  // Pads on each node
  const components: PcbComponent[] = [];
  const nodes = new Map<string, { comp: PcbComponent; pad: string; pin: string }[]>();
  const attach = (k: string, comp: PcbComponent, pad: string, pin: string) => {
    if (!parent.has(k)) return; // nothing is wired there
    const root = find(k), l = nodes.get(root);
    if (l) l.push({ comp, pad, pin }); else nodes.set(root, [{ comp, pad, pin }]);
  };

  const main = MAIN_BOARDS[sim.boardId];
  const usesBoard = sim.wires.some(w => w.startCompId === 'BOARD' || w.endCompId === 'BOARD');
  if (main && usesBoard) {
    const comp = makeComponent(components, main.part);
    components.push(comp);
    for (const [pin, pad] of Object.entries(main.pads)) attach(boardKey(pin), comp, pad, pin);
    const known = new Set(Object.keys(main.pads).map(boardKey));
    const lost = [...new Set(sim.wires.flatMap(w => [[w.startCompId, w.startPinId], [w.endCompId, w.endPinId]]).filter(([c, p]) => c === 'BOARD' && !known.has(boardKey(p))).map(([, p]) => sim.pinLabel(p) || p))];
    if (lost.length) notes.push(`Pins of the main board that have no pad on its headers: ${lost.join(', ')}. Wire them by hand.`);
  }
  for (const c of sim.components) {
    if (c.type === 'Breadboard') continue;
    const maps = mapPart(c, smd);
    if (!maps.length) { notes.push(`${c.type} has no PCB part and was left out.`); continue; }
    for (const m of maps) {
      const comp = makeComponent(components, m.part, m.value ? { value: m.value } : {});
      components.push(comp);
      for (const [pin, pad] of Object.entries(m.pads)) attach(key(c.id, pin), comp, pad, pin);
    }
    if (c.type === 'LiPo') notes.push('Battery connector: check the polarity of your battery plug against pins 1 and 2 before ordering.');
  }

  // Names: ground and rails first, then the board pin, then plain numbers
  let n = 1;
  const taken = new Set<string>();
  const unique = (name: string) => { let out = name, i = 2; while (taken.has(out)) out = `${name}_${i++}`; taken.add(out); return out; };
  const rails: Record<string, string> = { 'BOARD:5V': '+5V', 'BOARD:3V3': '+3V3', 'BOARD:1V8': '+1V8' };
  for (const [root, pads] of nodes) {
    if (pads.length < 2) continue;
    const members = [...parent.keys()].filter(k => find(k) === root);
    const gpio = members.find(k => k.startsWith('BOARD:#')), other = members.find(k => k.startsWith('BOARD:='));
    const rail = members.find(k => rails[k]);
    const name = members.includes('BOARD:GND') ? 'GND' : rail ? rails[rail] : gpio ? sim.electrical.gpioName(Number(gpio.slice(7))).replace(/ .*$/, '') : other ? other.slice(7) : null;
    let auto = '';
    if (!name) { do auto = `N$${n++}`; while (taken.has(auto)); }
    const net = unique(name ?? auto);
    for (const p of pads) p.comp.nets[p.pad] = net;
  }
  if (!nodes.size) notes.push('The circuit has no wires: only the parts were brought over.');
  for (const c of components) if (!PARTS[c.partId]) throw new Error(`Missing library part ${c.partId}`);
  return { components, notes };
}
