'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { sfx } from '../../lib/sfx';
import { announceModuleInstalled } from '../../lib/firstRun';

interface AppCard {
  slug: string;
  name: string;
  blurb: string;
  logo: string | null;
  connected: boolean;
  accountId: string | null;
  noAuth?: boolean;
}

interface Connection {
  id: string;
  slug: string;
  name: string;
  status: string;
}

interface Catalog {
  configured?: boolean;
  apps: AppCard[];
  connected: Connection[];
  error?: string;
}

interface Skill {
  id: string;
  name: string;
  description: string;
  kind: 'read' | 'write' | 'irreversible';
  enabled: boolean;
}

const MARKS: Record<string, string> = {
  gmail: 'M',
  googlecalendar: '31',
  googledrive: 'Dr',
  slack: '#',
  github: 'GH',
  notion: 'N',
};

function mark(app: AppCard): string {
  return MARKS[app.slug] ?? (app.name.trim().slice(0, 1).toUpperCase() || '?');
}

/** Tells a call that is already running about the change. */
async function tellLiveCall(): Promise<void> {
  try {
    const res = await fetch('/api/integrations/voice', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json() as { brief?: string };
    if (!data.brief?.trim()) return;
    window.dispatchEvent(new CustomEvent('jarvis:agent-context', {
      detail: { text: `The user just changed their connected apps in Settings. This replaces the earlier list:\n${data.brief.trim()}` },
    }));
  } catch {
    // The next call picks the change up at start.
  }
}

function explain(error?: string): string | null {
  if (!error) return null;
  if (/404|not turned on|unavailable/i.test(error)) {
    return 'App connections are not turned on for this Jarvis yet.';
  }
  return error;
}

export function ConnectApps() {
  const [query, setQuery] = useState('');
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openSlug, setOpenSlug] = useState<string | null>(null);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [skillsLoading, setSkillsLoading] = useState(false);
  /** Apps already connected at the last load; anything new plays the install popup. */
  const seenConnectedRef = useRef<Set<string> | null>(null);

  const load = useCallback(async (q: string) => {
    try {
      const res = await fetch(`/api/integrations?q=${encodeURIComponent(q)}`, { cache: 'no-store' });
      const data = await res.json() as Catalog;
      const nowConnected = new Set([
        ...(data.apps ?? []).filter((a) => a.connected).map((a) => a.slug),
        ...(data.connected ?? []).map((c) => c.slug),
      ]);
      if (seenConnectedRef.current) {
        for (const slug of nowConnected) {
          if (seenConnectedRef.current.has(slug)) continue;
          const app = data.apps?.find((a) => a.slug === slug) ?? data.connected?.find((c) => c.slug === slug);
          announceModuleInstalled({ slug, name: app?.name ?? slug, logo: (app as AppCard | undefined)?.logo ?? null });
        }
      }
      // A search narrows the list, so only add to what has been seen.
      seenConnectedRef.current = new Set([...(seenConnectedRef.current ?? []), ...nowConnected]);
      setCatalog({
        configured: data.configured,
        apps: data.apps ?? [],
        connected: data.connected ?? [],
        error: data.error,
      });
    } catch {
      setCatalog({ apps: [], connected: [], error: 'Could not load apps.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => { void load(query); }, query ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [query, load]);

  useEffect(() => {
    const stop = window.electron?.integrations?.onRefresh(() => { void tellLiveCall(); });
    return () => stop?.();
  }, []);

  useEffect(() => {
    const refresh = () => { void load(query); };
    window.addEventListener('focus', refresh);
    const stop = window.electron?.integrations?.onRefresh(refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      stop?.();
    };
  }, [load, query]);

  const connect = async (slug: string) => {
    sfx('click', 0.45);
    setBusy(slug);
    setNotice(null);
    try {
      const res = await fetch('/api/integrations/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toolkit: slug }),
      });
      const data = await res.json() as { redirectUrl?: string; connected?: boolean; error?: string };
      if (res.ok && data.connected) {
        await load(query);
        return;
      }
      if (!res.ok || !data.redirectUrl) {
        setNotice(data.error ?? 'Could not start the sign-in.');
        return;
      }
      window.open(data.redirectUrl, '_blank', 'noopener,noreferrer');
      setNotice('Finish signing in in the browser. This page updates when you come back.');
      window.setTimeout(() => { void load(query); }, 4000);
    } catch {
      setNotice('Could not open the sign-in page.');
    } finally {
      setBusy(null);
    }
  };

  const openApp = async (slug: string) => {
    sfx('select', 0.4);
    setOpenSlug(slug);
    setSkills([]);
    setSkillsError(null);
    setSkillsLoading(true);
    try {
      const res = await fetch(`/api/integrations/skills?toolkit=${encodeURIComponent(slug)}`, { cache: 'no-store' });
      const data = await res.json() as { skills?: Skill[]; error?: string };
      if (!res.ok) setSkillsError(data.error ?? 'Could not load skills.');
      else setSkills(data.skills ?? []);
    } catch {
      setSkillsError('Could not load skills.');
    } finally {
      setSkillsLoading(false);
    }
  };

  const toggleSkill = async (skill: Skill) => {
    if (!openSlug) return;
    const next = !skill.enabled;
    setSkills((current) => current.map((item) => item.id === skill.id ? { ...item, enabled: next } : item));
    try {
      const res = await fetch('/api/integrations/skills', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ toolkit: openSlug, skill: skill.id, enabled: next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { error?: string };
        setSkills((current) => current.map((item) => item.id === skill.id ? skill : item));
        setSkillsError(data.error ?? 'Could not save that switch.');
      } else {
        void tellLiveCall();
      }
    } catch {
      setSkills((current) => current.map((item) => item.id === skill.id ? skill : item));
      setSkillsError('Could not save that switch.');
    }
  };

  const disconnect = async (accountId: string) => {
    sfx('click', 0.35);
    setBusy(accountId);
    setNotice(null);
    try {
      const res = await fetch('/api/integrations/disconnect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ accountId }),
      });
      const data = await res.json().catch(() => ({})) as { error?: string };
      if (!res.ok) setNotice(data.error ?? 'Could not disconnect.');
      else {
        // Reconnecting later should play the install popup again.
        if (openSlug) seenConnectedRef.current?.delete(openSlug);
        setOpenSlug(null);
        void tellLiveCall();
      }
      await load(query);
    } catch {
      setNotice('Could not disconnect.');
    } finally {
      setBusy(null);
    }
  };

  const apps = catalog?.apps ?? [];
  const connected = catalog?.connected ?? [];
  const openAppCard = apps.find((app) => app.slug === openSlug) ?? connected.find((account) => account.slug === openSlug);
  const groups: { kind: Skill['kind']; title: string }[] = [
    { kind: 'read', title: 'Can look' },
    { kind: 'write', title: 'Can change' },
    { kind: 'irreversible', title: 'Can delete' },
  ];

  if (openSlug) {
    return (
      <div className="space-y-5">
        <button type="button" onClick={() => setOpenSlug(null)} className="text-xs font-semibold uppercase tracking-[0.2em] text-cyan-300/80">
          ← All apps
        </button>
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-cyan-300/70">Skills</p>
          <h3 className="mt-1 text-2xl font-semibold tracking-tight text-white">{openAppCard?.name ?? openSlug}</h3>
          <p className="mt-1 text-sm text-white/45">
            {openAppCard && 'noAuth' in openAppCard && openAppCard.noAuth
              ? 'Nothing is on until you turn a skill on. Jarvis cannot use this app until you do.'
              : 'Reading starts on. Sending, creating, and deleting stay off until you turn them on. Jarvis hears the change on the next call.'}
          </p>
        </div>
        {skillsError && <p className="rounded-xl border border-white/10 px-3 py-2 text-sm text-white/60">{skillsError}</p>}
        {skillsLoading ? (
          <div className="space-y-2">
            {Array.from({ length: 4 }).map((_, index) => <div key={index} className="h-14 animate-pulse rounded-2xl bg-white/[0.04]" />)}
          </div>
        ) : (
          groups.map((group) => {
            const rows = skills.filter((skill) => skill.kind === group.kind);
            if (rows.length === 0) return null;
            return (
              <section key={group.kind} className="space-y-2">
                <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-white/35">{group.title}</p>
                {rows.map((skill) => (
                  <button
                    key={skill.id}
                    type="button"
                    onClick={() => { void toggleSkill(skill); }}
                    className="flex w-full items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-3 py-3 text-left"
                  >
                    <span>
                      <span className="block text-sm font-semibold text-white">{skill.name}</span>
                      <span className="mt-0.5 block text-xs text-white/40">{skill.description}</span>
                    </span>
                    <span className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold ${skill.enabled ? 'bg-emerald-300 text-[#04140c]' : 'bg-white/10 text-white/50'}`}>
                      {skill.enabled ? 'On' : 'Off'}
                    </span>
                  </button>
                ))}
              </section>
            );
          })
        )}
        {connected.find((account) => account.slug === openSlug) && (
          <button
            type="button"
            disabled={busy === connected.find((account) => account.slug === openSlug)?.id}
            onClick={() => {
              const account = connected.find((item) => item.slug === openSlug);
              if (account) void disconnect(account.id);
            }}
            className="text-sm text-white/40 underline-offset-2 hover:text-white/70 hover:underline"
          >
            Disconnect
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.28em] text-cyan-300/70">Integrations</p>
        <h3 className="mt-1 text-2xl font-semibold tracking-tight text-white">Connect your apps</h3>
        <p className="mt-1 text-sm text-white/45">
          Sign in once in the browser. Jarvis can use the account from then on. Your computer stays out of the setup.
        </p>
      </div>

      <label className="block">
        <span className="sr-only">Search apps</span>
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search Gmail, Slack, Notion…"
          className="w-full rounded-2xl border border-white/10 bg-white/[0.04] px-4 py-3 text-sm text-white outline-none placeholder:text-white/25 focus:border-cyan-300/50"
        />
      </label>

      {notice && (
        <p className="rounded-xl border border-cyan-300/20 bg-cyan-300/10 px-3 py-2 text-sm text-cyan-100">{notice}</p>
      )}
      {explain(catalog?.error) && !loading && (
        <p className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-sm text-white/55">{explain(catalog?.error)}</p>
      )}

      {connected.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {connected.map((account) => (
            <button
              key={account.id}
              type="button"
              onClick={() => { void openApp(account.slug); }}
              className="inline-flex items-center gap-2 rounded-full border border-emerald-300/30 bg-emerald-300/10 px-3 py-1.5 text-xs text-emerald-100"
            >
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-300" />
              {account.name}
            </button>
          ))}
        </div>
      )}

      {loading && apps.length === 0 ? (
        <div className="grid grid-cols-2 gap-3">
          {Array.from({ length: 4 }).map((_, index) => (
            <div key={index} className="h-28 animate-pulse rounded-2xl bg-white/[0.04]" />
          ))}
        </div>
      ) : apps.length === 0 ? (
        <p className="py-8 text-center text-sm text-white/40">
          {catalog?.error ? 'Apps will show here once Connect is available.' : 'No apps match that.'}
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3">
          {apps.map((app) => (
            <article
              key={app.slug}
              className="flex flex-col rounded-2xl border border-white/10 bg-gradient-to-b from-white/[0.05] to-transparent p-3"
            >
              <div className="flex items-center gap-3">
                {app.logo ? (
                  // Remote toolkit marks come from Composio and are not in our image config.
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={app.logo} alt="" className="h-10 w-10 rounded-xl bg-white object-contain p-1" />
                ) : (
                  <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-cyan-300/15 text-sm font-semibold text-cyan-100">
                    {mark(app)}
                  </div>
                )}
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold text-white">{app.name}</p>
                  <p className="truncate text-xs text-white/40">{app.blurb}</p>
                </div>
              </div>
              <button
                type="button"
                disabled={busy === app.slug}
                onClick={() => { if (app.connected) void openApp(app.slug); else void connect(app.slug); }}
                className={`mt-3 rounded-xl py-2 text-xs font-semibold tracking-wide ${
                  app.connected
                    ? 'bg-emerald-300/15 text-emerald-200'
                    : 'bg-white text-[#071018] hover:bg-cyan-100'
                }`}
              >
                {busy === app.slug ? 'Opening…' : app.connected ? 'Skills' : 'Connect'}
              </button>
            </article>
          ))}
        </div>
      )}
    </div>
  );
}
