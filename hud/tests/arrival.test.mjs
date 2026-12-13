// A108: the arrival sequence. The dashboard assembles itself once after Engage,
// live widgets only when their first fetch worked, and a click or key ends it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ARRIVAL_CHECK_MS, ARRIVAL_KEY, ARRIVAL_TEXT, NOTHING_LIVE,
  arrivalPending, arrivalRest, checkLive, markArrivalShown, requestArrival, runArrival,
} from '../app/lib/arrival.ts';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

function store(initial = {}) {
  const data = { ...initial };
  return { data, getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); } };
}

/** A clock the test moves by hand, so no case waits on real time. */
function fakeTime() {
  let now = 0;
  const timers = [];
  return {
    wait: (ms) => new Promise((resolve) => { timers.push({ at: now + ms, resolve }); }),
    async advance(ms) {
      const end = now + ms;
      for (;;) {
        for (let i = 0; i < 20; i += 1) await Promise.resolve();
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.splice(timers.indexOf(due), 1);
        now = due.at;
        due.resolve();
      }
      now = end;
      for (let i = 0; i < 20; i += 1) await Promise.resolve();
    },
  };
}

function stage({ live = NOTHING_LIVE, checkAfter = 0, lineMs = 1000, instant = false, check } = {}) {
  const time = fakeTime();
  const log = [];
  let skip;
  const skipped = new Promise((resolve) => { skip = resolve; });
  const deps = {
    open: (w) => log.push(`open:${w}`),
    sound: (n) => log.push(`sound:${n}`),
    say: (line) => { log.push(`say:${line}`); return time.wait(lineMs); },
    hush: () => log.push('hush'),
    check: check ?? (() => time.wait(checkAfter).then(() => live)),
    wait: time.wait,
    skipped,
    instant,
  };
  return { time, log, skip, deps };
}

const opens = (log) => log.filter((l) => l.startsWith('open:')).map((l) => l.slice(5));
const ALL_LIVE = { weather: true, headlines: true, markets: true };
const LOCAL_FIVE = ['clock', 'system', 'network', 'map', 'suit'];

test('shown once: Engage asks for it, the HUD sees it pending, and after it has played it is never asked for again', () => {
  const s = store();
  assert.equal(arrivalPending(s), false, 'an existing install is never pending');
  assert.equal(requestArrival(s), true);
  assert.equal(s.data[ARRIVAL_KEY], 'pending');
  assert.equal(arrivalPending(s), true);
  markArrivalShown(s);
  assert.equal(arrivalPending(s), false);
  assert.equal(requestArrival(s), false, 'a second first run on the same machine');
  assert.equal(s.data[ARRIVAL_KEY], 'shown');
});

test('storage that throws means no sequence, not an error', () => {
  const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('denied'); } };
  assert.equal(requestArrival(broken), false);
  assert.equal(arrivalPending(broken), false);
  markArrivalShown(broken);
});

test('each live widget that answered replaces one local widget; with none it is the old five', () => {
  assert.deepEqual(['clock', 'system', ...arrivalRest(NOTHING_LIVE)], LOCAL_FIVE);
  assert.deepEqual(arrivalRest(ALL_LIVE), ['weather-home', 'headlines', 'stocks']);
  assert.deepEqual(arrivalRest({ weather: false, headlines: true, markets: false }), ['headlines', 'network', 'map']);
  assert.deepEqual(arrivalRest({ weather: true, headlines: false, markets: true }), ['weather-home', 'stocks', 'network']);
});

test('the check asks for what the widgets ask for and counts only an answer with something in it', async () => {
  const asked = [];
  const answers = {
    '/api/geocode?q=Austin%2C%20TX': { lat: 30.2, lon: -97.7 },
    '/api/weather?lat=30.2&lon=-97.7': { temp: 71 },
    '/api/news-headlines': { items: [{ title: 'x' }] },
    '/api/stock-quote?symbols=AAPL%2CSPY': { quotes: [{ symbol: 'AAPL' }] },
  };
  const getJson = async (url) => { asked.push(url); if (!(url in answers)) throw new Error('404'); return answers[url]; };
  assert.deepEqual(await checkLive(getJson, ' Austin, TX ', 'AAPL,SPY'), ALL_LIVE);
  assert.deepEqual(asked.sort(), Object.keys(answers).sort());

  // The same routes the three widgets call.
  // The headlines request moved into widgetStates.loadHeadlines (A118); the widget calls it.
  assert.match(read('app/components/HUD/widgets/HeadlinesWidget.tsx'), /loadHeadlines\(\(url\) => fetch\(url\)\)/);
  assert.match(read('app/lib/widgetStates.ts'), /fetchFn\('\/api\/news-headlines'\)/);
  assert.match(read('app/components/HUD/widgets/StocksWidget.tsx'), /\/api\/stock-quote\?symbols=/);
  const weather = read('app/components/HUD/widgets/WeatherHomeWidget.tsx');
  // The widget finds the place through the shared look-up, which asks the geocode route.
  assert.match(weather, /resolveLocation\(\)/);
  assert.match(read('app/lib/location.ts'), /\/api\/geocode\?q=/);
  assert.match(weather, /\/api\/weather\?lat=/);
});

test('the markets check uses the symbols the markets widget opens with', () => {
  const widget = read('app/components/HUD/widgets/StocksWidget.tsx').match(/: '([A-Z,]+)';/)?.[1];
  const ours = read('app/lib/arrivalSequence.ts').match(/MARKET_SYMBOLS = '([A-Z,]+)'/)?.[1];
  assert.ok(widget, 'default symbols not found in StocksWidget.tsx');
  assert.equal(ours, widget);
});

test('a failed, empty or error answer leaves that widget out, and the others still count', async () => {
  const getJson = async (url) => {
    if (url.startsWith('/api/geocode')) return { lat: 1, lon: 2 };
    if (url.startsWith('/api/weather')) return { error: 'upstream' };
    if (url.startsWith('/api/news')) return { items: [] };
    return { quotes: [{ symbol: 'SPY' }] };
  };
  assert.deepEqual(await checkLive(getJson, 'Paris', 'SPY'), { weather: false, headlines: false, markets: true });
  const dead = async () => { throw new Error('offline'); };
  assert.deepEqual(await checkLive(dead, 'Paris', 'SPY'), NOTHING_LIVE);
});

test('with no place typed, weather is not tried (the widget would ask for the device location)', async () => {
  const asked = [];
  const getJson = async (url) => { asked.push(url); return { items: [1], quotes: [1], lat: 1, lon: 2 }; };
  assert.deepEqual(await checkLive(getJson, '  ', 'SPY'), { weather: false, headlines: true, markets: true });
  assert.ok(!asked.some((u) => u.includes('geocode') || u.includes('weather')), asked.join(' '));
});

test('everything reachable: one line, five widgets one at a time each with a sound, then the closing line', async () => {
  const { time, log, deps } = stage({ live: ALL_LIVE, checkAfter: 300 });
  const run = runArrival(deps);
  await time.advance(400);
  assert.deepEqual(log, [], 'nothing before the home screen has settled');
  await time.advance(100);
  assert.deepEqual(log, ['say:arrival-online', 'open:clock', 'sound:0']);
  await time.advance(650);
  assert.deepEqual(opens(log), ['clock', 'system'], 'one at a time');
  await time.advance(20_000);
  const result = await run;
  assert.deepEqual(log, [
    'say:arrival-online',
    'open:clock', 'sound:0', 'open:system', 'sound:1',
    'open:weather-home', 'sound:2', 'open:headlines', 'sound:3', 'open:stocks', 'sound:4',
    'say:arrival-ready',
  ]);
  assert.deepEqual(result, { opened: ['clock', 'system', 'weather-home', 'headlines', 'stocks'], skipped: false });
});

test('nothing reachable: the local five, and the sequence still plays', async () => {
  const { time, log, deps } = stage({ check: () => Promise.reject(new Error('offline')) });
  const run = runArrival(deps);
  await time.advance(20_000);
  assert.deepEqual(opens(log), LOCAL_FIVE);
  assert.equal((await run).skipped, false);
  assert.equal(log.at(-1), 'say:arrival-ready');
});

test('a network that never answers is given up on, not waited for', async () => {
  const { time, log, deps } = stage({ check: () => new Promise(() => {}) });
  const run = runArrival(deps);
  await time.advance(ARRIVAL_CHECK_MS - 1);
  assert.deepEqual(opens(log), ['clock', 'system']);
  await time.advance(1);
  assert.deepEqual(opens(log), ['clock', 'system', 'network'], 'the third widget arrives the moment the limit passes');
  await time.advance(20_000);
  await run;
  assert.deepEqual(opens(log), LOCAL_FIVE);
});

test('a click or key part-way: the rest arrive at once in silence, the line is cut, no closing line', async () => {
  const { time, log, skip, deps } = stage({ live: ALL_LIVE, checkAfter: 100 });
  const run = runArrival(deps);
  await time.advance(600);
  assert.deepEqual(opens(log), ['clock']);
  skip();
  const result = await run; // no time passes: a skip waits for nothing
  assert.deepEqual(result, { opened: ['clock', 'system', 'weather-home', 'headlines', 'stocks'], skipped: true });
  assert.deepEqual(log.filter((l) => l.startsWith('sound:')), ['sound:0'], 'no sounds after the skip');
  assert.equal(log.at(-1), 'hush');
  assert.ok(!log.includes('say:arrival-ready'));
});

test('a skip before the network has answered does not wait for it: the local five', async () => {
  const { log, skip, deps } = stage({ check: () => new Promise(() => {}) });
  const run = runArrival(deps);
  skip();
  const result = await run;
  assert.equal(result.skipped, true);
  assert.deepEqual(opens(log), LOCAL_FIVE);
  assert.ok(!log.some((l) => l.startsWith('say:')), 'skipped before the first line: nothing is said');
});

test('a line that never ends does not hold the dashboard or the end of the sequence', async () => {
  const { time, log, deps } = stage({ lineMs: 10 ** 9 });
  const run = runArrival(deps);
  await time.advance(4000);
  assert.deepEqual(opens(log), LOCAL_FIVE, 'widgets do not wait for the voice');
  await time.advance(20_000);
  assert.equal((await run).skipped, false);
});

test('a missing clip (the line ends at once) changes nothing on screen', async () => {
  const { time, log, deps } = stage({ lineMs: 0, live: ALL_LIVE });
  const run = runArrival(deps);
  await time.advance(20_000);
  await run;
  assert.equal(opens(log).length, 5);
});

test('a sound or open that throws does not stop the rest', async () => {
  const { time, log, deps } = stage();
  deps.sound = () => { throw new Error('audio blocked'); };
  const realOpen = deps.open;
  deps.open = (w) => { realOpen(w); if (w === 'system') throw new Error('boom'); };
  const run = runArrival(deps);
  await time.advance(20_000);
  await run;
  assert.deepEqual(opens(log), LOCAL_FIVE);
});

test('reduced motion: everything opens together, no stagger', async () => {
  const { time, log, deps } = stage({ instant: true, live: ALL_LIVE });
  const run = runArrival(deps);
  await time.advance(0);
  assert.equal(opens(log).length, 5);
  await time.advance(20_000);
  await run;
});

test('the two lines on screen are the text their clips are recorded from', () => {
  const clips = Object.fromEntries(JSON.parse(read('voice/tour-clips.json')).clips.map((c) => [c.id, c.text]));
  for (const [id, text] of Object.entries(ARRIVAL_TEXT)) assert.equal(clips[id], text, id);
});

test('no model call and no live speech: the sequence only plays recorded clips, sounds and the open event', () => {
  const src = read('app/lib/arrivalSequence.ts') + read('app/lib/arrival.ts');
  const imports = [...src.matchAll(/from '(\.[^']+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(imports, ['./arrival', './introGate', './sfx', './tourVoice']);
  const urls = [...src.matchAll(/[`'](\/api\/[a-z-]+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(urls, ['/api/geocode', '/api/news-headlines', '/api/stock-quote', '/api/weather']);
  assert.match(src, /new CustomEvent\('jarvis:hud', \{ detail: \{ command: 'open', widget \} \}\)/);
});

test('wiring: Engage asks for it outside a replay, and the HUD starts empty only when it is due', () => {
  const firstRun = read('app/components/firstrun/FirstRunExperience.tsx');
  assert.match(firstRun, /if \(!replay\) \{\s*markFirstRunDone\(\);[^}]*requestArrivalSequence\(\);\s*\}/);
  const hud = read('app/components/HUD/HUDLayer.tsx');
  assert.match(hud, /const arriving = arrivalSequenceDue\(\);/);
  assert.match(hud, /setModules\(arriving \? \[\] : allOnScreen\(saved \?\? buildDefaultModules\(window\.innerWidth\)\)\);/);
  assert.match(hud, /if \(arriving\) startArrivalSequence\(\);/);
  assert.match(read('app/page.tsx'), /<ArrivalCaption \/>/);
});
