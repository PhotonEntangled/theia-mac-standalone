import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_DREAM_USAGE_LOG_PATH =
  process.env.ALETHEIA_DREAM_USAGE_LOG_PATH || '/srv/aletheia/logs/dream-usage.jsonl';

export interface DreamConsolidationProposal {
  id: string;
  kind?: string;
  severity?: string;
  title: string;
  status: string;
  gate_a_approved?: boolean;
  summary: string;
  recommended_action?: string;
  targets?: string[];
  evidence?: string[];
  proposed_skill_id?: string | null;
  created_at?: string;
  last_seen_at?: string;
  source?: string;
  staged_briefing_id?: string;
  applied_at?: string;
  applied_note?: string;
  dismissed_at?: string;
  dismissed_reason?: string;
}

export interface DreamConsolidationCounts {
  total: number;
  ai_proposed: number;
  approved: number;
  dismissed: number;
  staged: number;
}

export interface DreamConsolidationsDoc {
  version: number;
  updated_at: string | null;
  model: string | null;
  editorial_state: string;
  auto_apply: boolean;
  audit_summary: string;
  inputs_scanned?: Record<string, number>;
  counts: DreamConsolidationCounts;
  proposals: DreamConsolidationProposal[];
}

export interface DreamRunReceipt {
  timestamp: string;
  tool?: string;
  dream_path?: string;
  consolidations_added?: number;
  consolidations_total?: number;
  rules_added?: number;
  debby_nominations?: number;
  sessions_swept?: string[];
  sources_swept?: string[];
  usage?: {
    models?: string[];
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
    cost_usd?: number;
  };
}

export interface DreamOverviewSummary {
  last_successful_run_at: string | null;
  runs_24h: number;
  additions_24h: number;
  retained_runs_count: number;
  pending_count: number;
  approved_count: number;
  dismissed_count: number;
  staged_count: number;
  total_proposals: number;
}

const DEDUPE_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'between', 'by', 'can', 'conflict',
  'conflicting', 'conflicts', 'contradict', 'contradicts', 'contradictory',
  'across', 'for', 'from', 'in', 'into', 'is', 'it', 'its', 'of', 'on', 'one',
  'or', 'that', 'the', 'this', 'to', 'with', 'rule', 'rules', 'prompt', 'prompts',
  'file', 'files', 'skill', 'skills', 'persona', 'personas', 'governance', 'mode',
  'mismatch', 'disagree', 'disagrees', 'inconsistent', 'duplicate', 'redundant',
  'repeated', 'pattern', 'patterns', 'missing', 'canonical', 'mandate', 'mandates',
]);

const DECIDED_STATUSES = new Set([
  'APPROVED',
  'APPLIED',
  'DISMISSED',
  'REJECTED',
  'STAGED_BRIEFING',
]);

const CONCRETE_EVIDENCE_RE =
  /(?::\s*L?\d+\b|\bL\d+\b|\.(?:md|json|jsonl|ts|tsx|py|sh)\b|\brun-[a-z0-9-]+\b|\b\w+\s*=\s*\d+)/i;

export function normalizeProposalTokens(text: string): Set<string> {
  const matches = (text || '').toLowerCase().match(/[a-z0-9][a-z0-9_-]*/g) || [];
  const out = new Set<string>();
  for (let tok of matches) {
    if (tok.length <= 2 || DEDUPE_STOPWORDS.has(tok)) continue;
    if (tok.length > 4 && tok.endsWith('s') && !tok.endsWith('ss')) {
      tok = tok.slice(0, -1);
    }
    out.add(tok);
  }
  return out;
}

export function normalizeTargetKey(pathStr: string): string {
  const cleaned = String(pathStr || '').trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  if (!cleaned) return '';
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 1] === 'skill.md') {
    return `${parts[parts.length - 2]}/${parts[parts.length - 1]}`;
  }
  return parts[parts.length - 1] || cleaned;
}

function normalizedTargets(prop: DreamConsolidationProposal): Set<string> {
  const out = new Set<string>();
  for (const t of prop.targets || []) {
    const key = normalizeTargetKey(t);
    if (key) out.add(key);
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter++;
  }
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

function intersectionCount(a: Set<string>, b: Set<string>): number {
  let inter = 0;
  for (const item of a) {
    if (b.has(item)) inter++;
  }
  return inter;
}

function extractRunIds(prop: DreamConsolidationProposal): Set<string> {
  const blob = [prop.title || '', prop.summary || '', ...(prop.evidence || [])].join(' ').toLowerCase();
  const matches = blob.match(/\brun-[a-z0-9-]+\b/g) || [];
  return new Set(matches);
}

export function hasConcreteEvidence(prop: DreamConsolidationProposal): boolean {
  const evidence = (prop.evidence || []).map((e) => String(e).trim()).filter(Boolean);
  if (evidence.length === 0) return false;
  return evidence.some((item) => CONCRETE_EVIDENCE_RE.test(item));
}

export function isDuplicateProposal(
  candidate: DreamConsolidationProposal,
  existing: DreamConsolidationProposal,
): { duplicate: boolean; reason: string } {
  const candId = String(candidate.id || '').trim();
  const exId = String(existing.id || '').trim();
  if (candId && exId && candId === exId) {
    return { duplicate: true, reason: 'exact_id' };
  }

  const candKind = String(candidate.kind || '').trim().toLowerCase();
  const exKind = String(existing.kind || '').trim().toLowerCase();
  if (candKind && exKind && candKind !== exKind) {
    return { duplicate: false, reason: '' };
  }

  const candSkill = String(candidate.proposed_skill_id || '').trim().toLowerCase();
  const exSkill = String(existing.proposed_skill_id || '').trim().toLowerCase();
  if (candSkill && exSkill && candSkill === exSkill) {
    return { duplicate: true, reason: 'same_proposed_skill_id' };
  }

  if (candKind === 'friction_pattern') {
    const candRuns = extractRunIds(candidate);
    const exRuns = extractRunIds(existing);
    if (candRuns.size > 0 && exRuns.size > 0 && intersectionCount(candRuns, exRuns) > 0) {
      return { duplicate: true, reason: 'same_friction_run_id' };
    }
  }

  const candTitle = normalizeProposalTokens(candidate.title || '');
  const exTitle = normalizeProposalTokens(existing.title || '');
  const titleJacc = jaccard(candTitle, exTitle);
  if (titleJacc >= 0.45) {
    return { duplicate: true, reason: `title_jaccard:${titleJacc.toFixed(2)}` };
  }
  const minTitleLen = Math.min(candTitle.size, exTitle.size);
  if (minTitleLen >= 2 && intersectionCount(candTitle, exTitle) / minTitleLen >= 0.75) {
    return { duplicate: true, reason: 'title_containment' };
  }

  const candTargets = normalizedTargets(candidate);
  const exTargets = normalizedTargets(existing);
  if (candTargets.size > 0 && exTargets.size > 0) {
    const overlap = intersectionCount(candTargets, exTargets);
    const targetJacc = jaccard(candTargets, exTargets);
    const targetContain = overlap / Math.min(candTargets.size, exTargets.size);
    if (targetJacc >= 0.5 || targetContain >= 0.66) {
      const candTopic = normalizeProposalTokens(`${candidate.title || ''} ${candidate.summary || ''}`);
      const exTopic = normalizeProposalTokens(`${existing.title || ''} ${existing.summary || ''}`);
      const topicJacc = jaccard(candTopic, exTopic);
      if (topicJacc >= 0.25) {
        return { duplicate: true, reason: `target_topic_overlap:${topicJacc.toFixed(2)}` };
      }
    }
  }

  return { duplicate: false, reason: '' };
}

export function computeConsolidationCounts(
  proposals: DreamConsolidationProposal[],
): DreamConsolidationCounts {
  let aiProposed = 0;
  let approved = 0;
  let dismissed = 0;
  let staged = 0;
  for (const p of proposals) {
    const st = String(p.status || 'AI_PROPOSED').toUpperCase();
    if (st === 'AI_PROPOSED') aiProposed++;
    else if (st === 'APPROVED' || st === 'APPLIED') approved++;
    else if (st === 'DISMISSED' || st === 'REJECTED') dismissed++;
    else if (st === 'STAGED_BRIEFING') staged++;
  }
  return {
    total: proposals.length,
    ai_proposed: aiProposed,
    approved,
    dismissed,
    staged,
  };
}

export function mergeConsolidationProposals(
  existing: DreamConsolidationProposal[],
  incoming: DreamConsolidationProposal[],
  nowIso: string,
): { proposals: DreamConsolidationProposal[]; added: number; dropped: number } {
  const merged = existing.map((rec) => ({ ...rec }));
  let added = 0;
  let dropped = 0;

  for (const candidate of incoming) {
    if (!candidate || !candidate.id || !hasConcreteEvidence(candidate)) {
      dropped++;
      continue;
    }

    const match = merged.find((ex) => isDuplicateProposal(candidate, ex).duplicate);
    if (match) {
      dropped++;
      const status = String(match.status || 'AI_PROPOSED').toUpperCase();
      if (!DECIDED_STATUSES.has(status)) {
        match.last_seen_at = nowIso;
        if ((!match.evidence || match.evidence.length === 0) && candidate.evidence?.length) {
          match.evidence = candidate.evidence;
        }
      }
      continue;
    }

    merged.push({
      ...candidate,
      status: 'AI_PROPOSED',
      gate_a_approved: false,
      created_at: candidate.created_at || nowIso,
      last_seen_at: nowIso,
    });
    added++;
  }

  return { proposals: merged, added, dropped };
}

export function readDreamConsolidationsFile(filePath: string): DreamConsolidationsDoc {
  try {
    if (fs.existsSync(filePath)) {
      const parsed = JSON.parse(
        fs.readFileSync(filePath, 'utf8'),
      ) as Partial<DreamConsolidationsDoc>;
      const proposals = Array.isArray(parsed.proposals) ? parsed.proposals : [];
      return {
        version: typeof parsed.version === 'number' ? parsed.version : 1,
        updated_at: typeof parsed.updated_at === 'string' ? parsed.updated_at : null,
        model: typeof parsed.model === 'string' ? parsed.model : null,
        editorial_state: typeof parsed.editorial_state === 'string' ? parsed.editorial_state : 'AI_PROPOSED',
        auto_apply: Boolean(parsed.auto_apply),
        audit_summary: typeof parsed.audit_summary === 'string' ? parsed.audit_summary : '',
        inputs_scanned: parsed.inputs_scanned,
        counts: computeConsolidationCounts(proposals),
        proposals,
      };
    }
  } catch {
    // fallback empty
  }
  return {
    version: 1,
    updated_at: null,
    model: null,
    editorial_state: 'AI_PROPOSED',
    auto_apply: false,
    audit_summary: '',
    counts: { total: 0, ai_proposed: 0, approved: 0, dismissed: 0, staged: 0 },
    proposals: [],
  };
}

export function readDreamRunReceipts(filePath: string): DreamRunReceipt[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf8');
    const out: DreamRunReceipt[] = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as Partial<DreamRunReceipt>;
        if (!parsed || typeof parsed !== 'object') continue;
        if (typeof parsed.timestamp !== 'string' || !parsed.timestamp.trim()) continue;
        const tsMs = Date.parse(parsed.timestamp);
        if (!Number.isFinite(tsMs)) continue;
        if (parsed.tool && parsed.tool !== 'aletheia-dream') continue;
        out.push({
          timestamp: parsed.timestamp.trim(),
          tool: parsed.tool,
          dream_path: typeof parsed.dream_path === 'string' ? parsed.dream_path : undefined,
          consolidations_added:
            typeof parsed.consolidations_added === 'number' && Number.isFinite(parsed.consolidations_added)
              ? parsed.consolidations_added
              : undefined,
          consolidations_total:
            typeof parsed.consolidations_total === 'number' && Number.isFinite(parsed.consolidations_total)
              ? parsed.consolidations_total
              : undefined,
          rules_added:
            typeof parsed.rules_added === 'number' && Number.isFinite(parsed.rules_added)
              ? parsed.rules_added
              : undefined,
          debby_nominations:
            typeof parsed.debby_nominations === 'number' && Number.isFinite(parsed.debby_nominations)
              ? parsed.debby_nominations
              : undefined,
          sessions_swept: Array.isArray(parsed.sessions_swept) ? parsed.sessions_swept.map(String) : undefined,
          sources_swept: Array.isArray(parsed.sources_swept) ? parsed.sources_swept.map(String) : undefined,
          usage: parsed.usage && typeof parsed.usage === 'object' ? parsed.usage : undefined,
        });
      } catch {
        // skip malformed jsonl line
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function computeDreamOverviewSummary(
  doc: DreamConsolidationsDoc,
  receipts: DreamRunReceipt[],
  nowMs = Date.now(),
): DreamOverviewSummary {
  const counts = computeConsolidationCounts(doc.proposals || []);
  const windowStartMs = nowMs - 24 * 60 * 60 * 1000;
  const windowEndMs = nowMs + 60_000;

  let lastRunMs = -Infinity;
  let lastSuccessfulRunAt: string | null = null;
  let runs24h = 0;
  let additions24h = 0;

  for (const r of receipts) {
    const tsMs = Date.parse(r.timestamp);
    if (!Number.isFinite(tsMs)) continue;
    if (tsMs > lastRunMs) {
      lastRunMs = tsMs;
      lastSuccessfulRunAt = r.timestamp;
    }
    if (tsMs >= windowStartMs && tsMs <= windowEndMs) {
      runs24h += 1;
      if (typeof r.consolidations_added === 'number' && Number.isFinite(r.consolidations_added) && r.consolidations_added > 0) {
        additions24h += r.consolidations_added;
      }
    }
  }

  return {
    last_successful_run_at: lastSuccessfulRunAt,
    runs_24h: runs24h,
    additions_24h: additions24h,
    retained_runs_count: receipts.length,
    pending_count: counts.ai_proposed,
    approved_count: counts.approved,
    dismissed_count: counts.dismissed,
    staged_count: counts.staged,
    total_proposals: counts.total,
  };
}

export function writeDreamConsolidationsFileAtomic(
  filePath: string,
  doc: DreamConsolidationsDoc,
): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, filePath);
}
