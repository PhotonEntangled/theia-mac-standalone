import type { HarnessCard, HarnessRuntime, HarnessServer } from './app/lib/server/coder/harnessPull';

const STARTED = Symbol.for('jarvis.harness.pull');

function harnessRules(card: HarnessCard): string {
  return [
    'You are executing a queued harness card on this desktop.',
    'Make only the requested change. The allowed changed paths are: ' + card.changedPaths.join(', ') + '.',
    'Do not edit the harness poller, preflight, aiProxy, coder sessions, or coder engine.',
    'Do not run git commit, git push, git switch, git stash, or git rebase. The harness runner tests and commits locally.',
    'Find the cause before changing code, make the smallest change, and report what you changed.',
  ].join(' ');
}

async function harnessRuntime(): Promise<HarnessRuntime> {
  const [{ agentProxy }, { preflightHarness }, { startSession, waitForSessionCompletion }] = await Promise.all([
    import('./app/lib/aiProxy'),
    import('./app/lib/server/coder/harnessPreflight'),
    import('./app/lib/server/coder/sessions'),
  ]);
  return {
    resolveServer: async (): Promise<HarnessServer> => {
      const proxy = await agentProxy('coder');
      if (!proxy) throw new Error('Aletheia proxy is unavailable; the harness poller cannot resolve its server base URL.');
      return { baseURL: proxy.baseURL, apiKey: proxy.apiKey };
    },
    preflight: preflightHarness,
    startCoder: async (card) => startSession({
      task: 'Harness card ' + card.id + ': ' + card.task,
      folder: card.checkout,
      project: 'harness',
      rules: harnessRules(card),
    }),
    waitForCoder: waitForSessionCompletion,
    reportStatus: async (server, cardId, body) => {
      const url = server.baseURL.replace(/\/+$/, '') + '/harness/cards/' + encodeURIComponent(cardId) + '/status';
      const response = await fetch(url, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + server.apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      if (!response.ok) throw new Error('Aletheia harness status endpoint returned ' + response.status + '.');
    },
  };
}

export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  if (process.env.JARVIS_HARNESS_PULL_DISABLED === 'true') return;
  const state = globalThis as unknown as Record<symbol, unknown>;
  if (state[STARTED]) return;
  const { startHarnessPullLoop } = await import('./app/lib/server/coder/harnessPull');
  state[STARTED] = startHarnessPullLoop(await harnessRuntime(), {
    log: (message) => console.warn('[harness-pull] ' + message),
  });
}
