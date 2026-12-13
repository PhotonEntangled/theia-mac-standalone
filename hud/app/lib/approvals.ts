/**
 * What Jarvis may do without asking, as the app sees it: Full-Auto (Settings)
 * and the kinds of request the user chose Always allow for. The server holds
 * the truth and enforces it (app/lib/server/approvals.ts); this is a copy for
 * the screens that show it and for telling Jarvis whether a prompt is coming.
 */

export interface ApprovalState {
  fullAuto: boolean;
  always: { key: string; label: string }[];
}

export const APPROVALS_CHANGED = 'jarvis:approvals-changed';

let state: ApprovalState | null = null;

function keep(next: ApprovalState): ApprovalState {
  state = next;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(APPROVALS_CHANGED, { detail: next }));
  return next;
}

/** Null on a phone or tablet: only the app on the computer itself can see or change this. */
export async function loadApprovals(): Promise<ApprovalState | null> {
  try {
    const res = await fetch('/api/approvals', { cache: 'no-store' });
    if (!res.ok) return null;
    return keep((await res.json()) as ApprovalState);
  } catch {
    return null;
  }
}

async function post(body: Record<string, unknown>): Promise<ApprovalState | null> {
  try {
    const res = await fetch('/api/approvals', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (!res.ok) return null;
    return keep((await res.json()) as ApprovalState);
  } catch {
    return null;
  }
}

export const setFullAuto = (on: boolean) => post({ fullAuto: on });
/** Go back to asking for one kind of request, or (no key) for all of them. */
export const askAgain = (key?: string) => post({ askAgain: key ?? true });

/** Whether a take-over of this kind will start without a prompt, as last known. */
export function startsWithoutAsking(kind: 'computer' | 'agent' | 'claude'): boolean {
  return !!state && (state.fullAuto || state.always.some((a) => a.key === `gate:${kind}`));
}

if (typeof window !== 'undefined') void loadApprovals();
