import path from 'node:path';
import { randomUUID } from 'node:crypto';

export type ApprovalKind = 'command' | 'files' | 'network';
export type ApprovalDecision = 'approve' | 'always' | 'deny';

export interface PendingApprovalPayload {
  id: string;
  kind: ApprovalKind;
  title: string;
  detail: string;
  reason?: string;
  canRemember: boolean;
  requestedAt: number;
}

export type ApprovalBrokerEvent =
  | { type: 'approval_request'; approval: PendingApprovalPayload }
  | { type: 'approval_resolved'; id: string; decision: ApprovalDecision };

const APPROVAL_TIMEOUT_MS = 15 * 60_000;

export function isPathWithinRoot(targetPath: string, rootDir: string): boolean {
  const absRoot = path.resolve(rootDir);
  const absTarget = path.resolve(absRoot, targetPath);
  const rel = path.relative(absRoot, absTarget);
  if (!rel || rel === '.') return true;
  if (process.platform === 'win32') {
    const normRoot = absRoot.toLowerCase();
    const normTarget = absTarget.toLowerCase();
    if (normTarget === normRoot) return true;
    const prefix = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
    return normTarget.startsWith(prefix);
  }
  return !rel.startsWith('..') && !path.isAbsolute(rel);
}

const NETWORK_COMMAND_RE =
  /(?:^|[;&|(\s])(?:curl|wget|Invoke-WebRequest|Invoke-RestMethod|iwr|irm|ssh|scp|sftp|nc|ncat|npm\s+publish|gh\s+|git\s+(?:push|pull|fetch|clone|remote\s+(?:add|set-url)))\b/i;

const DESTRUCTIVE_COMMAND_RE =
  /(?:^|[;&|(\s])(?:rm\s+-[^\s]*r|Remove-Item\b[^\n]*-Recurse|del\s+\/[sq]|rmdir\s+\/s|format\s+[a-z]:|diskpart|reg\s+(?:add|delete)|taskkill\s+\/f|Stop-Process\b)/i;

export function classifyBashCommand(
  command: string,
  cwd: string,
): { approvalKind: 'command' | 'network' | null; title?: string; reason?: string } {
  const clean = String(command || '').trim();
  if (!clean) return { approvalKind: null };

  if (NETWORK_COMMAND_RE.test(clean)) {
    return {
      approvalKind: 'network',
      title: 'Allow this command to reach the network?',
      reason: 'Command accesses a remote host or network endpoint.',
    };
  }

  if (DESTRUCTIVE_COMMAND_RE.test(clean)) {
    // Allow safe deletion inside cwd (e.g. rm -rf dist or temp dirs inside workspace), guard external targets
    const mentionsParentOrDrive = /(?:^|[\s"'=])(?:\.\.[\\/]|\/etc\b|\/usr\b|[A-Za-z]:\\)/.test(clean);
    if (mentionsParentOrDrive && !clean.toLowerCase().includes(path.resolve(cwd).toLowerCase())) {
      return {
        approvalKind: 'command',
        title: 'Run destructive command outside workspace?',
        reason: 'Command removes files or alters processes outside the project folder.',
      };
    }
  }

  return { approvalKind: null };
}

export class ApprovalBroker {
  private readonly alwaysAllowed = new Set<ApprovalKind>();
  private readonly pending = new Map<
    string,
    { payload: PendingApprovalPayload; finish: (decision: ApprovalDecision) => void }
  >();
  private readonly listeners = new Set<(event: ApprovalBrokerEvent) => void>();
  public fullAuto: boolean;

  constructor(fullAuto = false) {
    this.fullAuto = fullAuto;
  }

  subscribe(listener: (event: ApprovalBrokerEvent) => void): () => void {
    this.listeners.add(listener);
    for (const entry of this.pending.values()) {
      listener({ type: 'approval_request', approval: entry.payload });
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(event: ApprovalBrokerEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(event);
      } catch {
        // Viewer failures never interrupt active session approval waits.
      }
    }
  }

  async requestApproval(input: {
    kind: ApprovalKind;
    title: string;
    detail: string;
    reason?: string;
    signal?: AbortSignal;
  }): Promise<ApprovalDecision> {
    if (this.fullAuto || this.alwaysAllowed.has(input.kind)) {
      return 'approve';
    }
    if (input.signal?.aborted) {
      return 'deny';
    }

    const id = `ap_${randomUUID().slice(0, 12)}`;
    const payload: PendingApprovalPayload = {
      id,
      kind: input.kind,
      title: input.title,
      detail: input.detail.slice(0, 800),
      ...(input.reason ? { reason: input.reason.slice(0, 300) } : {}),
      canRemember: true,
      requestedAt: Date.now(),
    };

    return new Promise<ApprovalDecision>((resolve) => {
      let settled = false;
      const onAbort = () => finish('deny');
      const timer = setTimeout(() => finish('deny'), APPROVAL_TIMEOUT_MS);

      const finish = (decision: ApprovalDecision) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        input.signal?.removeEventListener('abort', onAbort);
        this.pending.delete(id);
        if (decision === 'always') {
          this.alwaysAllowed.add(input.kind);
        }
        this.emit({ type: 'approval_resolved', id, decision });
        resolve(decision);
      };

      input.signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, { payload, finish });
      this.emit({ type: 'approval_request', approval: payload });
    });
  }

  resolve(approvalId: string, decision: ApprovalDecision): boolean {
    const entry = this.pending.get(approvalId);
    if (!entry) return false;
    entry.finish(decision);
    return true;
  }

  denyAll(): void {
    for (const entry of [...this.pending.values()]) {
      entry.finish('deny');
    }
  }
}
