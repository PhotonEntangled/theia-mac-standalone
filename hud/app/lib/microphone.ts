/**
 * Which microphone Jarvis listens on.
 *
 * Left alone, the app opens whatever the operating system calls the default
 * input. On a computer with several (a webcam, a headset, a monitor, a virtual
 * cable) that is often one nobody is speaking into: the call connects, Jarvis
 * greets, and nothing the person says is ever heard. Settings → Jarvis lets a
 * person choose, and everything that opens a microphone comes through here.
 */

export interface MicChoice {
  /** The browser's id for the device; empty for the system default. */
  deviceId: string;
  label: string;
}

export interface OpenedMic {
  stream: MediaStream;
  /** What the system calls the device that actually opened. */
  label: string;
  /** The chosen microphone was not there, so the system default opened instead. */
  fallback: boolean;
}

/** A coarse class for a microphone. This, never the device name, is what a report carries. */
export type MicKind = 'default' | 'built_in' | 'bluetooth' | 'headset' | 'webcam' | 'usb' | 'virtual' | 'display' | 'other' | 'unknown';

const KINDS: Array<[MicKind, RegExp]> = [
  ['virtual', /virtual|vb-?audio|cable|voicemeeter|blackhole|loopback|soundflower|obs|nvidia broadcast|krisp|steam streaming|stereo mix|what u hear|aggregate/i],
  ['bluetooth', /bluetooth|airpods|hands-?free|\bbt\b|buds|wh-\d|wf-\d|bose|beats|jabra/i],
  ['webcam', /webcam|camera|\bcam\b|logitech (c|brio|streamcam)|facetime|\bc9\d\d\b|brio|obsbot|kiyo/i],
  ['display', /display|monitor|hdmi|displayport|\btv\b/i],
  ['headset', /headset|headphone|earphone|arctis|hyperx|corsair|razer|astro|steelseries/i],
  ['built_in', /built-?in|internal|macbook|array|realtek|conexant|intel.*smart sound|cirrus|synaptics|sst/i],
  ['usb', /usb|yeti|snowball|rode|shure|at2020|fifine|elgato|wave|scarlett|focusrite|samson|podcast|blue /i],
];

export function micKind(label: string | null | undefined): MicKind {
  if (!label) return 'unknown';
  for (const [kind, pattern] of KINDS) if (pattern.test(label)) return kind;
  return 'other';
}

/** The system's own name without the "Default - " prefix and the trailing hardware id. */
export function cleanMicLabel(label: string): string {
  return label.replace(/^(default|communications)\s*-\s*/i, '').replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)\s*$/i, '').trim();
}

/** The microphones this computer has. Labels are empty until microphone access has been allowed once. */
export async function listMicrophones(): Promise<MicChoice[]> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput' && d.deviceId !== 'default' && d.deviceId !== 'communications')
      .map((d) => ({ deviceId: d.deviceId, label: cleanMicLabel(d.label) }))
      .filter((d) => d.deviceId);
  } catch {
    return [];
  }
}

const MISSING = new Set(['NotFoundError', 'OverconstrainedError', 'DevicesNotFoundError']);

/**
 * Opens the chosen microphone, or the system default when none is chosen or
 * the chosen one is gone (unplugged, a headset left at work). The device id can
 * change when hardware is re-plugged, so the saved label is tried as well.
 */
export async function openMicrophone(
  choice: { deviceId?: string | null; label?: string | null } | null | undefined,
  audio: MediaTrackConstraints,
): Promise<OpenedMic> {
  const media = navigator.mediaDevices;
  const done = (stream: MediaStream, fallback: boolean): OpenedMic => ({
    stream,
    label: cleanMicLabel(stream.getAudioTracks()[0]?.label ?? ''),
    fallback,
  });

  let deviceId = choice?.deviceId || '';
  if (!deviceId && !choice?.label) return done(await media.getUserMedia({ audio }), false);

  if (choice?.label) {
    const match = (await listMicrophones()).find((d) => d.label && d.label === choice.label);
    if (match) deviceId = match.deviceId;
  }
  if (deviceId) {
    try {
      return done(await media.getUserMedia({ audio: { ...audio, deviceId: { exact: deviceId } } }), false);
    } catch (err) {
      if (!(err instanceof DOMException) || !MISSING.has(err.name)) throw err;
    }
  }
  return done(await media.getUserMedia({ audio }), true);
}
