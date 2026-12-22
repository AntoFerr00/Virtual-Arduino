// PCB designer: from parts (or a BOM, or the simulator's circuit) to the files a fab needs.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Design, Layer, Pt } from './types.ts';
import { analyze, type Violation } from './analysis.ts';
import { autoroute } from './autoroute.ts';
import { arrange, boardSizeFor, placeBeside } from './placement.ts';
import { assemblyBomCsv, bomCsv, componentsFromBom, importBom, placementCsv, type ImportedLine } from './bom.ts';
import { designFromCircuit, dropOrphanTracks, pruneDangling, readDesign, removeComponents, transformComponents, writeDesign } from './edit.ts';
import { fabricationFiles, slug } from './gerber.ts';
import type { Assembly, SimCircuit } from './fromCircuit.ts';
import { parseKicadFootprint } from './kicadFootprint.ts';
import { CATEGORIES, PARTS } from './library/index.ts';
import { connectPins, makeComponent, renameNet, setPinNet, type PinRef } from './netlist.ts';
import { buildCustomBoard, type CustomBoard } from './simulate.ts';
import { TEMPLATES } from './templates.ts';
import { zip } from './zip.ts';
import BoardView, { type Focus, type Selection, type Tool, type Visibility } from './BoardView.tsx';
import Board3dView from './Board3dView.tsx';
import { BoardPanel, BomPanel, ChecksPanel, NetsPanel, PartPanel, PartsPanel } from './Panels.tsx';
import './pcb.css';

const STORAGE = 'virtual-arduino-pcb';

function initialDesign(): Design {
  try {
    const saved = localStorage.getItem(STORAGE);
    if (saved) return readDesign(saved);
  } catch { /* unreadable or blocked storage: start afresh */ }
  return TEMPLATES[0].make();
}

function download(name: string, data: string | Uint8Array, type: string) {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }));
  const a = document.createElement('a');
  a.href = url; a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  URL.revokeObjectURL(url);
}

interface History { past: Design[]; now: Design; future: Design[] }
type Dialog = { kind: 'new' } | { kind: 'simulator' } | { kind: 'bom'; lines: ImportedLine[]; file: string } | { kind: 'export' } | null;

export default function PcbDesigner({ active, getCircuit, onBack, onSimulate }: { active: boolean; getCircuit: () => SimCircuit | null; onBack: () => void; onSimulate: (board: CustomBoard) => void }) {
  const [history, setHistory] = useState<History>(() => ({ past: [], now: initialDesign(), future: [] }));
  const design = history.now;
  const [tool, setTool] = useState<Tool>('select');
  const [layer, setLayer] = useState<Layer>('F');
  const [visible, setVisible] = useState<Visibility>({ F: true, B: true, silk: true, pours: true, airwires: true });
  const [grid, setGrid] = useState(0.5);
  const [three, setThree] = useState(false);
  const [selection, setSelection] = useState<Selection>({ comps: [] });
  const [highlight, setHighlight] = useState<string | null>(null);
  const [focus, setFocus] = useState<Focus | null>(null);
  const [left, setLeft] = useState<'parts' | 'nets'>('parts');
  const [bottom, setBottom] = useState<'bom' | 'checks'>('bom');
  const [status, setStatus] = useState('');
  const [notes, setNotes] = useState<string[]>([]);
  const [busy, setBusy] = useState<{ text: string; share: number } | null>(null);
  const cancel = useRef(false);
  const [dialog, setDialog] = useState<Dialog>(null);

  const edit = useCallback((change: (d: Design) => Design) => {
    setHistory(h => {
      const next = change(h.now);
      return next === h.now ? h : { past: [...h.past.slice(-99), h.now], now: next, future: [] };
    });
  }, []);
  const undo = () => setHistory(h => (h.past.length ? { past: h.past.slice(0, -1), now: h.past[h.past.length - 1], future: [h.now, ...h.future] } : h));
  const redo = () => setHistory(h => (h.future.length ? { past: [...h.past, h.now], now: h.future[0], future: h.future.slice(1) } : h));

  // Prices and part numbers do not change the copper: only redo the analysis for what does.
  const placed = JSON.stringify(design.components.map(c => [c.id, c.ref, c.partId, c.footprint, c.value, c.x, c.y, c.rot, c.side, c.nets, c.dnp]));
  const analysis = useMemo(() => analyze(design), [placed, design.board, design.rules, design.tracks, design.vias, design.pours, design.customFootprints]);
  const errors = analysis.violations.filter(v => v.level === 'error').length;
  const warnings = analysis.violations.length - errors;
  const missing = analysis.airwires.length;

  useEffect(() => {
    const t = setTimeout(() => { try { localStorage.setItem(STORAGE, writeDesign(design)); } catch { /* storage full or blocked */ } }, 500);
    return () => clearTimeout(t);
  }, [design]);

  const load = (d: Design, messages: string[] = []) => { edit(() => d); setSelection({ comps: [] }); setHighlight(null); setNotes(messages); setThree(false); setTool('select'); };

  // --- parts ----------------------------------------------------------------------------------
  const addPart = (partId: string) => {
    const c = makeComponent(design.components, partId);
    edit(d => placeBeside(d, [c]));
    setSelection({ comps: [c.id] });
    setStatus(`${c.ref} added next to the board: drag it into place`);
  };
  const importFootprint = async (file: File) => {
    try {
      const fp = parseKicadFootprint(await file.text());
      const c = { ...makeComponent(design.components, 'CUSTOM'), footprint: fp.name, value: fp.name };
      edit(d => placeBeside({ ...d, customFootprints: { ...d.customFootprints, [fp.name]: fp } }, [c]));
      setSelection({ comps: [c.id] });
      setStatus(`${fp.name}: ${fp.pads.length} pads imported`);
    } catch (e) { alert(`Could not read ${file.name}: ${(e as Error).message}`); }
  };

  const ids = new Set(selection.comps);
  const rotate = () => edit(d => transformComponents(d, ids, c => (c.locked ? c : { ...c, rot: (c.rot + 90) % 360 })));
  const flip = () => edit(d => transformComponents(d, ids, c => (c.locked ? c : { ...c, side: c.side === 'F' ? 'B' : 'F' })));
  const remove = () => {
    if (selection.comps.length) edit(d => dropOrphanTracks(removeComponents(d, ids)));
    else if (selection.track) edit(d => { const net = d.tracks.find(t => t.id === selection.track)?.net; const next = { ...d, tracks: d.tracks.filter(t => t.id !== selection.track) }; return net ? pruneDangling(next, new Set([net])) : next; });
    else if (selection.via) edit(d => ({ ...d, vias: d.vias.filter(v => v.id !== selection.via) }));
    setSelection({ comps: [] });
  };

  useEffect(() => {
    if (!active || dialog || busy) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select')) return;
      const k = e.key.toLowerCase(), ctrl = e.ctrlKey || e.metaKey;
      if (ctrl && k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); }
      else if (ctrl && k === 'y') { e.preventDefault(); redo(); }
      else if (ctrl && k === 'a') { e.preventDefault(); setSelection({ comps: design.components.map(c => c.id) }); }
      else if (ctrl || e.altKey) return;
      else if (k === 'r' && selection.comps.length) rotate();
      else if (k === 'f' && selection.comps.length) flip();
      else if (k === 'delete' || k === 'backspace') remove();
      else if (k === 's') setTool('select');
      else if (k === 'c') setTool('connect');
      else if (k === 'x') setTool('route');
      else if (k === 'l' && tool !== 'route') setLayer(l => (l === 'F' ? 'B' : 'F'));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // --- automatic work -------------------------------------------------------------------------
  const runRouter = async (keep: boolean) => {
    if (!analysis.connections) { setStatus('Nothing to route: connect some pins first'); return; }
    cancel.current = false;
    setBusy({ text: 'Routing…', share: 0 });
    try {
      const result = await autoroute(design, {
        keep, isCancelled: () => cancel.current,
        onProgress: p => setBusy({ text: p.pass > 1 ? `Routing, pass ${p.pass}: ${p.conflicts} nets still in conflict` : `Routing: ${p.done} of ${p.total} nets`, share: p.pass > 1 ? 0.5 + p.pass / 80 : (p.done / p.total) * 0.5 }),
      });
      edit(d => ({ ...d, tracks: result.tracks, vias: result.vias }));
      const open = [...new Set(result.failed)];
      setNotes(open.length ? [`Could not route ${open.join(', ')}. Give the parts more room (or a bigger board), or draw these by hand with the Route tool.`] : []);
      setStatus(open.length ? `${open.length} nets left to route` : `Everything routed: ${result.tracks.length} segments, ${result.vias.length} vias`);
      if (open.length) setBottom('checks');
    } catch (e) { setStatus(`Routing failed: ${(e as Error).message}`); } finally { setBusy(null); }
  };
  const runArrange = async (d: Design = design): Promise<Design> => {
    setBusy({ text: 'Placing the parts…', share: 0 });
    try {
      let current = { ...d, tracks: [], vias: [] };
      let result = await arrange(current, share => setBusy({ text: 'Placing the parts…', share }));
      const fixed = d.components.some(c => c.partId === 'UNO-SHIELD');
      for (let i = 0; result.overlaps && !fixed && d !== design && i < 3; i++) { // new boards may grow
        current = { ...current, board: { ...current.board, w: Math.ceil((current.board.w * 1.15) / 5) * 5, h: Math.ceil((current.board.h * 1.15) / 5) * 5 } };
        result = await arrange(current, share => setBusy({ text: 'Placing the parts…', share }));
      }
      if (result.overlaps) setNotes(['Some parts overlap: the board is too small for them. Make it bigger and arrange again.']);
      return { ...current, components: result.components };
    } finally { setBusy(null); }
  };

  const fromSimulator = async (assembly: Assembly) => {
    setDialog(null);
    const sim = getCircuit();
    if (!sim) return;
    try {
      const { design: next, notes: messages } = designFromCircuit(sim, assembly);
      const placed = await runArrange(next);
      load(placed, messages);
      setStatus(`${placed.components.length} parts from the simulator. Next: check the placement, then Autoroute`);
    } catch (e) { alert(`Could not convert the circuit: ${(e as Error).message}`); }
  };

  const openBom = async (file: File) => {
    try { setDialog({ kind: 'bom', lines: importBom(await file.text()), file: file.name }); } catch (e) { alert(`Could not read ${file.name}: ${(e as Error).message}`); }
  };
  const acceptBom = (lines: ImportedLine[]) => {
    const added = componentsFromBom(lines, design.components);
    const skipped = lines.filter(l => !l.partId);
    edit(d => {
      const base = d.components.length ? d : { ...d, board: { ...d.board, ...boardSizeFor(d, added) } };
      return placeBeside(base, added);
    });
    setDialog(null); setBottom('bom'); setSelection({ comps: added.map(c => c.id) });
    setNotes([
      `${added.length} parts added next to the board. A BOM lists parts, not connections: join the pins with Connect, then use Arrange and Autoroute.`,
      ...(skipped.length ? [`Left out: ${skipped.map(l => l.refs.filter(Boolean).join(' ') || l.value || l.description).join(', ')}.`] : []),
    ]);
  };
  const openProject = async (file: File) => {
    try { load(readDesign(await file.text())); setStatus(`${file.name} opened`); } catch (e) { alert(`Could not open ${file.name}: ${(e as Error).message}`); }
  };

  const openViolation = (v: Violation) => {
    setThree(false);
    setSelection({ comps: v.comps ?? [] });
    if (v.at) setFocus({ at: v.at as Pt, key: Date.now() });
  };
  const one = selection.comps.length === 1 ? design.components.find(c => c.id === selection.comps[0]) : undefined;
  const selTrack = design.tracks.find(t => t.id === selection.track), selVia = design.vias.find(v => v.id === selection.via);
  const fileName = slug(design.name);

  return (
    <div className="pcb-app">
      <div className="toolbar">
        <button className="btn" style={{ background: '#4b5563' }} onClick={onBack} title="Back to the simulator">← Simulator</button>
        <div className="brand app-name" style={{ marginRight: 0 }}>PCB designer</div>
        <button className="btn" style={{ background: '#4b5563' }} onClick={() => setDialog({ kind: 'new' })}>New…</button>
        <label className="btn" style={{ background: '#4b5563' }}>Open<input type="file" accept=".json" hidden onChange={e => { const f = e.target.files?.[0]; if (f) openProject(f); e.target.value = ''; }} /></label>
        <button className="btn" style={{ background: '#4b5563' }} onClick={() => download(`${fileName}.pcb.json`, writeDesign(design), 'application/json')}>Save</button>
        <button className="btn" onClick={() => setDialog({ kind: 'simulator' })} title="Turn the circuit wired in the simulator into a board">From simulator</button>
        <label className="btn" title="Add the parts of a CSV bill of materials">Import BOM<input type="file" accept=".csv,.txt,.tsv" hidden onChange={e => { const f = e.target.files?.[0]; if (f) openBom(f); e.target.value = ''; }} /></label>
        <span style={{ marginLeft: 'auto' }} />
        <button className="btn" onClick={async () => { const placed = await runArrange(); edit(() => placed); setStatus('Parts arranged. The tracks were cleared: use Autoroute'); }} disabled={!design.components.length} title="Place the parts automatically (locked ones stay)">Arrange</button>
        <button className="btn" onClick={() => runRouter(false)} title="Draw all the tracks again from scratch">Autoroute</button>
        <button className="btn" onClick={() => runRouter(true)} disabled={!missing} title="Keep your tracks and draw only what is missing">Route missing</button>
        <button className="btn" style={{ background: '#7c3aed' }} onClick={() => onSimulate(buildCustomBoard(design, analysis))} disabled={!design.components.length} title="Run a sketch on this board, with its real circuit">Simulate</button>
        <button className="btn" style={{ background: '#15803d' }} onClick={() => setDialog({ kind: 'export' })}>Export…</button>
      </div>

      <div className="pcb-main">
        <aside className="pcb-side">
          <div className="pcb-tabs">
            <button className={left === 'parts' ? 'on' : ''} onClick={() => setLeft('parts')}>Parts</button>
            <button className={left === 'nets' ? 'on' : ''} onClick={() => setLeft('nets')}>Nets</button>
          </div>
          {left === 'parts' ? <PartsPanel onAdd={addPart} onImportFootprint={importFootprint} />
            : <NetsPanel design={design} analysis={analysis} highlight={highlight} onHighlight={setHighlight} edit={edit} onRename={(a, b) => { edit(d => renameNet(d, a, b)); if (highlight === a) setHighlight(b); }} />}
        </aside>

        <section className="pcb-center">
          <div className="pcb-tools">
            <div className="pcb-seg">
              {(['select', 'connect', 'route'] as Tool[]).map(t => (
                <button key={t} className={tool === t && !three ? 'on' : ''} onClick={() => { setTool(t); setThree(false); }} title={{ select: 'Select and move (S)', connect: 'Join two pins into a net (C)', route: 'Draw tracks by hand (X)' }[t]}>{{ select: 'Select', connect: 'Connect', route: 'Route' }[t]}</button>
              ))}
            </div>
            <div className="pcb-seg">
              {(['F', 'B'] as Layer[]).map(l => <button key={l} className={layer === l ? `on ${l}` : ''} onClick={() => setLayer(l)} title="Working layer (L)">{l === 'F' ? 'Top' : 'Bottom'}</button>)}
            </div>
            {([['pours', 'Pours'], ['silk', 'Silkscreen'], ['airwires', 'Unrouted']] as [keyof Visibility, string][]).map(([k, label]) => (
              <label key={k} className="pcb-check"><input type="checkbox" checked={visible[k]} onChange={e => setVisible(v => ({ ...v, [k]: e.target.checked }))} /> {label}</label>
            ))}
            <label className="pcb-check">Grid <select className="pcb-input" style={{ width: 70 }} value={grid} onChange={e => setGrid(Number(e.target.value))}>{[0.1, 0.25, 0.5, 1, 1.27, 2.54].map(g => <option key={g} value={g}>{g}</option>)}</select></label>
            <div className="pcb-seg" style={{ marginLeft: 'auto' }}>
              <button onClick={undo} disabled={!history.past.length} title="Ctrl+Z">↶</button>
              <button onClick={redo} disabled={!history.future.length} title="Ctrl+Y">↷</button>
              <button className={three ? '' : 'on'} onClick={() => setThree(false)}>2D</button>
              <button className={three ? 'on' : ''} onClick={() => setThree(true)}>3D</button>
            </div>
          </div>
          <div className="pcb-view">
            {three ? <Board3dView design={design} analysis={analysis} /> : (
              <BoardView
                design={design} analysis={analysis} tool={tool} layer={layer} onLayer={setLayer} visible={visible} selection={selection} onSelect={setSelection}
                highlight={highlight} focus={focus} grid={grid} onStatus={setStatus} active={active && !dialog && !busy}
                onMove={(moved, dx, dy) => edit(d => transformComponents(d, new Set(moved), c => ({ ...c, x: c.x + dx, y: c.y + dy })))}
                onConnect={(a: PinRef, b: PinRef) => { const r = connectPins(design, a, b); edit(() => r.design); setStatus(`Joined on net ${r.net}`); }}
                onRoute={(tracks, vias) => { edit(d => ({ ...d, tracks: [...d.tracks, ...tracks], vias: [...d.vias, ...vias] })); setStatus(`Track added on net ${(tracks[0] ?? vias[0]).net}`); }}
              />
            )}
            {notes.length > 0 && <div className="pcb-notes"><button onClick={() => setNotes([])}>×</button>{notes.map((n, i) => <p key={i}>{n}</p>)}</div>}
            {!design.components.length && !three && (
              <div className="pcb-empty">
                <h2>Design your own board</h2>
                <p>Start from the circuit you wired in the simulator, from a BOM, from a template, or add parts from the list on the left.</p>
                <button className="btn" onClick={() => setDialog({ kind: 'simulator' })}>From simulator</button>
                <button className="btn" onClick={() => setDialog({ kind: 'new' })}>Templates</button>
              </div>
            )}
            {busy && (
              <div className="pcb-busy"><div><b>{busy.text}</b><progress value={busy.share} max={1} />{busy.text.startsWith('Routing') && <button className="pcb-btn" onClick={() => { cancel.current = true; }}>Stop here</button>}</div></div>
            )}
          </div>
          <div className="pcb-status"><span>{status}</span><span>{design.board.w} × {design.board.h} mm · {analysis.connections - missing}/{analysis.connections} connections routed</span></div>
        </section>

        <aside className="pcb-side right">
          {one ? (
            <PartPanel key={one.id} design={design} comp={one} edit={edit} onRotate={rotate} onFlip={flip} onDelete={remove}
              onPlace={change => edit(d => transformComponents(d, new Set([one.id]), c => ({ ...c, ...change })))}
              onPinNet={(pad, net) => edit(d => dropOrphanTracks(setPinNet(d, { comp: one.id, pad }, net)))} />
          ) : selection.comps.length ? (
            <div className="pcb-form"><h3>{selection.comps.length} parts</h3><div className="pcb-row"><button className="pcb-btn" onClick={rotate}>⟲ Rotate</button><button className="pcb-btn" onClick={flip}>⇅ Flip</button><button className="pcb-btn danger" onClick={remove}>Delete</button></div></div>
          ) : selTrack || selVia ? (
            <div className="pcb-form">
              <h3>{selTrack ? 'Track' : 'Via'} <small>{(selTrack ?? selVia)!.net}</small></h3>
              {selTrack && <p>{selTrack.layer === 'F' ? 'Top' : 'Bottom'} layer, {selTrack.w} mm wide</p>}
              {selVia && <p>{selVia.dia} mm, {selVia.drill} mm drill</p>}
              <button className="pcb-btn danger" onClick={remove}>Delete</button>
              <button className="pcb-btn" onClick={() => { const net = (selTrack ?? selVia)!.net; edit(d => ({ ...d, tracks: d.tracks.filter(t => t.net !== net), vias: d.vias.filter(v => v.net !== net) })); setSelection({ comps: [] }); }}>Unroute the whole net</button>
            </div>
          ) : <BoardPanel design={design} edit={edit} />}
        </aside>
      </div>

      <footer className="pcb-bottom">
        <div className="pcb-tabs">
          <button className={bottom === 'bom' ? 'on' : ''} onClick={() => setBottom('bom')}>Bill of materials</button>
          <button className={bottom === 'checks' ? 'on' : ''} onClick={() => setBottom('checks')}>Checks {errors > 0 && <i className="err">{errors}</i>}{warnings > 0 && <i>{warnings}</i>}{!errors && !warnings && design.components.length > 0 && <i className="ok">✓</i>}</button>
        </div>
        <div className="pcb-bottom-body">
          {bottom === 'bom' ? <BomPanel design={design} edit={edit} onSelect={c => { setSelection({ comps: c }); setThree(false); }} /> : <ChecksPanel violations={design.components.length ? analysis.violations : []} onOpen={openViolation} />}
        </div>
      </footer>

      {dialog && (
        <div className="pcb-modal" onClick={e => { if (e.target === e.currentTarget) setDialog(null); }}>
          <div>
            <button className="pcb-close" onClick={() => setDialog(null)}>×</button>
            {dialog.kind === 'new' && <>
              <h2>New board</h2>
              {design.components.length > 0 && <p>The current board is replaced. You can go back with Undo.</p>}
              {TEMPLATES.map(t => <button key={t.id} className="pcb-choice" onClick={() => { setDialog(null); load(t.make()); setStatus(t.id === 'esp32s3' ? 'Parts placed and connected: press Autoroute' : `${t.name} created`); }}><b>{t.name}</b><span>{t.description}</span></button>)}
            </>}
            {dialog.kind === 'simulator' && <SimulatorDialog circuit={getCircuit()} replacing={design.components.length > 0} onChoose={fromSimulator} onBack={() => { setDialog(null); onBack(); }} />}
            {dialog.kind === 'bom' && <BomDialog lines={dialog.lines} file={dialog.file} onAccept={acceptBom} />}
            {dialog.kind === 'export' && <>
              <h2>Export</h2>
              {errors > 0 && <p className="pcb-bad">There {errors === 1 ? 'is 1 error' : `are ${errors} errors`} in the checks. A board made from these files would probably not work: fix {errors === 1 ? 'it' : 'them'} first.</p>}
              {!errors && warnings > 0 && <p className="pcb-warn">No errors, {warnings} {warnings === 1 ? 'warning' : 'warnings'}: read {warnings === 1 ? 'it' : 'them'} in the checks before ordering.</p>}
              {!errors && !warnings && <p className="pcb-ok">✓ The checks find no problems.</p>}
              <button className="pcb-choice" onClick={() => download(`${fileName}-gerber.zip`, zip(fabricationFiles(design, analysis)), 'application/zip')}><b>Gerber and drill files (.zip)</b><span>What any PCB manufacturer asks for: copper, solder mask, silkscreen, paste, outline and holes</span></button>
              <button className="pcb-choice" onClick={() => download(`${fileName}-bom.csv`, '\uFEFF' + bomCsv(design), 'text/csv')}><b>Bill of materials (.csv)</b><span>Full list with quantities, part numbers and costs, for {design.boards} boards</span></button>
              <button className="pcb-choice" onClick={() => { download(`${fileName}-assembly-bom.csv`, assemblyBomCsv(design), 'text/csv'); setTimeout(() => download(`${fileName}-placement.csv`, placementCsv(design), 'text/csv'), 300); }}><b>Assembly files (2 × .csv)</b><span>BOM and pick-and-place in the JLCPCB format, to have the parts soldered by the fab</span></button>
              <p className="pcb-hint">Before you pay, open the zip in the manufacturer's Gerber viewer and look at every layer. For assembly, also check the orientation of each part in their preview: polarity marks and rotations differ between libraries.</p>
            </>}
          </div>
        </div>
      )}
    </div>
  );
}

function SimulatorDialog({ circuit, replacing, onChoose, onBack }: { circuit: SimCircuit | null; replacing: boolean; onChoose: (a: Assembly) => void; onBack: () => void }) {
  const parts = circuit?.components.filter(c => c.type !== 'Breadboard').length ?? 0;
  if (!parts) return <><h2>From the simulator</h2><p>There is no circuit in the simulator yet. Wire one there, or load an example such as <code>esp_test.json</code>, then come back.</p><button className="btn" onClick={onBack}>Open the simulator</button></>;
  return (
    <>
      <h2>From the simulator</h2>
      <p>{parts} parts and {circuit!.wires.length} wires become a board with the same connections. Breadboards disappear; motors, displays and batteries become connectors.{replacing ? ' The current board is replaced (Undo brings it back).' : ''}</p>
      <button className="pcb-choice" onClick={() => onChoose('smd')}><b>Surface-mount parts</b><span>Smaller board. For assembly by the fab, or soldering with hot air</span></button>
      <button className="pcb-choice" onClick={() => onChoose('tht')}><b>Through-hole parts</b><span>Bigger, easy to solder by hand with an iron</span></button>
    </>
  );
}

function BomDialog({ lines, file, onAccept }: { lines: ImportedLine[]; file: string; onAccept: (l: ImportedLine[]) => void }) {
  const [rows, setRows] = useState(lines);
  const count = rows.reduce((s, r) => s + (r.partId ? r.refs.length : 0), 0);
  const unmatched = rows.filter(r => !r.partId).length;
  return (
    <>
      <h2>Import {file}</h2>
      <p>Check the part chosen for each line: it decides the footprint.{unmatched > 0 && <span className="pcb-warn"> {unmatched} {unmatched === 1 ? 'line has' : 'lines have'} no match: pick one, or leave it out.</span>}</p>
      <div className="pcb-scroll">
        <table className="pcb-table">
          <thead><tr><th>References</th><th>Qty</th><th>Value</th><th>Package</th><th>MPN</th><th>Library part</th></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={r.partId ? '' : 'miss'}>
                <td>{r.refs.filter(Boolean).join(', ') || '-'}</td><td>{r.refs.length}</td><td>{r.value || r.description}</td><td>{r.footprint}</td><td>{r.mpn}</td>
                <td>
                  <select className="pcb-input" style={{ width: 230 }} value={r.partId ?? ''} onChange={e => setRows(rows.map((x, k) => (k === i ? { ...x, partId: e.target.value || null } : x)))}>
                    <option value="">leave out</option>
                    {CATEGORIES.map(cat => <optgroup key={cat} label={cat}>{Object.values(PARTS).filter(p => p.category === cat).map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>)}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button className="btn" disabled={!count} onClick={() => onAccept(rows)}>Add {count} parts</button>
    </>
  );
}
