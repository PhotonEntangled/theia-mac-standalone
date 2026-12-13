import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { ProjectModePicker, TradiesProject } from './TradiesProject';

const endpoint = '/api/project-modes/nz-tradies';
const board = {
  cards: [{ id: 'draft-id', intakeId: 'Pilot example', status: 'Needs decision', artifactDigest: 'frozen-draft', sourceRef: 'sha256:intake', totals: { totalCents: 57500 },
    attempts: [{ id: 'attempt', stageId: 'quote-spec-extractor', outcome: 'pass', model: 'deepseek', elapsedMs: 200,
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: null, providerBilledUsd: 0.001, estimatedUsd: null } }],
    receipts: [{ status: 'pass', evidence: [{ check_ref: 'quote-schema@1', result: 'pass' }], could_not_verify: [] }] }],
  budget: { dailyCapUsd: 0.5, runCapUsd: 0.1, todayReservedOrBilledUsd: 0.002, accepted: 0, completed: 1, needsCorrection: 0,
    cohortKnownUsd: 0.002, cohortUnknownAttempts: 0, costPerAcceptedUsd: null },
};
function shell() {
  function Harness() {
    const [mode, setMode] = useState<'operator' | 'nz-tradies'>('operator');
    const picker = <ProjectModePicker value={mode} onChange={setMode} />;
    return mode === 'operator' ? <div>{picker}<p>Legacy board only</p></div> : <TradiesProject modePicker={picker} />;
  }
  return render(<Harness />);
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('separates scopes on mode and tab switches and reports measured zero distinctly from missing cache data', async () => {
  const fetcher = vi.fn(async (url: string) => Response.json(url.includes('/evidence/')
    ? { transcript: 'Redacted evidence', sourceRef: 'sha256:intake', priceBook: { ref: 'synthetic-book' } } : board));
  vi.stubGlobal('fetch', fetcher);
  shell();
  fireEvent.change(screen.getByLabelText('Project mode'), { target: { value: 'nz-tradies' } });
  expect(await screen.findByText('Pilot example')).toBeInTheDocument();
  expect(screen.queryByText('Legacy board only')).not.toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Needs decision' })).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Inspect evidence' }));
  expect(await screen.findByText('Redacted evidence')).toBeInTheDocument();
  expect(screen.getByText(/cache read 0 · cache write Unavailable/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Talk' }));
  expect(screen.queryByText('Redacted evidence')).not.toBeInTheDocument();
  expect(screen.getByText(/vault search are disabled/)).toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Project mode'), { target: { value: 'operator' } });
  expect(screen.getByText('Legacy board only')).toBeInTheDocument();
  expect(screen.queryByText('Pilot example')).not.toBeInTheDocument();
  expect(fetcher.mock.calls.every(([url]) => url.startsWith(endpoint))).toBe(true);
});

it('clears stale private data on an authorization failure after internal acceptance', async () => {
  const calls = vi.fn().mockResolvedValueOnce(Response.json(board))
    .mockResolvedValueOnce(Response.json({ status: 'Verified', sent: false }))
    .mockResolvedValueOnce(new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', calls);
  render(<TradiesProject modePicker={null} />);
  fireEvent.click(await screen.findByRole('button', { name: /accept as usable/i }));
  await waitFor(() => expect(calls).toHaveBeenCalledWith(`${endpoint}/accept/draft-id`, expect.objectContaining({ body: '{"digest":"frozen-draft"}' })));
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  expect(screen.queryByText('Pilot example')).not.toBeInTheDocument();
});
