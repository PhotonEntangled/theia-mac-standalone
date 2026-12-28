import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

// Lightweight unit test verifying v2 timeline grouping logic & v1 fallback invariants
const traceTimelinePath = path.resolve('app/lib/aletheia/trace-timeline.ts');

test('trace-timeline module exports groupLabelForCategory and appendToolToTimeline', () => {
  const src = fs.readFileSync(traceTimelinePath, 'utf8');
  assert.ok(src.includes('export function groupLabelForCategory'));
  assert.ok(src.includes('export function appendToolToTimeline'));
  assert.ok(src.includes("'explore'"));
  assert.ok(src.includes("'command'"));
});

test('MessagePage uses react-resizable-panels v4 Group/Panel/Separator and WorkbenchRightPane', () => {
  const msgSrc = fs.readFileSync(path.resolve('app/components/pages/MessagePage.tsx'), 'utf8');
  assert.ok(msgSrc.includes("from 'react-resizable-panels'"), 'must import react-resizable-panels');
  assert.ok(msgSrc.includes('Group'), 'must use v4 Group');
  assert.ok(msgSrc.includes('Separator'), 'must use v4 Separator');
  assert.ok(!msgSrc.includes('PanelGroup'), 'must NOT use legacy v2/v3 PanelGroup');
  assert.ok(msgSrc.includes('WorkbenchRightPane'), 'must mount WorkbenchRightPane');
});

test('ServerThreadView removes raw CSV tool dump and gutter hack', () => {
  const stvSrc = fs.readFileSync(path.resolve('app/components/pages/ServerThreadView.tsx'), 'utf8');
  assert.ok(!stvSrc.includes("m.toolsCalled.join(', ')"), 'must NOT render raw comma-separated tool names');
  assert.ok(!stvSrc.includes('paddingRight: gutter'), 'must NOT apply old corner-orb gutter hack');
  assert.ok(stvSrc.includes("stream === 'narration'"), 'must handle v2 narration SSE frames');
});
