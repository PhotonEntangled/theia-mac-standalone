import { NextRequest } from 'next/server';
import { relayIntegrations } from '@/app/lib/integrationsRelay';

export async function GET(request: NextRequest) {
  const toolkit = request.nextUrl.searchParams.get('toolkit') ?? '';
  return relayIntegrations(`/integrations/skills?toolkit=${encodeURIComponent(toolkit)}`, { method: 'GET' });
}

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  return relayIntegrations('/integrations/skills', { method: 'POST', body });
}
