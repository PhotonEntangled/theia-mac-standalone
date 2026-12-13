import type { JarvisFunction } from './functions';
import type { WidgetSpec } from './widgets';

/**
 * `present`: the voice agent names a topic and the screen fills with a deck of
 * panels about it. The agent writes none of the content; a composer on the
 * local server gathers it (app/lib/server/present.ts) and the HUD lays the
 * panels out as one deck that can be flipped through and dismissed together.
 */

interface Panel {
  key: string;
  title: string;
  kind: 'dynamic' | 'pdf';
  spec?: WidgetSpec;
  pdfSource?: string;
  weight?: number;
  frame?: 'panel' | 'card' | 'bare' | 'media';
  tone?: 'accent' | 'amber' | 'violet' | 'mint';
}

interface FastResult {
  deckTitle?: string;
  summary?: string;
  panels?: Panel[];
  resolved?: { recipe: 'topic' | 'market'; title: string; tech: boolean };
  error?: string;
}

/** Under the tool's timeout, with room for the reply. */
const FAST_LIMIT_MS = 14_000;
const SLOW_LIMIT_MS = 45_000;

const hud = (detail: Record<string, unknown>) => {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('jarvis:hud', { detail }));
};

/** Resolves with the route's answer, or `{ error }` saying honestly what went wrong. */
async function post<T>(body: Record<string, unknown>, ms: number): Promise<T | { error: string }> {
  try {
    const res = await fetch('/api/present', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(ms),
    });
    return (await res.json()) as T;
  } catch (err) {
    const timedOut = err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError');
    return {
      error: timedOut
        ? `The sources took longer than ${Math.round(ms / 1000)} seconds to answer.`
        : `Jarvis's local service did not answer (${err instanceof Error ? err.message : String(err)}).`,
    };
  }
}

export const PRESENT_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'present',
    label: 'Present a Topic',
    description: 'Fill the screen with panels about a topic or a market: pictures, diagrams, facts, manuals, videos, charts and news',
    responseTimeoutSecs: 20,
    tool: {
      type: 'function',
      name: 'present',
      description:
        'Show the user a topic instead of only describing it. Opens a deck of panels on the HUD at once: for a thing, person, place or idea, an overview, pictures, diagrams, key facts, a manual, videos and news; ' +
        'for a market, index or stock, a price chart, news, the other indices and an outlook. Use it whenever the user asks what something is, to tell them about something, to show them something, or how a market or stock is doing. ' +
        'You do not write any of the content. It returns a short summary: say that in one or two sentences and stop; never read the panels out. More panels keep arriving for a few seconds. ' +
        'action "close" dismisses the deck; "tidy" arranges every open widget into a neat grid.',
      parameters: {
        type: 'object',
        properties: {
          topic: { type: 'string', description: 'What to present, as a clear name: "Raspberry Pi 5", "James Webb Space Telescope", "S&P 500", "Nvidia stock".' },
          kind: {
            type: 'string',
            enum: ['auto', 'tech', 'general', 'market'],
            description: 'tech: hardware, electronics, devices, software (adds diagrams, pinouts and a manual). market: an index or stock. general: anything else. auto (default) works it out.',
          },
          symbols: { type: 'string', description: 'market only, optional: ticker symbols separated by commas, e.g. "AAPL" or "SPX,IXIC".' },
          action: { type: 'string', enum: ['open', 'close', 'tidy'], description: 'open (default), close the deck, or tidy all widgets.' },
        },
      },
    },
    handler: async (args) => {
      const action = typeof args.action === 'string' ? args.action : 'open';
      if (action === 'close') {
        hud({ command: 'close_deck' });
        return { success: true, message: 'The deck is closed.' };
      }
      if (action === 'tidy') {
        hud({ command: 'tidy' });
        return { success: true, message: 'The widgets are arranged in a grid.' };
      }

      const topic = typeof args.topic === 'string' ? args.topic.trim() : '';
      if (!topic) return { error: 'Say what to present.' };
      const kind = typeof args.kind === 'string' ? args.kind : 'auto';
      const symbols = typeof args.symbols === 'string'
        ? args.symbols.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean)
        : Array.isArray(args.symbols) ? args.symbols.filter((s): s is string => typeof s === 'string') : undefined;

      const fast = (await post<FastResult>({ phase: 'fast', topic, kind, symbols }, FAST_LIMIT_MS)) as FastResult;
      if (fast.error) return { error: fast.error };
      const panels = fast.panels ?? [];
      const resolved = fast.resolved;
      if (!panels.length) {
        return { error: `None of the sources returned anything for "${topic}".` };
      }

      // The deck lives on the home screen's HUD.
      window.dispatchEvent(new CustomEvent('jarvis:navigate', { detail: { page: 'home' } }));
      const deckId = `deck-${Date.now()}`;
      const title = fast.deckTitle?.trim() || topic;
      hud({ command: 'open_deck', deck: { id: deckId, title, loading: !!resolved }, panels });

      if (resolved) {
        void post<{ panels?: Panel[] }>({ phase: 'slow', resolved }, SLOW_LIMIT_MS).then((slow) => {
          hud({ command: 'deck_add', deck: { id: deckId, loading: false }, panels: ('panels' in slow && slow.panels) || [] });
        });
      }

      return {
        success: true,
        showing: panels.map((p) => p.title),
        summary: fast.summary || undefined,
        note:
          (panels.length ? `${panels.length} panels are on screen and more are loading. ` : 'The panels are still loading. ') +
          (fast.summary
            ? 'Say the summary in one or two sentences, in your own voice, then stop. Do not list or read out the panels.'
            : 'Say in one short sentence that it is on screen. Do not make up details.'),
      };
    },
  },
];
