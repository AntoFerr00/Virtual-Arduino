// Bill of materials: grouping, costs, CSV export, pick-and-place file, and import of a BOM made
// elsewhere (KiCad, Altium, EasyEDA, a spreadsheet...).
import type { Design, PcbComponent } from './types.ts';
import { parseValue } from '../circuit/units.ts';
import { FOOTPRINTS, PARTS, partOf } from './library/index.ts';
import { makeComponent } from './netlist.ts';
import { isMechanical } from './silk.ts';

export interface BomRow {
  key: string;
  ids: string[]; // component ids
  refs: string[];
  value: string;
  pkg: string;
  name: string;
  manufacturer: string;
  mpn: string;
  supplierPn: string;
  price?: number;
  dnp: boolean;
}

export const packageName = (footprint: string): string => {
  const m = footprint.match(/^[A-Z]+_(\d{4})_\d{4}Metric$/);
  return m ? m[1] : footprint;
};

const byRef = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });

const E24 = [10, 11, 12, 13, 15, 16, 18, 20, 22, 24, 27, 30, 33, 36, 39, 43, 47, 51, 56, 62, 68, 75, 82, 91];
const CAPS: Record<string, string> = { // widely stocked Samsung ceramics
  '0402:100n': 'CL05B104KO5NNNC', '0603:100n': 'CL10B104KB8NNNC', '0603:1u': 'CL10A105KB8NNNC', '0603:10u': 'CL10A106KP8NNNC',
  '0603:22p': 'CL10C220JB8NNNC', '0805:10u': 'CL21A106KAYNNNE', '0805:22u': 'CL21A226MAQNNNE',
};
const LEDS: Record<string, string> = { red: '150060RS75000', green: '150060GS75000', blue: '150060BS75000', yellow: '150060YS75000' };

// Orderable part for the common passives, from their value and size.
export function suggestPart(c: PcbComponent): { mpn: string; manufacturer: string } | null {
  const size = packageName(c.footprint);
  const v = parseValue(c.value);
  if (c.partId.startsWith('R-0') || c.partId === 'R-1206') {
    if (!(v >= 1 && v < 1e7)) return null;
    const exp = Math.floor(Math.log10(v)), digits = Math.round(v / 10 ** (exp - 1));
    if (!E24.includes(digits) || Math.abs(digits * 10 ** (exp - 1) - v) > v * 1e-6) return null;
    const [unit, scaled] = v >= 1e6 ? ['M', v / 1e6] : v >= 1e3 ? ['K', v / 1e3] : ['R', v];
    const text = String(Math.round(scaled * 100) / 100);
    const code = text.includes('.') ? text.replace('.', unit) : text + unit;
    return { mpn: `RC${size}FR-07${code}L`, manufacturer: 'Yageo' };
  }
  if (/^C-(0|1)/.test(c.partId) && v > 0) {
    const code = v >= 0.99e-6 ? `${Math.round(v * 1e6)}u` : v >= 0.99e-9 ? `${Math.round(v * 1e9)}n` : `${Math.round(v * 1e12)}p`;
    const mpn = CAPS[`${size}:${code}`];
    return mpn ? { mpn, manufacturer: 'Samsung Electro-Mechanics' } : null;
  }
  if (c.partId === 'LED-0603' && LEDS[c.value.toLowerCase()]) return { mpn: LEDS[c.value.toLowerCase()], manufacturer: 'Würth Elektronik' };
  return null;
}

// On these parts the value is what to buy; on the others (buttons, connectors, ICs) it is a label.
const valueMatters = (c: PcbComponent) => /^(R|C|CP|L|LED|POT|XTAL|FUSE|SOIC|DIP|TO|CUSTOM|BUZZER)(-|$)/.test(c.partId);

export function bomRows(d: Design): BomRow[] {
  const rows = new Map<string, BomRow>();
  for (const c of [...d.components].sort((a, b) => byRef(a.ref, b.ref))) {
    if (isMechanical(d, c)) continue;
    const part = partOf(c.partId);
    const auto = suggestPart(c);
    const mpn = c.mpn ?? auto?.mpn ?? part.mpn ?? '';
    const manufacturer = c.manufacturer ?? auto?.manufacturer ?? part.manufacturer ?? '';
    const key = [c.partId, c.footprint, valueMatters(c) ? c.value : '', mpn, c.supplierPn ?? '', c.dnp ? 1 : 0].join('|');
    const row = rows.get(key);
    if (row) { row.ids.push(c.id); row.refs.push(c.ref); row.price ??= c.price; continue; }
    const value = valueMatters(c) || part.id === 'CUSTOM' ? c.value : part.value;
    rows.set(key, { key, ids: [c.id], refs: [c.ref], value, pkg: packageName(c.footprint), name: part.name, manufacturer, mpn, supplierPn: c.supplierPn ?? '', price: c.price, dnp: !!c.dnp });
  }
  return [...rows.values()];
}

export function bomCost(rows: BomRow[]): { perBoard: number; missing: number } {
  let perBoard = 0, missing = 0;
  for (const r of rows) {
    if (r.dnp) continue;
    if (r.price === undefined) missing++; else perBoard += r.price * r.refs.length;
  }
  return { perBoard, missing };
}

const cell = (v: string | number) => { const s = String(v); return /[",;\n]/.test(s) || /^[=+@-]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
const csv = (rows: (string | number)[][]) => rows.map(r => r.map(cell).join(',')).join('\r\n') + '\r\n';

export function bomCsv(d: Design): string {
  return csv([
    ['Reference', 'Qty per board', `Qty for ${d.boards} boards`, 'Value', 'Footprint', 'Description', 'Manufacturer', 'MPN', 'Supplier part', 'Unit price', 'Total per board', 'DNP'],
    ...bomRows(d).map(r => [r.refs.join(' '), r.refs.length, r.dnp ? 0 : r.refs.length * d.boards, r.value, r.pkg, r.name, r.manufacturer, r.mpn, r.supplierPn, r.price ?? '', r.price === undefined ? '' : (r.price * r.refs.length).toFixed(4), r.dnp ? 'yes' : '']),
  ]);
}

// Formats the assembly service of JLCPCB reads directly (others accept them after mapping columns).
export function assemblyBomCsv(d: Design): string {
  return csv([['Comment', 'Designator', 'Footprint', 'JLCPCB Part #'], ...bomRows(d).filter(r => !r.dnp).map(r => [r.mpn || r.value, r.refs.join(','), r.pkg, r.supplierPn])]);
}
export function placementCsv(d: Design): string {
  const rows = d.components.filter(c => !c.dnp && !isMechanical(d, c)).sort((a, b) => byRef(a.ref, b.ref));
  // Parts on the back are mirrored about their vertical axis here, about the horizontal one in the
  // usual placement files: half a turn apart.
  const rot = (c: PcbComponent) => (((c.rot + (c.side === 'B' ? 180 : 0)) % 360) + 360) % 360;
  return csv([['Designator', 'Mid X', 'Mid Y', 'Layer', 'Rotation'], ...rows.map(c => [c.ref, `${c.x.toFixed(3)}mm`, `${(d.board.h - c.y).toFixed(3)}mm`, c.side === 'F' ? 'Top' : 'Bottom', rot(c)])]);
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export function parseCsv(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const first = clean.slice(0, clean.search(/\r?\n|$/));
  const sep = [',', ';', '\t'].map(s => ({ s, n: first.split(s).length })).sort((a, b) => b.n - a.n)[0].s;
  const rows: string[][] = [[]];
  let field = '', quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') { field += '"'; i++; } else if (ch === '"') quoted = false; else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === sep) { rows[rows.length - 1].push(field.trim()); field = ''; }
    else if (ch === '\n') { rows[rows.length - 1].push(field.trim()); field = ''; rows.push([]); }
    else if (ch !== '\r') field += ch;
  }
  rows[rows.length - 1].push(field.trim());
  return rows.filter(r => r.some(Boolean));
}

const COLUMNS: Record<string, RegExp> = {
  refs: /^(ref(erence|s|erences)?( ?des(ignators?)?)?|designators?|references?|part reference|riferiment[oi])$/i,
  qty: /^(qty|quantity|quantit[àa]|count|qnty|qty per board|q\.?t[àa])$/i,
  value: /^(value|val|comment|valore)$/i,
  footprint: /^(footprint|package|case|pattern|pcb footprint|contenitore)$/i,
  mpn: /^(mpn|manufacturer ?part( ?number)?|mfr\.? ?(part ?)?(#|no\.?|number)|part ?number|manufacturer part #|codice produttore)$/i,
  manufacturer: /^(manufacturer|mfr\.?|mfg|brand|produttore)$/i,
  supplierPn: /^(lcsc( ?part ?(#|number|no\.?)?)?|jlcpcb part ?#?( ?（optional）)?|supplier ?part( ?number)?|supplier part|vendor part|mouser.*|digi-?key.*|codice fornitore)$/i,
  price: /^(unit ?price|price|prezzo( unitario)?|cost)$/i,
  description: /^(description|name|part|item|descrizione|componente?)$/i,
};

export interface ImportedLine {
  refs: string[];
  value: string;
  footprint: string;
  mpn?: string;
  manufacturer?: string;
  supplierPn?: string;
  price?: number;
  description: string;
  partId: string | null; // best match in the library
}

const flat = (s: string) => s.toUpperCase().replace(/[^A-Z0-9.]/g, '');

export function matchPart(line: Pick<ImportedLine, 'refs' | 'value' | 'footprint' | 'mpn' | 'description'>): string | null {
  const all = Object.values(PARTS);
  const words = `${line.mpn ?? ''} ${line.value} ${line.footprint} ${line.description}`;
  const text = flat(words);
  const prefix = (line.refs[0] ?? '').replace(/[\d?]+.*$/, '').toUpperCase();

  // 1. the exact part
  for (const candidate of [line.mpn, line.value, line.description]) {
    if (!candidate) continue;
    const c = flat(candidate);
    if (c.length < 3) continue;
    const hit = all.find(p => flat(p.id) === c || (p.mpn && flat(p.mpn) === c));
    if (hit) return hit.id;
  }
  const strong = all.filter(p => /[A-Z]/.test(p.id) && /\d/.test(p.id) && !/^(R|C|L|CP|HDR|SKT|HOLE|LED|FUSE|TERM|SOIC|DIP|TO|JST|SW|POT|XTAL)-/.test(p.id))
    .filter(p => text.includes(flat(p.id)) || (p.mpn && p.mpn.length > 4 && text.includes(flat(p.mpn)))).sort((a, b) => b.id.length - a.id.length);
  if (strong.length) return strong[0].id;

  // 2. generic parts, by kind and size. A package that is given but not in the library is no
  // match: guessing another size would order the wrong board.
  const size = words.match(/(?<!\d)(0402|0603|0805|1206)(?!\d)/)?.[1];
  const tht = /axial|radial|through|tht|disc|dip\b|_P\d/i.test(words);
  const unknownSize = !size && !tht && !!line.footprint.trim();
  const isLed = /\bled\b/i.test(words) || prefix === 'LED';
  if (isLed) return size === '0805' ? 'LED-0805' : size === '0603' ? 'LED-0603' : size || !/5 ?mm|D5|^$/i.test(line.footprint) ? null : 'LED-5MM';
  if (prefix === 'R' || /\bres(istor|istenza)?\b/i.test(words)) return size ? `R-${size}` : tht ? 'R-THT' : unknownSize ? null : 'R-0603';
  if (prefix === 'C' || /\b(cap(acitor)?|condensatore)\b/i.test(words)) {
    if (size) return `C-${size}`;
    if (/electrolytic|polari[sz]ed|elettrolitic|CP_|radial/i.test(words)) return /D8|8 ?x|470|1000/i.test(words) ? 'CP-D8' : 'CP-D5';
    return tht ? 'C-DISC' : unknownSize ? null : 'C-0603';
  }
  if (prefix === 'L' || /\b(inductor|induttore)\b/i.test(words)) return size === '0603' ? 'L-0603' : tht ? 'L-THT' : size || unknownSize ? null : 'L-4018';
  if (/usb.?c|type.?c/i.test(words)) return 'USB-C';
  if (/qwiic|stemma|SH.*4|SM04B/i.test(words)) return 'QWIIC';
  if (/JST.*PH|B2B-PH|lipo/i.test(words)) return 'JST-PH-2';
  const hdr = words.match(/(\d{1,2})\s*[xX×]\s*(\d{1,2})/);
  if (hdr && (prefix === 'J' || prefix === 'P' || prefix === 'CN' || /header|socket|pin|conn/i.test(words))) {
    const [a, b] = [Number(hdr[1]), Number(hdr[2])];
    const id = a === 1 ? `${/socket|female/i.test(words) ? 'SKT' : 'HDR'}-1x${b}` : `HDR-${a}x${b}`;
    if (PARTS[id]) return id;
    if (PARTS[`HDR-1x${b}`] && a === 1) return `HDR-1x${b}`;
  }
  if (/terminal|morsett/i.test(words)) return /3/.test(line.value) ? 'TERM-3' : 'TERM-2';
  if (prefix === 'SW' || prefix === 'S' || /button|tact|pulsante/i.test(words)) return /slide|spdt/i.test(words) ? 'SW-SLIDE' : tht || /6 ?mm/i.test(words) ? 'SW-6MM' : 'SW-TL3342';
  if (prefix === 'BZ' || /buzzer/i.test(words)) return 'BUZZER';
  if (prefix === 'RV' || /potentiometer|trimmer/i.test(words)) return 'POT-3296W';
  if (/crystal|quarzo/i.test(words) || (/^[XY]$/.test(prefix) && /[mk]hz/i.test(words))) return /3225|5032|smd/i.test(words) ? null : 'XTAL-HC49';
  if (/SOIC-?8/i.test(words)) return 'SOIC-8';
  if (/DIP-?8/i.test(words)) return 'DIP-8';
  if (/TO-?220/i.test(words)) return 'TO-220';
  const fp = line.footprint.replace(/^.*:/, '');
  return FOOTPRINTS[fp] ? all.find(p => p.footprint === fp)?.id ?? null : null;
}

export function importBom(text: string): ImportedLine[] {
  const rows = parseCsv(text);
  const head = rows.findIndex(r => r.filter(c => Object.values(COLUMNS).some(re => re.test(c))).length >= 2);
  if (head < 0) throw new Error('No header row found. The file needs columns such as Reference, Value, Footprint, Quantity, MPN.');
  const col = Object.fromEntries(Object.entries(COLUMNS).map(([k, re]) => [k, rows[head].findIndex(c => re.test(c))]));
  const get = (r: string[], k: string) => (col[k] >= 0 ? r[col[k]] ?? '' : '');
  const out: ImportedLine[] = [];
  for (const r of rows.slice(head + 1)) {
    let refs = get(r, 'refs').split(/[\s,;]+/).filter(Boolean).flatMap(expandRange);
    const line = { value: get(r, 'value'), footprint: get(r, 'footprint'), description: get(r, 'description'), mpn: get(r, 'mpn') || undefined };
    if (!refs.length && !line.value && !line.mpn && !line.description) continue;
    const qty = parseInt(get(r, 'qty'), 10);
    if (!refs.length) refs = Array.from({ length: Math.min(200, Math.max(1, qty || 1)) }, () => '');
    const price = parseFloat(get(r, 'price').replace(/[^\d.,]/g, '').replace(',', '.'));
    out.push({ ...line, refs, manufacturer: get(r, 'manufacturer') || undefined, supplierPn: get(r, 'supplierPn') || undefined, price: Number.isFinite(price) ? price : undefined, partId: matchPart({ ...line, refs }) });
  }
  if (!out.length) throw new Error('The BOM has a header but no parts');
  return out;
}

// "R1-R4" -> R1 R2 R3 R4
function expandRange(ref: string): string[] {
  const m = ref.match(/^([A-Za-z]+)(\d+)-(?:([A-Za-z]+))?(\d+)$/);
  if (!m || (m[3] && m[3] !== m[1])) return [ref];
  const [a, b] = [Number(m[2]), Number(m[4])];
  return b < a || b - a > 200 ? [ref] : Array.from({ length: b - a + 1 }, (_, i) => `${m[1]}${a + i}`);
}

export function componentsFromBom(lines: ImportedLine[], existing: PcbComponent[]): PcbComponent[] {
  const all = [...existing], added: PcbComponent[] = [];
  for (const l of lines) {
    if (!l.partId) continue;
    const part = partOf(l.partId);
    for (const ref of l.refs) {
      const c = makeComponent(all, l.partId, {});
      if (ref && !all.some(x => x.ref === ref)) c.ref = ref;
      if (l.value) c.value = l.value;
      if (l.mpn && l.mpn !== part.mpn) c.mpn = l.mpn;
      if (l.manufacturer && l.manufacturer !== part.manufacturer) c.manufacturer = l.manufacturer;
      if (l.supplierPn) c.supplierPn = l.supplierPn;
      if (l.price !== undefined) c.price = l.price;
      all.push(c); added.push(c);
    }
  }
  return added;
}
