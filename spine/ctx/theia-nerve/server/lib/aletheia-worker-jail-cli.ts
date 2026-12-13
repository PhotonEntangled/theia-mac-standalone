/**
 * CLI entry for the worker jail. durable-pi `exec` spawns this after the server build:
 *   node server-dist/lib/aletheia-worker-jail-cli.js --cwd DIR --timeout-ms N
 * The command is the remaining arguments joined, or stdin when no command args are present.
 */
import { pathToFileURL } from 'node:url';
import { runWorkerJailCommand } from './aletheia-worker-jail.js';

function isDirectRun(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return import.meta.url === pathToFileURL(entry).href;
  } catch {
    return false;
  }
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  let cwd = '';
  let timeoutMs = 180_000;
  const commandParts: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--cwd') {
      cwd = argv[i + 1] ?? '';
      i += 1;
      continue;
    }
    if (token === '--timeout-ms') {
      timeoutMs = Number(argv[i + 1] ?? '180000');
      i += 1;
      continue;
    }
    if (token === '--') {
      commandParts.push(...argv.slice(i + 1));
      break;
    }
    commandParts.push(token ?? '');
  }
  const command = commandParts.length > 0 ? commandParts.join(' ') : await readStdin();
  const result = await runWorkerJailCommand({
    command,
    cwd,
    timeoutMs: Number.isFinite(timeoutMs) ? timeoutMs : 180_000,
  });
  process.stdout.write(JSON.stringify(result));
  process.exit(result.ok ? 0 : 1);
}

if (isDirectRun()) {
  main().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    process.stdout.write(JSON.stringify({ ok: false, exitCode: null, timedOut: false, cwd: '', output: '', error: message }));
    process.exit(1);
  });
}
