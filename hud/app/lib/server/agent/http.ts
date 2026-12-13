import { NextResponse } from 'next/server';
import { AgentError } from './engine';

// Agent tasks control this computer, so only the desktop app on this machine
// may start or read them. The check lives in localOnly.ts so routes that have
// nothing to do with the agent can use it without loading the engine.
export { refuseNonLocal } from '../localOnly';

export function agentErrorResponse(err: unknown): NextResponse {
  if (err instanceof AgentError) return NextResponse.json({ error: err.message }, { status: err.status });
  return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
}
