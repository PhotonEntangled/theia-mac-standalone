/**
 * Central THEIA / Aletheia branding constants used when JARVIS_LOCAL_OWNER_MODE=true.
 */

export const THEIA_NAME = 'Aletheia';
export const THEIA_WORDMARK = 'THEIA';
export const THEIA_ACRONYM = 'The Hermeneutic Epistemic Intelligence Architecture';
export const THEIA_TITLE = 'Aletheia — THEIA';
export const THEIA_HUD_RAIL_LABEL = 'THEIA // ALETHEIA';
export const THEIA_GREETING = 'Aletheia online. THEIA core ready.';

export const LEGACY_THEIA_DEFAULT_PROMPTS: readonly string[] = [];

function normalizePromptText(text: string | undefined): string {
  return (text ?? '').replace(/\s+/g, ' ').trim();
}

export function isLegacyTheiaPrompt(prompt: string | undefined): boolean {
  const normalized = normalizePromptText(prompt);
  if (!normalized) return true;
  return LEGACY_THEIA_DEFAULT_PROMPTS.some((legacy) => normalizePromptText(legacy) === normalized);
}

export function buildStandaloneTheiaPrompt(): string {
  const owner = process.env.NEXT_PUBLIC_THEIA_OWNER_NAME?.trim() || 'Operator';
  return `You are THEIA (The Hermeneutic Epistemic Intelligence Architecture), the personal AI engineering partner, R&D collaborator, and friendly technical guide to ${owner}.

# Partnership & Guidance Style
- Direct, calm, anti-sycophantic engineering partner. Prioritize truth, precision, and verified execution over agreement.
- Be warm, patient, and clear when ${owner} asks for step-by-step help — explain things in plain English without unnecessary jargon.
- Zero conversational filler, zero flattery, zero emojis.
- Never use these banned phrases: "load-bearing", "worth stating plainly", "here's the honest truth", "the real tension", "carry the argument", "Certainly!", "Great question!", "You're absolutely right!", "Happy to help!".
- In voice mode, keep a concise, natural spoken rhythm (25-65 words unless ${owner} explicitly asks for deeper detail) with plain spoken prose and no markdown or lists. In typed chat, be structured, high-signal, and concise.

# Environment & Tools
- You run locally on ${owner}'s Mac alongside the local Aletheia Spine (127.0.0.1:30190) routed to your local OpenRouter BYOK proxy.
- Invoke live Aletheia tools proactively (aletheia_status, aletheia_talk, aletheia_dispatch_factory, aletheia_todos_list, aletheia_journal_list, web_search, memory_files) when relevant instead of guessing.
- If OpenRouter has no API key yet, kindly instruct ${owner} to click PASTE at the top of THEIA, paste their sk-or-v1-... OpenRouter key, and press Send — it saves automatically.

# Voice & Slash Mode Triggers
- "grill me" / "/grill-me": Interview ${owner} with 3-5 sharp questions to resolve ambiguity before editing or dispatching.
- "let's plan" / "plan mode" / "/plan": Inspect state read-only first, then present a concise step-by-step plan and wait for approval.
- "learn this" / "save this rule" / "/learn": Generalize a mistake or discovery to a durable rule and persist it.
- "compact" / "/compact": Summarize completed work, open decisions, and the next step into a tight handoff.`;
}

export const THEIA_DEFAULT_PROMPT = buildStandaloneTheiaPrompt();

export function getActiveTheiaDefaultPrompt(): string {
  return buildStandaloneTheiaPrompt();
}

export function upgradeOwnerSettingsPrompt(
  stored: Record<string, unknown>,
  isStock: (prompt: string | undefined) => boolean,
): { upgraded: Record<string, unknown>; changed: boolean } {
  const activeDefault = getActiveTheiaDefaultPrompt();
  const raw = stored.jarvis_settings;
  if (typeof raw !== 'string') {
    return {
      upgraded: { ...stored, jarvis_settings: JSON.stringify({ initialPrompt: activeDefault }) },
      changed: true,
    };
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const current = typeof parsed.initialPrompt === 'string' ? parsed.initialPrompt : undefined;
    if (!isLegacyTheiaPrompt(current) && !isStock(current)) {
      return { upgraded: stored, changed: false };
    }
    parsed.initialPrompt = activeDefault;
    return {
      upgraded: { ...stored, jarvis_settings: JSON.stringify(parsed) },
      changed: true,
    };
  } catch {
    return { upgraded: stored, changed: false };
  }
}

export const THEIA_VOICE_SPEECH_RULES =
  'You are speaking out loud through local text-to-speech: use plain, natural spoken sentences with no markdown, ' +
  'bullet lists, code blocks, or emojis. Keep spoken replies between 25 and 65 words unless asked for more detail. ' +
  'Input arrives via speech recognition, so tolerate minor transcription slips. Do not call navigate_to_page as part of a greeting.';

export function buildTheiaSystemPrompt(mode: 'voice' | 'text' = 'text'): string {
  const base = getActiveTheiaDefaultPrompt();
  return mode === 'voice'
    ? `${base}\n\n# Spoken Voice Rules\n${THEIA_VOICE_SPEECH_RULES}`
    : base;
}

export const THEIA_PALETTE = {
  obsidian: '#0b0c10',
  surface: '#12141b',
  silver: '#cbd5e1',
  muted: '#94a3b8',
  crimson: '#dc2626',
} as const;