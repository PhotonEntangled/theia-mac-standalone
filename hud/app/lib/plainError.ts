/**
 * Plain-language errors with a next step (A117).
 *
 * plainError() turns whatever was caught (an Error, a string, a status code,
 * a server's `{ error }` body) into one short sentence a person can act on,
 * the one thing to do next, and the raw text for a "Details" disclosure.
 * No imports, so it runs in the window, in a route and in a test alike.
 */

export type ErrorActionKind = 'retry' | 'sign-in' | 'settings' | 'restart';

export interface ErrorAction {
  kind: ErrorActionKind;
  /** Words for the button. */
  label: string;
}

export interface PlainError {
  /** One or two plain sentences: what happened, then what to do. */
  message: string;
  /** The single next step, or null when there is nothing to press. */
  action: ErrorAction | null;
  /** The raw text, kept for "Details". Empty when there was none. */
  details: string;
  /** What kind of failure this was judged to be. */
  cause: ErrorCause;
}

export type ErrorCause =
  | 'offline' | 'timeout' | 'signed-out' | 'limit' | 'busy' | 'not-found'
  | 'service' | 'permission' | 'setup' | 'plain' | 'unknown';

export interface PlainErrorOptions {
  /** What was being tried, as it reads after "could not": "load your printers". */
  what?: string;
  /** Who was being talked to, as it reads after "reach": "Home Assistant". Default "the Jarvis service". */
  service?: string;
  /** HTTP status, when the caller has one and the error text does not carry it. */
  status?: number;
}

export const DEFAULT_TOAST_MS = 6000;

/** How long a toast stays: one that carries a button stays until dismissed (0) unless a time is given. */
export function toastDuration(duration: number | undefined, hasAction: boolean): number {
  if (typeof duration === 'number' && duration >= 0) return duration;
  return hasAction ? 0 : DEFAULT_TOAST_MS;
}

const RETRY: ErrorAction = { kind: 'retry', label: 'Try again' };

/** The raw text of anything that can be thrown or returned as an error. */
export function rawErrorText(err: unknown): string {
  if (err == null) return '';
  if (typeof err === 'string') return err.trim();
  if (typeof err === 'number') return `HTTP ${err}`;
  if (err instanceof Error) return (err.message || err.name || '').trim();
  if (typeof err === 'object') {
    const o = err as Record<string, unknown>;
    for (const k of ['error', 'message', 'detail', 'statusText']) {
      const v = o[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (v && typeof v === 'object') {
        const inner = rawErrorText(v);
        if (inner) return inner;
      }
    }
    if (typeof o.status === 'number') return `HTTP ${o.status}`;
    try { return JSON.stringify(err).slice(0, 400); } catch { return ''; }
  }
  return String(err).trim();
}

function statusOf(err: unknown, raw: string, given?: number): number | null {
  if (typeof given === 'number' && given >= 100) return given;
  if (typeof err === 'number' && err >= 100 && err < 600) return err;
  if (err && typeof err === 'object' && typeof (err as { status?: unknown }).status === 'number') {
    return (err as { status: number }).status;
  }
  const m = /\b(?:HTTP|status(?: code)?)[ :]*([1-5]\d\d)\b/i.exec(raw) ?? /^\s*([45]\d\d)\b/.exec(raw);
  return m ? Number(m[1]) : null;
}

// Words that mean the text was written for a developer, not for the user.
const JARGON = /\b(HTTP|WebRTC|UDP|TCP|ICE|SDP|JSON|JWT|CORS|ENOENT|EACCES|EPERM|E[A-Z]{4,}|errno|stack|undefined|null|NaN|exception|syscall|stderr|stdout|localhost|fetch|socket|payload|endpoint|token|env|log)\b|[A-Z][A-Z0-9]+_[A-Z0-9_]+|[{}<>\[\]\\`=]|\w+Error\b|\bat \w+ \(|:\/\/|\b\d{3}\b|\[\w+\]/;

/** True when a server's or a caller's text is already a sentence a user can read. */
export function looksPlain(text: string): boolean {
  const t = text.trim();
  if (t.length < 8 || t.length > 200) return false;
  if (!/^[A-Z"'“]/.test(t)) return false;
  if (!/\s/.test(t)) return false;
  if (/\n/.test(t)) return false;
  return !JARGON.test(t);
}

function sentence(text: string): string {
  const t = text.trim();
  return /[.!?…]$/.test(t) ? t : `${t}.`;
}

/**
 * Turn a caught error or a status into a short message plus an action.
 * Never throws; an unknown input gets the general message with "Try again".
 */
export function plainError(err: unknown, opts: PlainErrorOptions = {}): PlainError {
  const raw = rawErrorText(err);
  const status = statusOf(err, raw, opts.status);
  const details = status && !raw.includes(String(status)) ? [raw, `HTTP ${status}`].filter(Boolean).join(' · ') : raw;
  const service = opts.service?.trim() || 'the Jarvis service';
  const could = opts.what?.trim() ? `Jarvis could not ${opts.what.trim()}` : '';
  const lead = (fallback: string) => (could ? `${could}. ${fallback}` : fallback);
  const out = (cause: ErrorCause, message: string, action: ErrorAction | null): PlainError => ({ message, action, details, cause });
  const low = raw.toLowerCase();

  if (/jarvis_supabase|publishable_key|accounts? (?:are|is)n.t configured|not configured for sign/i.test(raw)) {
    return out('setup', 'This copy of Jarvis was not set up to sign in. Download Jarvis again from the official site and install it over this one.', null);
  }
  if (status === 401 || status === 403 || /unauthori[sz]ed|not signed in|sign(?:ed)? ?in (?:required|expired)|session (?:has )?expired|invalid (?:jwt|token|session)|jwt expired|forbidden/.test(low)) {
    return out('signed-out', lead('Your sign-in has expired. Sign in again and it will pick up where it left off.'), { kind: 'sign-in', label: 'Sign in again' });
  }
  if (status === 402 || /\b(quota|out of (?:voice )?(?:minutes|credits)|plan limit|limit reached|usage limit|upgrade)\b/.test(low)) {
    return out('limit', lead('You have reached the limit of your plan. See your plan in Settings to add more.'), { kind: 'settings', label: 'Open Settings' });
  }
  if (status === 429 || /too many requests|rate.?limit|\bbusy\b|overloaded/.test(low)) {
    return out('busy', lead('Too much is being asked at once. Wait a minute, then try again.'), RETRY);
  }
  if (status === 408 || status === 504 || /timed? ?out|timeout|aborted|aborterror|took too long|deadline/.test(low)) {
    return out('timeout', lead(`${cap(service)} took too long to answer. Try again; if it keeps happening, check your internet connection.`), RETRY);
  }
  if (/failed to fetch|load failed|networkerror|network error|network request failed|econnrefused|econnreset|enotfound|ehostunreach|enetunreach|eai_again|err_internet|err_network|err_connection|getaddrinfo|offline|could not reach|unreachable|socket hang up/.test(low)) {
    return out('offline', lead(`Jarvis could not reach ${service}. Check your internet connection, then try again.`), RETRY);
  }
  if (/permission|not ?allowed|notallowederror|access denied|eacces|eperm|denied/.test(low)) {
    return out('permission', lead('Jarvis does not have permission for that. Allow it in your computer\'s privacy settings, then try again.'), RETRY);
  }
  if (status === 404 || /\bnot found\b|enoent|no such file/.test(low)) {
    return out('not-found', lead('What it was looking for is not there any more. Refresh and try again.'), RETRY);
  }
  if (status !== null && status >= 500) {
    return out('service', lead(`${cap(service)} had a problem on its side, not yours. Try again in a minute.`), RETRY);
  }
  if (looksPlain(raw)) {
    // Already written for a person: keep the words, add only the way forward.
    return { message: sentence(raw), action: RETRY, details: '', cause: 'plain' };
  }
  return out('unknown', lead('Something went wrong. Try again; if it keeps happening, restart Jarvis.'), RETRY);
}

function cap(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/** The plain message alone, for places that have room for one line and no button. */
export function plainMessage(err: unknown, opts?: PlainErrorOptions): string {
  return plainError(err, opts).message;
}

/**
 * What to put on screen when an agent or computer-control task fails before or
 * while it runs (A13 point 13: these used to be spoken only).
 */
export function taskFailureToast(kind: 'agent' | 'computer' | 'skill', err: unknown): { title: string; plain: PlainError } {
  const title = kind === 'agent' ? 'Task did not start' : kind === 'computer' ? 'Computer control stopped' : 'Skill did not finish';
  const service = kind === 'agent' ? 'the Jarvis agent' : kind === 'computer' ? 'the computer-control helper' : 'the skill';
  return { title, plain: plainError(err, { service }) };
}
