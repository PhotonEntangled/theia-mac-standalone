// Run: node --experimental-strip-types --test tests/local-only.test.mjs
// (No test runner is installed yet; A33 adds one. This uses Node's own.)
import test from 'node:test';
import assert from 'node:assert/strict';
import { isLocalCaller, refuseNonLocal, LAN_MARK_HEADER } from '../app/lib/server/localOnly.ts';
import { isWebUrl } from '../electron/web-url.ts';

const req = (headers) => ({ headers: new Headers(headers) });
const JSON_TYPE = { 'content-type': 'application/json' };

test('the desktop app on this machine is let through', () => {
  assert.equal(isLocalCaller(req({ host: '127.0.0.1:3000', ...JSON_TYPE }), true), true);
  assert.equal(isLocalCaller(req({ host: 'localhost:3000', origin: 'http://localhost:3000', ...JSON_TYPE }), true), true);
  assert.equal(isLocalCaller(req({ host: '127.0.0.1:41233' })), true);
  assert.equal(refuseNonLocal(req({ host: '127.0.0.1:3000', ...JSON_TYPE }), true), null);
});

test('a LAN device through the HTTPS proxy is refused even though Host was rewritten', () => {
  // http-proxy with changeOrigin sends Host: 127.0.0.1:<port>; the proxy adds the mark.
  const viaProxy = req({ host: '127.0.0.1:3000', [LAN_MARK_HEADER]: '1', ...JSON_TYPE });
  assert.equal(isLocalCaller(viaProxy, true), false);
  const res = refuseNonLocal(viaProxy, true);
  assert.equal(res?.status, 403);
});

test('a LAN device talking to the server directly is refused', () => {
  assert.equal(isLocalCaller(req({ host: '192.168.1.20:3000', ...JSON_TYPE }), true), false);
  assert.equal(isLocalCaller(req({ ...JSON_TYPE }), true), false);
});

test('a web page in the browser posting to localhost is refused', () => {
  assert.equal(isLocalCaller(req({ host: 'localhost:3000', origin: 'https://evil.example', ...JSON_TYPE }), true), false);
  assert.equal(isLocalCaller(req({ host: 'localhost:3000', origin: 'null', ...JSON_TYPE }), true), false);
  // A form post needs no preflight, so a JSON body is required where asked for.
  assert.equal(isLocalCaller(req({ host: 'localhost:3000', 'content-type': 'text/plain' }), true), false);
  assert.equal(isLocalCaller(req({ host: 'localhost:3000' }), true), false);
});

test('only http(s) links are opened outside the app', () => {
  assert.equal(isWebUrl('https://example.com/a?b=1'), true);
  assert.equal(isWebUrl('http://example.com'), true);
  for (const bad of ['file:///etc/passwd', 'smb://host/share', 'ms-msdt:/id', 'javascript:alert(1)', 'x-apple.systempreferences:x', '', 'not a url', undefined]) {
    assert.equal(isWebUrl(bad), false, String(bad));
  }
});
