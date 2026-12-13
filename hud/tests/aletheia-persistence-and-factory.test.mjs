import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveJarvisDataDir } from '../app/lib/server/dataDir.ts';

test('resolveJarvisDataDir prefers JARVIS_DATA_DIR and avoids .next standalone cwd', () => {
  const prevEnv = process.env.JARVIS_DATA_DIR;
  const tmpCustom = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-datadir-'));
  try {
    process.env.JARVIS_DATA_DIR = tmpCustom;
    assert.equal(resolveJarvisDataDir(), path.resolve(tmpCustom));
    assert.equal(fs.existsSync(tmpCustom), true);
  } finally {
    if (prevEnv === undefined) delete process.env.JARVIS_DATA_DIR;
    else process.env.JARVIS_DATA_DIR = prevEnv;
    fs.rmSync(tmpCustom, { recursive: true, force: true });
  }
});

test('settings route only runs prompt upgrade when jarvis_settings already exists', () => {
  const src = fs.readFileSync(new URL('../app/api/settings/route.ts', import.meta.url), 'utf8');
  assert.match(src, /typeof cleaned\.jarvis_settings === 'string' && cleaned\.jarvis_settings\.trim\(\)/);
  assert.match(src, /resolveJarvisDataDir\(\)/);
});

test('aletheia_dispatch_factory is wired directly into live Desktop FUNCTION_REGISTRY and unpackable by default', () => {
  const factoryToolSrc = fs.readFileSync(new URL('../app/lib/aletheia-factory-tools.ts', import.meta.url), 'utf8');
  const functionsSrc = fs.readFileSync(new URL('../app/lib/functions.ts', import.meta.url), 'utf8');
  const packsSrc = fs.readFileSync(new URL('../app/lib/server/toolPacks.ts', import.meta.url), 'utf8');

  for (const action of ['list', 'get', 'dispatch', 'dispatch_pod', 'self_edit', 'abort', 'cancel', 'clear_stale', 'clear_comms']) {
    assert.ok(factoryToolSrc.includes(`'${action}'`), `missing action ${action}`);
  }
  assert.ok(factoryToolSrc.includes("name: 'aletheia_repo_intel'"));
  for (const repoAction of ['jev_glob', 'list_repos', 'clone', 'index', 'report', 'query', 'path']) {
    assert.ok(factoryToolSrc.includes(`'${repoAction}'`), `missing repo-intel action ${repoAction}`);
  }
  assert.match(functionsSrc, /\.\.\.ALETHEIA_FACTORY_FUNCTIONS/);
  assert.doesNotMatch(packsSrc, /aletheia_dispatch_factory/);
});

test('featureMapStore seeds and persists per-business feature map items inside JARVIS_DATA_DIR', () => {
  const prevEnv = process.env.JARVIS_DATA_DIR;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-fm-'));
  const tsxCli = path.resolve('packages', 'durable-pi-sidecar', 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const script = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import path from 'node:path';
    import { createRequire } from 'node:module';
    const fm = createRequire(import.meta.url)('./app/lib/server/featureMapStore.ts');
    const { getFeatureMapForMode, upsertFeatureMapItem, setFeatureMapStatus } = fm;

    const initial = getFeatureMapForMode('debby');
    assert.ok(initial.items.length >= 4);
    const added = upsertFeatureMapItem('debby', {
      code: 'D9',
      title: 'Test Feature Tile',
      summary: 'Verify persistence roundtrip',
      effort: 2,
      value: 5,
      status: 'planned',
    });
    const flipped = setFeatureMapStatus('debby', added.id, 'unlocked');
    assert.equal(flipped?.status, 'unlocked');
    const reloaded = getFeatureMapForMode('debby');
    assert.equal(reloaded.items.find((i) => i.id === added.id)?.status, 'unlocked');
    assert.equal(fs.existsSync(path.join(process.env.JARVIS_DATA_DIR, 'feature-maps.json')), true);
    console.log('FEATURE_MAP_STORE_OK');
  `;
  try {
    process.env.JARVIS_DATA_DIR = tmpDir;
    const out = execFileSync(process.execPath, [tsxCli, '--input-type=module', '-e', script], {
      cwd: process.cwd(),
      env: { ...process.env, JARVIS_DATA_DIR: tmpDir },
      encoding: 'utf8',
    });
    assert.match(out, /FEATURE_MAP_STORE_OK/);
  } finally {
    if (prevEnv === undefined) delete process.env.JARVIS_DATA_DIR;
    else process.env.JARVIS_DATA_DIR = prevEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('inferPodMode routes Paper/Debby missions to debby and keeps software default for coding', () => {
  const tsxCli = path.resolve('packages', 'durable-pi-sidecar', 'node_modules', 'tsx', 'dist', 'cli.mjs');
  const script = `
    import assert from 'node:assert/strict';
    import { createRequire } from 'node:module';
    const ft = createRequire(import.meta.url)('./app/lib/aletheia-factory-tools.ts');
    assert.equal(ft.inferPodMode('P12: Fine-Tuning Paper', 'Collins/Ellis philosophy-of-physics search'), 'debby');
    assert.equal(ft.inferPodMode('Fix Kanban Drag Bug', 'TypeScript UI patch'), 'dark-factory');
    assert.equal(ft.inferPodMode('Shorts Pipeline', 'Kurzgesagt YouTube animation storyboard'), 'kurzgesagt');
    console.log('INFER_POD_MODE_OK');
  `;
  const out = execFileSync(process.execPath, [tsxCli, '--input-type=module', '-e', script], {
    cwd: process.cwd(),
    encoding: 'utf8',
  });
  assert.match(out, /INFER_POD_MODE_OK/);
});
