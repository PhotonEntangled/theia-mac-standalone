/**
 * Reads what a widget on the HUD actually says, for manage_widgets "read".
 *
 * Before this, Jarvis could list widgets by title but had no way to see inside
 * one, so "read me the sponsor review" ended with the agent screenshotting the
 * monitors and running OCR. Now the text comes straight from the page: the
 * panel's own text, plus the text of any built widget inside it (those run in
 * a sandboxed frame, so they are asked over the widget bridge and answer with
 * their body text).
 */

const FRAME_WAIT_MS = 1500;
const MAX_TEXT = 8000;

function frameText(frame: HTMLIFrameElement, waitMs: number): Promise<string> {
  const target = frame.contentWindow;
  if (!target) return Promise.resolve('');
  const nonce = Math.random().toString(36).slice(2);
  return new Promise((resolve) => {
    const done = (text: string) => {
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
      resolve(text);
    };
    const onMessage = (e: MessageEvent) => {
      if (e.source !== target) return;
      const m = e.data as { __jw?: number; type?: string; payload?: { nonce?: string; text?: unknown } };
      if (m?.__jw && m.type === 'read-result' && m.payload?.nonce === nonce) done(String(m.payload.text ?? ''));
    };
    const timer = window.setTimeout(() => done(''), waitMs);
    window.addEventListener('message', onMessage);
    try {
      target.postMessage({ __jw: 1, type: 'read', payload: { nonce } }, '*');
    } catch {
      done('');
    }
  });
}

/** Tidy innerText: no runs of blank lines or trailing spaces. */
function tidy(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/\s+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export async function readWidgetText(id: string, frameWaitMs = FRAME_WAIT_MS): Promise<{ found: boolean; text: string; images: number }> {
  const el = document.querySelector<HTMLElement>(`[data-hud-id="${CSS.escape(id)}"]`);
  if (!el) return { found: false, text: '', images: 0 };
  const parts = [el.innerText ?? ''];
  const frames = Array.from(el.querySelectorAll('iframe'));
  const inner = await Promise.all(frames.map((frame) => frameText(frame, frameWaitMs)));
  parts.push(...inner.filter(Boolean));
  const images = el.querySelectorAll('img, canvas, video').length;
  return { found: true, text: tidy(parts.join('\n\n')).slice(0, MAX_TEXT), images };
}
