import { NextRequest, NextResponse } from 'next/server';
import { forgetDriver, listPrinters } from '@/app/lib/printers';
import { identify } from '@/app/lib/printers/discover';
import { localCameraUrl } from '@/app/lib/printers/cameras';
import { addSaved, removeSaved, setBambuHost } from '@/app/lib/printers/store';
import { isPrivateHost, type FoundPrinter, type SavedPrinter } from '@/app/lib/printers/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const BRANDS: SavedPrinter['brand'][] = ['creality', 'elegoo', 'klipper', 'camera'];

/** Every printer: the Bambu account's and the ones added from the network. */
export async function GET() {
  return NextResponse.json({ printers: await listPrinters() }, { headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Adds a printer on the local network. With only an address, Jarvis works out
 * what is there; a scan result can be passed back as it was found.
 */
export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as Partial<FoundPrinter> & { accessCode?: string; cameraUrl?: string };
  const host = String(body.host ?? '').trim().replace(/^https?:\/\//, '').replace(/[:/].*$/, '');
  if (!isPrivateHost(host)) {
    return NextResponse.json({ error: 'Enter the printer\'s address on your network, like 192.168.1.50.' }, { status: 400 });
  }

  let found: FoundPrinter | null =
    body.brand && BRANDS.includes(body.brand) && (body.brand !== 'elegoo' || body.serial)
      ? { brand: body.brand, host, name: String(body.name ?? '').trim() || 'Printer', model: body.model, serial: body.serial, via: body.via === 'moonraker' ? 'moonraker' : undefined, needsAccessCode: body.needsAccessCode }
      : await identify(host);

  const cameraUrl = body.cameraUrl ? localCameraUrl(/^https?:\/\//.test(body.cameraUrl) ? body.cameraUrl : `http://${body.cameraUrl}`) : null;
  if (body.cameraUrl && !cameraUrl) {
    return NextResponse.json({ error: 'The camera address has to be on your own network.' }, { status: 400 });
  }
  if (!found && cameraUrl) found = { brand: 'camera', host, name: `Printer at ${host}` };
  if (!found) {
    return NextResponse.json(
      { error: `Nothing Jarvis recognises answered at ${host}. Check the printer is on, on this network, and (for Elegoo) in LAN mode.` },
      { status: 404 },
    );
  }

  const accessCode = String(body.accessCode ?? '').trim() || undefined;
  if (found.brand === 'elegoo' && found.needsAccessCode && !accessCode) {
    return NextResponse.json({ needsAccessCode: true, found, error: 'This printer has an access code set. Enter the code shown on its screen.' }, { status: 409 });
  }

  const saved = addSaved({
    brand: found.brand,
    host,
    name: String(body.name ?? '').trim() || found.name,
    model: found.model,
    serial: found.serial,
    via: found.via,
    accessCode,
    cameraUrl: cameraUrl ?? undefined,
  });
  return NextResponse.json({ added: { id: `lan:${saved.id}`, name: saved.name, brand: saved.brand, host: saved.host }, note: found.note });
}

/** Sets the address of a Bambu printer whose status does not give one. */
export async function PATCH(req: NextRequest) {
  const body = (await req.json().catch(() => ({}))) as { id?: string; host?: string };
  const id = String(body.id ?? '');
  const host = String(body.host ?? '').trim();
  if (!id.startsWith('bambu:')) return NextResponse.json({ error: 'Only a Bambu printer\'s address can be set this way.' }, { status: 400 });
  if (host && !isPrivateHost(host)) {
    return NextResponse.json({ error: 'Enter the printer\'s address on your network, like 192.168.1.50.' }, { status: 400 });
  }
  setBambuHost(id.slice(6), host || null);
  return NextResponse.json({ success: true });
}

export async function DELETE(req: NextRequest) {
  const id = (req.nextUrl.searchParams.get('id') ?? '').replace(/^lan:/, '');
  forgetDriver(id);
  if (!removeSaved(id)) return NextResponse.json({ error: 'That printer is not in the list.' }, { status: 404 });
  return NextResponse.json({ success: true });
}
