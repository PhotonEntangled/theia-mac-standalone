#!/usr/bin/env node
/**
 * End-to-end stdio JSON-RPC 2.0 smoke test for aletheia-mcp-bridge.
 * Mirrors Jarvis V5 McpServerManager (protocol 2025-03-26).
 */

import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverPath = path.join(__dirname, 'index.mjs');

const proc = spawn(process.execPath, [serverPath], {
  env: { ...process.env },
  stdio: ['pipe', 'pipe', 'pipe'],
});

const pending = new Map();
let buf = '';
let nextId = 1;

proc.stdout.on('data', (chunk) => {
  buf += chunk.toString();
  const lines = buf.split('\n');
  buf = lines.pop() || '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const msg = JSON.parse(trimmed);
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      p.resolve(msg);
    }
  }
});

proc.stderr.on('data', (chunk) => {
  process.stderr.write(`[stderr] ${chunk.toString()}`);
});

function rpc(method, params) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Timeout on ${method}`));
    }, 15_000);
    pending.set(id, {
      resolve: (msg) => {
        clearTimeout(timer);
        resolve(msg);
      },
    });
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
}

async function run() {
  // 1. initialize
  const initRes = await rpc('initialize', {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'jarvis', version: '5.0.0' },
  });
  if (initRes.error) throw new Error(`initialize error: ${JSON.stringify(initRes.error)}`);

  // notifications/initialized
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');

  // 2. tools/list
  const listRes = await rpc('tools/list');
  if (listRes.error) throw new Error(`tools/list error: ${JSON.stringify(listRes.error)}`);
  const toolNames = (listRes.result?.tools || []).map((t) => t.name);

  // 3. live aletheia_status
  const statusRes = await rpc('tools/call', { name: 'aletheia_status', arguments: {} });
  if (statusRes.error || statusRes.result?.isError) {
    throw new Error(`aletheia_status error: ${JSON.stringify(statusRes)}`);
  }
  const statusPayload = JSON.parse(statusRes.result.content[0].text);

  // 4. live aletheia_video_status
  const videoRes = await rpc('tools/call', { name: 'aletheia_video_status', arguments: {} });
  if (videoRes.error || videoRes.result?.isError) {
    throw new Error(`aletheia_video_status error: ${JSON.stringify(videoRes)}`);
  }
  const videoPayload = JSON.parse(videoRes.result.content[0].text);

  // 5. live aletheia_briefings_list
  const briefingsRes = await rpc('tools/call', { name: 'aletheia_briefings_list', arguments: { status: 'all' } });
  if (briefingsRes.error || briefingsRes.result?.isError) {
    throw new Error(`aletheia_briefings_list error: ${JSON.stringify(briefingsRes)}`);
  }
  const briefingsPayload = JSON.parse(briefingsRes.result.content[0].text);

  // 6. shutdown
  await rpc('shutdown');
  proc.stdin.end();

  console.log(
    JSON.stringify(
      {
        smokeTest: 'PASS',
        serverInfo: initRes.result.serverInfo,
        protocolVersion: initRes.result.protocolVersion,
        toolsCount: toolNames.length,
        tools: toolNames,
        liveStatus: {
          ok: statusPayload.ok,
          baseUrl: statusPayload.baseUrl,
          services: statusPayload.services,
          securityLevel: statusPayload.securityLevel,
          dailySpentUsd: statusPayload.budget?.dailySpentUsd,
          dailyCapUsd: statusPayload.budget?.dailyCapUsd,
          activeLeases: statusPayload.leases?.activeCount,
          dlqCount: statusPayload.dlq?.count,
          skillsCount: statusPayload.skills?.count,
          pendingBriefingsCount: statusPayload.pendingBriefingsCount,
        },
        videoStatus: {
          localReportExists: videoPayload.local?.exists,
          resolution: videoPayload.local?.report?.resolution,
          mp4Exists: videoPayload.local?.artifacts?.localMp4?.exists,
          remoteAvailable: videoPayload.remote?.available,
        },
        briefingsCount: briefingsPayload.count,
      },
      null,
      2,
    ),
  );
}

run()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('SMOKE TEST FAILED:', err);
    proc.kill();
    process.exit(1);
  });
