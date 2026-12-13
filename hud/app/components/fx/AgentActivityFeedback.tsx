'use client';

import { useEffect } from 'react';
import { subscribeAgentActivity } from '../../lib/agentActivity';
import { coreCenter, corePulse, fxBurst } from '../../lib/fx';
import { sfxActivity } from '../../lib/sfx';

/** Shared quiet pulse, particles and rate-limited cue for every agent event. */
export function AgentActivityFeedback() {
  useEffect(() => subscribeAgentActivity((event) => {
    corePulse(event.kind === 'tool' && event.phase === 'end' ? 0.8 : 0.6);
    fxBurst(coreCenter(), event.kind === 'tool' ? 4 : 6, 0.45);
    sfxActivity('command', 0.4);
  }), []);
  return null;
}
