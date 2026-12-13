'use client';

import { useEffect, useState } from 'react';
import { handleRefusal, isLocalOwnerMode, openUpgrade, refreshAccess, trialMinutesLeft, trialPercentLeft, useAccess } from '../lib/access';

/** Focus fires on every alt-tab; the status does not change that often. */
const FOCUS_REFRESH_MS = 10_000;

/**
 * Keeps the plan status current and shows the paywall. Mounted once, beside the
 * other global chrome, so the card appears on whatever page the user is on.
 */
export default function AccessController() {
  const access = useAccess();
  const [checking, setChecking] = useState(false);
  const ownerMode = isLocalOwnerMode();

  useEffect(() => {
    void refreshAccess();
    if (ownerMode) return;

    const auth = window.electron?.auth;
    let lastFocusRefresh = Date.now();

    const offChanged = auth?.onChanged((authState) => {
      if (authState.signedIn) void refreshAccess();
    });
    // Sent when checkout hands the app back through jarvis://auth.
    const offRefresh = auth?.onAccessRefresh?.(() => void refreshAccess());
    // AI tools and text to speech are refused in the main process, out of sight.
    const offPaywall = auth?.onPaywall?.((notice) =>
      handleRefusal(
        {
          ok: false,
          status: 402,
          data: {
            reason: notice.reason,
            upgrade_url: notice.upgradeUrl,
            error: notice.message,
            resets_at: notice.resetsAt,
          },
        },
        { autoOpen: true },
      ),
    );

    const onFocus = () => {
      if (Date.now() - lastFocusRefresh < FOCUS_REFRESH_MS) return;
      lastFocusRefresh = Date.now();
      void refreshAccess();
    };
    window.addEventListener('focus', onFocus);

    return () => {
      offChanged?.();
      offRefresh?.();
      offPaywall?.();
      window.removeEventListener('focus', onFocus);
    };
  }, [ownerMode]);

  if (ownerMode) return null;

  const checkAgain = async () => {
    setChecking(true);
    await refreshAccess();
    setChecking(false);
  };

  if (access.paywall) {
    return (
      <AccessCard
        title={access.paywall.title}
        message={access.paywall.message}
        primary={
          access.paywall.reason === 'service_busy'
            ? { label: checking ? 'Checking…' : 'Try again', onClick: () => void checkAgain() }
            : {
                label: access.paywall.reason === 'insufficient_credits' || access.paywall.reason === 'daily_limit' ? 'Upgrade' : 'Choose a plan',
                onClick: () => void openUpgrade(access.paywall?.upgradeUrl),
              }
        }
        secondary={{ label: checking ? 'Checking…' : 'I\u2019ve upgraded — check again', onClick: () => void checkAgain() }}
      />
    );
  }

  if (access.notice?.kind === 'account_inactive') {
    return (
      <AccessCard
        title="Your account is not active"
        message={access.notice.message}
        primary={{ label: 'Open my account', onClick: () => void window.electron?.auth?.openAccount() }}
        secondary={{ label: checking ? 'Checking…' : 'Check again', onClick: () => void checkAgain() }}
      />
    );
  }

  if (access.notice?.kind === 'sign_in') {
    return (
      <AccessCard
        title="Sign in again"
        message={access.notice.message}
        primary={{ label: 'Sign in', onClick: () => void window.electron?.auth?.startLogin() }}
        secondary={{ label: checking ? 'Checking…' : 'Check again', onClick: () => void checkAgain() }}
      />
    );
  }

  return null;
}

function AccessCard({
  title,
  message,
  primary,
  secondary,
}: {
  title: string;
  message: string;
  primary: { label: string; onClick: () => void };
  secondary: { label: string; onClick: () => void };
}) {
  return (
    <div
      role="alertdialog"
      aria-labelledby="access-card-title"
      className="fixed bottom-8 left-1/2 -translate-x-1/2 z-[150] w-[min(92vw,420px)] rounded-xl border border-cyan-400/30 bg-[#060a14]/95 backdrop-blur-md p-5 text-center shadow-[0_0_40px_rgba(0,212,255,0.18)] pointer-events-auto"
    >
      <h2 id="access-card-title" className="text-base font-semibold text-white mb-1">
        {title}
      </h2>
      <p className="text-sm text-white/60 mb-4">{message}</p>
      <button
        onClick={primary.onClick}
        className="w-full py-2.5 rounded-lg font-semibold text-sm text-white bg-gradient-to-r from-violet-600 to-cyan-400 hover:brightness-110 transition"
      >
        {primary.label}
      </button>
      <button
        onClick={secondary.onClick}
        className="mt-2 text-xs text-white/40 hover:text-white/70 underline underline-offset-4"
      >
        {secondary.label}
      </button>
    </div>
  );
}

/** How much of the free trial is left, shown only while an account without a plan is on it. */
export function TrialBadge({ className = '' }: { className?: string }) {
  const access = useAccess();
  if (isLocalOwnerMode()) return null;
  const minutes = trialMinutesLeft(access);
  const percent = minutes === null ? trialPercentLeft(access) : null;
  if ((percent === null && minutes === null) || access.paywall) return null;

  const label = minutes !== null
    ? Math.floor(minutes) === 1 ? '1 free minute left' : `${Math.max(0, Math.floor(minutes))} free minutes left`
    : `Free trial: ${percent}% left`;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border border-cyan-400/30 bg-cyan-400/10 px-3 py-1 text-xs font-medium text-cyan-200 ${className}`}
    >
      <span className="h-1.5 w-1.5 rounded-full bg-cyan-300" />
      {label}
    </span>
  );
}
