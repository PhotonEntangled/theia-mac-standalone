import fs from 'fs';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { requireAiProxy } from '../../lib/aiProxy';
import { respond } from '../../lib/server/models';

/**
 * Prose. The voice agent stays conversational; anything the user wants written
 * (an email, a reply, a document, a post) is handed here with the request and
 * the source material, and written by the writing model in the user's own voice.
 *
 * "In the user's own voice" comes from what Jarvis remembers about them: how
 * they sign off, what they are called, who they work with, and any tone they
 * have asked for. Those memories are read straight from the local memory store
 * so the voice agent does not have to remember to pass them.
 */

type Destination = 'draft' | 'document' | 'none';

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function destinationOf(value: unknown): Destination {
  return value === 'draft' || value === 'document' ? value : 'none';
}

function splitLabel(raw: string, label: string): { heading: string; body: string } {
  const match = raw.match(new RegExp(`^${label}:\\s*(.+)\\n+([\\s\\S]+)$`, 'i'));
  if (!match) return { heading: '', body: raw.trim() };
  return { heading: match[1].trim().replace(/^["']|["']$/g, ''), body: match[2].trim() };
}

// ── What Jarvis knows about how this person writes ──────────────────────────

interface MemoryEntry { text: string; category: string; importance: number }

const STYLE = /\b(writ|email|e-mail|tone|style|sign|signature|voice|formal|casual|call me|name is|my name|prefer|title|role|work(s)? (at|for)|company|job|boss|team|colleague|client|wife|husband|partner)/i;

function writerNotes(accountId: string): string[] {
  try {
    const file = path.join(process.env.JARVIS_DATA_DIR || process.cwd(), 'jarvis-memory.json');
    if (!fs.existsSync(file)) return [];
    const all = JSON.parse(fs.readFileSync(file, 'utf-8')) as Record<string, MemoryEntry[]>;
    const entries = all[accountId] ?? all.default ?? [];
    return entries
      .filter((entry) => entry && typeof entry.text === 'string' && (STYLE.test(entry.text) || /prefer|identity|profile|work/i.test(entry.category ?? '')))
      .sort((a, b) => (b.importance ?? 0) - (a.importance ?? 0))
      .slice(0, 15)
      .map((entry) => entry.text.trim().slice(0, 300));
  } catch {
    return [];
  }
}

const CRAFT = [
  'You are a sharp ghostwriter. You write for the user, as the user. You are not talking to them.',
  'Write the way a capable, specific person actually writes, not the way an assistant does:',
  '- Lead with the point. The first sentence says why this exists.',
  '- Be concrete: use the real names, dates, numbers and details from the request and context. Specifics beat adjectives.',
  '- Match the register to the reader and the material: a quick note to a teammate is short and loose; a note to a client is warm and exact. Mirror the tone of the email being replied to.',
  '- Vary sentence length. Short paragraphs. Plain words.',
  '- Cut filler and stock phrases: no "I hope this email finds you well", "I wanted to reach out", "Please don\'t hesitate", "I trust this helps", "Thank you for your time and consideration", no "delve", no "excited to", no throat-clearing, no summary of what you just said.',
  '- Make the next step obvious when there is one: what you need, from whom, by when.',
  '- Sound like a person with opinions when the request calls for one. Do not hedge everything.',
  'Use the context as source material. Never invent names, dates, amounts, commitments or events the request and context do not support; where a fact is missing, write around it rather than making it up.',
].join('\n');

export async function POST(req: NextRequest) {
  try {
    const body = await req.json() as {
      instruction?: unknown;
      context?: unknown;
      destination?: unknown;
      subject?: unknown;
      title?: unknown;
      accountId?: unknown;
    };

    const instruction = clip(body.instruction, 4000);
    const context = clip(body.context, 20000);
    const destination = destinationOf(body.destination);
    const subjectHint = clip(body.subject, 200);
    const titleHint = clip(body.title, 200);
    const accountId = clip(body.accountId, 64).toLowerCase() || 'default';

    if (!instruction) {
      return NextResponse.json({ error: 'Say what should be written.' }, { status: 400 });
    }

    const bridge = requireAiProxy();
    if (!bridge.ok) {
      return NextResponse.json({ error: bridge.error }, { status: bridge.status });
    }

    const form = destination === 'draft'
      ? 'an email the user will send. First line must be "Subject: ..." (specific, under 8 words) and the rest is only the email body. Write in the first person as the user. No note to the user, no "here is a draft". Sign off the way the notes say the user signs off; if they say nothing, end with the user\'s first name if you know it, otherwise no name.'
      : destination === 'document'
        ? 'a Google Doc. First line must be "Title: ..." and the rest is the document in Markdown, with headings where they help a reader scan. No preamble.'
        : 'the finished piece and nothing else. No preamble, no quotation marks around the whole piece, and no offer to revise it.';

    const notes = writerNotes(accountId);
    const instructions = [
      CRAFT,
      notes.length > 0
        ? `What you know about the user (use it to sound like them; never mention these notes):\n${notes.map((n) => `- ${n}`).join('\n')}`
        : '',
      `Write ${form}`,
    ].filter(Boolean).join('\n\n');

    const { text: raw } = await respond(bridge.proxy, 'writing', {
      instructions,
      input: [
        `Request:\n${instruction}`,
        subjectHint ? `Subject hint: ${subjectHint}` : '',
        titleHint ? `Title hint: ${titleHint}` : '',
        context ? `Context:\n${context}` : 'Context: none. Do not invent specific facts to fill the gap.',
      ].filter(Boolean).join('\n\n'),
      maxOutputTokens: destination === 'document' ? 6000 : 3000,
    });

    if (!raw) {
      return NextResponse.json({ error: 'The writing model returned nothing.' }, { status: 502 });
    }

    if (destination === 'draft') {
      const split = splitLabel(raw, 'Subject');
      return NextResponse.json({ text: split.body || raw, subject: split.heading || subjectHint });
    }
    if (destination === 'document') {
      const split = splitLabel(raw, 'Title');
      return NextResponse.json({ text: split.body || raw, title: split.heading || titleHint });
    }
    return NextResponse.json({ text: raw });
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Writing failed.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
