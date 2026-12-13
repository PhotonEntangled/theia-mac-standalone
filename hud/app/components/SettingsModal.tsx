'use client';

import React, { useState, useEffect } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { createPortal } from 'react-dom';
import { FUNCTION_REGISTRY, JarvisFunction } from '../lib/functions';
import { sfx } from '../lib/sfx';
import { hashPin, isValidPin, verifyPin, PIN_MAX_LENGTH, PIN_MIN_LENGTH, type LockPadStyle } from '../lib/pin';
import { askAgain, loadApprovals, setFullAuto, APPROVALS_CHANGED, type ApprovalState } from '../lib/approvals';
import { clearLocation, resolveLocation, saveLocation, savedPlaceName, formatCoord, type Place } from '../lib/location';
import { getPairedAuthState } from '../lib/desktopAuth';
import { isLocalOwnerMode } from '../lib/access';
import { THEIA_GREETING, THEIA_NAME, THEIA_WORDMARK } from '../lib/theiaBranding';
import type { JarvisAuthState, JarvisCreditStatus } from '../window-electron';
import { ConnectApps } from './settings/ConnectApps';
import { MicrophonePicker } from './settings/MicrophonePicker';
import { HudEmblem, HudClock } from './HudChrome';
import { REAR_PROJECTION_EVENT, isRearProjection, setRearProjection } from '../lib/rearProjection';
import { LOGOS, assistantName, type LogoId, type PersonaId, type PresetId, type ThemeLook } from '../lib/theme';
import { AppearanceTheme, ThemePreview } from './settings/AppearanceSettings';
import { CoreFourSettings } from './settings/CoreFourSettings';

export type SettingsTab = 'account' | 'jarvis' | 'core4' | 'abilities' | 'connect' | 'ui' | 'security' | 'system';

interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSave: (settings: JarvisSettings) => void;
  initialSettings: JarvisSettings;
  initialTab?: SettingsTab;
  dynamicFunctions?: JarvisFunction[];
}

/** A look. The first five are the original colour themes; the rest are in app/lib/theme.ts. */
export type JarvisTheme = PresetId;
export type JarvisGrid = 'off' | 'small' | 'medium' | 'large';
/** 'frequency-ring' is the default and now draws the Voice Core; the look it used to have is 'classic-rings'. */
export type JarvisVisualizer = 'frequency-ring' | 'classic-rings' | 'arc-reactor' | 'sphere-nodes' | 'quarter-rings' | 'original';
export type JarvisLogo = LogoId;
export type JarvisPosition = 'center' | 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right';

export type RealtimeModel = 'gpt-realtime-2' | 'gpt-realtime-1.5' | 'gpt-realtime-mini';

/**
 * Account status, and the way back in.
 *
 * The sign-in screen only appears when Jarvis is signed out, so without this
 * there is nowhere to sign in from once you are in — and nowhere to see why
 * Jarvis has stopped talking, which is nearly always an empty balance rather
 * than anything configured wrongly.
 */
function AccountSection() {
  const [state, setState] = useState<JarvisAuthState | null>(null);
  const [credits, setCredits] = useState<JarvisCreditStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const auth = typeof window !== 'undefined' ? window.electron?.auth : undefined;

  useEffect(() => {
    if (auth) {
      void auth.getState().then(setState);
      return auth.onChanged(setState);
    }

    let cancelled = false;
    const load = async () => {
      const next = await getPairedAuthState();
      if (cancelled || !next) return;
      setState(next);
      setCredits(next.credits ?? null);
    };
    void load();
    const timer = window.setInterval(load, 8000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [auth]);

  useEffect(() => {
    if (!auth || !state?.signedIn) return;
    let cancelled = false;
    void auth.credits().then((result) => {
      if (!cancelled && result.ok && result.data) setCredits(result.data);
    });
    return () => { cancelled = true; };
  }, [auth, state?.signedIn]);

  const initial = (state?.user?.email ?? '?').slice(0, 1).toUpperCase();

  // The LAN clients — phones, tablets — have no IPC. They still show the
  // paired desktop account when Electron is signed in.
  if (!auth) {
    return (
      <Group>
        <Row
          title={state?.signedIn ? state.user?.email ?? 'Signed in' : 'Not signed in'}
          desc={state?.signedIn
            ? 'Using the Jarvis app signed in on this machine.'
            : 'Sign in from the Jarvis desktop app. This browser view uses whichever account that machine is signed in to.'}
        />
      </Group>
    );
  }

  const meter = (label: string, data?: { limit: number | null; used: number; remaining: number | null }) => {
    if (!data) return null;
    const unlimited = data.limit === null;
    const left = data.remaining ?? 0;
    const fraction = unlimited ? 1 : data.limit ? Math.max(0, Math.min(1, left / data.limit)) : 0;
    const low = !unlimited && fraction < 0.15;
    return (
      <div className="jv-row-stack">
        <div className="flex items-baseline justify-between gap-3">
          <span className="jv-row-title">{label}</span>
          <span className="jv-title text-[13px] tabular-nums" style={{ color: low ? 'var(--jv-warn)' : 'var(--jv-mist)' }}>
            {unlimited ? 'Unlimited' : `${left} of ${data.limit} left`}
          </span>
        </div>
        <div className="jv-meter mt-2.5">
          <span style={{ width: `${fraction * 100}%`, ...(low ? { background: 'var(--jv-warn)', boxShadow: 'none' } : {}) }} />
        </div>
      </div>
    );
  };

  /** A share of an allowance: how much is used, never what it costs. */
  const allowanceMeter = (label: string, percent: number | null, note: string) => {
    const used = percent === null ? null : Math.max(0, Math.min(100, Math.round(percent)));
    const low = used !== null && used >= 85;
    return (
      <div className="jv-row-stack">
        <div className="flex items-baseline justify-between gap-3">
          <span className="jv-row-title">{label}</span>
          <span className="jv-title text-[13px] tabular-nums" style={{ color: low ? 'var(--jv-warn)' : 'var(--jv-mist)' }}>
            {used === null ? 'Unlimited' : `${used}% used`}
          </span>
        </div>
        <div className="jv-meter mt-2.5">
          <span style={{ width: `${used === null ? 100 : 100 - used}%`, ...(low ? { background: 'var(--jv-warn)', boxShadow: 'none' } : {}) }} />
        </div>
        <p className="jv-row-desc mt-1.5">{note}</p>
      </div>
    );
  };

  if (!state?.signedIn) {
    return (
      <Group>
        <div className="jv-row-stack">
          <p className="jv-row-title">Sign in to use Jarvis</p>
          <p className="jv-row-desc">
            Jarvis needs an account to speak and think. Signing in happens in your browser, then brings you back here.
          </p>
          {state?.error && <p className="mt-2 text-[12.5px]" style={{ color: 'var(--jv-bad)' }}>{state.error}</p>}
          <div className="mt-4 flex gap-2">
            <button
              type="button"
              className="jv-btn primary"
              disabled={busy || state?.pending}
              onClick={async () => {
                sfx('select', 0.5);
                setBusy(true);
                await auth.startLogin();
                setBusy(false);
              }}
            >
              {state?.pending ? 'Finishing…' : busy ? 'Opening browser…' : 'Sign in'}
            </button>
            <button type="button" className="jv-btn" onClick={() => { sfx('select', 0.5); void auth.openSignup(); }}>
              Create account
            </button>
          </div>
        </div>
      </Group>
    );
  }

  return (
    <div className="space-y-6">
      <Group>
        <div className="jv-row">
          <span
            className="jv-title jv-hex grid h-12 w-12 shrink-0 place-items-center text-[18px] font-semibold"
            style={{
              color: '#02121a',
              background: 'radial-gradient(circle at 40% 30%, #fff, rgb(var(--accent-rgb)) 70%)',
            }}
          >
            {initial}
          </span>
          <div className="min-w-0 flex-1">
            <p className="jv-row-title truncate">{state.user?.email}</p>
            <p className="jv-row-desc">
              {credits && !credits.entitled ? 'No active plan on this account' : 'Signed in'}
            </p>
          </div>
          <button type="button" className="jv-btn sm" onClick={() => { sfx('select', 0.5); void auth.openAccount(); }}>
            Manage plan
          </button>
        </div>
      </Group>

      {credits?.ai ? (
        <div>
          <p className="jv-section-title">Usage</p>
          <Group>
            {meter(credits.ai.mode === 'trial' ? 'Free voice minutes' : 'Voice minutes this month', credits.credits?.voice_minutes)}
            {allowanceMeter(
              credits.ai.mode === 'trial' ? 'Free Jarvis tokens' : 'Jarvis tokens this month',
              credits.ai.limited ? credits.ai.percent : null,
              credits.ai.mode === 'trial' ? 'Lasts until it is used up' : 'Resets on the 1st',
            )}
            {credits.ai.limited && (credits.ai.daily_percent ?? 0) >= 50 &&
              allowanceMeter('Jarvis tokens today', credits.ai.daily_percent, 'One day can use up to 40% of the month\u2019s tokens')}
            {credits.agents?.task?.limited &&
              allowanceMeter('Agent tasks this month', credits.agents.task.percent ?? 0, 'Resets on the 1st')}
            {credits.agents?.coder?.limited &&
              allowanceMeter('Coding agent this month', credits.agents.coder.percent ?? 0, 'Resets on the 1st')}
            {credits.agents?.cad?.limited &&
              allowanceMeter('Design agent this month', credits.agents.cad.percent ?? 0, 'Resets on the 1st')}
            <div className="jv-row-stack">
              <p className="jv-row-desc">
                Talking to Jarvis uses voice minutes. Jarvis tokens are used when he thinks, uses tools or works on a task.
                {(credits.agents?.task?.limited || credits.agents?.coder?.limited || credits.agents?.cad?.limited) &&
                  ' Agent tasks (work Jarvis does on your computer by himself), the coding agent and the design agent each have their own share of the month, and what they use also counts toward your Jarvis tokens.'}
              </p>
            </div>
          </Group>
        </div>
      ) : credits && (credits.credits?.voice_minutes || credits.credits?.ai_request) && (
        <div>
          <p className="jv-section-title">Usage this period</p>
          <Group>
            {meter('Voice minutes', credits.credits?.voice_minutes)}
            {meter('AI requests', credits.credits?.ai_request)}
          </Group>
        </div>
      )}

      <div className="flex justify-end">
        <button type="button" className="jv-btn quiet" onClick={async () => { sfx('select', 0.5); await auth.signOut(); }}>
          Sign out
        </button>
      </div>
    </div>
  );
}

/* ── Approvals: Full-Auto and Always allow ───────────────────────────────── */

/**
 * Saved the moment it is changed, on this computer only, and apart from the
 * rest of the settings: a phone on the network cannot see or change it.
 */
function ApprovalsSection() {
  const [state, setState] = useState<ApprovalState | null | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    void loadApprovals().then((s) => { if (alive) setState(s); });
    const onChange = (e: Event) => setState((e as CustomEvent<ApprovalState>).detail);
    window.addEventListener(APPROVALS_CHANGED, onChange);
    return () => { alive = false; window.removeEventListener(APPROVALS_CHANGED, onChange); };
  }, []);

  const brandName = isLocalOwnerMode() ? THEIA_NAME : 'Jarvis';

  // A phone or tablet: this can only be changed on the computer itself.
  if (!state) {
    return state === null ? (
      <Section title="Approvals">
        <Group>
          <Row title="Full-Auto" desc={`This can only be changed in the ${brandName} app on the computer itself.`} />
        </Group>
      </Section>
    ) : null;
  }

  const apply = async (work: Promise<ApprovalState | null>) => {
    setBusy(true);
    const next = await work;
    if (next) setState(next); else sfx('error', 0.4);
    setBusy(false);
  };

  return (
    <>
      <Section title="Approvals">
        <Group>
          <Row
            title="Full-Auto"
            desc={state.fullAuto
              ? `On. ${brandName} starts work on your computer and carries on without asking first. The Stop bar still appears while working.`
              : `Normally ${brandName} asks on screen before taking over the computer and before a step that deletes, installs or overwrites something. Full-Auto skips those questions.`}
          >
            <Toggle
              on={state.fullAuto}
              label="Full-Auto"
              disabled={busy}
              onChange={() => {
                if (state.fullAuto) { sfx('switch_interface', 0.5, 2); setConfirming(false); void apply(setFullAuto(false)); }
                else { sfx('click_sfx', 0.5); setConfirming((c) => !c); }
              }}
            />
          </Row>
          {confirming && !state.fullAuto && (
            <div className="jv-row" style={{ alignItems: 'flex-start' }}>
              <div className="min-w-0 flex-1">
                <p className="jv-row-title" style={{ color: 'var(--jv-warn)' }}>Turn on Full-Auto?</p>
                <p className="jv-row-desc">
                  {brandName} will control the mouse and keyboard, run commands, delete, install and overwrite files, and let the coding
                  agent work outside its project folder, all without stopping to ask. A misheard request runs too. Destructive operations
                  such as erasing a disk or reading saved passwords remain blocked, and you can press Stop at any time.
                </p>
              </div>
              <div className="flex shrink-0 gap-2">
                <button type="button" className="jv-btn" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
                <button
                  type="button"
                  className="jv-btn primary"
                  disabled={busy}
                  onClick={() => { sfx('switch_interface', 0.5, 2); setConfirming(false); void apply(setFullAuto(true)); }}
                >
                  Turn on
                </button>
              </div>
            </div>
          )}
        </Group>
      </Section>

      <Section title={`Always allowed · ${state.always.length}`}>
        <Group>
          {state.always.length === 0 ? (
            <Row
              title="Nothing yet"
              desc={`When ${brandName} asks for approval, Always allow stops it asking for that kind of request again. What you choose is listed here.`}
            />
          ) : (
            <>
              {state.always.map((a) => (
                <Row key={a.key} title={a.label} desc={state.fullAuto ? 'Full-Auto is on, so nothing asks at the moment.' : `${brandName} does this without asking.`}>
                  <button type="button" className="jv-btn" disabled={busy} onClick={() => { sfx('click_sfx', 0.4); void apply(askAgain(a.key)); }}>
                    Ask again
                  </button>
                </Row>
              ))}
              {state.always.length > 1 && (
                <Row title="Ask again for all of these">
                  <button type="button" className="jv-btn" disabled={busy} onClick={() => { sfx('click_sfx', 0.4); void apply(askAgain()); }}>
                    Reset
                  </button>
                </Row>
              )}
            </>
          )}
        </Group>
      </Section>
    </>
  );
}

/* ── Location ────────────────────────────────────────────────────────────── */

/** Saved the moment it is set: the weather, radar, map and briefings all read it. */
function LocationSection() {
  const [typed, setTyped] = useState(() => savedPlaceName());
  const [place, setPlace] = useState<Place | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    void resolveLocation().then((p) => { if (alive) setPlace(p); });
    return () => { alive = false; };
  }, []);

  const save = async () => {
    const q = typed.trim();
    if (!q || busy) return;
    setBusy(true);
    setMessage(null);
    const result = await saveLocation(q);
    setBusy(false);
    if (result.ok) {
      sfx('select_confirm', 0.5);
      setPlace(result.place);
      setMessage({ ok: true, text: `Set to ${result.place.label ?? q}.` });
    } else {
      sfx('error', 0.4);
      setMessage({
        ok: false,
        text: result.reason === 'not_found'
          ? `${isLocalOwnerMode() ? THEIA_NAME : 'Jarvis'} could not find that place. Try a city and state or country, like "Austin, Texas".`
          : 'The place look-up could not be reached. Check the internet connection and try again.',
      });
    }
  };

  const clear = async () => {
    setBusy(true);
    setMessage(null);
    await clearLocation();
    setTyped('');
    const next = await resolveLocation();
    setPlace(next);
    setBusy(false);
    setMessage(next
      ? { ok: true, text: 'Using the location this computer reports.' }
      : { ok: false, text: 'This computer did not report a location, so nothing is set. Type your city above.' });
  };

  const now = place === undefined
    ? 'Finding out…'
    : place === null
      ? 'Not set. The weather, radar and map have nowhere to show until it is.'
      : `${place.label ?? (place.source === 'device' ? 'Reported by this computer' : 'Saved')} · ${formatCoord(place.lat, 'N', 'S', 2)}, ${formatCoord(place.lon, 'E', 'W', 2)}${place.source === 'device' ? ' · from this computer' : ''}`;

  return (
    <Section title="Location">
      <Group>
        <div className="jv-row-stack">
          <label className="jv-row-title" htmlFor="jv-location">Where you are</label>
          <p className="jv-row-desc">
            Your city, for the weather, radar, map, sunrise times and briefings. Now: {now}
          </p>
          <div className="mt-3 flex gap-2">
            <input
              id="jv-location"
              type="text"
              value={typed}
              onChange={(e) => { setTyped(e.target.value); setMessage(null); }}
              onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void save(); } }}
              placeholder={isLocalOwnerMode() ? 'e.g. Auckland, New Zealand' : 'e.g. Austin, Texas'}
              className="jv-input min-w-0 flex-1"
            />
            <button type="button" className="jv-btn primary" disabled={busy || !typed.trim()} onClick={() => void save()}>
              {busy ? 'Checking…' : 'Set'}
            </button>
            {place?.source === 'saved' && (
              <button type="button" className="jv-btn" disabled={busy} onClick={() => void clear()} title="Forget this place and use what the computer reports">
                Clear
              </button>
            )}
          </div>
          {message && (
            <p className="jv-row-desc mt-2" style={{ color: message.ok ? 'var(--jv-mist)' : 'var(--jv-warn)' }}>{message.text}</p>
          )}
        </div>
      </Group>
    </Section>
  );
}

/* ── Building blocks ─────────────────────────────────────────────────────── */

function Group({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <div className={`jv-group ${className}`}>{children}</div>;
}

function Section({ title, children }: { title?: string; children: React.ReactNode }) {
  return (
    <section>
      {title && <p className="jv-section-title">{title}</p>}
      {children}
    </section>
  );
}

function Row({ title, desc, children }: { title: React.ReactNode; desc?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="jv-row">
      <div className="min-w-0 flex-1">
        <p className="jv-row-title">{title}</p>
        {desc && <p className="jv-row-desc">{desc}</p>}
      </div>
      {children}
    </div>
  );
}

function Toggle({ on, onChange, label, disabled }: { on: boolean; onChange: () => void; label: string; disabled?: boolean }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={onChange}
      className="jv-toggle"
    />
  );
}

function Segmented<T extends string | number>({
  options, value, onChange, label,
}: { options: { id: T; label: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  return (
    <div className="jv-seg" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={String(o.id)} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

const ICON = {
  viewBox: '0 0 24 24', width: 17, height: 17, fill: 'none' as const, stroke: 'currentColor',
  strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true,
};

const TAB_META: Record<SettingsTab, { label: string; blurb: string; icon: React.ReactNode }> = {
  account: {
    label: 'Account',
    blurb: 'Your sign-in and how much voice and AI time is left.',
    icon: <svg {...ICON}><circle cx="12" cy="8" r="3.6" /><path d="M4.5 20a7.5 7.5 0 0 1 15 0" /></svg>,
  },
  jarvis: {
    label: 'Voice',
    blurb: 'How you wake Jarvis, what he says first and how he behaves.',
    icon: <svg {...ICON}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" /></svg>,
  },
  core4: {
    label: 'Core Four',
    blurb: 'Context, Tools, Model routing & Prompts synced live with the THEIA server spine.',
    icon: <svg {...ICON}><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></svg>,
  },
  ui: {
    label: 'Appearance',
    blurb: 'Who your assistant is, looks, colours, panels, the visualizer and where it sits on screen.',
    icon: <svg {...ICON}><circle cx="12" cy="12" r="8.5" /><path d="M12 3.5a8.5 8.5 0 0 0 0 17z" fill="currentColor" stroke="none" opacity=".35" /></svg>,
  },
  abilities: {
    label: 'Abilities',
    blurb: 'Everything Jarvis can do. Switch one off to stop him using it.',
    icon: <svg {...ICON}><path d="M13 2.5 4 13.5h7l-1 8 9-11h-7z" /></svg>,
  },
  connect: {
    label: 'Connected apps',
    blurb: 'Give Jarvis access to Gmail, Calendar, Slack and more.',
    icon: <svg {...ICON}><path d="M9.5 14.5 14.5 9.5" /><path d="M11 6.5 12.6 5a4 4 0 0 1 5.7 5.7L16.8 12.3M13 17.5 11.4 19a4 4 0 0 1-5.7-5.7l1.6-1.6" /></svg>,
  },
  security: {
    label: 'Security',
    blurb: 'What Jarvis may do without asking, and the PIN lock.',
    icon: <svg {...ICON}><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V7.5a4 4 0 0 1 8 0V11" /></svg>,
  },
  system: {
    label: 'Advanced',
    blurb: 'Terminal and computer-use overrides, and diagnostics for support.',
    icon: <svg {...ICON}><path d="M4 17l5-5-5-5M12 19h8" /></svg>,
  },
};

const TAB_ORDER: SettingsTab[] = ['account', 'jarvis', 'core4', 'ui', 'abilities', 'connect', 'security', 'system'];

export interface JarvisSettings {
  /**
   * Retained only so settings saved before voice moved to the account can be
   * migrated. Voice runs on this computer now ('local'); older saved values are ignored.
   */
  apiMode: 'local' | 'openai' | 'elevenlabs';
  realtimeModel?: RealtimeModel;
  firstMessage?: string;
  /** @deprecated Old name for `firstMessage`; still read so a saved greeting survives the update. */
  elevenLabsFirstMessage?: string;
  voice: 'alloy' | 'ash' | 'ballad' | 'coral' | 'echo' | 'sage' | 'shimmer' | 'verse' | 'marin' | 'cedar';
  initialPrompt: string;
  /** Abilities switched off in Settings → Abilities. Everything else is on. */
  disabledFunctions: string[];
  wakeWordEnabled?: boolean;
  wakeWord?: 'Theia' | 'Aletheia' | 'Jarvis';
  wakeWordSensitivity?: number;  // 0.0 to 1.0, default 0.5
  /** The microphone Jarvis listens on. Empty = whatever the system calls the default. */
  micDeviceId?: string;
  /** Its name, kept so it can be found again after the id changes (re-plugged hardware). */
  micLabel?: string;
  /** How he hears: 'fast' is quicker on a slow computer and mishears more. Missing means accurate. */
  hearing?: 'accurate' | 'fast';
  /** How responses are routed: 'auto' leaves the choice to JEV; the others pin a tier. */
  mind?: 'auto' | 'reasoning' | 'swift' | 'value';
  theme: JarvisTheme;
  grid: JarvisGrid;
  visualizer: JarvisVisualizer;
  logo: JarvisLogo;
  position: JarvisPosition;
  /** Full path to shell (cmd.exe, PowerShell, /bin/zsh). Empty = auto-detect. */
  shellPathOverride?: string;
  /** Full path to python.exe for Computer Use. Empty = bundled binary or PATH. */
  pythonPathOverride?: string;
  /** Lock screen (Settings → Security) */
  lockEnabled?: boolean;
  /** Salted hash of the PIN — never the raw PIN */
  lockPinHash?: string;
  /** How many digits the PIN has (4 to 6). Missing means 4. */
  lockPinLength?: number;
  /** How the PIN is entered. Missing means the number pad. */
  lockPadStyle?: LockPadStyle;
  /** Number pad keys change places every time the lock comes up. */
  lockPadShuffle?: boolean;
  /** Auto-lock after N minutes of inactivity. 0 = never. */
  lockAutoMinutes?: number;
  /** Enter ambient standby after N idle minutes. 0 = never. */
  ambientAutoMinutes?: number;
  /** Accent hex color used when theme === 'custom' */
  customAccent?: string;
  /** Who the assistant is: its name, wordmark, manner and voice. Missing means Jarvis. */
  persona?: PersonaId;
  /** The user's own name for the assistant; empty uses the persona's. */
  assistantName?: string;
  /** Adjustments on top of the chosen look (`theme`). Only what differs from it. */
  look?: Partial<ThemeLook>;
  /** What comes up when a coding or 3D model task starts. Missing means both. */
  agentTaskView?: 'both' | 'tracker' | 'window';
  /** Skip the homescreen startup intro animation */
  disableIntroAnimation?: boolean;
  /** Turn off particle effects (widgets being built, tool data flows, ambient dust). */
  disableParticles?: boolean;
  /** Hides the outline with notches round the home screen; the plain brackets show instead. */
  disableHudFrame?: boolean;
  /** Bold visuals: everything a little larger, with thicker lines, brighter glows and bigger particles. */
  boldVisuals?: boolean;
  /**
   * Which memory bucket Jarvis reads and writes. Give each person on a shared
   * install their own value to keep their remembered facts separate. Empty
   * means everyone shares the `default` bucket.
   */
  memoryAccountId?: string;
}

const VISUALIZERS: { id: JarvisVisualizer; name: string; desc: string }[] = [
  { id: 'frequency-ring', name: 'Voice Core',     desc: 'Rings that move with his voice, a voice line and particles' },
  { id: 'classic-rings',  name: 'Classic Rings',  desc: 'The original spinning rings with frequency bars' },
  { id: 'arc-reactor',    name: 'Arc Reactor',    desc: 'Coils that charge with his voice, plasma and electric arcs' },
  { id: 'sphere-nodes',   name: 'Sphere Nodes',   desc: 'A turning 3D net of nodes; the wordmark is made of particles' },
  { id: 'quarter-rings',  name: 'Quarter Rings',  desc: 'Gyro arcs that snap and settle with each syllable' },
  { id: 'original',       name: 'Original',       desc: 'Instrument HUD: tick rings, a level-meter ring, amber pendulum, sweep hand' },
];

const POSITIONS: { id: JarvisPosition; label: string; icon: string }[] = [
  { id: 'top-left',     label: 'Top Left',     icon: '↖' },
  { id: 'top-right',    label: 'Top Right',    icon: '↗' },
  { id: 'center',       label: 'Center',       icon: '⊙' },
  { id: 'bottom-left',  label: 'Bottom Left',  icon: '↙' },
  { id: 'bottom-right', label: 'Bottom Right', icon: '↘' },
];

type Tab = SettingsTab;

const GRID_OPTIONS: { id: JarvisGrid; label: string }[] = [
  { id: 'off',    label: 'Off'    },
  { id: 'small',  label: 'Small'  },
  { id: 'medium', label: 'Medium' },
  { id: 'large',  label: 'Large'  },
];

export function SettingsModal({ isOpen, onClose, onSave, initialSettings, initialTab, dynamicFunctions = [] }: SettingsModalProps) {
  // Kept outside the saved settings: it is a property of this screen, and it
  // takes effect the moment it is switched, without pressing Save.
  const [rearProjection, setRearProjectionOn] = useState(false);
  useEffect(() => {
    const sync = () => setRearProjectionOn(isRearProjection());
    queueMicrotask(sync);
    window.addEventListener(REAR_PROJECTION_EVENT, sync);
    return () => window.removeEventListener(REAR_PROJECTION_EVENT, sync);
  }, [isOpen]);

  const [settings, setSettings] = useState<JarvisSettings>(initialSettings);
  const [activeTab, setActiveTab] = useState<Tab>('jarvis');
  const [diagLoading, setDiagLoading] = useState(false);
  const [diagOutput, setDiagOutput] = useState<string | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);
  // PIN entry fields for Settings → Security
  const [pinCurrent, setPinCurrent] = useState('');
  const [pinNew, setPinNew] = useState('');
  const [pinConfirm, setPinConfirm] = useState('');
  const [pinMessage, setPinMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [abilityQuery, setAbilityQuery] = useState('');
  const reduceMotion = useReducedMotion();

  useEffect(() => {
    if (isOpen) {
      setSettings(initialSettings);
      setActiveTab(initialTab ?? 'jarvis');
      setDiagOutput(null);
      setDiagError(null);
      setPinCurrent('');
      setPinNew('');
      setPinConfirm('');
      setPinMessage(null);
      setAbilityQuery('');
    }
  }, [isOpen, initialSettings, initialTab]);

  // Escape closes, same as Cancel.
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.preventDefault(); onClose(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  function applyPin() {
    const hasExisting = !!settings.lockPinHash;
    if (hasExisting && !verifyPin(pinCurrent, settings.lockPinHash)) {
      sfx('error', 0.5);
      setPinMessage({ ok: false, text: 'Current PIN is incorrect.' });
      return;
    }
    if (!isValidPin(pinNew)) {
      sfx('error', 0.5);
      setPinMessage({ ok: false, text: `PIN must be ${PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} digits.` });
      return;
    }
    if (pinNew !== pinConfirm) {
      sfx('error', 0.5);
      setPinMessage({ ok: false, text: 'PINs do not match.' });
      return;
    }
    sfx('select_confirm', 0.6);
    setSettings({ ...settings, lockPinHash: hashPin(pinNew), lockPinLength: pinNew.length });
    setPinCurrent('');
    setPinNew('');
    setPinConfirm('');
    setPinMessage({ ok: true, text: hasExisting ? 'PIN updated. Save changes to apply.' : 'PIN set. Save changes to apply.' });
  }

  async function runDiagnostics() {
    sfx('click_sfx', 0.5);
    setDiagLoading(true);
    setDiagError(null);
    setDiagOutput(null);
    try {
      const res = await fetch('/api/system-diagnostics');
      if (!res.ok) {
        setDiagError(`HTTP ${res.status}`);
        return;
      }
      const data = await res.json();
      setDiagOutput(JSON.stringify(data, null, 2));
    } catch (e) {
      setDiagError(e instanceof Error ? e.message : String(e));
    } finally {
      setDiagLoading(false);
    }
  }

  if (!isOpen) return null;

  const ownerMode = isLocalOwnerMode();
  const visibleTabs: SettingsTab[] = ownerMode
    ? TAB_ORDER.filter((id) => id !== 'account')
    : TAB_ORDER.filter((id) => id !== 'core4');
  const effectiveTab = ownerMode
    ? (activeTab === 'account' ? 'jarvis' : activeTab)
    : (activeTab === 'core4' ? 'jarvis' : activeTab);
  const rawMeta = TAB_META[effectiveTab];
  const meta = ownerMode
    ? {
        ...rawMeta,
        blurb: rawMeta.blurb.replace(/\bJarvis\b/g, THEIA_NAME),
      }
    : rawMeta;
  const dirty = JSON.stringify(settings) !== JSON.stringify(initialSettings);
  const set = (patch: Partial<JarvisSettings>) => setSettings({ ...settings, ...patch });
  const assistant = ownerMode ? THEIA_NAME : assistantName(settings);

  const toggleFunction = (name: string, enabled: boolean) => {
    sfx('click_sfx', 0.5);
    set({
      disabledFunctions: enabled
        ? [...settings.disabledFunctions, name]
        : settings.disabledFunctions.filter((n) => n !== name),
    });
  };

  const q = abilityQuery.trim().toLowerCase();
  const matches = (fn: JarvisFunction) =>
    !q || fn.label.toLowerCase().includes(q) || fn.description.toLowerCase().includes(q);
  const builtIn = FUNCTION_REGISTRY.filter(matches);
  const external = dynamicFunctions.filter(matches);
  const offCount = settings.disabledFunctions.length;

  // Portalled to <body>: the modal is owned by the home layer, and every page
  // overlay (z-50) would otherwise cover it. z-[78] sits above pages, the
  // settings cog and the command palette, below toasts, standby and the lock.
  if (typeof document === 'undefined') return null;
  return createPortal(
    <div
      className="fixed inset-0 z-[78] flex items-center justify-center p-4 jv-sans"
      style={{ background: 'rgba(2,4,10,0.5)', backdropFilter: 'blur(10px)', WebkitBackdropFilter: 'blur(10px)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Settings"
    >
      {/* The screen behind shows the look being edited; closing puts the saved one back. */}
      <ThemePreview settings={settings} />
      <motion.div
        // Projects like a hologram: a bright line that widens, then opens.
        initial={reduceMotion ? { opacity: 0 } : { opacity: 0, scaleX: 0.7, scaleY: 0.02 }}
        animate={reduceMotion
          ? { opacity: 1 }
          : { opacity: [0, 1, 1], scaleX: [0.7, 1, 1], scaleY: [0.02, 0.02, 1] }}
        exit={reduceMotion ? { opacity: 0 } : { opacity: 0, scaleY: 0.02 }}
        transition={reduceMotion ? { duration: 0.15 } : { duration: 0.55, times: [0, 0.35, 1], ease: [0.5, 0, 0.2, 1] }}
        className="jv-glass-strong grid w-full overflow-hidden text-[var(--jv-ink)]"
        style={{
          maxWidth: 960,
          height: 'min(720px, calc(100vh - 48px))',
          gridTemplateColumns: 'minmax(190px, 228px) 1fr',
        }}
      >
        <div className="jv-scan-once" aria-hidden />
        {/* Sidebar */}
        <nav
          className="flex flex-col gap-1 overflow-y-auto jv-scroll p-3"
          style={{
            background: 'linear-gradient(180deg, rgba(var(--accent-rgb),0.07), rgba(0,0,0,0.25) 40%)',
            boxShadow: 'inset -1px 0 0 rgba(var(--accent-rgb),0.18)',
          }}
          role="tablist"
          aria-orientation="vertical"
        >
          <div className="flex items-center gap-3 px-2 pb-4 pt-2">
            <HudEmblem size={40} />
            <div className="min-w-0">
              <p className="jv-title text-[19px] font-semibold leading-none tracking-[0.06em]">
                {ownerMode ? THEIA_WORDMARK : 'SETTINGS'}
              </p>
              <p className="jv-readout mt-1.5 text-[9.5px]">
                {ownerMode ? `${THEIA_NAME} Configuration` : 'Configuration'}
              </p>
            </div>
          </div>
          {visibleTabs.map((id) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={effectiveTab === id}
              className="jv-nav-item"
              onClick={() => { sfx('switch_interface', 0.5, 2); setActiveTab(id); }}
            >
              {TAB_META[id].icon}
              <span className="truncate">{TAB_META[id].label}</span>
              {id === 'abilities' && offCount > 0 && (
                <span className="ml-auto text-[11px] tabular-nums text-[var(--jv-faint)]">{offCount} off</span>
              )}
            </button>
          ))}

          <div className="mt-auto space-y-1.5 px-3 pb-2 pt-6" style={{ boxShadow: 'inset 0 1px 0 rgba(var(--accent-rgb),0.12)' }}>
            <p className="jv-readout flex items-center gap-2" style={{ color: 'var(--jv-ok)' }}>
              <span className="jv-dot live" style={{ background: 'var(--jv-ok)', color: 'var(--jv-ok)' }} />
              Online
            </p>
            <HudClock className="block text-[var(--jv-mist)]" />
          </div>
        </nav>

        {/* Content column */}
        <div className="flex min-h-0 flex-col">
          <header className="flex items-start justify-between gap-4 px-8 pb-4 pt-6">
            <div className="min-w-0">
              <p className="jv-readout mb-1.5">
                Section {String(visibleTabs.indexOf(effectiveTab) + 1).padStart(2, '0')} / {String(visibleTabs.length).padStart(2, '0')}
              </p>
              <h2 className="jv-title text-[24px] font-semibold leading-tight tracking-[0.03em]">{meta.label}</h2>
              <p className="mt-1 text-[13px] text-[var(--jv-faint)]">{meta.blurb}</p>
            </div>
            <button type="button" onClick={onClose} className="jv-icon-btn shrink-0" aria-label="Close settings">
              <svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden>
                <path d="M4 4l8 8M12 4l-8 8" />
              </svg>
            </button>
          </header>

          <div className="jv-scroll min-h-0 flex-1 space-y-7 overflow-y-auto px-8 pb-8">

            {!isLocalOwnerMode() && effectiveTab === 'account' && <AccountSection />}

            {ownerMode && effectiveTab === 'core4' && (
              <CoreFourSettings onJumpTab={(tab) => setActiveTab(tab)} />
            )}

            {/* Voice */}
            {effectiveTab === 'jarvis' && (
              <>
                <Section title="Wake word">
                  <Group>
                    <Row
                      title={`Say "${ownerMode ? (settings.wakeWord ?? 'Theia') : 'Jarvis'}" to start`}
                      desc="Listens on this computer for the wake word. Nothing is sent until you say it."
                    >
                      <Toggle
                        on={!!settings.wakeWordEnabled}
                        label="Wake word"
                        onChange={() => { sfx('switch_interface', 0.5, 2); set({ wakeWordEnabled: !settings.wakeWordEnabled }); }}
                      />
                    </Row>
                    {ownerMode && (
                      <Row
                        title="Wake phrase"
                        desc="Choose whether to wake the local voice core with Theia or Aletheia."
                      >
                        <Segmented<'Theia' | 'Aletheia'>
                          label="Wake word phrase"
                          options={[
                            { id: 'Theia', label: 'Theia' },
                            { id: 'Aletheia', label: 'Aletheia' },
                          ]}
                          value={settings.wakeWord === 'Aletheia' ? 'Aletheia' : 'Theia'}
                          onChange={(wakeWord) => { sfx('click_sfx', 0.4); set({ wakeWord }); }}
                        />
                      </Row>
                    )}
                    {settings.wakeWordEnabled && (
                      <div className="jv-row-stack">
                        <div className="flex items-baseline justify-between">
                          <span className="jv-row-title">Sensitivity</span>
                          <span className="text-[13px] tabular-nums text-[var(--jv-mist)]">
                            {Math.round((settings.wakeWordSensitivity ?? 0.5) * 100)}%
                          </span>
                        </div>
                        <input
                          type="range" min="0" max="1" step="0.05"
                          value={settings.wakeWordSensitivity ?? 0.5}
                          onChange={(e) => set({ wakeWordSensitivity: parseFloat(e.target.value) })}
                          className="jv-range mt-3"
                          aria-label="Wake word sensitivity"
                        />
                        <div className="mt-1 flex justify-between text-[11.5px] text-[var(--jv-faint)]">
                          <span>Fewer false starts</span>
                          <span>Hears you from further away</span>
                        </div>
                      </div>
                    )}
                  </Group>
                </Section>

                <Section title="Microphone">
                  <Group>
                    <MicrophonePicker
                      deviceId={settings.micDeviceId}
                      label={settings.micLabel}
                      onChange={(choice) => set(choice)}
                    />
                  </Group>
                </Section>

                <Section title="Speed">
                  <Group>
                    <Row
                      title={ownerMode ? 'Model tier (BYOK)' : 'Replies'}
                      desc={ownerMode
                        ? ((settings.mind ?? 'auto') === 'auto'
                            ? 'Auto · JEV: routes each turn across Qwen 4 35B, GLM 5.3 Flash, and Qwen 4 Max.'
                            : settings.mind === 'swift'
                              ? 'Swift · Qwen 4 35B A3B: fast, accurate conversational turns and tool dispatch.'
                              : settings.mind === 'value'
                                ? 'Value · GLM 5.3 Flash: low-cost analytical, review, and audit tier.'
                                : 'Deep · Qwen 4 Max: deeper philosophical, theological, and engineering synthesis.')
                        : ((settings.mind ?? 'reasoning') === 'swift'
                            ? 'Jarvis Swift: he starts answering sooner. Best for everyday requests; he can slip on ones with several steps.'
                            : 'Jarvis Reasoning: he thinks a request through before answering. Choose Jarvis Swift if he feels slow to reply.')}
                    >
                      {ownerMode ? (
                        <Segmented<'auto' | 'swift' | 'value' | 'reasoning'>
                          label="How Aletheia routes voice replies"
                          options={[
                            { id: 'auto', label: 'Auto (JEV)' },
                            { id: 'swift', label: 'Swift (Qwen 4 35B)' },
                            { id: 'value', label: 'Value (GLM 5.3 Flash)' },
                            { id: 'reasoning', label: 'Deep (Qwen 4 Max)' },
                          ]}
                          value={settings.mind ?? 'auto'}
                          onChange={(mind) => { sfx('click_sfx', 0.4); set({ mind }); }}
                        />
                      ) : (
                        <Segmented<'reasoning' | 'swift'>
                          label="How Jarvis answers out loud"
                          options={[{ id: 'reasoning', label: 'Jarvis Reasoning' }, { id: 'swift', label: 'Jarvis Swift' }]}
                          value={settings.mind === 'swift' ? 'swift' : 'reasoning'}
                          onChange={(mind) => { sfx('click_sfx', 0.4); set({ mind }); }}
                        />
                      )}
                    </Row>
                    <Row
                      title="Hearing"
                      desc={(settings.hearing ?? 'accurate') === 'fast'
                        ? 'Fast: your words are picked up sooner, and misheard a little more often.'
                        : 'Accurate: the most careful listening. Choose Fast if there is a long wait after you stop talking.'}
                    >
                      <Segmented<'accurate' | 'fast'>
                        label={ownerMode ? `How ${THEIA_NAME} hears you` : 'How Jarvis hears you'}
                        options={[{ id: 'accurate', label: 'Accurate' }, { id: 'fast', label: 'Fast' }]}
                        value={settings.hearing ?? 'accurate'}
                        onChange={(hearing) => { sfx('click_sfx', 0.4); set({ hearing }); }}
                      />
                    </Row>
                    <Row
                      title="When it applies"
                      desc={ownerMode
                        ? 'Voice & hearing changes apply from your next conversation after saving. Desktop Friday chats sync automatically to the THEIA server spine.'
                        : 'Both take effect from your next conversation, after you save. Typed messages are not affected.'}
                    />
                  </Group>
                </Section>

                <Section title="Conversation">
                  <Group>
                    <div className="jv-row-stack">
                      <label className="jv-row-title" htmlFor="jv-first-message">First thing {assistant} says</label>
                      <p className="jv-row-desc">Leave empty to use the default greeting.</p>
                      <input
                        id="jv-first-message"
                        type="text"
                        value={settings.firstMessage ?? settings.elevenLabsFirstMessage ?? ''}
                        onChange={(e) => set({ firstMessage: e.target.value, elevenLabsFirstMessage: undefined })}
                        placeholder={ownerMode ? THEIA_GREETING : 'Good evening, sir. All systems online.'}
                        className="jv-input mt-3"
                      />
                    </div>
                    <div className="jv-row-stack">
                      <label className="jv-row-title" htmlFor="jv-prompt">Personality and instructions</label>
                      <p className="jv-row-desc">Standing instructions {assistant} follows in every conversation.</p>
                      <textarea
                        id="jv-prompt"
                        value={settings.initialPrompt}
                        onChange={(e) => set({ initialPrompt: e.target.value })}
                        rows={5}
                        className="jv-input mt-3 font-mono text-[12.5px]"
                      />
                    </div>
                  </Group>
                </Section>

                <Section title={ownerMode ? 'Local Voice Memory Bucket' : 'Memory'}>
                  <Group>
                    <div className="jv-row-stack">
                      <label className="jv-row-title" htmlFor="jv-memory">Whose memories to use</label>
                      <p className="jv-row-desc">
                        {ownerMode
                          ? `${THEIA_NAME} already uses the ALETHEIORAMA Obsidian Vault & aletheia-server as the primary synced memory spine. Set a bucket name here only if sharing this PC with someone else.`
                          : `On a shared computer, give each person their own name here so Jarvis remembers them separately. Leave empty and everyone shares one memory.`}
                      </p>
                      <input
                        id="jv-memory"
                        type="text"
                        value={settings.memoryAccountId ?? ''}
                        onChange={(e) => set({ memoryAccountId: e.target.value })}
                        placeholder={ownerMode ? 'ezra' : 'kevin'}
                        className="jv-input mt-3"
                      />
                    </div>
                  </Group>
                </Section>

                <LocationSection />
              </>
            )}

            {/* Appearance */}
            {effectiveTab === 'ui' && (
              <>
                <AppearanceTheme settings={settings} set={set} />

                <Section title="Reactor visualizer">
                  <div className="grid grid-cols-2 gap-2 lg:grid-cols-3">
                    {VISUALIZERS.map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        aria-pressed={settings.visualizer === v.id}
                        onClick={() => { sfx('select', 0.5); set({ visualizer: v.id }); }}
                        className="jv-tile"
                      >
                        <span className="block text-[13.5px] text-[var(--jv-ink)]">{v.name}</span>
                        <span className="mt-1 block text-[12px] leading-snug text-[var(--jv-faint)]">{v.desc}</span>
                      </button>
                    ))}
                  </div>
                </Section>

                <div className="grid gap-7 md:grid-cols-2">
                  <Section title="Logo">
                    <div className="grid grid-cols-3 gap-2">
                      {LOGOS.map((l) => (
                        <button
                          key={l.id}
                          type="button"
                          aria-pressed={(settings.logo ?? 'logo') === l.id}
                          onClick={() => { sfx('select', 0.5); set({ logo: l.id }); }}
                          className="jv-tile flex flex-col items-center gap-2"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={l.src} alt="" className="h-16 w-16 object-contain" />
                          <span className="text-[12.5px] text-[var(--jv-mist)]">{l.name}</span>
                        </button>
                      ))}
                    </div>
                  </Section>

                  <Section title="Position on screen">
                    {/* A miniature screen: pick where the reactor sits. */}
                    <div
                      className="jv-chamfer relative mx-auto aspect-[16/10] w-full overflow-hidden"
                      style={{
                        background:
                          'linear-gradient(rgba(var(--accent-rgb),0.08) 1px, transparent 1px) 0 0 / 20px 20px, linear-gradient(90deg, rgba(var(--accent-rgb),0.08) 1px, transparent 1px) 0 0 / 20px 20px, rgba(0,0,0,0.4)',
                        boxShadow: 'inset 0 0 0 1px rgba(var(--accent-rgb),0.25), inset 0 2px 12px rgba(0,0,0,0.6)',
                      }}
                      role="group"
                      aria-label="Position on screen"
                    >
                      {POSITIONS.map((p) => {
                        const active = (settings.position ?? 'center') === p.id;
                        const place: Record<JarvisPosition, React.CSSProperties> = {
                          'top-left': { top: '12%', left: '10%' },
                          'top-right': { top: '12%', right: '10%' },
                          center: { top: '50%', left: '50%', transform: 'translate(-50%,-50%)' },
                          'bottom-left': { bottom: '12%', left: '10%' },
                          'bottom-right': { bottom: '12%', right: '10%' },
                        };
                        return (
                          <button
                            key={p.id}
                            type="button"
                            aria-pressed={active}
                            aria-label={p.label}
                            title={p.label}
                            onClick={() => { sfx('select', 0.5); set({ position: p.id }); }}
                            className="absolute grid h-9 w-9 place-items-center rounded-full transition-all"
                            style={{
                              ...place[p.id],
                              background: active ? 'transparent' : 'rgba(var(--accent-rgb),0.05)',
                              boxShadow: active ? 'none' : 'inset 0 0 0 1px rgba(var(--accent-rgb),0.3)',
                            }}
                          >
                            {active
                              ? <HudEmblem size={38} />
                              : <span className="h-1.5 w-1.5 rounded-full" style={{ background: 'rgba(var(--accent-rgb),0.5)' }} />}
                          </button>
                        );
                      })}
                    </div>
                  </Section>
                </div>

                <Section title="Screen">
                  <Group>
                    <Row title="Background grid">
                      <Segmented
                        label="Background grid"
                        options={GRID_OPTIONS}
                        value={settings.grid}
                        onChange={(id) => { sfx('click_sfx', 0.4); set({ grid: id }); }}
                      />
                    </Row>
                    <Row title="Bold visuals" desc="Makes everything a little bigger and bolder: larger text, thicker grid lines and side ticks, brighter glows and bigger particles. Good for big screens and viewing from across the room.">
                      <Toggle
                        on={!!settings.boldVisuals}
                        label="Bold visuals"
                        onChange={() => { sfx('click_sfx', 0.4); set({ boldVisuals: !settings.boldVisuals }); }}
                      />
                    </Row>
                    <Row title="Standby clock" desc="Dims to a full-screen clock after this long idle. Any input wakes it.">
                      <Segmented
                        label="Standby after"
                        options={[0, 2, 5, 10, 30].map((m) => ({ id: m, label: m === 0 ? 'Off' : `${m}m` }))}
                        value={settings.ambientAutoMinutes ?? 0}
                        onChange={(m) => { sfx('click_sfx', 0.4); set({ ambientAutoMinutes: m }); }}
                      />
                    </Row>
                    <Row title="Rear projection" desc="Mirrors the whole interface left to right, for projecting onto the back of a screen. Applies at once, on this device only. Ctrl+Alt+M also switches it.">
                      <Toggle
                        on={rearProjection}
                        label="Rear projection"
                        onChange={() => { sfx('click_sfx', 0.4); setRearProjection(!rearProjection); setRearProjectionOn(!rearProjection); }}
                      />
                    </Row>
                    <Row title="Play startup animation" desc={`The boot sequence when ${ownerMode ? THEIA_NAME : 'Jarvis'} opens. Takes effect next launch.`}>
                      <Toggle
                        on={!settings.disableIntroAnimation}
                        label="Play startup animation"
                        onChange={() => { sfx('click_sfx', 0.4); set({ disableIntroAnimation: !settings.disableIntroAnimation }); }}
                      />
                    </Row>
                    <Row title="Particle effects" desc={`${ownerMode ? THEIA_NAME : 'Jarvis'} builds widgets and charts with particles, and shows data flowing in from tools. Turn off on slower computers.`}>
                      <Toggle
                        on={!settings.disableParticles}
                        label="Particle effects"
                        onChange={() => { sfx('click_sfx', 0.4); set({ disableParticles: !settings.disableParticles }); }}
                      />
                    </Row>
                    <Row title="Home frame" desc={`The outline around the home screen. Its notches follow your widgets and show what ${ownerMode ? THEIA_NAME : 'Jarvis'} is doing.`}>
                      <Toggle
                        on={!settings.disableHudFrame}
                        label="Home frame"
                        onChange={() => { sfx('click_sfx', 0.4); set({ disableHudFrame: !settings.disableHudFrame }); }}
                      />
                    </Row>
                    <Row title="Welcome tour" desc="Watch the tour again and connect more apps.">
                      <button
                        type="button"
                        className="jv-btn sm"
                        onClick={() => {
                          sfx('select', 0.5);
                          onClose();
                          window.dispatchEvent(new Event('jarvis:show-onboarding'));
                        }}
                      >
                        Replay tour
                      </button>
                    </Row>
                  </Group>
                </Section>
              </>
            )}

            {/* Abilities */}
            {effectiveTab === 'abilities' && (
              <>
                <div className="relative">
                  <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.6" className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--jv-faint)]" aria-hidden>
                    <circle cx="7" cy="7" r="4.5" /><path d="M10.5 10.5 14 14" strokeLinecap="round" />
                  </svg>
                  <input
                    type="search"
                    value={abilityQuery}
                    onChange={(e) => setAbilityQuery(e.target.value)}
                    placeholder="Search abilities"
                    className="jv-input"
                    style={{ paddingLeft: 36 }}
                    aria-label="Search abilities"
                  />
                </div>

                <Section title={`Built in · ${FUNCTION_REGISTRY.length}`}>
                  {builtIn.length ? (
                    <Group>
                      {builtIn.map((fn) => {
                        const enabled = !settings.disabledFunctions.includes(fn.name);
                        return (
                          <Row key={fn.name} title={fn.label} desc={fn.description}>
                            <Toggle on={enabled} label={fn.label} onChange={() => toggleFunction(fn.name, enabled)} />
                          </Row>
                        );
                      })}
                    </Group>
                  ) : (
                    <p className="px-1 text-[13px] text-[var(--jv-faint)]">No built-in ability matches “{abilityQuery}”.</p>
                  )}
                </Section>

                {dynamicFunctions.length > 0 && (
                  <Section title="From your tools and skills files">
                    {external.length ? (
                      <Group>
                        {external.map((fn) => {
                          const enabled = !settings.disabledFunctions.includes(fn.name);
                          const isMcp = fn.description.includes('MCP');
                          return (
                            <Row
                              key={fn.name}
                              title={<span className="flex items-center gap-2">{fn.label}<span className="jv-pill">{isMcp ? 'MCP tool' : 'Custom skill'}</span></span>}
                              desc={<span className="line-clamp-2">{fn.description}</span>}
                            >
                              <Toggle on={enabled} label={fn.label} onChange={() => toggleFunction(fn.name, enabled)} />
                            </Row>
                          );
                        })}
                      </Group>
                    ) : (
                      <p className="px-1 text-[13px] text-[var(--jv-faint)]">Nothing here matches “{abilityQuery}”.</p>
                    )}
                  </Section>
                )}
              </>
            )}

            {effectiveTab === 'connect' && (
              <>
                <ConnectApps />
              </>
            )}

            {/* Approvals and the lock screen */}
            {effectiveTab === 'security' && (
              <>
                <ApprovalsSection />
                <Section>
                  <Group>
                    <Row
                      title="Lock screen"
                      desc={settings.lockPinHash
                        ? `${settings.lockPadStyle === 'orbit' ? 'Drag the floating numbers into the ring' : 'Type your PIN on the number pad'} to unlock. You can lock by voice ("lock it down"), but unlocking always needs the PIN.`
                        : 'Set a PIN below first.'}
                    >
                      <Toggle
                        on={!!settings.lockEnabled}
                        label="Lock screen"
                        onChange={() => {
                          if (!settings.lockPinHash && !settings.lockEnabled) {
                            sfx('error', 0.4);
                            setPinMessage({ ok: false, text: 'Set a PIN below before turning on the lock.' });
                            return;
                          }
                          sfx('switch_interface', 0.5, 2);
                          set({ lockEnabled: !settings.lockEnabled });
                        }}
                      />
                    </Row>
                    <Row title="Lock automatically" desc="After this long without input. Needs the lock screen on.">
                      <Segmented
                        label="Auto-lock after"
                        options={[0, 1, 5, 15, 30].map((m) => ({ id: m, label: m === 0 ? 'Never' : `${m}m` }))}
                        value={settings.lockAutoMinutes ?? 0}
                        onChange={(m) => { sfx('click_sfx', 0.4); set({ lockAutoMinutes: m }); }}
                      />
                    </Row>
                    <Row title="Unlock with" desc="A standard number pad, or numbers that float around a ring and are dragged in.">
                      <Segmented<LockPadStyle>
                        label="Unlock with"
                        options={[{ id: 'numpad', label: 'Number pad' }, { id: 'orbit', label: 'Floating numbers' }]}
                        value={settings.lockPadStyle === 'orbit' ? 'orbit' : 'numpad'}
                        onChange={(lockPadStyle) => { sfx('click_sfx', 0.4); set({ lockPadStyle }); }}
                      />
                    </Row>
                    <Row
                      title="Shuffle the keys"
                      desc={settings.lockPadStyle === 'orbit'
                        ? 'Number pad only. The floating numbers already change places every time.'
                        : 'The number pad keys change places every time, so the PIN cannot be read from where you tap.'}
                    >
                      <Toggle
                        on={settings.lockPadStyle !== 'orbit' && !!settings.lockPadShuffle}
                        label="Shuffle the number pad keys"
                        disabled={settings.lockPadStyle === 'orbit'}
                        onChange={() => { sfx('click_sfx', 0.4); set({ lockPadShuffle: !settings.lockPadShuffle }); }}
                      />
                    </Row>
                  </Group>
                </Section>

                <Section title={settings.lockPinHash ? 'Change PIN' : 'Set a PIN'}>
                  <Group>
                    <div className="jv-row-stack space-y-3">
                      {settings.lockPinHash && (
                        <input
                          type="password" inputMode="numeric" maxLength={PIN_MAX_LENGTH}
                          value={pinCurrent}
                          onChange={(e) => setPinCurrent(e.target.value.replace(/\D/g, ''))}
                          placeholder="Current PIN"
                          aria-label="Current PIN"
                          className="jv-input font-mono tracking-[0.5em]"
                        />
                      )}
                      <div className="grid grid-cols-2 gap-3">
                        <input
                          type="password" inputMode="numeric" maxLength={PIN_MAX_LENGTH}
                          value={pinNew}
                          onChange={(e) => setPinNew(e.target.value.replace(/\D/g, ''))}
                          placeholder="New PIN"
                          aria-label={`New PIN, ${PIN_MIN_LENGTH} to ${PIN_MAX_LENGTH} digits`}
                          className="jv-input font-mono tracking-[0.5em]"
                        />
                        <input
                          type="password" inputMode="numeric" maxLength={PIN_MAX_LENGTH}
                          value={pinConfirm}
                          onChange={(e) => setPinConfirm(e.target.value.replace(/\D/g, ''))}
                          placeholder="Repeat PIN"
                          aria-label="Repeat new PIN"
                          className="jv-input font-mono tracking-[0.5em]"
                        />
                      </div>
                      <div className="flex items-center gap-3">
                        <button type="button" onClick={applyPin} className="jv-btn sm">
                          {settings.lockPinHash ? 'Change PIN' : 'Set PIN'}
                        </button>
                        {pinMessage ? (
                          <p className="text-[12.5px]" style={{ color: pinMessage.ok ? 'var(--jv-ok)' : 'var(--jv-bad)' }}>{pinMessage.text}</p>
                        ) : (
                          <p className="text-[12.5px] text-[var(--jv-faint)]">{PIN_MIN_LENGTH} to {PIN_MAX_LENGTH} digits.</p>
                        )}
                      </div>
                    </div>
                  </Group>
                </Section>
              </>
            )}

            {/* Advanced */}
            {effectiveTab === 'system' && (
              <>
                <p className="text-[13px] leading-relaxed text-[var(--jv-mist)]">
                  {ownerMode ? THEIA_NAME : 'Jarvis'} finds your shell and Python on its own. Only fill these in if Terminal or Computer Use still fail
                  after a restart.
                </p>
                <Section title="Overrides">
                  <Group>
                    <div className="jv-row-stack">
                      <label className="jv-row-title" htmlFor="jv-shell">Shell</label>
                      <p className="jv-row-desc">Windows: cmd.exe or powershell.exe. macOS: /bin/zsh. Leave empty for the default.</p>
                      <input
                        id="jv-shell"
                        type="text"
                        value={settings.shellPathOverride ?? ''}
                        onChange={(e) => set({ shellPathOverride: e.target.value })}
                        placeholder="Automatic"
                        className="jv-input mt-3 font-mono text-[12.5px]"
                      />
                    </div>
                    <div className="jv-row-stack">
                      <label className="jv-row-title" htmlFor="jv-python">Python for Computer Use</label>
                      <p className="jv-row-desc">Runs computer_use.py with this interpreter instead of the bundled helper. Useful for debugging.</p>
                      <input
                        id="jv-python"
                        type="text"
                        value={settings.pythonPathOverride ?? ''}
                        onChange={(e) => set({ pythonPathOverride: e.target.value })}
                        placeholder="Automatic"
                        className="jv-input mt-3 font-mono text-[12.5px]"
                      />
                    </div>
                  </Group>
                </Section>

                <Section title="Diagnostics">
                  <Group>
                    <Row title="System report" desc="Checks shell, Python, permissions and audio. Share the result if you need support.">
                      <button type="button" onClick={() => void runDiagnostics()} disabled={diagLoading} className="jv-btn sm">
                        {diagLoading ? 'Running…' : 'Run'}
                      </button>
                    </Row>
                    {(diagError || diagOutput) && (
                      <div className="jv-row-stack">
                        {diagError && <p className="font-mono text-[12px]" style={{ color: 'var(--jv-bad)' }}>{diagError}</p>}
                        {diagOutput && (
                          <pre className="jv-scroll max-h-64 overflow-auto whitespace-pre rounded-xl p-3 font-mono text-[11px] leading-snug text-[var(--jv-mist)]" style={{ background: 'rgba(0,0,0,0.35)' }}>
                            {diagOutput}
                          </pre>
                        )}
                      </div>
                    )}
                  </Group>
                </Section>

                <Section title="Credits">
                  <Group>
                    <div className="jv-row-stack">
                      <p className="jv-row-desc">
                        {ownerMode ? `${THEIA_NAME}’s` : 'Jarvis’s'} voice uses Pocket TTS by Kyutai (CC BY 4.0), Whisper in SYSTRAN&apos;s
                        faster-whisper conversion (MIT), and Silero VAD (MIT). Full notices ship with the app in
                        voice/models/NOTICE.txt.
                      </p>
                    </div>
                  </Group>
                </Section>
              </>
            )}
          </div>

          {/* Footer — only where there is something to save locally */}
          {effectiveTab !== 'connect' && effectiveTab !== 'account' && effectiveTab !== 'core4' && (
            <footer
              className="flex items-center justify-end gap-3 px-8 py-4"
              style={{ boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.06)', background: 'rgba(0,0,0,0.12)' }}
            >
              {dirty && (
                <span className="mr-auto flex items-center gap-2 text-[12.5px] text-[var(--jv-mist)]">
                  <span className="jv-dot" style={{ background: 'var(--jv-warn)' }} />
                  Unsaved changes
                </span>
              )}
              <button type="button" onClick={() => { sfx('click', 0.5); onClose(); }} className="jv-btn quiet">
                Cancel
              </button>
              <button
                type="button"
                onClick={() => { sfx('select_confirm', 0.6); onSave(settings); }}
                className="jv-btn primary"
                disabled={!dirty}
              >
                Save changes
              </button>
            </footer>
          )}
        </div>
      </motion.div>
    </div>,
    document.body,
  );
}
