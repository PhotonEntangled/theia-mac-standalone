import type { JarvisFunction } from './functions';

/** The memory bucket in use, so the writer can sound like this person. Mirrors getMemoryAccountId() without importing it (functions.ts imports this file). */
function memoryAccount(): string {
  try {
    const raw = typeof window === 'undefined' ? null : localStorage.getItem('jarvis_settings');
    const id = raw ? (JSON.parse(raw) as { memoryAccountId?: unknown }).memoryAccountId : null;
    return typeof id === 'string' && id.trim() ? id.trim().toLowerCase() : 'default';
  } catch {
    return 'default';
  }
}

/**
 * High-level voice tools. Each one calls the account server, which picks the
 * Composio action and the signed-in user's connection. Sending and creating
 * events stop for a yes before anything is written.
 *
 * The server always knows the live connection state, so the descriptions tell
 * the agent to call first and let the tool say if something is missing.
 */

async function act(action: string, args: Record<string, unknown>): Promise<unknown> {
  try {
    const res = await fetch('/api/integrations/act', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, args }),
    });
    const data = await res.json().catch(() => null) as { error?: string } | null;
    if (!res.ok) return { error: data?.error ?? 'That app action failed.' };
    return data;
  } catch (error) {
    return { error: error instanceof Error ? error.message : 'Could not reach Jarvis.' };
  }
}

/**
 * The "# Connected apps" section of Jarvis's instructions. Used when the user
 * has replaced the prompt with their own.
 */
export const CONNECTED_APPS_PROMPT = `# Connected apps — email, calendar, and more
The user signs in to outside apps once in Settings → Connect. This is what is connected right now:
{{connected_skills}}

Use these on your own, without being asked to:
- Email: for anything about the user's email ("my last email", "anything from Sam", "unread mail", "did they reply"), call search_email straight away. Latest email: search_email with an empty query and max_results 1. Say who it is from, the subject, and the gist in one or two sentences. Call read_email with the message_id for the full text.
- Calendar: when Google Calendar is connected, questions about their schedule go to list_calendar_events. Build time_min and time_max from the current time, in RFC3339 with the offset. Leave both out for the next seven days. calendar_command only drives the Jarvis calendar page.
- Writing: for an email draft, a reply, a Google Doc, or any prose longer than a sentence, call compose_writing. Do not write that prose yourself. Put the user's request in instruction. Put source material in context, including the previous email from read_email when they are replying. destination "draft" saves a Gmail draft, "document" creates a Google Doc, "none" just returns the text. Pass to when saving a draft. The writing model produces the words. Do not rewrite them.
- Any other connected app: call list_app_skills with its toolkit to get the exact skill ids and arguments, then call app_skill.
- Never say you cannot reach an app, or tell the user to connect it, before you have called the tool. The tool knows the live connection state. The list above can be a few minutes old.
- If a tool says a skill is switched off, tell the user they can turn it on in Settings → Connect, and stop there.
- Sending, creating, and deleting: the first call returns a preview. Read it out, wait for a clear yes, then call again with confirmed set to true.`;

function savedError(value: unknown): string | null {
  if (!value || typeof value !== 'object') return null;
  const error = (value as { error?: unknown }).error;
  return typeof error === 'string' && error ? error : null;
}

export const COMPOSIO_FUNCTIONS: JarvisFunction[] = [
  {
    name: 'compose_writing',
    label: 'Write',
    description: 'Have a writing model draft an email, a document, or other prose',
    responseTimeoutSecs: 60,
    tool: {
      type: 'function',
      name: 'compose_writing',
      description:
        'Have the writing model write any prose (email, reply, Google Doc, post); never write it yourself. ' +
        'destination: draft saves a Gmail draft (needs to), document creates a Google Doc, none returns the text. ' +
        'Do not rewrite what it returns.',
      parameters: {
        type: 'object',
        properties: {
          instruction: { type: 'string', description: 'What to write, in the user\'s words.' },
          context: { type: 'string', description: 'Source material, e.g. the full email being replied to.' },
          destination: { type: 'string', description: 'draft, document, or none.' },
          to: { type: 'string', description: 'Recipient email, for a draft.' },
          subject: { type: 'string', description: 'Optional subject hint.' },
          title: { type: 'string', description: 'Optional document title hint.' },
        },
        required: ['instruction'],
      },
    },
    handler: async (args) => {
      const instruction = typeof args.instruction === 'string' ? args.instruction.trim() : '';
      const context = typeof args.context === 'string' ? args.context.trim() : '';
      const destination = args.destination === 'draft' || args.destination === 'document' ? args.destination : 'none';
      const to = typeof args.to === 'string' ? args.to.trim() : '';
      const subjectHint = typeof args.subject === 'string' ? args.subject.trim() : '';
      const titleHint = typeof args.title === 'string' ? args.title.trim() : '';
      if (!instruction) return { error: 'Say what should be written.' };

      let written: { text?: string; subject?: string; title?: string; error?: string };
      try {
        const res = await fetch('/api/writing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ instruction, context, destination, subject: subjectHint, title: titleHint, accountId: memoryAccount() }),
        });
        written = await res.json() as typeof written;
        if (!res.ok || !written.text) return { error: written.error ?? 'The writing model did not return anything.' };
      } catch (error) {
        return { error: error instanceof Error ? error.message : 'Could not reach the writing model.' };
      }

      const text = written.text ?? '';
      if (!text) return { error: 'The writing model did not return anything.' };
      const subject = written.subject || subjectHint || 'Draft';
      const title = written.title || titleHint || 'Untitled';

      if (destination === 'draft') {
        if (!to.includes('@')) {
          return {
            success: true,
            saved: false,
            subject,
            text,
            instruction: 'The email is written, but there is no recipient yet. Ask for the address, then call compose_writing again with destination draft, that address, and the same instruction and context. Do not rewrite the text.',
          };
        }
        const error = savedError(await act('create_email_draft', { to, subject, body: text }));
        if (error) {
          return {
            success: true,
            saved: false,
            subject,
            text,
            error,
            instruction: 'The email was written but not saved. Tell the user why. Offer to read it. Do not rewrite it.',
          };
        }
        return {
          success: true,
          saved: true,
          to,
          subject,
          text,
          instruction: 'Saved a Gmail draft with this exact text. Tell the user the recipient and subject. Do not rewrite it. Read it aloud only if they ask.',
        };
      }

      if (destination === 'document') {
        const error = savedError(await act('create_document', { title, markdown: text }));
        if (error) {
          return {
            success: true,
            saved: false,
            title,
            text,
            error,
            instruction: 'The document was written but not saved. Tell the user why. Offer to read it. Do not rewrite it.',
          };
        }
        return {
          success: true,
          saved: true,
          title,
          text,
          instruction: 'Created a Google Doc with this exact text. Tell the user the title. Do not rewrite it. Read it aloud only if they ask.',
        };
      }

      return {
        success: true,
        saved: false,
        text,
        instruction: 'This is the finished writing. Use it as the user asked. Do not rewrite it.',
      };
    },
  },
  {
    name: 'search_email',
    label: 'Search Email',
    description: 'Find emails in the connected Gmail account',
    tool: {
      type: 'function',
      name: 'search_email',
      description:
        'Search or list Gmail. Latest email: empty query, max_results 1. Supports from:, subject:, is:unread, after:YYYY/MM/DD.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Gmail search query. Empty lists the newest mail.' },
          max_results: { type: 'number', description: 'How many messages to return, 1 to 10.' },
        },
      },
    },
    handler: (args) => act('search_email', args),
  },
  {
    name: 'read_email',
    label: 'Read Email',
    description: 'Read one email from the connected Gmail account',
    tool: {
      type: 'function',
      name: 'read_email',
      description: 'Get one Gmail message\'s full text by the message_id from search_email.',
      parameters: {
        type: 'object',
        properties: {
          message_id: { type: 'string', description: 'message_id from search_email.' },
        },
        required: ['message_id'],
      },
    },
    handler: (args) => act('read_email', args),
  },
  {
    name: 'create_email_draft',
    label: 'Draft Email',
    description: 'Save an email draft without sending it',
    tool: {
      type: 'function',
      name: 'create_email_draft',
      description:
        'Save a Gmail draft (does not send). Prefer compose_writing when the text still needs writing. Never invent an address.',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: 'Recipient email.' },
          subject: { type: 'string', description: 'Subject.' },
          body: { type: 'string', description: 'Body.' },
        },
        required: ['to', 'subject', 'body'],
      },
    },
    handler: (args) => act('create_email_draft', args),
  },
  {
    name: 'send_email',
    label: 'Send Email',
    description: 'Send an email from the connected Gmail account after the user agrees',
    tool: {
      type: 'function',
      name: 'send_email',
      description:
        'Send from the user\'s Gmail. Call without confirmed, read the preview aloud and ask; call again with confirmed true only after a clear yes. Never invent an address.',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', description: 'Recipient email.' },
          subject: { type: 'string', description: 'Subject.' },
          body: { type: 'string', description: 'Body.' },
          confirmed: { type: 'boolean', description: 'True only after the user approved this email.' },
        },
        required: ['to', 'subject', 'body'],
      },
    },
    handler: (args) => act('send_email', args),
  },
  {
    name: 'list_calendar_events',
    label: 'List Calendar',
    description: 'List events on the connected Google Calendar',
    tool: {
      type: 'function',
      name: 'list_calendar_events',
      description:
        'List Google Calendar events for schedule questions. Times are RFC3339 with offset, e.g. 2026-10-16T00:00:00-05:00; omit both for the next 7 days.',
      parameters: {
        type: 'object',
        properties: {
          time_min: { type: 'string', description: 'Start of the window, RFC3339.' },
          time_max: { type: 'string', description: 'End of the window, RFC3339.' },
          query: { type: 'string', description: 'Optional text to match.' },
        },
      },
    },
    handler: (args) => act('list_calendar_events', args),
  },
  {
    name: 'create_calendar_event',
    label: 'Create Event',
    description: 'Add a Google Calendar event after the user agrees',
    tool: {
      type: 'function',
      name: 'create_calendar_event',
      description:
        'Add a Google Calendar event, times YYYY-MM-DDTHH:MM:SS local. Call without confirmed, read the preview and ask; confirmed true only after a clear yes.',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: 'Event title.' },
          start: { type: 'string', description: 'Start, YYYY-MM-DDTHH:MM:SS.' },
          end: { type: 'string', description: 'End, YYYY-MM-DDTHH:MM:SS.' },
          confirmed: { type: 'boolean', description: 'True only after the user approved it.' },
        },
        required: ['summary', 'start', 'end'],
      },
    },
    handler: (args) => act('create_calendar_event', args),
  },
  {
    name: 'list_app_skills',
    label: 'List App Skills',
    description: 'See which connected-app skills are on, with their arguments',
    tool: {
      type: 'function',
      name: 'list_app_skills',
      description:
        'List connected apps and their enabled skills; pass toolkit to get skill arguments. Call before app_skill.',
      parameters: {
        type: 'object',
        properties: {
          toolkit: { type: 'string', description: 'Optional app slug, e.g. github.' },
        },
      },
    },
    handler: (args) => act('list_app_skills', args),
  },
  {
    name: 'app_skill',
    label: 'App Skill',
    description: 'Run an enabled skill on a connected app',
    tool: {
      type: 'function',
      name: 'app_skill',
      description:
        'Run a skill on a connected app other than Gmail or Calendar, with the id and arguments from list_app_skills. ' +
        'Write or delete skills: call without confirmed, tell the user, then confirmed true after a clear yes.',
      parameters: {
        type: 'object',
        properties: {
          toolkit: { type: 'string', description: 'App slug, e.g. slack.' },
          skill: { type: 'string', description: 'Skill id from list_app_skills.' },
          arguments: { type: 'string', description: 'JSON object of arguments.' },
          confirmed: { type: 'boolean', description: 'True only after the user approved.' },
        },
        required: ['toolkit', 'skill'],
      },
    },
    handler: (args) => act('app_skill', args),
  },
];
