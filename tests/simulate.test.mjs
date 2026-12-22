// Simulation of boards made in the PCB designer: node --test tests/simulate.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// The simulator uses TypeScript that Node cannot strip: bundle it first.
const dir = mkdtempSync(join(tmpdir(), 'va-test-'));
await build({
  stdin: {
    contents: `export * from './src/pcb/simulate.ts'; export * from './src/circuit/simulator.ts'; export * from './src/pcb/templates.ts';
      export * from './src/pcb/netlist.ts'; export * from './src/pcb/types.ts'; export * from './src/pcb/autoroute.ts'; export * from './src/pcb/analysis.ts';`,
    resolveDir: process.cwd(), loader: 'ts',
  },
  bundle: true, format: 'esm', platform: 'node', outfile: join(dir, 'sim.mjs'), logLevel: 'error',
});
const m = await import(pathToFileURL(join(dir, 'sim.mjs')).href);
rmSync(dir, { recursive: true, force: true });

const OUTPUT = 1, INPUT_PULLUP = 2;
const near = (v, want, tol) => assert.ok(Math.abs(v - want) <= tol, `${v} is not ${want} ± ${tol}`);

// A board on the bench: `set` changes the state of a part by reference, `run` lets time pass.
function bench(design, complete = true) {
  const custom = m.buildCustomBoard(design, undefined, complete);
  const parts = custom.parts.map(p => ({ ...p })), extra = { components: [], wires: [] };
  const sim = new m.CircuitSimulator(), pins = new Map();
  const id = ref => parts.find(p => p.name === ref).id;
  let out;
  return {
    custom, parts, pins, extra,
    set: (ref, state) => { parts.find(p => p.name === ref).state = state; },
    run(ticks = 60) {
      for (let i = 0; i < ticks; i++) {
        out = sim.step({ board: custom.electrical, components: [...parts, ...extra.components], wires: [...custom.wires, ...extra.wires], pinLabel: () => '', pins, running: true, pixels: this.pixels }, 0.02);
        for (const b of out.burnt) parts.find(p => p.id === b.id).damaged = true;
      }
      return out;
    },
    part: ref => out.comps[id(ref)],
    warned: key => out.warnings.some(w => w.key.startsWith(key)),
  };
}
const template = id => m.TEMPLATES.find(t => t.id === id).make();
// Small designs: [part, value, { pin name or pad: net }]
function board(list) {
  const components = [];
  list.forEach(([part, value, nets], i) => {
    const c = m.makeComponent(components, part, { x: 10 + (i % 6) * 20, y: 10 + Math.floor(i / 6) * 25, ...(value ? { value } : {}) });
    const pads = m.buildCustomBoard ? Array.from({ length: 45 }, (_, k) => String(k + 1)).concat(['A1', 'A4', 'A5', 'A9', 'A12', 'B1', 'B4', 'B5', 'B9', 'B12']) : [];
    for (const [name, net] of Object.entries(nets)) for (const pad of pads) if (m.pinName(c, pad) === name) c.nets[pad] = net;
    components.push(c);
  });
  return { ...m.emptyDesign(), board: { w: 140, h: 120, radius: 1 }, components };
}
const USB = ['USB-C', '', { VBUS: 'VBUS', GND: 'GND', CC1: 'CC1', CC2: 'CC2' }];
const CC = [['R-0603', '5.1k', { 1: 'CC1', 2: 'GND' }], ['R-0603', '5.1k', { 1: 'CC2', 2: 'GND' }]];

test('ESP32-S3 template: USB powers the chip through the regulator, LED and buttons work', () => {
  const b = bench(template('esp32s3'));
  assert.equal(b.custom.target, 'esp32s3');
  let out = b.run();
  assert.equal(out.mcu, 'run', JSON.stringify(out.warnings));
  near(b.part('U3').v, 3.3, 0.03);
  assert.deepEqual(out.warnings.filter(w => w.level === 'error'), []);
  // power LED: (3.3 - ~1.8) / 1k
  near(b.part('D1').i, 0.0015, 0.0004);
  // user LED on IO21 through 330 ohm
  near(b.part('D2').i, 0, 1e-6);
  b.pins.set(21, { mode: OUTPUT, duty: 1 });
  b.pins.set(0, { mode: INPUT_PULLUP, duty: 0 });
  out = b.run();
  near(b.part('D2').i, 0.004, 0.001);
  assert.equal(out.pins[0].digital, 1);
  b.set('SW2', 1);
  assert.equal(b.run().pins[0].digital, 0);
  assert.match(b.custom.example, /LED = 21;/);
  assert.match(b.custom.example, /BUTTON = 0;/);
});

test('reset, download mode and unplugging behave as on the bench', () => {
  const b = bench(template('esp32s3'));
  b.run();
  b.set('SW1', 1);
  assert.equal(b.run(5).mcu, 'reset');
  b.set('SW1', 0);
  assert.equal(b.run().mcu, 'run');
  b.set('SW1', 1); b.set('SW2', 1); b.run(5);
  // Without a pull-up IO0 is only low while BOOT is held
  b.set('SW1', 0);
  assert.equal(b.run().mcu, 'download');
  b.set('SW2', 0); b.set('SW1', 1); b.run(5); b.set('SW1', 0);
  assert.equal(b.run().mcu, 'run');
  b.set('J3', 0);
  const out = b.run(200);
  assert.equal(out.mcu, 'off');
  near(b.part('D1').i, 0, 1e-4);
  b.set('J3', 1);
  assert.equal(b.run().mcu, 'run');
});

test('without tracks nothing is powered; once routed, the copper alone is enough', async () => {
  const design = template('esp32s3');
  assert.equal(bench(design, false).run().mcu, 'off');
  const routed = { ...design, ...(await m.autoroute(design, { keep: false, isCancelled: () => false, onProgress() {} })) };
  assert.equal(m.analyze(routed).airwires.length, 0);
  const b = bench(routed, false);
  b.pins.set(21, { mode: OUTPUT, duty: 1 });
  assert.equal(b.run().mcu, 'run');
  near(b.part('D2').i, 0.004, 0.001);
  // Cutting the tracks of the LED leaves it dark
  const cut = bench({ ...routed, tracks: routed.tracks.filter(t => t.net !== 'LED') }, false);
  cut.pins.set(21, { mode: OUTPUT, duty: 1 });
  cut.run();
  near(cut.part('D2').i, 0, 1e-6);
});

test('5 V straight on an ESP32 burns it; a track over another net is a short', () => {
  const b = bench(board([USB, ...CC, ['ESP32-S3-WROOM-1', '', { '3V3': 'VBUS', GND: 'GND', EN: 'EN' }], ['R-0603', '10k', { 1: 'VBUS', 2: 'EN' }]]));
  b.run(100);
  assert.ok(b.parts.find(p => p.type === 'Mcu').damaged);
  const design = template('esp32s3');
  const [r5] = m.analyze(design).pads.filter(p => p.net === 'VBUS' && p.cu.includes('F')), g = m.analyze(design).pads.find(p => p.net === 'GND' && p.cu.includes('F') && p.comp !== r5.comp);
  const shorted = bench({ ...design, tracks: [{ id: 't', layer: 'F', a: r5.center, b: r5.center, w: 0.2, net: 'VBUS' }, { id: 's', layer: 'F', a: r5.center, b: g.center, w: 0.2, net: 'VBUS' }] });
  assert.ok(shorted.custom.notes.some(n => n.startsWith('Short circuit')));
  assert.equal(shorted.run().mcu, 'off');
  assert.ok(shorted.warned('usb-i'));
});

test('ATmega328P at 5 V: logic level, ratiometric ADC, inputs', () => {
  const b = bench(board([USB, ...CC,
    ['ATmega328P-PU', '', { VCC: 'VBUS', AVCC: 'VBUS', GND: 'GND', RESET: 'RST', 'PC0/A0': 'POT', 'PB5/D13': 'L' }], ['R-THT', '10k', { 1: 'VBUS', 2: 'RST' }],
    ['POT-3386P', '10k', { 1: 'VBUS', WIPER: 'POT', 3: 'GND' }], ['R-THT', '1k', { 1: 'L', 2: 'LA' }], ['LED-5MM', 'green', { A: 'LA', K: 'GND' }]]));
  assert.equal(b.custom.target, 'atmega328p');
  b.pins.set(13, { mode: OUTPUT, duty: 1 }); b.pins.set(14, { mode: 0, duty: 0 });
  const out = b.run();
  assert.equal(out.mcu, 'run', JSON.stringify(out.warnings));
  near(out.pins[14].analog, 1650, 40); // half scale
  near(b.part('D1').i, 0.0028, 0.0005);
  assert.match(b.custom.example, /LED = 13;/);
});

test('MOSFET, addressable LEDs, LiPo charger and low-dropout regulator', () => {
  const b = bench(board([USB, ...CC,
    ['AP2112K-3.3', '', { VIN: 'VBUS', EN: 'VBUS', GND: 'GND', VOUT: '+3V3' }],
    ['ESP32-C3-WROOM-02', '', { '3V3': '+3V3', GND: 'GND', EN: 'EN', IO4: 'GATE', IO5: 'DATA' }], ['R-0603', '10k', { 1: '+3V3', 2: 'EN' }],
    ['AO3400A', '', { G: 'GATE', S: 'GND', D: 'LOAD' }], ['R-1206', '100', { 1: 'VBUS', 2: 'LOAD' }], ['R-0603', '100k', { 1: 'GATE', 2: 'GND' }],
    ['WS2812B', '', { VDD: 'VBAT', GND: 'GND', DIN: 'DATA', DOUT: 'NEXT' }], ['WS2812B-2020', '', { VDD: 'VBAT', GND: 'GND', DIN: 'NEXT' }],
    ['MCP73831', '', { VDD: 'VBUS', VSS: 'GND', VBAT: 'VBAT', PROG: 'PROG' }], ['R-0603', '10k', { 1: 'PROG', 2: 'GND' }],
    ['JST-PH-2', 'LiPo', { 1: 'VBAT', 2: 'GND' }]]));
  const { attached } = b.custom;
  assert.deepEqual(attached.components.map(c => c.type), ['LiPo']);
  assert.equal(attached.wires.length, 2);
  Object.assign(b.extra, attached);
  let out = b.run();
  assert.equal(out.mcu, 'run', JSON.stringify(out.warnings));
  near(b.part('R4').i, 0, 1e-5);
  b.pins.set(4, { mode: OUTPUT, duty: 1 }); b.pins.set(5, { mode: OUTPUT, duty: 0 });
  b.pixels = new Map([[5, [0xff0000, 0x00ff00]]]);
  out = b.run();
  near(b.part('R4').i, 0.05, 0.002);
  assert.deepEqual([b.part('D1').pixels, b.part('D2').pixels], [[0xff0000], [0x00ff00]]);
  near(b.part('U3').i, 0.1, 0.01); // 1000 V / 10 kohm
  assert.equal(b.part('U3').status, 'charging');
});

test('external parts wire to the header pads', () => {
  const b = bench(template('esp32s3'));
  const pad = label => b.custom.pins.find(p => p.label.endsWith(label)).id;
  b.extra.components.push({ id: 'X', type: 'Button', x: 0, z: 0, state: 1 });
  b.extra.wires.push({ id: 'a', startCompId: 'BOARD', startPinId: pad(': IO4'), endCompId: 'X', endPinId: '1' }, { id: 'b', startCompId: 'BOARD', startPinId: pad(': GND'), endCompId: 'X', endPinId: '2' });
  b.pins.set(4, { mode: INPUT_PULLUP, duty: 0 });
  assert.equal(b.run().pins[4].digital, 0);
  b.extra.components[0].state = 0;
  assert.equal(b.run().pins[4].digital, 1);
});

test('a board without a microcontroller is still a circuit; a carrier uses its own board', () => {
  const b = bench(board([USB, ...CC, ['R-0603', '330', { 1: 'VBUS', 2: 'A' }], ['LED-0603', 'red', { A: 'A', K: 'GND' }]]));
  assert.equal(b.custom.target, null);
  b.run();
  near(b.part('D1').i, 0.0093, 0.001);
  const nano = m.buildCustomBoard(board([['NANO-ESP32', '', { D4: 'BTN', GND: 'GND', D5: 'L' }], ['SW-6MM', '', { 1: 'BTN', 2: 'GND' }], ['R-0603', '330', { 1: 'L', 2: 'A' }], ['LED-0603', 'red', { A: 'A', K: 'GND' }]]));
  assert.equal(nano.target, 'nanoesp32');
  assert.match(nano.example, /LED = 5;/);
  assert.match(nano.example, /BUTTON = 4;/);
});
