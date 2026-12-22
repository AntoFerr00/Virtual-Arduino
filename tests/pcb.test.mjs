// Tests of the PCB engine. Run with `npm test` (Node 23.6 or later, which runs TypeScript directly).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { analyze } from '../src/pcb/analysis.ts';
import { autoroute } from '../src/pcb/autoroute.ts';
import { componentsFromBom, importBom, placementCsv } from '../src/pcb/bom.ts';
import { designFromCircuit, readDesign, writeDesign } from '../src/pcb/edit.ts';
import { fabricationFiles } from '../src/pcb/gerber.ts';
import { parseKicadFootprint } from '../src/pcb/kicadFootprint.ts';
import { connectPins, makeComponent } from '../src/pcb/netlist.ts';
import { arrange, placeBeside } from '../src/pcb/placement.ts';
import { TEMPLATES } from '../src/pcb/templates.ts';
import { emptyDesign } from '../src/pcb/types.ts';
import { zip } from '../src/pcb/zip.ts';
import { NANO_ESP32_ELECTRICAL } from '../src/circuit/board.ts';

const errors = d => analyze(d).violations.filter(v => v.level === 'error');
const length = t => Math.hypot(t.a[0] - t.b[0], t.a[1] - t.b[1]);

// Two resistors in series, 10 mm apart.
function pair() {
  let d = emptyDesign();
  const r1 = makeComponent([], 'R-0603', { x: 10, y: 10 });
  const r2 = makeComponent([r1], 'R-0603', { x: 20, y: 10 });
  d = { ...d, components: [r1, r2], pours: { F: null, B: null } };
  return connectPins(d, { comp: r1.id, pad: '2' }, { comp: r2.id, pad: '1' }).design;
}

test('a missing connection is an error, and the router fixes it', async () => {
  const d = pair();
  assert.equal(errors(d).length, 1);
  const r = await autoroute(d, { keep: false });
  assert.deepEqual([...r.failed], []);
  assert.deepEqual(errors({ ...d, tracks: r.tracks, vias: r.vias }), []);
});

test('a track across a pad of another net is a short circuit', () => {
  const d = pair();
  const net = d.components[0].nets['2'];
  const short = { ...d, tracks: [{ id: 't', layer: 'F', a: [5, 10], b: [20, 10], w: 0.25, net }] };
  assert.ok(errors(short).some(v => /short/i.test(v.rule)));
});

test('the ESP32-S3 board routes completely, and cutting a track is noticed', async () => {
  let d = TEMPLATES.find(t => t.id === 'esp32s3').make();
  const r = await autoroute(d, { keep: false });
  assert.deepEqual([...r.failed], []);
  d = { ...d, tracks: r.tracks, vias: r.vias };
  assert.deepEqual(errors(d), []);
  const longest = d.tracks.filter(t => t.net === 'IO4').sort((a, b) => length(b) - length(a))[0];
  assert.ok(errors({ ...d, tracks: d.tracks.filter(t => t !== longest) }).some(v => v.text.includes('IO4')));

  const files = fabricationFiles(d);
  const names = Object.keys(files);
  for (const ext of [/\.g?bl$|B_Cu/i, /\.g?tl$|F_Cu/i, /\.drl$/i]) assert.ok(names.some(n => ext.test(n)), `${ext} in ${names}`);
  for (const [name, text] of Object.entries(files)) {
    assert.ok(text.trimEnd().endsWith(/\.drl$/i.test(name) ? 'M30' : 'M02*') || !/\.(g\w+|drl)$/i.test(name), `${name} is complete`);
    assert.ok(!/NaN|undefined|Infinity/.test(text), `${name} has only numbers`);
  }
  const z = zip(files);
  assert.equal(String.fromCharCode(...z.slice(0, 2)), 'PK');
  assert.equal(placementCsv(d).trim().split('\n').length - 1, d.components.filter(c => !c.dnp).length);
  assert.deepEqual(readDesign(writeDesign(d)).components, d.components);
});

test('the simulator circuit becomes a board that can be routed', async () => {
  const circuit = JSON.parse(readFileSync(new URL('../esp_test.json', import.meta.url), 'utf8'));
  const sim = { boardId: circuit.board ?? circuit.boardId ?? 'nanoesp32', electrical: NANO_ESP32_ELECTRICAL, pinLabel: id => id, components: circuit.components, wires: circuit.wires };
  for (const assembly of ['smd', 'tht']) {
    let { design: d } = designFromCircuit(sim, assembly);
    const placed = await arrange(d);
    assert.equal(placed.overlaps, 0);
    d = { ...d, components: placed.components };
    const r = await autoroute(d, { keep: false });
    assert.deepEqual([...r.failed], []);
    assert.deepEqual(errors({ ...d, tracks: r.tracks, vias: r.vias }), []);
  }
});

test('BOM import: separators, ranges, and no guessing of unknown parts', () => {
  const lines = importBom(readFileSync(new URL('./bom.csv', import.meta.url), 'utf8'));
  const part = ref => lines.find(l => l.refs.includes(ref)).partId;
  assert.equal(part('R2'), 'R-0603');
  assert.equal(part('C3'), 'C-0603');
  assert.equal(part('D1'), 'LED-0805');
  assert.ok(part('U1') && part('U2') && part('J1'));
  assert.equal(part('X9'), null, 'an unknown part must be left to the user');
  assert.equal(part('R9'), null, 'a package the library does not have is not replaced by another');
  assert.equal(componentsFromBom(lines, []).length, 11);
});

test('KiCad footprints: pads, holes and drill sizes', () => {
  const fp = parseKicadFootprint(`(footprint "Test" (layer "F.Cu")
    (pad "1" thru_hole rect (at -1.27 0) (size 1.7 1.7) (drill 1) (layers "*.Cu" "*.Mask"))
    (pad "2" smd roundrect (at 1.27 0 90) (size 1 0.6) (layers "F.Cu" "F.Mask" "F.Paste") (roundrect_rratio 0.25)))`);
  assert.equal(fp.name, 'Test');
  assert.equal(fp.pads.length, 2);
  assert.throws(() => parseKicadFootprint('not a footprint'));
});

test('parts added one by one wait beside the board without overlapping', () => {
  let d = emptyDesign();
  for (const id of ['ESP32-C3-WROOM-02', 'R-0603', 'USB-C', 'R-0603', 'HDR-1x4']) d = placeBeside(d, [makeComponent(d.components, id)]);
  const v = analyze(d).violations;
  assert.equal(v.filter(x => /overlap|touches/.test(x.text)).length, 0);
  assert.equal(v.filter(x => /outside the board/.test(x.text)).length, 5, 'one message for each part');
});
