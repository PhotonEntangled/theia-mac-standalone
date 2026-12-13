import { NextResponse } from 'next/server';
import os from 'os';
import fs from 'fs';
import { execFile } from 'child_process';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Live readings from this computer for the System Status widget.
 *
 * Everything comes from Node and the operating system, with no extra packages:
 *   CPU      busy share of all cores since the last reading (os.cpus deltas)
 *   memory   what is in use the way the OS's own monitor counts it: Activity
 *            Monitor's "Memory Used" on macOS (vm_stat), MemAvailable on
 *            Linux, free physical memory on Windows
 *   disk     the system drive (fs.statfs)
 *   uptime   since the computer started
 *   processes  a count from ps / tasklist, refreshed every 15 s (it is the slow one)
 *   temperature  only where the OS shares it without admin rights (Linux
 *            thermal zones); null elsewhere, and the widget leaves it out
 */

interface CpuSample { idle: number; total: number }

function sampleCpu(): CpuSample {
  let idle = 0, total = 0;
  for (const cpu of os.cpus()) {
    const t = cpu.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

let lastCpu: CpuSample | null = null;

async function cpuPercent(): Promise<number> {
  let before = lastCpu;
  if (!before) {
    // First reading: measure over a short window instead of since boot.
    before = sampleCpu();
    await new Promise((r) => setTimeout(r, 250));
  }
  const now = sampleCpu();
  lastCpu = now;
  const total = now.total - before.total;
  const idle = now.idle - before.idle;
  return total > 0 ? Math.max(0, Math.min(100, ((total - idle) / total) * 100)) : 0;
}

function run(cmd: string, args: string[], timeout = 3000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout) =>
      err ? reject(err) : resolve(stdout.toString()),
    );
  });
}

async function memoryUsed(): Promise<{ used: number; total: number }> {
  const total = os.totalmem();
  try {
    if (process.platform === 'darwin') {
      // Activity Monitor's "Memory Used" ≈ active + wired + compressed pages.
      const out = await run('/usr/bin/vm_stat', []);
      const pageSize = Number(out.match(/page size of (\d+) bytes/)?.[1] ?? 4096);
      const pages = (label: string) => Number(out.match(new RegExp(`${label}:\\s+(\\d+)`))?.[1] ?? 0);
      const used = (pages('Pages active') + pages('Pages wired down') + pages('Pages occupied by compressor')) * pageSize;
      if (used > 0) return { used: Math.min(used, total), total };
    } else if (process.platform === 'linux') {
      const info = fs.readFileSync('/proc/meminfo', 'utf8');
      const kb = (key: string) => Number(info.match(new RegExp(`^${key}:\\s+(\\d+)`, 'm'))?.[1] ?? NaN) * 1024;
      const available = kb('MemAvailable');
      if (Number.isFinite(available)) return { used: total - available, total };
    }
  } catch { /* fall back below */ }
  return { used: total - os.freemem(), total };
}

async function disk(): Promise<{ used: number; total: number } | null> {
  try {
    const root = process.platform === 'win32' ? `${process.env.SystemDrive || 'C:'}\\` : '/';
    const s = await fs.promises.statfs(root);
    const total = s.blocks * s.bsize;
    const free = s.bavail * s.bsize;
    return total > 0 ? { used: total - free, total } : null;
  } catch {
    return null;
  }
}

let processCache: { at: number; count: number | null } = { at: 0, count: null };

async function processCount(): Promise<number | null> {
  if (Date.now() - processCache.at < 15_000) return processCache.count;
  let count: number | null = null;
  try {
    if (process.platform === 'win32') {
      const out = await run('tasklist', ['/fo', 'csv', '/nh'], 5000);
      count = out.split(/\r?\n/).filter((l) => l.trim()).length;
    } else {
      const out = await run('ps', ['-A', '-o', 'pid='], 3000);
      count = out.split('\n').filter((l) => l.trim()).length;
    }
  } catch { /* leave null */ }
  processCache = { at: Date.now(), count };
  return count;
}

function temperatureC(): number | null {
  if (process.platform !== 'linux') return null;
  try {
    let max = -Infinity;
    for (const zone of fs.readdirSync('/sys/class/thermal')) {
      if (!zone.startsWith('thermal_zone')) continue;
      const milli = Number(fs.readFileSync(`/sys/class/thermal/${zone}/temp`, 'utf8'));
      if (Number.isFinite(milli) && milli > 0) max = Math.max(max, milli / 1000);
    }
    return Number.isFinite(max) ? Math.round(max) : null;
  } catch {
    return null;
  }
}

export async function GET() {
  const [cpu, memory, storage, processes] = await Promise.all([cpuPercent(), memoryUsed(), disk(), processCount()]);
  return NextResponse.json(
    {
      cpu: Math.round(cpu),
      cores: os.cpus().length,
      cpuModel: os.cpus()[0]?.model?.replace(/\s+/g, ' ').trim() ?? null,
      memory,
      disk: storage,
      uptimeSeconds: Math.round(os.uptime()),
      processes,
      temperatureC: temperatureC(),
      platform: process.platform,
    },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
