'use client';

import { useEffect, useState } from 'react';
import { Progress, Stat } from '../kit';
import { windowShown } from '../../../lib/windowActivity';

/** Real readings from this computer, from /api/system-stats every two seconds. */

interface Usage { used: number; total: number }
interface Stats {
  cpu: number;
  cores: number;
  memory: Usage;
  disk: Usage | null;
  uptimeSeconds: number;
  processes: number | null;
  temperatureC: number | null;
}

const POLL_MS = 2000;

const pct = (u: Usage | null) => (u && u.total > 0 ? (u.used / u.total) * 100 : 0);
const gb = (bytes: number) => (bytes / 1024 ** 3).toFixed(bytes >= 100 * 1024 ** 3 ? 0 : 1);

function uptime(seconds: number): string {
  const d = Math.floor(seconds / 86_400);
  const h = Math.floor((seconds % 86_400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
}

export function SystemStatusWidget() {
  const [stats, setStats] = useState<Stats | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    let timer = 0;
    const tick = async () => {
      try {
        const res = await fetch('/api/system-stats', { cache: 'no-store' });
        if (!res.ok) throw new Error(String(res.status));
        const data = (await res.json()) as Stats;
        if (alive) { setStats(data); setFailed(false); }
      } catch {
        if (alive) setFailed(true);
      }
      // Only poll while the window is visible; catch up as soon as it is.
      if (alive) timer = window.setTimeout(tick, windowShown() ? POLL_MS : POLL_MS * 5);
    };
    void tick();
    return () => { alive = false; window.clearTimeout(timer); };
  }, []);

  if (!stats) {
    return (
      <div className="flex h-full items-center justify-center">
        {failed
          ? <p className="hud-label">System readings unavailable</p>
          : <div className="h-5 w-5 animate-spin rounded-full border border-cyan-400/40 border-t-cyan-400" />}
      </div>
    );
  }

  return (
    <div className="space-y-3.5">
      <Progress label={`CPU load · ${stats.cores} cores`} value={stats.cpu} />
      <Progress label={`Memory · ${gb(stats.memory.used)} / ${gb(stats.memory.total)} GB`} value={pct(stats.memory)} />
      {stats.disk && <Progress label={`Disk · ${gb(stats.disk.total - stats.disk.used)} GB free`} value={pct(stats.disk)} />}
      <div className="flex gap-6 pt-1">
        <Stat label="Uptime" value={uptime(stats.uptimeSeconds)} size="sm" />
        {stats.processes !== null && <Stat label="Processes" value={stats.processes} size="sm" />}
        {stats.temperatureC !== null && <Stat label="Temp" value={stats.temperatureC} unit="°C" size="sm" />}
      </div>
    </div>
  );
}
