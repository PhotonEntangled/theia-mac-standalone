/**
 * What the signed-in account may do right now: paid plan, free trial, or
 * locked behind the paywall.
 *
 * The account server enforces every rule on its own; this only decides what to
 * show. So an unknown status never blocks anything — a failed status read must
 * not lock a paying customer out of the voice button.
 */

import { useSyncExternalStore } from 'react';
import type { JarvisCloudResult } from '../window-electron';
import { fetchAccessStatus } from './desktopAuth';

export interface VoiceBalance {
  /** null on an unlimited plan. */
  limit: number | null;
  used: number | null;
  remaining: number | null;
}

/** The /api/desktop/status body. */
export interface AccessStatus {
  entitled: boolean;
  can_use_voice: boolean;
  account_status?: string;
  plan_id?: string | null;
  trial: null | { active: boolean; voice_minutes: VoiceBalance | null };
  voice_minutes: VoiceBalance;
  /** Monthly AI allowance. A null limit is an unlimited plan. */
  ai_requests?: VoiceBalance | null;
  /** A subscriber who has used this month's AI allowance. */
  limit_reached?: boolean;
  /** Today's share of the allowance is used; the month is not. */
  daily_limit_reached?: boolean;
  /**
   * The AI allowance. Voice runs on this computer and is unlimited; the AI
   * behind it is metered, and only ever shown as a percentage.
   */
  usage?: null | {
    allowed: boolean;
    reason: string | null;
    mode: 'plan' | 'trial' | 'staff';
    limited: boolean;
    /** 0–100 of the month's allowance (a trial's lifetime one), null without a cap. */
    percent: number | null;
    daily_percent: number | null;
    resets_at: string | null;
    day_resets_at: string | null;
  };
  /** ISO time the monthly allowance next refills. Null off a paid plan. */
  resets_at?: string | null;
  upgrade_url: string | null;
}

export type PaywallReason = 'trial_exhausted' | 'not_entitled' | 'insufficient_credits' | 'daily_limit' | 'service_busy';

export interface Paywall {
  reason: PaywallReason;
  title: string;
  message: string;
  upgradeUrl: string | null;
}

/** A refusal a plan would not fix. */
export interface AccountNotice {
  kind: 'account_inactive' | 'sign_in';
  message: string;
}

export interface AccessState {
  status: AccessStatus | null;
  paywall: Paywall | null;
  notice: AccountNotice | null;
}

const PAYWALL_REASONS = new Set<string>(['trial_exhausted', 'not_entitled', 'insufficient_credits', 'daily_limit', 'service_busy']);
const DEFAULT_UPGRADE_URL = 'https://www.jarvisdesktop.com/pricing?from=trial';
/** Subscribers who hit a monthly cap change plan on the account page, not checkout. */
const DEFAULT_LIMIT_URL = '/account?from=limit';
/** Survives restarts, so a relaunch does not reopen the browser either. Cleared once voice works again. */
const AUTO_OPENED_KEY = 'jarvis:upgrade-auto-opened';

const PAYWALL_COPY: Record<PaywallReason, { title: string; message: string }> = {
  trial_exhausted: {
    title: 'You\u2019ve used your free Jarvis minutes',
    message: 'Choose a plan to keep talking to Jarvis.',
  },
  not_entitled: {
    title: 'A Jarvis plan is required',
    message: 'Choose a plan to start talking to Jarvis.',
  },
  insufficient_credits: {
    title: 'You\u2019ve reached this month\u2019s limit',
    message: 'Upgrade your plan, or wait for your voice minutes and Jarvis tokens to reset.',
  },
  daily_limit: {
    title: 'You\u2019ve used today\u2019s share',
    message: 'One day can use up to 40% of your monthly Jarvis tokens, so the rest of the month stays available. It refreshes at midnight UTC.',
  },
  service_busy: {
    title: 'Jarvis is very busy right now',
    message: 'Please try again in a little while.',
  },
};

let state: AccessState = { status: null, paywall: null, notice: null };
const listeners = new Set<() => void>();

function set(next: Partial<AccessState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getAccess(): AccessState {
  return state;
}

const SERVER_STATE: AccessState = { status: null, paywall: null, notice: null };

export function useAccess(): AccessState {
  return useSyncExternalStore(subscribe, getAccess, () => SERVER_STATE);
}

/** False only when the server has said no; unknown counts as allowed. */
export function voiceAllowed(s: AccessState = state): boolean {
  return !s.paywall && !s.notice && s.status?.can_use_voice !== false;
}

/** How much of the free trial is left, 0–100, when the account is on it. Paid plans show no countdown. */
export function trialPercentLeft(s: AccessState = state): number | null {
  if (!s.status || s.status.entitled || !s.status.trial?.active) return null;
  const used = s.status.usage?.mode === 'trial' ? s.status.usage.percent : null;
  return typeof used === 'number' ? Math.max(0, Math.round(100 - used)) : null;
}

/** Free voice minutes left, when the account is on the trial. */
export function trialMinutesLeft(s: AccessState = state): number | null {
  if (!s.status || s.status.entitled || !s.status.trial?.active) return null;
  const remaining = s.status.trial.voice_minutes?.remaining;
  return typeof remaining === 'number' ? remaining : null;
}

/** "November 1", in UTC, matching the server's calendar-month reset. */
function formatResetDate(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: 'long',
    day: 'numeric',
    timeZone: 'UTC',
  }).format(date);
}

function monthlyLimitMessage(resetsAt: string | null): string {
  const when = formatResetDate(resetsAt);
  if (!when) return PAYWALL_COPY.insufficient_credits.message;
  return `Your voice minutes and Jarvis tokens reset on ${when}. Upgrade for more right away.`;
}

function paywallFor(
  reason: PaywallReason,
  upgradeUrl: string | null,
  message?: string | null,
  resetsAt?: string | null,
): Paywall {
  const copy = PAYWALL_COPY[reason];
  const fallback = reason === 'insufficient_credits' || reason === 'daily_limit' ? DEFAULT_LIMIT_URL : DEFAULT_UPGRADE_URL;
  return {
    reason,
    title: copy.title,
    message: reason === 'insufficient_credits'
      ? monthlyLimitMessage(resetsAt ?? null)
      : reason === 'daily_limit' || reason === 'service_busy'
        ? copy.message
        : (message?.trim() || copy.message),
    upgradeUrl: upgradeUrl ?? state.status?.upgrade_url ?? fallback,
  };
}

function asStatus(data: unknown): AccessStatus | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Partial<AccessStatus>;
  if (typeof record.entitled !== 'boolean' || typeof record.can_use_voice !== 'boolean') return null;
  return record as AccessStatus;
}

let localOwnerOverride = false;

export function setLocalOwnerMode(enabled: boolean) {
  localOwnerOverride = enabled;
}

export function isLocalOwnerMode(): boolean {
  return (
    localOwnerOverride ||
    process.env.NEXT_PUBLIC_JARVIS_LOCAL_OWNER_MODE === 'true' ||
    process.env.JARVIS_LOCAL_OWNER_MODE === 'true'
  );
}

const LOCAL_OWNER_STATUS: AccessStatus = {
  entitled: true,
  can_use_voice: true,
  account_status: 'active',
  plan_id: 'local-owner',
  trial: null,
  voice_minutes: { limit: null, used: 0, remaining: null },
  usage: {
    allowed: true,
    reason: null,
    mode: 'staff',
    limited: false,
    percent: null,
    daily_percent: null,
    resets_at: null,
    day_resets_at: null,
  },
  upgrade_url: null,
};

let inFlight: Promise<void> | null = null;

/**
 * Re-reads the plan. Called on launch, after sign-in, on window focus and when
 * the app is brought back from checkout. Concurrent calls share one request.
 */
export function refreshAccess(): Promise<void> {
  if (isLocalOwnerMode()) {
    set({ status: LOCAL_OWNER_STATUS, paywall: null, notice: null });
    return Promise.resolve();
  }
  if (inFlight) return inFlight;
  inFlight = (async () => {
    const result = await fetchAccessStatus();
    if (!result.ok) {
      // Signed out is the sign-in gate's job, and anything else is a failed
      // read that should leave the last known answer in place.
      if (result.status === 401) set({ status: null, paywall: null, notice: null });
      else if (result.status === 403) handleRefusal(result);
      return;
    }

    const status = asStatus(result.data);
    if (!status) return;

    if (status.can_use_voice) {
      // Voice works again — a new plan, or a new month — so the next limit
      // may open the browser once more.
      try {
        localStorage.removeItem(AUTO_OPENED_KEY);
      } catch {
        // Storage can be unavailable; the flag is a courtesy, not a gate.
      }
      set({ status, paywall: null, notice: null });
    } else {
      const told = status.usage?.reason;
      const reason: PaywallReason = told && PAYWALL_REASONS.has(told)
        ? (told as PaywallReason)
        : status.entitled || status.limit_reached
          ? 'insufficient_credits'
          : status.trial?.voice_minutes?.limit
            ? 'trial_exhausted'
            : 'not_entitled';
      const resetsAt = typeof status.resets_at === 'string' ? status.resets_at : null;
      // Keep the card a refusal already showed, unless the reason changed —
      // a trial card must not stay up once the block is a monthly limit.
      const paywall = state.paywall?.reason === reason
        ? state.paywall
        : paywallFor(reason, status.upgrade_url, null, resetsAt);
      set({ status, notice: null, paywall });
    }
  })().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

/** Folds the balance from a token or heartbeat response into the badge. */
export function applyVoiceCredits(data: unknown) {
  if (!state.status || !data || typeof data !== 'object') return;
  const record = data as { trial?: unknown; credits?: Partial<VoiceBalance> | null };
  const credits = record.credits;
  if (!credits) return;

  const balance: VoiceBalance = {
    limit: credits.limit ?? null,
    used: credits.used ?? null,
    remaining: credits.remaining ?? null,
  };

  if (record.trial === true) {
    set({
      status: {
        ...state.status,
        voice_minutes: balance,
        trial: { active: true, voice_minutes: balance },
      },
    });
  } else {
    set({ status: { ...state.status, voice_minutes: balance } });
  }
}

/** Shows the paywall without anyone having asked a server, e.g. a click on the locked button. */
export function showPaywall(
  reason: PaywallReason = 'trial_exhausted',
  upgradeUrl?: string | null,
  message?: string | null,
  resetsAt?: string | null,
) {
  if (isLocalOwnerMode()) return;
  set({
    paywall: paywallFor(reason, upgradeUrl ?? null, message, resetsAt),
    status: state.status
      ? {
          ...state.status,
          can_use_voice: false,
          ...(reason === 'insufficient_credits' ? { limit_reached: true, resets_at: resetsAt ?? state.status.resets_at } : {}),
        }
      : state.status,
  });
}

/**
 * Turns a refused account request into the right screen. Returns what it showed,
 * so the caller can stop instead of retrying. `autoOpen` sends the browser to
 * the upgrade page, at most once until voice works again.
 */
export function handleRefusal(
  result: JarvisCloudResult | null | undefined,
  options: { autoOpen?: boolean } = {},
): 'paywall' | 'account_inactive' | 'sign_in' | null {
  if (isLocalOwnerMode()) return null;
  if (!result || result.ok) return null;
  const body = (result.data ?? {}) as {
    reason?: unknown;
    upgrade_url?: unknown;
    error?: unknown;
    resets_at?: unknown;
  };
  const reason = typeof body.reason === 'string' ? body.reason : '';
  const upgradeUrl = typeof body.upgrade_url === 'string' ? body.upgrade_url : null;
  const message = typeof body.error === 'string' ? body.error : result.error ?? null;
  const resetsAt = typeof body.resets_at === 'string' ? body.resets_at : null;

  const limitStatus = result.status === 402 || result.status === 429 || result.status === 503;
  if ((limitStatus && PAYWALL_REASONS.has(reason)) || (result.status === 402 && !reason)) {
    const paywallReason = (PAYWALL_REASONS.has(reason) ? reason : 'not_entitled') as PaywallReason;
    showPaywall(paywallReason, upgradeUrl, message, resetsAt);
    if (options.autoOpen) void openUpgradeOnce(upgradeUrl);
    return 'paywall';
  }

  if (result.status === 403 && /^account_/.test(reason)) {
    set({
      notice: {
        kind: 'account_inactive',
        message: message ?? 'Your Jarvis account is not active. Contact support to restore it.',
      },
    });
    return 'account_inactive';
  }

  if (result.status === 401) {
    set({ notice: { kind: 'sign_in', message: 'Your session has ended. Sign in to Jarvis again.' } });
    return 'sign_in';
  }

  return null;
}

/** Opens the upgrade page because the user asked to. */
export async function openUpgrade(url?: string | null) {
  if (isLocalOwnerMode()) return;
  const target = url ?? state.paywall?.upgradeUrl ?? state.status?.upgrade_url ?? DEFAULT_UPGRADE_URL;
  const electron = typeof window !== 'undefined' ? window.electron?.auth : undefined;
  if (electron?.openUpgrade) {
    await electron.openUpgrade(target);
    return;
  }
  // A path such as /account?from=limit is resolved on the account site. Electron
  // does the same check itself before opening anything.
  const href = target.startsWith('/') && !target.startsWith('//')
    ? `https://www.jarvisdesktop.com${target}`
    : target;
  window.open(href, '_blank', 'noopener');
}

let autoOpenedThisRun = false;

/** Opens checkout on the app's own initiative — once, not on every retry. */
async function openUpgradeOnce(url: string | null) {
  try {
    if (localStorage.getItem(AUTO_OPENED_KEY)) return;
    localStorage.setItem(AUTO_OPENED_KEY, '1');
  } catch {
    // Without storage, fall back to a per-run guard.
    if (autoOpenedThisRun) return;
  }
  autoOpenedThisRun = true;
  await openUpgrade(url);
}
