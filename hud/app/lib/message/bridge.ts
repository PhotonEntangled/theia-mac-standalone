/**
 * The join between typed messages and the rest of Jarvis.
 *
 * The voice session lives inside JarvisAssistant, which owns the tool list
 * (built-in, MCP, skills), the wrapper every tool call runs through (lock and
 * ability checks, sounds, tracing, the activity tags beside the core) and the
 * persona. Typed messages must use exactly the same things, so JarvisAssistant
 * registers them here and the message engine (store.ts) picks them up. Nothing
 * in this file imports the rest of the app, so anything may import it.
 *
 * It also answers one question for tools that report back later (the coding
 * agent, computer tasks): who asked? Whichever side made the most recent tool
 * call owns the notes that follow, so a job started from a typed message
 * reports into that conversation instead of being read aloud.
 */

export interface TextTool {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface TextBridge {
  getTools: () => TextTool[];
  runTool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
  /** Jarvis's persona with this account's memory, automations and connected apps filled in. */
  buildInstructions: () => Promise<string>;
  /** What the right-click menu on the core needs. */
  voice: () => { muted: boolean; live: boolean };
  setMuted: (muted: boolean) => void;
  toggleVoice: () => void;
}

let bridge: TextBridge | null = null;
const waiting: Array<(b: TextBridge) => void> = [];

export function registerTextBridge(next: TextBridge): () => void {
  bridge = next;
  waiting.splice(0).forEach((resolve) => resolve(next));
  return () => { if (bridge === next) bridge = null; };
}

export function textBridge(): TextBridge | null {
  return bridge;
}

/** Resolves once JarvisAssistant has mounted (it does within a moment of the app opening). */
export function whenTextBridge(timeoutMs = 8000): Promise<TextBridge | null> {
  if (bridge) return Promise.resolve(bridge);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const at = waiting.indexOf(done);
      if (at >= 0) waiting.splice(at, 1);
      resolve(null);
    }, timeoutMs);
    const done = (b: TextBridge) => { clearTimeout(timer); resolve(b); };
    waiting.push(done);
  });
}

// ── The persona the voice was last given ────────────────────────────────────

let voiceInstructions: string | null = null;

/** Called when a voice session starts, so typed messages speak with the same Jarvis. */
export function rememberVoiceInstructions(text: string): void {
  if (text.trim()) voiceInstructions = text;
}
export function lastVoiceInstructions(): string | null {
  return voiceInstructions;
}

// ── Who asked ───────────────────────────────────────────────────────────────

interface Origin { side: 'voice' | 'text'; conversation?: string }

let origin: Origin = { side: 'voice' };
/** The typed-message tool call that is running right now, if any. */
let running: { conversation: string; tool: string; action: string } | null = null;

export function setToolOrigin(side: 'voice' | 'text', conversation?: string): void {
  origin = { side, conversation };
}

export function beginTextTool(conversation: string, tool: string, action: string): () => void {
  const mine = { conversation, tool, action };
  running = mine;
  origin = { side: 'text', conversation };
  return () => { if (running === mine) running = null; };
}

export function runningTextTool() {
  return running;
}

/** The conversation that owns whatever happens next, when a typed message asked for it. */
export function textConversation(): string | null {
  return origin.side === 'text' ? origin.conversation ?? null : null;
}

export interface MessageSink {
  /** A report from something that finished later (a coding session, a computer task). */
  note: (conversation: string, note: string) => void;
  /** A coding or modeling session to show in the conversation. */
  coding: (conversation: string, sessionId: string) => void;
  /** A tool wanted to switch pages while the user was reading the conversation. */
  page: (conversation: string, action: string, detail: Record<string, unknown>) => void;
}

let sink: MessageSink | null = null;
export function setMessageSink(next: MessageSink | null): void {
  sink = next;
}

/**
 * Who started a long job: the typed conversation it was asked for in, or null
 * when it was asked for aloud. A tool takes this when it is called and hands it
 * back with its later reports, so they return to where the job was started
 * even if the user has since talked to Jarvis somewhere else.
 */
export interface NoteOwner { conversation: string | null }

export function noteOwner(): NoteOwner {
  return { conversation: textConversation() };
}

/**
 * True when the note belonged to a typed conversation and has been delivered there.
 * With an owner, the note goes to that owner. Without one (older callers), it goes
 * to whichever side made the most recent tool call.
 */
export function routeNoteToText(note: string, owner?: NoteOwner | null): boolean {
  const conversation = owner ? owner.conversation : textConversation();
  if (!conversation || !sink) return false;
  sink.note(conversation, note);
  return true;
}

/** True when the coding session was put in a typed conversation instead of the home screen widget. */
export function routeCodingToText(sessionId?: string): boolean {
  const conversation = textConversation();
  if (!conversation || !sink || !sessionId) return false;
  sink.coding(conversation, sessionId);
  return true;
}

/**
 * Called by the page shell when something asks to switch pages. While the user
 * is on the Message page and a typed request is what triggered it, the switch
 * is offered as a button on that step instead of pulling them out of the
 * conversation. Asking Jarvis to open a page still opens it.
 */
export function holdPageSwitch(currentPage: string, detail: Record<string, unknown>): boolean {
  if (currentPage !== 'message' || detail.page === 'message' || detail.fromUser) return false;
  if (!running || running.tool === 'navigate_to_page' || !sink) return false;
  sink.page(running.conversation, running.action, detail);
  return true;
}
