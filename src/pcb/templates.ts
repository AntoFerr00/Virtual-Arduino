// Starting points for a new board.
import type { Design, PcbComponent } from './types.ts';
import { emptyDesign } from './types.ts';
import { partOf } from './library/index.ts';
import { makeComponent } from './netlist.ts';

interface Placed { part: string; ref?: string; value?: string; at: [number, number]; rot?: number; nets?: Record<string, string>; more?: Partial<PcbComponent> }

// Nets can be given by pin name ("IO4") or pad number; a name covers every pad that carries it.
function place(list: Placed[]): PcbComponent[] {
  const out: PcbComponent[] = [];
  for (const p of list) {
    const pins = partOf(p.part).pins ?? {};
    const nets: Record<string, string> = {};
    for (const [key, net] of Object.entries(p.nets ?? {})) {
      const pads = Object.keys(pins).filter(n => pins[n].name === key);
      if (pads.length) pads.forEach(n => { nets[n] = net; });
      else nets[key] = net;
    }
    const c = makeComponent(out, p.part, { x: p.at[0], y: p.at[1], rot: p.rot ?? 0, nets, ...(p.value ? { value: p.value } : {}), ...p.more });
    if (p.ref) c.ref = p.ref;
    out.push(c);
  }
  return out;
}

const list = (names: string[]) => Object.fromEntries(names.map((n, i) => [String(i + 1), n]));

// A complete, minimal ESP32-S3 board: USB-C (power, programming, serial), 3.3 V regulator,
// reset and boot buttons, Qwiic connector and the GPIOs on two headers.
function esp32s3(): Design {
  const LEFT = ['+3V3', 'EN', 'IO4', 'IO5', 'IO6', 'IO7', 'IO15', 'IO16', 'IO17', 'IO18', 'SDA', 'IO3', 'SCL', 'IO10', 'GND'];
  const RIGHT = ['GND', 'TXD0', 'RXD0', 'IO1', 'IO2', 'IO42', 'IO41', 'IO40', 'IO39', 'IO38', 'IO37', 'IO36', 'IO35', 'VBUS', 'GND'];
  const io = (names: string[]) => Object.fromEntries(names.filter(n => /^(IO\d+|EN|TXD0|RXD0)$/.test(n)).map(n => [n, n]));
  const components = place([
    { part: 'ESP32-S3-WROOM-1', at: [27, 12.85], nets: { ...io(LEFT), ...io(RIGHT), GND: 'GND', '3V3': '+3V3', IO8: 'SDA', IO9: 'SCL', IO0: 'BOOT', IO21: 'LED', 'IO19/USB_D-': 'USB_D-', 'IO20/USB_D+': 'USB_D+' } },
    { part: 'HDR-1x15', at: [2.5, 9.5], value: 'Left header', nets: list(LEFT) },
    { part: 'HDR-1x15', at: [51.5, 9.5], value: 'Right header', nets: list(RIGHT) },
    { part: 'USB-C', at: [27, 58.3], nets: { GND: 'GND', SHIELD: 'GND', VBUS: 'VBUS', CC1: 'CC1', CC2: 'CC2', 'D+': 'USB_D+', 'D-': 'USB_D-' } },
    { part: 'USBLC6-2SC6', at: [27, 47.5], rot: 90, nets: { IO1: 'USB_D-', IO2: 'USB_D+', GND: 'GND', VBUS: 'VBUS' } },
    { part: 'AMS1117-3.3', at: [38.5, 45.5], nets: { GND: 'GND', VOUT: '+3V3', VIN: 'VBUS' } },
    { part: 'R-0603', value: '5.1k', at: [21, 51], rot: 90, nets: { 1: 'CC2', 2: 'GND' } },
    { part: 'R-0603', value: '5.1k', at: [33, 51], rot: 90, nets: { 1: 'CC1', 2: 'GND' } },
    { part: 'C-0805', value: '10uF', at: [38.5, 52], nets: { 1: 'VBUS', 2: 'GND' } },
    { part: 'C-0805', value: '22uF', at: [38.5, 39.5], nets: { 1: '+3V3', 2: 'GND' } },
    { part: 'C-0805', value: '10uF', at: [12, 9], rot: 90, nets: { 1: '+3V3', 2: 'GND' } },
    { part: 'C-0603', value: '100nF', at: [15, 9], rot: 90, nets: { 1: '+3V3', 2: 'GND' } },
    { part: 'R-0603', value: '10k', at: [12, 14], rot: 90, nets: { 1: '+3V3', 2: 'EN' } },
    { part: 'C-0603', value: '1uF', at: [12, 18.5], rot: 90, nets: { 1: 'EN', 2: 'GND' } },
    { part: 'SW-TL3342', value: 'RESET', at: [14, 37], nets: { 1: 'EN', 2: 'GND' } },
    { part: 'SW-TL3342', value: 'BOOT', at: [27, 37], nets: { 1: 'BOOT', 2: 'GND' } },
    { part: 'QWIIC', at: [11, 57.5], nets: { GND: 'GND', '3V3': '+3V3', SDA: 'SDA', SCL: 'SCL', MP: 'GND' } },
    { part: 'R-0603', value: '4.7k', at: [10, 49], rot: 90, nets: { 1: 'SDA', 2: '+3V3' } },
    { part: 'R-0603', value: '4.7k', at: [13, 49], rot: 90, nets: { 1: 'SCL', 2: '+3V3' } },
    { part: 'LED-0603', value: 'green', at: [46, 52], rot: 90, nets: { A: 'PWR_LED', K: 'GND' } },
    { part: 'R-0603', value: '1k', at: [43.5, 52], rot: 90, nets: { 1: '+3V3', 2: 'PWR_LED' } },
    { part: 'LED-0603', value: 'red', at: [46, 28], rot: 90, nets: { A: 'USER_LED', K: 'GND' } },
    { part: 'R-0603', value: '330', at: [43, 28], rot: 90, nets: { 1: 'LED', 2: 'USER_LED' } },
  ]);
  return { ...emptyDesign(), name: 'ESP32-S3 USB-C board', board: { w: 54, h: 62, radius: 2 }, components, pours: { F: 'GND', B: 'GND' } };
}

// KiCad's UNO footprint is the UNO upside down on a carrier. Under a shield it is the right way up,
// that is, on the back of our board. Header 1 (BOOT) is 27.94 mm from the left edge of an UNO and
// 2.54 mm from the bottom one.
export const UNO_BELOW = { x: 27.94, y: 50.8, rot: 180, side: 'B' as const, locked: true };

// Shield that plugs on an UNO (or UNO Q): board outline and headers already in place.
function unoShield(): Design {
  const components = place([
    { part: 'UNO-SHIELD', at: [0, 0], nets: { '3V3': '+3V3', '5V': '+5V', GND: 'GND' }, more: UNO_BELOW },
  ]);
  return { ...emptyDesign(), name: 'UNO shield', board: { w: 68.58, h: 53.34, radius: 1 }, components };
}

export const TEMPLATES: { id: string; name: string; description: string; make: () => Design }[] = [
  { id: 'blank', name: 'Blank board', description: '60 × 40 mm, ground plane on the back', make: emptyDesign },
  { id: 'esp32s3', name: 'ESP32-S3 USB-C board', description: 'Your own ESP32 board: USB-C, 3.3 V regulator, reset / boot buttons, Qwiic, two GPIO headers', make: esp32s3 },
  { id: 'unoshield', name: 'Arduino UNO shield', description: 'Outline and headers for a board that plugs on an UNO / UNO Q', make: unoShield },
];
