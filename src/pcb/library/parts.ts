// Parts catalogue: what can be placed on a custom board, with real pinouts (KiCad symbols) and
// manufacturer part numbers for the BOM. Prices and supplier codes are left to the user: they
// change too often to be trusted from here.
import type { PartDef, PinInfo, PinKind } from '../types.ts';

// "1=GND! 2=IO4 3=NC#" -> pins; "!" marks a supply pin, "#" a pin to leave open.
function pins(text: string): Record<string, PinInfo> {
  return Object.fromEntries(text.trim().split(/\s+/).map(t => {
    const [n, raw] = t.split('=');
    const kind: PinKind = raw.endsWith('!') ? 'pwr' : raw.endsWith('#') ? 'nc' : 'io';
    return [n, { name: kind === 'io' ? raw : raw.slice(0, -1), kind }];
  }));
}

const AK = pins('1=K 2=A');
const PARTS_LIST: PartDef[] = [];
const add = (category: string, list: Omit<PartDef, 'category'>[]) => PARTS_LIST.push(...list.map(p => ({ category, ...p })));

add('Microcontrollers', [
  {
    id: 'ESP32-S3-WROOM-1', name: 'ESP32-S3-WROOM-1 module', prefix: 'U', footprint: 'ESP32-S3-WROOM-1', value: 'ESP32-S3-WROOM-1-N8', height: 3.1,
    mpn: 'ESP32-S3-WROOM-1-N8', manufacturer: 'Espressif', description: 'Dual-core, Wi-Fi + BLE, native USB, 36 GPIO',
    note: 'Put the antenna end at the board edge, with no copper under it. EN needs 10 kΩ to 3V3 and 1 µF to GND; IO0 low at reset enters the bootloader. IO19/IO20 are USB D-/D+.',
    pins: pins(`1=GND! 2=3V3! 3=EN 4=IO4 5=IO5 6=IO6 7=IO7 8=IO15 9=IO16 10=IO17 11=IO18 12=IO8 13=IO19/USB_D- 14=IO20/USB_D+ 15=IO3 16=IO46
      17=IO9 18=IO10 19=IO11 20=IO12 21=IO13 22=IO14 23=IO21 24=IO47 25=IO48 26=IO45 27=IO0 28=IO35 29=IO36 30=IO37 31=IO38 32=IO39 33=IO40
      34=IO41 35=IO42 36=RXD0 37=TXD0 38=IO2 39=IO1 40=GND! 41=GND!`),
  },
  {
    id: 'ESP32-C3-WROOM-02', name: 'ESP32-C3-WROOM-02 module', prefix: 'U', footprint: 'ESP32-C3-WROOM-02', value: 'ESP32-C3-WROOM-02-N4', height: 3.2,
    mpn: 'ESP32-C3-WROOM-02-N4', manufacturer: 'Espressif', description: 'Single-core RISC-V, Wi-Fi + BLE, native USB, 15 GPIO',
    note: 'EN needs 10 kΩ to 3V3 and 1 µF to GND; pull IO8 and IO2 up to 3V3; IO9 low at reset enters the bootloader. IO18/IO19 are USB D-/D+.',
    pins: pins('1=3V3! 2=EN 3=IO4 4=IO5 5=IO6 6=IO7 7=IO8 8=IO9 9=GND! 10=IO10 11=IO20/RXD 12=IO21/TXD 13=IO18/USB_D- 14=IO19/USB_D+ 15=IO3 16=IO2 17=IO1 18=IO0 19=GND!'),
  },
  {
    id: 'ESP32-WROOM-32E', name: 'ESP32-WROOM-32E module', prefix: 'U', footprint: 'ESP32-WROOM-32E', value: 'ESP32-WROOM-32E-N4', height: 3.1,
    mpn: 'ESP32-WROOM-32E-N4', manufacturer: 'Espressif', description: 'Classic dual-core ESP32, Wi-Fi + BT, no native USB',
    note: 'Needs a USB-UART bridge (CH340C) or a programmer on RXD0/TXD0. EN needs 10 kΩ to 3V3 and 1 µF to GND. IO34, IO35, SENSOR_VP and SENSOR_VN are inputs only.',
    pins: pins(`1=GND! 2=3V3! 3=EN 4=SENSOR_VP 5=SENSOR_VN 6=IO34 7=IO35 8=IO32 9=IO33 10=IO25 11=IO26 12=IO27 13=IO14 14=IO12 15=GND! 16=IO13
      17=NC# 18=NC# 19=NC# 20=NC# 21=NC# 22=NC# 23=IO15 24=IO2 25=IO0 26=IO4 27=IO16 28=IO17 29=IO5 30=IO18 31=IO19 32=NC# 33=IO21 34=RXD0/IO3
      35=TXD0/IO1 36=IO22 37=IO23 38=GND! 39=GND!`),
  },
  {
    id: 'ATmega328P-AU', name: 'ATmega328P (TQFP-32)', prefix: 'U', footprint: 'TQFP-32_7x7mm_P0.8mm', value: 'ATmega328P-AU', height: 1.2,
    mpn: 'ATMEGA328P-AU', manufacturer: 'Microchip', description: 'The classic Arduino UNO microcontroller, 5 V',
    note: 'Needs 100 nF on every VCC/AVCC pin and on AREF, 10 kΩ from RESET to VCC, and a 16 MHz crystal with 2 × 22 pF.',
    pins: pins(`1=PD3/D3 2=PD4/D4 3=GND! 4=VCC! 5=GND! 6=VCC! 7=XTAL1 8=XTAL2 9=PD5/D5 10=PD6/D6 11=PD7/D7 12=PB0/D8 13=PB1/D9 14=PB2/D10 15=PB3/D11
      16=PB4/D12 17=PB5/D13 18=AVCC! 19=ADC6 20=AREF 21=GND! 22=ADC7 23=PC0/A0 24=PC1/A1 25=PC2/A2 26=PC3/A3 27=PC4/A4 28=PC5/A5 29=RESET 30=PD0/RX 31=PD1/TX 32=PD2/D2`),
  },
  {
    id: 'ATmega328P-PU', name: 'ATmega328P (DIP-28)', prefix: 'U', footprint: 'DIP-28_W7.62mm', value: 'ATmega328P-PU', height: 4.5,
    mpn: 'ATMEGA328P-PU', manufacturer: 'Microchip', description: 'Through-hole ATmega328P, easy to hand-solder or socket',
    note: 'Needs 100 nF on VCC and AVCC, 10 kΩ from RESET to VCC, and a 16 MHz crystal with 2 × 22 pF.',
    pins: pins(`1=RESET 2=PD0/RX 3=PD1/TX 4=PD2/D2 5=PD3/D3 6=PD4/D4 7=VCC! 8=GND! 9=XTAL1 10=XTAL2 11=PD5/D5 12=PD6/D6 13=PD7/D7 14=PB0/D8 15=PB1/D9
      16=PB2/D10 17=PB3/D11 18=PB4/D12 19=PB5/D13 20=AVCC! 21=AREF 22=GND! 23=PC0/A0 24=PC1/A1 25=PC2/A2 26=PC3/A3 27=PC4/A4 28=PC5/A5`),
  },
]);

add('Development boards', [
  {
    id: 'NANO-ESP32', name: 'Arduino Nano ESP32', prefix: 'A', footprint: 'Arduino_Nano', value: 'Nano ESP32', mpn: 'ABX00083', manufacturer: 'Arduino', height: 6,
    description: 'The whole board, soldered or socketed on 2 × 15 pins',
    pins: pins(`1=D1/TX 2=D0/RX 3=RST 4=GND! 5=D2 6=D3 7=D4 8=D5 9=D6 10=D7 11=D8 12=D9 13=D10 14=D11 15=D12 16=D13 17=3V3 18=B0 19=A0 20=A1 21=A2 22=A3 23=A4 24=A5
      25=A6 26=A7 27=VBUS 28=B1 29=GND! 30=VIN`),
  },
  {
    id: 'XIAO-ESP32C3', name: 'Seeed XIAO ESP32C3', prefix: 'A', footprint: 'MCU_Seeed_ESP32C3', value: 'XIAO ESP32C3', mpn: '113991054', manufacturer: 'Seeed Studio', height: 4,
    description: 'The whole board, soldered flat by its castellated edges',
    note: 'The pads under the board (battery, JTAG) are not named here: connect a battery by hand to the BAT pads of the XIAO.',
    pins: pins('1=D0 2=D1 3=D2 4=D3 5=D4/SDA 6=D5/SCL 7=D6/TX 8=D7/RX 9=D8 10=D9 11=D10 12=3V3 13=GND! 14=5V'),
  },
  {
    id: 'UNO-SHIELD', name: 'Arduino UNO shield outline', prefix: 'A', footprint: 'Arduino_UNO_R3', value: 'UNO shield headers', height: 2.5,
    description: 'UNO R3 / UNO Q header positions, to design a shield',
    pins: pins(`1=BOOT 2=IOREF 3=RESET 4=3V3 5=5V 6=GND! 7=GND! 8=VIN 9=A0 10=A1 11=A2 12=A3 13=A4 14=A5 15=D0 16=D1 17=D2 18=D3 19=D4 20=D5 21=D6 22=D7 23=D8 24=D9 25=D10
      26=D11 27=D12 28=D13 29=GND! 30=AREF 31=SDA 32=SCL`),
  },
]);

add('Power', [
  {
    id: 'AMS1117-3.3', name: 'AMS1117-3.3 regulator (1 A)', prefix: 'U', footprint: 'SOT-223-3_TabPin2', value: 'AMS1117-3.3', mpn: 'AMS1117-3.3', manufacturer: 'Advanced Monolithic Systems', height: 1.8,
    description: 'Linear, 5 V to 3.3 V', pins: pins('1=GND! 2=VOUT! 3=VIN!'),
    note: 'Drops ≈ 1.1 V, so it cannot run from a single LiPo cell. Needs 10 µF at the input and 22 µF at the output. It turns the voltage drop into heat: 5 V to 3.3 V at 500 mA is 0.85 W.',
  },
  {
    id: 'AP2112K-3.3', name: 'AP2112K-3.3 regulator (600 mA)', prefix: 'U', footprint: 'SOT-23-5', value: 'AP2112K-3.3', mpn: 'AP2112K-3.3TRG1', manufacturer: 'Diodes Incorporated', height: 1.2,
    description: 'Low-dropout, works from a LiPo cell', pins: pins('1=VIN! 2=GND! 3=EN 4=NC# 5=VOUT!'),
    note: 'Tie EN to VIN to keep it on. 1 µF ceramic at the input and at the output.',
  },
  {
    id: 'MCP73831', name: 'MCP73831 LiPo charger', prefix: 'U', footprint: 'SOT-23-5', value: 'MCP73831-2', mpn: 'MCP73831T-2ACI/OT', manufacturer: 'Microchip', height: 1.2,
    description: 'Single cell, 4.2 V, up to 500 mA', pins: pins('1=STAT 2=VSS! 3=VBAT! 4=VDD! 5=PROG'),
    note: 'Charge current = 1000 V / R(PROG): 2 kΩ gives 500 mA, 10 kΩ gives 100 mA. Do not exceed 1C of the cell. 4.7 µF on VDD and on VBAT.',
  },
  { id: 'USBLC6-2SC6', name: 'USBLC6-2 USB ESD protection', prefix: 'U', footprint: 'SOT-23-6', value: 'USBLC6-2SC6', mpn: 'USBLC6-2SC6', manufacturer: 'STMicroelectronics', height: 1.2, pins: pins('1=IO1 2=GND! 3=IO2 4=IO2 5=VBUS! 6=IO1'), note: 'Pins 1 and 6 are the same line, and so are 3 and 4: route D- through one pair and D+ through the other, close to the connector.' },
  { id: 'FUSE-1206', name: 'Resettable fuse 1206', prefix: 'F', footprint: 'Fuse_1206_3216Metric', value: '500mA', height: 0.8 },
]);

const SMD_SIZES = [['0402', '1005'], ['0603', '1608'], ['0805', '2012'], ['1206', '3216']];
add('Passives', [
  ...SMD_SIZES.map(([s, m]) => ({ id: `R-${s}`, name: `Resistor ${s}`, prefix: 'R', footprint: `R_${s}_${m}Metric`, value: '10k', height: 0.5 })),
  { id: 'R-THT', name: 'Resistor through-hole ¼ W', prefix: 'R', footprint: 'R_Axial_DIN0207_L6.3mm_D2.5mm_P10.16mm_Horizontal', value: '10k', height: 2.5 },
  ...SMD_SIZES.map(([s, m]) => ({ id: `C-${s}`, name: `Capacitor ${s}`, prefix: 'C', footprint: `C_${s}_${m}Metric`, value: s === '0805' || s === '1206' ? '10uF' : '100nF', height: s === '0402' ? 0.5 : s === '0603' ? 0.8 : 1.25 })),
  { id: 'C-DISC', name: 'Ceramic capacitor through-hole', prefix: 'C', footprint: 'C_Disc_D5.0mm_W2.5mm_P5.00mm', value: '100nF', height: 5 },
  { id: 'CP-D5', name: 'Electrolytic capacitor Ø5 mm', prefix: 'C', footprint: 'CP_Radial_D5.0mm_P2.50mm', value: '10uF', height: 11, pins: pins('1=+ 2=-') },
  { id: 'CP-D8', name: 'Electrolytic capacitor Ø8 mm', prefix: 'C', footprint: 'CP_Radial_D8.0mm_P3.50mm', value: '470uF', height: 12, pins: pins('1=+ 2=-') },
  { id: 'L-0603', name: 'Inductor 0603', prefix: 'L', footprint: 'L_0603_1608Metric', value: '10uH', height: 0.8 },
  { id: 'L-4018', name: 'Power inductor 4 × 4 mm', prefix: 'L', footprint: 'L_Bourns-SRN4018', value: '10uH', mpn: 'SRN4018-100M', manufacturer: 'Bourns', height: 1.8 },
  { id: 'L-THT', name: 'Inductor through-hole', prefix: 'L', footprint: 'L_Axial_L7.0mm_D3.3mm_P10.16mm_Horizontal_Fastron_MICC', value: '10uH', height: 3.3 },
  { id: 'POT-3296W', name: 'Trimmer 3296W (multi-turn)', prefix: 'RV', footprint: 'Potentiometer_Bourns_3296W_Vertical', value: '10k', mpn: '3296W-1-103LF', manufacturer: 'Bourns', height: 10, pins: pins('1=1 2=WIPER 3=3') },
  { id: 'POT-3386P', name: 'Trimmer 3386P (single-turn)', prefix: 'RV', footprint: 'Potentiometer_Bourns_3386P_Vertical', value: '10k', mpn: '3386P-1-103LF', manufacturer: 'Bourns', height: 5, pins: pins('1=1 2=WIPER 3=3') },
  { id: 'XTAL-HC49', name: 'Crystal HC-49S', prefix: 'Y', footprint: 'Crystal_HC49-4H_Vertical', value: '16MHz', height: 3.5 },
]);

add('Diodes and LEDs', [
  { id: 'LED-0603', name: 'LED 0603', prefix: 'D', footprint: 'LED_0603_1608Metric', value: 'red', height: 0.6, pins: AK },
  { id: 'LED-0805', name: 'LED 0805', prefix: 'D', footprint: 'LED_0805_2012Metric', value: 'red', height: 0.8, pins: AK },
  { id: 'LED-5MM', name: 'LED 5 mm', prefix: 'D', footprint: 'LED_D5.0mm', value: 'red', height: 8.6, pins: AK },
  { id: 'WS2812B', name: 'WS2812B addressable LED (5050)', prefix: 'D', footprint: 'LED_WS2812B_PLCC4_5.0x5.0mm_P3.2mm', value: 'WS2812B', mpn: 'WS2812B', manufacturer: 'Worldsemi', height: 1.6, pins: pins('1=VDD! 2=DOUT 3=GND! 4=DIN') },
  { id: 'WS2812B-2020', name: 'WS2812B-2020 addressable LED', prefix: 'D', footprint: 'LED_WS2812B-2020_PLCC4_2.0x2.0mm', value: 'WS2812B-2020', mpn: 'WS2812B-2020', manufacturer: 'Worldsemi', height: 0.85, pins: pins('1=DOUT 2=GND! 3=DIN 4=VDD!') },
  { id: 'D-1N4148W', name: '1N4148W signal diode (SOD-123)', prefix: 'D', footprint: 'D_SOD-123', value: '1N4148W', mpn: '1N4148W', height: 1.1, pins: AK },
  { id: 'D-SS14', name: 'SS14 Schottky diode (1 A)', prefix: 'D', footprint: 'D_SMA', value: 'SS14', mpn: 'SS14', height: 2.2, pins: AK },
  { id: 'D-M7', name: 'M7 rectifier (SMD 1N4007)', prefix: 'D', footprint: 'D_SMA', value: 'M7', mpn: 'M7', height: 2.2, pins: AK },
  { id: 'D-1N4007', name: '1N4007 rectifier (through-hole)', prefix: 'D', footprint: 'D_DO-41_SOD81_P10.16mm_Horizontal', value: '1N4007', mpn: '1N4007', height: 2.7, pins: AK },
  { id: 'D-1N4148', name: '1N4148 signal diode (through-hole)', prefix: 'D', footprint: 'D_DO-35_SOD27_P7.62mm_Horizontal', value: '1N4148', mpn: '1N4148', height: 1.9, pins: AK },
]);

add('Transistors and ICs', [
  { id: 'MMBT2222A', name: 'MMBT2222A NPN (SOT-23)', prefix: 'Q', footprint: 'SOT-23', value: 'MMBT2222A', mpn: 'MMBT2222A', height: 1.1, pins: pins('1=B 2=E 3=C') },
  { id: 'PN2222A', name: 'PN2222A NPN (TO-92)', prefix: 'Q', footprint: 'TO-92_Inline_Wide', value: 'PN2222A', mpn: 'PN2222A', height: 5, pins: pins('1=E 2=B 3=C'), note: 'Check the pin order of the exact part you buy: some TO-92 2N2222 types are C-B-E.' },
  { id: 'AO3400A', name: 'AO3400A N-MOSFET (SOT-23)', prefix: 'Q', footprint: 'SOT-23', value: 'AO3400A', mpn: 'AO3400A', manufacturer: 'Alpha & Omega', height: 1.1, pins: pins('1=G 2=S 3=D'), description: 'Switches motors and LED strips from a 3.3 V pin' },
  { id: 'AO3401A', name: 'AO3401A P-MOSFET (SOT-23)', prefix: 'Q', footprint: 'SOT-23', value: 'AO3401A', mpn: 'AO3401A', manufacturer: 'Alpha & Omega', height: 1.1, pins: pins('1=G 2=S 3=D'), description: 'High-side switch, reverse-polarity protection' },
  { id: 'CH340C', name: 'CH340C USB-UART bridge', prefix: 'U', footprint: 'SOIC-16_3.9x9.9mm_P1.27mm', value: 'CH340C', mpn: 'CH340C', manufacturer: 'WCH', height: 1.75, pins: pins('1=GND! 2=TXD 3=RXD 4=V3 5=UD+ 6=UD- 7=NC# 8=NC# 9=CTS 10=DSR 11=RI 12=DCD 13=DTR 14=RTS 15=R232 16=VCC!'), note: 'At 3.3 V, tie V3 to VCC; at 5 V, put 100 nF from V3 to GND.' },
  { id: 'SOIC-8', name: 'Generic IC SOIC-8', prefix: 'U', footprint: 'SOIC-8_3.9x4.9mm_P1.27mm', value: 'SOIC-8', height: 1.75 },
  { id: 'DIP-8', name: 'Generic IC DIP-8', prefix: 'U', footprint: 'DIP-8_W7.62mm', value: 'DIP-8', height: 4.5 },
  { id: 'TO-220', name: 'Generic TO-220 (regulator, MOSFET)', prefix: 'U', footprint: 'TO-220-3_Vertical', value: 'TO-220', height: 19 },
]);

add('Switches and sound', [
  { id: 'SW-TL3342', name: 'Push button SMD 5.2 mm', prefix: 'SW', footprint: 'SW_SPST_TL3342', value: 'Button', mpn: 'TL3342F160QG', manufacturer: 'E-Switch', height: 1.5, pins: pins('1=1 2=2') },
  { id: 'SW-6MM', name: 'Push button through-hole 6 mm', prefix: 'SW', footprint: 'SW_PUSH_6mm', value: 'Button', mpn: 'B3F-1000', manufacturer: 'Omron', height: 4.3, pins: pins('1=1 2=2') },
  { id: 'SW-SLIDE', name: 'Slide switch through-hole', prefix: 'SW', footprint: 'SW_Slide_SPDT_Straight_CK_OS102011MS2Q', value: 'SPDT', mpn: 'OS102011MS2QN1', manufacturer: 'C&K', height: 5, pins: pins('1=A 2=COM 3=B') },
  { id: 'SW-PCM12', name: 'Slide switch SMD', prefix: 'SW', footprint: 'SW_SPDT_PCM12', value: 'SPDT', mpn: 'PCM12SMTR', manufacturer: 'C&K', height: 1.4, pins: pins('1=A 2=COM 3=B'), note: 'Rated 300 mA: use it for an enable signal, not for a high-current supply.' },
  { id: 'BUZZER', name: 'Buzzer 12 mm', prefix: 'BZ', footprint: 'Buzzer_12x9.5RM7.6', value: 'Active buzzer', height: 9.5, pins: pins('1=+ 2=-') },
]);

const header = (n: number, id = `HDR-1x${n}`) => ({ id, name: `Pin header 1 × ${n}`, prefix: 'J', footprint: `PinHeader_1x${String(n).padStart(2, '0')}_P2.54mm_Vertical`, value: `1x${n}`, height: 8.5 });
const USB_PINS = pins('A1=GND! A4=VBUS! A5=CC1 A6=D+ A7=D- A8=SBU1 A9=VBUS! A12=GND! B1=GND! B4=VBUS! B5=CC2 B6=D+ B7=D- B8=SBU2 B9=VBUS! B12=GND! S1=SHIELD');
const USB_NOTE = 'CC1 and CC2 each need their own 5.1 kΩ resistor to GND, or USB-C to USB-C cables give no power. Join the two D+ pads and the two D- pads.';
add('Connectors', [
  { id: 'USB-C', name: 'USB-C receptacle (HRO 16P)', prefix: 'J', footprint: 'USB_C_Receptacle_HRO_TYPE-C-31-M-12', value: 'USB-C', mpn: 'TYPE-C-31-M-12', manufacturer: 'Korean Hroparts Elec', height: 3.2, pins: USB_PINS, note: USB_NOTE },
  { id: 'USB-C-GCT', name: 'USB-C receptacle (GCT USB4105)', prefix: 'J', footprint: 'USB_C_Receptacle_GCT_USB4105-xx-A_16P_TopMnt_Horizontal', value: 'USB-C', mpn: 'USB4105-GF-A', manufacturer: 'GCT', height: 3.2, pins: USB_PINS, note: USB_NOTE },
  ...[1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 14, 15, 16, 20].map(n => header(n)),
  { id: 'HDR-2x3', name: 'Pin header 2 × 3', prefix: 'J', footprint: 'PinHeader_2x03_P2.54mm_Vertical', value: '2x3', height: 8.5 },
  { id: 'HDR-2x5', name: 'Pin header 2 × 5', prefix: 'J', footprint: 'PinHeader_2x05_P2.54mm_Vertical', value: '2x5', height: 8.5 },
  ...[4, 6, 7, 8, 14, 15, 20].map(n => ({ id: `SKT-1x${n}`, name: `Pin socket 1 × ${n}`, prefix: 'J', footprint: `PinSocket_1x${String(n).padStart(2, '0')}_P2.54mm_Vertical`, value: `Socket 1x${n}`, height: 8.5 })),
  { id: 'JST-PH-2', name: 'JST PH 2 pins (LiPo), through-hole', prefix: 'J', footprint: 'JST_PH_B2B-PH-K_1x02_P2.00mm_Vertical', value: 'LiPo', mpn: 'B2B-PH-K-S', manufacturer: 'JST', height: 6, note: 'LiPo plugs do not share one polarity: check your battery before plugging it in. Rated 2 A.' },
  { id: 'JST-PH-2-SMD', name: 'JST PH 2 pins (LiPo), SMD right angle', prefix: 'J', footprint: 'JST_PH_S2B-PH-SM4-TB_1x02-1MP_P2.00mm_Horizontal', value: 'LiPo', mpn: 'S2B-PH-SM4-TB', manufacturer: 'JST', height: 5.5, note: 'LiPo plugs do not share one polarity: check your battery before plugging it in. Rated 2 A.' },
  { id: 'QWIIC', name: 'Qwiic / STEMMA QT (JST SH 4 pins)', prefix: 'J', footprint: 'JST_SH_SM04B-SRSS-TB_1x04-1MP_P1.00mm_Horizontal', value: 'Qwiic', mpn: 'SM04B-SRSS-TB', manufacturer: 'JST', height: 2.95, pins: pins('1=GND! 2=3V3! 3=SDA 4=SCL') },
  { id: 'TERM-2', name: 'Screw terminal 2 poles', prefix: 'J', footprint: 'TerminalBlock_Phoenix_MKDS-1,5-2-5.08_1x02_P5.08mm_Horizontal', value: 'Terminal 2P', mpn: '1715721', manufacturer: 'Phoenix Contact', height: 10 },
  { id: 'TERM-3', name: 'Screw terminal 3 poles', prefix: 'J', footprint: 'TerminalBlock_Phoenix_MKDS-1,5-3-5.08_1x03_P5.08mm_Horizontal', value: 'Terminal 3P', mpn: '1715734', manufacturer: 'Phoenix Contact', height: 10 },
  { id: 'XT30', name: 'XT30 power connector', prefix: 'J', footprint: 'AMASS_XT30U-M_1x02_P5.0mm_Vertical', value: 'XT30', mpn: 'XT30U-M', manufacturer: 'AMASS', height: 12 },
  { id: 'XT60', name: 'XT60 power connector', prefix: 'J', footprint: 'AMASS_XT60-M_1x02_P7.20mm_Vertical', value: 'XT60', mpn: 'XT60-M', manufacturer: 'AMASS', height: 16 },
]);

add('Mechanical', [
  { id: 'HOLE-M2', name: 'Mounting hole M2', prefix: 'H', footprint: 'MountingHole_2.2mm_M2', value: 'M2', height: 0 },
  { id: 'HOLE-M2.5', name: 'Mounting hole M2.5', prefix: 'H', footprint: 'MountingHole_2.7mm_M2.5', value: 'M2.5', height: 0 },
  { id: 'HOLE-M3', name: 'Mounting hole M3', prefix: 'H', footprint: 'MountingHole_3.2mm_M3', value: 'M3', height: 0 },
]);

export const PARTS: Record<string, PartDef> = Object.fromEntries(PARTS_LIST.map(p => [p.id, p]));
export const CATEGORIES = [...new Set(PARTS_LIST.map(p => p.category))];

// Component made from an imported footprint.
export const CUSTOM_PART: PartDef = { id: 'CUSTOM', category: 'Custom', name: 'Custom footprint', prefix: 'U', footprint: '', value: '', height: 2 };
export const partOf = (id: string): PartDef => PARTS[id] ?? CUSTOM_PART;
