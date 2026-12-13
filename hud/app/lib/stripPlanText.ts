/**
 * Drops short, small blobs from a floor-plan drawing.
 * Walls and fixtures stay because they are large or run a long way.
 * Room names and dimensions are compact marks, so they go.
 * The image keeps its size, so device boxes stay aligned.
 */

const BASE_EDGE = 1254;
const BASE_AREA = 900;
const BASE_SPAN = 72;

export function stripPlanText(data: Uint8ClampedArray, width: number, height: number): boolean {
  const count = width * height;
  const fg = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    if (data[i * 4 + 3] > 12) fg[i] = 1;
  }

  const labels = new Int32Array(count);
  const parent = [0];
  let blobs = 0;
  const find = (id: number): number => {
    while (parent[id] !== id) {
      parent[id] = parent[parent[id]];
      id = parent[id];
    }
    return id;
  };

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!fg[i]) continue;
      const left = x > 0 && fg[i - 1] ? labels[i - 1] : 0;
      const up = y > 0 && fg[i - width] ? labels[i - width] : 0;
      if (!left && !up) {
        blobs += 1;
        parent[blobs] = blobs;
        labels[i] = blobs;
      } else if (left && up) {
        labels[i] = left;
        parent[find(up)] = find(left);
      } else {
        labels[i] = left || up;
      }
    }
  }

  const stats = new Map<number, { n: number; minX: number; minY: number; maxX: number; maxY: number }>();
  for (let i = 0; i < count; i++) {
    if (!fg[i]) continue;
    const id = find(labels[i]);
    labels[i] = id;
    let stat = stats.get(id);
    if (!stat) {
      stat = { n: 0, minX: width, minY: height, maxX: 0, maxY: 0 };
      stats.set(id, stat);
    }
    const x = i % width;
    const y = (i / width) | 0;
    stat.n += 1;
    if (x < stat.minX) stat.minX = x;
    if (y < stat.minY) stat.minY = y;
    if (x > stat.maxX) stat.maxX = x;
    if (y > stat.maxY) stat.maxY = y;
  }

  const scale = Math.max(width, height) / BASE_EDGE;
  const maxArea = BASE_AREA * scale * scale;
  const maxSpan = BASE_SPAN * scale;
  const drop = new Set<number>();
  for (const [id, stat] of stats) {
    const span = Math.max(stat.maxX - stat.minX + 1, stat.maxY - stat.minY + 1);
    if (stat.n < maxArea && span < maxSpan) drop.add(id);
  }
  if (!drop.size) return false;

  let changed = false;
  for (let i = 0; i < count; i++) {
    if (!drop.has(labels[i]) || data[i * 4 + 3] === 0) continue;
    data[i * 4 + 3] = 0;
    changed = true;
  }
  return changed;
}
