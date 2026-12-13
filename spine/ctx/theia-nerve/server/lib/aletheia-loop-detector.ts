/**
 * 3-Signal Graduated Loop Detector (Slice 2).
 *
 * Detects three independent loop/stagnation signals across turns/tool steps:
 *   1. Exact repeat: identical (toolName, argsHash) repeated.
 *   2. Progress stagnation: consecutive tool calls with zero net state/output change
 *      or identical normalized error signatures.
 *   3. State cycling: alternating A -> B -> A -> B tool-call patterns.
 *
 * Responds on a 3-rung graduated ladder:
 *   - Rung 1 (inform): inject concise steering hint into the tool result.
 *   - Rung 2 (constrain): block the offending tool signature for the remainder of the turn.
 *   - Rung 3 (escalate): halt the loop cleanly, emit an inline harnessEvents chip
 *     ('Loop detector escalated'), and log 'loop_detector_escalated' to theia-dev.jsonl.
 *
 * @module
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { THEIA_DEV_LOG_PATH } from './aletheia-harness.js';
import { hashToolCallSignature } from './aletheia-tool-middleware.js';

export type LoopDetectorSignal =
  | 'exact_repeat'
  | 'progress_stagnation'
  | 'state_cycling';

export type LoopDetectorRung = 'none' | 'inform' | 'constrain' | 'escalate';

export interface LoopStepRecord {
  toolName: string;
  argsHash: string;
  signature: string;
  outputHash: string;
  errorSignature: string | null;
}

export interface LoopDetectorEvaluation {
  triggered: boolean;
  rung: LoopDetectorRung;
  signals: LoopDetectorSignal[];
  signature: string;
  toolName: string;
  argsHash: string;
  hint?: string;
  blockedForTurn: boolean;
  escalated: boolean;
}

export interface LoopDetectorOptions {
  sessionKey?: string;
  runId?: string;
  logPath?: string;
  writeLog?: boolean;
  exactRepeatThreshold?: number;
  stagnationThreshold?: number;
}

function hashText(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

/**
 * Normalizes an error string by stripping line numbers, timestamps, and volatile IDs
 * so repeated equivalent errors produce the same signature.
 */
export function normalizeErrorSignature(rawError: string): string {
  const normalized = String(rawError || '')
    .toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}t\d{2}:\d{2}:\d{2}(?:\.\d+)?z?\b/gi, '<ts>')
    .replace(/\b[0-9a-f]{8,}\b/gi, '<hex>')
    .replace(/\b\d+\b/g, '<n>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return hashText(normalized || 'empty_error');
}

export function logLoopDetectorEscalated(params: {
  sessionKey?: string;
  runId?: string;
  toolName: string;
  argsHash: string;
  signals: LoopDetectorSignal[];
  stepCount: number;
  logPath?: string;
}): void {
  try {
    const targetLog = params.logPath || THEIA_DEV_LOG_PATH;
    const dir = path.dirname(targetLog);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const line =
      JSON.stringify({
        event: 'loop_detector_escalated',
        timestamp: new Date().toISOString(),
        sessionKey: params.sessionKey || 'unknown',
        runId: params.runId || 'unknown',
        toolName: params.toolName,
        argsHash: params.argsHash,
        signals: params.signals,
        stepCount: params.stepCount,
      }) + '\n';
    void fsp.appendFile(targetLog, line, 'utf8').catch(() => {});
  } catch {
    // non-fatal telemetry
  }
}

export class LoopDetector {
  private readonly sessionKey?: string;
  private readonly runId?: string;
  private readonly logPath?: string;
  private readonly writeLog: boolean;
  private readonly exactRepeatThreshold: number;
  private readonly stagnationThreshold: number;

  private readonly history: LoopStepRecord[] = [];
  private readonly signatureCounts = new Map<string, number>();
  private readonly constrainedSignatures = new Set<string>();
  private escalationLevel = 0;
  private escalatedFlag = false;

  constructor(opts?: LoopDetectorOptions) {
    this.sessionKey = opts?.sessionKey;
    this.runId = opts?.runId;
    this.logPath = opts?.logPath;
    this.writeLog = opts?.writeLog !== false;
    this.exactRepeatThreshold = Math.max(2, opts?.exactRepeatThreshold ?? 2);
    this.stagnationThreshold = Math.max(2, opts?.stagnationThreshold ?? 2);
  }

  isBlocked(toolName: string, normalizedArgs: Record<string, unknown> | string): {
    blocked: boolean;
    argsHash: string;
    signature: string;
  } {
    const argsHash = hashToolCallSignature(toolName, normalizedArgs);
    const signature = `${toolName}:${argsHash}`;
    return {
      blocked: this.constrainedSignatures.has(signature),
      argsHash,
      signature,
    };
  }

  recordStep(params: {
    toolName: string;
    normalizedArgs: Record<string, unknown> | string;
    output: string;
    errorMessage?: string | null;
  }): LoopDetectorEvaluation {
    const argsHash = hashToolCallSignature(params.toolName, params.normalizedArgs);
    const signature = `${params.toolName}:${argsHash}`;
    const outputHash = hashText(String(params.output || '').trim());
    const errorSignature = params.errorMessage
      ? normalizeErrorSignature(params.errorMessage)
      : null;

    const prevCount = this.signatureCounts.get(signature) ?? 0;
    const nextCount = prevCount + 1;
    this.signatureCounts.set(signature, nextCount);

    const step: LoopStepRecord = {
      toolName: params.toolName,
      argsHash,
      signature,
      outputHash,
      errorSignature,
    };
    this.history.push(step);

    const signals: LoopDetectorSignal[] = [];

    // Signal 1: Exact repeat of (toolName, argsHash)
    if (nextCount >= this.exactRepeatThreshold) {
      signals.push('exact_repeat');
    }

    // Signal 2: Progress stagnation (consecutive identical output hash OR identical error signature)
    if (this.history.length >= this.stagnationThreshold) {
      const recent = this.history.slice(-this.stagnationThreshold);
      const sameOutput = recent.every((s) => s.outputHash === step.outputHash);
      const sameError =
        errorSignature !== null &&
        recent.every((s) => s.errorSignature !== null && s.errorSignature === errorSignature);
      if (sameOutput || sameError) {
        signals.push('progress_stagnation');
      }
    }

    // Signal 3: State cycling (alternating A -> B -> A -> B pattern)
    if (this.history.length >= 4) {
      const n = this.history.length;
      const s0 = this.history[n - 4].signature;
      const s1 = this.history[n - 3].signature;
      const s2 = this.history[n - 2].signature;
      const s3 = this.history[n - 1].signature;
      if (s0 !== s1 && s0 === s2 && s1 === s3) {
        signals.push('state_cycling');
      }
    }

    if (signals.length === 0) {
      return {
        triggered: false,
        rung: 'none',
        signals: [],
        signature,
        toolName: params.toolName,
        argsHash,
        blockedForTurn: false,
        escalated: false,
      };
    }

    this.escalationLevel += 1;

    if (this.escalationLevel === 1) {
      const hint = `[Loop Detector · Rung 1 Inform] Detected ${signals.join(', ')} on "${params.toolName}". Change strategy, inspect different inputs, or answer directly instead of repeating the same call.`;
      return {
        triggered: true,
        rung: 'inform',
        signals,
        signature,
        toolName: params.toolName,
        argsHash,
        hint,
        blockedForTurn: false,
        escalated: false,
      };
    }

    if (this.escalationLevel === 2) {
      this.constrainedSignatures.add(signature);
      const hint = `[Loop Detector · Rung 2 Constrain] Blocked "${params.toolName}" (hash=${argsHash}) for the remainder of this turn due to ${signals.join(', ')}. Use an alternative tool or synthesize your response now.`;
      return {
        triggered: true,
        rung: 'constrain',
        signals,
        signature,
        toolName: params.toolName,
        argsHash,
        hint,
        blockedForTurn: true,
        escalated: false,
      };
    }

    this.constrainedSignatures.add(signature);
    this.escalatedFlag = true;
    const hint = `[Loop Detector · Rung 3 Escalate] Halted tool loop on "${params.toolName}" after detecting ${signals.join(', ')}.`;
    if (this.writeLog) {
      logLoopDetectorEscalated({
        sessionKey: this.sessionKey,
        runId: this.runId,
        toolName: params.toolName,
        argsHash,
        signals,
        stepCount: this.history.length,
        logPath: this.logPath,
      });
    }
    return {
      triggered: true,
      rung: 'escalate',
      signals,
      signature,
      toolName: params.toolName,
      argsHash,
      hint,
      blockedForTurn: true,
      escalated: true,
    };
  }

  hasEscalated(): boolean {
    return this.escalatedFlag;
  }

  getConstrainedSignatures(): string[] {
    return [...this.constrainedSignatures];
  }
}
