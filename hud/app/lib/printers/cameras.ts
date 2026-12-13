import { bambuJpegSource, bambuRtspSource, type VideoRecord } from './bambuCamera';
import { bambuCameraPlanSettled, bambuReady } from './bambu';
import { httpMjpegSource, type FeedSource } from './feeds';
import { lanCamera, wakeCamera } from './index';
import { getPrinters } from '../bambu/mqtt-manager';
import { findSaved } from './store';
import { isPrivateHost } from './types';

/** How to get one printer's picture: which kind of stream, and where from. */
export type CameraPlan =
  | { kind: 'mjpeg'; key: string; source: FeedSource<Buffer> }
  | { kind: 'h264'; key: string; source: FeedSource<VideoRecord> }
  | { kind: 'webrtc'; url: string }
  | { kind: 'none'; note: string };

const NO_CAMERA = 'This printer has no camera Jarvis can show.';

/** A camera address is only ever fetched when it is on the local network. */
export function localCameraUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return isPrivateHost(parsed.hostname) ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export async function cameraPlan(id: string): Promise<CameraPlan> {
  if (id.startsWith('bambu:')) {
    const serial = id.slice(6);
    await bambuReady();
    const printer = getPrinters().find((p) => p.deviceId === serial);
    if (!printer) return { kind: 'none', note: 'That printer is not on the connected Bambu account.' };
    const plan = await bambuCameraPlanSettled(serial, printer.model);
    if (plan.kind === 'none' || !plan.host || !plan.accessCode) return { kind: 'none', note: plan.note ?? NO_CAMERA };
    return plan.kind === 'mjpeg'
      ? { kind: 'mjpeg', key: `bambu-jpeg:${serial}:${plan.host}`, source: bambuJpegSource(plan.host, plan.accessCode) }
      : { kind: 'h264', key: `bambu-rtsp:${serial}:${plan.host}`, source: bambuRtspSource(plan.host, plan.accessCode, plan.path) };
  }

  const saved = findSaved(id.replace(/^lan:/, ''));
  if (!saved) return { kind: 'none', note: 'That printer is no longer in the list.' };
  let camera = lanCamera(saved);
  // A printer just added is still being asked where its camera is; give it a moment.
  for (let tries = 0; camera.camera === undefined && tries < 14; tries++) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    camera = lanCamera(saved);
  }
  const url = camera.cameraUrl ? localCameraUrl(camera.cameraUrl) : null;
  if (!url || !camera.camera || camera.camera === 'none') return { kind: 'none', note: camera.cameraNote ?? NO_CAMERA };
  if (camera.camera === 'webrtc') return { kind: 'webrtc', url };
  await wakeCamera(saved).catch(() => {});
  return { kind: 'mjpeg', key: `http-mjpeg:${url}`, source: httpMjpegSource(url) };
}
