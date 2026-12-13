// Looks and personas: what Settings → Appearance saves, and what reaches the page.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_LOOK, PERSONAS, PRESETS, LOGOS, assistantName, cleanLook, isStockPrompt, lookDiff, personaOf, personaPatch,
  presetOf, promptFor, resolveLook, themeAttributes,
} from '../app/lib/theme.ts';

test('a user who never changed anything gets the original look, with nothing overridden', () => {
  const look = resolveLook({ theme: 'arc-reactor' });
  assert.deepEqual(look, BASE_LOOK);
  const { vars, data } = themeAttributes(look, 'arc-reactor', undefined);
  assert.equal(data.theme, 'arc-reactor');
  for (const key of ['panel', 'corners', 'backdrop', 'font', 'glow', 'scanlines', 'edge', 'blur']) assert.equal(data[key], null, key);
  for (const key of ['--accent-rgb', '--accent-hex', '--hud-glass', '--hud-blur', '--glow-k']) assert.equal(vars[key], null, key);
});

test('the four original colour themes keep the original look and only change colour', () => {
  for (const id of ['midnight', 'crimson', 'matrix', 'custom']) {
    const { accent, accent2, ...rest } = presetOf(id).look;
    const { accent: _a, accent2: _b, ...base } = BASE_LOOK;
    assert.deepEqual(rest, base, id);
    assert.notEqual(accent, BASE_LOOK.accent);
    assert.equal(themeAttributes(presetOf(id).look, id, 'jarvis').data.theme, id);
  }
});

test('the Custom theme still takes its colour from customAccent', () => {
  assert.equal(resolveLook({ theme: 'custom', customAccent: '#12AB34' }).accent, '#12ab34');
  assert.equal(resolveLook({ theme: 'custom', customAccent: 'nonsense' }).accent, presetOf('custom').look.accent);
});

test('an unknown or missing theme falls back to the original', () => {
  assert.deepEqual(resolveLook({ theme: 'no-such-theme' }), BASE_LOOK);
  assert.deepEqual(resolveLook({}), BASE_LOOK);
});

test('adjustments sit on top of the preset and only the differences are saved', () => {
  const full = { ...presetOf('friday').look, panel: 'glass', blur: 30 };
  const diff = lookDiff('friday', full);
  assert.deepEqual(diff, { panel: 'glass', blur: 30 });
  assert.deepEqual(resolveLook({ theme: 'friday', look: diff }), full);
  assert.equal(lookDiff('friday', presetOf('friday').look), undefined);
});

test('damaged saved adjustments are dropped, not applied', () => {
  assert.deepEqual(cleanLook({ accent: 'red', panel: 'plasma', glass: 'lots', blur: 900, scanlines: 'no', font: 7 }), { blur: 40 });
  assert.deepEqual(cleanLook('junk'), {});
  assert.deepEqual(cleanLook({ accent: '#FF0000', glass: -5 }), { accent: '#ff0000', glass: 0 });
});

test('changing the colour away from cyan switches on the recolouring of hard-coded cyan', () => {
  const look = resolveLook({ theme: 'arc-reactor', look: { accent: '#ff0000' } });
  const { vars, data } = themeAttributes(look, 'arc-reactor', 'jarvis');
  assert.equal(data.theme, 'custom');
  assert.equal(vars['--accent-rgb'], '255, 0, 0');
});

test('every preset is complete and every persona has a look and a logo that exist', () => {
  const keys = Object.keys(BASE_LOOK).sort();
  for (const p of PRESETS) assert.deepEqual(Object.keys(p.look).sort(), keys, p.id);
  assert.equal(new Set(PRESETS.map((p) => p.id)).size, PRESETS.length);
  for (const p of PERSONAS) {
    assert.equal(presetOf(p.preset).id, p.preset, p.id);
    assert.ok(LOGOS.some((l) => l.id === p.logo), p.id);
    assert.ok(p.prompt.includes(p.name), p.id);
  }
});

test('Friday is red', () => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(presetOf('friday').look.accent.slice(i, i + 2), 16));
  assert.ok(r > 200 && g < 110 && b < 110);
});

test('Jarvis, untouched, sends no prompt of his own: the account server keeps its default', () => {
  assert.equal(promptFor({}), undefined);
  assert.equal(promptFor({ persona: 'jarvis', initialPrompt: personaOf('jarvis').prompt }), undefined);
  assert.equal(promptFor({ initialPrompt: 'Speak like a pirate.' }), 'Speak like a pirate.');
});

test('another persona is told who it is, and that it is not Jarvis', () => {
  const prompt = promptFor({ persona: 'friday', initialPrompt: personaOf('friday').prompt });
  assert.match(prompt, /^You are Friday/);
  assert.match(prompt, /never as Jarvis/);
  // A stale stock prompt from the previous persona does not leak through.
  assert.match(promptFor({ persona: 'karen', initialPrompt: personaOf('jarvis').prompt }), /^You are Karen/);
});

test('a name of the user\'s own replaces the persona\'s, in the prompt too', () => {
  assert.equal(assistantName({ persona: 'edith', assistantName: '  Vision  ' }), 'Vision');
  assert.equal(assistantName({ persona: 'edith', assistantName: '   ' }), 'Edith');
  const prompt = promptFor({ persona: 'jarvis', assistantName: 'Vision' });
  assert.match(prompt, /^You are Vision/);
  assert.match(prompt, /Your name is Vision/);
  // The user's own instructions are kept whole, with the name added after them.
  assert.match(promptFor({ assistantName: 'Vision', initialPrompt: 'Speak like a pirate.' }), /^Speak like a pirate\.\n\nYour name is Vision/);
});

test('picking a persona brings its look, logo, manner and greeting, but leaves the user\'s own writing alone', () => {
  const stock = personaPatch({ initialPrompt: personaOf('jarvis').prompt, firstMessage: '', look: { blur: 3 }, assistantName: 'Vision' }, 'friday');
  assert.equal(stock.persona, 'friday');
  assert.equal(stock.theme, 'friday');
  assert.equal(stock.logo, 'logo-friday');
  assert.equal(stock.look, undefined);
  assert.equal(stock.assistantName, '');
  assert.equal(stock.initialPrompt, personaOf('friday').prompt);
  assert.equal(stock.firstMessage, personaOf('friday').greeting);

  const own = personaPatch({ initialPrompt: 'Speak like a pirate.', firstMessage: 'Ahoy.' }, 'karen');
  assert.ok(!('initialPrompt' in own));
  assert.ok(!('firstMessage' in own));

  // Going back to Jarvis clears the other persona's greeting, so his default returns.
  const back = personaPatch({ persona: 'friday', initialPrompt: personaOf('friday').prompt, firstMessage: personaOf('friday').greeting }, 'jarvis');
  assert.equal(back.firstMessage, '');
  assert.ok(isStockPrompt(back.initialPrompt));
});
