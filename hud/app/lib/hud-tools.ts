import type { JarvisFunction } from './functions';
import { describeHud, hudEntries, resolveClose, type CloseWhich, type HudEntry } from './hudRegistry';
import { readWidgetText } from './widgetReader';

/**
 * `manage_widgets`: Jarvis's view of the HUD and the way he clears it.
 *
 * control_hud only knows built-in widgets by type, so it could close "the
 * clock" but not the six panels a research question opened. This tool knows
 * every panel on screen, who opened it and for which request, so "close all
 * the Raspberry Pi stuff" or "close what you just opened" closes all of it.
 */

const hud = (detail: Record<string, unknown>) => window.dispatchEvent(new CustomEvent('jarvis:hud', { detail }));

const WHICH: CloseWhich[] = ['matching', 'last_batch', 'all_jarvis', 'all', 'ids'];

/** The open widgets a "read" request means: by exact id, else by the words of its title. */
function pickToRead(entries: HudEntry[], match: string, ids: string[]): HudEntry[] {
  if (ids.length) return entries.filter((e) => ids.includes(e.id));
  const words = match.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !['the', 'widget', 'panel', 'my'].includes(w));
  if (!words.length) return [];
  const scored = entries
    .map((e) => {
      const hay = `${e.title} ${e.type} ${e.topic ?? ''}`.toLowerCase();
      return { e, score: words.filter((w) => hay.includes(w)).length };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return [];
  return scored.filter((x) => x.score === scored[0].score).map((x) => x.e).slice(0, 3);
}

export const HUD_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'manage_widgets',
    label: 'Manage Widgets',
    description: 'See every widget on the home screen, grouped by the request that opened it, and close them by topic, batch or all at once',
    responseTimeoutSecs: 5,
    tool: {
      type: 'function',
      name: 'manage_widgets',
      description:
        'See and close the widgets and panels on the home screen, including research decks, pictures, PDFs, generated widgets and built-in widgets. ' +
        'Every panel is remembered with the request that opened it, so closing by topic closes the whole set. ' +
        'action "close": which = "matching" with match = the topic in the user\'s words ("raspberry pi", "the stock stuff", "the pinout"); this closes every panel about it and everything opened with it. ' +
        '"last_batch" = what you opened most recently ("close those", "close what you just opened"). "all_jarvis" = everything you opened, leaving the user\'s own widgets. "all" = everything. "ids" = exact ids from list. ' +
        'keep = words for panels to leave open ("close everything except the clock"). ' +
        'action "list" = what is on screen, grouped. action "tidy" = arrange what is open neatly. ' +
        'action "read" with match = the widget in the user\'s words (or ids) returns the text that widget shows. Use it whenever the user asks what a widget says, to read it out, summarise it, or check what is in it, and before changing one. ' +
        'Never use jarvis_execute_task, computer_use or screenshots to look at Jarvis\'s own widgets. ' +
        'The result says what closed and what is still open; say it in a few words. If nothing matched it lists what is open: pick from that and call again.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['close', 'list', 'tidy', 'read'], description: 'close, list, tidy, or read.' },
          which: { type: 'string', enum: WHICH, description: 'close only. Defaults to "matching" when match is given, else "last_batch".' },
          match: { type: 'string', description: 'close: the topic or panel in the user\'s words. read: the widget in the user\'s words.' },
          ids: { type: 'string', description: 'close with which "ids", or read: ids from list, separated by commas.' },
          keep: { type: 'string', description: 'close: words for panels to leave open.' },
        },
        required: ['action'],
      },
    },
    handler: async (args) => {
      const action = typeof args.action === 'string' ? args.action : 'list';
      const entries = hudEntries();

      if (action === 'read') {
        const ids = typeof args.ids === 'string' ? args.ids.split(/[,\s]+/).filter(Boolean) : [];
        const picked = pickToRead(entries, typeof args.match === 'string' ? args.match : '', ids);
        if (!picked.length) {
          return { success: false, message: 'No open widget matched. Here is what is open; call again with words from a title, or its id.', on_screen: describeHud(entries) };
        }
        const read = await Promise.all(picked.map(async (e) => {
          const r = await readWidgetText(e.id);
          return {
            id: e.id,
            title: e.title,
            type: e.type,
            content: r.found ? (r.text || '(no text; it shows only pictures or a live view)') : '(not visible right now)',
            ...(r.images ? { pictures: r.images } : {}),
          };
        }));
        return {
          success: true,
          widgets: read,
          instruction: 'This is exactly what the widget shows. Answer from it directly: read it out or summarise it as the user asked. Do not call any other tool to look at it.',
        };
      }

      if (action === 'list') {
        return entries.length
          ? { on_screen: describeHud(entries), count: entries.length }
          : { on_screen: [], count: 0, note: 'The home screen has no widgets open.' };
      }

      if (action === 'tidy') {
        hud({ command: 'tidy' });
        return { success: true, count: entries.length };
      }

      if (action !== 'close') return { error: `Unknown action "${action}".` };
      if (!entries.length) return { success: true, closed: [], note: 'Nothing is open on the home screen.' };

      const which = WHICH.includes(args.which as CloseWhich) ? (args.which as CloseWhich) : undefined;
      const ids = typeof args.ids === 'string'
        ? args.ids.split(/[,\s]+/).filter(Boolean)
        : Array.isArray(args.ids) ? args.ids.map(String) : undefined;
      const { targets, how } = resolveClose({
        which,
        match: typeof args.match === 'string' ? args.match : undefined,
        ids,
        keep: typeof args.keep === 'string' ? args.keep : undefined,
      }, entries);

      if (!targets.length) {
        return {
          success: false,
          closed: [],
          message: `Nothing on screen matched ${how}. Here is what is open; call again with which "matching" and words from a group, or which "ids".`,
          on_screen: describeHud(entries),
        };
      }

      hud({ command: 'close_ids', ids: targets.map((t) => t.id) });
      const gone = new Set(targets.map((t) => t.id));
      const left = entries.filter((e) => !gone.has(e.id));
      return {
        success: true,
        closed: targets.map((t) => t.title),
        closed_count: targets.length,
        still_open: left.length ? describeHud(left) : 'nothing',
      };
    },
  },
];
