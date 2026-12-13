import { useCallback, useEffect, useState } from 'react';
import type { DecideBriefingPayload, StopBriefingRecord } from './types';

export function useBriefings(pollIntervalMs = 20_000) {
  const [briefings, setBriefings] = useState<StopBriefingRecord[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [decidingId, setDecidingId] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch('/api/aletheia/briefings');
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as {
        ok?: boolean;
        briefings?: StopBriefingRecord[];
        pendingCount?: number;
      };
      const list = Array.isArray(data.briefings) ? data.briefings : [];
      setBriefings(list);
      setPendingCount(
        typeof data.pendingCount === 'number'
          ? data.pendingCount
          : list.filter((b) => b.lifecycle === 'pending').length,
      );
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load briefings');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    if (pollIntervalMs <= 0) return;
    const timer = window.setInterval(() => {
      void refresh();
    }, pollIntervalMs);
    let es: EventSource | null = null;
    if (typeof EventSource !== 'undefined') {
      try {
        es = new EventSource('/api/events');
        es.addEventListener('aletheia.notification', (ev) => {
          try {
            const parsed = JSON.parse((ev as MessageEvent).data);
            const kind = parsed?.data?.kind ?? parsed?.kind;
            if (kind === 'briefing') void refresh();
          } catch { /* ignore */ }
        });
      } catch { /* ignore */ }
    }
    return () => {
      window.clearInterval(timer);
      if (es) es.close();
    };
  }, [refresh, pollIntervalMs]);

  const decideBriefing = useCallback(
    async (id: string, payload: DecideBriefingPayload) => {
      setDecidingId(id);
      setError(null);
      try {
        const res = await fetch(`/api/aletheia/briefings/${encodeURIComponent(id)}/decide`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        });
        const data = (await res.json()) as {
          ok?: boolean;
          error?: string;
          briefing?: StopBriefingRecord;
          pendingCount?: number;
        };
        if (!res.ok || !data.ok) {
          throw new Error(data.error || `Decision failed (HTTP ${res.status})`);
        }
        if (data.briefing) {
          setBriefings((prev) =>
            prev.map((b) => (b.id === id ? data.briefing! : b)),
          );
        }
        if (typeof data.pendingCount === 'number') {
          setPendingCount(data.pendingCount);
        } else {
          await refresh();
        }
        return data.briefing;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Decision failed';
        setError(msg);
        throw err;
      } finally {
        setDecidingId(null);
      }
    },
    [refresh],
  );

  return {
    briefings,
    pendingCount,
    loading,
    error,
    decidingId,
    refresh,
    decideBriefing,
  };
}
