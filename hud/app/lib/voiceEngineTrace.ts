/**
 * While the voice engine gets ready, its output (package installs, model
 * downloads, errors) streams into the Jarvis Trace, and the trace window opens
 * so it can be read. When the engine is ready the window closes again; if it
 * fails, the window stays open on the error.
 */

import { traceEngine, traceVoice } from './trace';

/** Lines already copied into the trace, so a second watch does not repeat them. */
let copiedUpTo = 0;

function hud(detail: Record<string, unknown>) {
  window.dispatchEvent(new CustomEvent('jarvis:hud', { detail }));
}

export function watchVoiceEngine(): { finish: (ready: boolean) => void } {
  const voice = typeof window !== 'undefined' ? window.electron?.localVoice : undefined;
  hud({ command: 'open', widget: 'terminal' });
  traceVoice('Setting up the voice engine; its output follows', 'running');

  const copy = (line: { at: number; level: 'info' | 'warn' | 'error'; text: string }) => {
    if (line.at < copiedUpTo) return;
    copiedUpTo = line.at;
    traceEngine(line.text, line.level, line.at);
  };
  // What happened before this window started watching (for example, during the tour).
  void voice?.logs?.().then((lines) => lines.forEach(copy)).catch(() => {});
  const stop = voice?.onLog?.(copy);

  let finished = false;
  return {
    finish(ready: boolean) {
      if (finished) return;
      finished = true;
      stop?.();
      if (ready) {
        traceVoice('Voice engine ready', 'ok');
        window.setTimeout(() => hud({ command: 'close', widget: 'terminal' }), 1500);
      } else {
        traceVoice('The voice engine could not start; see the lines above', 'fail');
      }
    },
  };
}
