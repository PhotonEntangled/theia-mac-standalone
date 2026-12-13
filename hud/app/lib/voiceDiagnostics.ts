/**
 * Turns a voice failure into something a person can act on: which step broke,
 * what that error usually means on their OS, and a snapshot of the microphone
 * situation to paste into a bug report.
 */

export type VoiceStage =
  | 'Opening microphone'
  | 'Getting voice token'
  | 'Connecting to voice service'
  | 'Voice session'
  | 'Wake word';

export type VoiceErrorReport = {
  stage: VoiceStage;
  name: string;
  message: string;
  at: string;
  title: string;
  steps: string[];
  /** The fix lives in the OS microphone privacy page, so offer to open it. */
  offerMicSettings: boolean;
  environment: Record<string, string>;
};

type Os = 'windows' | 'mac' | 'linux' | 'other';

function currentOs(): Os {
  const p = window.electron?.platform ?? navigator.platform.toLowerCase();
  if (p.startsWith('win')) return 'windows';
  if (p === 'darwin' || p.startsWith('mac')) return 'mac';
  if (p.startsWith('linux')) return 'linux';
  return 'other';
}

const PRIVACY_STEPS: Record<Os, string[]> = {
  windows: [
    'Open Settings → Privacy & security → Microphone.',
    'Turn on "Microphone access" and "Let desktop apps access your microphone". Jarvis and Chrome are desktop apps, so they will not appear in the per-app list above that switch.',
    'Open Settings → System → Sound → Input → your microphone, and make sure "Audio" is set to Allow — "Don\'t allow" hides the device from every app.',
    'Check antivirus "microphone protection" (Norton, Kaspersky, Bitdefender, ESET) for a block on Jarvis or Chrome.',
    'Quit Jarvis completely (including the tray icon) and reopen it — Windows only applies this to apps started afterwards.',
  ],
  mac: [
    'Open System Settings → Privacy & Security → Microphone.',
    'Turn Jarvis on, then quit and reopen Jarvis.',
  ],
  linux: [
    'Check that PipeWire/PulseAudio sees an input device (e.g. `pactl list short sources`).',
    'If Jarvis runs as an AppImage inside a sandbox, make sure it is allowed to use audio.',
  ],
  other: ['Check that your browser or OS allows this page to use the microphone.'],
};

const NO_DEVICE_STEPS: Record<Os, string[]> = {
  windows: [
    'Open Settings → System → Sound → Input and confirm a microphone is listed and selected.',
    'In the classic Sound control panel (Recording tab), right-click → "Show Disabled Devices" and enable your mic if it is disabled.',
    'Unplug and replug USB/Bluetooth headsets; Bluetooth headsets only expose a mic in their "Hands-Free" profile.',
    'Over Remote Desktop, enable "Record from this computer" under Local Resources → Remote audio.',
  ],
  mac: ['Open System Settings → Sound → Input and confirm a microphone is listed.'],
  linux: ['Run `pactl list short sources` and confirm an input other than a ".monitor" exists.'],
  other: ['Connect a microphone and try again.'],
};

function diagnose(
  stage: VoiceStage,
  name: string,
  message: string,
  os: Os,
  micCount: number | null,
): Pick<VoiceErrorReport, 'title' | 'steps' | 'offerMicSettings'> {
  if (stage === 'Opening microphone' || /device not found|NotFoundError|NotAllowedError|NotReadableError/i.test(`${name} ${message}`)) {
    if (name === 'NotAllowedError' || name === 'SecurityError') {
      return {
        title: 'Jarvis is not allowed to use the microphone',
        steps: PRIVACY_STEPS[os],
        offerMicSettings: os === 'windows' || os === 'mac',
      };
    }
    if (name === 'NotReadableError' || name === 'AbortError') {
      return {
        title: 'The microphone is busy or failed to start',
        steps: [
          'Close other apps that might hold the mic exclusively (Discord, Zoom, Teams, OBS, voice changers).',
          ...(os === 'windows'
            ? ['In the Sound control panel → Recording → your mic → Properties → Advanced, untick "Allow applications to take exclusive control".']
            : []),
          'Unplug and replug the microphone, then press Retry.',
        ],
        offerMicSettings: false,
      };
    }
    if (name === 'NotFoundError' || name === 'OverconstrainedError' || /device not found/i.test(message)) {
      // Windows hides every device from desktop apps when privacy access is off,
      // which looks identical to having no microphone at all.
      const steps = os === 'windows' ? [...PRIVACY_STEPS.windows, ...NO_DEVICE_STEPS.windows] : NO_DEVICE_STEPS[os];
      return {
        title:
          micCount === 0
            ? 'Jarvis cannot see any microphone'
            : 'The selected microphone is not available',
        steps,
        offerMicSettings: os === 'windows' || os === 'mac',
      };
    }
  }

  if (stage === 'Wake word' && /returning silence/i.test(message)) {
    // The words that arrive name one system's settings; show the steps for this one instead.
    return {
      title: 'The microphone is on, but no sound is coming from it',
      steps: [
        ...PRIVACY_STEPS[os],
        'If access is already allowed, the microphone Jarvis is listening on may be the wrong one or muted: pick another in Settings → Jarvis → Microphone.',
      ],
      offerMicSettings: os === 'windows' || os === 'mac',
    };
  }

  if (stage === 'Getting voice token') {
    return {
      title: 'Your account could not start a voice session',
      steps: [
        'Open Settings → Account and confirm you are signed in and have voice minutes left.',
        'If you are signed in, sign out and back in to refresh the session.',
        'Check your internet connection — this step talks to jarvisdesktop.com.',
      ],
      offerMicSettings: false,
    };
  }

  if (stage === 'Connecting to voice service' || stage === 'Voice session') {
    return {
      title: 'The voice service connection failed',
      steps: [
        'Check your internet connection and press Retry.',
        'Firewalls or VPNs that block WebRTC (UDP) traffic will stop voice from connecting — try without the VPN.',
      ],
      offerMicSettings: false,
    };
  }

  return { title: 'Something went wrong', steps: ['Press Retry. If it keeps happening, copy the details below into a bug report.'], offerMicSettings: false };
}

async function micSnapshot(): Promise<{ count: number | null; fields: Record<string, string> }> {
  const fields: Record<string, string> = {};
  let count: number | null = null;

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const inputs = devices.filter((d) => d.kind === 'audioinput');
    count = inputs.length;
    fields['Microphones visible'] = String(inputs.length);
    // Labels are blank until mic permission has been granted once.
    const labels = inputs.map((d) => d.label).filter(Boolean);
    fields['Microphone names'] = labels.length ? labels.join(' | ') : inputs.length ? '(hidden until permission is granted)' : '(none)';
    fields['Speakers visible'] = String(devices.filter((d) => d.kind === 'audiooutput').length);
  } catch (err) {
    fields['Microphones visible'] = `unknown (${err instanceof Error ? err.message : String(err)})`;
  }

  try {
    const status = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    fields['Mic permission'] = status.state;
  } catch {
    fields['Mic permission'] = 'unknown';
  }

  return { count, fields };
}

function errorParts(error: unknown): { name: string; message: string } {
  if (error instanceof Error || (typeof DOMException !== 'undefined' && error instanceof DOMException)) {
    return { name: (error as Error).name || 'Error', message: (error as Error).message };
  }
  if (typeof error === 'string') return { name: 'Error', message: error };
  try {
    return { name: 'Error', message: JSON.stringify(error) };
  } catch {
    return { name: 'Error', message: String(error) };
  }
}

export async function buildVoiceErrorReport(stage: VoiceStage, error: unknown): Promise<VoiceErrorReport> {
  const { name, message } = errorParts(error);
  const os = currentOs();
  const mic = await micSnapshot();

  return {
    stage,
    name,
    message,
    at: new Date().toISOString(),
    ...diagnose(stage, name, message, os, mic.count),
    environment: {
      OS: window.electron?.platform ?? navigator.platform,
      'Running in': window.electron?.isElectron ? 'Jarvis desktop app' : 'Browser',
      'User agent': navigator.userAgent,
      'Secure context': String(window.isSecureContext),
      ...mic.fields,
    },
  };
}

export function formatVoiceErrorReport(r: VoiceErrorReport): string {
  return [
    `Jarvis voice error — ${r.title}`,
    `Step: ${r.stage}`,
    `Error: ${r.name}: ${r.message}`,
    `Time: ${r.at}`,
    '',
    ...Object.entries(r.environment).map(([k, v]) => `${k}: ${v}`),
  ].join('\n');
}
