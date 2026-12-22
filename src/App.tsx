import { lazy, useState, useEffect, useRef, useMemo, type MutableRefObject } from 'react';
import Editor from '@monaco-editor/react';
import Board3D from './Board3D';
import { BOARDS, BoardDef, BoardId, CUSTOM_BOARD, boardOf } from './boards';
import { CircuitSimulator, SimOutput, PinDrive, SimWarning, displayNames } from './circuit/simulator';
import { PIN_MODE } from './circuit/board';
import { DEFAULT_VALUES } from './circuit/components';
import { CustomBoardPanel, PropertiesPanel, WarningsPanel, WirePanel, visualSignature, useBuzzerSound } from './CircuitPanels';
import { endpointKind, defaultWireColor } from './wireColors';
import type { SimCircuit } from './pcb/fromCircuit.ts';
import type { CustomBoard } from './pcb/simulate.ts';

const SimBoard = lazy(() => import('./pcb/SimBoard.tsx'));

declare global {
  interface Window {
    electronAPI: any;
  }
}

export type CompType = 'LED' | 'Button' | 'Resistor' | 'Capacitor' | 'Inductor' | 'Diode' | 'Transistor' | 'Potentiometer' | 'Switch' | 'Buzzer' | 'Servo' | 'Motor' | 'OLED' | 'Breadboard'
  | 'LiPo' | 'ESC' | 'IMU' | 'ELRS'
  | 'FSR' | 'NeoPixel' | 'Vibro'
  | OnBoardType;

// Parts that only exist soldered on a board made in the PCB designer.
export type OnBoardType = 'Mcu' | 'UsbPort' | 'Regulator' | 'Charger' | 'Mosfet' | 'Pixel' | 'Fuse' | 'UsbUart';

export interface ExternalComponent {
  id: string;
  type: CompType;
  x: number;
  z: number;
  state: number; // User input: Button/Switch 0 or 1, Potentiometer 0-255.
  value?: string; // Resistance/capacitance/inductance, or LED colour
  damaged?: boolean; // burnt out by the circuit simulation
  damageNote?: string;
  // Parts of a custom board:
  name?: string; // reference designator (R1, U2...)
  spec?: { pMax?: number; vMax?: number; polarised?: boolean }; // ratings of the actual package
}

export interface Wire {
  id: string;
  startCompId: string;
  startPinId: string;
  endCompId: string;
  endPinId: string;
  color?: string; // insulation colour; missing in older circuit files (then picked by convention)
}

// What is on the bench around a main board. The one around the designed board and the one around the
// ready-made boards are kept apart, so trying a design does not disturb the circuit wired before.
interface Bench { boardId: BoardDef['id']; components: ExternalComponent[]; wires: Wire[]; code: string }
type PartState = Pick<ExternalComponent, 'damaged' | 'damageNote'> & { state?: number };

function customDef(c: CustomBoard): BoardDef {
  const size = Math.max(c.design.board.w, c.design.board.h) / 10;
  return { id: CUSTOM_BOARD, name: c.name, electrical: c.electrical, pins: c.pins, Model: SimBoard, camera: [0, size + 2.5, size * 1.15 + 3.5], defaultCode: c.example };
}

// circuitRef: the PCB designer reads the current circuit from here.
// simulateRef: the PCB designer hands over the board to simulate here.
function App({ circuitRef, simulateRef, onOpenPcb }: { circuitRef: MutableRefObject<SimCircuit | null>; simulateRef: MutableRefObject<((board: CustomBoard) => void) | null>; onOpenPcb: () => void }) {
  // Main board: what the sketch is compiled for and what the circuit is wired to.
  const [boardId, setBoardId] = useState<BoardDef['id']>('unoq');
  const [custom, setCustom] = useState<CustomBoard | null>(null);
  const customBoard = useMemo(() => custom && customDef(custom), [custom]);
  const board = boardId === CUSTOM_BOARD ? customBoard ?? BOARDS.unoq : BOARDS[boardId];
  const active = boardId === CUSTOM_BOARD ? custom : null; // the designed board, while it is on the bench
  const activeRef = useRef(active);
  useEffect(() => { activeRef.current = active; }, [active]);
  const boardRef = useRef(board);
  useEffect(() => { boardRef.current = board; }, [board]);

  const [code, setCode] = useState(board.defaultCode);
  const [output, setOutput] = useState('');
  const [isRunning, setIsRunning] = useState(false);
  
  // Hardware States
  const [ledState, setLedState] = useState(0);
  const [matrixFrame, setMatrixFrame] = useState<number[][]>(Array(8).fill(Array(13).fill(0)));
  const [rgb1, setRgb1] = useState([0,0,0]);
  const [rgb2, setRgb2] = useState([0,0,0]);
  const [rgb3, setRgb3] = useState([0,0,0]);
  const [rgb4, setRgb4] = useState([0,0,0]);

  // Circuit States
  const [components, setComponents] = useState<ExternalComponent[]>([]);
  const [wires, setWires] = useState<Wire[]>([]);
  // Parts soldered on the designed board: the design gives them, only their state changes here.
  const [partStates, setPartStates] = useState<Record<string, PartState>>({});
  const soldered = useMemo(() => active?.parts.map(p => ({ ...p, ...partStates[p.id] })) ?? [], [active, partStates]);
  const everyPart = useMemo(() => [...soldered, ...components], [soldered, components]);
  const otherBench = useRef<Bench | null>(null); // of the designed board or of the ready-made ones, whichever is not in use
  const [selectedCompId, setSelectedCompId] = useState<string | null>(null);
  const [compToDelete, setCompToDelete] = useState<string | null>(null);
  const [selectedWireId, setSelectedWireId] = useState<string | null>(null);
  
  // To keep track of states synchronously for the IPC closure without dependency hell
  const everyWire = useMemo(() => [...(active?.wires ?? []), ...wires], [active, wires]);
  const wiresRef = useRef<Wire[]>(everyWire);
  useEffect(() => { wiresRef.current = everyWire; }, [everyWire]);

  const componentsRef = useRef<ExternalComponent[]>(everyPart);
  useEffect(() => { componentsRef.current = everyPart; }, [everyPart]);

  // With the designed board on the bench this stays the circuit wired before it.
  if (!active) circuitRef.current = { boardId, electrical: board.electrical, pinLabel: id => board.pins.find(p => p.id === id)?.label ?? '', components, wires };

  // Electrical simulation state (refs: read by the simulation loop and the IPC handler)
  const [sim, setSim] = useState<SimOutput | null>(null);
  const runningRef = useRef(false);
  const pinDrivesRef = useRef(new Map<number, PinDrive>());
  const lastSentRef = useRef(new Map<number, string>());
  const lastBusRef = useRef(''); // I2C addresses last sent to the sketch
  const readySentRef = useRef(false); // the sketch's setup() waits for the first full state
  const pixelsRef = useRef(new Map<number, number[]>()); // NeoPixel frames sent by the sketch, by GPIO
  const i2cPinsRef = useRef<{ sda: number; scl: number } | undefined>(); // given to Wire.begin(sda, scl)
  // Designed boards: the sketch's process follows the simulated microcontroller (supply, reset).
  const sketchRef = useRef<'none' | 'held' | 'live'>('none');
  const [writeWithoutOutput, setWriteWithoutOutput] = useState<number[]>([]);

  const consoleEndRef = useRef<HTMLDivElement>(null);

  // Electron preload or, in the browser, the dev-server bridge (src/webRunner.ts).
  useEffect(() => {
    if (!window.electronAPI) return;
    const unsubscribeConsole = window.electronAPI.onConsoleOutput((newOutput: string) => {
      setOutput(prev => prev + newOutput);
    });

    const unsubscribeIpc = window.electronAPI.onIpcMessage((msg: any) => {
      if (sketchRef.current === 'held') return; // sent before the microcontroller stopped
      if (msg.action === 'wire') { i2cPinsRef.current = { sda: msg.sda, scl: msg.scl }; return; }
      const maxGpio = boardRef.current.electrical.maxGpio;
      if (msg.action === 'pinMode' && msg.pin <= maxGpio) {
        const prev = pinDrivesRef.current.get(msg.pin);
        pinDrivesRef.current.set(msg.pin, { mode: msg.mode, duty: prev?.duty ?? 0, freq: prev?.freq });
        lastSentRef.current.delete(msg.pin); // the sketch waits for the level in the new mode
      }
      if ((msg.action === 'digitalWrite' || msg.action === 'analogWrite') && msg.pin <= maxGpio) {
        // Header pins: hand the new level to the circuit simulation.
        const prev = pinDrivesRef.current.get(msg.pin) ?? { mode: PIN_MODE.INPUT, duty: 0 };
        if (msg.action === 'analogWrite') {
          // `duty` (exact) comes with LEDC outputs, whose pulse width servos and ESCs read.
          const duty = typeof msg.duty === 'number' ? msg.duty : msg.value / 255;
          pinDrivesRef.current.set(msg.pin, { mode: PIN_MODE.OUTPUT, duty: Math.min(1, Math.max(0, duty)), freq: msg.freq });
        } else {
          pinDrivesRef.current.set(msg.pin, { ...prev, duty: msg.value ? 1 : 0 });
          if (prev.mode !== PIN_MODE.OUTPUT) setWriteWithoutOutput(w => (w.includes(msg.pin) ? w : [...w, msg.pin]));
        }
      }
      if (msg.action === 'digitalWrite' || msg.action === 'analogWrite') {
        const val = msg.action === 'digitalWrite' ? (msg.value ? 255 : 0) : msg.value;

        if (msg.pin === 13) setLedState(msg.value);
        else if (boardRef.current.id === 'nanoesp32') {
          // Nano ESP32 RGB LED on D14 (red), D15 (green), D16 (blue): active LOW
          const channel = msg.pin - 14;
          if (channel >= 0 && channel <= 2) setRgb1(r => r.map((c, i) => (i === channel ? 255 - val : c)));
        }
        else if (msg.pin === 141) setRgb1(r => [val, r[1], r[2]]);
        else if (msg.pin === 142) setRgb1(r => [r[0], val, r[2]]);
        else if (msg.pin === 160) setRgb1(r => [r[0], r[1], val]);
        else if (msg.pin === 139) setRgb2(r => [val, r[1], r[2]]);
        else if (msg.pin === 140) setRgb2(r => [r[0], val, r[2]]);
        else if (msg.pin === 147) setRgb2(r => [r[0], r[1], val]);
        else if (msg.pin === 210) setRgb3(r => [val, r[1], r[2]]);
        else if (msg.pin === 211) setRgb3(r => [r[0], val, r[2]]);
        else if (msg.pin === 212) setRgb3(r => [r[0], r[1], val]);
        else if (msg.pin === 213) setRgb4(r => [val, r[1], r[2]]);
        else if (msg.pin === 214) setRgb4(r => [r[0], val, r[2]]);
        else if (msg.pin === 215) setRgb4(r => [r[0], r[1], val]);
      }
      else if (msg.action === 'matrix') {
        setMatrixFrame(msg.frame);
      }
      else if (msg.action === 'neopixel' && Array.isArray(msg.pixels)) {
        // Shown by the WS2812B strips whose DIN the simulation finds wired to this pin.
        pixelsRef.current.set(msg.pin, msg.pixels);
      }
    });
    return () => {
      unsubscribeConsole?.();
      unsubscribeIpc?.();
    };
  }, []);

  // Circuit simulation loop: solves the circuit ~50 times a second, burns overloaded parts,
  // and feeds the resulting input-pin levels back to the running sketch.
  useEffect(() => {
    const simulator = new CircuitSimulator();
    const labelCache = new Map<BoardDef, Map<string, string>>();
    const pinLabel = (id: string) => {
      const b = boardRef.current;
      let labels = labelCache.get(b);
      if (!labels) { labels = new Map(b.pins.map(p => [p.id, p.label])); labelCache.set(b, labels); }
      return labels.get(id) ?? '';
    };
    let last = performance.now();
    let lastPublish = 0;
    let lastSignature = '';
    const timer = setInterval(() => {
      const now = performance.now();
      const elapsed = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const out = simulator.step({
        board: boardRef.current.electrical,
        components: componentsRef.current,
        wires: wiresRef.current,
        pinLabel,
        pins: pinDrivesRef.current,
        running: runningRef.current,
        pixels: pixelsRef.current,
        i2c: i2cPinsRef.current,
      }, elapsed);

      // A designed board's sketch starts when its microcontroller does, and stops with it.
      if (sketchRef.current === 'held' && out.mcu === 'run') {
        clearPins();
        sketchRef.current = 'live';
        window.electronAPI.startSketch();
      } else if (sketchRef.current === 'live' && out.mcu && out.mcu !== 'run') {
        sketchRef.current = 'held';
        window.electronAPI.haltSketch();
        clearPins();
        setOutput(prev => prev + `> ${boardRef.current.electrical.mcu?.name}: ${out.mcu === 'off' ? 'power lost' : 'reset'}\n`);
      }

      if (out.burnt.length) {
        const onBoard = out.burnt.filter(b => activeRef.current?.parts.some(p => p.id === b.id));
        if (onBoard.length) setPartStates(prev => ({ ...prev, ...Object.fromEntries(onBoard.map(b => [b.id, { ...prev[b.id], damaged: true, damageNote: b.reason }])) }));
        setComponents(prev => prev.map(c => {
          const b = out.burnt.find(x => x.id === c.id);
          return b ? { ...c, damaged: true, damageNote: b.reason } : c;
        }));
      }

      if (runningRef.current && window.electronAPI && sketchRef.current !== 'held') {
        const sent = lastSentRef.current;
        for (const [pinStr, r] of Object.entries(out.pins)) {
          const pin = Number(pinStr);
          if ((pinDrivesRef.current.get(pin)?.mode ?? PIN_MODE.INPUT) === PIN_MODE.OUTPUT) continue;
          const state = `${r.digital}:${r.analog}`;
          if (sent.get(pin) !== state) {
            sent.set(pin, state);
            window.electronAPI.sendInput({ pin, val: r.digital, analog: r.analog });
          }
        }
        for (const pin of [...sent.keys()]) {
          if (!(pin in out.pins)) { // no longer wired
            sent.delete(pin);
            window.electronAPI.sendInput({ pin, val: 0, analog: 0 });
          }
        }
        // I2C devices that are powered and wired to A4/A5 answer on the bus.
        const bus = [...new Set(Object.values(out.comps).flatMap(r => r.i2c ?? []))].sort((a, b) => a - b);
        const busState = bus.join(',');
        if (lastBusRef.current !== busState) {
          lastBusRef.current = busState;
          window.electronAPI.sendInput({ i2c: bus });
        }
        if (!readySentRef.current) {
          readySentRef.current = true;
          window.electronAPI.sendInput({ ready: 1 });
        }
      }

      const signature = visualSignature(out);
      if (signature !== lastSignature || now - lastPublish > 250) {
        lastSignature = signature;
        lastPublish = now;
        setSim(out);
      }
    }, 20);
    return () => clearInterval(timer);
  }, []);

  useBuzzerSound(sim, everyPart);

  useEffect(() => {
    if (consoleEndRef.current) {
      consoleEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [output]);

  const clearPins = () => {
    pinDrivesRef.current = new Map();
    pixelsRef.current = new Map();
    i2cPinsRef.current = undefined;
    lastSentRef.current = new Map();
    lastBusRef.current = '';
    readySentRef.current = false;
    setWriteWithoutOutput([]);
  };

  const handleRun = async () => {
    if (isRunning) return;
    if (active && !active.target) { setOutput('> This board has no microcontroller, so there is no sketch to run. Its circuit is simulated all the same.\n'); return; }
    setOutput('');
    clearPins();
    sketchRef.current = active?.electrical.mcu ? 'held' : 'none';
    runningRef.current = true;
    setIsRunning(true);
    if (window.electronAPI) {
      const hold = sketchRef.current === 'held';
      sketchRef.current = 'none'; // nothing to start until it is compiled
      const res = await window.electronAPI.compileAndRun(code, active?.target ?? boardId, hold);
      if (res.cancelled) return; // stopped while compiling: handleStop has done the rest
      if (!res.success) {
        runningRef.current = false;
        setIsRunning(false);
      } else {
        // Inputs sent while g++ was compiling were dropped (no process yet): forget them so the
        // next simulation tick re-sends every input pin, including ones that never change.
        lastSentRef.current = new Map();
        lastBusRef.current = '';
        readySentRef.current = false;
        if (hold) sketchRef.current = 'held';
      }
    }
  };

  const handleStop = async () => {
    if (!isRunning) return;
    if (window.electronAPI) {
      await window.electronAPI.stopRun();
    }
    runningRef.current = false;
    sketchRef.current = 'none';
    clearPins();
    setIsRunning(false);
    setLedState(0);
    setMatrixFrame(Array(8).fill(Array(13).fill(0)));
    setRgb1([0,0,0]); setRgb2([0,0,0]); setRgb3([0,0,0]); setRgb4([0,0,0]);
  };

  const handleSaveFile = () => {
    const blob = new Blob([code], { type: 'text/plain' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'sketch.ino';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleUploadFile = (e: any) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = (event) => {
        if (event.target?.result) {
          setCode(event.target.result as string);
        }
      };
      reader.readAsText(file);
    }
    e.target.value = '';
  };

  const handleSaveCircuit = () => {
    const config = active ? { board: boardId, design: active.design, complete: active.complete, parts: partStates, components, wires } : { board: boardId, components, wires };
    const blob = new Blob([JSON.stringify(config, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'circuit.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleLoadCircuit = (e: any) => {
    const file = e.target.files?.[0];
    if (file) {
      const reader = new FileReader();
      reader.onload = async (event) => {
        if (event.target?.result) {
          try {
            const config = JSON.parse(event.target.result as string);
            if (config.board === CUSTOM_BOARD && config.design && config.components && config.wires) {
              const [{ buildCustomBoard }, { readDesign }] = await Promise.all([import('./pcb/simulate.ts'), import('./pcb/edit.ts')]);
              openCustom(buildCustomBoard(readDesign(JSON.stringify(config.design)), undefined, config.complete !== false), { components: config.components, wires: config.wires, parts: config.parts });
            } else if (config.components && config.wires) {
              const next = boardOf(config.board);
              if (active) keepBench();
              if (next.id !== boardId) {
                if (isRunning) handleStop();
                if (code === board.defaultCode) setCode(next.defaultCode);
                setBoardId(next.id);
              }
              setSelectedCompId(null);
              setComponents(config.components);
              setWires(config.wires);
              setSelectedWireId(null);
            } else {
              alert('Invalid circuit file format.');
            }
          } catch (err) {
            alert('Failed to parse circuit file.');
          }
        }
      };
      reader.readAsText(file);
    }
    e.target.value = '';
  };

  const addComponent = (type: CompType) => {
    const defaultValue = DEFAULT_VALUES[type] ?? '';

    const newComp: ExternalComponent = {
      id: type + '_' + Date.now(),
      type,
      x: 5 + Math.random() * 2,
      z: -2 + Math.random() * 4,
      state: 0,
      value: defaultValue
    };
    setComponents(prev => [...prev, newComp]);
  };

  const kindOf = (compId: string, pinId: string) => (compId === 'BOARD' && board.electrical.supply?.(pinId)) || endpointKind(compId, pinId, id => board.electrical.pinRole(id, board.pins.find(p => p.id === id)?.label));

  // Wires from older circuit files have no colour: pick one by convention, in a stable order.
  const autoWireColors = useMemo(() => {
    const colors = new Map<string, string>();
    let signals = 0;
    for (const w of wires) {
      const a = kindOf(w.startCompId, w.startPinId), b = kindOf(w.endCompId, w.endPinId);
      const color = defaultWireColor(a, b, signals);
      if (a === 'signal' && b === 'signal') signals++;
      colors.set(w.id, color);
    }
    return colors;
  }, [wires, board]);
  const wireColor = (w: Wire) => w.color ?? autoWireColors.get(w.id) ?? '#facc15';

  const onWireAdded = (startCompId: string, startPinId: string, endCompId: string, endPinId: string) => {
    setWires(prev => {
      const rest = prev.filter(w => !(
        (w.startCompId === startCompId && w.startPinId === startPinId && w.endCompId === endCompId && w.endPinId === endPinId) ||
        (w.startCompId === endCompId && w.startPinId === endPinId && w.endCompId === startCompId && w.endPinId === startPinId)
      ));
      const signalWires = rest.filter(w => kindOf(w.startCompId, w.startPinId) === 'signal' && kindOf(w.endCompId, w.endPinId) === 'signal').length;
      return [...rest, {
        id: 'w_' + Date.now(),
        startCompId, startPinId, endCompId, endPinId,
        color: defaultWireColor(kindOf(startCompId, startPinId), kindOf(endCompId, endPinId), signalWires),
      }];
    });
  };

  // Puts away what is on the bench and hands back the other one.
  const keepBench = () => {
    const other = otherBench.current;
    otherBench.current = { boardId, components, wires, code };
    return other;
  };

  // Puts a designed board on the bench. Coming back to the same board after a change keeps the
  // external parts, the wires to the pads that still exist, and the sketch.
  const openCustom = (next: CustomBoard, saved?: { components: ExternalComponent[]; wires: Wire[]; parts?: Record<string, PartState> }) => {
    if (isRunning) handleStop();
    const ids = new Set(next.parts.map(p => p.id));
    const again = custom !== null && (custom === next || custom.design.components.some(c => next.design.components.some(n => n.id === c.id)));
    const bench = active ? { boardId, components, wires, code } : keepBench();
    const before = again && bench?.boardId === CUSTOM_BOARD ? bench : null;
    const pins = new Set(next.pins.map(p => p.id));
    const parts = saved?.components ?? before?.components ?? next.attached.components;
    const fits = (c: string, p: string) => (c === 'BOARD' ? pins.has(p) : parts.some(x => x.id === c));
    setComponents(parts);
    setWires((saved?.wires ?? before?.wires ?? next.attached.wires).filter(w => fits(w.startCompId, w.startPinId) && fits(w.endCompId, w.endPinId)));
    setPartStates(saved?.parts ?? (before ? Object.fromEntries(Object.entries(partStates).filter(([id]) => ids.has(id))) : {}));
    // A board made around the one in use before ("From simulator") runs the same sketch.
    setCode(before && before.code !== custom!.example ? before.code : !active && !again && boardId === next.target ? code : next.example);
    setSelectedCompId(null);
    setSelectedWireId(null);
    setCustom(next);
    setBoardId(CUSTOM_BOARD);
    setOutput(`> Board: ${next.name}${next.chip ? `, ${next.chip}` : ''}\n`);
  };
  simulateRef.current = openCustom;

  const setSolderedState = (id: string, state: number) => setPartStates(prev => ({ ...prev, [id]: { ...prev[id], state } }));

  // Unrouted connections: simulated as if routed, or left open as on a board made right now.
  const setComplete = async (complete: boolean) => {
    if (!custom) return;
    const { buildCustomBoard } = await import('./pcb/simulate.ts');
    setCustom(buildCustomBoard(custom.design, custom.analysis, complete));
  };

  // Switching board keeps the parts and the wires whose header pin also exists on the new board.
  const changeBoard = (id: BoardDef['id']) => {
    if (id === boardId) return;
    if (isRunning) handleStop();
    if (id === CUSTOM_BOARD) { if (custom) openCustom(custom); return; }
    const next = BOARDS[id];
    if (active) { // back to the circuit that was on the bench before
      const bench = keepBench();
      setSelectedCompId(null);
      if (bench) {
        const pins = new Set(next.pins.map(p => p.id));
        setComponents(bench.components);
        setWires(bench.wires.filter(w => ![[w.startCompId, w.startPinId], [w.endCompId, w.endPinId]].some(([c, p]) => c === 'BOARD' && !pins.has(p))));
        setCode(bench.boardId !== id && bench.code === BOARDS[bench.boardId as BoardId].defaultCode ? next.defaultCode : bench.code);
      }
      setSelectedWireId(null);
      setBoardId(id);
      setOutput(`> Board: ${next.name}\n`);
      return;
    }
    const valid = new Set(next.pins.map(p => p.id));
    const orphan = (w: Wire) => (w.startCompId === 'BOARD' && !valid.has(w.startPinId)) || (w.endCompId === 'BOARD' && !valid.has(w.endPinId));
    const dropped = wires.filter(orphan).length;
    setWires(prev => prev.filter(w => !orphan(w)));
    setSelectedWireId(null);
    if (code === board.defaultCode) setCode(next.defaultCode);
    setBoardId(id);
    setOutput(`> Board: ${next.name}${dropped ? ` (${dropped} wire${dropped > 1 ? 's' : ''} to pins it does not have were removed)` : ''}\n`);
  };

  // Buttons, switches, potentiometers and force sensors only change their own state: what the
  // sketch reads follows from the circuit simulation.
  const onComponentInteract = (id: string, val: number) => {
    setComponents(prev => prev.map(c => c.id === id && ['Button', 'Switch', 'Potentiometer', 'FSR'].includes(c.type) ? { ...c, state: val } : c));
  };

  const onComponentMove = (id: string, x: number, z: number) => {
    setComponents(prev => prev.map(c => c.id === id ? { ...c, x, z } : c));
  };

  const requestRemoveComponent = (id: string) => {
    setCompToDelete(id);
  };

  const confirmRemoveComponent = () => {
    if (compToDelete) {
      setComponents(prev => prev.filter(c => c.id !== compToDelete));
      setWires(prev => prev.filter(w => w.startCompId !== compToDelete && w.endCompId !== compToDelete));
      if (selectedCompId === compToDelete) setSelectedCompId(null);
      setCompToDelete(null);
    }
  };

  const removeWire = (compId: string, pinId: string) => {
    setWires(prev => prev.filter(w => !(
      (w.startCompId === compId && w.startPinId === pinId) ||
      (w.endCompId === compId && w.endPinId === pinId)
    )));
  };

  const removeWireById = (wireId: string) => {
    setWires(prev => prev.filter(w => w.id !== wireId));
    if (selectedWireId === wireId) setSelectedWireId(null);
  };

  const describeEndpoint = (compId: string, pinId: string) => {
    if (compId === 'BOARD') return `${board.name.replace('Arduino ', '')} ${board.pins.find(p => p.id === pinId)?.label ?? pinId}`;
    const name = displayNames(everyPart)[compId] ?? compId;
    return `${name} (${pinId})`;
  };

  const warnings: SimWarning[] = [
    ...(sim?.warnings ?? []),
    ...writeWithoutOutput.map(pin => ({
      key: `nowrite:${pin}`, level: 'warn' as const,
      text: `digitalWrite(${pin}, …) has no effect: ${board.electrical.gpioName(pin)} is not set as an output. Add pinMode(${pin}, OUTPUT) in setup().`,
    })),
  ];

  return (
    <div className="app-container">
      <div className="toolbar">
        <div className="brand app-name">Virtual Arduino Simulator</div>
        <div style={{ display: 'flex', gap: '10px', marginRight: 'auto' }}>
          <select
            title="Main board: the sketch is compiled for it and the circuit is wired to it"
            value={boardId}
            onChange={(e) => changeBoard(e.target.value as BoardDef['id'])}
            style={{ padding: '8px', borderRadius: '4px', background: '#0b3d40', color: '#fff', border: '1px solid #00979d', fontWeight: 600 }}
          >
            {Object.values(BOARDS).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
            {custom && <option value={CUSTOM_BOARD}>{custom.name} (your PCB)</option>}
          </select>
          <select 
            style={{ padding: '8px', borderRadius: '4px', background: '#333', color: '#fff', border: '1px solid #555' }}
            onChange={(e) => { 
              if(e.target.value) { 
                addComponent(e.target.value as CompType); 
                e.target.value = ''; 
              } 
            }}
          >
            <option value="">+ Add Component...</option>
            <optgroup label="Board Tools">
              <option value="Breadboard">Breadboard (Half)</option>
            </optgroup>
            <optgroup label="Outputs">
              <option value="LED">LED</option>
              <option value="Buzzer">Buzzer</option>
              <option value="Servo">Servo Motor</option>
              <option value="Motor">DC Motor</option>
              <option value="Vibro">Vibration Motor (coin)</option>
              <option value="OLED">OLED Display</option>
              <option value="NeoPixel">LED Strip (WS2812B, 8 px)</option>
            </optgroup>
            <optgroup label="Inputs">
              <option value="Button">Pushbutton</option>
              <option value="Switch">Slide Switch</option>
              <option value="Potentiometer">Potentiometer</option>
              <option value="FSR">Force Sensor (FSR 402)</option>
            </optgroup>
            <optgroup label="Passives">
              <option value="Resistor">Resistor</option>
              <option value="Capacitor">Capacitor</option>
              <option value="Inductor">Inductor</option>
              <option value="Diode">Diode</option>
              <option value="Transistor">Transistor</option>
            </optgroup>
            <optgroup label="Drone">
              <option value="LiPo">LiPo Battery</option>
              <option value="ESC">ESC + Brushless Motor</option>
              <option value="IMU">IMU (MPU-6050 / GY-521)</option>
              <option value="ELRS">ExpressLRS Receiver</option>
            </optgroup>
          </select>
        </div>
        <div style={{ display: 'flex', gap: '10px' }}>
          <button className="btn" style={{ background: '#15803d' }} onClick={onOpenPcb} title="Design a printed circuit board, from this circuit or from scratch">PCB Designer</button>
          <button className="btn" onClick={handleSaveFile}>Save Code</button>
          <label className="btn" style={{ margin: 0, cursor: 'pointer' }}>
            Upload Code
            <input type="file" accept=".ino,.txt" style={{ display: 'none' }} onChange={handleUploadFile} />
          </label>
          <div style={{ width: '1px', background: '#555', margin: '0 5px' }}></div>
          <button className="btn" style={{ background: '#4b5563' }} onClick={handleSaveCircuit}>Save Circuit</button>
          <label className="btn" style={{ background: '#4b5563', margin: 0, cursor: 'pointer' }}>
            Load Circuit
            <input type="file" accept=".json" style={{ display: 'none' }} onChange={handleLoadCircuit} />
          </label>
        </div>
        {!isRunning ? (
          <button className="btn" onClick={handleRun}>Run</button>
        ) : (
          <button className="btn btn-danger" onClick={handleStop}>Stop</button>
        )}
      </div>
      <div className="main-content">
        <div className="editor-pane">
          <div className="editor-container">
            <Editor
              height="100%"
              defaultLanguage="cpp"
              theme="vs-dark"
              value={code}
              onChange={(value) => setCode(value || '')}
              options={{ minimap: { enabled: false }, fontSize: 14, fontFamily: "'Fira Code', monospace" }}
            />
          </div>
          <div className="console-pane">
            <div className="console-header">Serial Monitor & Build Log</div>
            <div className="console-output">
              {output}
              <div ref={consoleEndRef} />
            </div>
          </div>
        </div>
        <div className="canvas-pane">
          <div className={`status-badge ${isRunning ? 'running' : ''}`}>
            {isRunning ? 'Running' : 'Idle'}
          </div>
          <div style={{position: 'absolute', top: 10, left: 10, color: '#aaa', fontSize: 12, zIndex: 10, background: 'rgba(0,0,0,0.5)', padding: '5px', borderRadius: '4px'}}>
            Drag components to move them.<br/>
            Click a pin, then another pin, to connect them with a wire.<br/>
            Click a wire to change its colour or delete it (right click deletes it).<br/>
            Click a component to edit it, right click to delete it.<br/>
            Right click a pin to remove its wires.
            {active && <><br/>Hold a button to press it. Click the USB connector to plug the cable in or out.</>}
          </div>

          {active && (
            <CustomBoardPanel board={active} soldered={soldered} sim={sim} onState={setSolderedState} onComplete={setComplete} onEdit={onOpenPcb} />
          )}
          
          {selectedWireId && !selectedCompId && (() => {
            const w = wires.find(x => x.id === selectedWireId);
            if (!w) return null;
            return (
              <WirePanel
                from={describeEndpoint(w.startCompId, w.startPinId)}
                to={describeEndpoint(w.endCompId, w.endPinId)}
                color={wireColor(w)}
                onColor={color => setWires(prev => prev.map(x => x.id === w.id ? { ...x, color } : x))}
                onDelete={() => removeWireById(w.id)}
                onClose={() => setSelectedWireId(null)}
              />
            );
          })()}

          {selectedCompId && (() => {
            const onBoard = soldered.find(c => c.id === selectedCompId);
            const comp = onBoard ?? components.find(c => c.id === selectedCompId);
            if (!comp) return null;
            return (
              <PropertiesPanel
                comp={comp}
                name={displayNames(everyPart)[comp.id]}
                soldered={onBoard && active!.design.components.find(c => c.id === comp.id)}
                onEdit={onOpenPcb}
                result={sim?.comps[comp.id]}
                onValue={value => setComponents(prev => prev.map(c => c.id === comp.id ? { ...c, value } : c))}
                onReplace={() => onBoard ? setPartStates(prev => ({ ...prev, [comp.id]: { state: prev[comp.id]?.state } })) : setComponents(prev => prev.map(c => c.id === comp.id ? { ...c, damaged: false, damageNote: undefined } : c))}
                onDelete={() => requestRemoveComponent(comp.id)}
                onClose={() => setSelectedCompId(null)}
              />
            );
          })()}

          <WarningsPanel warnings={warnings} onSelect={setSelectedCompId} />

          {compToDelete && (
            <div style={{
              position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
              backgroundColor: 'rgba(0,0,0,0.6)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              zIndex: 1000
            }}>
              <div style={{
                background: '#222', padding: '24px', borderRadius: '8px', 
                color: 'white', border: '1px solid #444',
                boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
                maxWidth: '400px', width: '100%',
                textAlign: 'center'
              }}>
                <h2 style={{ margin: '0 0 16px 0' }}>Delete Component?</h2>
                <p style={{ margin: '0 0 24px 0', color: '#ccc' }}>Are you sure you want to remove this component? Any connected wires will also be removed.</p>
                <div style={{ display: 'flex', gap: '16px', justifyContent: 'center' }}>
                  <button 
                    style={{ padding: '8px 24px', background: '#444', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', flex: 1 }}
                    onClick={() => setCompToDelete(null)}
                  >
                    Cancel
                  </button>
                  <button 
                    style={{ padding: '8px 24px', background: '#cc0000', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer', flex: 1 }}
                    onClick={confirmRemoveComponent}
                  >
                    Delete
                  </button>
                </div>
              </div>
            </div>
          )}

          <Board3D 
            board={board}
            sim={sim}
            ledState={ledState} 
            matrixFrame={matrixFrame} 
            rgb1={rgb1} rgb2={rgb2} rgb3={rgb3} rgb4={rgb4}
            components={components}
            wires={wires}
            custom={active}
            soldered={soldered}
            onSolderedState={setSolderedState}
            onWireAdded={onWireAdded}
            onComponentInteract={onComponentInteract}
            onComponentMove={onComponentMove}
            onComponentRemove={requestRemoveComponent}
            onWireRemove={removeWire}
            onWireRemoveById={removeWireById}
            selectedWireId={selectedWireId}
            onWireSelect={id => { setSelectedWireId(id); if (id) setSelectedCompId(null); }}
            wireColor={wireColor}
            onComponentSelect={id => { setSelectedCompId(id); if (id) setSelectedWireId(null); }}
            selectedCompId={selectedCompId}
          />
        </div>
      </div>
    </div>
  );
}

export default App;
