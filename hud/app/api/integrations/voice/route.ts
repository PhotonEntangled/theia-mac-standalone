import { relayIntegrations } from '@/app/lib/integrationsRelay';

export async function GET() {
  return relayIntegrations('/integrations/voice', { method: 'GET' });
}
