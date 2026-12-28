export interface RollbackItemLike {
  id: string;
  kind: string;
  text?: string;
}

export interface RollbackHistoryLike {
  role: string;
}

export function computeLocalRollback<TItem extends RollbackItemLike, THist extends RollbackHistoryLike>(
  items: readonly TItem[],
  history: readonly THist[],
  itemId: string,
): {
  ok: boolean;
  items: TItem[];
  history: THist[];
  restoredPrompt: string | null;
} {
  const cutIdx = items.findIndex((it) => it.id === itemId);
  if (cutIdx < 0) {
    return { ok: false, items: [...items], history: [...history], restoredPrompt: null };
  }

  const target = items[cutIdx]!;
  let usersBefore = 0;
  for (let i = 0; i < cutIdx; i += 1) {
    if (items[i]?.kind === 'user') usersBefore += 1;
  }

  const findNthUserHistoryIndex = (n: number): number => {
    if (n <= 0) return 0;
    let seen = 0;
    for (let i = 0; i < history.length; i += 1) {
      if (history[i]?.role === 'user') {
        if (seen === n) return i;
        seen += 1;
      }
    }
    return history.length;
  };

  if (target.kind === 'user') {
    const histCut = usersBefore === 0 ? 0 : findNthUserHistoryIndex(usersBefore);
    return {
      ok: true,
      items: items.slice(0, cutIdx),
      history: history.slice(0, histCut),
      restoredPrompt: typeof target.text === 'string' ? target.text : '',
    };
  }

  const histCut = usersBefore <= 0 ? 0 : findNthUserHistoryIndex(usersBefore - 1) + 1;
  return {
    ok: true,
    items: items.slice(0, cutIdx),
    history: history.slice(0, Math.min(history.length, histCut)),
    restoredPrompt: null,
  };
}
