'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { sfx } from '../../lib/sfx';
import { playTourLine } from '../../lib/tourVoice';
import { CORE_MODULES, SUITE_APPS } from '../../lib/firstRun';
import { firstRunInstall } from '../../lib/firstRunMilestones';
import { readWakeWord, wakeLine } from '../../lib/wakeWordChoice';
import type { JarvisAuthState } from '../../window-electron';
import { InstallSequence, installTargetFor, type InstallTarget } from './ModuleInstall';
import { AppEmblem, CYAN, Eyebrow, GhostButton, Icon, PrimaryButton, Reactor, TypeLine, tint } from './visuals';
import { saveLocation } from '../../lib/location';

/* ───────────────────────────── Account ─────────────────────────────── */

/**
 * Sign-in, inside the experience rather than as a wall in front of it. Sign-in
 * itself still happens in the browser; this reflects the result.
 */
export function AccountScene({ onDone }: { onDone: (signedIn: boolean) => void }) {
  const auth = typeof window !== 'undefined' ? window.electron?.auth : undefined;
  const [state, setState] = useState<JarvisAuthState | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const doneRef = useRef(false);

  useEffect(() => {
    if (!auth) return;
    void auth.getState().then(setState);
    return auth.onChanged(setState);
  }, [auth]);

  // The parent passes a fresh callback each render; reading it through a ref
  // keeps `finish` stable so it cannot restart the auto-advance timer.
  const onDoneRef = useRef(onDone);
  useEffect(() => { onDoneRef.current = onDone; }, [onDone]);

  const finish = useCallback((signedIn: boolean) => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDoneRef.current(signedIn);
  }, []);

  // Show the confirmation once the account is signed in...
  useEffect(() => {
    if (!state?.signedIn || confirmed) return;
    const t = window.setTimeout(() => { setConfirmed(true); sfx('select_confirm', 0.7); playTourLine('welcome'); }, 0);
    return () => clearTimeout(t);
  }, [state?.signedIn, confirmed]);

  // ...then move on by itself. Kept in its own effect: when it shared one with
  // the line above, setting `confirmed` cancelled this timer and the screen
  // never advanced.
  useEffect(() => {
    if (!confirmed) return;
    const t = window.setTimeout(() => finish(true), 2600);
    return () => clearTimeout(t);
  }, [confirmed, finish]);

  // No account server in this build, or a paired LAN browser that cannot sign in.
  const unavailable = !auth || (state !== null && !state.configured);

  const signIn = async () => {
    if (!auth) return;
    sfx('select', 0.5);
    setBusy(true);
    await auth.startLogin();
    setBusy(false);
  };

  // Sign-up opens the website only: nothing comes back to the app from it by
  // itself, so the screen says what to do next rather than looking unchanged.
  const [signupOpened, setSignupOpened] = useState(false);
  const createAccount = () => {
    if (!auth) return;
    sfx('select', 0.4);
    setSignupOpened(true);
    void auth.openSignup();
  };

  // Out in the browser: the main process gives up on it after ten minutes and
  // says so through `state.error`, which brings the Sign in button back.
  const inBrowser = !!state?.awaitingBrowser && !state?.pending;
  const waiting = busy || !!state?.pending || inBrowser;

  return (
    <div className="flex h-full w-full flex-col items-center justify-center text-center">
      <motion.div
        animate={confirmed ? { scale: [1, 1.12, 1] } : {}}
        transition={{ duration: 0.8 }}
      >
        <Reactor size={220} intensity={confirmed ? 1.6 : waiting ? 1.2 : 0.9}>
          <AnimatePresence mode="wait">
            {confirmed ? (
              <motion.div key="ok" initial={{ scale: 0, rotate: -90 }} animate={{ scale: 1, rotate: 0 }} transition={{ type: 'spring' }}>
                <Icon name="check" size={54} color="var(--jv-ok)" stroke={2.4} />
              </motion.div>
            ) : (
              <motion.div key="lock" exit={{ scale: 0, opacity: 0 }}>
                <Icon name="lock" size={44} color={CYAN} stroke={1.5} />
              </motion.div>
            )}
          </AnimatePresence>
        </Reactor>
      </motion.div>

      {/* A scanning arc while the browser sign-in is out */}
      {waiting && !confirmed && (
        <motion.div
          className="pointer-events-none absolute h-[300px] w-[300px] rounded-full border-2 border-transparent"
          style={{ borderTopColor: CYAN, filter: `drop-shadow(0 0 8px ${CYAN})` }}
          animate={{ rotate: 360 }}
          transition={{ duration: 1.4, repeat: Infinity, ease: 'linear' }}
        />
      )}

      <div className="mt-10 max-w-lg">
        {confirmed ? (
          <>
            <Eyebrow>Identity confirmed</Eyebrow>
            <h2 className="text-4xl font-semibold text-white">
              <TypeLine text="Welcome aboard." speed={0.04} />
            </h2>
            {state?.user?.email && <p className="mt-3 font-mono text-sm text-[var(--jv-mist)]">{state.user.email}</p>}
            <motion.div className="mt-8" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.6 }}>
              <PrimaryButton onClick={() => finish(true)}>Continue</PrimaryButton>
            </motion.div>
          </>
        ) : unavailable ? (
          <>
            <Eyebrow>Account</Eyebrow>
            <h2 className="text-3xl font-semibold text-white">Sign in from the Jarvis app</h2>
            <p className="mt-4 text-white/50">
              Signing in happens in the desktop window on this machine. You can finish the tour here and sign in there.
            </p>
            <div className="mt-8"><PrimaryButton onClick={() => finish(false)}>Continue</PrimaryButton></div>
          </>
        ) : (
          <>
            <Eyebrow>05 · Your account</Eyebrow>
            <h2 className="text-4xl font-semibold text-white">Let’s bring him online.</h2>
            <p className="mt-4 text-white/50">
              Jarvis runs on your Jarvis account — no API keys, nothing to configure. Sign-in opens in your browser and
              brings you straight back.
            </p>
            {state?.error && (
              <div className="mx-auto mt-5 max-w-sm rounded-[3px] bg-[color-mix(in_srgb,var(--jv-bad)_8%,transparent)] shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--jv-bad)_30%,transparent)] px-4 py-2 text-xs text-[var(--jv-bad)]">{state.error}</div>
            )}
            <div className="mt-8 flex flex-col items-center gap-4">
              <PrimaryButton onClick={() => void signIn()} disabled={waiting}>
                {state?.pending ? 'Finishing sign-in' : busy ? 'Opening browser' : inBrowser ? 'Waiting for your browser' : 'Sign in'}
              </PrimaryButton>
              {inBrowser ? (
                <>
                  <p className="max-w-sm text-sm text-white/60">
                    Finish signing in in your browser. This screen moves on by itself when you’re back.
                  </p>
                  <button
                    type="button"
                    onClick={() => void signIn()}
                    disabled={busy}
                    className="text-sm text-[var(--jv-mist)] underline-offset-4 hover:text-white hover:underline disabled:opacity-50"
                  >
                    Browser didn’t open, or you closed it? Try again
                  </button>
                </>
              ) : signupOpened ? (
                <>
                  <p className="max-w-sm text-sm text-white/60">
                    Create your account in the browser. When it’s done, come back here and press Sign in.
                  </p>
                  <button
                    type="button"
                    onClick={createAccount}
                    className="text-sm text-[var(--jv-mist)] underline-offset-4 hover:text-white hover:underline"
                  >
                    Open the sign-up page again
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={createAccount}
                  className="text-sm text-[var(--jv-mist)] underline-offset-4 hover:text-white hover:underline"
                >
                  New here? Create an account
                </button>
              )}
              <div className="mt-4 flex flex-col items-center gap-2">
                <GhostButton onClick={() => finish(false)}>Sign in later</GhostButton>
                <p className="max-w-xs text-xs text-white/40">
                  Jarvis needs an account to work, so he will ask once more before he starts.
                </p>
              </div>
            </div>
            {waiting && (
              <p className="mt-6 font-mono text-[10px] uppercase tracking-[0.3em] text-[rgba(var(--accent-rgb),0.5)]">Waiting on jarvisdesktop.com</p>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/* ─────────────────────────────── Suite ─────────────────────────────── */

interface CatalogApp { slug: string; name: string; logo: string | null; connected: boolean }

async function fetchCatalog(): Promise<{ apps: CatalogApp[]; error?: string }> {
  try {
    const res = await fetch('/api/integrations?q=', { cache: 'no-store' });
    const data = await res.json() as { apps?: CatalogApp[]; connected?: { slug: string }[]; error?: string };
    if (!res.ok) return { apps: [], error: data.error ?? 'unavailable' };
    const connected = new Set((data.connected ?? []).map((c) => c.slug));
    return {
      apps: (data.apps ?? []).map((a) => ({ ...a, connected: a.connected || connected.has(a.slug) })),
      error: data.error,
    };
  } catch {
    return { apps: [], error: 'unavailable' };
  }
}

/**
 * Suggests the apps worth connecting first. Each one that connects plays an
 * install sequence and docks into the suite orbit around the core.
 */
export function SuiteScene({ onDone }: { onDone: (connected: string[]) => void }) {
  const [catalog, setCatalog] = useState<Record<string, CatalogApp>>({});
  const [loaded, setLoaded] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [online, setOnline] = useState<string[]>([]);
  const [installing, setInstalling] = useState<InstallTarget | null>(null);
  const [queue, setQueue] = useState<InstallTarget[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const knownRef = useRef<Set<string> | null>(null);

  const refresh = useCallback(async () => {
    const { apps, error } = await fetchCatalog();
    const map: Record<string, CatalogApp> = {};
    for (const a of apps) map[a.slug] = a;
    setCatalog(map);
    setLoaded(true);
    setUnavailable(!!error && apps.length === 0);

    const nowConnected = SUITE_APPS.filter((s) => map[s.slug]?.connected).map((s) => s.slug);
    if (knownRef.current === null) {
      // Apps connected before this screen opened are already part of the suite.
      knownRef.current = new Set(nowConnected);
      setOnline(nowConnected);
      return;
    }
    const fresh = nowConnected.filter((slug) => !knownRef.current!.has(slug));
    if (fresh.length) {
      fresh.forEach((slug) => knownRef.current!.add(slug));
      setPending((p) => { const n = new Set(p); fresh.forEach((s) => n.delete(s)); return n; });
      setQueue((q) => [...q, ...fresh.map((slug) => installTargetFor(slug, map[slug]?.name, map[slug]?.logo))]);
    }
  }, []);

  useEffect(() => {
    playTourLine('suite');
  }, []);

  useEffect(() => {
    const t = window.setTimeout(() => { void refresh(); }, 0);
    const stop = window.electron?.integrations?.onRefresh(() => { void refresh(); });
    const onFocus = () => { void refresh(); };
    window.addEventListener('focus', onFocus);
    return () => { clearTimeout(t); stop?.(); window.removeEventListener('focus', onFocus); };
  }, [refresh]);

  // Poll while a browser sign-in is out, in case the deep link back never fires.
  useEffect(() => {
    if (pending.size === 0) return;
    const t = window.setInterval(() => { void refresh(); }, 3000);
    const stop = window.setTimeout(() => window.clearInterval(t), 180_000);
    return () => { window.clearInterval(t); window.clearTimeout(stop); };
  }, [pending.size, refresh]);

  // Play installs one at a time.
  useEffect(() => {
    if (installing || queue.length === 0) return;
    const t = window.setTimeout(() => { setInstalling(queue[0]); setQueue((q) => q.slice(1)); }, 0);
    return () => clearTimeout(t);
  }, [installing, queue]);

  // Stable for the whole sequence (installing does not change while it plays).
  const finishInstall = useCallback(() => {
    if (installing) {
      const slug = installing.slug;
      setOnline((o) => (o.includes(slug) ? o : [...o, slug]));
      firstRunInstall(true); // A95: counted, the app is not named
    }
    setInstalling(null);
  }, [installing]);

  const connect = async (slug: string) => {
    sfx('click', 0.5);
    setNotice(null);
    setPending((p) => new Set(p).add(slug));
    try {
      const res = await fetch('/api/integrations/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toolkit: slug }),
      });
      const data = await res.json() as { redirectUrl?: string; connected?: boolean; error?: string };
      if (res.ok && data.connected) { await refresh(); return; }
      if (!res.ok || !data.redirectUrl) {
        setPending((p) => { const n = new Set(p); n.delete(slug); return n; });
        setNotice(data.error ?? 'That app could not start connecting. You can try again from Settings → Apps.');
        firstRunInstall(false);
        return;
      }
      window.open(data.redirectUrl, '_blank', 'noopener,noreferrer');
    } catch {
      setPending((p) => { const n = new Set(p); n.delete(slug); return n; });
      setNotice('That app could not start connecting. You can try again from Settings → Apps.');
      firstRunInstall(false);
    }
  };

  const recommended = SUITE_APPS.filter((a) => a.recommended);
  const more = SUITE_APPS.filter((a) => !a.recommended);

  const card = (app: typeof SUITE_APPS[number], i: number) => {
    const isOnline = online.includes(app.slug) || installing?.slug === app.slug;
    const isPending = pending.has(app.slug);
    const logo = catalog[app.slug]?.logo ?? null;
    return (
      <motion.div
        key={app.slug}
        initial={{ opacity: 0, x: 30 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ delay: 0.25 + i * 0.08, ease: [0.16, 1, 0.3, 1], duration: 0.5 }}
        className="jv-glass group relative flex items-center gap-4 overflow-hidden px-4 py-3 transition-colors"
        style={isOnline ? {
          boxShadow: `inset 0 0 0 1px ${tint(app.color, 0.53)}`,
          background: `linear-gradient(90deg, ${tint(app.color, 0.09)}, rgba(var(--accent-rgb), 0.04))`,
        } : undefined}
      >
        <AppEmblem glyph={app.glyph} color={app.color} logo={logo} size={46} lit={isOnline || isPending} />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="font-semibold text-white">{app.name}</span>
            {app.recommended && !isOnline && (
              <span className="rounded-full border border-[rgba(var(--accent-rgb),0.4)] px-2 py-px font-mono text-[9px] uppercase tracking-widest text-[var(--jv-ink)]">Recommended</span>
            )}
          </div>
          <div className="truncate text-xs text-white/50">{isOnline ? app.example : app.power}</div>
        </div>
        {isOnline ? (
          <span className="flex items-center gap-1.5 font-mono text-[11px] uppercase tracking-widest text-[var(--jv-ok)]">
            <Icon name="check" size={14} color="var(--jv-ok)" stroke={2.5} /> Online
          </span>
        ) : isPending ? (
          <span className="flex items-center gap-2 font-mono text-[11px] uppercase tracking-widest text-[var(--jv-mist)]">
            <span className="h-3 w-3 animate-spin rounded-full border-2 border-[rgb(var(--accent-rgb))] border-t-transparent" /> Linking
          </span>
        ) : (
          <button
            type="button"
            disabled={unavailable}
            onClick={() => void connect(app.slug)}
            className="jv-btn sm"
          >
            Connect
          </button>
        )}
      </motion.div>
    );
  };

  const tile = (app: typeof SUITE_APPS[number], i: number) => {
    const isOnline = online.includes(app.slug) || installing?.slug === app.slug;
    const isPending = pending.has(app.slug);
    return (
      <motion.button
        key={app.slug}
        type="button"
        disabled={isOnline || isPending || unavailable}
        onClick={() => void connect(app.slug)}
        initial={{ opacity: 0, y: 14 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ delay: 0.45 + i * 0.07 }}
        whileHover={isOnline || isPending ? {} : { y: -2 }}
        className="flex flex-col items-center gap-2 rounded-[3px] bg-[rgba(var(--accent-rgb),0.06)] shadow-[inset_0_0_0_1px_rgba(var(--accent-rgb),0.22)] px-3 py-3 text-center transition-colors disabled:cursor-default"
        style={isOnline ? {
          boxShadow: `inset 0 0 0 1px ${tint(app.color, 0.53)}`,
          background: `linear-gradient(180deg, ${tint(app.color, 0.09)}, rgba(var(--accent-rgb), 0.04))`,
        } : undefined}
      >
        <AppEmblem glyph={app.glyph} color={app.color} logo={catalog[app.slug]?.logo ?? null} size={38} lit={isOnline || isPending} />
        <span className="text-sm font-medium text-white">{app.name}</span>
        <span className={`font-mono text-[9px] uppercase tracking-widest ${isOnline ? 'text-[var(--jv-ok)]' : 'text-[var(--jv-mist)]'}`}>
          {isOnline ? 'Online' : isPending ? 'Linking…' : 'Connect'}
        </span>
      </motion.button>
    );
  };

  return (
    <div className="relative grid min-h-full w-full grid-cols-1 items-center gap-12 px-10 py-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:px-20">
      <SuiteOrbit online={online} catalog={catalog} hidden={installing?.slug ?? null} />

      <div className="max-w-xl">
        <Eyebrow>06 · Expand the suite</Eyebrow>
        <h2 className="text-4xl font-semibold leading-tight text-white">Give Jarvis new powers.</h2>
        <p className="mt-3 text-sm leading-relaxed text-white/50">
          Connect the apps you live in and he can act inside them. These three change the most, day to day. Each one
          signs in through its own secure page — Jarvis never sees your password.
        </p>

        <div className="mt-6 space-y-2.5">{recommended.map(card)}</div>
        <div className="mt-5 mb-2.5 font-mono text-[10px] uppercase tracking-[0.35em] text-white/30">More modules</div>
        <div className="grid grid-cols-3 gap-2.5">{more.map(tile)}</div>

        {(notice || (loaded && unavailable)) && (
          <p className="mt-4 text-xs text-[var(--jv-warn)]">
            {notice ?? 'App connections aren’t available right now. You can add them any time from Settings → Apps.'}
          </p>
        )}

        <div className="mt-6 flex items-center gap-6">
          <PrimaryButton onClick={() => onDone(online)} disabled={!!installing}>
            {online.length ? 'Continue' : 'Continue without apps'}
          </PrimaryButton>
          {pending.size > 0 && <span className="text-xs text-white/40">Finish signing in in your browser — this updates when you’re back.</span>}
        </div>
      </div>

      <AnimatePresence>
        {installing && <InstallSequence key={installing.slug} target={installing} onDone={finishInstall} />}
      </AnimatePresence>
    </div>
  );
}

/** The core with every module docked around it. Connected apps carry the layoutId the install sequence flies to. */
export function SuiteOrbit({ online, catalog = {}, hidden = null, size = 440 }: {
  online: string[];
  catalog?: Record<string, { logo: string | null }>;
  hidden?: string | null;
  size?: number;
}) {
  const c = size / 2;
  const inner = size * 0.3;
  const outer = size * 0.45;
  const apps = SUITE_APPS.filter((a) => online.includes(a.slug));

  return (
    <div className="relative mx-auto hidden md:block" style={{ width: size, height: size }}>
      <motion.div
        className="absolute rounded-full border border-dashed border-[rgba(var(--accent-rgb),0.2)]"
        style={{ left: c - outer, top: c - outer, width: outer * 2, height: outer * 2 }}
        animate={{ rotate: 360 }}
        transition={{ duration: 60, repeat: Infinity, ease: 'linear' }}
      />
      <div
        className="absolute rounded-full border border-[rgba(var(--accent-rgb),0.1)]"
        style={{ left: c - inner, top: c - inner, width: inner * 2, height: inner * 2 }}
      />
      <div className="absolute" style={{ left: c - size * 0.2, top: c - size * 0.2 }}>
        <Reactor size={size * 0.4} intensity={1 + apps.length * 0.12}>
          <div className="text-center">
            <div className="font-mono text-2xl font-bold text-white">{CORE_MODULES.length + apps.length}</div>
            <div className="font-mono text-[8px] uppercase tracking-[0.3em] text-[var(--jv-mist)]">modules</div>
          </div>
        </Reactor>
      </div>

      {/* Built-in modules on the inner ring */}
      {CORE_MODULES.map((m, k) => {
        const a = (k / CORE_MODULES.length) * Math.PI * 2 - Math.PI / 2;
        return (
          <motion.div
            key={m.id}
            className="absolute flex h-9 w-9 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-[3px] bg-[rgba(var(--accent-rgb),0.06)] shadow-[inset_0_0_0_1px_rgba(var(--accent-rgb),0.3)] backdrop-blur-md"
            style={{ left: c + Math.cos(a) * inner, top: c + Math.sin(a) * inner }}
            initial={{ opacity: 0, scale: 0 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ delay: 0.1 + k * 0.06 }}
            title={m.name}
          >
            <Icon name={m.glyph} size={16} color={CYAN} />
          </motion.div>
        );
      })}

      {/* Connected apps dock on the outer ring */}
      {SUITE_APPS.map((app, k) => {
        const a = (k / SUITE_APPS.length) * Math.PI * 2 - Math.PI / 2 + Math.PI / SUITE_APPS.length;
        const x = c + Math.cos(a) * outer;
        const y = c + Math.sin(a) * outer;
        const docked = online.includes(app.slug) && hidden !== app.slug;
        return (
          <div key={app.slug} className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: x, top: y }}>
            {docked ? (
              <motion.div layoutId={`suite-${app.slug}`} transition={{ type: 'spring', stiffness: 120, damping: 16 }}>
                <AppEmblem glyph={app.glyph} color={app.color} logo={catalog[app.slug]?.logo} size={50} />
              </motion.div>
            ) : (
              <div className="h-[50px] w-[50px] rounded-2xl border border-dashed border-white/10" />
            )}
          </div>
        );
      })}

      {/* Energy lines from docked apps to the core */}
      <svg className="pointer-events-none absolute inset-0" width={size} height={size}>
        {SUITE_APPS.map((app, k) => {
          if (!online.includes(app.slug) || hidden === app.slug) return null;
          const a = (k / SUITE_APPS.length) * Math.PI * 2 - Math.PI / 2 + Math.PI / SUITE_APPS.length;
          return (
            <motion.line
              key={app.slug}
              x1={c + Math.cos(a) * (outer - 28)} y1={c + Math.sin(a) * (outer - 28)}
              x2={c + Math.cos(a) * size * 0.2} y2={c + Math.sin(a) * size * 0.2}
              stroke={app.color} strokeWidth="1.5" strokeDasharray="3 4"
              initial={{ pathLength: 0, opacity: 0 }} animate={{ pathLength: 1, opacity: 0.7 }}
              transition={{ delay: 0.5, duration: 0.6 }}
            />
          );
        })}
      </svg>
    </div>
  );
}

/* ───────────────────────────── Online ──────────────────────────────── */

export function OnlineScene({ signedIn, connected, onEngage }: {
  signedIn: boolean;
  connected: string[];
  /** `wakeWord` is null when the switch was not offered (not signed in, or not the desktop app). */
  onEngage: (location: string, wakeWord: boolean | null) => void;
}) {
  const [location, setLocation] = useState(() => {
    try { return localStorage.getItem('jarvis_weather_location') ?? ''; } catch { return ''; }
  });
  // Off on a fresh install; on a replay it shows what is saved.
  const [wakeWord, setWakeWord] = useState(() => {
    try { return readWakeWord(localStorage.getItem('jarvis_settings')); } catch { return false; }
  });
  // The wake word listens through the desktop app; a browser on the LAN has none.
  const [canWake, setCanWake] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setCanWake(typeof window.electron?.setWakeWordEnabled === 'function'), 0);
    return () => window.clearTimeout(t);
  }, []);
  const offerWake = signedIn && canWake;
  const [checking, setChecking] = useState(false);
  const [locationError, setLocationError] = useState('');

  // The place is looked up before moving on, so a name nothing can find is fixed here
  // and not discovered later as weather for somewhere else, or none at all.
  const engage = async () => {
    const typed = location.trim();
    if (!typed) { onEngage('', offerWake ? wakeWord : null); return; }
    if (checking) return;
    setChecking(true);
    setLocationError('');
    const result = await saveLocation(typed);
    setChecking(false);
    if (!result.ok && result.reason === 'not_found') {
      setLocationError('Jarvis could not find that place. Try a city and state or country, like "Austin, Texas", or leave it blank.');
      return;
    }
    // Found, or the look-up could not be reached: keep what was typed and carry on.
    onEngage(typed, offerWake ? wakeWord : null);
  };

  const ideas = [
    ...SUITE_APPS.filter((a) => connected.includes(a.slug)).map((a) => a.example),
    '“Jarvis, give me my morning briefing.”',
    '“Show me the weather radar.”',
    '“Lock it down.”',
  ].slice(0, 3);

  return (
    <div className="grid h-full w-full grid-cols-1 items-center gap-12 px-10 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:px-20">
      <motion.div initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.8, ease: [0.16, 1, 0.3, 1] }}>
        <SuiteOrbit online={connected} size={460} />
      </motion.div>
      <div className="max-w-lg">
        <Eyebrow>{signedIn ? 'All systems online' : 'Almost there'}</Eyebrow>
        <h2 className="text-5xl font-semibold leading-tight text-white">
          <TypeLine text={signedIn ? 'Jarvis is ready.' : 'One step left.'} speed={0.045} />
        </h2>
        <p className="mt-4 text-white/50">
          {signedIn
            ? `${wakeLine(offerWake && wakeWord)} A few things to try first:`
            : 'Sign in on the next screen to bring Jarvis online. Once you’re in, try:'}
        </p>
        <div className="mt-6 space-y-2">
          {ideas.map((idea, k) => (
            <motion.div
              key={idea}
              initial={{ opacity: 0, x: 20 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ delay: 0.6 + k * 0.15 }}
              className="flex items-center gap-3 rounded-[3px] bg-[rgba(var(--accent-rgb),0.06)] shadow-[inset_0_0_0_1px_rgba(var(--accent-rgb),0.22)] px-4 py-3 text-sm text-[var(--jv-ink)]"
            >
              <Icon name="mic" size={15} color={CYAN} />{idea}
            </motion.div>
          ))}
        </div>

        {offerWake && (
          <div className="jv-glass mt-6 flex items-center justify-between gap-5 px-4 py-3.5">
            <div>
              <div id="first-run-wake-title" className="text-sm font-medium text-white">Wake him by saying “Jarvis”</div>
              <div id="first-run-wake-desc" className="mt-1 text-xs leading-relaxed text-white/45">
                Listens on this computer for the wake word. Nothing is sent until you say it. You can change this in Settings.
              </div>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={wakeWord}
              aria-labelledby="first-run-wake-title"
              aria-describedby="first-run-wake-desc"
              onClick={() => { sfx('switch_interface', 0.5, 2); setWakeWord((on) => !on); }}
              className={`relative h-7 w-12 shrink-0 rounded-full border transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60 ${
                wakeWord ? 'border-white/50 bg-white/35' : 'border-white/20 bg-white/[0.08]'
              }`}
            >
              <span
                className={`absolute left-0.5 top-0.5 h-[22px] w-[22px] rounded-full bg-white shadow-[0_1px_4px_rgba(0,0,0,0.35)] transition-transform duration-200 ${
                  wakeWord ? 'translate-x-5' : 'translate-x-0'
                }`}
              />
            </button>
          </div>
        )}

        <label className="mt-8 block">
          <span className="font-mono text-[10px] uppercase tracking-[0.3em] text-white/35">Weather location · optional</span>
          <input
            value={location}
            onChange={(e) => { setLocation(e.target.value); setLocationError(''); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.stopPropagation(); void engage(); } }}
            placeholder="e.g. Chicago, IL"
            className="jv-input mt-2"
          />
          <span className="mt-2 block text-xs" style={{ color: locationError ? '#ffc95c' : 'rgba(255,255,255,0.35)' }}>
            {locationError || 'Your city, for the weather, radar, map and briefings. You can change it later in Settings.'}
          </span>
        </label>

        <div className="mt-8">
          <PrimaryButton onClick={() => void engage()}>{checking ? 'Checking…' : signedIn ? 'Engage' : 'Continue'}</PrimaryButton>
        </div>
      </div>
    </div>
  );
}
