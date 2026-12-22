// Data model of the PCB designer. Millimetres, x to the right, y DOWN (like KiCad); angles are
// degrees, counter-clockwise as seen on screen. The board's top-left corner is (0, 0).

export type Layer = 'F' | 'B'; // front (top) and back (bottom) copper
export type Pt = [number, number];

// ---------------------------------------------------------------------------
// Footprints (land patterns), in their own frame, as seen from the component side
// ---------------------------------------------------------------------------

export type PadShape = 'rect' | 'roundrect' | 'circle' | 'oval';

export interface PadDef {
  num: string; // pin number; '' for paste apertures and unnumbered mechanical pads
  type: 'smd' | 'tht' | 'npth';
  shape: PadShape;
  x: number; // hole / pad position
  y: number;
  rot: number;
  w: number;
  h: number;
  rr?: number; // roundrect corner radius (mm)
  drill?: Pt; // hole width, height (different = slot, along the pad's own axes)
  off?: Pt; // copper centre relative to the hole, in the pad's axes
  cu: Layer[];
  mask: Layer[];
  paste: Layer[];
}

// Graphics, already flattened to polylines.
export interface Gfx {
  on: 'silk' | 'fab' | 'court';
  pts: Pt[];
  w: number;
  fill?: boolean;
}

// Area where the part forbids copper (antennas).
export interface Keepout {
  layers: Layer[];
  pts: Pt[];
  tracks: boolean; // true = not allowed
  vias: boolean;
  pour: boolean;
}

export interface Footprint {
  name: string;
  descr?: string;
  pads: PadDef[];
  gfx: Gfx[];
  keepouts?: Keepout[];
}

// ---------------------------------------------------------------------------
// Parts library
// ---------------------------------------------------------------------------

// 'pwr' pins must be connected for the part to work; 'nc' pins must stay open.
export type PinKind = 'pwr' | 'io' | 'nc';
export interface PinInfo { name: string; kind: PinKind }

export interface PartDef {
  id: string;
  category: string;
  name: string;
  prefix: string; // reference designator prefix (R, C, U...)
  footprint: string;
  value: string; // default value
  pins?: Record<string, PinInfo>; // by pad number; missing = plain numbered pins
  mpn?: string;
  manufacturer?: string;
  height: number; // body height in the 3D view (mm)
  description?: string;
  note?: string; // design advice shown in the inspector
}

// ---------------------------------------------------------------------------
// Design
// ---------------------------------------------------------------------------

export interface PcbComponent {
  id: string;
  ref: string;
  partId: string;
  footprint: string;
  value: string;
  x: number;
  y: number;
  rot: number;
  side: Layer;
  nets: Record<string, string>; // pad number -> net name
  locked?: boolean; // the automatic placement leaves it where it is
  // BOM data (override the library's)
  mpn?: string;
  manufacturer?: string;
  supplierPn?: string; // e.g. the LCSC number for JLCPCB assembly
  price?: number; // unit price
  dnp?: boolean; // do not populate
}

export interface Track { id: string; layer: Layer; a: Pt; b: Pt; w: number; net: string }
export interface Via { id: string; at: Pt; dia: number; drill: number; net: string }

export interface DesignRules {
  clearance: number; // copper to copper of another net
  trackWidth: number; // signals
  powerWidth: number; // nets of the power class
  minTrack: number;
  viaDia: number;
  viaDrill: number;
  minAnnular: number;
  minDrill: number;
  holeToHole: number;
  edgeClearance: number; // copper to board edge
  pourClearance: number;
}

export interface BoardOutline { w: number; h: number; radius: number }

export interface Design {
  name: string;
  board: BoardOutline;
  rules: DesignRules;
  components: PcbComponent[];
  tracks: Track[];
  vias: Via[];
  pours: Record<Layer, string>; // net poured on each side, '' = none
  netClass: Record<string, 'power' | 'signal'>; // overrides of the automatic class
  customFootprints: Record<string, Footprint>; // imported .kicad_mod files travel with the design
  boards: number; // quantity, for the BOM cost
}

// Rules every common low-cost fab accepts for a 2-layer, 1 oz board.
export const DEFAULT_RULES: DesignRules = {
  clearance: 0.15,
  trackWidth: 0.25,
  powerWidth: 0.5,
  minTrack: 0.15,
  viaDia: 0.6,
  viaDrill: 0.3,
  minAnnular: 0.13,
  minDrill: 0.3,
  holeToHole: 0.25,
  edgeClearance: 0.3,
  pourClearance: 0.2,
};

export function emptyDesign(): Design {
  return {
    name: 'My board',
    board: { w: 60, h: 40, radius: 2 },
    rules: { ...DEFAULT_RULES },
    components: [],
    tracks: [],
    vias: [],
    pours: { F: '', B: 'GND' },
    netClass: {},
    customFootprints: {},
    boards: 5,
  };
}
