import fs from 'fs';
import path from 'path';
import { NextResponse } from 'next/server';
import { parseNc } from '../../lib/cnc/preview';
import { findNcFile } from '../../lib/server/cncFiles';

export const runtime = 'nodejs';

function encode(values: number[]): string {
  const bits = Float32Array.from(values);
  return Buffer.from(bits.buffer, bits.byteOffset, bits.byteLength).toString('base64');
}

/** Finds an NC program by name and returns its toolpath, ready to draw. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const query = url.searchParams.get('q')?.trim() ?? '';
  const metaOnly = url.searchParams.get('meta') === '1';
  if (!query) {
    return NextResponse.json({ error: 'Name the NC file to preview.' }, { status: 400 });
  }

  const file = findNcFile(query);
  if (!file) {
    return NextResponse.json(
      { error: `No NC file matching “${query}” in Downloads, Desktop, or Documents.` },
      { status: 404 },
    );
  }

  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return NextResponse.json({ error: 'That NC file could not be read.' }, { status: 500 });
  }

  if (metaOnly) {
    const time = /TIME\|seconds=([0-9.]+)/.exec(text.slice(0, 4000));
    return NextResponse.json({
      name: path.basename(file).replace(/\.(nc|gcode|tap|ngc)$/i, ''),
      path: file,
      seconds: time ? Number(time[1]) : null,
    });
  }

  const preview = parseNc(text, path.basename(file));
  if (preview.cuts.length === 0 && preview.rapids.length === 0) {
    return NextResponse.json({ error: 'That file has no tool moves.' }, { status: 422 });
  }

  return NextResponse.json({
    name: preview.name,
    path: file,
    seconds: preview.seconds,
    min: preview.min,
    max: preview.max,
    cuts: encode(preview.cuts),
    rapids: encode(preview.rapids),
  });
}
