/**
 * Unified notification bus. Anything in the app (timers, printers, voice
 * tools, HA automations…) can surface a HUD-styled toast by calling
 * notify() — the NotificationLayer component renders the queue.
 */

import { plainError, toastDuration, type PlainErrorOptions } from './plainError';

export type NotifyLevel = 'info' | 'success' | 'warn' | 'error';

export interface NotifyAction {
  /** Words on the button: "Try again", "Undo", "Open Settings". */
  label: string;
  onClick: () => void;
}

export interface NotifyExtras {
  /** One button on the toast. A toast with a button stays until dismissed unless `duration` is given. */
  action?: NotifyAction;
  /** Raw text kept behind a "Details" link on the toast. */
  details?: string;
}

export interface JarvisNotification extends NotifyExtras {
  id: string;
  title: string;
  message?: string;
  level: NotifyLevel;
  /** Auto-dismiss after this many ms. 0 = sticky until dismissed. */
  duration: number;
  createdAt: number;
}

export const NOTIFY_EVENT = 'jarvis:notify';

export function notify(
  title: string,
  message?: string,
  level: NotifyLevel = 'info',
  duration?: number,
  extras: NotifyExtras = {},
): void {
  if (typeof window === 'undefined') return;
  const detail: JarvisNotification = {
    id: `n-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    title,
    message,
    level,
    duration: toastDuration(duration, !!extras.action),
    createdAt: Date.now(),
    action: extras.action,
    details: extras.details || undefined,
  };
  window.dispatchEvent(new CustomEvent(NOTIFY_EVENT, { detail }));
}

/**
 * A toast for something that failed: the plain message, the raw text behind
 * "Details", and a button when the caller can do the next step. With
 * `onAction` the toast stays until dismissed; without it, 12 s.
 */
export function notifyError(
  title: string,
  err: unknown,
  opts: PlainErrorOptions & { onAction?: () => void; level?: NotifyLevel; duration?: number } = {},
): void {
  const plain = plainError(err, opts);
  const action = opts.onAction && plain.action ? { label: plain.action.label, onClick: opts.onAction } : undefined;
  notify(title, plain.message, opts.level ?? 'error', opts.duration ?? (action ? undefined : 12000), {
    action,
    details: plain.details,
  });
}
