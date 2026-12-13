/**
 * The printers Jarvis knows by sight.
 *
 * A printer reports a name and sometimes a model; this matches that text to a
 * known machine so its card can show what it is. Each entry names a picture
 * file: when public/assets/Printers/<image>.png exists it is used, and when
 * it does not the card shows a drawing of that kind of machine instead (see
 * PrinterArt). Adding a photo for a model is dropping in a file with the
 * right name; nothing here has to change.
 */

/** The shape of the machine, for the drawing used when there is no photo. */
export type PrinterForm = 'enclosed' | 'bedslinger' | 'resin' | 'delta';

export interface KnownPrinter {
  brand: string;
  name: string;
  /** File name, without .png, under public/assets/Printers. */
  image: string;
  form: PrinterForm;
}

type Entry = [pattern: RegExp, name: string, image: string, form: PrinterForm];

// Within a brand the more specific names come first: "A1 MINI" before "A1".
const CATALOG: Array<[brand: string, entries: Entry[]]> = [
  ['Bambu Lab', [
    [/H2D/, 'H2D', 'H2D', 'enclosed'],
    [/H2S/, 'H2S', 'H2S', 'enclosed'],
    [/H2C/, 'H2C', 'H2C', 'enclosed'],
    [/X1E/, 'X1E', 'X1E', 'enclosed'],
    [/X1 ?C|X1 ?CARBON|\bX1\b/, 'X1 Carbon', 'X1C', 'enclosed'],
    [/P2S/, 'P2S', 'P2S', 'enclosed'],
    [/P1S/, 'P1S', 'P1S', 'enclosed'],
    [/P1P/, 'P1P', 'P1P', 'enclosed'],
    [/A1 ?MINI/, 'A1 mini', 'A1mini', 'bedslinger'],
    [/\bA1\b/, 'A1', 'A1', 'bedslinger'],
  ]],
  ['Creality', [
    [/SPARKX ?I7|SPARK ?X ?I7/, 'SPARKX i7', 'SparkX-i7', 'bedslinger'],
    [/SPARKX ?I8|SPARK ?X ?I8/, 'SPARKX i8', 'SparkX-i8', 'bedslinger'],
    [/K2 ?PLUS/, 'K2 Plus', 'K2-Plus', 'enclosed'],
    [/K2 ?PRO/, 'K2 Pro', 'K2-Pro', 'enclosed'],
    [/\bK2\b/, 'K2', 'K2', 'enclosed'],
    [/K1 ?MAX/, 'K1 Max', 'K1-Max', 'enclosed'],
    [/K1C/, 'K1C', 'K1C', 'enclosed'],
    [/K1 ?SE/, 'K1 SE', 'K1-SE', 'enclosed'],
    [/\bK1\b/, 'K1', 'K1', 'enclosed'],
    [/CREALITY HI|\bHI COMBO\b/, 'Creality Hi', 'Creality-Hi', 'bedslinger'],
    [/ENDER-?3 ?V3 ?KE/, 'Ender-3 V3 KE', 'Ender-3-V3-KE', 'bedslinger'],
    [/ENDER-?3 ?V3 ?PLUS/, 'Ender-3 V3 Plus', 'Ender-3-V3-Plus', 'bedslinger'],
    [/ENDER-?3 ?V3 ?SE/, 'Ender-3 V3 SE', 'Ender-3-V3-SE', 'bedslinger'],
    [/ENDER-?3 ?V3/, 'Ender-3 V3', 'Ender-3-V3', 'bedslinger'],
    [/ENDER-?5 ?MAX/, 'Ender-5 Max', 'Ender-5-Max', 'enclosed'],
    [/ENDER-?3/, 'Ender-3', 'Ender-3', 'bedslinger'],
    [/CR-?10/, 'CR-10', 'CR-10', 'bedslinger'],
    [/HALOT/, 'Halot', 'Halot', 'resin'],
  ]],
  ['Elegoo', [
    [/CENTAURI CARBON 2|\bCC2\b/, 'Centauri Carbon 2', 'Centauri-Carbon-2', 'enclosed'],
    [/CENTAURI CARBON/, 'Centauri Carbon', 'Centauri-Carbon', 'enclosed'],
    [/CENTAURI/, 'Centauri', 'Centauri', 'enclosed'],
    [/ORANGESTORM|GIGA/, 'OrangeStorm Giga', 'OrangeStorm-Giga', 'bedslinger'],
    [/NEPTUNE 4 ?MAX/, 'Neptune 4 Max', 'Neptune-4-Max', 'bedslinger'],
    [/NEPTUNE 4 ?PLUS/, 'Neptune 4 Plus', 'Neptune-4-Plus', 'bedslinger'],
    [/NEPTUNE 4 ?PRO/, 'Neptune 4 Pro', 'Neptune-4-Pro', 'bedslinger'],
    [/NEPTUNE/, 'Neptune 4', 'Neptune-4', 'bedslinger'],
    [/SATURN/, 'Saturn 4 Ultra', 'Saturn-4-Ultra', 'resin'],
    [/MARS/, 'Mars 5 Ultra', 'Mars-5-Ultra', 'resin'],
  ]],
  ['Prusa', [
    [/CORE ?ONE/, 'CORE One', 'Prusa-CORE-One', 'enclosed'],
    [/PRUSA ?XL|\bXL\b/, 'Prusa XL', 'Prusa-XL', 'enclosed'],
    [/MK4S?|MK3/, 'MK4S', 'Prusa-MK4S', 'bedslinger'],
    [/PRUSA ?MINI|\bMINI\+/, 'MINI+', 'Prusa-MINI', 'bedslinger'],
    [/SL1/, 'SL1S', 'Prusa-SL1S', 'resin'],
  ]],
  ['Anycubic', [
    [/KOBRA ?S1/, 'Kobra S1', 'Kobra-S1', 'enclosed'],
    [/KOBRA 3 ?MAX/, 'Kobra 3 Max', 'Kobra-3-Max', 'bedslinger'],
    [/KOBRA 3/, 'Kobra 3', 'Kobra-3', 'bedslinger'],
    [/KOBRA/, 'Kobra 2', 'Kobra-2', 'bedslinger'],
    [/PHOTON/, 'Photon Mono', 'Photon-Mono', 'resin'],
  ]],
  ['Qidi', [
    [/PLUS ?4/, 'Plus4', 'Qidi-Plus4', 'enclosed'],
    [/\bQ2\b/, 'Q2', 'Qidi-Q2', 'enclosed'],
    [/Q1 ?PRO/, 'Q1 Pro', 'Qidi-Q1-Pro', 'enclosed'],
    [/X-?MAX/, 'X-Max 3', 'Qidi-X-Max-3', 'enclosed'],
    [/X-?PLUS/, 'X-Plus 3', 'Qidi-X-Plus-3', 'enclosed'],
    [/QIDI/, 'Qidi', 'Qidi', 'enclosed'],
  ]],
  ['Sovol', [
    [/SV08/, 'SV08', 'Sovol-SV08', 'enclosed'],
    [/SOVOL ?ZERO/, 'Zero', 'Sovol-Zero', 'enclosed'],
    [/SV0[67]/, 'SV06', 'Sovol-SV06', 'bedslinger'],
  ]],
  ['Voron', [
    [/TRIDENT/, 'Trident', 'Voron-Trident', 'enclosed'],
    [/VORON ?0|V0\.?\d/, 'Voron 0', 'Voron-0', 'enclosed'],
    [/VORON|V2\.4/, 'Voron 2.4', 'Voron-2.4', 'enclosed'],
  ]],
  ['FlashForge', [
    [/AD5X/, 'AD5X', 'FlashForge-AD5X', 'enclosed'],
    [/5M ?PRO/, 'Adventurer 5M Pro', 'Adventurer-5M-Pro', 'enclosed'],
    [/ADVENTURER|5M/, 'Adventurer 5M', 'Adventurer-5M', 'enclosed'],
    [/CREATOR|GUIDER/, 'Creator', 'FlashForge-Creator', 'enclosed'],
  ]],
  ['AnkerMake', [
    [/M5C/, 'M5C', 'AnkerMake-M5C', 'bedslinger'],
    [/ANKER|\bM5\b/, 'M5', 'AnkerMake-M5', 'bedslinger'],
  ]],
  ['Snapmaker', [
    [/SNAPMAKER ?U1|\bU1\b/, 'U1', 'Snapmaker-U1', 'enclosed'],
    [/ARTISAN/, 'Artisan', 'Snapmaker-Artisan', 'enclosed'],
    [/SNAPMAKER|\bJ1\b/, 'J1', 'Snapmaker-J1', 'enclosed'],
  ]],
  ['Formlabs', [
    [/FORM ?4L/, 'Form 4L', 'Form-4L', 'resin'],
    [/FORM ?\d|FORMLABS/, 'Form 4', 'Form-4', 'resin'],
  ]],
  ['FLSUN', [
    [/FLSUN|\bT1\b|\bS1\b|V400|SUPER ?RACER/, 'T1', 'FLSUN-T1', 'delta'],
  ]],
  ['UltiMaker', [[/ULTIMAKER|\bS[357]\b/, 'S7', 'UltiMaker-S7', 'enclosed']]],
  ['Raise3D', [[/RAISE ?3D|PRO ?3/, 'Pro3', 'Raise3D-Pro3', 'enclosed']]],
  ['Artillery', [[/ARTILLERY|SIDEWINDER/, 'Sidewinder X4', 'Sidewinder-X4', 'bedslinger']]],
  ['Two Trees', [[/SK1/, 'SK1', 'TwoTrees-SK1', 'enclosed']]],
  ['RatRig', [[/RAT ?RIG|V-?CORE/, 'V-Core', 'RatRig-V-Core', 'enclosed']]],
  ['Kingroon', [[/KINGROON|KLP1/, 'KLP1', 'Kingroon-KLP1', 'enclosed']]],
];

/** Brands whose model names are short enough to collide with others' ("A1", "K1", "XL"). */
const BRAND_WORDS: Record<string, RegExp> = {
  'Bambu Lab': /BAMBU/, Creality: /CREALITY|ENDER|SPARK/, Elegoo: /ELEGOO|CENTAURI|NEPTUNE/, Prusa: /PRUSA/,
  Anycubic: /ANYCUBIC|KOBRA|PHOTON/, Qidi: /QIDI/, Sovol: /SOVOL/, FlashForge: /FLASHFORGE|ADVENTURER/,
};

/**
 * The known machine a printer's name and model point to. `brand` is the brand
 * Jarvis already knows the printer by (from how it connected), and narrows
 * the search to that brand first.
 */
export function knownPrinter(printer: { name: string; model?: string; brand?: string }): KnownPrinter | null {
  const text = `${printer.model ?? ''} ${printer.name}`.toUpperCase();
  const own = { bambu: 'Bambu Lab', creality: 'Creality', elegoo: 'Elegoo' }[printer.brand ?? ''];
  const find = (only?: string): KnownPrinter | null => {
    for (const [brand, entries] of CATALOG) {
      if (only && brand !== only) continue;
      for (const [pattern, name, image, form] of entries) {
        if (pattern.test(text)) return { brand, name, image, form };
      }
    }
    return null;
  };
  if (own) return find(own);
  // A Klipper printer can be any make: trust a brand word in its name before a bare model number.
  for (const [brand, word] of Object.entries(BRAND_WORDS)) {
    if (word.test(text)) { const hit = find(brand); if (hit) return hit; }
  }
  return find();
}

/** The drawing to use when nothing matches. */
export function fallbackForm(brand?: string): PrinterForm {
  return brand === 'bambu' || brand === 'elegoo' ? 'enclosed' : 'bedslinger';
}

/** Every picture file name the catalog looks for, for whoever is adding photos. */
export const CATALOG_IMAGES: string[] = CATALOG.flatMap(([, entries]) => entries.map((e) => e[2]));
