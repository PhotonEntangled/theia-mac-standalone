/**
 * Turns an NC program into line segments the CNC page can draw.
 *
 * Moves shorter than a fifth of a millimetre are folded into the next one, so a
 * pocket written as tens of thousands of tiny steps stays a single draw call
 * without losing the shape.
 */

export interface NcPreview {
  name: string;
  /** Machining time from the program header, when it has one. */
  seconds: number | null;
  /** XYZ pairs in Three.js space: CNC X, CNC Z up, CNC Y. */
  cuts: number[];
  rapids: number[];
  min: [number, number, number];
  max: [number, number, number];
}

const WORD = /([A-Za-z])\s*([+-]?(?:\d+\.?\d*|\.\d+))/g;
const KEEP_MM = 0.2;

function pushPair(
  into: number[],
  min: [number, number, number],
  max: [number, number, number],
  ax: number, ay: number, az: number,
  bx: number, by: number, bz: number,
  bounds: boolean,
) {
  into.push(ax, ay, az, bx, by, bz);
  if (!bounds) return;
  for (const [x, y, z] of [[ax, ay, az], [bx, by, bz]] as const) {
    if (x < min[0]) min[0] = x;
    if (y < min[1]) min[1] = y;
    if (z < min[2]) min[2] = z;
    if (x > max[0]) max[0] = x;
    if (y > max[1]) max[1] = y;
    if (z > max[2]) max[2] = z;
  }
}

/** CNC millimetres to the scene: X right, Z up, Y depth. */
function scene(x: number, y: number, z: number): [number, number, number] {
  return [x, z, y];
}

export function decodeFloats(encoded: string): Float32Array {
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Float32Array(bytes.buffer);
}

export function parseNc(text: string, name = 'Toolpath'): NcPreview {
  const time = /TIME\|seconds=([0-9.]+)/.exec(text);
  let x = 0;
  let y = 0;
  let z = 0;
  let absolute = true;
  let inch = false;
  let motion: 0 | 1 | null = null;

  const cuts: number[] = [];
  const rapids: number[] = [];
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];

  let cutting = false;
  let kept: [number, number, number] | null = null;
  let pending: [number, number, number] | null = null;

  const flush = () => {
    if (cutting && pending && kept) {
      const [a, b, c] = scene(...kept);
      const [d, e, f] = scene(...pending);
      pushPair(cuts, min, max, a, b, c, d, e, f, true);
    }
    cutting = false;
    kept = null;
    pending = null;
  };

  for (const raw of text.split('\n')) {
    const semi = raw.indexOf(';');
    const code = (semi === -1 ? raw : raw.slice(0, semi)).replace(/\([^)]*\)/g, '');
    if (!code.trim()) continue;

    let nx = x;
    let ny = y;
    let nz = z;
    let move = false;
    let nextMotion: 0 | 1 | null = motion;
    WORD.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = WORD.exec(code))) {
      const letter = match[1].toUpperCase();
      const value = Number(match[2]);
      if (!Number.isFinite(value)) continue;
      if (letter === 'G') {
        const g = Math.round(value);
        if (g === 0 || g === 1) nextMotion = g as 0 | 1;
        else if (g === 20) inch = true;
        else if (g === 21) inch = false;
        else if (g === 90) absolute = true;
        else if (g === 91) absolute = false;
      } else if (letter === 'X' || letter === 'Y' || letter === 'Z') {
        const scaled = value * (inch ? 25.4 : 1);
        const next = absolute
          ? scaled
          : (letter === 'X' ? x : letter === 'Y' ? y : z) + scaled;
        if (letter === 'X') nx = next;
        else if (letter === 'Y') ny = next;
        else nz = next;
        move = true;
      }
    }

    if (nextMotion !== motion) flush();
    motion = nextMotion;

    if (!move || motion === null) {
      x = nx;
      y = ny;
      z = nz;
      continue;
    }

    if (motion === 0) {
      flush();
      // Safe-height travels are just the machine hopping between cuts.
      if (z <= 2 || nz <= 2) {
        const [a, b, c] = scene(x, y, z);
        const [d, e, f] = scene(nx, ny, nz);
        pushPair(rapids, min, max, a, b, c, d, e, f, false);
      }
    } else if (nx !== x || ny !== y || nz !== z) {
      if (!cutting) {
        kept = [x, y, z];
        cutting = true;
      }
      const dist = Math.hypot(nx - kept![0], ny - kept![1], nz - kept![2]);
      if (dist >= KEEP_MM) {
        const [a, b, c] = scene(...kept!);
        const [d, e, f] = scene(nx, ny, nz);
        pushPair(cuts, min, max, a, b, c, d, e, f, true);
        kept = [nx, ny, nz];
        pending = null;
      } else {
        pending = [nx, ny, nz];
      }
    }

    x = nx;
    y = ny;
    z = nz;
  }
  flush();

  if (!Number.isFinite(min[0])) {
    min[0] = min[1] = min[2] = 0;
    max[0] = max[1] = max[2] = 1;
  }

  return {
    name: name.replace(/\.(nc|gcode|tap|ngc)$/i, ''),
    seconds: time && Number.isFinite(Number(time[1])) ? Number(time[1]) : null,
    cuts,
    rapids,
    min,
    max,
  };
}
