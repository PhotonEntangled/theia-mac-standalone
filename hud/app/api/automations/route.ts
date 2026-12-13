import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import type { Automation, AutomationAccount } from '../../lib/automations';

/**
 * Per-account spoken automations. Same shape as memory: a JSON file on the
 * machine, bucketed by the signed-in account, so one person's scripted lines
 * never become everyone else's defaults.
 */

type Store = Record<string, { email: string | null; automations: Automation[]; appliedSeeds: string[] }>;

function getStorePath(): string {
  const base = process.env.JARVIS_DATA_DIR || process.cwd();
  return path.join(base, 'jarvis-automations.json');
}

function readAll(): Store {
  try {
    const p = getStorePath();
    if (!fs.existsSync(p)) return {};
    return JSON.parse(fs.readFileSync(p, 'utf-8')) as Store;
  } catch {
    return {};
  }
}

function writeAll(data: Store): void {
  fs.writeFileSync(getStorePath(), JSON.stringify(data, null, 2), 'utf-8');
}

function normalizeAccount(value: unknown): string {
  if (typeof value !== 'string') return 'default';
  const trimmed = value.trim().toLowerCase();
  return trimmed ? trimmed.slice(0, 80) : 'default';
}

function bucket(all: Store, accountId: string): Store[string] {
  return all[accountId] ?? { email: null, automations: [], appliedSeeds: [] };
}

function asAccount(accountId: string, row: Store[string]): AutomationAccount {
  return {
    accountId,
    email: row.email,
    automations: row.automations ?? [],
    appliedSeeds: row.appliedSeeds ?? [],
  };
}

export async function GET(req: NextRequest) {
  const accountId = normalizeAccount(req.nextUrl.searchParams.get('accountId'));
  const all = readAll();
  return NextResponse.json(asAccount(accountId, bucket(all, accountId)));
}

export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'invalid JSON body' }, { status: 400 });
  }

  const action = typeof body.action === 'string' ? body.action : '';
  const accountId = normalizeAccount(body.accountId);
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : null;
  const all = readAll();
  const row = bucket(all, accountId);
  if (email) row.email = email;

  if (action === 'replace') {
    const incoming = Array.isArray(body.automations) ? (body.automations as Automation[]) : [];
    row.automations = incoming.filter((a) => a && typeof a.id === 'string' && typeof a.trigger === 'string');
    if (Array.isArray(body.appliedSeeds)) {
      row.appliedSeeds = (body.appliedSeeds as unknown[]).filter((s): s is string => typeof s === 'string');
    }
    all[accountId] = row;
    writeAll(all);
    return NextResponse.json(asAccount(accountId, row));
  }

  if (action === 'mark-seed') {
    const seedId = typeof body.seedId === 'string' ? body.seedId : '';
    if (seedId && !row.appliedSeeds.includes(seedId)) row.appliedSeeds.push(seedId);
    all[accountId] = row;
    writeAll(all);
    return NextResponse.json(asAccount(accountId, row));
  }

  return NextResponse.json({ error: `unknown action: ${action || '(none)'}` }, { status: 400 });
}
