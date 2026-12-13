// A51 (A3 S4, S12): the shell route keeps the start and the end of long
// output, and stopping a command stops what it started.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import { keepHeadAndTail, OWN_GROUP, stopTree } from '../app/lib/server/shellRun.ts';

const MARK = '__JARVIS_CWD__';

test('short output is returned whole', () => {
  const k = keepHeadAndTail(10, 5);
  k.add('hello');
  k.add(' world');
  assert.equal(k.text(), 'hello world');
  assert.equal(k.total, 11);
});

test('output of exactly head + tail is not marked as cut', () => {
  const k = keepHeadAndTail(4, 3);
  k.add('abcdefg');
  assert.equal(k.text(), 'abcdefg');
});

test('long output keeps its start and its end, and says how much went', () => {
  const k = keepHeadAndTail(12_000, 4_000);
  for (let i = 0; i < 500; i++) k.add('x'.repeat(1_000));
  const last = `\n${MARK}/Users/someone/work\n`;
  k.add(last);
  const out = k.text();
  assert.ok(out.startsWith('x'.repeat(12_000)));
  assert.ok(out.endsWith(last), 'the working-folder marker survives');
  const total = 500_000 + last.length;
  assert.equal(k.total, total);
  assert.ok(out.includes(`[${total - 16_000} characters cut from the middle]`));
  assert.ok(out.length < 16_100, `kept ${out.length} characters`);
});

test('what is held stays bounded however much arrives, in chunks of any size', () => {
  const k = keepHeadAndTail(100, 50);
  let sent = '';
  for (let i = 0; i < 2_000; i++) {
    const chunk = String(i).padStart(1 + (i % 7), '.');
    sent += chunk;
    k.add(chunk);
  }
  const out = k.text();
  assert.ok(out.startsWith(sent.slice(0, 100)));
  assert.ok(out.endsWith(sent.slice(-50)));
  assert.ok(out.length < 220);
});

test('the route uses the keeper, its own process group, and the request signal', () => {
  const src = fs.readFileSync(new URL('../app/api/shell/route.ts', import.meta.url), 'utf8');
  assert.match(src, /keepHeadAndTail\(OUTPUT_HEAD, OUTPUT_TAIL\)/);
  assert.match(src, /\.\.\.OWN_GROUP/);
  assert.match(src, /runCommand\(command, shellPathOverride, limit, req\.signal\)/);
  assert.equal((src.match(/stopTree\(proc\)/g) || []).length, 2, 'timeout and cancel both stop the tree');
  assert.doesNotMatch(src, /proc\.kill\(\)/);
  assert.doesNotMatch(src, /stdout \+= /);
});

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const until = async (fn, ms) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return fn();
};
const firstNumber = (proc) =>
  new Promise((resolve, reject) => {
    proc.stdout.once('data', (d) => resolve(Number(String(d).trim())));
    proc.once('error', reject);
  });

test('stopping a command stops the processes it started', { skip: process.platform === 'win32' }, async () => {
  // The shell starts a child, prints the child's pid, and waits on it.
  const proc = spawn('/bin/sh', ['-c', 'sleep 60 & echo $!; wait'], { ...OWN_GROUP });
  const childPid = await firstNumber(proc);
  assert.ok(childPid > 0 && alive(childPid), 'the child is running');
  stopTree(proc, 500);
  assert.ok(await until(() => !alive(childPid) && !alive(proc.pid), 3_000), 'the child was stopped with the shell');
});

test('a command that ignores the polite signal is still stopped', { skip: process.platform === 'win32' }, async () => {
  const script = 'trap "" TERM; sleep 60 & echo $!; wait';
  const proc = spawn('/bin/sh', ['-c', script], { ...OWN_GROUP });
  const childPid = await firstNumber(proc);
  assert.ok(childPid > 0 && alive(childPid), 'the child is running');
  stopTree(proc, 300);
  assert.ok(await until(() => !alive(childPid) && !alive(proc.pid), 4_000), 'both were stopped after the grace period');
});
