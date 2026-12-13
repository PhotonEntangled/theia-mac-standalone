// A34: what the app prints is also kept in a rotating local log file, with secrets taken out.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  redactSecrets,
  createLogFile,
  captureConsole,
  LOG_FILE_NAME,
  LOG_MAX_LINE_CHARS,
  LOG_MAX_PENDING,
} from '../electron/log-file.ts';

const ISO = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z';

/** A fresh folder for one test, removed when the test ends. */
function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readLog(dir, name = LOG_FILE_NAME) {
  return fs.readFileSync(path.join(dir, name), 'utf8');
}

function logLines(dir, name = LOG_FILE_NAME) {
  return readLog(dir, name).split('\n').filter(Boolean);
}

/** A stand-in console that remembers what it was asked to print. */
function fakeConsole() {
  const calls = [];
  const target = {
    log: (...args) => { calls.push({ name: 'log', args }); },
    info: (...args) => { calls.push({ name: 'info', args }); },
    warn: (...args) => { calls.push({ name: 'warn', args }); },
    error: (...args) => { calls.push({ name: 'error', args }); },
  };
  return { target, calls };
}

// ---------------------------------------------------------------- redactSecrets

test('an Authorization header line loses its whole value', () => {
  const out = redactSecrets('GET /api/me\nAuthorization: Bearer abc.def-123 extra-part\nAccept: text/html');
  assert.ok(!out.includes('abc.def-123'));
  assert.ok(!out.includes('extra-part'));
  assert.ok(out.includes('GET /api/me'));
  assert.ok(out.includes('Authorization: [redacted]'));
  assert.ok(out.includes('Accept: text/html'));
});

test('a Cookie header line loses its whole value', () => {
  const out = redactSecrets('request headers\nCookie: sid=s3cr3tvalue; theme=dark\nHost: example.com');
  assert.ok(!out.includes('s3cr3tvalue'));
  assert.ok(!out.includes('theme=dark'));
  assert.ok(out.includes('request headers'));
  assert.ok(out.includes('Cookie: [redacted]'));
  assert.ok(out.includes('Host: example.com'));
});

test('a Set-Cookie header line loses its whole value', () => {
  const out = redactSecrets('Set-Cookie: sid=s3cr3tvalue; Path=/; HttpOnly');
  assert.ok(!out.includes('s3cr3tvalue'));
  assert.ok(out.startsWith('Set-Cookie: '));
});

test('a Bearer value in running text is taken out', () => {
  const out = redactSecrets('calling upstream with Bearer abcdef1234567890XYZ then waiting');
  assert.ok(!out.includes('abcdef1234567890XYZ'));
  assert.equal(out, 'calling upstream with Bearer [redacted] then waiting');
});

test('a signed token (JWT shape) is taken out', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk';
  const out = redactSecrets(`signed in as kevin with ${jwt} just now`);
  assert.ok(!out.includes(jwt));
  assert.ok(!out.includes('eyJhbGci'));
  assert.ok(!out.includes('dBjftJeZ4CVPmB92K27uhbUJU1p1r_wW1gFWFOEjXk'));
  assert.equal(out, 'signed in as kevin with [redacted] just now');
});

test('an sk- style key is taken out', () => {
  const key = 'sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx';
  const out = redactSecrets(`using model key ${key} for the request`);
  assert.ok(!out.includes(key));
  assert.ok(!out.includes('AbCdEfGhIjKlMnOpQrStUvWx'));
  assert.equal(out, 'using model key [redacted] for the request');

  const plain = 'sk-AbCdEfGhIjKlMnOpQrStUvWx0123456789';
  const out2 = redactSecrets(`openai said no to ${plain} today`);
  assert.ok(!out2.includes('AbCdEfGhIjKlMnOpQrStUvWx0123456789'));
  assert.equal(out2, 'openai said no to [redacted] today');
});

test('a GitHub ghp_ key is taken out', () => {
  const key = 'ghp_AbCdEfGhIjKlMnOpQrStUvWxYz0123456789';
  const out = redactSecrets(`git push used ${key} and failed`);
  assert.ok(!out.includes(key));
  assert.ok(!out.includes('AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'));
  assert.equal(out, 'git push used [redacted] and failed');
});

test('password=value loses the value', () => {
  const out = redactSecrets('login attempt user=kevin password=hunter2 from the hallway');
  assert.ok(!out.includes('hunter2'));
  assert.equal(out, 'login attempt user=kevin password=[redacted] from the hallway');
});

test('a JSON "refresh_token" loses its value', () => {
  const out = redactSecrets('saved {"user": "kevin", "refresh_token": "abc123", "plan": "pro"} to disk');
  assert.ok(!out.includes('abc123'));
  assert.ok(out.includes('"user": "kevin"'));
  assert.ok(out.includes('"refresh_token": [redacted]'));
  assert.ok(out.includes('"plan": "pro"'));
  assert.ok(out.endsWith('to disk'));
});

test("api_key: 'value' loses the value", () => {
  const out = redactSecrets("config loaded: { api_key: 'abc', region: 'eu' }");
  assert.ok(!out.includes("'abc'"));
  assert.ok(!/abc/.test(out));
  assert.ok(out.includes('config loaded'));
  assert.ok(out.includes('api_key: [redacted]'));
  assert.ok(out.includes("region: 'eu'"));
});

test('user:password@ inside an address is taken out, the rest of the address stays', () => {
  const out = redactSecrets('fetching https://user:pass@host/x now');
  assert.ok(!out.includes('user:pass'));
  assert.ok(!out.includes('pass@'));
  assert.equal(out, 'fetching https://[redacted]@host/x now');
});

test('a sign-in code in an address is taken out, other parameters stay', () => {
  const out = redactSecrets('callback http://localhost:3000/cb?code=abc&x=1 received');
  assert.ok(!out.includes('code=abc'));
  assert.ok(out.includes('x=1'));
  assert.equal(out, 'callback http://localhost:3000/cb?code=[redacted]&x=1 received');
});

test('a private key block that spans lines is taken out whole', () => {
  const pem = [
    '-----BEGIN RSA PRIVATE KEY-----',
    'MIIEowIBAAKCAQEAxZ1nQk3vVbq0w9s8d7f6g5h4j3k2l1',
    'Zm9vYmFyYmF6cXV4c2VjcmV0a2V5bWF0ZXJpYWw9PQ==',
    '-----END RSA PRIVATE KEY-----',
  ].join('\n');
  const out = redactSecrets(`loading key\n${pem}\nkey loaded fine`);
  assert.ok(!out.includes('MIIEowIBAAKCAQEAxZ1nQk3vVbq0w9s8d7f6g5h4j3k2l1'));
  assert.ok(!out.includes('Zm9vYmFyYmF6cXV4c2VjcmV0a2V5bWF0ZXJpYWw9PQ=='));
  assert.ok(!out.includes('PRIVATE KEY'));
  assert.equal(out, 'loading key\n[redacted]\nkey loaded fine');
});

test('ordinary lines come through unchanged', () => {
  const ordinary = [
    '[WakeWord] Process exited (code=1, signal=null)',
    '[jarvis] LAN HTTPS: https://192.168.1.5:3443',
    '[next] ready on http://localhost:3000 in 1.2s',
    'GET /api/system-stats 200 in 14ms',
    'Error: ENOENT: no such file or directory, open \'/tmp/missing.json\'',
    '',
  ];
  for (const line of ordinary) assert.equal(redactSecrets(line), line);
});

// ---------------------------------------------------------------- createLogFile

test('a written line lands in jarvis.log with its time and level', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir);
  assert.equal(log.file, path.join(dir, 'jarvis.log'));
  assert.equal(LOG_FILE_NAME, 'jarvis.log');
  log.write('error', 'the printer fell over');
  assert.match(readLog(dir), new RegExp(`^${ISO} ERROR the printer fell over\\n$`));
});

test('info and warn lines carry their own level', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir);
  log.write('info', 'started');
  log.write('warn', 'running low');
  const lines = logLines(dir);
  assert.equal(lines.length, 2);
  assert.match(lines[0], new RegExp(`^${ISO} INFO\\s+started$`));
  assert.match(lines[1], new RegExp(`^${ISO} WARN\\s+running low$`));
});

test('text with several lines becomes one stamped line each, blank lines dropped', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir);
  log.write('error', 'first\n\nsecond\r\n   \r\nthird\n');
  const lines = logLines(dir);
  assert.equal(lines.length, 3);
  assert.match(lines[0], new RegExp(`^${ISO} ERROR first$`));
  assert.match(lines[1], new RegExp(`^${ISO} ERROR second$`));
  assert.match(lines[2], new RegExp(`^${ISO} ERROR third$`));
});

test('text that is only blank lines writes nothing', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir);
  log.write('info', '\n  \n\n');
  log.write('info', '');
  assert.equal(fs.existsSync(log.file) ? readLog(dir) : '', '');
});

test('colour codes are stripped', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir);
  log.write('error', '\u001b[31mred alert\u001b[0m and \u001b[1;32mgreen\u001b[39m');
  const text = readLog(dir);
  assert.ok(!text.includes('\u001b'));
  assert.match(text, new RegExp(`^${ISO} ERROR red alert and green\\n$`));
});

test('a secret written to the log is not in the file', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir);
  log.write('info', 'login attempt password=hunter2 for kevin');
  log.write('error', 'request failed\nAuthorization: Bearer abcdef1234567890XYZ\nstatus 401');
  log.write(
    'info',
    'key follows\n-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASC\n-----END PRIVATE KEY-----\ndone',
  );
  const text = readLog(dir);
  assert.ok(!text.includes('hunter2'));
  assert.ok(!text.includes('abcdef1234567890XYZ'));
  assert.ok(!text.includes('MIIEvQIBADANBgkqhkiG9w0BAQEFAASC'));
  assert.ok(text.includes('login attempt password=[redacted] for kevin'));
  assert.ok(text.includes('request failed'));
  assert.ok(text.includes('status 401'));
  assert.ok(text.includes('key follows'));
  assert.ok(text.includes('done'));
});

test('a line that is too long is cut', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir);
  const long = 'x'.repeat(LOG_MAX_LINE_CHARS + 5000);
  log.write('info', long);
  log.write('info', 'y'.repeat(LOG_MAX_LINE_CHARS));
  const lines = logLines(dir);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].includes('x'.repeat(LOG_MAX_LINE_CHARS)));
  assert.ok(!lines[0].includes('x'.repeat(LOG_MAX_LINE_CHARS + 1)));
  assert.ok(lines[0].length < LOG_MAX_LINE_CHARS + 100);
  assert.ok(lines[0].includes('cut'));
  // A line exactly at the limit is kept whole and not marked.
  assert.ok(lines[1].endsWith('y'.repeat(LOG_MAX_LINE_CHARS)));
  assert.ok(!lines[1].includes('cut'));
});

test('the time of a line can be given', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir);
  const at = Date.UTC(2020, 0, 2, 3, 4, 5, 678);
  log.write('error', 'from the past\nsecond line', at);
  assert.equal(
    readLog(dir),
    '2020-01-02T03:04:05.678Z ERROR from the past\n2020-01-02T03:04:05.678Z ERROR second line\n',
  );
});

test('the file name can be changed', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir, { fileName: 'other.log' });
  log.write('info', 'hello');
  assert.equal(log.file, path.join(dir, 'other.log'));
  assert.deepEqual(fs.readdirSync(dir), ['other.log']);
});

test('a folder that does not exist yet is made', (t) => {
  const dir = path.join(tempDir(t), 'deep', 'er');
  const log = createLogFile(dir);
  log.write('info', 'hello');
  assert.match(readLog(dir), /hello\n$/);
});

// ---------------------------------------------------------------- rotation

test('the log is rotated by size and only the allowed files ever exist', (t) => {
  const dir = tempDir(t);
  const maxBytes = 2000;
  const log = createLogFile(dir, { maxBytes, maxFiles: 3 });
  const allowed = ['jarvis.log', 'jarvis.log.1', 'jarvis.log.2'];
  const total = 400;
  const text = (i) => `line-${String(i).padStart(4, '0')} the quick brown fox jumps over the lazy dog`;
  const oneBlock = Buffer.byteLength(`2020-01-01T00:00:00.000Z INFO  ${text(0)}\n`);

  for (let i = 0; i < total; i++) {
    log.write('info', text(i));
    const names = fs.readdirSync(dir).sort();
    for (const name of names) {
      assert.ok(allowed.includes(name), `unexpected file ${name} after line ${i}`);
      const bytes = fs.statSync(path.join(dir, name)).size;
      assert.ok(bytes <= maxBytes + oneBlock, `${name} is ${bytes} bytes after line ${i}`);
    }
  }

  assert.deepEqual(fs.readdirSync(dir).sort(), allowed);
  const newest = logLines(dir);
  assert.ok(newest[newest.length - 1].endsWith(text(total - 1)));
  const everything = allowed.map((name) => readLog(dir, name)).join('');
  assert.ok(!everything.includes('line-0000 '), 'the very first line should have been rotated away');

  // What is kept is the unbroken tail of what was written, oldest file first.
  const kept = ['jarvis.log.2', 'jarvis.log.1', 'jarvis.log']
    .flatMap((name) => logLines(dir, name))
    .map((line) => Number(/line-(\d{4}) /.exec(line)[1]));
  assert.equal(kept[kept.length - 1], total - 1);
  for (let i = 1; i < kept.length; i++) assert.equal(kept[i], kept[i - 1] + 1);
  // Each older file is full: it was moved aside only once the next line would not fit.
  for (const name of ['jarvis.log.1', 'jarvis.log.2']) {
    const bytes = fs.statSync(path.join(dir, name)).size;
    assert.ok(bytes > maxBytes - oneBlock && bytes <= maxBytes, `${name} is ${bytes} bytes`);
  }
});

test('with one file allowed the log starts again at the limit', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir, { maxBytes: 2000, maxFiles: 1 });
  for (let i = 0; i < 200; i++) {
    log.write('info', `only-${i} the quick brown fox jumps over the lazy dog`);
    assert.deepEqual(fs.readdirSync(dir), ['jarvis.log']);
    assert.ok(fs.statSync(log.file).size <= 2100);
  }
  const text = readLog(dir);
  assert.ok(text.includes('only-199 '));
  assert.ok(!text.includes('only-0 '));
});

test('opening a folder that already has a log adds to it', (t) => {
  const dir = tempDir(t);
  const first = createLogFile(dir, { maxBytes: 2000, maxFiles: 3 });
  first.write('info', 'from the first run');
  const second = createLogFile(dir, { maxBytes: 2000, maxFiles: 3 });
  second.write('warn', 'from the second run');
  const lines = logLines(dir);
  assert.equal(lines.length, 2);
  assert.ok(lines[0].endsWith('from the first run'));
  assert.ok(lines[1].endsWith('from the second run'));
  assert.deepEqual(fs.readdirSync(dir), ['jarvis.log']);
});

test('a log that was already nearly full is still rotated at the limit', (t) => {
  const dir = tempDir(t);
  const maxBytes = 2000;
  const first = createLogFile(dir, { maxBytes, maxFiles: 3 });
  const filler = 'old run filler text that takes up some room in the file';
  while (!fs.existsSync(first.file) || fs.statSync(first.file).size < maxBytes - 150) {
    first.write('info', filler);
  }
  const before = readLog(dir);
  assert.ok(before.length <= maxBytes);
  assert.deepEqual(fs.readdirSync(dir), ['jarvis.log']);

  const second = createLogFile(dir, { maxBytes, maxFiles: 3 });
  second.write('info', `new run ${'z'.repeat(200)}`);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['jarvis.log', 'jarvis.log.1']);
  assert.equal(readLog(dir, 'jarvis.log.1'), before);
  const lines = logLines(dir);
  assert.equal(lines.length, 1);
  assert.ok(lines[0].includes('new run zzz'));
});

// ---------------------------------------------------------------- never throws

test('a folder that cannot be made does not throw, on open or on write', (t) => {
  const dir = tempDir(t);
  const blocker = path.join(dir, 'a-file');
  fs.writeFileSync(blocker, 'I am a file, not a folder');
  const impossible = path.join(blocker, 'logs');
  let log;
  assert.doesNotThrow(() => { log = createLogFile(impossible); });
  assert.doesNotThrow(() => log.write('error', 'nowhere to go'));
  assert.doesNotThrow(() => log.write('info', 'still nowhere\nto go'));
  assert.equal(fs.readFileSync(blocker, 'utf8'), 'I am a file, not a folder');
  assert.deepEqual(fs.readdirSync(dir), ['a-file']);
});

test('a log whose folder is deleted underneath it does not throw', (t) => {
  const dir = path.join(tempDir(t), 'gone');
  const log = createLogFile(dir, { maxBytes: 2000, maxFiles: 3 });
  log.write('info', 'before');
  fs.rmSync(dir, { recursive: true, force: true });
  assert.doesNotThrow(() => {
    for (let i = 0; i < 100; i++) log.write('info', `after ${i} ${'q'.repeat(60)}`);
  });
});

test('odd things passed as text do not throw', (t) => {
  const dir = tempDir(t);
  const log = createLogFile(dir);
  assert.doesNotThrow(() => log.write('info', undefined));
  assert.doesNotThrow(() => log.write('info', null));
  assert.doesNotThrow(() => log.write('info', 42));
  assert.doesNotThrow(() => log.write('info', 'bad time', Number.NaN));
});

// ---------------------------------------------------------------- captureConsole

test('the console still gets every call with its original arguments', (t) => {
  const dir = tempDir(t);
  const { target, calls } = fakeConsole();
  const capture = captureConsole(target);
  capture.attach(createLogFile(dir));
  const obj = { a: 1 };
  target.log('hello %s', 'world', obj);
  target.info('for your information');
  target.warn('careful', 7);
  target.error('broken');
  assert.equal(calls.length, 4);
  assert.deepEqual(calls.map((c) => c.name), ['log', 'info', 'warn', 'error']);
  assert.deepEqual(calls[0].args, ['hello %s', 'world', obj]);
  assert.equal(calls[0].args[2], obj);
  assert.deepEqual(calls[1].args, ['for your information']);
  assert.deepEqual(calls[2].args, ['careful', 7]);
  assert.deepEqual(calls[3].args, ['broken']);

  const lines = logLines(dir);
  assert.equal(lines.length, 4);
  assert.match(lines[0], new RegExp(`^${ISO} INFO\\s+hello world \\{ a: 1 \\}$`));
  assert.match(lines[1], new RegExp(`^${ISO} INFO\\s+for your information$`));
  assert.match(lines[2], new RegExp(`^${ISO} WARN\\s+careful 7$`));
  assert.match(lines[3], new RegExp(`^${ISO} ERROR broken$`));
});

test('lines printed before the file exists are written once it is attached, with their levels', (t) => {
  const dir = tempDir(t);
  const { target, calls } = fakeConsole();
  const capture = captureConsole(target);
  const before = Date.now();
  target.log('early log');
  target.info('early info');
  target.warn('early warning');
  target.error('early error');
  const after = Date.now();
  assert.equal(calls.length, 4);
  assert.equal(fs.existsSync(path.join(dir, LOG_FILE_NAME)), false);

  capture.attach(createLogFile(dir));
  const lines = logLines(dir);
  assert.equal(lines.length, 4);
  assert.match(lines[0], new RegExp(`^${ISO} INFO\\s+early log$`));
  assert.match(lines[1], new RegExp(`^${ISO} INFO\\s+early info$`));
  assert.match(lines[2], new RegExp(`^${ISO} WARN\\s+early warning$`));
  assert.match(lines[3], new RegExp(`^${ISO} ERROR early error$`));
  // Each keeps the time it was printed, not the time the file was attached.
  for (const line of lines) {
    const at = Date.parse(line.slice(0, 24));
    assert.ok(at >= before && at <= after, `${line} is stamped outside ${before}..${after}`);
  }

  // Held lines are written once only; later lines go straight to the file.
  target.warn('late warning');
  const again = logLines(dir);
  assert.equal(again.length, 5);
  assert.match(again[4], new RegExp(`^${ISO} WARN\\s+late warning$`));
});

test('held lines keep the time they were printed', (t) => {
  const dir = tempDir(t);
  const { target } = fakeConsole();
  const capture = captureConsole(target);
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; });
  Date.now = () => Date.UTC(2021, 5, 6, 7, 8, 9, 10);
  target.error('printed long ago');
  Date.now = realNow;
  capture.attach(createLogFile(dir));
  assert.equal(readLog(dir), '2021-06-06T07:08:09.010Z ERROR printed long ago\n');
});

test("an Error's message and stack reach the file", (t) => {
  const dir = tempDir(t);
  const { target, calls } = fakeConsole();
  const capture = captureConsole(target);
  capture.attach(createLogFile(dir));
  const err = new Error('the reactor is leaking');
  target.error('[main] uncaught:', err);
  assert.equal(calls[0].args[1], err);

  const text = readLog(dir);
  const lines = logLines(dir);
  assert.ok(lines.length > 1, 'the stack should take more than one line');
  assert.match(lines[0], new RegExp(`^${ISO} ERROR \\[main\\] uncaught: Error: the reactor is leaking$`));
  assert.ok(text.includes('log-file.test.mjs'), 'the stack should name this file');
  const frames = err.stack.split('\n').slice(1).map((l) => l.trim()).filter(Boolean);
  assert.ok(frames.length > 0);
  assert.ok(text.includes(frames[0]), `first stack frame missing: ${frames[0]}`);
  for (const line of lines) assert.match(line, new RegExp(`^${ISO} ERROR `));
});

test('a secret printed to the console is not in the file, but the console sees it unchanged', (t) => {
  const dir = tempDir(t);
  const { target, calls } = fakeConsole();
  const capture = captureConsole(target);
  target.log('early password=hunter2');
  capture.attach(createLogFile(dir));
  target.log('late', { refresh_token: 'abc123secret' });
  assert.deepEqual(calls[0].args, ['early password=hunter2']);
  const text = readLog(dir);
  assert.ok(!text.includes('hunter2'));
  assert.ok(!text.includes('abc123secret'));
  assert.ok(text.includes('early password=[redacted]'));
  assert.ok(text.includes('late'));
});

test('a line written straight to the capture reaches the file but not the console', (t) => {
  const dir = tempDir(t);
  const { target, calls } = fakeConsole();
  const capture = captureConsole(target);
  capture.write('warn', 'quiet before attach');
  capture.attach(createLogFile(dir));
  capture.write('info', 'x');
  capture.write('error', 'quiet error');
  assert.equal(calls.length, 0);
  const lines = logLines(dir);
  assert.equal(lines.length, 3);
  assert.match(lines[0], new RegExp(`^${ISO} WARN\\s+quiet before attach$`));
  assert.match(lines[1], new RegExp(`^${ISO} INFO\\s+x$`));
  assert.match(lines[2], new RegExp(`^${ISO} ERROR quiet error$`));
});

test('restore puts the original console functions back', (t) => {
  const dir = tempDir(t);
  const { target, calls } = fakeConsole();
  const original = { log: target.log, info: target.info, warn: target.warn, error: target.error };
  const capture = captureConsole(target);
  for (const name of ['log', 'info', 'warn', 'error']) assert.notEqual(target[name], original[name]);
  capture.attach(createLogFile(dir));
  target.log('while captured');

  capture.restore();
  for (const name of ['log', 'info', 'warn', 'error']) assert.equal(target[name], original[name]);
  target.log('after restore');
  target.error('after restore too');
  assert.equal(calls.length, 3);
  const text = readLog(dir);
  assert.ok(text.includes('while captured'));
  assert.ok(!text.includes('after restore'));
});

test('a console that throws does not stop the line reaching the file, or the caller', (t) => {
  const dir = tempDir(t);
  const target = {
    log: () => { throw new Error('EPIPE'); },
    info: () => { throw new Error('EPIPE'); },
    warn: () => { throw new Error('EPIPE'); },
    error: () => { throw new Error('EPIPE'); },
  };
  const capture = captureConsole(target);
  capture.attach(createLogFile(dir));
  assert.doesNotThrow(() => target.error('terminal has gone'));
  assert.match(readLog(dir), new RegExp(`^${ISO} ERROR terminal has gone\\n$`));
});

test('only the newest lines are held while there is no file', (t) => {
  const dir = tempDir(t);
  const { target, calls } = fakeConsole();
  const capture = captureConsole(target);
  const extra = 25;
  const total = LOG_MAX_PENDING + extra;
  for (let i = 0; i < total; i++) target.log(`held-${i}-end`);
  assert.equal(calls.length, total);

  capture.attach(createLogFile(dir));
  const lines = logLines(dir);
  assert.equal(lines.length, LOG_MAX_PENDING);
  assert.ok(lines[0].endsWith(`held-${extra}-end`));
  assert.ok(lines[lines.length - 1].endsWith(`held-${total - 1}-end`));
  const text = readLog(dir);
  for (let i = 0; i < extra; i++) assert.ok(!text.includes(`held-${i}-end`));
});
