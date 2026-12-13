import fs from 'node:fs';
import path from 'node:path';
import { Type } from '@earendil-works/pi-ai';
import { defineExtension, defineTool, section } from '@earendil-works/pi-durable';
import { createBashTool, createEditTool, createReadTool, createWriteTool } from '@earendil-works/pi-durable/tools';
import { ApprovalBroker, classifyBashCommand, isPathWithinRoot } from './approvals.js';

export interface CodingPlanStep {
  step: string;
  status: 'pending' | 'inProgress' | 'completed';
}

export function renderSessionPlanMarkdown(input: {
  task?: string;
  steps: CodingPlanStep[];
  notes?: string;
  updatedAtIso?: string;
}): string {
  const lines = [
    '# Session Plan',
    '',
    `- **updatedAt:** ${input.updatedAtIso || new Date().toISOString()}`,
    ...(input.task?.trim() ? ['', '## Task', input.task.trim()] : []),
    '',
    '## Steps',
    ...input.steps.map((s) => {
      const box = s.status === 'completed' ? 'x' : s.status === 'inProgress' ? '~' : ' ';
      return `- [${box}] ${s.step}`;
    }),
    ...(input.notes?.trim() ? ['', '## Notes', input.notes.trim()] : []),
    '',
  ];
  return lines.join('\n');
}

const SECRET_ENV_RE = /(?:SECRET|TOKEN|KEY|PASSWORD|PASS|AUTH|CREDENTIAL|COOKIE|PRIVATE)/i;
const SAFE_PREFIX_RE = /^(?:PATH|PATHEXT|SYSTEMROOT|COMSPEC|TEMP|TMP|USERPROFILE|HOME|APPDATA|LOCALAPPDATA|PROGRAMFILES|PROGRAMFILES\(X86\)|COMMONPROGRAMFILES|WINDIR|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|LANG|TERM|GIT_TERMINAL_PROMPT|CAD_[A-Z0-9_]+|NODE_ENV|OPENSCAD[A-Z0-9_]*)$/i;

export function buildSafeWindowsEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const nodeEnv =
    sourceEnv.NODE_ENV === 'development' || sourceEnv.NODE_ENV === 'test'
      ? sourceEnv.NODE_ENV
      : 'production';
  const out: NodeJS.ProcessEnv = { NODE_ENV: nodeEnv };
  for (const [k, v] of Object.entries(sourceEnv)) {
    if (typeof v !== 'string') continue;
    if (k === 'NODE_ENV') continue;
    if (k.toUpperCase() === 'PATHEXT' || SAFE_PREFIX_RE.test(k)) {
      if (!SECRET_ENV_RE.test(k)) out[k] = v;
    }
  }
  out.GIT_TERMINAL_PROMPT = '0';
  return out;
}

export function createJarvisCodingExtension(opts: {
  cwd: string;
  systemPrompt?: string;
  approvals: ApprovalBroker;
  safeEnv: NodeJS.ProcessEnv;
  planFilePath?: string;
  onPlanUpdate?: (steps: CodingPlanStep[], markdown: string, planPath: string) => void;
}) {
  const baseWrite = createWriteTool();
  const writeTool: typeof baseWrite = {
    ...baseWrite,
    async execute(args, api, context) {
      const target = String((args as { path?: unknown }).path ?? '');
      if (!isPathWithinRoot(target, api.env?.cwd ?? opts.cwd)) {
        const decision = await opts.approvals.requestApproval({
          kind: 'files',
          title: 'Let the coding agent write a file outside the project?',
          detail: path.resolve(api.env?.cwd ?? opts.cwd, target),
          reason: 'Requested path is outside the active session workspace.',
          signal: context.abortSignal,
        });
        if (decision === 'deny') {
          throw new Error(`Denied writing outside workspace: ${target}`);
        }
      }
      return baseWrite.execute(args, api, context);
    },
  };

  const baseEdit = createEditTool();
  const editTool: typeof baseEdit = {
    ...baseEdit,
    async execute(args, api, context) {
      const target = String((args as { path?: unknown }).path ?? '');
      if (!isPathWithinRoot(target, api.env?.cwd ?? opts.cwd)) {
        const decision = await opts.approvals.requestApproval({
          kind: 'files',
          title: 'Let the coding agent edit a file outside the project?',
          detail: path.resolve(api.env?.cwd ?? opts.cwd, target),
          reason: 'Requested path is outside the active session workspace.',
          signal: context.abortSignal,
        });
        if (decision === 'deny') {
          throw new Error(`Denied editing outside workspace: ${target}`);
        }
      }
      return baseEdit.execute(args, api, context);
    },
  };

  const bashTool = createBashTool({
    prepare: async (execution, _api, context) => {
      execution.inheritEnv = false;
      const cleanEnv: Record<string, string> = {};
      for (const [k, v] of Object.entries(opts.safeEnv)) {
        if (typeof v === 'string') cleanEnv[k] = v;
      }
      execution.env = cleanEnv;
      const check = classifyBashCommand(execution.command, execution.cwd);
      if (check.approvalKind) {
        const decision = await opts.approvals.requestApproval({
          kind: check.approvalKind,
          title: check.title || 'Allow command execution?',
          detail: execution.command,
          reason: check.reason,
          signal: context.abortSignal,
        });
        if (decision === 'deny') {
          throw new Error(`Denied command execution: ${execution.command.slice(0, 120)}`);
        }
      }
    },
  });

  const updatePlanTool = defineTool({
    name: 'update_plan',
    description:
      'Maintain a structured multi-step implementation checklist outside the repository. Call this at the start of multi-step work and as steps move to inProgress or completed.',
    parameters: Type.Object({
      steps: Type.Array(
        Type.Object({
          step: Type.String({ description: 'Concise action step' }),
          status: Type.Union([
            Type.Literal('pending'),
            Type.Literal('inProgress'),
            Type.Literal('completed'),
          ]),
        }),
      ),
      notes: Type.Optional(Type.String({ description: 'Optional verification or risk notes' })),
    }),
    replay: 'safe',
    async execute(args) {
      const steps: CodingPlanStep[] = Array.isArray(args.steps)
        ? args.steps
            .map((item) => ({
              step: String(item?.step ?? '').trim(),
              status: (
                item?.status === 'completed' || item?.status === 'inProgress' ? item.status : 'pending'
              ) as CodingPlanStep['status'],
            }))
            .filter((s) => s.step.length > 0)
        : [];
      const markdown = renderSessionPlanMarkdown({
        steps,
        notes: typeof args.notes === 'string' ? args.notes : undefined,
      });
      if (opts.planFilePath) {
        fs.mkdirSync(path.dirname(opts.planFilePath), { recursive: true });
        fs.writeFileSync(opts.planFilePath, markdown, 'utf8');
        opts.onPlanUpdate?.(steps, markdown, opts.planFilePath);
      }
      return {
        content: [{ type: 'text', text: `Plan updated (${steps.length} steps).` }],
        details: { stepsCount: steps.length, planFilePath: opts.planFilePath || null },
      };
    },
  });

  const sections = opts.systemPrompt?.trim()
    ? [section('jarvis_house_rules', () => opts.systemPrompt?.trim())]
    : [];

  return defineExtension({
    name: 'jarvis-coding-tools',
    tools: [createReadTool(), writeTool, editTool, bashTool, updatePlanTool],
    sections,
  });
}
