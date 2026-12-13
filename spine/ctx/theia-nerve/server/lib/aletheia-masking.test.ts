import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  computeStaticToolPrefixHash,
  formatSavedBytes,
  maskOldToolObservations,
  restoreMaskedObservation,
  searchMaskedObservations,
  stabilizeToolDefinitions,
  syncMaskedObservationsIndex,
} from './aletheia-masking.js';
import type { OpenRouterToolDefinition } from './aletheia-tools.js';

const tmpDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-masking-test-'));
  tmpDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('aletheia-masking: observation masking + restorable pointers', () => {
  it('masks older bulky tool outputs to disk while keeping recent 3 tool turns and assistant intents intact', () => {
    const archiveDir = makeTempDir();
    const oldPayload = `OLD_FETCH_PAYLOAD::${'X'.repeat(1200)}`;
    const smallOldPayload = 'small output under 600 chars';
    const recent1 = `RECENT_1::${'R'.repeat(900)}`;
    const recent2 = `RECENT_2::${'S'.repeat(900)}`;
    const recent3 = `RECENT_3::${'T'.repeat(900)}`;

    const messages: Array<Record<string, unknown>> = [
      { role: 'system', content: 'You are Theia.' },
      { role: 'user', content: 'Audit the server logs.' },
      {
        role: 'assistant',
        content: 'Let me fetch the remote spec first.',
        tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'fetch_url', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'tc1', content: oldPayload },
      {
        role: 'assistant',
        content: 'Checking a tiny command.',
        tool_calls: [{ id: 'tc2', type: 'function', function: { name: 'run_server_cmd', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'tc2', content: smallOldPayload },
      {
        role: 'assistant',
        content: 'Recent turn 1.',
        tool_calls: [{ id: 'tc3', type: 'function', function: { name: 'web_search', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'tc3', content: recent1 },
      {
        role: 'assistant',
        content: 'Recent turn 2.',
        tool_calls: [{ id: 'tc4', type: 'function', function: { name: 'ask_jev_file', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'tc4', content: recent2 },
      {
        role: 'assistant',
        content: 'Recent turn 3.',
        tool_calls: [{ id: 'tc5', type: 'function', function: { name: 'ask_jev_file', arguments: '{}' } }],
      },
      { role: 'tool', tool_call_id: 'tc5', content: recent3 },
    ];

    const res = maskOldToolObservations(messages, {
      keepRecentToolTurns: 3,
      maxOutputChars: 600,
      archiveDir,
    });

    expect(res.maskedObservationsCount).toBe(1);
    expect(res.maskedBytesSaved).toBeGreaterThan(1000);
    expect(res.entries).toHaveLength(1);

    // Assistant reasoning & tool_calls preserved verbatim
    expect(res.messages[2]).toEqual(messages[2]);

    // Old bulky tool output replaced with compact restorable pointer
    const pointer = String(res.messages[3].content);
    expect(pointer).toMatch(/^\[masked_observation id=[a-f0-9]{12} bytes=\d+ tool=fetch_url path=.+\]$/);

    // Small old tool output & 3 recent tool outputs kept intact
    expect(res.messages[5].content).toBe(smallOldPayload);
    expect(res.messages[7].content).toBe(recent1);
    expect(res.messages[9].content).toBe(recent2);
    expect(res.messages[11].content).toBe(recent3);

    // Restorable from pointer string or archive ID
    expect(restoreMaskedObservation(pointer, archiveDir)).toBe(oldPayload);
    expect(restoreMaskedObservation(res.entries[0].id, archiveDir)).toBe(oldPayload);

    // Re-running masking is idempotent (does not double-mask pointers)
    const secondPass = maskOldToolObservations(res.messages, {
      keepRecentToolTurns: 3,
      maxOutputChars: 600,
      archiveDir,
    });
    expect(secondPass.maskedObservationsCount).toBe(0);
    expect(secondPass.maskedBytesSaved).toBe(0);
  });

  it('keeps same-turn exempt vault reads unmasked across 5+ tool rounds while masking prior turns', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aletheia-masking-turn-'));
    tmpDirs.push(dir);
    const priorPayload = 'Prior turn bulky web fetch. '.repeat(60);
    const vaultPayload1 = 'Paper 1 Palamas ontology content. '.repeat(60);
    const vaultPayload2 = 'Paper 4 essence-energies content. '.repeat(60);
    const messages: Array<Record<string, unknown>> = [
      { role: 'user', content: 'Old turn' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'old-1', type: 'function', function: { name: 'fetch_url', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'old-1', content: priorPayload },
      { role: 'assistant', content: 'Old answer' },
      { role: 'user', content: 'Current turn' },
    ];
    const currentTurnStartIndex = messages.length;
    messages.push(
      { role: 'assistant', content: null, tool_calls: [{ id: 'v1', type: 'function', function: { name: 'read_vault_note', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'v1', content: vaultPayload1 },
      { role: 'assistant', content: null, tool_calls: [{ id: 'v2', type: 'function', function: { name: 'search_vault', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'v2', content: vaultPayload2 },
      { role: 'assistant', content: null, tool_calls: [{ id: 't3', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 't3', content: 'web 3 '.repeat(140) },
      { role: 'assistant', content: null, tool_calls: [{ id: 't4', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 't4', content: 'web 4 '.repeat(140) },
      { role: 'assistant', content: null, tool_calls: [{ id: 't5', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 't5', content: 'web 5 '.repeat(140) },
    );
    const res = maskOldToolObservations(messages, {
      keepRecentToolTurns: 3,
      maxOutputChars: 600,
      archiveDir: dir,
      protectFromIndex: currentTurnStartIndex,
      exemptTools: ['read_vault_note', 'search_vault'],
    });
    expect(res.maskedObservationsCount).toBe(1);
    expect(String(res.messages[2].content)).toMatch(/^\[masked_observation /);
    expect(res.messages[6].content).toBe(vaultPayload1);
    expect(res.messages[8].content).toBe(vaultPayload2);
  });

  it('produces a deterministic static tool prefix regardless of input order', () => {
    const toolA: OpenRouterToolDefinition = {
      type: 'function',
      function: {
        name: 'ask_jev_file',
        description: 'Screen a file',
        parameters: {
          type: 'object',
          properties: {
            question: { type: 'string' },
            path: { type: 'string' },
          },
          required: ['path', 'question'],
        },
      },
    };
    const toolB: OpenRouterToolDefinition = {
      type: 'function',
      function: {
        name: 'web_search',
        description: 'Search web',
        parameters: {
          type: 'object',
          properties: {
            query: { type: 'string' },
          },
          required: ['query'],
        },
      },
    };

    const stabilized1 = stabilizeToolDefinitions([toolB, toolA]);
    const stabilized2 = stabilizeToolDefinitions([toolA, toolB]);

    expect(stabilized1.map((t) => t.function.name)).toEqual(['ask_jev_file', 'web_search']);
    expect(JSON.stringify(stabilized1)).toBe(JSON.stringify(stabilized2));
    expect(computeStaticToolPrefixHash([toolB, toolA])).toBe(
      computeStaticToolPrefixHash([toolA, toolB]),
    );
    expect(formatSavedBytes(2048)).toBe('2.0 KB');
  });

  it('indexes masked observations in SQLite FTS5 and retrieves BM25 ctx_search snippets safely', () => {
    const archiveDir = makeTempDir();
    const logPayload = `GET /api/aletheia/status HTTP/1.1 200 OK\nTYPE_SAFE_JEV_ACTIVE\n${'filler log line\n'.repeat(60)}`;
    const messages: Array<Record<string, unknown>> = [
      { role: 'user', content: 'Check logs' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'run_server_cmd', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'tc1', content: logPayload },
      { role: 'assistant', content: null, tool_calls: [{ id: 'tc2', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'tc2', content: `Unrelated web text ${'Z'.repeat(800)}` },
      { role: 'assistant', content: null, tool_calls: [{ id: 'tc3', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'tc3', content: `Recent turn 2 ${'Z'.repeat(800)}` },
      { role: 'assistant', content: null, tool_calls: [{ id: 'tc4', type: 'function', function: { name: 'web_search', arguments: '{}' } }] },
      { role: 'tool', tool_call_id: 'tc4', content: `Recent turn 3 ${'Z'.repeat(800)}` },
    ];

    const masked = maskOldToolObservations(messages, { keepRecentToolTurns: 2, maxOutputChars: 600, archiveDir });
    expect(masked.maskedObservationsCount).toBe(2);
    expect(fs.existsSync(path.join(archiveDir, 'index.sqlite'))).toBe(true);

    // Pre-existing legacy .txt file should also be auto-indexed on sync/search
    fs.writeFileSync(
      path.join(archiveDir, 'deadbeef1234-fetch_url.txt'),
      'Legacy archived documentation mentioning Parakeet-TDT and Kokoro-82M voices.',
      'utf8',
    );
    const synced = syncMaskedObservationsIndex(archiveDir);
    expect(synced).toBe(1);

    // Punctuation-heavy query should sanitize cleanly without SQLite FTS5 syntax error
    const hit1 = searchMaskedObservations('GET /api/aletheia/status TYPE_SAFE_JEV_ACTIVE', {
      archiveDir,
      tool: 'run_server_cmd',
    });
    expect(hit1.totalHits).toBe(1);
    expect(hit1.results[0]?.snippet).toContain('TYPE_SAFE_JEV_ACTIVE');

    const hit2 = searchMaskedObservations('Kokoro', { archiveDir, tool: 'fetch_url' });
    expect(hit2.totalHits).toBe(1);
    expect(hit2.results[0]?.id).toBe('deadbeef1234');
  });
});
