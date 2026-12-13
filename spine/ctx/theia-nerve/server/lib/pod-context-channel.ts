import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { broadcast } from '../routes/events.js';
import { resolveKanbanArtifactsRoot, sanitizePodId } from './pod-plan.js';

export type PodContextPacketKind = 'brief' | 'handoff' | 'jev_gate' | 'verdict' | 'watchdog' | 'permission';
export type PodContextPacketStatus = 'ok' | 'warn' | 'blocked';

export type PodDecisionEntry = string | { decision: string; why: string };

export interface PodPermissionRequest {
  need: string;
  reason: string;
  requestedPathOrTool?: string;
  extraRounds?: number;
}

export interface PodContextJevVerdict {
  value: string;
  confidence: number;
  band: string;
  reason: string;
  model: string;
}

export interface PodContextPacket {
  id: string;
  ts: number;
  podId: string;
  stageOrder: number;
  stageId: string;
  fromSpecialist: string;
  toSpecialist: string;
  kind: PodContextPacketKind;
  status: PodContextPacketStatus;
  summary: string;
  filesChanged: string[];
  ownedPaths: string[];
  decisionsMade: PodDecisionEntry[];
  openRisks: string[];
  nextInstructions: string;
  jevVerdict?: PodContextJevVerdict;
}

const MAX_PACKETS_PER_POD = 60;
const MAX_CHANNEL_PROMPT_CHARS = 6_000;

function normalizeDecisionEntry(entry: PodDecisionEntry): PodDecisionEntry | null {
  if (typeof entry === 'string') {
    const clean = entry.replace(/\s+/g, ' ').trim().slice(0, 220);
    return clean ? clean : null;
  }
  if (entry && typeof entry === 'object') {
    const decision = String(entry.decision || '').replace(/\s+/g, ' ').trim().slice(0, 220);
    const why = String(entry.why || '').replace(/\s+/g, ' ').trim().slice(0, 220);
    if (!decision) return null;
    return why ? { decision, why } : decision;
  }
  return null;
}

export function formatDecisionEntry(entry: PodDecisionEntry): string {
  if (typeof entry === 'string') return entry;
  return `${entry.decision} (Why: ${entry.why})`;
}

export function podContextChannelPath(podId: string): string {
  const safe = sanitizePodId(podId);
  return path.join(resolveKanbanArtifactsRoot(), safe, 'team-channel.json');
}

const VALID_PACKET_KINDS = new Set<PodContextPacket['kind']>([
  'brief',
  'handoff',
  'jev_gate',
  'verdict',
  'watchdog',
  'permission',
]);

const VALID_PACKET_STATUSES = new Set<PodContextPacket['status']>(['ok', 'warn', 'blocked']);

export function normalizeReadPodContextPacket(
  raw: unknown,
  fallbackPodId: string,
  index: number,
): PodContextPacket | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const rawKind = String(r.kind || r.type || 'handoff').trim().toLowerCase().replace(/\s+/g, '_');
  const kind: PodContextPacket['kind'] = VALID_PACKET_KINDS.has(rawKind as PodContextPacket['kind'])
    ? (rawKind as PodContextPacket['kind'])
    : 'handoff';
  const rawStatus = String(r.status || 'ok').trim().toLowerCase();
  const status: PodContextPacket['status'] = VALID_PACKET_STATUSES.has(rawStatus as PodContextPacket['status'])
    ? (rawStatus as PodContextPacket['status'])
    : rawStatus === 'error' || rawStatus === 'fail' || rawStatus === 'failed'
      ? 'blocked'
      : 'ok';
  const stageNum =
    typeof r.stageOrder === 'number' && Number.isFinite(r.stageOrder)
      ? r.stageOrder
      : typeof r.stage === 'number' && Number.isFinite(r.stage)
        ? r.stage
        : 0;
  const fromSpecialist = String(r.fromSpecialist || r.agent || 'specialist').trim().slice(0, 80) || 'specialist';
  const toSpecialist = String(r.toSpecialist || 'Team').trim().slice(0, 80) || 'Team';
  const id = String(r.id || '').trim() || `pkt-norm-${stageNum}-${index}`;
  const ts = typeof r.ts === 'number' && Number.isFinite(r.ts) ? r.ts : 0;
  const filesChanged = Array.isArray(r.filesChanged)
    ? Array.from(new Set(r.filesChanged.map((f) => String(f).trim()).filter(Boolean))).slice(0, 20)
    : [];
  const ownedPaths = Array.isArray(r.ownedPaths)
    ? Array.from(new Set(r.ownedPaths.map((f) => String(f).trim()).filter(Boolean))).slice(0, 20)
    : [];
  const decisionsMade = Array.isArray(r.decisionsMade)
    ? r.decisionsMade.map(normalizeDecisionEntry).filter((d): d is PodDecisionEntry => d !== null).slice(0, 8)
    : [];
  const openRisks = Array.isArray(r.openRisks)
    ? r.openRisks.map((x) => String(x).replace(/\s+/g, ' ').trim().slice(0, 220)).filter(Boolean).slice(0, 8)
    : [];

  return {
    id,
    ts,
    podId: String(r.podId || fallbackPodId).trim() || fallbackPodId,
    stageOrder: stageNum,
    stageId: String(r.stageId || (stageNum > 0 ? `stage_${stageNum}` : 'coordinator')).slice(0, 48),
    fromSpecialist,
    toSpecialist,
    kind,
    status,
    summary: String(r.summary || '').replace(/\s+/g, ' ').trim().slice(0, 360),
    filesChanged,
    ownedPaths,
    decisionsMade,
    openRisks,
    nextInstructions: String(r.nextInstructions || '').replace(/\s+/g, ' ').trim().slice(0, 400),
    ...(r.jevVerdict && typeof r.jevVerdict === 'object' ? { jevVerdict: r.jevVerdict as PodContextJevVerdict } : {}),
  };
}

export function readPodContextChannel(podId: string): PodContextPacket[] {
  let filePath: string;
  let safePodId: string;
  try {
    safePodId = sanitizePodId(podId);
    filePath = podContextChannelPath(safePodId);
  } catch {
    return [];
  }
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw
      .map((entry, idx) => normalizeReadPodContextPacket(entry, safePodId, idx))
      .filter((pkt): pkt is PodContextPacket => pkt !== null);
  } catch {
    return [];
  }
}

export function appendPodContextPacket(
  podId: string,
  input: Omit<PodContextPacket, 'id' | 'ts' | 'podId'> & { ts?: number },
): PodContextPacket {
  const safePodId = sanitizePodId(podId);
  const filePath = podContextChannelPath(safePodId);
  const existing = readPodContextChannel(safePodId);

  const packet: PodContextPacket = {
    id: `pkt-${randomUUID().slice(0, 12)}`,
    ts: input.ts ?? Date.now(),
    podId: safePodId,
    stageOrder: Number.isFinite(input.stageOrder) ? input.stageOrder : 0,
    stageId: String(input.stageId || 'coordinator').slice(0, 48),
    fromSpecialist: String(input.fromSpecialist || 'THEIA Coordinator').slice(0, 80),
    toSpecialist: String(input.toSpecialist || 'Team').slice(0, 80),
    kind: input.kind,
    status: input.status,
    summary: String(input.summary || '').replace(/\s+/g, ' ').trim().slice(0, 360),
    filesChanged: Array.from(new Set((input.filesChanged || []).map((f) => String(f).trim()).filter(Boolean))).slice(0, 20),
    ownedPaths: Array.from(new Set((input.ownedPaths || []).map((f) => String(f).trim()).filter(Boolean))).slice(0, 20),
    decisionsMade: (input.decisionsMade || [])
      .map(normalizeDecisionEntry)
      .filter((d): d is PodDecisionEntry => d !== null)
      .slice(0, 8),
    openRisks: (input.openRisks || []).map((r) => String(r).replace(/\s+/g, ' ').trim().slice(0, 220)).filter(Boolean).slice(0, 8),
    nextInstructions: String(input.nextInstructions || '').replace(/\s+/g, ' ').trim().slice(0, 400),
    ...(input.jevVerdict ? { jevVerdict: input.jevVerdict } : {}),
  };

  const next = [...existing, packet].slice(-MAX_PACKETS_PER_POD);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  fs.renameSync(tmp, filePath);

  try {
    broadcast('pod_context_packet', packet);
  } catch {
    // ignore SSE broadcast failures in unit tests
  }

  return packet;
}

/**
 * Format the pod's shared Team Context Channel into a structured prompt block
 * automatically injected into downstream specialists (IndieDevDan F33).
 */
export function formatSharedTeamChannelForPrompt(
  podId: string,
  currentStageOrder?: number,
): string {
  const packets = readPodContextChannel(podId);
  if (packets.length === 0) return '';

  const lines: string[] = [
    '=== SHARED TEAM CONTEXT CHANNEL (F33 — READ BEFORE ACTING) ===',
    `Pod: ${podId}${typeof currentStageOrder === 'number' ? ` · Your Stage: #${currentStageOrder}` : ''}`,
    'Every prior specialist and gate posted their exact files changed, decisions, and handoff instructions below. Build cleanly on this shared state without reverting upstream edits.',
  ];

  for (const pkt of packets.slice(-12)) {
    lines.push(
      '',
      `[${pkt.kind.toUpperCase()} · Stage ${pkt.stageOrder} · ${pkt.fromSpecialist} -> ${pkt.toSpecialist} · ${pkt.status.toUpperCase()}]`,
      `Summary: ${pkt.summary}`,
    );
    if (pkt.ownedPaths.length > 0) {
      lines.push(`Owned Paths: ${pkt.ownedPaths.join(', ')}`);
    }
    if (pkt.filesChanged.length > 0) {
      lines.push(`Files Changed: ${pkt.filesChanged.join(', ')}`);
    }
    if (pkt.decisionsMade.length > 0) {
      lines.push(`Decisions & Why: ${pkt.decisionsMade.map(formatDecisionEntry).join(' | ')}`);
    }
    if (pkt.openRisks.length > 0) {
      lines.push(`Open Risks: ${pkt.openRisks.join(' | ')}`);
    }
    if (pkt.nextInstructions) {
      lines.push(`Handoff Instructions: ${pkt.nextInstructions}`);
    }
    if (pkt.jevVerdict) {
      lines.push(
        `JEV Gate (${pkt.jevVerdict.model}): ${pkt.jevVerdict.value} (${Math.round(pkt.jevVerdict.confidence * 100)}% ${pkt.jevVerdict.band}) — ${pkt.jevVerdict.reason}`,
      );
    }
  }

  const joined = lines.join('\n');
  if (joined.length <= MAX_CHANNEL_PROMPT_CHARS) return joined;
  return `${joined.slice(0, MAX_CHANNEL_PROMPT_CHARS - 64)}\n...[Team Context Channel truncated to ${MAX_CHANNEL_PROMPT_CHARS} chars]`;
}

/**
 * Extract structured Decision + Why, Open Risks, Next Instructions, and optional
 * PERMISSION_REQUEST blocks from a completed specialist's output (G1 / F41).
 */
export function parseStructuredHandoffFromOutput(finalText: string): {
  decisionsMade: PodDecisionEntry[];
  openRisks: string[];
  nextInstructions: string;
  permissionRequest?: PodPermissionRequest;
} {
  const text = String(finalText || '');
  const decisionsMade: PodDecisionEntry[] = [];
  const openRisks: string[] = [];
  let nextInstructions = '';

  const extractSection = (headingRe: RegExp): string => {
    const m = headingRe.exec(text);
    if (!m) return '';
    const start = m.index + m[0].length;
    const rest = text.slice(start);
    const nextHeading = /\n#{2,3}\s+/.exec(rest);
    return (nextHeading ? rest.slice(0, nextHeading.index) : rest).trim();
  };

  const decSection = extractSection(/(?:^|\n)#{2,3}\s+Decisions?(?:\s+Made)?(?:\s*&\s*Why)?\s*\n/i);
  if (decSection) {
    for (const rawLine of decSection.split(/\r?\n/)) {
      const line = rawLine.replace(/^\s*[-*•\d.)]+\s*/, '').trim();
      if (!line || /^none\b/i.test(line)) continue;
      const pipeMatch = line.match(/^(?:\*\*Decision:?\*\*\s*|Decision:?\s*)?(.+?)\s*(?:\|\s*(?:\*\*Why:?\*\*\s*|Why:?\s*)|—\s*Why:?\s*|\(Why:?\s*)(.+?)\)?$/i);
      if (pipeMatch) {
        const entry = normalizeDecisionEntry({ decision: pipeMatch[1], why: pipeMatch[2] });
        if (entry) decisionsMade.push(entry);
      } else {
        const entry = normalizeDecisionEntry(line);
        if (entry) decisionsMade.push(entry);
      }
      if (decisionsMade.length >= 6) break;
    }
  }

  const riskSection = extractSection(/(?:^|\n)#{2,3}\s+Open\s+Risks?(?:\s*\/\s*Caveats?)?\s*\n/i);
  if (riskSection) {
    for (const rawLine of riskSection.split(/\r?\n/)) {
      const line = rawLine.replace(/^\s*[-*•\d.)]+\s*/, '').trim();
      if (!line || /^(?:none|n\/a)\b/i.test(line)) continue;
      openRisks.push(line.slice(0, 220));
      if (openRisks.length >= 6) break;
    }
  }

  const nextSection = extractSection(/(?:^|\n)#{2,3}\s+Next(?:\s+Stage)?\s+Instructions?\s*\n/i);
  if (nextSection) {
    nextInstructions = nextSection
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*[-*•]+\s*/, '').trim())
      .filter(Boolean)
      .join(' ')
      .slice(0, 400);
  }

  let permissionRequest: PodPermissionRequest | undefined;
  const permBlock = extractSection(/(?:^|\n)#{2,3}\s+PERMISSION_REQUEST\s*\n/i) ||
    (/(?:^|\n)PERMISSION_REQUEST:\s*([\s\S]{10,500}?)(?:\n\n|\n#{2,3}\s+|$)/i.exec(text)?.[1] ?? '');
  if (permBlock.trim()) {
    const needMatch = /(?:^|\n)\s*[-*]?\s*(?:\*\*)?Need:?(?:\*\*)?:?\s*(.+)/i.exec(permBlock);
    const reasonMatch = /(?:^|\n)\s*[-*]?\s*(?:\*\*)?Reason:?(?:\*\*)?:?\s*(.+)/i.exec(permBlock);
    const targetMatch = /(?:^|\n)\s*[-*]?\s*(?:\*\*)?(?:Path|Tool|RequestedPathOrTool):?(?:\*\*)?:?\s*(.+)/i.exec(permBlock);
    const roundsMatch = /(?:^|\n)\s*[-*]?\s*(?:\*\*)?ExtraRounds:?(?:\*\*)?:?\s*(\d+)/i.exec(permBlock);
    const need = (needMatch?.[1] || permBlock.split(/\r?\n/)[0] || '').trim().slice(0, 160);
    const reason = (reasonMatch?.[1] || permBlock.replace(/\s+/g, ' ')).trim().slice(0, 260);
    if (need) {
      permissionRequest = {
        need,
        reason,
        ...(targetMatch?.[1] ? { requestedPathOrTool: targetMatch[1].trim().slice(0, 160) } : {}),
        ...(roundsMatch?.[1] ? { extraRounds: Number(roundsMatch[1]) } : {}),
      };
    }
  }

  return {
    decisionsMade,
    openRisks,
    nextInstructions,
    ...(permissionRequest ? { permissionRequest } : {}),
  };
}

/**
 * Recover Coordinator-specified ownedPaths and handoffContract from a compiled stage task description (G2 / G3).
 */
export function extractTaskContractMetadata(description?: string | null): {
  ownedPaths: string[];
  handoffContract?: string;
} {
  const text = String(description || '');
  const ownedMatch = /Owned Paths\s*(?:\([^)]*\))?:\s*(.+)/i.exec(text);
  const ownedPaths = ownedMatch?.[1]
    ? ownedMatch[1]
        .split(/[,;]/)
        .map((s) => s.replace(/[`'"]/g, '').trim())
        .filter((s) => Boolean(s) && !/^none$/i.test(s))
        .slice(0, 20)
    : [];
  const handoffMatch = /Handoff Contract\s*(?:\([^)]*\))?:\s*(.+)/i.exec(text);
  const handoffContract = handoffMatch?.[1]?.trim().slice(0, 500) || undefined;
  return { ownedPaths, handoffContract };
}

/**
 * Detect changed files that fall outside the stage's declared ownedPaths boundary (G3 / R4).
 */
export function detectOutOfScopeFiles(filesChanged: string[], ownedPaths: string[]): string[] {
  if (ownedPaths.length === 0 || filesChanged.length === 0) return [];
  const normalizedOwned = ownedPaths.map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\*+$/, '').replace(/\/+$/, ''));
  return filesChanged.filter((file) => {
    const norm = file.replace(/\\/g, '/').replace(/^\.\//, '');
    return !normalizedOwned.some((prefix) => prefix && (norm === prefix || norm.startsWith(`${prefix}/`) || norm.startsWith(prefix)));
  });
}
