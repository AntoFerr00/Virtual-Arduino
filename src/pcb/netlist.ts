// Net names and connections. A net exists when at least one pin carries its name.
import type { Design, PcbComponent } from './types.ts';
import { partOf } from './library/index.ts';

export interface PinRef { comp: string; pad: string } // component id, pad number

export function pinName(c: PcbComponent, pad: string): string {
  return partOf(c.partId).pins?.[pad]?.name ?? pad;
}
export const describePin = (c: PcbComponent, pad: string): string => {
  const name = pinName(c, pad);
  return name === pad ? `${c.ref} pin ${pad}` : `${c.ref} ${name} (pin ${pad})`;
};

// All nets with their pins, power nets first, then by name.
export function netsOf(d: Pick<Design, 'components' | 'netClass'>): { name: string; pins: PinRef[] }[] {
  const nets = new Map<string, PinRef[]>();
  for (const c of d.components) {
    for (const [pad, net] of Object.entries(c.nets)) {
      if (!net) continue;
      const list = nets.get(net);
      if (list) list.push({ comp: c.id, pad }); else nets.set(net, [{ comp: c.id, pad }]);
    }
  }
  return [...nets].map(([name, pins]) => ({ name, pins }))
    .sort((a, b) => Number(isPower(d, b.name)) - Number(isPower(d, a.name)) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

const POWER = /^([AP]?GND|VSS|V(CC|DD|IN|OUT|BUS|BAT|SYS|MOT)|[+-]?\d+(\.\d+)?V\d*|BAT[+-]?|AVCC)$/i;
export const isPower = (d: Pick<Design, 'netClass'>, net: string): boolean => (d.netClass[net] ?? (POWER.test(net) ? 'power' : 'signal')) === 'power';
export const netWidth = (d: Pick<Design, 'netClass' | 'rules'>, net: string): number => (isPower(d, net) ? d.rules.powerWidth : d.rules.trackWidth);

// Conventional name for a supply pin, so that connecting two "3V3" pins gives the net +3V3.
function supplyNet(name: string): string | null {
  if (/^(GND|VSS|EP)$/i.test(name)) return 'GND';
  if (/^3V3$/i.test(name)) return '+3V3';
  if (/^5V$/i.test(name)) return '+5V';
  if (/^(VBUS|VBAT|VIN)$/i.test(name)) return name.toUpperCase();
  return null;
}

const mapNets = (d: Design, f: (net: string) => string): Design => ({
  ...d,
  components: d.components.map(c => ({ ...c, nets: Object.fromEntries(Object.entries(c.nets).map(([p, n]) => [p, n && f(n)])) })),
  tracks: d.tracks.map(t => ({ ...t, net: f(t.net) })),
  vias: d.vias.map(v => ({ ...v, net: f(v.net) })),
  pours: { F: d.pours.F && f(d.pours.F), B: d.pours.B && f(d.pours.B) },
  netClass: Object.fromEntries(Object.entries(d.netClass).map(([n, c]) => [f(n), c])),
});

// Renaming to a name already in use joins the two nets.
export const renameNet = (d: Design, from: string, to: string): Design => mapNets(d, n => (n === from ? to : n));

export function setPinNet(d: Design, pin: PinRef, net: string): Design {
  return {
    ...d,
    components: d.components.map(c => {
      if (c.id !== pin.comp) return c;
      const nets = { ...c.nets };
      if (net) nets[pin.pad] = net; else delete nets[pin.pad];
      return { ...c, nets };
    }),
  };
}

const autoNamed = (n: string) => n.startsWith('N$');

export function connectPins(d: Design, a: PinRef, b: PinRef): { design: Design; net: string } {
  const ca = d.components.find(c => c.id === a.comp)!, cb = d.components.find(c => c.id === b.comp)!;
  const na = ca.nets[a.pad], nb = cb.nets[b.pad];
  if (na && nb) {
    if (na === nb) return { design: d, net: na };
    // Joining two nets: keep the supply name, or the one the user chose over an automatic one.
    const keepB = (isPower(d, nb) && !isPower(d, na)) || (autoNamed(na) && !autoNamed(nb));
    return keepB ? { design: renameNet(d, na, nb), net: nb } : { design: renameNet(d, nb, na), net: na };
  }
  if (na || nb) return { design: setPinNet(d, na ? b : a, na || nb), net: na || nb };
  let net = supplyNet(pinName(ca, a.pad)) ?? supplyNet(pinName(cb, b.pad));
  if (!net) {
    const used = new Set(netsOf(d).map(n => n.name));
    let i = 1;
    while (used.has(`N$${i}`)) i++;
    net = `N$${i}`;
  }
  return { design: setPinNet(setPinNet(d, a, net), b, net), net };
}

export function nextRef(components: Pick<PcbComponent, 'ref'>[], prefix: string): string {
  const used = new Set(components.map(c => c.ref));
  let i = 1;
  while (used.has(`${prefix}${i}`)) i++;
  return `${prefix}${i}`;
}

let counter = 0;
export const newId = (prefix: string): string => `${prefix}${Date.now().toString(36)}${(counter++).toString(36)}`;

export function makeComponent(existing: PcbComponent[], partId: string, init: Partial<PcbComponent> = {}): PcbComponent {
  const part = partOf(partId);
  return {
    id: newId('c'), ref: nextRef(existing, part.prefix), partId, footprint: part.footprint, value: part.value,
    x: 0, y: 0, rot: 0, side: 'F', nets: {}, ...init,
  };
}
