import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { TheiaNavBar, type TheiaPrimaryView } from '@/components/TheiaNavBar';

const endpoint = '/api/project-modes/nz-tradies';
const scoped = { 'x-aletheia-mode': 'nz-tradies' };
const postHeaders = { ...scoped, 'content-type': 'application/json' };
const statuses = ['Queued', 'Running', 'Needs decision', 'Blocked', 'Verified'] as const;
type Status = typeof statuses[number];
type Attempt = { id: string; model: string; stageId: string; elapsedMs: number | null; outcome: string; usage: {
  cacheRead: number | null; cacheWrite: number | null; input: number | null; output: number | null; providerBilledUsd: number | null; estimatedUsd: number | null;
} };
type Card = { id: string; intakeId: string; status: Status; reason?: string; artifactDigest?: string; sourceRef: string;
  stopBriefing?: { summary: string }; totals?: { totalCents: number }; attempts: Attempt[]; receipts: { status: string; evidence: { check_ref: string; result: string }[]; could_not_verify: string[] }[] };
type Board = { cards: Card[]; budget: { dailyCapUsd: number; runCapUsd: number; todayReservedOrBilledUsd: number; accepted: number;
  completed: number; needsCorrection: number; cohortKnownUsd: number; cohortUnknownAttempts: number; costPerAcceptedUsd: number | null } };
type Evidence = { transcript: string; sourceRef: string; priceBook: { ref: string; centsPerM2: number; gstBasisPoints: number } };
const usd = (n: number | null) => n === null ? 'Unavailable' : `$${n.toFixed(5)}`;
const tokens = (n: number | null) => n === null ? 'Unavailable' : n.toLocaleString();
const panel = 'rounded-lg border border-[#cbd5e1]/20 p-3';
const field = 'rounded border border-[#cbd5e1]/30 bg-[#0b0c10] p-2 text-[#cbd5e1]';
const button = 'rounded border border-[#cbd5e1]/35 px-3 py-1.5 hover:border-[#cbd5e1] disabled:opacity-50';

export function ProjectModePicker({ value, onChange }: { value: 'operator' | 'nz-tradies'; onChange: (mode: 'operator' | 'nz-tradies') => void }) {
  return <select aria-label="Project mode" className={`max-w-[9rem] sm:max-w-none ${field} py-1 text-xs`} value={value}
    onChange={event => onChange(event.target.value === 'nz-tradies' ? 'nz-tradies' : 'operator')}>
    <option value="operator">Operator workspace</option>
    <option value="nz-tradies">NZ Tradies AI Ops</option>
  </select>;
}

export function TradiesProject({ modePicker }: { modePicker: ReactNode }) {
  const [view, setView] = useState<TheiaPrimaryView>('board');
  const [board, setBoard] = useState<Board>();
  const [auth, setAuth] = useState(false);
  const [error, setError] = useState('');
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<string>();
  const [source, setSource] = useState<Evidence>();
  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    async function readBoard() {
      if (inFlight) return;
      inFlight = true;
      try {
        const response = await fetch(`${endpoint}/board`, { headers: scoped, cache: 'no-store', signal: controller.signal });
        if (controller.signal.aborted) return;
        if (response.status === 401) { setStale(false); setAuth(true); setBoard(undefined); setSource(undefined); setSelected(undefined); return; }
        if (!response.ok) throw new Error('Board unavailable');
        const next = await response.json() as Board;
        if (controller.signal.aborted) return;
        setBoard(next); setAuth(false); setStale(false);
      } catch {
        if (!controller.signal.aborted) setStale(true);
      } finally { inFlight = false; }
    }
    void readBoard();
    const timer = window.setInterval(() => void readBoard(), 5000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [refresh]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    void fetch(`${endpoint}/evidence/${selected}`, { headers: scoped, cache: 'no-store', signal: controller.signal })
      .then(async r => { if (!r.ok) return; const evidence = await r.json() as Evidence; if (!controller.signal.aborted) setSource(evidence); })
      .catch(() => {});
    return () => controller.abort();
  }, [selected]);

  async function post(url: string, value: unknown) {
    setBusy(true); setError('');
    try {
      const response = await fetch(url, { method: 'POST', headers: postHeaders, body: JSON.stringify(value) });
      if (!response.ok) {
        const detail = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(detail?.error ?? 'Request failed');
      }
      setRefresh(n => n + 1);
    } catch (e) { setError(e instanceof Error ? e.message : 'Request failed'); }
    finally { setBusy(false); }
  }
  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const password = new FormData(form).get('password');
    form.reset();
    void post('/api/project-mode-login', { password });
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void post(`${endpoint}/intake`, { intakeId: data.get('intakeId'), transcript: data.get('transcript'), redacted: data.has('redacted') });
  }
  const budget = board?.budget;
  const inspected = board?.cards.find(card => card.id === selected);
  return <div className="fixed inset-0 flex flex-col bg-[#0b0c10] text-[#cbd5e1]">
    <TheiaNavBar activeView={view} onViewChange={setView} connectionState="connected" modePicker={modePicker} scoped />
    <main className="mx-auto w-full max-w-7xl flex-1 space-y-3 overflow-y-auto p-3 sm:p-5">
      <h1 className="text-lg font-semibold">NZ Tradies AI Ops</h1>
      {budget && <p className="text-sm" aria-live="polite">USD reserved or billed today {usd(budget.todayReservedOrBilledUsd)} / {usd(budget.dailyCapUsd)} · {budget.accepted} verified</p>}
      {stale && <p role="status" className="border-l-4 border-[#dc2626] pl-2">Stale data — could not refresh the board.</p>}
      {error && <p role="alert" className="border-l-4 border-[#dc2626] pl-2">{error}</p>}
      {auth && <form onSubmit={login} className={`${panel} flex max-w-md flex-col gap-2`}>
        <p>Operator sign-in is required for this mode.</p>
        <label htmlFor="project-password">Operator password or gateway token</label>
        <input id="project-password" className={field} name="password" type="password" autoComplete="current-password" required />
        <button className={button} disabled={busy}>Sign in</button>
      </form>}
      {!board && !auth && !stale && <p role="status">Loading project scope…</p>}
      {board && view === 'talk' && <p className={panel}>Freeform Talk and vault search are disabled in this mode. Use Board to submit a redacted pilot intake.</p>}
      {board && view === 'board' && <>
        <form onSubmit={submit} className={`${panel} grid max-w-2xl gap-2`}>
          <h2 className="font-semibold">New quote draft</h2>
          <p>Draft only · NZD · Synthetic pilot price book. Nothing is sent.</p>
          <label htmlFor="quote-intake-id">Stable intake ID</label>
          <input id="quote-intake-id" className={field} name="intakeId" required minLength={3} maxLength={64} pattern="[A-Za-z0-9][A-Za-z0-9_\-]{2,63}" />
          <label htmlFor="quote-transcript">Redacted transcript</label>
          <textarea id="quote-transcript" className={field} name="transcript" rows={3} maxLength={5000} required placeholder="PANEL: 1000 x 2000 mm, qty 2" />
          <label className="flex items-start gap-2"><input name="redacted" required type="checkbox" /> I removed private and identifying information.</label>
          <button className={`${button} justify-self-start`} disabled={busy || stale}>Create unsent draft</button>
        </form>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5" aria-label="Scoped quote board">
          {statuses.map(status => <section key={status} aria-label={status} className={panel}>
            <h2 className={`mb-2 font-semibold ${status === 'Blocked' ? 'border-l-4 border-[#dc2626] pl-2' : ''}`}>{status}</h2>
            {board.cards.filter(card => card.status === status).map(card => <article key={card.id} className={`${panel} mb-2 space-y-2 break-words`}>
              <h3>{card.intakeId}</h3>
              {card.totals && <p>NZD {(card.totals.totalCents / 100).toFixed(2)}</p>}
              {card.reason && <p className="text-sm">{card.reason}</p>}
              {card.artifactDigest && <a className="block underline" href={`${endpoint}/artifacts/${card.id}`}>Download draft PDF</a>}
              <button type="button" className={button} onClick={() => { if (selected !== card.id) { setSource(undefined); setSelected(card.id); } setView('harness'); }}>Inspect evidence</button>
              {card.status === 'Needs decision' && <button type="button" className={`${button} border-[#dc2626]`} disabled={busy || stale}
                onClick={() => void post(`${endpoint}/accept/${card.id}`, { digest: card.artifactDigest })}>Accept as usable · no send</button>}
            </article>)}
          </section>)}
        </div>
      </>}
      {budget && view === 'harness' && <section className={`${panel} space-y-3`} aria-label="Project inspector">
        <h2 className="font-semibold">Project inspector</h2>
        <p>Rules: draft-only, no tools, vault or workdir grants. Skills: pinned quote source check. Consolidations and leases: none in this mode.</p>
        <p>Budgets: {usd(budget.runCapUsd)} USD per run. Cohort: {budget.completed} drafts, {budget.needsCorrection} blocked, {budget.accepted} accepted.</p>
        <p>Cost per accepted draft: {usd(budget.costPerAcceptedUsd)} USD · known cohort cost {usd(budget.cohortKnownUsd)} · {budget.cohortUnknownAttempts} attempts with unknown cost.</p>
        {inspected && <>
          <h3 className="font-semibold">Evidence: {inspected.intakeId}</h3>
          {inspected.stopBriefing && <p><strong>Stop-Briefing:</strong> {inspected.stopBriefing.summary}</p>}
          <p className="break-all font-mono text-xs">{inspected.sourceRef}</p>
          {source ? <><pre className="whitespace-pre-wrap break-words">{source.transcript}</pre><p>Price book: {source.priceBook.ref}</p></> : <p>Primary evidence not loaded.</p>}
          {inspected.receipts.flatMap((receipt, i) => receipt.evidence.map(e => <p key={`${i}:${e.check_ref}`}>{e.check_ref}: {e.result}</p>))}
          {inspected.attempts.map(attempt => <div key={attempt.id} className={`${panel} break-words`}>
            <p>{attempt.stageId} · {attempt.outcome} · {attempt.model} · {attempt.elapsedMs ?? 'Unavailable'} ms</p>
            <p>Input {tokens(attempt.usage.input)} · output {tokens(attempt.usage.output)} · cache read {tokens(attempt.usage.cacheRead)} · cache write {tokens(attempt.usage.cacheWrite)}</p>
            <p>Billed {usd(attempt.usage.providerBilledUsd)} · estimated {usd(attempt.usage.estimatedUsd)}</p>
          </div>)}
        </>}
      </section>}
    </main>
  </div>;
}
