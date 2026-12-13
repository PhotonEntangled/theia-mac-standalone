import { timingSafeEqual } from 'crypto';
import { getBridge } from '@/app/lib/aiProxy';

/**
 * True when the request comes from this machine's desktop app: it presents the
 * per-launch secret from the AI bridge handshake, which nothing on the network
 * can read.
 */
export function fromDesktopApp(request: Request): boolean {
  const presented = request.headers.get('x-jarvis-bridge') ?? '';
  const secret = getBridge()?.apiKey ?? '';
  if (!presented || !secret) return false;
  const a = Buffer.from(presented);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}
