import type { Capability, SkillParams } from './types';

/**
 * Recognises a computer-use task that a skill can do, with no model call.
 * Only whole, single-step requests match: anything with a second clause
 * ("open X and print Y") is left to computer use.
 */

export interface SkillIntent {
  capability: Capability;
  params: SkillParams;
}

const MULTI_STEP = /\b(and then|then|after that|afterwards)\b|[,;]|\band\b(?!.*\b(side by side|split|next to each other)\b)/i;
const URLISH = /^(https?:\/\/)?([a-z0-9-]+\.)+[a-z]{2,}(\/\S*)?$/i;

function clean(task: string): string {
  return task
    .replace(/^\[platform:[^\]]*\]\s*/i, '')
    .replace(/^(please|can you|could you|jarvis,?)\s+/i, '')
    .replace(/\s+(for me|please|now)$/i, '')
    .replace(/[.!?]+$/, '')
    .trim();
}

function appName(raw: string): string | null {
  const name = raw
    .replace(/^(the|my)\s+/i, '')
    .replace(/\s+(app|application|program|window)$/i, '')
    .trim();
  return name && name.length <= 60 && name.split(/\s+/).length <= 5 ? name : null;
}

export function matchSkillIntent(task: string): SkillIntent | null {
  const t = clean(task);
  if (!t || t.length > 140) return null;

  let m = t.match(/^(?:set|turn|change|put)\s+(?:the\s+)?(?:system\s+)?volume\s+(?:to|at)\s+(\d{1,3})\s*(?:%|percent)?$/i);
  if (m) return { capability: 'set_volume', params: { level: Number(m[1]) } };
  if (/^(?:mute|silence)(?:\s+the)?(?:\s+(?:volume|sound|audio|computer))?$/i.test(t)) {
    return { capability: 'set_volume', params: { level: 0 } };
  }

  m = t.match(
    /^(?:put|place|arrange|tile|split(?:\s+screen)?|show)\s+(.+?)\s+(?:and|&|with)\s+(.+?)(?:\s+(?:side by side|split screen|next to each other|on a split screen))?$/i,
  );
  if (m && /side by side|split|next to each other/i.test(t)) {
    const a = appName(m[1]);
    const b = appName(m[2]);
    if (a && b) return { capability: 'arrange_windows', params: { app: a, second_app: b } };
  }

  m = t.match(/^move\s+(.+?)\s+to\s+(?:the\s+)?(other|next|second|main|primary|first|\d)(?:st|nd|rd|th)?\s+(?:monitor|screen|display)$/i);
  if (m) {
    const a = appName(m[1]);
    if (a) return { capability: 'switch_monitor', params: { app: a, display: m[2].toLowerCase() } };
  }

  if (MULTI_STEP.test(t)) return null;

  m = t.match(/^(?:open|go to|visit|load|pull up|bring up|navigate to)\s+(?:the\s+)?(?:website\s+|site\s+|page\s+)?(\S+)$/i);
  if (m && URLISH.test(m[1])) return { capability: 'open_url', params: { url: m[1] } };

  m = t.match(/^(?:open|launch|start|run|fire up|boot up)\s+(.+)$/i);
  if (m) {
    const a = appName(m[1]);
    if (a && !URLISH.test(a)) return { capability: 'launch_app', params: { app: a } };
  }

  m = t.match(/^(?:close|quit|exit)\s+(?:out of\s+)?(.+)$/i);
  if (m) {
    const a = appName(m[1]);
    if (a && !/^(this|that|it|everything|all)$/i.test(a)) return { capability: 'close_app', params: { app: a } };
  }

  m = t.match(/^(?:switch to|focus(?: on)?|bring\s+(.+?)\s+to the front)\s*(.*)$/i);
  if (m) {
    const a = appName(m[1] || m[2]);
    if (a) return { capability: 'focus_app', params: { app: a } };
  }

  // Only when it is clearly about a file, so "find a restaurant" is left alone.
  m = t.match(
    /^(?:find|locate|where is|search for)\s+(?:the\s+|my\s+|a\s+)?(?:(?:file|document)\s+(?:called\s+|named\s+)?["']?(.+?)["']?|["']?(.+?\.[a-z0-9]{2,5})["']?|["']?(.+?)["']?\s+(?:file|document|pdf))$/i,
  );
  const query = m && (m[1] || m[2] || m[3]);
  if (query && query.length >= 2 && query.split(/\s+/).length <= 6) {
    return { capability: 'locate_file', params: { query } };
  }

  return null;
}
