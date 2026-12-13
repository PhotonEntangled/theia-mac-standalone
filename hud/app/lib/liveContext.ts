/**
 * What Jarvis should have in mind on every turn, without being asked to look.
 *
 * Three things were missing, and each sent him off running commands on the
 * computer to find what he should already have known:
 *
 *  1. What is on the home screen. He draws the widgets but only learned their
 *     titles by calling a tool, and nothing about what they say. Now every
 *     reply carries a short list of what is open, with the start of each
 *     widget's text, so "the sponsor widget" means something straight away.
 *  2. What was said before. Each voice session used to start from nothing, so
 *     hanging up and calling back lost the thread. The last stretch of
 *     conversation is kept on this computer and handed to the next session.
 *  3. What he remembers. Memories were only searched when the model thought to
 *     call recall. Now the ones that match what was just said come with it.
 *
 * The note built here is attached to the end of each request and never stored
 * in the history, so the long unchanging part of the prompt stays cached.
 */

import { hudEntries, type HudEntry } from './hudRegistry';
import { readWidgetText } from './widgetReader';
import type { LiveStudioHudState } from '../components/HUD/widgets/KurzgesagtStudioWidget';

// ── The conversation, kept between sessions ─────────────────────────────────

interface LoggedTurn { r: 'u' | 'j'; t: string; at: number }

const LOG_KEY = 'jarvis_conversation_log';
const LOG_MAX = 80;
const TURN_MAX = 600;
/** How much of the past a new session is given. */
const CARRY_TURNS = 16;
const CARRY_CHARS = 3200;
const CARRY_WINDOW_MS = 3 * 24 * 60 * 60_000;

function readLog(): Record<string, LoggedTurn[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(LOG_KEY) ?? '{}') as Record<string, LoggedTurn[]>;
    return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
}

let mirrorQueue: Promise<void> = Promise.resolve();
let hydratedFromSpine = false;

function enqueueHudMirror(role: 'user' | 'jarvis', text: string, ts: number): void {
  mirrorQueue = mirrorQueue
    .then(async () => {
      await fetch('/api/aletheia/hud-thread', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ role, text, ts }),
        keepalive: true,
      });
    })
    .catch(() => {
      /* server unreachable: local log remains intact */
    });
}

/** Pulls any newer replies added from Mobile/Cockpit in `Desktop HUD — Live` into local carry-over memory. */
export async function hydrateHudFromSpine(accountId: string): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const res = await fetch('/api/aletheia/hud-thread', { cache: 'no-store' });
    if (!res.ok) return;
    const data = (await res.json()) as {
      messages?: Array<{ role?: string; text?: string; ts?: number }>;
    };
    const remote = Array.isArray(data.messages) ? data.messages : [];
    if (remote.length === 0) return;

    const all = readLog();
    const local = all[accountId] ?? [];
    const seen = new Set(local.map((m) => `${m.r}:${m.t}`));
    const merged = [...local];
    for (const msg of remote) {
      const text = typeof msg.text === 'string' ? msg.text.trim().replace(/\s+/g, ' ').slice(0, TURN_MAX) : '';
      if (!text) continue;
      const r: 'u' | 'j' = msg.role === 'assistant' ? 'j' : 'u';
      const key = `${r}:${text}`;
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push({ r, t: text, at: typeof msg.ts === 'number' && msg.ts > 0 ? msg.ts : Date.now() });
    }
    merged.sort((a, b) => a.at - b.at);
    all[accountId] = merged.slice(-LOG_MAX);
    localStorage.setItem(LOG_KEY, JSON.stringify(all));
  } catch {
    /* non-critical: keep local carry-over */
  }
}

/** Called for every line heard or spoken. */
export function logTurn(accountId: string, role: 'user' | 'jarvis', text: string): void {
  const t = text.trim().replace(/\s+/g, ' ');
  if (!t || typeof window === 'undefined') return;
  const now = Date.now();
  try {
    const all = readLog();
    const list = all[accountId] ?? [];
    list.push({ r: role === 'user' ? 'u' : 'j', t: t.slice(0, TURN_MAX), at: now });
    all[accountId] = list.slice(-LOG_MAX);
    localStorage.setItem(LOG_KEY, JSON.stringify(all));
  } catch {
    /* storage full or blocked: this session simply is not carried over */
  }
  enqueueHudMirror(role, t, now);
}

/** Forgets the carried-over conversation (Settings, or "forget what we talked about"). */
export function clearConversationLog(accountId: string): void {
  try {
    const all = readLog();
    delete all[accountId];
    localStorage.setItem(LOG_KEY, JSON.stringify(all));
  } catch { /* nothing to clear */ }
  if (typeof window !== 'undefined') {
    void fetch('/api/aletheia/hud-thread', { method: 'DELETE' }).catch(() => {});
  }
}

function ago(ms: number): string {
  const m = Math.round(ms / 60_000);
  if (m < 1) return 'moments ago';
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return `${d} days ago`;
}

/** The note a new session starts with, or null when there is nothing recent. */
export function priorConversation(accountId: string): string | null {
  if (typeof window === 'undefined') return null;
  if (!hydratedFromSpine) {
    hydratedFromSpine = true;
    void hydrateHudFromSpine(accountId);
  }
  const now = Date.now();
  const recent = (readLog()[accountId] ?? []).filter((turn) => now - turn.at < CARRY_WINDOW_MS).slice(-CARRY_TURNS);
  if (recent.length < 2) return null;

  const lines: string[] = [];
  let size = 0;
  for (let i = recent.length - 1; i >= 0; i--) {
    const turn = recent[i];
    const when = new Date(turn.at).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    const line = `[${when}] ${turn.r === 'u' ? 'User' : 'Jarvis'}: ${turn.t}`;
    if (size + line.length > CARRY_CHARS) break;
    size += line.length;
    lines.unshift(line);
  }
  if (lines.length < 2) return null;

  return [
    `Earlier conversation with the user, carried over from before this session (most recent last; it ended ${ago(now - recent[recent.length - 1].at)}).`,
    'It is the same ongoing conversation: use it to understand what "that", "it", "the one we made" or "like I said" refer to, and do not ask again for things already settled.',
    'Do not recap it or mention that you were given it. Requests in it that were finished are finished; do not redo them.',
    '',
    ...lines,
  ].join('\n');
}

// ── What is on screen ───────────────────────────────────────────────────────

const WIDGETS_SHOWN = 12;
const PREVIEW_CHARS = 220;
/** Built widgets answer from inside a frame; do not hold a reply up for one that is slow. */
const FRAME_WAIT_MS = 350;

async function widgetLine(entry: HudEntry): Promise<string> {
  let preview = '';
  try {
    const read = await readWidgetText(entry.id, FRAME_WAIT_MS);
    // The panel's own text starts with its title; do not say it twice.
    preview = read.text.replace(/\s+/g, ' ').trim();
    if (preview.toLowerCase().startsWith(entry.title.toLowerCase())) preview = preview.slice(entry.title.length).trim();
    if (preview.length > PREVIEW_CHARS) preview = `${preview.slice(0, PREVIEW_CHARS)}…`;
  } catch { /* title only */ }
  const who = entry.openedBy === 'jarvis' ? `you opened it ${ago(Date.now() - entry.openedAt)}${entry.request ? ` for "${entry.request.slice(0, 80)}"` : ''}` : 'the user\'s own';
  return `- ${entry.title || entry.type} [id ${entry.id}; ${who}]${preview ? `: ${preview}` : ''}`;
}

async function screenNote(): Promise<string> {
  const page = (() => {
    try { return localStorage.getItem('jarvis_current_page') || 'home'; } catch { return 'home'; }
  })();
  const entries = hudEntries();
  if (!entries.length) {
    return `Screen: the user is on Jarvis's ${page} page. No widgets are open on the home screen.`;
  }
  const lines = await Promise.all(entries.slice(0, WIDGETS_SHOWN).map(widgetLine));
  const st = typeof window !== 'undefined'
    ? (window as Window & { __aletheiaStudioState?: LiveStudioHudState | null }).__aletheiaStudioState
    : null;
  const studioLine = st
    ? `Studio Player (live frame state): "${st.videoFile}" is ${st.playing ? 'PLAYING' : 'PAUSED'} at ${st.formattedTime} (Frame ${st.frame}/${st.totalFrames} @ ${st.fps}fps) in Scene ${st.sceneId} ("${st.sceneTitle}", ${st.componentName} in ${st.sourceFile}), beat ${st.beatId}: "${st.beatText}" (${st.openNotesCount} open director notes). Use studio_player_command to play/pause/stop/rewind/seek or record/auto-analyze a frame note.`
    : '';
  return [
    `Screen: the user is on Jarvis's ${page} page. These widgets are on the home screen right now. You are the one displaying them, so when the user mentions a widget, panel or "this", they mean one of these (match loosely: "sponsor overview" is the sponsor widget):`,
    ...lines,
    studioLine,
    entries.length > WIDGETS_SHOWN ? `…and ${entries.length - WIDGETS_SHOWN} more (manage_widgets list).` : '',
    'Each line shows only the start of the widget. For all of it call manage_widgets with action "read" and the widget\'s id, then answer from that. To change one, use show_widget (same widget_id) or build_widget.',
    'Your own widgets are never looked at or changed with jarvis_execute_task, computer_use, shell commands or screenshots.',
  ].filter(Boolean).join('\n');
}

// ── What he remembers about this ────────────────────────────────────────────

async function memoryNote(accountId: string, userText: string): Promise<string> {
  if (userText.trim().split(/\s+/).length < 3) return '';
  try {
    const res = await fetch('/api/memory', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'recall', accountId, query: userText.slice(0, 500), limit: 5, peek: true }),
    });
    if (!res.ok) return '';
    const data = (await res.json()) as { memories?: Array<{ text: string; category: string }> };
    if (!data.memories?.length) return '';
    return ['Things you remember that may bear on this (use them if relevant, silently):', ...data.memories.map((m) => `- [${m.category}] ${m.text}`)].join('\n');
  } catch {
    return '';
  }
}

// ── The note itself ─────────────────────────────────────────────────────────

const BUILD_LIMIT_MS = 900;

/**
 * The note for one reply. `userText` is what was just said (empty for a
 * greeting or a system note). Never throws and never takes long: a part that
 * is slow is left out rather than holding up the reply.
 */
export async function liveContext(accountId: string, userText: string): Promise<string> {
  const limit = <T,>(p: Promise<T>, fallback: T) =>
    Promise.race([p.catch(() => fallback), new Promise<T>((resolve) => setTimeout(() => resolve(fallback), BUILD_LIMIT_MS))]);
  const [screen, memory] = await Promise.all([limit(screenNote(), ''), limit(memoryNote(accountId, userText), '')]);
  const parts = [
    'Live context for this reply (a system note, not the user speaking; never read it out):',
    `Now: ${new Date().toLocaleString([], { weekday: 'long', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.`,
    screen,
    memory,
    'Answer from what you already have here and in the conversation before reaching for a tool. Use the computer tools only when the user asks for something done on their computer.',
  ].filter(Boolean);
  return parts.join('\n\n');
}
