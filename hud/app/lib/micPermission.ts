/**
 * Microphone permission from the window's side (A102).
 *
 * The desktop app no longer asks for the microphone at launch. These are called
 * right before the microphone is opened, so the system prompt appears when the
 * user has just asked to talk, with the window behind it.
 *
 * In a browser (the phone and tablet pages) there is no desktop bridge, and the
 * browser raises its own prompt from getUserMedia; both functions then do nothing.
 */

export type MicAccess = 'granted' | 'denied' | 'unknown';

/**
 * Shows the system microphone prompt if the user has not answered it yet.
 * Never throws and never blocks the call: a refusal still surfaces from
 * getUserMedia as NotAllowedError, which the voice error panel already explains.
 */
export async function ensureMicAccess(): Promise<MicAccess> {
  const ask = typeof window !== 'undefined' ? window.electron?.requestMicrophoneAccess : undefined;
  if (!ask) return 'unknown';
  try {
    return await ask();
  } catch {
    return 'unknown';
  }
}

/**
 * True when opening the microphone now could put a system prompt on screen.
 * For things that only want the microphone as decoration and should not be
 * the reason a prompt appears.
 */
export async function micWouldPrompt(): Promise<boolean> {
  const read = typeof window !== 'undefined' ? window.electron?.getMicrophoneAccess : undefined;
  if (!read) return false;
  try {
    const { access, platform } = await read();
    return platform === 'darwin' && access !== 'granted';
  } catch {
    return false;
  }
}
