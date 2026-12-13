// A50: queue logic for sharing skill runs, kept free of fetch so it can be tested.
// One flush at a time; a sent batch is removed by identity, so runs queued (or
// trimmed) while the upload was in flight are never dropped or double-counted.

export type FlushResult = { sent: number; error?: string };

export function removeSent<T>(queue: T[], batch: readonly T[]): void {
  const sent = new Set<T>(batch);
  let write = 0;
  for (let read = 0; read < queue.length; read++) {
    if (!sent.has(queue[read])) queue[write++] = queue[read];
  }
  queue.length = write;
}

export function createFlusher<T>(opts: {
  queue: () => T[];
  enabled: () => boolean;
  send: (batch: T[]) => Promise<{ ok: boolean; error?: string }>;
  onSent?: (remaining: number) => void;
  batchSize?: number;
}): () => Promise<FlushResult> {
  let inFlight: Promise<FlushResult> | null = null;
  const size = opts.batchSize ?? 200;

  async function run(): Promise<FlushResult> {
    if (process.env.JARVIS_LOCAL_OWNER_MODE === 'true') return { sent: 0 };
    const queue = opts.queue();
    if (!opts.enabled() || !queue.length) return { sent: 0 };
    const batch = queue.slice(0, size);
    let result: { ok: boolean; error?: string };
    try {
      result = await opts.send(batch);
    } catch (e) {
      return { sent: 0, error: e instanceof Error ? e.message : String(e) };
    }
    if (!result.ok) return { sent: 0, error: result.error };
    // Re-read: the queue array may have been replaced while we were waiting.
    const current = opts.queue();
    removeSent(current, batch);
    opts.onSent?.(current.length);
    return { sent: batch.length };
  }

  return () => {
    if (inFlight) return inFlight;
    inFlight = run().finally(() => {
      inFlight = null;
    });
    return inFlight;
  };
}

// For timers: never rejects.
export function fireAndForget(flush: () => Promise<unknown>): void {
  void flush().catch(() => {});
}
