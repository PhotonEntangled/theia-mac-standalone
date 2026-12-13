import { relayIntegrations } from '@/app/lib/integrationsRelay';

export async function POST(request: Request) {
  const body = await request.json().catch(() => ({}));
  return relayIntegrations('/integrations/act', { method: 'POST', body });
}
