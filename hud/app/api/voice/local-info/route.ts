import { NextRequest, NextResponse } from 'next/server';
import { refuseNonLocal } from '@/app/lib/server/agent/http';
import { getLocalVoiceSidecarInfo } from '@/app/lib/server/localVoiceSidecar';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Exposes the local Python voice sidecar origin & bearer secret to loopback
 * browser clients when JARVIS_LOCAL_OWNER_MODE=true.
 */
export async function GET(req: NextRequest) {
  const refused = refuseNonLocal(req);
  if (refused) return refused;

  const info = await getLocalVoiceSidecarInfo();
  return NextResponse.json(info, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}
