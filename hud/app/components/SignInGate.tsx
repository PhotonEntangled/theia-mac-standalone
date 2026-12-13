'use client';

import { useCallback, useEffect, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { getPairedAuthState } from '../lib/desktopAuth';
import { isLocalOwnerMode, setLocalOwnerMode } from '../lib/access';
import type { JarvisAuthState, JarvisCreditStatus } from '../window-electron';

/**
 * Blocks the interface until the machine is signed in to a Jarvis account.
 *
 * Sign-in happens in the browser at jarvisdesktop.com — this only asks for it and
 * reflects the result. All of the token handling is in the Electron main process.
 *
 * This is the front door, not the lock: it stops someone using the app without an
 * account, but it is renderer code on the user's own machine, so it is not what
 * enforces the credit limit. That happens server-side, every time a metered call
 * is made. See supabase/migrations/20260811000000_desktop_credits.sql in
 * jarvis-web.
 *
 * A LAN browser has no IPC, so it reads the same session through Next → the
 * Electron loopback bridge. Sign-in still happens in the desktop window.
 */

export function SignInGate({ held = false }: {
  /**
   * The boot intro or the first-run tour is playing. The gate waits for it
   * rather than covering it, then appears as it hands over.
   */
  held?: boolean;
} = {}) {
  const [state, setState] = useState<JarvisAuthState | null>(null);
  const [credits, setCredits] = useState<JarvisCreditStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const auth = typeof window !== 'undefined' ? window.electron?.auth : undefined;
  const ownerMode = isLocalOwnerMode();

  useEffect(() => {
    if (ownerMode) return;
    if (auth) {
      void auth.getState().then(setState);
      return auth.onChanged(setState);
    }

    let cancelled = false;
    const load = async () => {
      const next = await getPairedAuthState();
      if (cancelled) return;
      if (!next) {
        setState({
          configured: true,
          signedIn: false,
          user: null,
          pending: false,
          error: 'Open Jarvis on this machine and sign in.',
        });
        setCredits(null);
        return;
      }
      if (next.localOwnerMode) {
        setLocalOwnerMode(true);
      }
      setState(next);
      setCredits(next.credits ?? null);
    };
    void load();
    const timer = window.setInterval(load, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [auth, ownerMode]);

  // Entitlement is shown here for the user's benefit; it is not what gates the
  // product. Refreshed whenever they sign in.
  useEffect(() => {
    if (ownerMode || state?.localOwnerMode) return;
    if (!auth || !state?.signedIn) return;
    let cancelled = false;
    void auth.credits().then((result) => {
      if (!cancelled && result.ok && result.data) setCredits(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [auth, state?.signedIn, ownerMode, state?.localOwnerMode]);

  const signIn = useCallback(async () => {
    if (!auth) return;
    setBusy(true);
    await auth.startLogin();
    setBusy(false);
  }, [auth]);

  if (ownerMode || state?.localOwnerMode) return null;

  const blocked = !held && state !== null && !state.signedIn;

  return (
    <AnimatePresence>
      {/* z-10000 puts this above the intro animation at z-9999. Being mounted
          after the intro in the tree is not enough to cover it. */}
      {blocked && (
        <motion.div
          key="signin"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.4 }}
          className="jv-page fixed inset-0 z-[10000] flex items-center justify-center overflow-hidden"
        >
          {/* Reactor rings */}
          <div className="pointer-events-none absolute left-1/2 top-1/2 h-[560px] w-[560px] -translate-x-1/2 -translate-y-1/2">
            <motion.div
              className="absolute inset-0 rounded-full border"
              style={{ borderColor: 'rgba(var(--accent-rgb), 0.12)' }}
              animate={{ rotate: 360 }}
              transition={{ duration: 40, repeat: Infinity, ease: 'linear' }}
            />
            <motion.div
              className="absolute inset-16 rounded-full border"
              style={{ borderColor: 'rgba(var(--accent-rgb), 0.08)' }}
              animate={{ rotate: -360 }}
              transition={{ duration: 26, repeat: Infinity, ease: 'linear' }}
            />
            <div
              className="absolute inset-28 rounded-full"
              style={{ boxShadow: '0 0 120px rgba(var(--accent-rgb), 0.13), inset 0 0 80px rgba(var(--accent-rgb), 0.08)' }}
            />
          </div>

          <div className="jv-glass-strong w-full max-w-md px-8 py-10 text-center">
            <div className="mb-3 font-mono text-[10px] uppercase tracking-[0.4em] text-white/30">
              Jarvis
            </div>

            {!state?.configured ? (
              <>
                <h1 className="mb-4 text-2xl font-semibold text-white">
                  {process.env.NODE_ENV === 'production' ? 'Jarvis needs reinstalling' : 'Accounts aren’t configured'}
                </h1>
                {process.env.NODE_ENV === 'production' ? (
                <p className="text-sm leading-relaxed text-white/45">
                  This copy of Jarvis was not set up to sign in, so it cannot open your account.
                  Download Jarvis again from the official site and install it over this one.
                </p>
                ) : (
                <p className="text-sm leading-relaxed text-white/45">
                  Developer build: no account server is set, so it cannot sign you in. Set
                  <code className="mx-1 font-mono text-xs text-[rgb(var(--accent-rgb))]">JARVIS_SUPABASE_URL</code>
                  and
                  <code className="mx-1 font-mono text-xs text-[rgb(var(--accent-rgb))]">
                    JARVIS_SUPABASE_PUBLISHABLE_KEY
                  </code>
                  before launching.
                </p>
                )}
              </>
            ) : !auth ? (
              <>
                <h1 className="mb-4 text-2xl font-semibold text-white">
                  Open Jarvis on this machine
                </h1>
                <p className="mb-8 text-sm leading-relaxed text-white/45">
                  This browser is paired to the Jarvis app running here. Sign in from
                  the desktop window, then this page will pick up that account.
                </p>
                {state.error && (
                  <div className="bg-[rgba(255,138,154,0.08)] px-4 py-3 text-xs leading-relaxed text-[var(--jv-bad)] shadow-[inset_0_0_0_1px_rgba(255,138,154,0.3)]">
                    {state.error}
                  </div>
                )}
                <p className="mt-8 font-mono text-[10px] uppercase tracking-[0.25em] text-white/20">
                  Waiting on the desktop app
                </p>
              </>
            ) : (
              <>
                <h1 className="mb-4 text-2xl font-semibold text-white">
                  Sign in to start Jarvis
                </h1>
                <p className="mb-8 text-sm leading-relaxed text-white/45">
                  Jarvis runs on your Jarvis account. Signing in happens in your browser
                  at jarvisdesktop.com, then brings you straight back here.
                </p>

                {state.error && (
                  <div className="mb-6 bg-[rgba(255,138,154,0.08)] px-4 py-3 text-xs leading-relaxed text-[var(--jv-bad)] shadow-[inset_0_0_0_1px_rgba(255,138,154,0.3)]">
                    {state.error}
                  </div>
                )}

                <div className="flex flex-col gap-3">
                  <button
                    type="button"
                    onClick={signIn}
                    disabled={busy || state.pending}
                    className="jv-btn primary h-11 w-full"
                  >
                    {state.pending
                      ? 'Finishing sign-in...'
                      : busy
                        ? 'Opening your browser...'
                        : 'Sign in'}
                  </button>

                  <button
                    type="button"
                    onClick={() => void auth.openSignup()}
                    className="jv-btn quiet h-11 w-full"
                  >
                    Create an account
                  </button>
                </div>

                <p className="mt-8 font-mono text-[10px] uppercase tracking-[0.25em] text-white/20">
                  {state.pending
                    ? 'Waiting on jarvisdesktop.com'
                    : 'New here? Create an account first'}
                </p>
              </>
            )}
          </div>
        </motion.div>
      )}

      {/* Signed in but with nothing to spend: worth saying before they try to
          talk to Jarvis and get refused by the server. */}
      {!blocked && state?.signedIn && credits && !credits.entitled && (
        <motion.div
          key="not-entitled"
          initial={{ opacity: 0, y: -12 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -12 }}
          className="fixed left-1/2 top-4 z-[200] -translate-x-1/2 rounded-full bg-[rgba(255,201,92,0.1)] px-5 py-2 text-xs text-[var(--jv-warn)] shadow-[inset_0_0_0_1px_rgba(255,201,92,0.35)] backdrop-blur"
        >
          No active plan on this account —{' '}
          <button
            type="button"
            onClick={() => {
              if (auth) void auth.openAccount();
              else window.open('https://www.jarvisdesktop.com/account', '_blank', 'noopener');
            }}
            className="underline underline-offset-2 hover:text-white"
          >
            manage your subscription
          </button>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
