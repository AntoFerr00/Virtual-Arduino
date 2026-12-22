// Single-stroke font for the silkscreen: fabs need plain lines, not system fonts. Glyphs are drawn
// on a 4 x 6 grid (y down, baseline at 6); each string is a list of polylines "xy xy xy".
import type { Pt } from './types.ts';

const GLYPHS: Record<string, string> = {
  A: '06 02 20 42 46|04 44', B: '00 06 36 45 44 33 03|33 42 41 30 00', C: '41 30 10 01 05 16 36 45', D: '00 06 26 44 42 20 00', E: '40 00 06 46|03 33', F: '40 00 06|03 33',
  G: '41 30 10 01 05 16 36 45 43 23', H: '00 06|40 46|03 43', I: '10 30|20 26|16 36', J: '40 45 36 16 05', K: '00 06|40 03 46', L: '00 06 46', M: '06 00 23 40 46', N: '06 00 46 40',
  O: '10 01 05 16 36 45 41 30 10', P: '06 00 30 41 42 33 03', Q: '10 01 05 16 36 45 41 30 10|24 46', R: '06 00 30 41 42 33 03|23 46', S: '41 30 10 01 02 13 33 44 45 36 16 05', T: '00 40|20 26',
  U: '00 05 16 36 45 40', V: '00 26 40', W: '00 16 23 36 40', X: '00 46|40 06', Y: '00 23 40|23 26', Z: '00 40 06 46',
  0: '10 01 05 16 36 45 41 30 10|05 41', 1: '11 20 26|16 36', 2: '01 10 30 41 42 06 46', 3: '01 10 30 41 42 33 44 45 36 16 05|13 33', 4: '36 30 04 44', 5: '40 00 03 33 44 45 36 16 05',
  6: '40 10 01 05 16 36 45 44 33 03', 7: '00 40 16', 8: '13 02 01 10 30 41 42 33 13 04 05 16 36 45 44 33', 9: '06 36 45 41 30 10 01 02 13 43',
  '+': '21 25|03 43', '-': '13 33', _: '06 46', '.': '26 26', ',': '25 17', ':': '22 22|25 25', '/': '06 40', '=': '02 42|04 44', '(': '30 21 25 36', ')': '10 21 25 16', '#': '10 16|30 36|02 42|04 44',
  '*': '21 25|02 44|04 42', '%': '06 40|10 10|36 36', '&': '46 11 20 31 04 05 16 26 44', '<': '40 03 46', '>': '00 43 06', '!': '20 24|26 26', '?': '01 10 30 41 42 23 24|26 26', "'": '20 21', '"': '10 11|30 31', '~': '03 12 34 43', '$': '41 30 10 01 02 13 33 44 45 36 16 05|20 26',
  Ω: '06 16 14 02 01 10 30 41 42 34 36 46', µ: '07 01|05 16 26 35 31|35 46',
};

// Lines of a centred text whose capitals are `size` mm tall.
export function strokeText(text: string, at: Pt, size: number, rot = 0, mirror = false): Pt[][] {
  const k = size / 6, advance = 5.6 * k;
  const width = text.length * advance - 1.6 * k;
  const c = Math.cos((rot * Math.PI) / 180), s = Math.sin((rot * Math.PI) / 180);
  const out: Pt[][] = [];
  [...text].forEach((ch, i) => {
    const glyph = GLYPHS[ch] ?? GLYPHS[ch.toUpperCase()] ?? (ch === ' ' ? '' : GLYPHS['?']);
    if (!glyph) return;
    for (const line of glyph.split('|')) {
      out.push(line.split(' ').map((p): Pt => {
        const x = (i * advance + Number(p[0]) * k - width / 2) * (mirror ? -1 : 1), y = Number(p[1]) * k - size / 2;
        return [at[0] + x * c + y * s, at[1] - x * s + y * c];
      }));
    }
  });
  return out;
}
