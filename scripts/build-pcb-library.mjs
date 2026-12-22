// Builds src/pcb/library/footprints.json from the official KiCad footprint library.
//   npm run pcb:library [-- <folder with already downloaded .kicad_mod files>]
// Only the data the designer needs (pads, silkscreen, body, courtyard, keep-outs) is kept.
// KiCad libraries are CC-BY-SA 4.0 with an exception for designs: see src/pcb/library/LICENSE.md.
import fs from 'node:fs';
import path from 'node:path';
import { parseKicadFootprint } from '../src/pcb/kicadFootprint.ts';

const VERSION = '9.0.0';
const BASE = `https://gitlab.com/kicad/libraries/kicad-footprints/-/raw/${VERSION}`;
const OUT = new URL('../src/pcb/library/footprints.json', import.meta.url);
const cache = process.argv[2];

const headers = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 15, 16, 20].map(n => `PinHeader_1x${String(n).padStart(2, '0')}_P2.54mm_Vertical`);
const sockets = [4, 6, 7, 8, 14, 15, 20].map(n => `PinSocket_1x${String(n).padStart(2, '0')}_P2.54mm_Vertical`);

const LIBRARY = {
  Resistor_SMD: ['R_0402_1005Metric', 'R_0603_1608Metric', 'R_0805_2012Metric', 'R_1206_3216Metric'],
  Resistor_THT: ['R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal'],
  Capacitor_SMD: ['C_0402_1005Metric', 'C_0603_1608Metric', 'C_0805_2012Metric', 'C_1206_3216Metric'],
  Capacitor_THT: ['C_Disc_D5.0mm_W2.5mm_P5.00mm', 'CP_Radial_D5.0mm_P2.50mm', 'CP_Radial_D8.0mm_P3.50mm'],
  Inductor_SMD: ['L_0603_1608Metric', 'L_0805_2012Metric', 'L_Bourns-SRN4018'],
  Inductor_THT: ['L_Axial_L7.0mm_D3.3mm_P10.16mm_Horizontal_Fastron_MICC'],
  LED_SMD: ['LED_0603_1608Metric', 'LED_0805_2012Metric', 'LED_WS2812B_PLCC4_5.0x5.0mm_P3.2mm', 'LED_WS2812B-2020_PLCC4_2.0x2.0mm'],
  LED_THT: ['LED_D5.0mm'],
  Diode_SMD: ['D_SOD-123', 'D_SMA'],
  Diode_THT: ['D_DO-41_SOD81_P10.16mm_Horizontal', 'D_DO-35_SOD27_P7.62mm_Horizontal'],
  Package_TO_SOT_SMD: ['SOT-23', 'SOT-23-5', 'SOT-23-6', 'SOT-223-3_TabPin2'],
  Package_TO_SOT_THT: ['TO-92_Inline_Wide', 'TO-220-3_Vertical'],
  Package_SO: ['SOIC-8_3.9x4.9mm_P1.27mm', 'SOIC-16_3.9x9.9mm_P1.27mm'],
  Package_DIP: ['DIP-8_W7.62mm', 'DIP-28_W7.62mm'],
  Package_QFP: ['TQFP-32_7x7mm_P0.8mm'],
  Button_Switch_THT: ['SW_PUSH_6mm', 'SW_Slide_SPDT_Straight_CK_OS102011MS2Q'],
  Button_Switch_SMD: ['SW_SPST_TL3342', 'SW_SPDT_PCM12'],
  Potentiometer_THT: ['Potentiometer_Bourns_3296W_Vertical', 'Potentiometer_Bourns_3386P_Vertical'],
  Buzzer_Beeper: ['Buzzer_12x9.5RM7.6'],
  Crystal: ['Crystal_HC49-4H_Vertical'],
  Fuse: ['Fuse_1206_3216Metric'],
  Connector_USB: ['USB_C_Receptacle_HRO_TYPE-C-31-M-12', 'USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal'],
  Connector_JST: ['JST_PH_B2B-PH-K_1x02_P2.00mm_Vertical', 'JST_PH_S2B-PH-SM4-TB_1x02-1MP_P2.00mm_Horizontal', 'JST_SH_SM04B-SRSS-TB_1x04-1MP_P1.00mm_Horizontal'],
  Connector_AMASS: ['AMASS_XT30U-M_1x02_P5.0mm_Vertical', 'AMASS_XT60-M_1x02_P7.20mm_Vertical'],
  TerminalBlock_Phoenix: ['TerminalBlock_Phoenix_MKDS-1,5-2-5.08_1x02_P5.08mm_Horizontal', 'TerminalBlock_Phoenix_MKDS-1,5-3-5.08_1x03_P5.08mm_Horizontal'],
  'Connector_PinHeader_2.54mm': [...headers, 'PinHeader_2x03_P2.54mm_Vertical', 'PinHeader_2x05_P2.54mm_Vertical'],
  'Connector_PinSocket_2.54mm': sockets,
  RF_Module: ['ESP32-S3-WROOM-1', 'ESP32-C3-WROOM-02', 'ESP32-WROOM-32E', 'MCU_Seeed_ESP32C3'],
  Module: ['Arduino_Nano', 'Arduino_UNO_R3'],
  MountingHole: ['MountingHole_2.2mm_M2', 'MountingHole_2.7mm_M2.5', 'MountingHole_3.2mm_M3'],
};

const jobs = Object.entries(LIBRARY).flatMap(([lib, names]) => names.map(name => ({ lib, name })));

async function load({ lib, name }) {
  const local = cache && path.join(cache, `${lib}--${name}.kicad_mod`);
  if (local && fs.existsSync(local)) return fs.readFileSync(local, 'utf8');
  const url = `${BASE}/${lib}.pretty/${encodeURIComponent(name)}.kicad_mod`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return res.text();
}

const out = {};
for (let i = 0; i < jobs.length; i += 8) {
  await Promise.all(jobs.slice(i, i + 8).map(async job => {
    const fp = parseKicadFootprint(await load(job));
    delete fp.descr;
    out[job.name] = fp;
  }));
}
const sorted = Object.fromEntries(jobs.map(j => [j.name, out[j.name]]));
fs.mkdirSync(new URL('.', OUT), { recursive: true });
fs.writeFileSync(OUT, '{\n' + Object.entries(sorted).map(([k, v]) => `${JSON.stringify(k)}:${JSON.stringify(v)}`).join(',\n') + '\n}\n');
console.log(`${jobs.length} footprints, ${(fs.statSync(OUT).size / 1024).toFixed(0)} kB (KiCad ${VERSION})`);
