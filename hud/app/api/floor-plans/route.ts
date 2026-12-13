import { NextRequest, NextResponse } from 'next/server';
import fs from 'fs';
import path from 'path';
import {
  sanitizeHotspots,
  sanitizePlanName,
  sanitizeSprites,
  type FloorPlan,
} from '../../lib/floorPlans';

/**
 * Floor plans live on this machine, next to the other Jarvis server data, so a
 * layout saved from the desktop app is the same one a phone or browser loads.
 */

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const MAX_BYTES = 20 * 1024 * 1024;

function dataDir(): string {
  const base = process.env.JARVIS_DATA_DIR || process.cwd();
  return path.join(base, 'jarvis-floor-plans');
}

function indexPath(): string {
  return path.join(dataDir(), 'index.json');
}

function imagePath(id: string): string {
  return path.join(dataDir(), `${id}.png`);
}

function isPlanId(id: string): boolean {
  return /^[0-9a-f-]{36}$/i.test(id);
}

function readPlans(): FloorPlan[] {
  try {
    const raw = fs.readFileSync(indexPath(), 'utf-8');
    const parsed = JSON.parse(raw) as { plans?: FloorPlan[] };
    if (!Array.isArray(parsed.plans)) return [];
    return parsed.plans.filter((plan) => plan && isPlanId(plan.id));
  } catch {
    return [];
  }
}

function writePlans(plans: FloorPlan[]): void {
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(indexPath(), JSON.stringify({ plans }, null, 2), 'utf-8');
}

export async function GET() {
  return NextResponse.json({ plans: readPlans() });
}

export async function POST(req: NextRequest) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: 'Expected an image upload' }, { status: 400 });
  }

  const file = form.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'Missing image' }, { status: 400 });
  }
  if (file.size <= 0 || file.size > MAX_BYTES) {
    return NextResponse.json({ error: 'Image must be under 20 MB' }, { status: 413 });
  }

  const id = crypto.randomUUID();
  const plan: FloorPlan = {
    id,
    name: sanitizePlanName(form.get('name') || file.name.replace(/\.[^.]+$/, '')),
    hotspots: [],
    sprites: [],
    updatedAt: Date.now(),
  };

  const bytes = Buffer.from(await file.arrayBuffer());
  const dir = dataDir();
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(imagePath(id), bytes);
  const plans = readPlans();
  plans.push(plan);
  writePlans(plans);
  return NextResponse.json({ plan });
}

export async function PATCH(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const id = typeof body.id === 'string' ? body.id : '';
  if (!isPlanId(id)) return NextResponse.json({ error: 'Unknown floor plan' }, { status: 404 });

  const plans = readPlans();
  const index = plans.findIndex((plan) => plan.id === id);
  if (index < 0) return NextResponse.json({ error: 'Unknown floor plan' }, { status: 404 });

  const current = plans[index];
  const next: FloorPlan = {
    ...current,
    name: body.name === undefined ? current.name : sanitizePlanName(body.name),
    hotspots: body.hotspots === undefined ? current.hotspots : sanitizeHotspots(body.hotspots),
    sprites: body.sprites === undefined ? sanitizeSprites(current.sprites) : sanitizeSprites(body.sprites),
    hideText: body.hideText === undefined ? Boolean(current.hideText) : Boolean(body.hideText),
    updatedAt: Date.now(),
  };
  plans[index] = next;
  writePlans(plans);
  return NextResponse.json({ plan: next });
}

export async function DELETE(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!isPlanId(id)) return NextResponse.json({ error: 'Unknown floor plan' }, { status: 404 });
  const plans = readPlans().filter((plan) => plan.id !== id);
  writePlans(plans);
  try { fs.unlinkSync(imagePath(id)); } catch { /* already gone */ }
  return NextResponse.json({ ok: true });
}
