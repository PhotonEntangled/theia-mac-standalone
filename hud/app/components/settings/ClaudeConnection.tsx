'use client';

import { useCallback, useEffect, useState } from 'react';
import { sfx } from '../../lib/sfx';

/**
 * Settings → Connect: whether Jarvis can reach the Claude Code on this
 * computer. There is nothing to sign in to here and no key to paste. Jarvis
 * uses the Claude Code the user already installed and signed in to, so this
 * only reports what it found and says what to do when something is missing.
 */

interface ClaudeView {
  installed: boolean;
  path?: string;
  version?: string;
  signedIn: boolean | null;
  authMethod?: string;
}

interface RunView { id: string; task: string; project?: string; folder: string; status: string; startedAt: string }

const METHOD: Record<string, string> = {
  'claude.ai': 'your Claude subscription',
  oauth_token: 'your Claude subscription',
  api_key: 'an API key',
  console: 'a Claude Console account',
};

export function ClaudeConnection() {
  const [claude, setClaude] = useState<ClaudeView | null>(null);
  const [runs, setRuns] = useState<RunView[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (fresh: boolean) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/claude${fresh ? '?fresh=1' : ''}`, { cache: 'no-store' });
      const data = (await res.json()) as { claude?: ClaudeView; runs?: RunView[] };
      setClaude(data.claude ?? null);
      setRuns(data.runs ?? []);
    } catch {
      setClaude(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { queueMicrotask(() => void load(false)); }, [load]);

  const [opening, setOpening] = useState(false);
  const signIn = async () => {
    const bin = claude?.path;
    if (!bin) return;
    setOpening(true);
    try {
      await fetch('/api/terminal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: `"${bin}"` }),
      });
    } catch { /* the card still says what to do by hand */ }
    setOpening(false);
  };

  const ready = !!claude?.installed && claude.signedIn !== false;
  const needsSignIn = !!claude?.installed && claude.signedIn === false;
  const state = loading && !claude ? 'Checking…' : !claude ? 'Could not check' : !claude.installed ? 'Not connected' : needsSignIn ? 'Not signed in' : 'Connected';
  const detail = !claude
    ? 'Jarvis could not look for Claude Code just now.'
    : !claude.installed
      ? 'Optional. Jarvis does coding work with his own agent. If you use Claude Code, install it and sign in once, and Jarvis will hand coding work to it by itself; there is nothing to paste in here.'
      : needsSignIn
        ? `Optional. Claude Code was found (${claude.path}) but it reports that it is not signed in, so Jarvis is using his own agent. Sign in opens it in a terminal; follow the sign-in there, then press Check again.`
        : `Claude Code${claude.version ? ` ${claude.version}` : ''} is on this computer${claude.authMethod ? `, signed in with ${METHOD[claude.authMethod] ?? claude.authMethod}` : ''}. Say "have Claude fix…" or "ask Claude to…" and Jarvis hands the work over. Its usage counts against your Claude account, not your Jarvis tokens.`;

  return (
    <div className="mb-6">
      <p className="jv-section-title">Claude</p>
      <div className="jv-group">
        <div className="jv-row">
          <div className="min-w-0 flex-1">
            <p className="jv-row-title flex items-center gap-2">
              <span
                aria-hidden
                className="inline-block h-2 w-2 rounded-full"
                style={{ background: ready ? 'rgb(110, 231, 183)' : claude ? 'rgb(251, 191, 36)' : 'rgba(255,255,255,0.3)', boxShadow: ready ? '0 0 8px rgb(110, 231, 183)' : 'none' }}
              />
              Development Agent · {state}
            </p>
            <p className="jv-row-desc">{detail}</p>
          </div>
          {needsSignIn && (
            <button type="button" className="jv-btn sm primary" disabled={opening} onClick={() => { sfx('select', 0.5); void signIn(); }}>
              Sign in
            </button>
          )}
          <button type="button" className="jv-btn sm" disabled={loading} onClick={() => { sfx('select', 0.5); void load(true); }}>
            {loading ? 'Checking' : 'Check again'}
          </button>
        </div>
        {runs.slice(0, 3).map((run) => (
          <div key={run.id} className="jv-row">
            <div className="min-w-0 flex-1">
              <p className="jv-row-title truncate">{run.task}</p>
              <p className="jv-row-desc truncate">
                {run.project ?? run.folder} · {run.status} · {new Date(run.startedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
              </p>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
