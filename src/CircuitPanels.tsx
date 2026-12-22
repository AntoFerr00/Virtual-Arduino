import { useEffect, useRef } from 'react';
import type { ExternalComponent } from './App';
import type { CompResult, SimOutput, SimWarning } from './circuit/simulator';
import { LED_COLORS, LED, RESISTOR_P_MAX, POT_P_MAX, BJT, LIPO, ESC, IMU, ELRS, SERVO_MODELS, servoOf, SERVO_PULSE, lipoOf, FSR, NEOPIXEL, VIBRO, USB, CHARGER, diodeOf, mosfetOf, regulatorOf } from './circuit/components';
import { formatSI } from './circuit/units';
import { WIRE_COLORS } from './wireColors';
import type { CustomBoard } from './pcb/simulate.ts';
import type { PcbComponent } from './pcb/types.ts';

const VALUE_LABEL: Partial<Record<string, string>> = {
  Resistor: 'Resistance',
  Potentiometer: 'Total resistance',
  Capacitor: 'Capacitance (≥ 1 µF = polarised electrolytic)',
  Inductor: 'Inductance',
  LiPo: 'Cells, charge and capacity (e.g. 4S 3.9V, or 1S 3.9V 200mAh)',
  ESC: 'Prop direction and full-throttle current (e.g. CW 15A, CCW 15A)',
  FSR: 'Force while you hold it down (e.g. 2 kg, 300 g)',
};

// Part-specific readings shown under voltage / current / power.
const EXTRA_ROWS: Record<string, [label: string, format: (v: number) => string]> = {
  ib: ['Base current', v => formatSI(v, 'A')],
  vcell: ['Per cell', v => formatSI(v, 'V')],
  throttle: ['Throttle', v => `${Math.round(v * 100)}%`],
  pulse: ['Signal pulse', v => `${Math.round(v)} µs`],
  ibec: ['BEC current', v => formatSI(Math.abs(v) < 1e-6 ? 0 : v, 'A')], // hide solver noise on an unloaded BEC
  force: ['Force', v => (v > 0 ? `${v < 1 ? `${Math.round(v * 1000)} g` : `${v} kg`}` : 'released')],
  rfsr: ['Sensor resistance', v => (v >= FSR.rOpen ? 'open (> 10 MΩ)' : formatSI(v, 'Ω'))],
  lit: ['Lit pixels', v => `${v} / ${NEOPIXEL.count}`],
  vin: ['Input', v => formatSI(v, 'V')],
  vgs: ['Gate voltage', v => formatSI(v, 'V')],
};

// Ratings that depend on the part's value.
function ratingOf(comp: ExternalComponent): string | undefined {
  if (comp.type === 'Pixel') return `WS2812B — ${NEOPIXEL.vMin}–${NEOPIXEL.vMax} V, DIN high above ${NEOPIXEL.vihRatio} × VDD. Driven with Adafruit_NeoPixel; DOUT feeds the next one.`;
  if (comp.type === 'UsbPort') return `USB 5 V, ${formatSI(USB.iMax, 'A')} at most (simulated)`;
  if (comp.type === 'Regulator') { const m = regulatorOf(comp.value); return `${m.vOut} V, ${formatSI(m.iMax, 'A')} max, input up to ${m.vInMax} V`; }
  if (comp.type === 'Charger') return `${CHARGER.vOut} V cell, 1000 V / R(PROG), ${formatSI(CHARGER.iMax, 'A')} max`;
  if (comp.type === 'Mosfet') { const m = mosfetOf(comp.value); return `${comp.value}, ${m.p ? 'P' : 'N'} channel — ${formatSI(m.iMax, 'A')}, ${formatSI(m.pMax, 'W')}, gate ±${m.vgsMax} V`; }
  if (comp.type === 'Diode') return `${comp.value || '1N4007'} — ${formatSI(diodeOf(comp.value).iMax, 'A')}`;
  if (comp.spec?.pMax && comp.type === 'Resistor') return formatSI(comp.spec.pMax, 'W');
  if (comp.spec?.pMax && comp.type === 'Transistor') return `NPN 2222A — Ic ${formatSI(BJT.icMax, 'A')}, ${formatSI(comp.spec.pMax, 'W')}`;
  if (comp.type === 'Servo') {
    const m = servoOf(comp.value);
    return `${m.label} — ${m.vMin}–${m.vMax} V supply; signal ${SERVO_PULSE.minUs}–${SERVO_PULSE.maxUs} µs pulses at 50 Hz (with ledcAttach / ESP32Servo), PWM duty with analogWrite`;
  }
  if (comp.type === 'LiPo') {
    const { mAh, rCell, iMax } = lipoOf(comp.value);
    return `${mAh} mAh — ${formatSI(rCell, 'Ω')} per cell, ${formatSI(iMax, 'A')} continuous, ${LIPO.vCellEmpty}–${LIPO.vCellFull} V per cell`;
  }
  return RATINGS[comp.type];
}

const RATINGS: Partial<Record<string, string>> = {
  LED: `${formatSI(LED.iRated, 'A')} continuous, ${formatSI(LED.iAbsMax, 'A')} max, ${LED.vReverseMax} V reverse`,
  Resistor: `${formatSI(RESISTOR_P_MAX, 'W')}`,
  Potentiometer: `${formatSI(POT_P_MAX, 'W')}`,
  Transistor: `NPN 2N2222A — Ic ${formatSI(BJT.icMax, 'A')}, ${formatSI(BJT.pMax, 'W')}`,
  OLED: 'SSD1306 module — 3–5.5 V supply',
  FSR: `FSR 402 — open (> 10 MΩ) when released, ≈ 16 kΩ at 100 g, ≈ 2 kΩ at 1 kg, ≈ 250 Ω at 10 kg; ≈ ${formatSI(FSR.iMax, 'A')} max. Read it through a divider (10 kΩ to GND). Hold the mouse on the disc to press it.`,
  NeoPixel: `WS2812B-2020 × ${NEOPIXEL.count} — ${NEOPIXEL.vMin}–${NEOPIXEL.vMax} V, ≈ ${formatSI(NEOPIXEL.iIdle, 'A')} per pixel idle, up to ${formatSI(NEOPIXEL.iChannel * 3, 'A')} per pixel at full white; DIN high above ${NEOPIXEL.vihRatio} × VDD. Driven with Adafruit_NeoPixel.`,
  Vibro: `1027 coin motor — 3 V nominal (2.5–${VIBRO.vMax} V), ≈ ${formatSI(VIBRO.iFull, 'A')} running. Drive it through a transistor with a flyback diode.`,
  Motor: 'Small DC motor — ≈ 100 mA to start, ≈ 400 mA full speed',
  Buzzer: 'Active buzzer — polarised, 3–5 V',
  ESC: `${ESC.iRated} A ESC — 2S–6S (${ESC.vMin}–${ESC.vMax} V), signal ≤ ${ESC.vSignalMax} V (throttle = ${ESC.pulse.minUs}–${ESC.pulse.maxUs} µs pulse with ledcAttach, PWM duty with analogWrite), BEC ${ESC.bec.v} V ${ESC.bec.iMax} A`,
  IMU: `GY-521 — ${IMU.vMin}–${IMU.vMax} V supply, ${formatSI(IMU.rPullup, 'Ω')} I2C pull-ups to its 3.3 V regulator; answers at 0x68 on the board's A4 (SDA) / A5 (SCL) as a level, motionless sensor`,
  ELRS: `ExpressLRS receiver — ${ELRS.vMin}–${ELRS.vMax} V supply, 3.3 V UART (RX not 5 V tolerant)`,
};

const row: React.CSSProperties = { display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '2px 0' };
const input: React.CSSProperties = { background: '#111', color: '#fff', border: '1px solid #555', padding: '6px 8px', borderRadius: 4, outline: 'none' };

export function PropertiesPanel({ comp, name, result, soldered, onEdit, onValue, onReplace, onDelete, onClose }: {
  comp: ExternalComponent;
  soldered?: PcbComponent; // part of a designed board: its value belongs to the design
  onEdit: () => void;
  name: string;
  result?: CompResult;
  onValue: (value: string) => void;
  onReplace: () => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  const valueLabel = soldered ? undefined : VALUE_LABEL[comp.type];
  const showMeasures = result && comp.type !== 'Breadboard' && !comp.damaged;
  return (
    <div style={{
      position: 'absolute', top: 10, right: 10, zIndex: 10,
      background: 'rgba(20,20,20,0.92)', border: '1px solid #444',
      borderRadius: 6, padding: 15, color: '#fff', width: 250,
      boxShadow: '0 4px 12px rgba(0,0,0,0.5)', backdropFilter: 'blur(10px)',
      display: 'flex', flexDirection: 'column', gap: 10,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0, fontSize: 14, color: '#60a5fa' }}>{name}</h3>
        <button onClick={onClose} style={{ background: 'none', border: 'none', color: '#aaa', cursor: 'pointer', fontSize: 16 }}>&times;</button>
      </div>

      {comp.damaged && (
        <div style={{ background: '#3b0d0d', border: '1px solid #7f1d1d', borderRadius: 4, padding: 8, fontSize: 12 }}>
          <b style={{ color: '#f87171' }}>Burnt out</b>{comp.damageNote ? `: ${comp.damageNote}` : ''}.
          <button onClick={onReplace} style={{ marginTop: 8, width: '100%', padding: 6, background: '#2563eb', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer' }}>
            Replace with a new one
          </button>
        </div>
      )}

      {valueLabel && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
          {valueLabel}
          <input type="text" value={comp.value || ''} onChange={e => onValue(e.target.value)} style={input} />
        </label>
      )}
      {soldered && <div style={{ fontSize: 12, color: '#ccc' }}>{soldered.value}{result?.status ? <> — <b>{result.status}</b></> : null}</div>}
      {comp.type === 'LED' && !soldered && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
          Colour
          <select value={comp.value || 'red'} onChange={e => onValue(e.target.value)} style={input}>
            {Object.entries(LED_COLORS).map(([k, v]) => <option key={k} value={k}>{k} (Vf ≈ {v.vf} V)</option>)}
          </select>
        </label>
      )}
      {comp.type === 'Servo' && (
        <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12 }}>
          Model
          <select value={comp.value && comp.value in SERVO_MODELS ? comp.value : 'SG90'} onChange={e => onValue(e.target.value)} style={input}>
            {Object.entries(SERVO_MODELS).map(([k, m]) => <option key={k} value={k}>{m.label}, {m.vMin}–{m.vMax} V</option>)}
          </select>
        </label>
      )}

      {showMeasures && (
        <div style={{ borderTop: '1px solid #333', paddingTop: 8 }}>
          <div style={row}><span>Voltage</span><b>{formatSI(result.v, 'V')}</b></div>
          <div style={row}><span>Current</span><b>{formatSI(result.i, 'A')}</b></div>
          <div style={row}><span>Power</span><b>{formatSI(result.p, 'W')}</b></div>
          {Object.entries(result.extra ?? {}).filter(([k]) => k in EXTRA_ROWS).map(([k, v]) => (
            <div key={k} style={row}><span>{EXTRA_ROWS[k][0]}</span><b>{EXTRA_ROWS[k][1](v)}</b></div>
          ))}
          {result.stress > 0 && (
            <div style={{ marginTop: 6 }}>
              <div style={{ ...row, color: '#aaa' }}><span>Load vs rating</span><span>{Math.round(result.stress * 100)}%</span></div>
              <div style={{ height: 5, background: '#333', borderRadius: 3 }}>
                <div style={{ height: 5, borderRadius: 3, width: `${Math.min(100, result.stress * 100)}%`, background: result.stress > 1 ? '#ef4444' : result.stress > 0.7 ? '#f59e0b' : '#22c55e' }} />
              </div>
            </div>
          )}
        </div>
      )}
      {ratingOf(comp) && <div style={{ fontSize: 11, color: '#888' }}>Rating: {ratingOf(comp)}</div>}

      {soldered ? (
        <button style={{ width: '100%', padding: 10, background: '#15803d', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer' }} onClick={onEdit}>
          Change it in the PCB designer
        </button>
      ) : <button
        style={{ width: '100%', padding: 10, background: '#cc0000', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer' }}
        onClick={onDelete}
      >
        Delete Component
      </button>}
    </div>
  );
}

// The designed board on the bench: what it is doing, its USB cable, and what the simulation assumes.
export function CustomBoardPanel({ board, soldered, sim, onState, onComplete, onEdit }: {
  board: CustomBoard;
  soldered: ExternalComponent[];
  sim: SimOutput | null;
  onState: (id: string, value: number) => void;
  onComplete: (complete: boolean) => void;
  onEdit: () => void;
}) {
  const mcu = board.electrical.mcu, status = mcu && sim?.comps[mcu.compId]?.status;
  const small: React.CSSProperties = { padding: '4px 8px', background: '#374151', color: '#fff', border: 'none', borderRadius: 4, cursor: 'pointer', fontSize: 12 };
  return (
    <div style={{ position: 'absolute', top: 118, left: 10, zIndex: 10, width: 250, maxHeight: '45%', overflowY: 'auto', background: 'rgba(20,20,20,0.88)', border: '1px solid #444', borderRadius: 6, padding: 10, color: '#ddd', fontSize: 12, display: 'flex', flexDirection: 'column', gap: 7 }}>
      <b style={{ color: '#fff' }}>{board.name}</b>
      {mcu ? <div>{mcu.name}: <b style={{ color: status?.startsWith('running') ? '#4ade80' : '#fbbf24' }}>{status ?? '…'}</b></div> : board.chip && <div>{board.chip}, powered from its own USB</div>}
      {soldered.filter(c => c.type === 'UsbPort').map(c => (
        <div key={c.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{c.name}: USB cable</span>
          <button style={small} onClick={() => onState(c.id, c.state > 0 ? 0 : 1)}>{c.state > 0 ? 'Unplug' : 'Plug in'}</button>
        </div>
      ))}
      {board.missing > 0 && (
        <label style={{ color: '#fbbf24', cursor: 'pointer' }}>
          <input type="checkbox" checked={board.complete} onChange={e => onComplete(e.target.checked)} /> Simulate the {board.missing} connection{board.missing > 1 ? 's' : ''} without a track as if routed
        </label>
      )}
      {board.notes.map(n => <div key={n} style={{ color: '#fbbf24' }}>{n}</div>)}
      <button style={{ ...small, background: '#15803d' }} onClick={onEdit}>Change the board</button>
    </div>
  );
}

// Selected jumper wire: what it connects, its colour, delete.
export function WirePanel({ from, to, color, onColor, onDelete, onClose }: {
  from: string;
  to: string;
  color: string;
  onColor: (color: string) => void;
  onDelete: () => void;
  onClose: () => void;
}) {
  return (
    <div style={{
      position: 'absolute', top: 10, right: 10, zIndex: 10,
      background: 'rgba(20,20,20,0.92)', border: '1px solid #444',
      borderRadius: 6, padding: 15, color: '#fff', width: 250,
      boxShadow: '0 4px 12px rgba(0,0,0,0.5)', backdropFilter: 'blur(10px)',
      display: 'flex', flexDirection: 'column', gap: 10,
    }}>
      <div style={{ display: 'flex', justifyContent: 'space-between' }}>
        <h3 style={{ margin: 0, fontSize: 14, color: '#60a5fa' }}>Wire</h3>
        <button onClick={onClose} style={{ background: 'none', border: 'none', color: '#aaa', cursor: 'pointer', fontSize: 16 }}>&times;</button>
      </div>
      <div style={{ fontSize: 12, color: '#ccc', lineHeight: 1.5 }}>{from}<br />↳ {to}</div>
      <div style={{ fontSize: 12 }}>Colour</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 6 }}>
        {WIRE_COLORS.map(c => (
          <button
            key={c.hex}
            title={c.name}
            onClick={() => onColor(c.hex)}
            style={{
              height: 26, borderRadius: 4, cursor: 'pointer', background: c.hex,
              border: c.hex === color ? '2px solid #60a5fa' : '1px solid #555',
              boxShadow: c.hex === color ? '0 0 0 2px rgba(96,165,250,0.35)' : 'none',
            }}
          />
        ))}
      </div>
      <div style={{ fontSize: 11, color: '#888' }}>Convention: black = GND, red = 5 V, orange = 3.3 V.</div>
      <button
        style={{ width: '100%', padding: 10, background: '#cc0000', color: 'white', border: 'none', borderRadius: 4, cursor: 'pointer' }}
        onClick={onDelete}
      >
        Delete Wire
      </button>
    </div>
  );
}

export function WarningsPanel({ warnings, onSelect }: { warnings: SimWarning[]; onSelect: (compId: string) => void }) {
  if (!warnings.length) return null;
  const sorted = [...warnings].sort((a, b) => (a.level === b.level ? 0 : a.level === 'error' ? -1 : 1));
  return (
    <div style={{
      position: 'absolute', left: 10, bottom: 10, zIndex: 10, maxWidth: 'min(520px, calc(100% - 20px))',
      display: 'flex', flexDirection: 'column', gap: 6, maxHeight: '40%', overflowY: 'auto',
    }}>
      {sorted.slice(0, 8).map(w => (
        <div
          key={w.key}
          onClick={() => w.compId && onSelect(w.compId)}
          style={{
            background: w.level === 'error' ? 'rgba(69,10,10,0.92)' : 'rgba(66,46,5,0.92)',
            border: `1px solid ${w.level === 'error' ? '#b91c1c' : '#b45309'}`,
            color: '#fde8e8', borderRadius: 5, padding: '6px 10px', fontSize: 12, lineHeight: 1.35,
            cursor: w.compId ? 'pointer' : 'default',
          }}
        >
          {w.level === 'error' ? '⚠ ' : '• '}{w.text}
        </div>
      ))}
      {sorted.length > 8 && <div style={{ fontSize: 11, color: '#aaa' }}>+{sorted.length - 8} more</div>}
    </div>
  );
}

// Compact fingerprint of what the UI shows, so the simulation only re-renders on real changes.
export function visualSignature(out: SimOutput): string {
  const parts: string[] = [];
  for (const [id, r] of Object.entries(out.comps)) {
    parts.push(`${id}:${Math.round((r.brightness ?? 0) * 40)}:${Math.round((r.speed ?? 0) * 20)}:${r.sounding ? 1 : 0}:${r.powered ? 1 : 0}:${r.angle ?? ''}:${r.pixels?.join(',') ?? ''}:${r.extra?.rfsr ?? ''}:${r.status ?? ''}`);
  }
  for (const w of out.warnings) parts.push(w.key);
  for (const b of out.burnt) parts.push(`burnt:${b.id}`);
  return parts.join('|');
}

// Active buzzers sound at their fixed ~2.3 kHz while enough current flows through them.
export function useBuzzerSound(sim: SimOutput | null, components: ExternalComponent[]) {
  const audio = useRef<{ ctx: AudioContext; osc: OscillatorNode; gain: GainNode } | null>(null);
  const sounding = !!sim && components.some(c => c.type === 'Buzzer' && sim.comps[c.id]?.sounding);
  useEffect(() => {
    if (sounding && !audio.current) {
      try {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'square';
        osc.frequency.value = 2300;
        gain.gain.value = 0.03;
        osc.connect(gain).connect(ctx.destination);
        osc.start();
        audio.current = { ctx, osc, gain };
      } catch { /* audio unavailable */ }
    } else if (!sounding && audio.current) {
      audio.current.osc.stop();
      audio.current.ctx.close();
      audio.current = null;
    }
  }, [sounding]);
  useEffect(() => () => { audio.current?.ctx.close(); }, []);
}
