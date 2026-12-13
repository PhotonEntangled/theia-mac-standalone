#!/usr/bin/env tsx
/**
 * Aletheia Offline JSONL Cassette Trajectory Replay CLI.
 *
 * Usage:
 *   npm run replay:cassettes                      # REPLAY mode ($0 offline, side-effects blocked)
 *   tsx scripts/replay-cassettes.ts --mode=record # RECORD mode (export failures to /srv/aletheia/data/cassettes/)
 */

import {
  DEFAULT_CASSETTES_DIR,
  recordFailureCassettes,
  runReplaySuite,
} from '../server/lib/aletheia-replay.js';
import { THEIA_DEV_LOG_PATH } from '../server/lib/aletheia-harness.js';

function getArg(name: string): string | undefined {
  const prefix = `--${name}=`;
  const hit = process.argv.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
}

const mode = (getArg('mode') || 'replay').toLowerCase();
const logPath = getArg('log') || THEIA_DEV_LOG_PATH;
const cassettesDir = getArg('dir') || DEFAULT_CASSETTES_DIR;

if (mode === 'record') {
  const exported = recordFailureCassettes(logPath, cassettesDir);
  console.log(
    `[aletheia-replay] MODE=RECORD log=${logPath} outDir=${cassettesDir} exported=${exported.exportedCount}`,
  );
  for (const file of exported.files) {
    console.log(`  + ${file}`);
  }
  process.exit(0);
}

const summary = runReplaySuite({
  logPath,
  cassettesDir,
  includeDevLog: true,
});

console.log(
  `[aletheia-replay] MODE=REPLAY (offline $0) total=${summary.total} passed=${summary.passed} failed=${summary.failed} duration=${summary.durationMs}ms`,
);
for (const r of summary.results) {
  const icon = r.passed ? 'PASS' : 'FAIL';
  const checkSummary = r.checks.map((c) => `${c.name}=${c.passed ? 'ok' : 'ERR'}`).join(', ');
  console.log(`  [${icon}] ${r.id} (${r.category}) — ${checkSummary}`);
  if (!r.passed) {
    for (const err of r.errors) {
      console.error(`         ! ${err}`);
    }
  }
}

process.exit(summary.failed === 0 ? 0 : 1);
