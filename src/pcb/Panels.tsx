// Side and bottom panels of the PCB designer.
import { useMemo, useState } from 'react';
import type { Design, DesignRules, Layer, PcbComponent } from './types.ts';
import type { Analysis, Violation } from './analysis.ts';
import { bomCost, bomRows, suggestPart, type BomRow } from './bom.ts';
import { CATEGORIES, footprintOf, PARTS, partOf } from './library/index.ts';
import { isPower, netsOf, pinName } from './netlist.ts';

type Edit = (change: (d: Design) => Design) => void;

// Text field that commits on Enter or when it loses the focus, so typing is one undo step.
export function Field({ value, onCommit, type = 'text', list, placeholder, width, title }: { value: string | number; onCommit: (v: string) => void; type?: string; list?: string; placeholder?: string; width?: number | string; title?: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => { if (draft !== null && draft !== String(value)) onCommit(draft.trim()); setDraft(null); };
  return (
    <input
      className="pcb-input" type={type} list={list} placeholder={placeholder} title={title} style={{ width }} step="any"
      value={draft ?? String(value)} onChange={e => setDraft(e.target.value)} onBlur={commit}
      onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { setDraft(null); e.stopPropagation(); } }}
    />
  );
}
const NumberField = ({ value, min, max, onCommit, width }: { value: number; min?: number; max?: number; onCommit: (v: number) => void; width?: number }) => (
  <Field type="number" width={width} value={Math.round(value * 1000) / 1000} onCommit={v => { const n = parseFloat(v.replace(',', '.')); if (Number.isFinite(n)) onCommit(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n))); }} />
);

export function PartsPanel({ onAdd, onImportFootprint }: { onAdd: (partId: string) => void; onImportFootprint: (file: File) => void }) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const match = (id: string) => { const p = PARTS[id]; return `${p.id} ${p.name} ${p.description ?? ''} ${p.mpn ?? ''} ${p.category}`.toLowerCase().includes(q); };
  return (
    <div className="pcb-list">
      <input className="pcb-input" placeholder="Search parts…" value={query} onChange={e => setQuery(e.target.value)} />
      {CATEGORIES.map(cat => {
        const items = Object.values(PARTS).filter(p => p.category === cat && (!q || match(p.id)));
        if (!items.length) return null;
        return (
          <details key={`${cat}${q ? 'q' : ''}`} open={!!q || cat === 'Microcontrollers' || cat === 'Passives'}>
            <summary>{cat}</summary>
            {items.map(p => (
              <button key={p.id} className="pcb-item" onClick={() => onAdd(p.id)} title={[p.description, p.note].filter(Boolean).join('\n\n') || p.name}>
                <span>{p.name}</span>{p.description && <small>{p.description}</small>}
              </button>
            ))}
          </details>
        );
      })}
      <label className="pcb-item pcb-file" title="Footprints in this format can be downloaded from most distributors (SnapEDA, Ultra Librarian, Mouser…)">
        <span>+ Import a KiCad footprint</span><small>.kicad_mod file, for parts not listed here</small>
        <input type="file" accept=".kicad_mod" hidden onChange={e => { const f = e.target.files?.[0]; if (f) onImportFootprint(f); e.target.value = ''; }} />
      </label>
    </div>
  );
}

export function NetsPanel({ design, analysis, highlight, onHighlight, onRename, edit }: { design: Design; analysis: Analysis; highlight: string | null; onHighlight: (net: string | null) => void; onRename: (from: string, to: string) => void; edit: Edit }) {
  const nets = netsOf(design);
  const open = new Map<string, number>();
  for (const w of analysis.airwires) open.set(w.net, (open.get(w.net) ?? 0) + 1);
  const refs = new Map(design.components.map(c => [c.id, c]));
  if (!nets.length) return <p className="pcb-hint">No nets yet. Use the <b>Connect</b> tool and click two pads, or type a net name in the pin table of a part.</p>;
  return (
    <div className="pcb-list">
      {nets.map(n => (
        <div key={n.name} className={`pcb-net ${highlight === n.name ? 'on' : ''}`}>
          <div className="pcb-net-head">
            <button className="pcb-eye" onClick={() => onHighlight(highlight === n.name ? null : n.name)} title="Highlight on the board">◉</button>
            <Field value={n.name} onCommit={v => { if (v) onRename(n.name, v); }} title="Rename. Using the name of another net joins the two" />
            <button className={`pcb-tag ${isPower(design, n.name) ? 'power' : ''}`} title="Power nets get wider tracks. Click to change" onClick={() => edit(d => ({ ...d, netClass: { ...d.netClass, [n.name]: isPower(d, n.name) ? 'signal' : 'power' } }))}>{isPower(design, n.name) ? 'power' : 'signal'}</button>
          </div>
          <small>{open.get(n.name) ? <span className="pcb-warn">{open.get(n.name)} to route · </span> : ''}{n.pins.map(p => { const c = refs.get(p.comp)!; return `${c.ref}.${pinName(c, p.pad)}`; }).join(', ')}</small>
        </div>
      ))}
    </div>
  );
}

const RULE_LABELS: [keyof DesignRules, string][] = [
  ['trackWidth', 'Signal track'], ['powerWidth', 'Power track'], ['clearance', 'Clearance'], ['viaDia', 'Via diameter'], ['viaDrill', 'Via drill'], ['edgeClearance', 'Copper to edge'], ['pourClearance', 'Pour clearance'],
];

export function BoardPanel({ design, edit }: { design: Design; edit: Edit }) {
  const nets = netsOf(design).map(n => n.name);
  const pourable = [...new Set([design.pours.F, design.pours.B, ...nets].filter(Boolean))];
  return (
    <div className="pcb-form">
      <h3>Board</h3>
      <label>Name<Field value={design.name} onCommit={v => edit(d => ({ ...d, name: v || 'My board' }))} /></label>
      <label>Width (mm)<NumberField value={design.board.w} min={5} max={400} onCommit={w => edit(d => ({ ...d, board: { ...d.board, w } }))} /></label>
      <label>Height (mm)<NumberField value={design.board.h} min={5} max={400} onCommit={h => edit(d => ({ ...d, board: { ...d.board, h } }))} /></label>
      <label>Corner radius<NumberField value={design.board.radius} min={0} max={50} onCommit={radius => edit(d => ({ ...d, board: { ...d.board, radius } }))} /></label>
      {(['F', 'B'] as Layer[]).map(l => (
        <label key={l}>{l === 'F' ? 'Top' : 'Bottom'} copper pour
          <select className="pcb-input" value={design.pours[l]} onChange={e => edit(d => ({ ...d, pours: { ...d.pours, [l]: e.target.value } }))}>
            <option value="">none</option>
            {pourable.map(n => <option key={n}>{n}</option>)}
          </select>
        </label>
      ))}
      <h3>Rules (mm)</h3>
      {RULE_LABELS.map(([k, label]) => <label key={k}>{label}<NumberField value={design.rules[k]} min={0.05} max={10} onCommit={v => edit(d => ({ ...d, rules: { ...d.rules, [k]: v } }))} /></label>)}
      <p className="pcb-hint">Two copper layers. The defaults suit the standard process of low-cost fabs; check the limits of yours before going smaller.</p>
    </div>
  );
}

export function PartPanel({ design, comp, edit, onPlace, onPinNet, onRotate, onFlip, onDelete }: { design: Design; comp: PcbComponent; edit: Edit; onPlace: (change: Partial<PcbComponent>) => void; onPinNet: (pad: string, net: string) => void; onRotate: () => void; onFlip: () => void; onDelete: () => void }) {
  const part = partOf(comp.partId);
  const auto = suggestPart(comp);
  const set = (change: Partial<PcbComponent>) => edit(d => ({ ...d, components: d.components.map(c => (c.id === comp.id ? { ...c, ...change } : c)) }));
  const pads = useMemo(() => [...new Set(footprintOf(design, comp.footprint).pads.filter(p => p.num && p.cu.length).map(p => p.num))], [design.customFootprints, comp.footprint]);
  const mpnHint = auto?.mpn ?? part.mpn ?? '';
  return (
    <div className="pcb-form">
      <h3>{comp.ref} <small>{part.id === 'CUSTOM' ? comp.footprint : part.name}</small></h3>
      <div className="pcb-row">
        <button className="pcb-btn" onClick={onRotate} title="R">⟲ Rotate</button>
        <button className="pcb-btn" onClick={onFlip} title="F">⇅ {comp.side === 'F' ? 'Top' : 'Bottom'}</button>
        <button className="pcb-btn danger" onClick={onDelete} title="Del">Delete</button>
      </div>
      {part.note && <p className="pcb-note">{part.note}</p>}
      <label>Reference<Field value={comp.ref} onCommit={ref => { if (ref) set({ ref }); }} /></label>
      <label>Value<Field value={comp.value} onCommit={value => set({ value })} /></label>
      <label>X / Y (mm)<span className="pcb-row"><NumberField width={64} value={comp.x} onCommit={x => onPlace({ x })} /><NumberField width={64} value={comp.y} onCommit={y => onPlace({ y })} /></span></label>
      <label>Angle<NumberField value={comp.rot} onCommit={rot => onPlace({ rot: ((rot % 360) + 360) % 360 })} /></label>
      <label className="pcb-check"><input type="checkbox" checked={!!comp.locked} onChange={e => set({ locked: e.target.checked })} /> Locked in place</label>
      <h3>Pins</h3>
      <datalist id="pcb-nets">{netsOf(design).map(n => <option key={n.name} value={n.name} />)}</datalist>
      <div className="pcb-pins">
        {pads.map(p => (
          <div key={p}><b>{p}</b><span title={pinName(comp, p)}>{pinName(comp, p) === p ? '' : pinName(comp, p)}</span><Field list="pcb-nets" placeholder="no net" value={comp.nets[p] ?? ''} onCommit={v => onPinNet(p, v)} /></div>
        ))}
      </div>
      <h3>To buy</h3>
      <label>MPN<Field value={comp.mpn ?? ''} placeholder={mpnHint || 'part number'} onCommit={v => set({ mpn: v || undefined })} /></label>
      <label>Maker<Field value={comp.manufacturer ?? ''} placeholder={auto?.manufacturer ?? part.manufacturer ?? ''} onCommit={v => set({ manufacturer: v || undefined })} /></label>
      <label>Supplier code<Field value={comp.supplierPn ?? ''} placeholder="e.g. LCSC C…" onCommit={v => set({ supplierPn: v || undefined })} /></label>
      <label className="pcb-check"><input type="checkbox" checked={!!comp.dnp} onChange={e => set({ dnp: e.target.checked })} /> Do not populate</label>
    </div>
  );
}

export function BomPanel({ design, edit, onSelect }: { design: Design; edit: Edit; onSelect: (ids: string[]) => void }) {
  const rows = bomRows(design);
  const { perBoard, missing } = bomCost(rows);
  const set = (row: BomRow, change: Partial<PcbComponent>) => edit(d => ({ ...d, components: d.components.map(c => (row.ids.includes(c.id) ? { ...c, ...change } : c)) }));
  const total = rows.reduce((s, r) => s + (r.dnp ? 0 : r.refs.length), 0);
  if (!rows.length) return <p className="pcb-hint">The bill of materials fills in as you add parts. You can also start from an existing one with <b>Import BOM</b>.</p>;
  return (
    <>
      <div className="pcb-bom-head">
        <span>{total} {total === 1 ? 'part' : 'parts'}, {rows.filter(r => !r.dnp).length} different</span>
        <label>Boards <NumberField width={64} value={design.boards} min={1} max={100000} onCommit={v => edit(d => ({ ...d, boards: Math.round(v) }))} /></label>
        <span><b>{perBoard.toFixed(2)}</b> per board · <b>{(perBoard * design.boards).toFixed(2)}</b> in total{missing ? <em> ({missing} {missing === 1 ? 'line has' : 'lines have'} no price)</em> : ''}</span>
      </div>
      <table className="pcb-table">
        <thead><tr><th>References</th><th>Qty</th><th>Value</th><th>Description</th><th>Package</th><th>MPN</th><th>Maker</th><th>Supplier code</th><th>Unit price</th><th>Total</th><th title="Do not populate">DNP</th></tr></thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.key} className={r.dnp ? 'off' : ''}>
              <td><button className="pcb-link" onClick={() => onSelect(r.ids)}>{r.refs.join(', ')}</button></td>
              <td>{r.refs.length}</td><td>{r.value}</td><td>{r.name}</td><td title={r.pkg}>{r.pkg}</td>
              <td><Field value={r.mpn} placeholder="to choose" onCommit={v => set(r, { mpn: v || undefined })} /></td>
              <td><Field value={r.manufacturer} onCommit={v => set(r, { manufacturer: v || undefined })} /></td>
              <td><Field value={r.supplierPn} onCommit={v => set(r, { supplierPn: v || undefined })} /></td>
              <td><Field type="number" width={80} value={r.price ?? ''} onCommit={v => { const n = parseFloat(v.replace(',', '.')); set(r, { price: Number.isFinite(n) && n >= 0 ? n : undefined }); }} /></td>
              <td>{r.price === undefined || r.dnp ? '' : (r.price * r.refs.length).toFixed(2)}</td>
              <td><input type="checkbox" checked={r.dnp} onChange={e => set(r, { dnp: e.target.checked })} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

export function ChecksPanel({ violations, onOpen }: { violations: Violation[]; onOpen: (v: Violation) => void }) {
  if (!violations.length) return <p className="pcb-hint pcb-ok">✓ No problems: every connection is routed and all rules are respected.</p>;
  return (
    <div className="pcb-checks">
      {violations.slice(0, 300).map((v, i) => (
        <button key={i} className={v.level} onClick={() => onOpen(v)}><b>{v.level === 'error' ? '✕' : '!'} {v.rule}</b> {v.text}</button>
      ))}
      {violations.length > 300 && <p className="pcb-hint">…and {violations.length - 300} more</p>}
    </div>
  );
}
