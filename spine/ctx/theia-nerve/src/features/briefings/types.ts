export type WorkerEnvelopeStatus = 'AI_PROPOSED' | 'NEEDS_DECISION' | 'BLOCKED';

export interface WorkerEnvelopeArtifact {
  path: string;
  kind: string;
  bytes?: number;
  verified?: boolean;
}

export interface WorkerEnvelopeReceipts {
  phases: string[];
  testsPassed: number;
  testsTotal: number;
  spendUsd: number;
  durationSec: number;
}

export interface WorkerEnvelopeFinding {
  code: string;
  text: string;
}

export interface WorkerEnvelopeRisk {
  code: string;
  text: string;
}

export interface WorkerEnvelopeDecisionOption {
  code: string;
  label: string;
  recommended?: boolean;
}

export interface WorkerEnvelopeDecision {
  code: string;
  prompt: string;
  options: WorkerEnvelopeDecisionOption[];
}

export interface WorkerEnvelopeVisualArtifact {
  kind: 'mermaid' | 'diff' | 'table' | 'image';
  content: string;
}

export interface WorkerEnvelope {
  runId: string;
  taskTitle: string;
  status: WorkerEnvelopeStatus;
  summary: string;
  artifacts: WorkerEnvelopeArtifact[];
  receipts: WorkerEnvelopeReceipts;
  findings: WorkerEnvelopeFinding[];
  risks: WorkerEnvelopeRisk[];
  decisions: WorkerEnvelopeDecision[];
  visualArtifact?: WorkerEnvelopeVisualArtifact;
}

export type BriefingLifecycleState =
  | 'pending'
  | 'deferred'
  | 'approved'
  | 'rejected'
  | 'option_selected';

export type BriefingDecisionAction = 'approve' | 'reject' | 'defer' | 'option';

export interface BriefingDecisionRecord {
  decidedAt: number;
  action: BriefingDecisionAction;
  decisionCode?: string;
  optionCode?: string;
  note?: string;
  resumedSession?: boolean;
  resumeError?: string;
}

export interface StopBriefingRecord {
  id: string;
  createdAt: number;
  updatedAt: number;
  lifecycle: BriefingLifecycleState;
  sessionId?: string;
  sessionKey?: string;
  source: 'worker' | 'talk' | 'api';
  envelope: WorkerEnvelope;
  decision?: BriefingDecisionRecord;
  decisionHistory: BriefingDecisionRecord[];
}

export interface DecideBriefingPayload {
  action: BriefingDecisionAction;
  decisionCode?: string;
  optionCode?: string;
  note?: string;
  resumeSession?: boolean;
}
