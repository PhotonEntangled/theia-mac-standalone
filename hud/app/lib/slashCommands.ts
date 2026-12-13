// app/lib/slashCommands.ts
// Defines shared THEIA slash commands (/grill-me, /plan, /learn, /compact) for typed chat autocomplete and expansion.
// Does not execute server-side tools directly; it expands user intent into explicit mode instructions for THEIA.

export interface SlashCommandDef {
  cmd: string;
  label: string;
  summary: string;
  voiceCue: string;
  expand: (rest: string) => string;
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  {
    cmd: '/grill-me',
    label: 'Grill Me',
    summary: 'Interview me (3–5 sharp questions) to align on requirements before planning or dispatching.',
    voiceCue: 'Say "grill me on..."',
    expand: (rest) =>
      `[MODE: /grill-me — Interactive Requirements Interview]\n` +
      `Do NOT edit files or dispatch factory pods yet. Ask me 3 to 5 sharp, high-signal questions (one concise list) to resolve ambiguity, trade-offs, scope boundaries, and acceptance criteria before we plan.\n` +
      (rest ? `Topic: ${rest}` : 'Ask what goal or feature we should align on.'),
  },
  {
    cmd: '/plan',
    label: 'Plan Mode',
    summary: 'Read-only investigation and concise step-by-step plan for Gate A approval before acting.',
    voiceCue: 'Say "let\'s plan..." or "plan mode"',
    expand: (rest) =>
      `[MODE: /plan — Read-Only Planning Before Execution]\n` +
      `Inspect the relevant files, pods, or state read-only first. Present a concise step-by-step plan with scope, risks, and verification criteria, and wait for my approval before editing or dispatching.\n` +
      (rest ? `Goal: ${rest}` : 'Ask what task we are planning.'),
  },
  {
    cmd: '/learn',
    label: 'Learn & Persist',
    summary: 'Extract a durable rule from our recent win or correction and save it to overlays/rules.',
    voiceCue: 'Say "learn this..." or "save this rule"',
    expand: (rest) =>
      `[MODE: /learn — Self-Improving Learning Loop]\n` +
      `1) Identify the mismatch or insight from our recent work. 2) Generalize it into a crisp, durable invariant ("always/never X because Y"). 3) Propose the exact home (project overlay in /srv/aletheia/prompts/specialist-overlays/<project>/_shared.md, POLICY.md, or vault note) and persist it cleanly (additive only, Gate A for protected files).\n` +
      (rest ? `Focus: ${rest}` : 'Reflect on our most recent correction or solved failure.'),
  },
  {
    cmd: '/compact',
    label: 'Compact Context',
    summary: 'Summarize and compact active session context to free context window.',
    voiceCue: 'Say "compact the conversation"',
    expand: (rest) =>
      `[MODE: /compact — Context Compaction]\n` +
      `Summarize our current session state into a tight handoff (completed work, active pods/files, open decisions, exact next step) and compact active context cleanly.\n` +
      (rest ? `Keep focus on: ${rest}` : ''),
  },
];

export function matchSlashCommands(input: string): SlashCommandDef[] {
  const trimmed = input.trimStart();
  if (!trimmed.startsWith('/')) return [];
  const firstToken = trimmed.split(/\s+/)[0]!.toLowerCase();
  // Stop showing autocomplete once user has typed a space after a full command
  if (trimmed.includes(' ')) return [];
  return SLASH_COMMANDS.filter((c) => c.cmd.startsWith(firstToken));
}

export function expandSlashCommand(rawText: string): string {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('/')) return trimmed;
  const match = /^(\/[a-z-]+)(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return trimmed;
  const token = match[1]!.toLowerCase();
  const rest = (match[2] ?? '').trim();
  const def = SLASH_COMMANDS.find((c) => c.cmd === token);
  return def ? def.expand(rest) : trimmed;
}
