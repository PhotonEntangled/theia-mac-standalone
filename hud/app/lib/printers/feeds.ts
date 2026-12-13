/**
 * One connection to a camera, shared by everyone watching it.
 *
 * Printer cameras take very few viewers at once (often one), and the same
 * printer can be open on the page and in a widget at the same time. So each
 * camera is opened once and its frames are handed to every viewer. The
 * connection closes a few seconds after the last viewer leaves.
 */

export interface FeedSource<T> {
  /** Starts the camera. Call `emit` per frame and `end` once when it stops for good. Returns how to stop it. */
  (emit: (item: T, sticky?: boolean) => void, end: (reason?: string) => void): () => void;
}

interface Feed<T> {
  viewers: Set<{ onItem: (item: T) => void; onEnd: (reason?: string) => void }>;
  /** Items every new viewer needs first (a video stream's settings). */
  sticky: T[];
  stop: () => void;
  linger: ReturnType<typeof setTimeout> | null;
  /** Why it stopped, once it has. */
  ended: { reason?: string } | null;
}

const g = globalThis as typeof globalThis & { _jarvisFeeds?: Map<string, Feed<unknown>> };
const feeds = (g._jarvisFeeds ??= new Map());

const LINGER_MS = 5000;

export function watchFeed<T>(
  key: string,
  source: FeedSource<T>,
  onItem: (item: T) => void,
  onEnd: (reason?: string) => void,
): () => void {
  let feed = feeds.get(key) as Feed<T> | undefined;
  if (!feed) {
    const created: Feed<T> = { viewers: new Set(), sticky: [], stop: () => {}, linger: null, ended: null };
    feeds.set(key, created as Feed<unknown>);
    feed = created;
    let ended = false;
    const end = (reason?: string) => {
      if (ended) return;
      ended = true;
      created.ended = { reason };
      if (feeds.get(key) === (created as Feed<unknown>)) feeds.delete(key);
      if (created.linger) clearTimeout(created.linger);
      for (const viewer of [...created.viewers]) viewer.onEnd(reason);
      created.viewers.clear();
    };
    try {
      created.stop = source(
        (item, sticky) => {
          if (ended) return;
          if (sticky) created.sticky = [item];
          for (const viewer of created.viewers) viewer.onItem(item);
        },
        end,
      );
    } catch (err) {
      end(err instanceof Error ? err.message : String(err));
    }
  }

  const live = feed;
  if (live.ended) {
    onEnd(live.ended.reason);
    return () => {};
  }
  if (live.linger) { clearTimeout(live.linger); live.linger = null; }
  const viewer = { onItem, onEnd };
  for (const item of live.sticky) onItem(item);
  live.viewers.add(viewer);

  return () => {
    if (!live.viewers.delete(viewer) || live.viewers.size) return;
    live.linger = setTimeout(() => {
      if (live.viewers.size) return;
      if (feeds.get(key) === (live as Feed<unknown>)) feeds.delete(key);
      try { live.stop(); } catch { /* already stopped */ }
    }, LINGER_MS);
  };
}

/** Cuts a byte stream into JPEG pictures by their start and end markers. */
export function jpegSplitter(onJpeg: (jpeg: Buffer) => void): (chunk: Buffer) => void {
  let pending: Buffer = Buffer.alloc(0);
  const SOI = Buffer.from([0xff, 0xd8, 0xff]);
  const EOI = Buffer.from([0xff, 0xd9]);
  return (chunk) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    for (;;) {
      const start = pending.indexOf(SOI);
      if (start < 0) {
        // Keep the last two bytes: a marker may be split across chunks.
        if (pending.length > 2) pending = pending.subarray(pending.length - 2);
        return;
      }
      const end = pending.indexOf(EOI, start + 3);
      if (end < 0) {
        if (start > 0) pending = pending.subarray(start);
        // A picture this large is not a picture; start again.
        if (pending.length > 12 * 1024 * 1024) pending = Buffer.alloc(0);
        return;
      }
      onJpeg(pending.subarray(start, end + 2));
      pending = pending.subarray(end + 2);
    }
  };
}

/** An MJPEG stream served over HTTP (Elegoo, Klipper webcams, older Creality). */
export function httpMjpegSource(url: string): FeedSource<Buffer> {
  return (emit, end) => {
    const abort = new AbortController();
    void (async () => {
      try {
        const res = await fetch(url, { signal: abort.signal, cache: 'no-store' });
        if (!res.ok || !res.body) throw new Error(`The camera answered HTTP ${res.status}.`);
        const split = jpegSplitter((jpeg) => emit(Buffer.from(jpeg)));
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          split(Buffer.from(value));
        }
        end('The camera stopped sending.');
      } catch (err) {
        if (!abort.signal.aborted) end(err instanceof Error ? err.message : String(err));
      }
    })();
    return () => abort.abort();
  };
}

export const MJPEG_BOUNDARY = 'jarvisframe';

/** One picture, wrapped the way a browser expects inside an MJPEG response. */
export function mjpegPart(jpeg: Buffer): Buffer {
  return Buffer.concat([
    Buffer.from(`--${MJPEG_BOUNDARY}\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`),
    jpeg,
    Buffer.from('\r\n'),
  ]);
}
