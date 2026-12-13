#!/usr/bin/env node
/**
 * Repeatable One-Command Pod Forensics Audit
 *
 * Inspects live Kanban tasks, pod plans, specialist roster health, team comms,
 * worktree git state (including accidental nested `.git` directories), tool audit
 * failures, and session transcripts (`Tool-Cap Partial Receipt`, `NO_DELIVERABLE`,
 * `SOUL_MD_PARITY`, `storm_breaker`).
 *
 * Usage:
 *   node scripts/pod-forensics.mjs
 *   node scripts/pod-forensics.mjs --docker aletheia-failover
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const dockerIdx = args.indexOf('--docker');
const dockerContainer = dockerIdx >= 0 ? args[dockerIdx + 1] : '';
const baseUrl = (process.env.ALETHEIA_BASE_URL || 'http://127.0.0.1:30190').replace(/\/$/, '');

async function fetchJson(endpoint) {
  const res = await fetch(`${baseUrl}${endpoint}`);
  if (!res.ok) throw new Error(`${endpoint} returned HTTP ${res.status}`);
  return res.json();
}

function readContainerInspection(container) {
  const script = `
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const worktreesDir = '/srv/aletheia/worktrees';
const worktrees = [];
if (fs.existsSync(worktreesDir)) {
  for (const name of fs.readdirSync(worktreesDir)) {
    const dir = path.join(worktreesDir, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const isGit = fs.existsSync(path.join(dir, '.git'));
    const log = isGit ? spawnSync('git', ['-C', dir, 'log', '-3', '--oneline'], { encoding: 'utf8' }).stdout.trim() : '';
    const dirty = isGit ? spawnSync('git', ['-C', dir, 'status', '--short'], { encoding: 'utf8' }).stdout.trim() : '';
    const nested = [];
    for (const sub of fs.readdirSync(dir)) {
      if (sub === '.git' || sub === 'node_modules') continue;
      const subDir = path.join(dir, sub);
      try {
        if (fs.statSync(subDir).isDirectory() && fs.existsSync(path.join(subDir, '.git'))) nested.push(sub);
      } catch {}
    }
    worktrees.push({ name, isGit, dirtyLines: dirty ? dirty.split('\\n').length : 0, nestedGit: nested, recentCommits: log ? log.split('\\n') : [] });
  }
}

const auditErrors = [];
const auditPath = '/srv/aletheia/logs/theia-tool-audit.jsonl';
if (fs.existsSync(auditPath)) {
  const lines = fs.readFileSync(auditPath, 'utf8').trim().split('\\n').filter(Boolean).slice(-60);
  for (const line of lines) {
    try {
      const ev = JSON.parse(line);
      if (ev.blocked || (typeof ev.exitCode === 'number' && ev.exitCode !== 0)) {
        auditErrors.push({ at: ev.timestamp, tool: ev.tool, exitCode: ev.exitCode, cmd: String(ev.command || '').slice(0, 120) });
      }
    } catch {}
  }
}

const sessionFlags = [];
const sessPath = '/srv/aletheia/stack/theia-nerve/data/sessions.json';
if (fs.existsSync(sessPath)) {
  const s = JSON.parse(fs.readFileSync(sessPath, 'utf8'));
  for (const [key, val] of Object.entries(s)) {
    const msgs = Array.isArray(val?.messages) ? val.messages : [];
    const hits = [];
    for (const m of msgs.slice(-20)) {
      const txt = String(m.content || '');
      if (/Tool-Cap Partial Receipt|NO_DELIVERABLE|SOUL_MD_PARITY|storm_breaker|tools reopen on the next message/i.test(txt)) {
        hits.push({ role: m.role, at: m.timestamp, snippet: txt.replace(/\\s+/g, ' ').slice(0, 160) });
      }
    }
    if (hits.length > 0) sessionFlags.push({ session: key, hits });
  }
}

console.log(JSON.stringify({ worktrees, auditErrors: auditErrors.slice(-15), sessionFlags }));
`;
  const run = spawnSync('docker', ['exec', '-i', '-u', 'theserver', container, 'node', '--input-type=module', '-'], {
    input: script,
    encoding: 'utf8',
  });
  if (run.status !== 0) {
    throw new Error(`Container inspection failed: ${run.stderr || run.stdout}`);
  }
  return JSON.parse(run.stdout.trim());
}

function readLocalContainerPaths() {
  const worktreesDir = process.env.ALETHEIA_WORKTREES_DIR || '/srv/aletheia/worktrees';
  if (!fs.existsSync(worktreesDir)) return null;
  const worktrees = [];
  for (const name of fs.readdirSync(worktreesDir)) {
    const dir = path.join(worktreesDir, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const isGit = fs.existsSync(path.join(dir, '.git'));
    const log = isGit ? spawnSync('git', ['-C', dir, 'log', '-3', '--oneline'], { encoding: 'utf8' }).stdout.trim() : '';
    const dirty = isGit ? spawnSync('git', ['-C', dir, 'status', '--short'], { encoding: 'utf8' }).stdout.trim() : '';
    worktrees.push({ name, isGit, dirtyLines: dirty ? dirty.split('\n').length : 0, nestedGit: [], recentCommits: log ? log.split('\n') : [] });
  }
  return { worktrees, auditErrors: [], sessionFlags: [] };
}

async function main() {
  const [tasksRes, plansRes, overview, commsRes] = await Promise.all([
    fetchJson('/api/kanban/tasks?limit=50'),
    fetchJson('/api/aletheia/pods/plans?limit=20'),
    fetchJson('/api/aletheia/harness/overview'),
    fetchJson('/api/aletheia/team/comms?limit=50'),
  ]);

  const tasks = Array.isArray(tasksRes.items) ? tasksRes.items : [];
  const plans = Array.isArray(plansRes.plans) ? plansRes.plans : [];
  const spec = overview.specialists || {};
  const comms = Array.isArray(commsRes.items) ? commsRes.items : [];

  console.log('# Aletheia Pod Forensics Report');
  console.log(`- Server: ${baseUrl}`);
  console.log(`- Specialists: ${spec.enabledCount ?? 0}/${spec.totalCount ?? 0} enabled (errors=${spec.errorCount ?? 0})`);
  console.log(`- Kanban Tasks: ${tasks.length} | Pod Plans: ${plans.length} | Recent Team Comms: ${comms.length}`);
  console.log('');

  const byPod = new Map();
  for (const t of tasks) {
    const k = t.podId || '(unscoped)';
    if (!byPod.has(k)) byPod.set(k, []);
    byPod.get(k).push(t);
  }

  if (byPod.size === 0) {
    console.log('## Active / Recent Pods\n- None (board clean).');
  } else {
    console.log('## Pods & Stage Breakdown');
    for (const [podId, podTasks] of byPod.entries()) {
      const plan = plans.find((p) => p.podId === podId);
      const gateText = plan?.gates ? `${plan.gates.checked}/${plan.gates.total} gates` : 'no plan.md';
      console.log(`### ${podId} (${gateText})`);
      for (const t of podTasks.sort((a, b) => (a.stageOrder ?? 0) - (b.stageOrder ?? 0))) {
        const err = t.run?.error ? ` | err=${String(t.run.error).replace(/\s+/g, ' ').slice(0, 120)}` : '';
        console.log(`- Stage ${t.stageOrder ?? '?'} \`${t.id}\`: status=\`${t.status}\` run=\`${t.run?.status ?? 'none'}\` model=\`${t.model ?? '?'}\`${err}`);
      }
    }
  }

  const hostData = dockerContainer ? readContainerInspection(dockerContainer) : readLocalContainerPaths();
  if (hostData) {
    console.log('\n## Worktrees');
    if (hostData.worktrees.length === 0) {
      console.log('- No worktrees present.');
    } else {
      for (const w of hostData.worktrees) {
        console.log(`- \`${w.name}\`: git=${w.isGit}, dirty=${w.dirtyLines}, nestedGit=${JSON.stringify(w.nestedGit)}, commits=${JSON.stringify(w.recentCommits)}`);
      }
    }
    console.log('\n## Tool Audit Failures / Blocks');
    if (hostData.auditErrors.length === 0) {
      console.log('- None recorded in recent tail.');
    } else {
      for (const a of hostData.auditErrors) {
        console.log(`- [${a.at}] \`${a.tool}\` exit=${a.exitCode}: \`${a.cmd}\``);
      }
    }
    console.log('\n## Session Fault Markers');
    if (hostData.sessionFlags.length === 0) {
      console.log('- No tool-cap or bail-out markers in recent sessions.');
    } else {
      for (const sf of hostData.sessionFlags) {
        console.log(`- Session \`${sf.session}\`:`);
        for (const h of sf.hits) console.log(`  - [${h.role}] ${h.snippet}`);
      }
    }
  }
}

main().catch((err) => {
  console.error('POD_FORENSICS_ERROR:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
