import { NextRequest, NextResponse } from 'next/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const DEFAULT_PROXY = 'http://127.0.0.1:30190/api/aletheia/v1';

export interface TriageMustKnow {
  code: string;
  point: string;
  severity: 'high' | 'medium' | 'info';
  sourceQuote: string;
}

export interface TriageItem {
  code: string;
  title: string;
  impact: string;
  effort: 'quick' | 'medium' | 'deep';
  needsDecision: boolean;
  sourceQuote: string;
  goalPrompt: string;
}

export interface ExecutiveBriefPayload {
  id: string;
  createdAt: number;
  contextLabel: string;
  bottomLine: string;
  mustKnows: TriageMustKnow[];
  items: TriageItem[];
}

function proxyBase(): string {
  const configured = process.env.JARVIS_AI_PROXY?.trim();
  if (configured) return configured.replace(/\/+$/, '');
  return DEFAULT_PROXY;
}

function authHeaders(): Record<string, string> {
  const token = process.env.ALETHEIA_AUTH_TOKEN?.trim() || process.env.JARVIS_AI_PROXY_SECRET?.trim();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

function heuristicFallback(text: string, contextLabel: string): ExecutiveBriefPayload {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  const bullets = lines.filter((l) => /^([-*•]|\d+[.)])\s+/.test(l)).map((l) => l.replace(/^([-*•]|\d+[.)])\s+/, ''));
  const sentences = text.replace(/\s+/g, ' ').split(/(?<=[.!?])\s+/).filter(Boolean);
  const bottomLine = (sentences[0] || text.slice(0, 160)).slice(0, 220);

  const riskLines = lines.filter((l) => /risk|warn|caution|block|cost|break|overwrite|delete|delay|careful|note:/i.test(l));
  const mustKnows: TriageMustKnow[] = riskLines.slice(0, 3).map((line, idx) => ({
    code: `K${idx + 1}`,
    point: line.slice(0, 180),
    severity: /risk|break|delete|block|cost/i.test(line) ? 'high' : 'medium',
    sourceQuote: line.slice(0, 200),
  }));

  const rawItems = (bullets.length > 0 ? bullets : sentences.slice(1)).slice(0, 7);
  const items: TriageItem[] = rawItems.map((line, idx) => ({
    code: `A${idx + 1}`,
    title: line.split(/[:.—-]/)[0].trim().slice(0, 56) || `Action Item ${idx + 1}`,
    impact: line.slice(0, 160),
    effort: 'medium',
    needsDecision: /\?|confirm|choose|approve|option/i.test(line),
    sourceQuote: line.slice(0, 200),
    goalPrompt: line.slice(0, 300),
  }));

  return {
    id: `brief-${Date.now().toString(36)}`,
    createdAt: Date.now(),
    contextLabel,
    bottomLine,
    mustKnows,
    items,
  };
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  try {
    const parsed = JSON.parse(cleaned);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    const start = cleaned.indexOf('{');
    const end = cleaned.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        const parsed = JSON.parse(cleaned.slice(start, end + 1));
        return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function POST(req: NextRequest) {
  let body: { text?: string; contextLabel?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (!text) {
    return NextResponse.json({ ok: false, error: 'text is required' }, { status: 400 });
  }
  const contextLabel = typeof body.contextLabel === 'string' && body.contextLabel.trim()
    ? body.contextLabel.trim().slice(0, 80)
    : 'Message Triage';

  const systemPrompt = [
    'You are an executive decision-triage extractor for a busy founder.',
    'Given a dense message, return ONLY valid JSON (no markdown fences, no prose) with this exact schema:',
    '{',
    '  "bottomLine": "1 concise plain-English sentence summarizing the core ask or situation.",',
    '  "mustKnows": [',
    '    { "code": "K1", "point": "Short risk, caveat, irreversibility, or cost/time trap to know BEFORE accepting.", "severity": "high|medium|info", "sourceQuote": "verbatim short snippet from the input" }',
    '  ],',
    '  "items": [',
    '    { "code": "A1", "title": "3-6 word imperative title", "impact": "1 short plain-English line of what changes", "effort": "quick|medium|deep", "needsDecision": true, "sourceQuote": "verbatim short snippet from the input", "goalPrompt": "clear scoped instruction if the user accepts this item" }',
    '  ]',
    '}',
    'Rules: max 3 mustKnows, max 7 items. Plain English only, zero jargon, zero em-dashes. Every sourceQuote must come verbatim from the input.',
  ].join('\n');

  try {
    const res = await fetch(`${proxyBase()}/chat/completions`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        model: process.env.JARVIS_TRIAGE_MODEL?.trim() || 'qwen/qwen4-35b-a3b',
        temperature: 0.1,
        max_tokens: 1400,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: text.slice(0, 14_000) },
        ],
      }),
      cache: 'no-store',
      signal: AbortSignal.timeout(22_000),
    });

    if (res.ok) {
      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = data.choices?.[0]?.message?.content ?? '';
      const parsed = extractJsonObject(content);
      if (parsed && typeof parsed.bottomLine === 'string') {
        const rawMust = Array.isArray(parsed.mustKnows) ? parsed.mustKnows : [];
        const rawItems = Array.isArray(parsed.items) ? parsed.items : [];
        const brief: ExecutiveBriefPayload = {
          id: `brief-${Date.now().toString(36)}`,
          createdAt: Date.now(),
          contextLabel,
          bottomLine: parsed.bottomLine.trim().slice(0, 260),
          mustKnows: rawMust.slice(0, 3).map((m: Record<string, unknown>, i: number): TriageMustKnow => ({
            code: typeof m.code === 'string' && m.code.trim() ? m.code.trim() : `K${i + 1}`,
            point: String(m.point ?? '').trim().slice(0, 240),
            severity: (m.severity === 'high' || m.severity === 'medium' ? m.severity : 'info') as TriageMustKnow['severity'],
            sourceQuote: String(m.sourceQuote ?? '').trim().slice(0, 220),
          })).filter((m) => m.point.length > 0),
          items: rawItems.slice(0, 7).map((it: Record<string, unknown>, i: number): TriageItem => ({
            code: typeof it.code === 'string' && it.code.trim() ? it.code.trim() : `A${i + 1}`,
            title: String(it.title ?? `Item ${i + 1}`).trim().slice(0, 72),
            impact: String(it.impact ?? '').trim().slice(0, 220),
            effort: (it.effort === 'quick' || it.effort === 'deep' ? it.effort : 'medium') as TriageItem['effort'],
            needsDecision: Boolean(it.needsDecision),
            sourceQuote: String(it.sourceQuote ?? '').trim().slice(0, 220),
            goalPrompt: String(it.goalPrompt ?? it.title ?? '').trim().slice(0, 360),
          })).filter((it) => it.title.length > 0),
        };
        return NextResponse.json({ ok: true, brief, mode: 'llm' });
      }
    }
  } catch {
    /* fall through to deterministic heuristic */
  }

  return NextResponse.json({
    ok: true,
    brief: heuristicFallback(text, contextLabel),
    mode: 'heuristic',
  });
}
