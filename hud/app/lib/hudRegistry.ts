/**
 * What is on the HUD, and why it is there.
 *
 * The HUD itself only knows panels by id, type and title. That is not enough
 * for Jarvis to act on "close all that Raspberry Pi stuff": half the panels
 * from one research burst are titled "PINOUT" or "GPIO HEADER" and never say
 * "Raspberry Pi". So every panel is stamped when it appears with who opened it
 * and, when it was Jarvis, which request it came from: the user's words, the
 * topic a tool named, and a batch shared with everything else opened for that
 * same request. Closing by topic then matches the request, not just titles.
 *
 * Stamps live here rather than on the HUD's module state so the HUD does not
 * re-render to record them, and they are kept in localStorage so a reload does
 * not forget what a panel was for.
 */

export interface HudWidget {
  id: string;
  type: string;
  title: string;
  deckId?: string;
}

export interface HudStamp {
  openedBy: 'jarvis' | 'user';
  openedAt: number;
  /** Shared by every panel Jarvis opened for one request. */
  batchId?: string;
  /** The user's words that led to the batch, e.g. "what is a raspberry pi". */
  request?: string;
  /** A topic a tool named outright: the `present` topic, a deck title. */
  topic?: string;
  /** The tool that opened it. */
  tool?: string;
}

export interface HudEntry extends HudWidget, HudStamp {}

const STAMPS_KEY = 'jarvis_hud_stamps';
/** A pause longer than this after Jarvis last opened something starts a new batch. */
const BATCH_GAP_MS = 3 * 60_000;

let widgets: HudWidget[] = [];
const stamps = new Map<string, HudStamp>();
let loaded = false;
/** The first report from the HUD is what was restored from the last session, not opened now. */
let firstReport = true;

// While Jarvis is running a tool, anything that appears on the HUD is his.
let acting = 0;
let actingTool: string | null = null;
let actingTopic: string | null = null;
let openedThisCall: string[] = [];

let lastUserText = '';
let lastUserAt = 0;
let batch: { id: string; request: string; lastAt: number; userAt: number } | null = null;

function loadStamps() {
  if (loaded || typeof window === 'undefined') return;
  loaded = true;
  try {
    const raw = JSON.parse(localStorage.getItem(STAMPS_KEY) ?? '{}') as Record<string, HudStamp>;
    for (const [id, s] of Object.entries(raw)) if (s && typeof s.openedAt === 'number') stamps.set(id, s);
  } catch { /* nothing saved */ }
}

function saveStamps() {
  try {
    const live = new Set(widgets.map((w) => w.id));
    const out: Record<string, HudStamp> = {};
    for (const [id, s] of stamps) if (live.has(id)) out[id] = s;
    localStorage.setItem(STAMPS_KEY, JSON.stringify(out));
  } catch { /* storage full or blocked: stamps just won't survive a reload */ }
}

/** Called for every line the user says, so a batch can be labelled with the request behind it. */
export function noteUserTurn(text: string): void {
  const t = text.trim();
  if (!t) return;
  lastUserText = t.slice(0, 160);
  lastUserAt = Date.now();
}

let hudTouched = false;
if (typeof window !== 'undefined') {
  // Any HUD command sent while a tool runs means the screen is about to change.
  window.addEventListener('jarvis:hud', () => { if (acting) hudTouched = true; });
}

const nextPaint = () => new Promise<void>((resolve) => {
  requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 30)));
});

/**
 * Marks the start of a Jarvis tool call. Panels that appear before the
 * returned function finishes are stamped as opened by Jarvis. The HUD draws a
 * new panel a frame or two after the command, so when the tool touched the
 * HUD, ending waits for the screen to catch up before closing the window.
 * Resolves to the ids of the panels this call opened.
 */
export function beginToolCall(tool: string, args?: Record<string, unknown>): () => Promise<string[]> {
  acting++;
  actingTool = tool;
  const topic = args && typeof args.topic === 'string' ? args.topic.trim() : '';
  actingTopic = topic ? topic.slice(0, 80) : null;
  const before = openedThisCall.length;
  return async () => {
    if (hudTouched) await nextPaint();
    acting = Math.max(0, acting - 1);
    const mine = openedThisCall.slice(before);
    if (!acting) {
      actingTool = null;
      actingTopic = null;
      openedThisCall = [];
      hudTouched = false;
    }
    return mine;
  };
}

/** The group label for panels a tool call just opened, for its result. */
export function labelFor(ids: string[]): string | null {
  const entries = hudEntries().filter((e) => ids.includes(e.id));
  return entries.length ? batchLabel(entries) : null;
}

function currentBatch(now: number) {
  // A new user request, or a long pause, starts a new batch.
  if (!batch || now - batch.lastAt > BATCH_GAP_MS || (lastUserAt > batch.userAt && lastUserAt > batch.lastAt)) {
    batch = { id: `b${now.toString(36)}`, request: lastUserText, lastAt: now, userAt: lastUserAt };
  }
  batch.lastAt = now;
  return batch;
}

/** The HUD calls this whenever its panels change. New panels are stamped here. */
export function setHudWidgets(next: HudWidget[]): void {
  loadStamps();
  const now = Date.now();
  let changed = false;
  for (const w of next) {
    if (stamps.has(w.id)) continue;
    // A later panel of a deck belongs with the deck's first panel.
    const sibling = w.deckId ? next.map((o) => stamps.get(o.id)).find((s, i) => s && next[i].deckId === w.deckId) : undefined;
    let stamp: HudStamp;
    if (sibling) {
      stamp = { ...sibling, openedAt: now };
      if (acting) openedThisCall.push(w.id);
    } else if (acting) {
      const b = currentBatch(now);
      stamp = {
        openedBy: 'jarvis',
        openedAt: now,
        batchId: b.id,
        request: b.request || undefined,
        topic: actingTopic ?? undefined,
        tool: actingTool ?? undefined,
      };
      openedThisCall.push(w.id);
    } else {
      stamp = { openedBy: 'user', openedAt: firstReport ? 0 : now };
    }
    stamps.set(w.id, stamp);
    changed = true;
  }
  const live = new Set(next.map((w) => w.id));
  for (const id of [...stamps.keys()]) if (!live.has(id)) { stamps.delete(id); changed = true; }
  widgets = next;
  firstReport = false;
  if (changed) saveStamps();
}

export function hudEntries(): HudEntry[] {
  loadStamps();
  return widgets.map((w) => ({ ...w, ...(stamps.get(w.id) ?? { openedBy: 'user' as const, openedAt: 0 }) }));
}

/** The label a batch goes by: its topic, else the request, else its first panel's title. */
export function batchLabel(entries: HudEntry[]): string {
  const first = entries[0];
  return (first.topic || first.request || first.title || 'widgets').replace(/\s+/g, ' ').trim();
}

/** Panels grouped the way they were opened, newest group first. */
export function hudGroups(entries = hudEntries()): Array<{ key: string; label: string; openedBy: 'jarvis' | 'user'; openedAt: number; widgets: HudEntry[] }> {
  const groups = new Map<string, HudEntry[]>();
  for (const e of entries) {
    const key = e.batchId ?? (e.deckId ? `deck:${e.deckId}` : `user:${e.id}`);
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  return [...groups.entries()]
    .map(([key, ws]) => ({
      key,
      label: ws[0].openedBy === 'jarvis' ? batchLabel(ws) : ws.length > 1 ? 'opened together' : ws[0].title,
      openedBy: ws[0].openedBy,
      openedAt: Math.max(...ws.map((w) => w.openedAt)),
      widgets: ws,
    }))
    .sort((a, b) => b.openedAt - a.openedAt);
}

// ── Working out what "those" means ─────────────────────────────────────────

const FILLER = new Set([
  'the', 'a', 'an', 'all', 'of', 'on', 'about', 'for', 'and', 'or', 'to', 'my', 'your', 'you', 'that', 'those', 'these', 'this',
  'them', 'it', 'its', 'stuff', 'things', 'widget', 'widgets', 'panel', 'panels', 'window', 'windows', 'card', 'cards',
  'research', 'info', 'information', 'results', 'close', 'hide', 'remove', 'dismiss', 'clear', 'get', 'rid', 'please',
  'every', 'everything', 'one', 'ones', 'other', 'others', 'open', 'opened', 'just', 'some', 'with', 'from', 'is', 'what',
  'show', 'me', 'tell', 'up', 'screen', 'hud',
]);

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9.+#-]+/g, ' ')
    .split(' ')
    .map((w) => w.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((w) => w && !FILLER.has(w))
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));
}

/** Whether every meaningful word of `query` is found in what we know about the panel. */
function matchScore(entry: HudEntry, query: string[]): number {
  if (!query.length) return 0;
  const hay = words([entry.title, entry.type, entry.topic ?? '', entry.request ?? '', entry.tool === 'present' ? 'deck' : ''].join(' '));
  const set = new Set(hay);
  let hits = 0;
  for (const q of query) {
    if (set.has(q) || hay.some((h) => (h.length >= 4 && q.length >= 4) && (h.startsWith(q) || q.startsWith(h)))) hits++;
  }
  return hits / query.length;
}

export type CloseWhich = 'matching' | 'last_batch' | 'all_jarvis' | 'all' | 'ids';

export interface CloseRequest {
  which?: CloseWhich;
  /** Words naming what to close: "raspberry pi", "the pinout". */
  match?: string;
  ids?: string[];
  /** Words naming what to keep while closing the rest. */
  keep?: string;
}

/**
 * Turns a close request into the panels it means. A match closes every panel
 * whose title, topic or originating request contains all its words, and with
 * them the rest of their batch, so "the raspberry pi stuff" takes the pinout
 * panel along with the overview.
 */
export function resolveClose(req: CloseRequest, entries = hudEntries()): { targets: HudEntry[]; how: string } {
  const which: CloseWhich = req.which ?? (req.ids?.length ? 'ids' : req.match ? 'matching' : 'last_batch');
  let targets: HudEntry[] = [];
  let how: string = which;

  if (which === 'all') {
    targets = entries;
  } else if (which === 'all_jarvis') {
    targets = entries.filter((e) => e.openedBy === 'jarvis');
  } else if (which === 'ids') {
    const want = new Set((req.ids ?? []).map(String));
    targets = entries.filter((e) => want.has(e.id));
  } else if (which === 'last_batch') {
    const latest = entries.filter((e) => e.openedBy === 'jarvis').sort((a, b) => b.openedAt - a.openedAt)[0];
    targets = latest ? entries.filter((e) => (latest.batchId ? e.batchId === latest.batchId : e.id === latest.id)) : [];
  } else {
    how = `"${req.match}"`;
    const q = words(req.match ?? '');
    if (!q.length) {
      // "close all those" names nothing: it means what Jarvis opened last.
      return resolveClose({ ...req, which: 'last_batch', match: undefined }, entries);
    }
    const scored = entries.map((e) => ({ e, s: matchScore(e, q) }));
    const best = Math.max(0, ...scored.map((x) => x.s));
    if (best >= 0.5) {
      const hit = scored.filter((x) => x.s >= Math.max(0.5, best - 0.01)).map((x) => x.e);
      const batches = new Set(hit.map((e) => e.batchId).filter(Boolean));
      const decks = new Set(hit.map((e) => e.deckId).filter(Boolean));
      targets = entries.filter((e) => hit.includes(e) || (e.batchId && batches.has(e.batchId)) || (e.deckId && decks.has(e.deckId)));
    }
  }

  if (req.keep?.trim()) {
    const k = words(req.keep);
    if (k.length) targets = targets.filter((e) => matchScore(e, k) < 0.5);
  }
  return { targets, how };
}

function ago(ts: number, now = Date.now()): string {
  if (!ts) return 'earlier';
  const s = Math.round((now - ts) / 1000);
  if (s < 60) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return `${Math.round(m / 60)} h ago`;
}

/** A compact account of the HUD for Jarvis: groups, who opened them, when, and their panels. */
/**
 * A hard stop for the computer tools. Asked to "inspect the sponsor widget",
 * the model used to send the agent to grep the source tree and screenshot the
 * monitors. Jarvis's own screen is read and changed with the widget tools; if
 * a computer task is really about one of his widgets, it is refused with the
 * right tool named, whatever the model had in mind.
 */
export function ownScreenTask(task: string): string | null {
  const t = task.toLowerCase();
  const aboutWidgets = /\bwidgets?\b|\bhud\b|jarvis(?:'s)? (?:home ?page|home ?screen|screen|dashboard)|on the home ?(?:page|screen)/.test(t);
  const namesOne = hudEntries().some((e) => {
    const title = e.title.trim().toLowerCase();
    return title.length > 3 && t.includes(title) && /\b(panel|card|tile|display(?:ed|ing)?|showing|on[- ]screen)\b/.test(t);
  });
  if (!aboutWidgets && !namesOne) return null;
  return 'That is about one of your own widgets, which you are displaying yourself; it is not on the user\'s computer. ' +
    'Read it with manage_widgets (action "read", match = its name), then answer from what it says. Change it with show_widget or build_widget. ' +
    'Do not use the computer tools for this.';
}

export function describeHud(entries = hudEntries()): Array<Record<string, unknown>> {
  return hudGroups(entries).map((g) => ({
    group: g.label,
    opened: `${g.openedBy === 'jarvis' ? 'by you' : 'by the user or at startup'}, ${ago(g.openedAt)}`,
    widgets: g.widgets.map((w) => `${w.title} [${w.id}]`),
  }));
}
