/** Floor-plan layouts shared by every client of this Jarvis machine. */

export interface FloorPlanHotspot {
  id: string;
  entityId: string;
  /** Top-left and size, each 0–1 relative to the floor-plan image. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface FloorPlanSprite {
  id: string;
  spriteId: string;
  /** Top-left and size, each 0–1 relative to the floor-plan image. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Clockwise degrees. Missing means upright. */
  rotation?: number;
  /** Light or switch this sprite controls, for lamps and similar. */
  entityId?: string;
}

export interface FloorPlan {
  id: string;
  name: string;
  hotspots: FloorPlanHotspot[];
  sprites: FloorPlanSprite[];
  /** When true, room names and dimensions are hidden on the drawing. */
  hideText?: boolean;
  updatedAt: number;
}

function sanitizeRotation(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  const wrapped = ((n % 360) + 360) % 360;
  return Math.round(wrapped * 10) / 10;
}

function clamp01(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.min(1, Math.max(0, n));
}

export function sanitizePlanName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return (name || 'Floor plan').slice(0, 80);
}

export function sanitizeHotspots(value: unknown): FloorPlanHotspot[] {
  if (!Array.isArray(value)) return [];
  const out: FloorPlanHotspot[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const hotspot = raw as Record<string, unknown>;
    if (typeof hotspot.id !== 'string' || typeof hotspot.entityId !== 'string') continue;
    const entityId = hotspot.entityId.trim();
    if (!entityId) continue;
    const x = clamp01(hotspot.x);
    const y = clamp01(hotspot.y);
    const w = Math.min(clamp01(hotspot.w), 1 - x);
    const h = Math.min(clamp01(hotspot.h), 1 - y);
    if (w < 0.01 || h < 0.01) continue;
    out.push({
      id: hotspot.id.slice(0, 80),
      entityId: entityId.slice(0, 200),
      x, y, w, h,
    });
  }
  return out.slice(0, 80);
}

export function sanitizeSprites(value: unknown): FloorPlanSprite[] {
  if (!Array.isArray(value)) return [];
  const out: FloorPlanSprite[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') continue;
    const sprite = raw as Record<string, unknown>;
    if (typeof sprite.id !== 'string' || typeof sprite.spriteId !== 'string') continue;
    if (!/^[a-z0-9-]{1,40}$/.test(sprite.spriteId)) continue;
    const x = clamp01(sprite.x);
    const y = clamp01(sprite.y);
    const w = Math.min(clamp01(sprite.w), 1 - x);
    const h = Math.min(clamp01(sprite.h), 1 - y);
    if (w < 0.01 || h < 0.01) continue;
    const entityId = typeof sprite.entityId === 'string' ? sprite.entityId.trim().slice(0, 200) : '';
    const rotation = sanitizeRotation(sprite.rotation);
    out.push({
      id: sprite.id.slice(0, 80),
      spriteId: sprite.spriteId,
      x, y, w, h,
      ...(rotation ? { rotation } : {}),
      ...(entityId ? { entityId } : {}),
    });
  }
  return out.slice(0, 120);
}
