/**
 * W3C TextQuoteSelector-style 4-stage fuzzy quote anchoring & crimson DOM highlight.
 *
 * Stages:
 *  1. Exact substring match (disambiguated by optional prefix/suffix)
 *  2. Whitespace-collapsed normalized match
 *  3. Case-insensitive & punctuation-tolerant match
 *  4. Token-window fuzzy match (>= 55% token overlap)
 */

import type { TextQuoteSelector } from './types';

interface TextSegment {
  node: Text;
  start: number;
  end: number;
}

interface IndexedText {
  fullText: string;
  segments: TextSegment[];
}

function indexContainerText(container: HTMLElement): IndexedText {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.nodeValue || !node.nodeValue.length) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName;
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'NOSCRIPT') {
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });

  const segments: TextSegment[] = [];
  let fullText = '';
  let current = walker.nextNode();
  while (current) {
    const textNode = current as Text;
    const val = textNode.nodeValue || '';
    const start = fullText.length;
    fullText += val;
    segments.push({ node: textNode, start, end: fullText.length });
    current = walker.nextNode();
  }
  return { fullText, segments };
}

function normalizeWithMap(
  input: string,
  opts: { lowercase?: boolean; stripPunct?: boolean } = {},
): { norm: string; map: number[] } {
  let norm = '';
  const map: number[] = [];
  let lastWasSpace = false;

  for (let i = 0; i < input.length; i++) {
    let ch = input[i];
    if (opts.lowercase) ch = ch.toLowerCase();
    if (/\s/.test(ch)) {
      if (!lastWasSpace && norm.length > 0) {
        norm += ' ';
        map.push(i);
        lastWasSpace = true;
      }
      continue;
    }
    if (opts.stripPunct && /[^\p{L}\p{N}]/u.test(ch)) {
      if (!lastWasSpace && norm.length > 0) {
        norm += ' ';
        map.push(i);
        lastWasSpace = true;
      }
      continue;
    }
    norm += ch;
    map.push(i);
    lastWasSpace = false;
  }

  return { norm: norm.trimEnd(), map };
}

function pickBestExactOffset(
  fullText: string,
  needle: string,
  prefix?: string,
  suffix?: string,
): number {
  const hits: number[] = [];
  let idx = fullText.indexOf(needle);
  while (idx !== -1) {
    hits.push(idx);
    idx = fullText.indexOf(needle, idx + 1);
  }
  if (hits.length === 0) return -1;
  if (hits.length === 1 || (!prefix && !suffix)) return hits[0];

  let bestIdx = hits[0];
  let bestScore = -1;
  const prefNorm = (prefix || '').trim().toLowerCase();
  const suffNorm = (suffix || '').trim().toLowerCase();

  for (const h of hits) {
    let score = 0;
    if (prefNorm) {
      const before = fullText.slice(Math.max(0, h - prefNorm.length - 16), h).toLowerCase();
      if (before.includes(prefNorm)) score += 2;
    }
    if (suffNorm) {
      const after = fullText.slice(h + needle.length, h + needle.length + suffNorm.length + 16).toLowerCase();
      if (after.includes(suffNorm)) score += 2;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = h;
    }
  }
  return bestIdx;
}

function findQuoteRangeOffsets(
  fullText: string,
  selector: TextQuoteSelector,
): { start: number; end: number; confidence: number } | null {
  const exact = selector.exact.trim();
  if (!exact || !fullText) return null;

  // Stage 1: Exact match
  const exactPos = pickBestExactOffset(fullText, exact, selector.prefix, selector.suffix);
  if (exactPos !== -1) {
    return { start: exactPos, end: exactPos + exact.length, confidence: 1.0 };
  }

  // Stage 2: Whitespace-normalized match
  const { norm: docWs, map: mapWs } = normalizeWithMap(fullText);
  const { norm: qWs } = normalizeWithMap(exact);
  if (qWs.length > 0) {
    const wsPos = docWs.indexOf(qWs);
    if (wsPos !== -1) {
      const origStart = mapWs[wsPos];
      const origEndIdx = Math.min(mapWs.length - 1, wsPos + qWs.length - 1);
      return { start: origStart, end: mapWs[origEndIdx] + 1, confidence: 0.92 };
    }
  }

  // Stage 3: Case-insensitive + punctuation-tolerant match
  const { norm: docCi, map: mapCi } = normalizeWithMap(fullText, { lowercase: true, stripPunct: true });
  const { norm: qCi } = normalizeWithMap(exact, { lowercase: true, stripPunct: true });
  if (qCi.length > 0) {
    const ciPos = docCi.indexOf(qCi);
    if (ciPos !== -1) {
      const origStart = mapCi[ciPos];
      const origEndIdx = Math.min(mapCi.length - 1, ciPos + qCi.length - 1);
      return { start: origStart, end: mapCi[origEndIdx] + 1, confidence: 0.85 };
    }
  }

  // Stage 4: Token-window fuzzy match
  const qTokens = qCi.split(' ').filter((t) => t.length >= 2);
  if (qTokens.length >= 3) {
    const docTokenMatches = Array.from(docCi.matchAll(/\S+/g));
    const windowSize = Math.min(docTokenMatches.length, Math.max(qTokens.length, Math.ceil(qTokens.length * 1.25)));
    if (windowSize > 0) {
      const qSet = new Set(qTokens);
      let bestScore = 0;
      let bestStartTok = -1;
      let bestEndTok = -1;

      for (let i = 0; i <= docTokenMatches.length - windowSize; i++) {
        let matched = 0;
        for (let j = i; j < i + windowSize; j++) {
          if (qSet.has(docTokenMatches[j][0])) matched++;
        }
        const ratio = matched / qSet.size;
        if (ratio > bestScore) {
          bestScore = ratio;
          bestStartTok = i;
          bestEndTok = i + windowSize - 1;
        }
      }

      if (bestScore >= 0.55 && bestStartTok !== -1) {
        const sNorm = docTokenMatches[bestStartTok].index ?? 0;
        const eMatch = docTokenMatches[bestEndTok];
        const eNorm = (eMatch.index ?? sNorm) + eMatch[0].length - 1;
        const origStart = mapCi[sNorm] ?? 0;
        const origEnd = (mapCi[Math.min(mapCi.length - 1, eNorm)] ?? origStart) + 1;
        return { start: origStart, end: origEnd, confidence: Number(bestScore.toFixed(2)) };
      }
    }
  }

  return null;
}

export function clearReaderHighlights(container: HTMLElement): void {
  const marks = container.querySelectorAll('mark[data-reader-highlight]');
  marks.forEach((mark) => {
    const parent = mark.parentNode;
    if (!parent) return;
    while (mark.firstChild) {
      parent.insertBefore(mark.firstChild, mark);
    }
    parent.removeChild(mark);
    parent.normalize();
  });
}

export interface HighlightApplyResult {
  matched: boolean;
  confidence: number;
  firstElement: HTMLElement | null;
}

export function applyCrimsonHighlight(
  container: HTMLElement,
  selector: TextQuoteSelector,
  opts?: {
    clearPrevious?: boolean;
    scrollContainer?: HTMLElement | null;
    scrollBehavior?: ScrollBehavior;
    pulse?: boolean;
    style?: 'active_speech' | 'citation_pin' | 'contrast_claim';
    label?: string;
  },
): HighlightApplyResult {
  if (opts?.clearPrevious !== false) {
    clearReaderHighlights(container);
  }

  const indexed = indexContainerText(container);
  const match = findQuoteRangeOffsets(indexed.fullText, selector);
  if (!match) {
    return { matched: false, confidence: 0, firstElement: null };
  }

  const overlapping = indexed.segments.filter(
    (seg) => seg.end > match.start && seg.start < match.end,
  );
  if (overlapping.length === 0) {
    return { matched: false, confidence: 0, firstElement: null };
  }

  let firstMark: HTMLElement | null = null;
  const highlightStyle = opts?.style || 'active_speech';

  for (const seg of overlapping) {
    const localStart = Math.max(0, match.start - seg.start);
    const localEnd = Math.min(seg.node.nodeValue?.length || 0, match.end - seg.start);
    if (localEnd <= localStart) continue;

    const range = document.createRange();
    range.setStart(seg.node, localStart);
    range.setEnd(seg.node, localEnd);

    const mark = document.createElement('mark');
    mark.setAttribute('data-reader-highlight', highlightStyle);
    if (opts?.label && !firstMark) {
      mark.setAttribute('title', opts.label);
    }
    mark.className = [
      'rounded-[3px] px-0.5 text-[#f8fafc] transition-all duration-300',
      highlightStyle === 'contrast_claim'
        ? 'bg-[#cbd5e1]/20 border-b-2 border-[#cbd5e1]'
        : 'bg-[#dc2626]/28 border-b-2 border-[#dc2626] shadow-[0_0_16px_rgba(220,38,38,0.28)]',
      opts?.pulse !== false ? 'animate-[pulse_1.2s_ease-in-out_2]' : '',
    ].join(' ');

    try {
      range.surroundContents(mark);
      if (!firstMark) firstMark = mark;
    } catch {
      // Fallback if range spans element boundary
      const frag = range.extractContents();
      mark.appendChild(frag);
      range.insertNode(mark);
      if (!firstMark) firstMark = mark;
    }
  }

  if (firstMark && opts?.scrollBehavior !== ('none' as unknown as ScrollBehavior)) {
    const behavior: ScrollBehavior = opts?.scrollBehavior === 'instant' ? 'auto' : 'smooth';
    const scroller = opts?.scrollContainer;
    if (scroller) {
      const markRect = firstMark.getBoundingClientRect();
      const scrollerRect = scroller.getBoundingClientRect();
      const targetTop =
        scroller.scrollTop + (markRect.top - scrollerRect.top) - scrollerRect.height * 0.35;
      scroller.scrollTo({ top: Math.max(0, targetTop), behavior });
    } else {
      firstMark.scrollIntoView({ behavior, block: 'center' });
    }
  }

  return { matched: true, confidence: match.confidence, firstElement: firstMark };
}
