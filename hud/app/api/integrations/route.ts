import { NextRequest } from 'next/server';
import { relayIntegrations } from '@/app/lib/integrationsRelay';

export async function GET(request: NextRequest) {
  const q = request.nextUrl.searchParams.get('q') ?? '';
  return relayIntegrations(`/integrations?q=${encodeURIComponent(q)}`, { method: 'GET' });
}
