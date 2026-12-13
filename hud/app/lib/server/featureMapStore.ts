import fs from 'fs';
import path from 'path';
import { resolveJarvisDataDir } from './dataDir';

export type FeatureMapMode = 'debby' | 'nz-tradies' | 'kurzgesagt' | 'dark-factory';
export type FeatureMapStatus = 'unlocked' | 'in_progress' | 'planned' | 'locked';

export interface FeatureMapItem {
  id: string;
  code: string;
  title: string;
  summary: string;
  effort: 1 | 2 | 3 | 4 | 5;
  value: 1 | 2 | 3 | 4 | 5;
  status: FeatureMapStatus;
  goalPrompt: string;
  podMode: FeatureMapMode;
  updatedAt: number;
}

type StoreShape = Record<string, FeatureMapItem[]>;

const STORE_FILE = () => path.join(resolveJarvisDataDir(), 'feature-maps.json');

function clamp1to5(n: unknown, fallback = 3): 1 | 2 | 3 | 4 | 5 {
  const v = Math.round(Number(n));
  if (v <= 1) return 1;
  if (v === 2) return 2;
  if (v === 3) return 3;
  if (v === 4) return 4;
  if (v >= 5) return 5;
  return fallback as 1 | 2 | 3 | 4 | 5;
}

export function normalizeFeatureStatus(s: unknown): FeatureMapStatus {
  if (s === 'unlocked' || s === 'in_progress' || s === 'planned' || s === 'locked') return s;
  return 'planned';
}

export function defaultFeatureMapForMode(mode: FeatureMapMode): FeatureMapItem[] {
  const now = Date.now();
  if (mode === 'debby') {
    return [
      {
        id: 'debby-d50-ledger',
        code: 'D1',
        title: 'OTC Ledger Sync',
        summary: 'Sync orthodoxy contention ledger statuses with primary citations before drafting.',
        effort: 1,
        value: 5,
        status: 'unlocked',
        goalPrompt: 'Audit research/orthodoxy-contention-ledger.md pending contentions and prepare primary source verification brief.',
        podMode: 'debby',
        updatedAt: now,
      },
      {
        id: 'debby-primary-steelman',
        code: 'D2',
        title: 'Primary Steelman Pass',
        summary: 'Run D50 symmetric parity steelman on rival metaphysical and theological claims.',
        effort: 2,
        value: 5,
        status: 'planned',
        goalPrompt: 'Build primary-source steelman + D50 parity check for active Debby debate contention.',
        podMode: 'debby',
        updatedAt: now,
      },
      {
        id: 'debby-prepublish-gate',
        code: 'D3',
        title: 'Pre-Publish Validator',
        summary: 'Enforce 80/20 editorial proof gate before any public justdebbyit.com article draft.',
        effort: 3,
        value: 5,
        status: 'unlocked',
        goalPrompt: 'Verify quote/inference/judgment separation and Gate A provenance tags across pending Debby drafts.',
        podMode: 'debby',
        updatedAt: now,
      },
      {
        id: 'debby-digestible-essay',
        code: 'D4',
        title: 'Digestible Essay Pipe',
        summary: 'Distill resolved formal proofs into accessible long-form justdebbyit.com essays.',
        effort: 2,
        value: 4,
        status: 'planned',
        goalPrompt: 'Transform latest verified formal EO proof into an accessible justdebbyit.com article outline.',
        podMode: 'debby',
        updatedAt: now,
      },
      {
        id: 'debby-debate-map-export',
        code: 'D5',
        title: 'DebateMap Projection',
        summary: 'Project validated argument trees directly into DebateMap / WorldviewClaim records.',
        effort: 4,
        value: 4,
        status: 'locked',
        goalPrompt: 'Design and verify Gate A projection payload from research markdown to DebateMap nodes.',
        podMode: 'debby',
        updatedAt: now,
      },
    ];
  }
  if (mode === 'nz-tradies') {
    return [
      {
        id: 'tradies-quote-intake',
        code: 'T1',
        title: 'Quote Spec Extractor',
        summary: 'Extract verified NZ tradie job specs & quantities with zero guessed numbers.',
        effort: 1,
        value: 5,
        status: 'unlocked',
        goalPrompt: 'Extract and structure NZ tradie intake specs from client notes into verified line items.',
        podMode: 'nz-tradies',
        updatedAt: now,
      },
      {
        id: 'tradies-nzd-pricing',
        code: 'T2',
        title: 'NZD Price Book Check',
        summary: 'Audit extracted material/labour items against pinned NZD GST-aware price book.',
        effort: 2,
        value: 5,
        status: 'planned',
        goalPrompt: 'Cross-check NZD quote items against price book rates and flag missing unit pricing.',
        podMode: 'nz-tradies',
        updatedAt: now,
      },
      {
        id: 'tradies-unsent-draft',
        code: 'T3',
        title: 'Unsent Client Comms',
        summary: 'Prepare crisp SMS/email follow-up drafts strictly for Gate A human send approval.',
        effort: 1,
        value: 4,
        status: 'unlocked',
        goalPrompt: 'Draft unsent NZD quote summary and follow-up SMS for Gate A review.',
        podMode: 'nz-tradies',
        updatedAt: now,
      },
      {
        id: 'tradies-lead-scout',
        code: 'T4',
        title: 'Tradie Lead Pipeline',
        summary: 'Nightly NZ local trade lead & pain-point scouting with deduplicated outreach notes.',
        effort: 3,
        value: 4,
        status: 'planned',
        goalPrompt: 'Review nightly NZ Tradies scout opportunities and draft 3 personalized audit offers.',
        podMode: 'nz-tradies',
        updatedAt: now,
      },
    ];
  }
  if (mode === 'kurzgesagt') {
    return [
      {
        id: 'studio-hook-script',
        code: 'K1',
        title: 'Analogy Script Pod',
        summary: 'Turn verified EO/philosophical insights into tight 60s narrated beats & analogies.',
        effort: 1,
        value: 5,
        status: 'unlocked',
        goalPrompt: 'Write and fact-check a 60-second Kurzgesagt-style visual script from latest Debby research.',
        podMode: 'kurzgesagt',
        updatedAt: now,
      },
      {
        id: 'studio-remotion-scene',
        code: 'K2',
        title: 'Remotion Scene Graph',
        summary: 'Build modular Remotion vector scenes synced beat-for-beat to narration timestamps.',
        effort: 3,
        value: 5,
        status: 'planned',
        goalPrompt: 'Build clean Remotion animated visual scenes matching the approved beat script.',
        podMode: 'kurzgesagt',
        updatedAt: now,
      },
      {
        id: 'studio-av-qa',
        code: 'K3',
        title: 'Audio/Frame Sync QA',
        summary: 'Automated render frame check + pacing/clarity audit before export.',
        effort: 2,
        value: 4,
        status: 'unlocked',
        goalPrompt: 'Run independent frame timing and voiceover sync audit across Studio Remotion scenes.',
        podMode: 'kurzgesagt',
        updatedAt: now,
      },
      {
        id: 'studio-shorts-pack',
        code: 'K4',
        title: 'Shorts Repurpose Pack',
        summary: 'Render vertical 9:16 cuts + R2 clip storage + captions for YouTube & social distribution.',
        effort: 4,
        value: 5,
        status: 'planned',
        goalPrompt: 'Configure 9:16 vertical crop safe-zones and signed R2 clip export pipeline.',
        podMode: 'kurzgesagt',
        updatedAt: now,
      },
    ];
  }
  return [];
}

function readAllStores(): StoreShape {
  try {
    const raw = fs.readFileSync(STORE_FILE(), 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as StoreShape) : {};
  } catch {
    return {};
  }
}

function writeAllStores(data: StoreShape): void {
  const file = STORE_FILE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
}

export function getFeatureMapForMode(mode: FeatureMapMode): {
  mode: FeatureMapMode;
  levelCurrent: number;
  levelTotal: number;
  items: FeatureMapItem[];
} {
  const store = readAllStores();
  let items = store[mode];
  if (!Array.isArray(items) || items.length === 0) {
    items = defaultFeatureMapForMode(mode);
    if (items.length > 0) {
      store[mode] = items;
      writeAllStores(store);
    }
  }
  const unlocked = items.filter((i) => i.status === 'unlocked').length;
  const total = Math.max(1, items.length);
  const levelTotal = 4;
  const levelCurrent = Math.min(levelTotal, Math.max(1, Math.ceil((unlocked / total) * levelTotal)));
  return { mode, levelCurrent, levelTotal, items };
}

export function upsertFeatureMapItem(
  mode: FeatureMapMode,
  input: Partial<FeatureMapItem> & { title: string },
): FeatureMapItem {
  const state = getFeatureMapForMode(mode);
  const store = readAllStores();
  const list = [...state.items];
  const existingIdx = input.id ? list.findIndex((i) => i.id === input.id) : -1;
  const nextItem: FeatureMapItem = {
    id: input.id?.trim() || `${mode}-${Date.now().toString(36)}`,
    code: (input.code?.trim() || `F${list.length + 1}`).slice(0, 6),
    title: input.title.trim().slice(0, 64),
    summary: (input.summary || '').trim().slice(0, 260),
    effort: clamp1to5(input.effort, 2),
    value: clamp1to5(input.value, 4),
    status: normalizeFeatureStatus(input.status),
    goalPrompt: (input.goalPrompt || input.summary || input.title).trim().slice(0, 500),
    podMode: mode,
    updatedAt: Date.now(),
  };
  if (existingIdx >= 0) list[existingIdx] = nextItem;
  else list.push(nextItem);
  store[mode] = list;
  writeAllStores(store);
  return nextItem;
}

export function setFeatureMapStatus(
  mode: FeatureMapMode,
  id: string,
  status: FeatureMapStatus,
): FeatureMapItem | null {
  const state = getFeatureMapForMode(mode);
  const store = readAllStores();
  const list = [...state.items];
  const idx = list.findIndex((i) => i.id === id);
  if (idx < 0) return null;
  list[idx] = { ...list[idx], status: normalizeFeatureStatus(status), updatedAt: Date.now() };
  store[mode] = list;
  writeAllStores(store);
  return list[idx];
}

export function deleteFeatureMapItem(mode: FeatureMapMode, id: string): boolean {
  const state = getFeatureMapForMode(mode);
  const store = readAllStores();
  const next = state.items.filter((i) => i.id !== id);
  if (next.length === state.items.length) return false;
  store[mode] = next;
  writeAllStores(store);
  return true;
}
