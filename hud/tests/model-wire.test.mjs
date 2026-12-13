import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { agentProxy, bearerAuthorization, engineProviderSettings, getAiProxy, modelWire, modelWireErrorMessage, openAiAuthHeaders } from '../app/lib/aiProxy.ts';

const ALETHEIA = 'http://127.0.0.1:30190/api/aletheia/v1';

test('Aletheia coder wire and voice paths resolve together, with a non-empty auth header', () => {
  const previous = {
    JARVIS_AI_PROXY: process.env.JARVIS_AI_PROXY,
    JARVIS_AI_PROXY_SECRET: process.env.JARVIS_AI_PROXY_SECRET,
    ALETHEIA_AUTH_TOKEN: process.env.ALETHEIA_AUTH_TOKEN,
    JARVIS_LOCAL_OWNER_MODE: process.env.JARVIS_LOCAL_OWNER_MODE,
  };
  process.env.JARVIS_AI_PROXY = ALETHEIA;
  process.env.JARVIS_AI_PROXY_SECRET = 'unit-test-secret-1234';
  delete process.env.ALETHEIA_AUTH_TOKEN;
  process.env.JARVIS_LOCAL_OWNER_MODE = 'true';
  try {
    const proxy = getAiProxy();
    assert.ok(proxy);
    const coder = modelWire(proxy.baseURL, 'responses');
    const voice = modelWire(proxy.baseURL, 'chat');
    assert.equal(coder.wireApi, 'responses');
    assert.equal(coder.path, 'responses');
    assert.equal(coder.url, `${ALETHEIA}/responses`);
    assert.equal(voice.wireApi, 'chat');
    assert.equal(voice.path, 'chat/completions');
    assert.equal(voice.url, `${ALETHEIA}/chat/completions`);
    assert.match(modelWireErrorMessage('HTTP 404 Not Found', coder), new RegExp(coder.url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.equal(modelWireErrorMessage('fetch failed', coder), `fetch failed (POST ${coder.url})`);

    const settings = engineProviderSettings({
      baseURL: proxy.baseURL,
      apiKey: proxy.apiKey,
      model: 'xiaomi/mimo-v2.6-pro',
      effort: 'medium',
      cwd: 'C:\\tmp',
    });
    assert.equal(settings['model_providers.jarvis.wire_api'], coder.wireApi);
    assert.equal(settings['model_providers.jarvis.base_url'], ALETHEIA);

    const headers = openAiAuthHeaders(proxy.apiKey);
    assert.equal(headers.Authorization, bearerAuthorization(proxy.apiKey));
    assert.match(headers.Authorization, /^Bearer \S+$/);
    assert.ok(headers.Authorization.slice('Bearer '.length).length > 0);
    assert.equal(headers['Content-Type'], 'application/json');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('coder provider settings build the Aletheia Responses URL from a loopback bridge', async () => {
  const previous = {
    JARVIS_AI_PROXY: process.env.JARVIS_AI_PROXY,
    JARVIS_AI_PROXY_SECRET: process.env.JARVIS_AI_PROXY_SECRET,
    ALETHEIA_AUTH_TOKEN: process.env.ALETHEIA_AUTH_TOKEN,
    JARVIS_DATA_DIR: process.env.JARVIS_DATA_DIR,
    JARVIS_LOCAL_OWNER_MODE: process.env.JARVIS_LOCAL_OWNER_MODE,
    fetch: globalThis.fetch,
  };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-model-wire-'));
  fs.writeFileSync(path.join(dataDir, 'ai-proxy.json'), JSON.stringify({ port: 45678, secret: 'loopback-secret' }));
  delete process.env.JARVIS_AI_PROXY;
  delete process.env.JARVIS_AI_PROXY_SECRET;
  delete process.env.ALETHEIA_AUTH_TOKEN;
  delete process.env.JARVIS_LOCAL_OWNER_MODE;
  process.env.JARVIS_DATA_DIR = dataDir;
  globalThis.fetch = async () => ({ ok: false, json: async () => null });
  try {
    const proxy = await agentProxy('coder');
    assert.ok(proxy);
    const settings = engineProviderSettings({
      baseURL: proxy.baseURL,
      apiKey: proxy.apiKey,
      model: 'xiaomi/mimo-v2.6-pro',
      effort: 'medium',
      cwd: 'C:\\tmp',
    });
    const coder = modelWire(settings['model_providers.jarvis.base_url'], settings['model_providers.jarvis.wire_api']);
    assert.equal(coder.wireApi, 'responses');
    assert.equal(coder.url, 'http://127.0.0.1:30190/api/aletheia/v1/responses');
  } finally {
    globalThis.fetch = previous.fetch;
    for (const [key, value] of Object.entries(previous)) {
      if (key === 'fetch') continue;
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
