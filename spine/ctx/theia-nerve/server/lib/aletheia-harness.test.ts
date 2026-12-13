import { describe, expect, it } from 'vitest';
import {
  auditTurnExecutionReceipts,
  buildSafeReasoningParam,
  classifyTalkEscalation,
  classifyTalkEscalationWithJev,
  detectTrackedWorkIntent,
  formatTierBadge,
  lintDeepResponse,
  quoteInWindow,
  resolveAgenticTemperature,
  resolveMaxTokensForTier,
  stripStreamingControlBlocks,
} from './aletheia-harness.js';
import { checkServerCommandSafety } from './aletheia-tools.js';

describe('aletheia-harness', () => {
  it('routes casual Talk prompts to talk, analytical/philosophy to value, and OTR-1.0/multi-paper to deep', () => {
    const t1 = classifyTalkEscalation(
      'Hey Theia, what time is it?',
      'talk',
      'deepseek/deepseek-v4.1-flash-1017',
      'deepseek/deepseek-v4.1-flash-1017',
      'z-ai/glm-5.3-flash',
      'xiaomi/mimo-v2.6-pro',
    );
    expect(t1.tier).toBe('talk');
    expect(t1.escalated).toBe(false);

    const t2 = classifyTalkEscalation(
      'Compare St. Gregory Palamas essence-energies distinction with Aquinas in my vault notes.',
      'talk',
      'deepseek/deepseek-v4.1-flash-1017',
      'deepseek/deepseek-v4.1-flash-1017',
      'z-ai/glm-5.3-flash',
      'xiaomi/mimo-v2.6-pro',
    );
    expect(t2.tier).toBe('value');
    expect(t2.escalated).toBe(true);

    const t3 = classifyTalkEscalation(
      'Run a rigorous OTR-1.0 D50 Agrippan audit across Papers 1-5 with quoteInWindow.',
      'talk',
      'deepseek/deepseek-v4.1-flash-1017',
      'deepseek/deepseek-v4.1-flash-1017',
      'z-ai/glm-5.3-flash',
      'xiaomi/mimo-v2.6-pro',
    );
    expect(t3.tier).toBe('deep');
    expect(t3.escalated).toBe(true);
    expect(t3.forcePass2).toBe(true);

    const manualDeep = classifyTalkEscalation(
      'Quick hello',
      'deep',
      'xiaomi/mimo-v2.6-pro',
      'deepseek/deepseek-v4.1-flash-1017',
      'z-ai/glm-5.3-flash',
      'xiaomi/mimo-v2.6-pro',
    );
    expect(manualDeep.tier).toBe('deep');
    expect(manualDeep.escalated).toBe(false);
  });

  it.each([
    ['Open Paper 3 on the Trinity', 'talk'],
    ['Define phanerosis', 'talk'],
    ['Please show my first theology paper', 'talk'],
    ['Compare Palamas and Aquinas on essence and energies', 'deep'],
    ['Open Paper 3 and then critique its argument for the Trinity', 'deep'],
    ['Give me a formal critique of this manuscript', 'deep'],
  ] as const)('uses the fast local Auto route for %s → %s', async (text, tier) => {
    const decision = await classifyTalkEscalationWithJev(text, 'auto');
    expect(decision).toMatchObject({ tier, escalated: tier === 'deep' });
    expect(decision.jevUsed).toBeUndefined();
  });

  it('never sends reasoning.enabled=false or effort=none to z-ai/glm-5.3-flash and grants >=16384 max_tokens', () => {
    const glmParam = buildSafeReasoningParam('z-ai/glm-5.3-flash', 'value', 'off');
    expect(glmParam).toBeDefined();
    expect(glmParam?.enabled).not.toBe(false);
    expect(glmParam?.effort).not.toBe('none');
    expect(resolveMaxTokensForTier('value', 'z-ai/glm-5.3-flash')).toBeGreaterThanOrEqual(16384);
    expect(resolveMaxTokensForTier('deep', 'xiaomi/mimo-v2.6-pro')).toBeGreaterThanOrEqual(16384);
    expect(resolveAgenticTemperature('xiaomi/mimo-v2.6-pro', true)).toBe(0.3);
    expect(resolveAgenticTemperature('xiaomi/mimo-v2.6-pro', false)).toBeUndefined();
    expect(resolveAgenticTemperature('deepseek/deepseek-v4.1-flash-1017', true)).toBeUndefined();
    const primeParam = buildSafeReasoningParam('z-ai/glm-5.3-prime', 'deep', 'high');
    expect(primeParam).toEqual({ effort: 'high', exclude: true });
    expect(resolveMaxTokensForTier('deep', 'qwen/qwen4-max')).toBeGreaterThanOrEqual(16384);
  });

  it('flags unexecuted action claims when 0 tools ran and emits partial receipt on round cap', () => {
    const unbacked = auditTurnExecutionReceipts({
      replyText: 'I ran rsync and pushed the branch to origin.',
      toolsCalled: [],
      toolRoundCapHit: false,
    });
    expect(unbacked.flags).toContain('unexecuted_action_claim');
    expect(unbacked.replyText).toContain('[Harness Receipt: 0 server/shell tools ran');

    const honest = auditTurnExecutionReceipts({
      replyText: 'I did not run rsync yet; not run.',
      toolsCalled: [],
      toolRoundCapHit: false,
    });
    expect(honest.flags).toEqual([]);

    const capped = auditTurnExecutionReceipts({
      replyText: 'Found some papers.',
      toolsCalled: ['search_vault', 'read_vault_note'],
      toolRoundCapHit: true,
    });
    expect(capped.flags).toContain('tool_round_cap_partial');
    expect(capped.replyText).toContain('[Tool-Cap Partial Receipt:');
  });

  it('strips ```theia-action blocks and partial prefixes immediately during streaming without breaking normal code fences', () => {
    const chunks = [
      'Opening Paper 1 now.\n\n`',
      'Opening Paper 1 now.\n\n```',
      'Opening Paper 1 now.\n\n```theia-',
      'Opening Paper 1 now.\n\n```theia-action\n{"type":"open_note"',
      'Opening Paper 1 now.\n\n```theia-action\n{"type":"open_note","title":"Paper 1"}\n```',
    ];
    for (const c of chunks) {
      const res = stripStreamingControlBlocks(c, { isStreaming: true });
      expect(res.visible).toBe('Opening Paper 1 now.');
      expect(res.visible).not.toContain('open_note');
      expect(res.visible).not.toContain('theia-action');
    }

    const done = stripStreamingControlBlocks(chunks[4], { isStreaming: false });
    expect(done.visible).toBe('Opening Paper 1 now.');
    expect(done.strippedCount).toBe(1);

    const normalCode = 'Here is code:\n\n```ts\nconst x = 1;\n```';
    const normalRes = stripStreamingControlBlocks(normalCode, { isStreaming: true });
    expect(normalRes.visible).toContain('const x = 1;');
    expect(normalRes.strippedCount).toBe(0);
  });

  it('enforces quoteInWindow and OTR-1.0 lint vetoes', () => {
    const win = 'Therefore, "becoming" applies not to the light, but to that which is illumined.';
    expect(quoteInWindow('"becoming" applies not to the light, but to that which is illumined', win)).toBe(true);
    expect(quoteInWindow('fabricated quote not present here', win)).toBe(false);

    const bad = lintDeepResponse(
      'In Triads IV.5, Eastern Orthodoxy is ranked #1 globally and there is no wrong answer here. Eastern Orthodox philosopher Richard Swinburne agrees.',
      win,
    );
    expect(bad.passed).toBe(false);
    const codes = new Set(bad.vetoes.map((v) => v.code));
    expect(codes.has('AF-1')).toBe(true);
    expect(codes.has('AF-2')).toBe(true);
    expect(codes.has('AF-4')).toBe(true);
    expect(codes.has('AF-5')).toBe(true);
  });

  it('formats clear escalation badges', () => {
    expect(formatTierBadge('z-ai/glm-5.3-flash', 'value', true)).toBe('GLM 5.3 Flash · Auto-escalated');
    expect(formatTierBadge('xiaomi/mimo-v2.6-pro', 'deep', false)).toBe('MiMo V2.6 Pro · Deep');
  });

  it('blocks unsafe server commands while permitting safe sandbox inspection', () => {
    expect(checkServerCommandSafety('rm -rf /').ok).toBe(false);
    expect(checkServerCommandSafety('reboot').ok).toBe(false);
    expect(checkServerCommandSafety('cat /srv/aletheia/config/.env').ok).toBe(false);
    expect(checkServerCommandSafety('ls /srv/aletheia/benchmark').ok).toBe(false);
    expect(checkServerCommandSafety('rm /srv/aletheia/vault/ALETHEIORAMA/MyNote.md').ok).toBe(false);
    expect(checkServerCommandSafety('ls /srv/aletheia/vault/ALETHEIORAMA').ok).toBe(true);
    expect(checkServerCommandSafety('cd /srv/aletheia/vault/ALETHEIORAMA/Papers 2>/dev/null || ls /srv/aletheia/vault/ALETHEIORAMA').ok).toBe(true);
    expect(checkServerCommandSafety('echo x > /srv/aletheia/vault/ALETHEIORAMA/Papers/test.md 2>/dev/null').ok).toBe(false);
    expect(checkServerCommandSafety('python3 --version').ok).toBe(true);
  });

  it('classifies pod/team launch requests as dispatch_pod while respecting read-only vetoes', () => {
    expect(detectTrackedWorkIntent("I\u2019d like you to launch a pod to fix it")).toBe('dispatch_pod');
    expect(detectTrackedWorkIntent('Can you spin up a team to fix the mobile layout?')).toBe('dispatch_pod');
    expect(detectTrackedWorkIntent('Yes, launch it')).toBe('dispatch_pod');
    expect(detectTrackedWorkIntent('Fix the mobile bottom padding bug')).toBe('create');
    expect(detectTrackedWorkIntent('Just explain why the spacing is broken')).toBeUndefined();
    expect(detectTrackedWorkIntent("Don't launch a pod yet, just diagnose")).toBeUndefined();
  });
});
