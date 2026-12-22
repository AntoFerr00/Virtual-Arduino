// Minimal ZIP writer (stored, no compression), for the fabrication package.
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (data: Uint8Array) => { let c = 0xffffffff; for (const b of data) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

export function zip(files: Record<string, string>, date = new Date()): Uint8Array {
  const enc = new TextEncoder();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const chunks: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  const record = (sig: number, fields: [number, 2 | 4][], name: Uint8Array) => {
    const size = 4 + fields.reduce((s, f) => s + f[1], 0);
    const buf = new Uint8Array(size + name.length), v = new DataView(buf.buffer);
    v.setUint32(0, sig, true);
    let p = 4;
    for (const [value, bytes] of fields) { if (bytes === 2) v.setUint16(p, value, true); else v.setUint32(p, value, true); p += bytes; }
    buf.set(name, p);
    return buf;
  };
  const entries = Object.entries(files);
  for (const [name, text] of entries) {
    const n = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const common: [number, 2 | 4][] = [[20, 2], [0x800, 2], [0, 2], [time, 2], [day, 2], [crc, 4], [data.length, 4], [data.length, 4], [n.length, 2], [0, 2]];
    const local = record(0x04034b50, common, n);
    central.push(record(0x02014b50, [[20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]], n));
    chunks.push(local, data);
    offset += local.length + data.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0);
  const end = record(0x06054b50, [[0, 2], [0, 2], [entries.length, 2], [entries.length, 2], [size, 4], [offset, 4], [0, 2]], new Uint8Array());
  const out = new Uint8Array(offset + size + end.length);
  let p = 0;
  for (const c of [...chunks, ...central, end]) { out.set(c, p); p += c.length; }
  return out;
}
