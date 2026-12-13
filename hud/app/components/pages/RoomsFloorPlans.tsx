'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import type { FloorPlan, FloorPlanHotspot, FloorPlanSprite } from '../../lib/floorPlans';
import { ErrorNote } from '../ErrorNote';
import { removeImageBackground } from '../../lib/removeImageBackground';
import { stripPlanText } from '../../lib/stripPlanText';
import floorSpriteManifest from '../../lib/floorSpriteManifest.json';

interface Device {
  entity_id: string;
  state: string;
  attributes: { friendly_name?: string };
}

interface Props {
  entities: Device[];
  onCallService: (domain: string, service: string, entityId: string) => void;
}

const CONTROLLABLE = ['light', 'switch', 'fan', 'cover', 'lock', 'media_player', 'climate'];
const LIGHTS = ['light', 'switch'];

interface CatalogSprite {
  id: string;
  name: string;
  width: number;
  height: number;
  linkLight: boolean;
}

const SPRITES = floorSpriteManifest as CatalogSprite[];
const SPRITE_BY_ID = new Map(SPRITES.map((sprite) => [sprite.id, sprite]));
const ON_STATES = new Set(['on', 'playing', 'idle', 'open', 'unlocked', 'home']);
const MIN_BOX = 0.025;

type Corner = 'nw' | 'ne' | 'sw' | 'se';

function domainOf(entityId: string): string {
  return entityId.split('.')[0] ?? entityId;
}

function deviceName(device: Device | undefined, entityId: string): string {
  return device?.attributes.friendly_name
    ?? entityId.replace(/_/g, ' ').replace(/^[^.]+\./, '');
}

function deviceIsOn(device: Device | undefined): boolean {
  return !!device && ON_STATES.has(device.state);
}

function nameFromFile(file: File): string {
  const base = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim();
  return base || 'Floor plan';
}

function localPoint(event: React.PointerEvent, el: HTMLElement): { x: number; y: number } {
  const rect = el.getBoundingClientRect();
  const x = rect.width ? (event.clientX - rect.left) / rect.width : 0;
  const y = rect.height ? (event.clientY - rect.top) / rect.height : 0;
  return {
    x: Math.min(1, Math.max(0, x)),
    y: Math.min(1, Math.max(0, y)),
  };
}

function moveBox<T extends { x: number; y: number; w: number; h: number }>(orig: T, dx: number, dy: number): T {
  return {
    ...orig,
    x: Math.min(1 - orig.w, Math.max(0, orig.x + dx)),
    y: Math.min(1 - orig.h, Math.max(0, orig.y + dy)),
  };
}

function resizeBox<T extends { x: number; y: number; w: number; h: number }>(orig: T, corner: Corner, dx: number, dy: number): T {
  let { x, y, w, h } = orig;
  if (corner === 'ne' || corner === 'se') w = Math.max(MIN_BOX, w + dx);
  if (corner === 'sw' || corner === 'se') h = Math.max(MIN_BOX, h + dy);
  if (corner === 'nw' || corner === 'sw') {
    const next = Math.min(x + w - MIN_BOX, Math.max(0, x + dx));
    w = w + (x - next);
    x = next;
  }
  if (corner === 'nw' || corner === 'ne') {
    const next = Math.min(y + h - MIN_BOX, Math.max(0, y + dy));
    h = h + (y - next);
    y = next;
  }
  if (x + w > 1) w = 1 - x;
  if (y + h > 1) h = 1 - y;
  return { ...orig, x, y, w, h };
}

const plainPlanCache = new Map<string, string>();

async function plainFloorPlan(src: string): Promise<string> {
  const response = await fetch(src);
  if (!response.ok) throw new Error('Could not read the floor plan');
  const blob = await response.blob();
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not prepare the floor plan');
    ctx.drawImage(bitmap, 0, 0);
    const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
    stripPlanText(image.data, canvas.width, canvas.height);
    ctx.putImageData(image, 0, 0);
    const out = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!out) throw new Error('Could not prepare the floor plan');
    return URL.createObjectURL(out);
  } finally {
    bitmap.close?.();
  }
}

function spriteAngle(sprite: FloorPlanSprite): number {
  return sprite.rotation ?? 0;
}

function spriteTransform(sprite: FloorPlanSprite): React.CSSProperties {
  const rotation = spriteAngle(sprite);
  return {
    left: `${sprite.x * 100}%`,
    top: `${sprite.y * 100}%`,
    width: `${sprite.w * 100}%`,
    height: `${sprite.h * 100}%`,
    transform: rotation ? `rotate(${rotation}deg)` : undefined,
    transformOrigin: 'center center',
  };
}

function pointerAngle(point: { x: number; y: number }, sprite: FloorPlanSprite): number {
  const cx = sprite.x + sprite.w / 2;
  const cy = sprite.y + sprite.h / 2;
  return Math.atan2(point.y - cy, point.x - cx) * (180 / Math.PI);
}

function rotateSprite(orig: FloorPlanSprite, point: { x: number; y: number }, startPointer: number): FloorPlanSprite {
  let rotation = spriteAngle(orig) + (pointerAngle(point, orig) - startPointer);
  rotation = ((rotation % 360) + 360) % 360;
  const quarter = Math.round(rotation / 90) * 90;
  if (Math.abs(rotation - quarter) < 6) rotation = ((quarter % 360) + 360) % 360;
  return { ...orig, rotation: Math.round(rotation * 10) / 10 };
}

function resizeRotated(orig: FloorPlanSprite, corner: Corner, dx: number, dy: number): FloorPlanSprite {
  const rad = (spriteAngle(orig) * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const localDx = dx * cos + dy * sin;
  const localDy = -dx * sin + dy * cos;
  let dw = 0;
  let dh = 0;
  if (corner === 'ne' || corner === 'se') dw = localDx;
  else dw = -localDx;
  if (corner === 'sw' || corner === 'se') dh = localDy;
  else dh = -localDy;
  const w = Math.min(1, Math.max(MIN_BOX, orig.w + dw));
  const h = Math.min(1, Math.max(MIN_BOX, orig.h + dh));
  let x = orig.x + orig.w / 2 - w / 2;
  let y = orig.y + orig.h / 2 - h / 2;
  x = Math.min(1 - w, Math.max(0, x));
  y = Math.min(1 - h, Math.max(0, y));
  return { ...orig, x, y, w, h };
}

function floorLevel(name: string): string {
  const n = name.toLowerCase();
  if (/\b(first|1st|ground|main)\b/.test(n)) return 'Ground level';
  if (/\b(second|2nd|upper)\b/.test(n)) return 'Upper level';
  if (/\b(third|3rd)\b/.test(n)) return 'Third level';
  if (/\b(basement|lower)\b/.test(n)) return 'Lower level';
  return 'Floor plan';
}

function PlanCanvas({
  plan,
  devices,
  editing,
  placingName,
  selectedId,
  selectedSpriteId,
  onSelect,
  onSelectSprite,
  onToggle,
  onCommit,
  onCommitSprites,
  onPlace,
  onRemoveHotspot,
  onRemoveSprite,
  onAttachSprite,
}: {
  plan: FloorPlan;
  devices: Map<string, Device>;
  editing: boolean;
  placingName: string | null;
  selectedId: string | null;
  selectedSpriteId: string | null;
  onSelect: (id: string) => void;
  onSelectSprite: (id: string) => void;
  onToggle: (entityId: string) => void;
  onCommit: (hotspots: FloorPlanHotspot[]) => void;
  onCommitSprites: (sprites: FloorPlanSprite[]) => void;
  onPlace: (box: { x: number; y: number; w: number; h: number }) => void;
  onRemoveHotspot: (id: string) => void;
  onRemoveSprite: (id: string) => void;
  onAttachSprite: (id: string) => void;
}) {
  const fullSrc = `/api/floor-plans/image?id=${plan.id}&v=${plan.updatedAt}`;
  const [plainSrc, setPlainSrc] = useState<string | null>(null);
  const [ratio, setRatio] = useState<number | null>(null);
  const src = plan.hideText ? plainSrc ?? '' : fullSrc;

  useEffect(() => {
    if (!plan.hideText) return;
    let cancelled = false;
    const key = `${plan.id}:${plan.updatedAt}`;
    const cached = plainPlanCache.get(key);
    if (cached) {
      setPlainSrc(cached);
      return;
    }
    plainFloorPlan(fullSrc).then((url) => {
      plainPlanCache.set(key, url);
      if (!cancelled) setPlainSrc(url);
    }).catch(() => { if (!cancelled) setPlainSrc(null); });
    return () => { cancelled = true; };
  }, [plan.hideText, plan.id, plan.updatedAt, fullSrc]);
  const stageRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<
    | { kind: 'create'; x: number; y: number }
    | { kind: 'move'; id: string; x: number; y: number; orig: FloorPlanHotspot }
    | { kind: 'resize'; id: string; corner: Corner; x: number; y: number; orig: FloorPlanHotspot }
    | { kind: 'move-sprite'; id: string; x: number; y: number; orig: FloorPlanSprite }
    | { kind: 'resize-sprite'; id: string; corner: Corner; x: number; y: number; orig: FloorPlanSprite }
    | { kind: 'rotate-sprite'; id: string; orig: FloorPlanSprite; pointerAngle: number }
    | null
  >(null);
  const [live, setLive] = useState<FloorPlanHotspot[] | null>(null);
  const [spriteLive, setSpriteLive] = useState<FloorPlanSprite[] | null>(null);
  const [draft, setDraft] = useState<{ x: number; y: number; w: number; h: number } | null>(null);
  const hotspots = live ?? plan.hotspots;
  const sprites = spriteLive ?? plan.sprites ?? [];
  const boxesRef = useRef(hotspots);
  const spritesRef = useRef(sprites);
  const draftRef = useRef(draft);
  boxesRef.current = hotspots;
  spritesRef.current = sprites;
  draftRef.current = draft;

  useEffect(() => {
    if (!dragRef.current) setLive(null);
  }, [plan.hotspots, plan.id]);

  useEffect(() => {
    if (!dragRef.current) setSpriteLive(null);
  }, [plan.sprites, plan.id]);

  const updateDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const stage = stageRef.current;
    const drag = dragRef.current;
    if (!stage || !drag) return;
    const point = localPoint(event, stage);
    if (drag.kind === 'create') {
      const box = {
        x: Math.min(drag.x, point.x),
        y: Math.min(drag.y, point.y),
        w: Math.abs(point.x - drag.x),
        h: Math.abs(point.y - drag.y),
      };
      draftRef.current = box;
      setDraft(box);
      return;
    }
    if (drag.kind === 'rotate-sprite') {
      const next = rotateSprite(drag.orig, point, drag.pointerAngle);
      const boxes = spritesRef.current.map((sprite) => sprite.id === drag.id ? next : sprite);
      spritesRef.current = boxes;
      setSpriteLive(boxes);
      return;
    }
    const dx = point.x - drag.x;
    const dy = point.y - drag.y;
    if (drag.kind === 'move-sprite' || drag.kind === 'resize-sprite') {
      const next = drag.kind === 'move-sprite'
        ? moveBox(drag.orig, dx, dy)
        : spriteAngle(drag.orig)
          ? resizeRotated(drag.orig, drag.corner, dx, dy)
          : resizeBox(drag.orig, drag.corner, dx, dy);
      const boxes = spritesRef.current.map((sprite) => sprite.id === drag.id ? next : sprite);
      spritesRef.current = boxes;
      setSpriteLive(boxes);
      return;
    }
    const next = drag.kind === 'move'
      ? moveBox(drag.orig, dx, dy)
      : resizeBox(drag.orig, drag.corner, dx, dy);
    const boxes = boxesRef.current.map((hotspot) => hotspot.id === drag.id ? next : hotspot);
    boxesRef.current = boxes;
    setLive(boxes);
  };

  const finishDrag = () => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    if (drag.kind === 'create') {
      const box = draftRef.current;
      draftRef.current = null;
      setDraft(null);
      if (box && box.w >= MIN_BOX && box.h >= MIN_BOX) onPlace(box);
      return;
    }
    if (drag.kind === 'move-sprite' || drag.kind === 'resize-sprite' || drag.kind === 'rotate-sprite') {
      const committed = spritesRef.current;
      setSpriteLive(null);
      const current = plan.sprites ?? [];
      const changed = committed.length !== current.length || committed.some((box, i) => {
        const orig = current[i];
        return !orig || box.id !== orig.id || box.x !== orig.x || box.y !== orig.y || box.w !== orig.w || box.h !== orig.h || spriteAngle(box) !== spriteAngle(orig);
      });
      if (changed) onCommitSprites(committed);
      return;
    }
    const committed = boxesRef.current;
    setLive(null);
    const changed = committed.length !== plan.hotspots.length || committed.some((box, i) => {
      const orig = plan.hotspots[i];
      return !orig || box.id !== orig.id || box.x !== orig.x || box.y !== orig.y || box.w !== orig.w || box.h !== orig.h;
    });
    if (changed) onCommit(committed);
  };

  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden [container-type:size]">
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-4 py-4">
        <div
          className="relative max-w-full"
          style={ratio ? {
            width: `min(100cqw, calc(100cqh * ${ratio}))`,
            aspectRatio: String(ratio),
          } : { width: '100%', height: '70%' }}
        >
          <div className="pointer-events-none absolute inset-0 z-0">
            {sprites.map((sprite) => {
              const catalog = SPRITE_BY_ID.get(sprite.spriteId);
              if (!catalog) return null;
              const linked = sprite.entityId ? devices.get(sprite.entityId) : undefined;
              const on = deviceIsOn(linked);
              return (
                <img
                  key={sprite.id}
                  src={`/assets/floor-sprites/${catalog.id}.png`}
                  alt=""
                  draggable={false}
                  className="absolute select-none"
                  style={{
                    ...spriteTransform(sprite),
                    filter: on ? 'drop-shadow(0 0 10px rgba(251,191,36,0.95))' : undefined,
                  }}
                />
              );
            })}
          </div>
          {src && (
          <img
            src={src}
            alt={plan.name}
            draggable={false}
            className="pointer-events-none relative z-10 block h-full w-full select-none"
            onLoad={(event) => {
              const img = event.currentTarget;
              if (img.naturalWidth && img.naturalHeight) setRatio(img.naturalWidth / img.naturalHeight);
            }}
          />
          )}
          <div
            ref={stageRef}
            className="absolute inset-0 touch-none"
            style={{ cursor: placingName ? 'crosshair' : 'default' }}
          onPointerDown={(event) => {
            if (!placingName || event.target !== event.currentTarget) return;
            const point = localPoint(event, event.currentTarget);
            dragRef.current = { kind: 'create', x: point.x, y: point.y };
            setDraft({ x: point.x, y: point.y, w: 0, h: 0 });
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={updateDrag}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
        >
          {sprites.map((sprite) => {
            const catalog = SPRITE_BY_ID.get(sprite.spriteId);
            if (!catalog) return null;
            const selected = editing && selectedSpriteId === sprite.id;
            const linked = sprite.entityId ? devices.get(sprite.entityId) : undefined;
            const interactive = editing || !!sprite.entityId;
            if (!interactive) return null;
            return (
              <div
                key={sprite.id}
                className="absolute touch-none"
                style={{
                  ...spriteTransform(sprite),
                  cursor: editing ? 'move' : 'pointer',
                  outline: selected ? '1px solid rgba(34,211,238,0.9)' : undefined,
                }}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  if (!editing) return;
                  onSelectSprite(sprite.id);
                  const stage = stageRef.current;
                  if (!stage) return;
                  const point = localPoint(event, stage);
                  dragRef.current = { kind: 'move-sprite', id: sprite.id, x: point.x, y: point.y, orig: sprite };
                  stage.setPointerCapture(event.pointerId);
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  if (editing) onSelectSprite(sprite.id);
                  else if (sprite.entityId) onToggle(sprite.entityId);
                }}
              >
                {sprite.entityId && (
                  <span className="pointer-events-none absolute left-0 top-full max-w-[140%] truncate pt-0.5 font-sans text-[11px] font-semibold text-amber-200"
                    style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)', transform: `rotate(${-spriteAngle(sprite)}deg)`, transformOrigin: 'top left' }}>
                    {deviceName(linked, sprite.entityId)}
                  </span>
                )}
                {selected && (
                  <>
                    <button
                      type="button"
                      aria-label={`Remove ${catalog.name}`}
                      className="absolute left-1/2 z-10 flex h-6 w-6 -translate-x-1/2 items-center justify-center rounded-full font-sans text-sm text-white"
                      style={{ top: -14, background: 'rgba(0,0,0,0.75)', border: '1px solid rgba(255,255,255,0.25)' }}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        onRemoveSprite(sprite.id);
                      }}
                    >
                      ×
                    </button>
                    {catalog.linkLight && (
                      <button
                        type="button"
                        className="absolute right-0 z-10 rounded px-1.5 py-0.5 font-mono text-[9px] uppercase tracking-widest text-amber-100"
                        style={{ top: -14, background: 'rgba(0,0,0,0.75)', border: '1px solid rgba(251,191,36,0.55)' }}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          onAttachSprite(sprite.id);
                        }}
                      >
                        Light
                      </button>
                    )}
                    <span
                      aria-hidden
                      className="pointer-events-none absolute left-1/2 w-px -translate-x-1/2"
                      style={{ top: -22, height: 22, background: 'rgba(34,211,238,0.85)' }}
                    />
                    <span
                      role="presentation"
                      aria-label={`Rotate ${catalog.name}`}
                      className="absolute left-1/2 z-10 h-4 w-4 -translate-x-1/2 rounded-full"
                      style={{ top: -30, background: '#22d3ee', cursor: 'grab', boxShadow: '0 0 8px rgba(34,211,238,0.8)' }}
                      onPointerDown={(event) => {
                        event.stopPropagation();
                        const stage = stageRef.current;
                        if (!stage) return;
                        const point = localPoint(event, stage);
                        dragRef.current = {
                          kind: 'rotate-sprite',
                          id: sprite.id,
                          orig: sprite,
                          pointerAngle: pointerAngle(point, sprite),
                        };
                        stage.setPointerCapture(event.pointerId);
                      }}
                    />
                    {(['nw', 'ne', 'sw', 'se'] as Corner[]).map((corner) => (
                      <span
                        key={corner}
                        role="presentation"
                        className="absolute z-10 h-3.5 w-3.5 rounded-sm"
                        style={{
                          left: corner === 'nw' || corner === 'sw' ? 0 : '100%',
                          top: corner === 'nw' || corner === 'ne' ? 0 : '100%',
                          transform: 'translate(-50%, -50%)',
                          background: '#22d3ee',
                          cursor: corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize',
                        }}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          const stage = stageRef.current;
                          if (!stage) return;
                          const point = localPoint(event, stage);
                          dragRef.current = { kind: 'resize-sprite', id: sprite.id, corner, x: point.x, y: point.y, orig: sprite };
                          stage.setPointerCapture(event.pointerId);
                        }}
                      />
                    ))}
                  </>
                )}
              </div>
            );
          })}
          {hotspots.map((hotspot) => {
            const device = devices.get(hotspot.entityId);
            const on = deviceIsOn(device);
            const selected = editing && selectedId === hotspot.id;
            return (
              <div
                key={hotspot.id}
                className="absolute flex items-end touch-none"
                style={{
                  left: `${hotspot.x * 100}%`,
                  top: `${hotspot.y * 100}%`,
                  width: `${hotspot.w * 100}%`,
                  height: `${hotspot.h * 100}%`,
                  cursor: editing ? 'move' : 'pointer',
                  background: on ? 'rgba(245,158,11,0.2)' : 'rgba(255,255,255,0.05)',
                  border: `2px solid ${selected ? '#22d3ee' : on ? 'rgba(245,158,11,0.9)' : 'rgba(255,255,255,0.38)'}`,
                  boxShadow: on ? '0 0 22px rgba(245,158,11,0.35)' : 'none',
                }}
                onPointerDown={(event) => {
                  event.stopPropagation();
                  if (!editing) return;
                  onSelect(hotspot.id);
                  const stage = stageRef.current;
                  if (!stage) return;
                  const point = localPoint(event, stage);
                  dragRef.current = { kind: 'move', id: hotspot.id, x: point.x, y: point.y, orig: hotspot };
                  stage.setPointerCapture(event.pointerId);
                }}
                onClick={(event) => {
                  event.stopPropagation();
                  if (editing) onSelect(hotspot.id);
                  else onToggle(hotspot.entityId);
                }}
              >
                <span className="pointer-events-none w-full truncate px-1.5 py-1 font-sans text-sm font-semibold leading-none text-white"
                  style={{ textShadow: '0 1px 4px rgba(0,0,0,0.9)' }}>
                  {deviceName(device, hotspot.entityId)}
                </span>
                {selected && (
                  <>
                    <button
                      type="button"
                      aria-label={`Remove ${deviceName(device, hotspot.entityId)}`}
                      className="absolute left-1/2 z-10 flex h-6 w-6 -translate-x-1/2 items-center justify-center rounded-full font-sans text-sm text-white"
                      style={{ top: -14, background: 'rgba(0,0,0,0.75)', border: '1px solid rgba(255,255,255,0.25)' }}
                      onPointerDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        onRemoveHotspot(hotspot.id);
                      }}
                    >
                      ×
                    </button>
                    {(['nw', 'ne', 'sw', 'se'] as Corner[]).map((corner) => (
                      <span
                        key={corner}
                        role="presentation"
                        className="absolute z-10 h-4 w-4 rounded-sm"
                        style={{
                          left: corner === 'nw' || corner === 'sw' ? 0 : '100%',
                          top: corner === 'nw' || corner === 'ne' ? 0 : '100%',
                          transform: 'translate(-50%, -50%)',
                          background: '#22d3ee',
                          cursor: corner === 'nw' || corner === 'se' ? 'nwse-resize' : 'nesw-resize',
                        }}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          const stage = stageRef.current;
                          if (!stage) return;
                          const point = localPoint(event, stage);
                          dragRef.current = { kind: 'resize', id: hotspot.id, corner, x: point.x, y: point.y, orig: hotspot };
                          stage.setPointerCapture(event.pointerId);
                        }}
                      />
                    ))}
                  </>
                )}
              </div>
            );
          })}
          {draft && draft.w > 0 && draft.h > 0 && (
            <div
              className="pointer-events-none absolute border-2 border-dashed border-cyan-300"
              style={{
                left: `${draft.x * 100}%`,
                top: `${draft.y * 100}%`,
                width: `${draft.w * 100}%`,
                height: `${draft.h * 100}%`,
                background: 'rgba(34,211,238,0.15)',
              }}
            />
          )}
        </div>
        </div>
      </div>

      {(placingName || editing) && (
        <div className="pointer-events-none absolute left-3 right-3 top-3 z-20 truncate rounded px-3 py-2 font-sans text-sm text-white"
          style={{ background: 'rgba(2,8,16,0.8)', border: '1px solid rgba(34,211,238,0.35)' }}>
          {placingName
            ? `Drag on the plan to mark ${placingName}`
            : selectedSpriteId
              ? 'Drag a sprite to move it. Drag the top handle to rotate it.'
              : 'Drag a device to move it. Drag a corner to resize.'}
        </div>
      )}
    </div>
  );
}

function PlanCardChrome({
  plan,
  devices,
  editing,
  onRename,
  onRemove,
  onToggleEdit,
  onAdd,
  onAddSprite,
  onToggleText,
  children,
}: {
  plan: FloorPlan;
  devices: Map<string, Device>;
  editing: boolean;
  onRename: (name: string) => void;
  onRemove: () => void;
  onToggleEdit: () => void;
  onAdd: () => void;
  onAddSprite: () => void;
  onToggleText: () => void;
  children: React.ReactNode;
}) {
  const [draft, setDraft] = useState(plan.name);
  const [confirming, setConfirming] = useState(false);
  const total = plan.hotspots.length;
  const on = plan.hotspots.filter((hotspot) => deviceIsOn(devices.get(hotspot.entityId))).length;

  useEffect(() => { setDraft(plan.name); }, [plan.name]);

  const commitName = () => {
    const next = draft.trim() || plan.name;
    setDraft(next);
    if (next !== plan.name) onRename(next);
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-xl"
      style={{
        background: 'rgba(3, 10, 18, 0.42)',
        border: '1px solid rgba(56, 189, 248, 0.55)',
        boxShadow: '0 0 28px rgba(34, 211, 238, 0.08), inset 0 0 0 1px rgba(34, 211, 238, 0.1)',
      }}
    >
      <div className="flex shrink-0 items-center justify-between gap-3 px-4 py-3" style={{ borderBottom: '1px solid rgba(56, 189, 248, 0.22)' }}>
        <div className="min-w-0">
          <div className="truncate font-mono text-[11px] uppercase tracking-[0.22em] text-cyan-300/90">{plan.name}</div>
          <div className="mt-1.5 flex items-center gap-4">
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-cyan-100/70">
              <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-sm bg-cyan-300/80 align-middle" />
              {total} {total === 1 ? 'device' : 'devices'}
            </span>
            <span className="font-mono text-[10px] uppercase tracking-[0.16em]" style={{ color: on > 0 ? '#fbbf24' : 'rgba(255,255,255,0.35)' }}>
              <span className="mr-1.5 inline-block h-1.5 w-1.5 rounded-full align-middle" style={{ background: on > 0 ? '#fbbf24' : 'rgba(255,255,255,0.3)' }} />
              {on} on
            </span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={onToggleEdit}
            className="rounded px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest"
            style={{
              color: editing ? '#041018' : '#a5f3fc',
              background: editing ? '#22d3ee' : 'transparent',
              border: '1px solid rgba(34,211,238,0.5)',
            }}
          >
            {editing ? 'Done' : 'Edit'}
          </button>
          {editing && (
            <button
              type="button"
              aria-pressed={!plan.hideText}
              onClick={onToggleText}
              className="rounded px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest"
              style={{
                color: plan.hideText ? '#a5f3fc' : '#041018',
                background: plan.hideText ? 'transparent' : '#22d3ee',
                border: '1px solid rgba(34,211,238,0.5)',
              }}
            >
              Text
            </button>
          )}
          <button
            type="button"
            onClick={onAddSprite}
            className="rounded px-3 py-1.5 font-mono text-[10px] uppercase tracking-widest text-cyan-100"
            style={{ border: '1px solid rgba(34,211,238,0.5)' }}
          >
            Sprites
          </button>
          <button
            type="button"
            aria-label="Add device"
            onClick={onAdd}
            className="flex h-8 w-8 items-center justify-center rounded-full font-sans text-xl leading-none text-cyan-100"
            style={{ background: 'rgba(34,211,238,0.12)', border: '1px solid rgba(34,211,238,0.55)' }}
          >
            +
          </button>
        </div>
      </div>

      <div className="relative min-h-0 flex-1">{children}</div>

      <div className="flex shrink-0 items-end justify-between gap-4 px-4 py-3" style={{ borderTop: '1px solid rgba(56, 189, 248, 0.22)' }}>
        <div className="min-w-0 flex-1">
          <input
            value={draft}
            aria-label="Floor plan name"
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commitName}
            onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); }}
            className="w-full overflow-hidden text-ellipsis whitespace-nowrap bg-transparent font-sans text-2xl font-semibold tracking-wide text-white outline-none"
          />
          <div className="mt-0.5 font-mono text-[10px] uppercase tracking-[0.2em] text-white/35">{floorLevel(plan.name)}</div>
          {confirming ? (
            <div className="mt-1 flex items-center gap-3">
              <span className="font-mono text-[10px] uppercase tracking-widest text-white/40">Remove this floor plan?</span>
              <button type="button" className="font-mono text-[10px] uppercase tracking-widest text-red-300" onClick={onRemove}>Remove</button>
              <button type="button" className="font-mono text-[10px] uppercase tracking-widest text-white/40" onClick={() => setConfirming(false)}>Cancel</button>
            </div>
          ) : (
            <button
              type="button"
              className="mt-1 font-mono text-[10px] uppercase tracking-[0.18em] text-white/25 hover:text-white/55"
              onClick={() => setConfirming(true)}
            >
              Remove
            </button>
          )}
        </div>
        <div className="shrink-0 text-right">
          <div className="font-sans text-2xl font-semibold leading-none text-white">{on}<span className="text-white/35">/{total}</span></div>
          <div className="mt-1 font-mono text-[10px] uppercase tracking-[0.18em] text-cyan-200/60">Devices on</div>
        </div>
      </div>
    </div>
  );
}

function DevicePicker({
  devices,
  placed,
  title = 'Add a device',
  onPick,
  onClose,
}: {
  devices: Device[];
  placed: Set<string>;
  title?: string;
  onPick: (entityId: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const matches = devices.filter((device) => {
    if (!q) return true;
    return deviceName(device, device.entity_id).toLowerCase().includes(q)
      || device.entity_id.toLowerCase().includes(q);
  });

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-6" style={{ background: 'rgba(0,0,0,0.55)' }}
      onClick={onClose}>
      <div className="flex max-h-[70vh] w-full max-w-md flex-col overflow-hidden rounded-lg"
        style={{ background: '#071018', border: '1px solid rgba(34,211,238,0.3)' }}
        onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b px-4 py-3" style={{ borderColor: 'rgba(34,211,238,0.15)' }}>
          <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-cyan-300">{title}</span>
          <button type="button" className="font-sans text-lg text-white/50" onClick={onClose} aria-label="Close">×</button>
        </div>
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search devices"
          className="mx-4 mt-3 rounded bg-white/5 px-3 py-2 font-sans text-sm text-white outline-none"
          style={{ border: '1px solid rgba(255,255,255,0.1)' }}
        />
        <div className="mt-2 flex-1 overflow-y-auto px-2 pb-3">
          {matches.length === 0 ? (
            <div className="px-3 py-8 text-center font-mono text-[11px] uppercase tracking-widest text-white/30">
              {devices.length === 0 ? 'No controllable devices yet' : 'No matches'}
            </div>
          ) : matches.map((device) => {
            const on = deviceIsOn(device);
            const already = placed.has(device.entity_id);
            return (
              <button
                key={device.entity_id}
                type="button"
                className="flex w-full items-center justify-between gap-3 rounded px-3 py-2.5 text-left hover:bg-white/5"
                onClick={() => onPick(device.entity_id)}
              >
                <span className="truncate font-sans text-base text-white">{deviceName(device, device.entity_id)}</span>
                <span className="shrink-0 font-mono text-[10px] uppercase tracking-widest"
                  style={{ color: already ? '#22d3ee' : on ? '#fbbf24' : 'rgba(255,255,255,0.35)' }}>
                  {already ? 'On plan' : on ? 'On' : 'Off'}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function SpritePicker({ onPick, onClose }: { onPick: (spriteId: string) => void; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center p-6" style={{ background: 'rgba(0,0,0,0.55)' }}
      onClick={onClose}>
      <div className="flex max-h-[78vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg"
        style={{ background: '#071018', border: '1px solid rgba(34,211,238,0.3)' }}
        onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between border-b px-4 py-3" style={{ borderColor: 'rgba(34,211,238,0.15)' }}>
          <span className="font-mono text-[11px] uppercase tracking-[0.18em] text-cyan-300">Add to the floor plan</span>
          <button type="button" className="font-sans text-lg text-white/50" onClick={onClose} aria-label="Close">×</button>
        </div>
        <div className="grid grid-cols-4 gap-2 overflow-y-auto p-3 sm:grid-cols-6">
          {SPRITES.map((sprite) => (
            <button
              key={sprite.id}
              type="button"
              onClick={() => onPick(sprite.id)}
              className="flex flex-col items-center gap-1 rounded-md px-1 py-2 hover:bg-white/5"
              style={{ border: '1px solid rgba(34,211,238,0.18)' }}
            >
              <img src={`/assets/floor-sprites/${sprite.id}.png`} alt="" className="h-14 w-full object-contain" />
              <span className="w-full truncate text-center font-mono text-[9px] uppercase tracking-wider text-white/55">{sprite.name}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}

export function RoomsFloorPlans({ entities, onCallService }: Props) {
  const [plans, setPlans] = useState<FloorPlan[]>([]);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [index, setIndex] = useState(0);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [placing, setPlacing] = useState<{ planId: string; entityId: string } | null>(null);
  const [pickerPlanId, setPickerPlanId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedSpriteId, setSelectedSpriteId] = useState<string | null>(null);
  const [spritePickerPlanId, setSpritePickerPlanId] = useState<string | null>(null);
  const [attachSpriteId, setAttachSpriteId] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const devices = entities.filter((entity) => CONTROLLABLE.includes(domainOf(entity.entity_id)));
  const byId = new Map(devices.map((device) => [device.entity_id, device]));

  useEffect(() => {
    let cancelled = false;
    fetch('/api/floor-plans', { cache: 'no-store' })
      .then((res) => res.json())
      .then((data: { plans?: FloorPlan[] }) => {
        if (!cancelled) setPlans(Array.isArray(data.plans) ? data.plans : []);
      })
      .catch(() => { if (!cancelled) setError('Could not load floor plans'); })
      .finally(() => { if (!cancelled) setReady(true); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    setIndex((current) => Math.min(current, Math.max(0, plans.length - 1)));
  }, [plans.length]);

  const savePlan = useCallback(async (id: string, patch: { name?: string; hotspots?: FloorPlanHotspot[]; sprites?: FloorPlanSprite[]; hideText?: boolean }) => {
    setPlans((current) => current.map((plan) => plan.id === id ? { ...plan, ...patch } : plan));
    try {
      const res = await fetch('/api/floor-plans', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, ...patch }),
      });
      if (!res.ok) throw new Error('save failed');
      const data = await res.json() as { plan: FloorPlan };
      setPlans((current) => current.map((plan) => {
        if (plan.id !== id) return plan;
        const nameSame = patch.name === undefined || plan.name === patch.name;
        const spotsSame = patch.hotspots === undefined || plan.hotspots === patch.hotspots;
        const spritesSame = patch.sprites === undefined || plan.sprites === patch.sprites;
        const textSame = patch.hideText === undefined || Boolean(plan.hideText) === patch.hideText;
        return nameSame && spotsSame && spritesSame && textSame ? data.plan : plan;
      }));
    } catch {
      setError('Could not save this floor plan');
    }
  }, []);

  const addFiles = useCallback(async (list: FileList | File[]) => {
    const files = [...list].filter((file) => file.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(file.name));
    if (!files.length) {
      setError('Choose an image of a floor plan');
      return;
    }
    setError('');
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      setBusy(files.length > 1 ? `Removing background ${i + 1} of ${files.length}` : 'Removing background');
      try {
        const blob = await removeImageBackground(file);
        const body = new FormData();
        body.append('file', blob, `${nameFromFile(file)}.png`);
        body.append('name', nameFromFile(file));
        const res = await fetch('/api/floor-plans', { method: 'POST', body });
        const data = await res.json() as { plan?: FloorPlan; error?: string };
        if (!res.ok || !data.plan) throw new Error(data.error || 'upload failed');
        setPlans((current) => [...current, data.plan!]);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not add that floor plan');
      }
    }
    setBusy('');
  }, []);

  const removePlan = useCallback(async (id: string) => {
    setPlans((current) => current.filter((plan) => plan.id !== id));
    if (editingId === id) setEditingId(null);
    if (placing?.planId === id) setPlacing(null);
    await fetch(`/api/floor-plans?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
  }, [editingId, placing]);

  const count = plans.length;
  const shown = count >= 3 ? plans.slice(index, index + 1) : plans;

  const rotate = (dir: -1 | 1) => {
    setPlacing(null);
    setIndex((current) => (current + dir + plans.length) % plans.length);
  };

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setDragOver(false);
        if (event.dataTransfer.files.length) void addFiles(event.dataTransfer.files);
      }}
    >
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(event) => {
          if (event.target.files?.length) void addFiles(event.target.files);
          event.target.value = '';
        }}
      />

      <div className="flex shrink-0 items-center justify-between px-6 pb-2 pt-5">
        <div>
          <div className="font-mono text-[10px] uppercase tracking-[0.22em] text-cyan-400/70">Rooms</div>
          <div className="font-sans text-lg text-white/90">Floor plans</div>
          <div className="mt-0.5 font-mono text-[9px] uppercase tracking-[0.16em] text-white/30">Interactive home map · live device status</div>
        </div>
        <button
          type="button"
          disabled={!!busy}
          onClick={() => fileRef.current?.click()}
          className="rounded px-4 py-2 font-mono text-[11px] uppercase tracking-widest text-cyan-200 disabled:opacity-40"
          style={{ background: 'rgba(34,211,238,0.1)', border: '1px solid rgba(34,211,238,0.35)' }}
        >
          {busy || 'Upload layout'}
        </button>
      </div>

      {error && (
        <ErrorNote className="mx-6 mb-2" error={error} compact />
      )}

      {!ready ? (
        <div className="flex flex-1 items-center justify-center font-mono text-[11px] uppercase tracking-widest text-white/30">
          Loading floor plans
        </div>
      ) : count === 0 ? (
        <button
          type="button"
          onClick={() => fileRef.current?.click()}
          className="mx-6 mb-6 flex flex-1 flex-col items-center justify-center gap-3 rounded-md"
          style={{ border: '1px dashed rgba(34,211,238,0.35)', background: dragOver ? 'rgba(34,211,238,0.08)' : 'rgba(4,10,18,0.4)' }}
        >
          <span className="font-sans text-5xl font-light text-cyan-200/80">+</span>
          <span className="font-sans text-2xl text-white/80">Upload a floor plan</span>
          <span className="font-mono text-[11px] uppercase tracking-[0.2em] text-white/35">The background is removed automatically</span>
        </button>
      ) : (
        <div className={`min-h-0 flex-1 px-6 pb-6 ${count === 2 ? 'grid grid-cols-2 gap-8' : 'flex flex-col'}`}
          style={count === 2 ? { gridTemplateRows: 'minmax(0, 1fr)' } : undefined}>
          {count >= 3 && (
            <div className="mb-3 flex shrink-0 items-center justify-center gap-4">
              <button type="button" aria-label="Previous floor plan" onClick={() => rotate(-1)}
                className="flex h-12 w-12 items-center justify-center rounded-full font-sans text-3xl text-white"
                style={{ background: 'rgba(34,211,238,0.1)', border: '1px solid rgba(34,211,238,0.35)' }}>
                ‹
              </button>
              <div className="flex items-center gap-2">
                {plans.map((plan, dot) => (
                  <button
                    key={plan.id}
                    type="button"
                    aria-label={plan.name}
                    onClick={() => { setPlacing(null); setIndex(dot); }}
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ background: dot === index ? '#22d3ee' : 'rgba(255,255,255,0.25)' }}
                  />
                ))}
              </div>
              <button type="button" aria-label="Next floor plan" onClick={() => rotate(1)}
                className="flex h-12 w-12 items-center justify-center rounded-full font-sans text-3xl text-white"
                style={{ background: 'rgba(34,211,238,0.1)', border: '1px solid rgba(34,211,238,0.35)' }}>
                ›
              </button>
            </div>
          )}

          <AnimatePresence mode={count >= 3 ? 'wait' : 'sync'}>
            {shown.map((plan) => {
              const editing = editingId === plan.id;
              const placingHere = placing?.planId === plan.id ? placing : null;
              return (
                <motion.div
                  key={plan.id}
                  className={`flex min-h-0 min-w-0 flex-col ${count === 2 ? 'h-full' : 'flex-1'}`}
                  initial={{ opacity: 0, x: count >= 3 ? 24 : 0 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: count >= 3 ? -24 : 0 }}
                  transition={{ duration: 0.2 }}
                >
                  <PlanCardChrome
                    plan={plan}
                    devices={byId}
                    editing={editing}
                    onRename={(name) => { void savePlan(plan.id, { name }); }}
                    onRemove={() => { void removePlan(plan.id); }}
                    onToggleEdit={() => {
                      if (editing) {
                        setEditingId(null);
                        setPlacing(null);
                        setSelectedId(null);
                        setSelectedSpriteId(null);
                      } else {
                        setEditingId(plan.id);
                        setPlacing(null);
                      }
                    }}
                    onAdd={() => {
                      setEditingId(plan.id);
                      setPickerPlanId(plan.id);
                    }}
                    onAddSprite={() => {
                      setEditingId(plan.id);
                      setSpritePickerPlanId(plan.id);
                    }}
                    onToggleText={() => { void savePlan(plan.id, { hideText: !plan.hideText }); }}
                  >
                    <PlanCanvas
                      plan={plan}
                      devices={byId}
                      editing={editing}
                      placingName={placingHere ? deviceName(byId.get(placingHere.entityId), placingHere.entityId) : null}
                      selectedId={selectedId}
                      selectedSpriteId={selectedSpriteId}
                      onSelect={(id) => { setSelectedId(id); setSelectedSpriteId(null); }}
                      onSelectSprite={(id) => { setSelectedSpriteId(id); setSelectedId(null); }}
                      onToggle={(entityId) => {
                        const domain = domainOf(entityId);
                        const on = deviceIsOn(byId.get(entityId));
                        onCallService(domain, on ? 'turn_off' : 'turn_on', entityId);
                      }}
                      onCommit={(hotspots) => { void savePlan(plan.id, { hotspots }); }}
                      onCommitSprites={(sprites) => { void savePlan(plan.id, { sprites }); }}
                      onPlace={(box) => {
                        if (!placingHere) return;
                        const hotspot: FloorPlanHotspot = {
                          id: crypto.randomUUID(),
                          entityId: placingHere.entityId,
                          ...box,
                        };
                        setSelectedId(hotspot.id);
                        setEditingId(plan.id);
                        setPlacing(null);
                        void savePlan(plan.id, { hotspots: [...plan.hotspots, hotspot] });
                      }}
                      onRemoveHotspot={(hotspotId) => {
                        setSelectedId(null);
                        void savePlan(plan.id, { hotspots: plan.hotspots.filter((hotspot) => hotspot.id !== hotspotId) });
                      }}
                      onRemoveSprite={(spriteId) => {
                        setSelectedSpriteId(null);
                        void savePlan(plan.id, { sprites: (plan.sprites ?? []).filter((sprite) => sprite.id !== spriteId) });
                      }}
                      onAttachSprite={(spriteId) => setAttachSpriteId(spriteId)}
                    />
                  </PlanCardChrome>
                </motion.div>
              );
            })}
          </AnimatePresence>
        </div>
      )}

      {dragOver && count > 0 && (
        <div className="pointer-events-none absolute inset-0 z-30 flex items-center justify-center"
          style={{ background: 'rgba(34,211,238,0.08)', border: '2px dashed rgba(34,211,238,0.5)' }}>
          <span className="font-sans text-2xl text-white">Drop floor plan</span>
        </div>
      )}

      {pickerPlanId && (
        <DevicePicker
          devices={devices}
          placed={new Set((plans.find((plan) => plan.id === pickerPlanId)?.hotspots ?? []).map((hotspot) => hotspot.entityId))}
          onClose={() => setPickerPlanId(null)}
          onPick={(entityId) => {
            const plan = plans.find((item) => item.id === pickerPlanId);
            const existing = plan?.hotspots.find((hotspot) => hotspot.entityId === entityId);
            setPickerPlanId(null);
            setEditingId(plan?.id ?? null);
            if (existing) {
              setSelectedId(existing.id);
              setPlacing(null);
              return;
            }
            setPlacing(plan ? { planId: plan.id, entityId } : null);
          }}
        />
      )}

      {spritePickerPlanId && (
        <SpritePicker
          onClose={() => setSpritePickerPlanId(null)}
          onPick={(spriteId) => {
            const plan = plans.find((item) => item.id === spritePickerPlanId);
            const catalog = SPRITE_BY_ID.get(spriteId);
            setSpritePickerPlanId(null);
            if (!plan || !catalog) return;
            const aspect = catalog.height / Math.max(1, catalog.width);
            const w = 0.16;
            const h = Math.min(0.42, w * aspect);
            const countOnPlan = (plan.sprites ?? []).length;
            const sprite: FloorPlanSprite = {
              id: crypto.randomUUID(),
              spriteId,
              x: Math.min(0.72, 0.34 + (countOnPlan % 4) * 0.03),
              y: Math.min(0.62, 0.3 + (countOnPlan % 3) * 0.03),
              w,
              h,
            };
            setSelectedId(null);
            setSelectedSpriteId(sprite.id);
            setEditingId(plan.id);
            void savePlan(plan.id, { sprites: [...(plan.sprites ?? []), sprite] });
          }}
        />
      )}

      {attachSpriteId && (
        <DevicePicker
          title="Attach a light"
          devices={devices.filter((device) => LIGHTS.includes(domainOf(device.entity_id)))}
          placed={new Set(
            plans.flatMap((plan) => (plan.sprites ?? []))
              .filter((sprite) => sprite.id === attachSpriteId && sprite.entityId)
              .map((sprite) => sprite.entityId as string),
          )}
          onClose={() => setAttachSpriteId(null)}
          onPick={(entityId) => {
            const plan = plans.find((item) => (item.sprites ?? []).some((sprite) => sprite.id === attachSpriteId));
            setAttachSpriteId(null);
            if (!plan) return;
            void savePlan(plan.id, {
              sprites: (plan.sprites ?? []).map((sprite) => sprite.id === attachSpriteId ? { ...sprite, entityId } : sprite),
            });
          }}
        />
      )}
    </div>
  );
}
