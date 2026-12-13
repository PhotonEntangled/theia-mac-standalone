import type { JarvisFunction } from './functions';

/**
 * The boot-build scene: a hologram of the Emag boot and a parts order sent to
 * PCBWay, after which Jarvis says he cannot find an electromagnet. The workshop
 * tool shelf is still here.
 *
 * A second scene outfits the workbench on $100: the budget card is tapped,
 * Jarvis flicks through the store apps, opens Temu and orders, and later the
 * $0 gifts (the phone chargers) pop up.
 *
 * Only the tool shelf is offered to Jarvis himself. The other steps are
 * `automationOnly`: they run from the scripted automations, so he cannot start
 * one on his own and talk over the scripted line.
 *
 * Everything here is a show. Nothing is bought and no card is charged: the
 * tools only tell SceneLayer which animation to play.
 */

export const SCENE_EVENT = 'jarvis:workshop-scene';
/** Fired by JarvisAssistant when a scripted line has finished playing. */
export const SCRIPTED_ENDED_EVENT = 'jarvis:scripted-reply-ended';

export type SceneStep = 'boot' | 'order' | 'tools' | 'card' | 'shop' | 'gifts' | 'close';

export interface SceneDetail {
  step: SceneStep;
  /** After the order is confirmed: Jarvis says the electromagnet line. */
  followUp?: boolean;
  /** Have Jarvis say "Done, sir." himself. For the on-screen button; the voice cue already says it. */
  say?: boolean;
  budget?: number;
  /** Wait this long before the step shows, so it lands on the right word of a spoken line. */
  delayMs?: number;
}

export function sendScene(detail: SceneDetail): void {
  window.dispatchEvent(new CustomEvent<SceneDetail>(SCENE_EVENT, { detail }));
}

export const BOOT_PROJECT_ID = 'emag-boots';
export const BOOT_PARTS = [
  { file: 'Emag Boot/Shin.glb', label: 'Shin plate', note: 'Titanium shell' },
  { file: 'Emag Boot/Calf.glb', label: 'Calf housing', note: 'Coil bay' },
  { file: 'Emag Boot/Actuators.glb', label: 'Actuators', note: '6 × linear' },
  { file: 'Emag Boot/Heel.glb', label: 'Heel', note: 'Ferromagnetic core' },
  { file: 'Emag Boot/Toe.glb', label: 'Toe cap', note: 'Flux plate' },
] as const;

export const DONE_LINE = 'Done, sir.';
/** What Jarvis says once the order has gone through. */
export const FOLLOW_UP_LINE =
  'However, sir, I am unable to find an electromagnet to meet those specs online.';
/** Shown on screen when the order is confirmed. */
export const ORDER_VENDOR = 'PCBWay';
export const ORDER_ETA = 'Should arrive in about a week';

export type OrderKind = 'pcb' | 'pcba' | 'cnc' | 'print' | 'sheet';

export interface OrderPart {
  id: string;
  kind: OrderKind;
  name: string;
  spec: string;
  qty: number;
  /** Which PCBWay service makes it. */
  service: string;
}

/** Seven parts, all things PCBWay makes. The electromagnet is not among them. */
export const ORDER_PARTS: OrderPart[] = [
  { id: 'driver', kind: 'pcb', name: 'Coil driver board', spec: '4-layer · 2 oz copper · ENIG', qty: 5, service: 'PCB' },
  { id: 'power', kind: 'pcba', name: 'Power stage board', spec: 'Assembled · both sides', qty: 5, service: 'Assembly' },
  { id: 'sole', kind: 'cnc', name: 'Sole plate', spec: '6061-T6 · anodised', qty: 2, service: 'CNC' },
  { id: 'heel', kind: 'cnc', name: 'Heel bracket', spec: '7075 · bead blast', qty: 2, service: 'CNC' },
  { id: 'shin', kind: 'print', name: 'Shin shell', spec: 'Nylon PA12 · MJF', qty: 2, service: '3D print' },
  { id: 'calf', kind: 'print', name: 'Calf housing', spec: 'Nylon PA12 · MJF', qty: 2, service: '3D print' },
  { id: 'tray', kind: 'sheet', name: 'Battery tray', spec: '1.5 mm aluminium · bent', qty: 2, service: 'Sheet metal' },
];

export type ToolArt =
  | 'iron' | 'drill' | 'meter' | 'calipers' | 'drivers' | 'glue' | 'cutters'
  | 'mat' | 'microscope' | 'power' | 'whiteboard' | 'light' | 'rework';

export interface WorkshopTool {
  id: string;
  name: string;
  detail: string;
  owned: boolean;
  art: ToolArt;
}

/**
 * Owned tools show a picture. Drop a real photo at
 * public/assets/workshop/tools/<id>.png and it replaces the line drawing.
 */
export const WORKSHOP_TOOLS: WorkshopTool[] = [
  { id: 'soldering-iron', name: 'Soldering iron', detail: '60 W · temperature controlled', owned: true, art: 'iron' },
  { id: 'dewalt-drill', name: 'DeWalt drill', detail: '20 V · brushless', owned: true, art: 'drill' },
  { id: 'multimeter', name: 'Multimeter', detail: 'True RMS · auto-ranging', owned: true, art: 'meter' },
  { id: 'assembly-mat', name: 'Assembly mat', detail: 'Heat-safe work surface', owned: false, art: 'mat' },
  { id: 'calipers', name: 'Digital calipers', detail: '150 mm · 0.01 mm', owned: true, art: 'calipers' },
  { id: 'microscope', name: 'Microscope', detail: 'Board inspection', owned: false, art: 'microscope' },
  { id: 'screwdrivers', name: 'Precision drivers', detail: '48-bit set', owned: true, art: 'drivers' },
  { id: 'power-source', name: 'Power source', detail: 'Bench supply', owned: false, art: 'power' },
  { id: 'hot-glue', name: 'Hot glue gun', detail: 'Dual temperature', owned: true, art: 'glue' },
  { id: 'white-board', name: 'White board', detail: 'Planning wall', owned: false, art: 'whiteboard' },
  { id: 'flush-cutters', name: 'Flush cutters', detail: 'Hardened steel', owned: true, art: 'cutters' },
  { id: 'overhead-lighting', name: 'Overhead lighting', detail: 'Bench illumination', owned: false, art: 'light' },
  { id: 'rework-station', name: 'Solder rework station', detail: 'Hot air · 858D class', owned: false, art: 'rework' },
];

export interface ShopItem {
  id: string;
  name: string;
  image: string;
  /** The listed price. */
  price: number;
  /** The crossed-out price, when the listing has one. */
  was?: number;
  tag: string;
  /** The drawing shown when there is no photo at `image`. */
  art?: 'storage' | 'light';
  /** The empty shelf slot this fills, if any. */
  fills?: string;
}

/**
 * What Jarvis buys to outfit the workbench: the things asked for that cost
 * money. $98.63 in total, which is the figure he says out loud, and leaves
 * $1.37 of the hundred. The phone chargers are not here: they come as the $0
 * gifts below.
 *
 * The two organizers and the microscope carry the prices printed on their
 * Temu ads. Lighting has no product photo yet: put one at the path given and
 * it is used; until then a simple drawing stands in.
 */
export const SHOP_ITEMS: ShopItem[] = [
  { id: 'storage', name: 'Multi-drawer parts organizer, 30 drawers', image: '/assets/workshop/shop/storage.jpg', art: 'storage', price: 19.15, was: 90.45, tag: '78% off' },
  { id: 'storage-bins', name: 'Wall-mounted storage bins organizer', image: '/assets/workshop/shop/storage-bins.jpg', art: 'storage', price: 16.05, was: 102.89, tag: '84% off' },
  { id: 'microscope', name: '1200X digital microscope, 8 LED', image: '/assets/workshop/shop/microscope.avif', price: 24.45, was: 141.44, tag: '82% off', fills: 'microscope' },
  { id: 'light-panel', name: 'LED white board, 16"', image: '/assets/workshop/shop/light-panel.avif', price: 11.96, was: 49.99, tag: '1.7K+ sold', fills: 'white-board' },
  { id: 'lighting', name: 'LED workbench light bar', image: '/assets/workshop/shop/lighting.png', art: 'light', price: 12.04, was: 29.99, tag: 'Lightning deal', fills: 'overhead-lighting' },
  { id: 'assembly-mat', name: 'Silicone repair mat, extra large', image: '/assets/workshop/shop/assembly-mat.avif', price: 14.98, was: 19.39, tag: '#4 Best seller', fills: 'assembly-mat' },
];

/** The $0 gifts: the phone chargers and the hand-held pocket camera. `was` is the real listing price. */
export const GIFT_ITEMS: ShopItem[] = [
  { id: 'power-station', name: '90000mAh portable power bank', image: '/assets/workshop/shop/power-station.avif', price: 0, was: 25.5, tag: '$0 gift' },
  { id: 'mag-power-bank', name: '10000mAh magnetic power bank', image: '/assets/workshop/shop/mag-power-bank.avif', price: 0, was: 15.19, tag: '$0 gift' },  { id: 'pocket-camera', name: 'W&O 4K pocket camera', image: '/assets/workshop/shop/pocket-camera.avif', price: 0, was: 28.19, tag: '$0 gift' },
];

export const SHOP_TOTAL = SHOP_ITEMS.reduce((sum, item) => sum + item.price, 0);

export const money = (n: number): string => `${n < 0 ? '-' : ''}$${Math.abs(n).toFixed(2)}`;

const none = { type: 'object', properties: {}, required: [] };

export const SCENE_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'show_boot_hologram',
    automationOnly: true,
    label: 'Boot Hologram',
    description: 'Open the EMAG-Boots project and project the flight boot as an exploded hologram',
    tool: {
      type: 'function',
      name: 'show_boot_hologram',
      description:
        'Open the EMAG-Boots project and show the flight boot as a hologram with its parts floating apart. ' +
        'Use when the user asks about the boot, the boots, or the EMAG boots project.',
      parameters: none,
    },
    handler: () => {
      sendScene({ step: 'boot' });
      return { success: true, message: 'The flight boot hologram is on screen in the EMAG-Boots project.' };
    },
  },
  {
    name: 'order_project_parts',
    automationOnly: true,
    label: 'Order Parts',
    description: 'Go to the home screen and send the boot parts to PCBWay',
    tool: {
      type: 'function',
      name: 'order_project_parts',
      description:
        'Order the parts for the boot project from PCBWay: switches to the home screen and shows the boards, CNC parts, 3D prints and sheet metal being sent. ' +
        'By default Jarvis then says he cannot find an electromagnet; set follow_up false to stop after the order.',
      parameters: {
        type: 'object',
        properties: { follow_up: { type: 'boolean', description: 'Say the electromagnet line afterwards. Default true.' } },
        required: [],
      },
    },
    handler: (args) => {
      sendScene({ step: 'order', followUp: args.follow_up !== false });
      return { success: true };
    },
  },
  {
    name: 'show_workshop_tools',
    label: 'Workshop Tools',
    description: 'Pull up the workshop tools shelf: what is owned and what is missing',
    tool: {
      type: 'function',
      name: 'show_workshop_tools',
      description:
        'Pull up the workshop tools repository on screen, a shelf the user can scroll through. ' +
        'Owned: ' + WORKSHOP_TOOLS.filter((t) => t.owned).map((t) => t.name).join(', ') + '. ' +
        'Missing: ' + WORKSHOP_TOOLS.filter((t) => !t.owned).map((t) => t.name).join(', ') + '. ' +
        'Use when the user asks what tools or equipment the workshop has or lacks.',
      parameters: none,
    },
    handler: () => {
      sendScene({ step: 'tools' });
      return {
        success: true,
        owned: WORKSHOP_TOOLS.filter((t) => t.owned).map((t) => t.name),
        missing: WORKSHOP_TOOLS.filter((t) => !t.owned).map((t) => t.name),
      };
    },
  },
  {
    name: 'shop_workshop_upgrades',
    automationOnly: true,
    label: 'Outfit Workbench',
    description: 'Play the workbench shopping run: card tap, the store apps, then the Temu order',
    tool: {
      type: 'function',
      name: 'shop_workshop_upgrades',
      description:
        'Play the workbench shopping run on screen: the budget card is tapped, Jarvis looks through the store apps, opens Temu and orders.',
      parameters: {
        type: 'object',
        properties: { budget: { type: 'number', description: 'Budget in dollars. Default 100.' } },
        required: [],
      },
    },
    handler: (args) => {
      const budget = typeof args.budget === 'number' && args.budget > 0 ? args.budget : 100;
      sendScene({ step: 'shop', budget });
      return { success: true };
    },
  },
  {
    name: 'show_free_gifts',
    automationOnly: true,
    label: 'Free Gifts',
    description: 'Pop up the $0 gifts that came with the Temu order: the phone chargers',
    tool: {
      type: 'function',
      name: 'show_free_gifts',
      description: 'Pop up the $0 gifts that came with the Temu order (the phone chargers).',
      parameters: {
        type: 'object',
        properties: { delay_ms: { type: 'number', description: 'Wait before the pop-up appears. Default 0.' } },
        required: [],
      },
    },
    handler: (args) => {
      sendScene({ step: 'gifts', delayMs: typeof args.delay_ms === 'number' ? args.delay_ms : 0 });
      return { success: true };
    },
  },
];
