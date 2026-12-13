import OpenAI from 'openai';
import type { ChatCompletionMessageParam, ChatCompletionTool } from 'openai/resources/chat/completions';
import { NextRequest, NextResponse } from 'next/server';
import { requireAiProxy } from '../../lib/aiProxy';
import { WIDGET_BUILDER_SYSTEM, toolCatalogueText } from '../../lib/widgetBuilderPrompt';
import { searchDuckDuckGoHtml } from '../../lib/ddg-html-search';
import { pageForModel, safeFetch } from '../../lib/server/webFetch';
import { webLookup } from '../../lib/server/webLookup';
import type { AiProxy } from '../../lib/aiProxy';

/**
 * The widget builder: a model that only ever writes HUD widgets. It can search
 * the web and test endpoints before it writes, so the widget is coded against
 * a data source it has actually seen respond. The voice agent describes what
 * is wanted; this returns a self-contained widget the client runs sandboxed.
 */
const BUILDER_MODEL = 'gpt-4.1';
const MAX_TOOL_ROUNDS = 8;
const MAX_REVISIONS = 2;

const RESEARCH_TOOLS: ChatCompletionTool[] = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web. Returns titles, URLs and snippets.',
      parameters: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
  },
  {
    type: 'function',
    function: {
      name: 'http_get',
      description: 'GET a public URL and return the start of the response (JSON as-is, HTML as readable text). Use it to verify an API or page before coding against it.',
      parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] },
    },
  },
];

async function runResearchTool(name: string, rawArgs: string): Promise<string> {
  try {
    const args = JSON.parse(rawArgs || '{}') as { query?: string; url?: string };
    if (name === 'web_search') {
      const results = await searchDuckDuckGoHtml(String(args.query ?? ''), 8);
      return results.length
        ? results.map((r, i) => `[${i + 1}] ${r.title}\n${r.url}\n${r.snippet}`).join('\n\n')
        : 'No results.';
    }
    if (name === 'http_get') {
      return pageForModel(await safeFetch(String(args.url ?? '')), 6000);
    }
    return `Unknown tool ${name}.`;
  } catch (err) {
    return `Error: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** Things a finished widget must not contain. Returns the problem, or null. */
function qualityProblem(html: string, request: string): string | null {
  const visible = html.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '');
  if (/\b(demo|mock(ed)?|fake|dummy|sample data|lorem ipsum)\b/i.test(visible) || /(?<![:.\w-])placeholder(?!\s*=|-)/i.test(visible.replace(/placeholder\s*:/gi, ''))) {
    return 'The widget contains demo/mock/placeholder data or labels. Replace it with a real live source (see "Getting real data") and remove those words.';
  }
  if (/coingecko/i.test(html) && !/\b(crypto|bitcoin|btc|eth|ethereum|coin|token|solana|doge)\b/i.test(request)) {
    return 'The widget reuses the crypto example\'s data source, which has nothing to do with the request. Find the right source for what was asked.';
  }
  if (
    /(?:^|[\s;{"'])(?:color|fill|stroke|background(?:-color)?)\s*[:=]\s*['"]?\s*(?:#000(?:000)?\b|#111(?:111)?\b|#222(?:222)?\b|#333(?:333)?\b|black\b|rgba?\(\s*0\s*,\s*0\s*,\s*0\s*[,)])/i.test(visible) ||
    /['"](?:fill|stroke|color)['"]\s*,\s*['"](?:#000(?:000)?|black|#111|#222|#333)['"]/i.test(visible)
  ) {
    return 'The widget uses black/dark colours for text, lines or backgrounds. Everything must be light on the dark glass: text in --ink/--ink-dim, lines in the accent, amber only as a sparing secondary.';
  }
  if (/(finance\.yahoo\.com|query[12]\.finance|api\.nasdaq\.com|google\.com\/finance|marketwatch\.com|investing\.com)/i.test(visible.replace(/<a\b[^>]*>/gi, ''))) {
    return 'The widget fetches a finance site directly; those rate-limit (HTTP 429) and block. Use jarvis.api(\'stocks\', {symbols, range}) — it returns quotes and history from two providers with caching.';
  }
  if (/(amazon|bestbuy|newegg|walmart|ebay|target)\.com/i.test(visible.replace(/<a\b[^>]*>/gi, ''))) {
    return 'The widget fetches big retailer sites, which block automated requests. Use jarvis.api(\'lookup\') for product prices instead.';
  }
  if (/\b(localStorage|alert\(|confirm\(|prompt\()/.test(visible)) {
    return 'The widget uses localStorage/alert/confirm/prompt, which do not work in the sandbox. Use jarvis.storage / jarvis.notify.';
  }
  return null;
}

/**
 * Checks the data sources the finished widget actually uses: every literal
 * URL it will request must answer, and every web lookup must return data.
 * The model is told to verify sources but does not always; this is the check
 * that holds. Lookups run here also warm the cache for the widget's first load.
 */
async function sourceProblems(html: string, proxy: AiProxy): Promise<string[]> {
  const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join('\n');
  const urls = [...new Set([...scripts.matchAll(/['"`](https?:\/\/[^'"`\s$]+)['"`]?/g)].map((m) => m[1]))]
    .filter((u) => !/fonts\.(googleapis|gstatic)\.com|cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com/.test(u))
    .slice(0, 6);
  const partial = (u: string) => /[=/?&]$/.test(u);

  const urlChecks = urls.map(async (u) => {
    try {
      const page = await safeFetch(u);
      if (page.status >= 500 || page.status === 401 || page.status === 403) return `${u} answered HTTP ${page.status} (blocked or down).`;
      if (page.status === 404 && !partial(u)) return `${u} answered HTTP 404 (does not exist).`;
      if (page.status === 429) return `${u} answered HTTP 429 (rate limited) — it will fail for the user too.`;
      return null;
    } catch (err) {
      return `${u} could not be reached: ${err instanceof Error ? err.message : String(err)}.`;
    }
  });

  const lookups = [...scripts.matchAll(/jarvis\.api\(\s*['"]lookup['"]\s*,\s*\{([\s\S]{0,800}?)\}\s*\)/g)]
    .map((m) => {
      const query = m[1].match(/query\s*:\s*(['"`])((?:(?!\1).)+)\1/)?.[2];
      const fields = m[1].match(/fields\s*:\s*(['"`])((?:(?!\1)[\s\S])+)\1/)?.[2];
      return query && !query.includes('${') ? { query, fields } : null;
    })
    .filter((x): x is { query: string; fields: string | undefined } => !!x)
    .slice(0, 2);
  const lookupChecks = lookups.map(async ({ query, fields }) => {
    try {
      const r = await webLookup(proxy, query, fields);
      if (r.answer == null) return `jarvis.api('lookup') for "${query}" found nothing (${r.note ?? 'no answer'}). Rephrase the query to something the web states plainly, or use another source.`;
      return null;
    } catch (err) {
      return `jarvis.api('lookup') for "${query}" failed: ${err instanceof Error ? err.message : String(err)}.`;
    }
  });

  return (await Promise.all([...urlChecks, ...lookupChecks])).filter((x): x is string => !!x);
}

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      description?: unknown;
      name?: unknown;
      previous_html?: unknown;
      change?: unknown;
      tools?: unknown;
    };

    const description = clip(body.description, 4000);
    const name = clip(body.name, 80);
    const previous = clip(body.previous_html, 60000);
    const change = clip(body.change, 3000);
    const tools = Array.isArray(body.tools)
      ? (body.tools as Array<{ name?: unknown; description?: unknown; parameters?: unknown }>)
        .filter((t) => typeof t?.name === 'string')
        .map((t) => ({ name: String(t.name), description: String(t.description ?? ''), parameters: t.parameters }))
      : [];

    if (!description && !change) {
      return NextResponse.json({ error: 'Describe the widget to build.' }, { status: 400 });
    }

    const bridge = requireAiProxy();
    if (!bridge.ok) return NextResponse.json({ error: bridge.error }, { status: bridge.status });

    const request = previous
      ? [
        `Widget: ${name || 'Custom widget'}`,
        `Original request: ${description}`,
        `Change requested: ${change || 'Improve it.'}`,
        'Current code (html field):',
        previous,
      ].join('\n\n')
      : [
        `Build this widget: ${description}`,
        name ? `Name it: ${name}` : '',
        `Today is ${new Date().toDateString()}.`,
      ].filter(Boolean).join('\n\n');

    const client = new OpenAI(bridge.proxy);
    const messages: ChatCompletionMessageParam[] = [
      { role: 'system', content: WIDGET_BUILDER_SYSTEM },
      { role: 'system', content: `# Jarvis tool catalogue (for jarvis.call)\n${toolCatalogueText(tools)}` },
      { role: 'user', content: request },
    ];

    let rounds = 0;
    let revisions = 0;
    for (;;) {
      const allowTools = rounds < MAX_TOOL_ROUNDS;
      const completion = await client.chat.completions.create({
        model: BUILDER_MODEL,
        temperature: 0.3,
        max_completion_tokens: 12000,
        response_format: { type: 'json_object' },
        messages,
        ...(allowTools ? { tools: RESEARCH_TOOLS, tool_choice: 'auto' as const } : {}),
      });
      const msg = completion.choices[0]?.message;
      if (!msg) return NextResponse.json({ error: 'The builder returned nothing.' }, { status: 502 });

      if (msg.tool_calls?.length) {
        rounds++;
        messages.push(msg);
        const results = await Promise.all(msg.tool_calls.map(async (call) => ({
          id: call.id,
          content: call.type === 'function'
            ? await runResearchTool(call.function.name, call.function.arguments)
            : 'Unsupported tool call.',
        })));
        for (const r of results) messages.push({ role: 'tool', tool_call_id: r.id, content: r.content });
        if (rounds === MAX_TOOL_ROUNDS) {
          messages.push({ role: 'user', content: 'Research is over. Reply now with the final JSON widget.' });
        }
        continue;
      }

      const raw = msg.content?.trim() ?? '';
      let parsed: { name?: unknown; width?: unknown; height?: unknown; html?: unknown; frame?: unknown };
      try {
        parsed = JSON.parse(raw);
      } catch {
        return NextResponse.json({ error: 'The builder returned something that was not a widget. Try again.' }, { status: 502 });
      }
      const html = typeof parsed.html === 'string' ? parsed.html.trim() : '';
      if (!html) return NextResponse.json({ error: 'The builder returned an empty widget.' }, { status: 502 });

      let problem = qualityProblem(html, `${description} ${change}`);
      if (!problem && revisions < MAX_REVISIONS) {
        const broken = await sourceProblems(html, bridge.proxy);
        if (broken.length) {
          problem = `I tested the data sources your widget uses and these failed:\n- ${broken.join('\n- ')}\nFind working sources (verify them with http_get) and fix the code.`;
        }
      }
      if (problem && revisions < MAX_REVISIONS) {
        revisions++;
        messages.push({ role: 'assistant', content: raw });
        messages.push({ role: 'user', content: `Rejected: ${problem} Use your tools if you need a different source, then reply with the complete corrected JSON.` });
        rounds = Math.min(rounds, MAX_TOOL_ROUNDS - 3);
        continue;
      }

      return NextResponse.json({
        name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 60) : name || 'Custom widget',
        width: Number(parsed.width) || 340,
        height: Number(parsed.height) || 300,
        frame: ['card', 'bare', 'panel', 'media'].includes(String(parsed.frame)) ? String(parsed.frame) : 'card',
        html,
        research_steps: rounds,
        ...(problem ? { warning: problem } : {}),
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Widget build failed.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
