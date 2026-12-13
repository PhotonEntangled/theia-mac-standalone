function borderLuminance(data: Uint8ClampedArray, width: number, height: number): number | null {
  const lums: number[] = [];
  const sample = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    if (data[i + 3] < 16) return;
    lums.push(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
  };
  const step = Math.max(1, Math.floor(Math.max(width, height) / 48));
  for (let x = 0; x < width; x += step) {
    sample(x, 0);
    if (height > 1) sample(x, height - 1);
  }
  for (let y = 0; y < height; y += step) {
    sample(0, y);
    if (width > 1) sample(width - 1, y);
  }
  if (lums.length === 0) return null;
  lums.sort((a, b) => a - b);
  return lums[Math.floor(lums.length / 2)] ?? 0;
}

/** Near-black fill becomes transparent. Bright line art stays. */
function knockOutBlack(data: Uint8ClampedArray): boolean {
  const cut = 42;
  const soft = 100;
  let changed = false;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 8) continue;
    const max = Math.max(data[i], data[i + 1], data[i + 2]);
    if (max <= cut) {
      data[i + 3] = 0;
      changed = true;
    } else if (max < soft) {
      data[i + 3] = Math.round(((max - cut) / (soft - cut)) * data[i + 3]);
      changed = true;
    }
  }
  return changed;
}

/** Near-white paper becomes transparent and dark ink is lifted so it reads on the grid. */
function knockOutWhite(data: Uint8ClampedArray): boolean {
  const paperLum = 188;
  const ink = [210, 236, 245];
  let changed = false;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const sat = max === 0 ? 0 : (max - min) / max;
    if (sat >= 0.18) continue;
    if (lum > paperLum) {
      const darkness = (255 - lum) / (255 - paperLum);
      data[i + 3] = Math.max(0, Math.min(255, Math.round(darkness * 255)));
    } else {
      const strength = 1 - lum / 255;
      data[i + 3] = Math.max(0, Math.min(255, Math.round(strength * 255)));
    }
    data[i] = ink[0];
    data[i + 1] = ink[1];
    data[i + 2] = ink[2];
    changed = true;
  }
  return changed;
}

/**
 * Removes the flat background from a floor plan.
 * Black fills are thresholded out. White paper is knocked out the same way.
 * Returns true when pixels were changed.
 */
export function knockOutPaperBackground(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): boolean {
  const border = borderLuminance(data, width, height);
  if (border == null) return false;
  if (border < 90) return knockOutBlack(data);
  if (border > 168) return knockOutWhite(data);
  return false;
}

const MAX_EDGE = 2200;

function contentBounds(data: Uint8ClampedArray, width: number, height: number) {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] <= 12) continue;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < 0) return null;
  const pad = 16;
  minX = Math.max(0, minX - pad);
  minY = Math.max(0, minY - pad);
  maxX = Math.min(width - 1, maxX + pad);
  maxY = Math.min(height - 1, maxY + pad);
  return { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1 };
}

async function decodeImage(file: File): Promise<CanvasImageSource & { width: number; height: number; close?: () => void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch { /* fall through to Image */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read that image'));
      el.src = url;
    });
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Scale, remove a paper background, and return a transparent PNG. */
export async function removeImageBackground(file: File): Promise<Blob> {
  const source = await decodeImage(file);
  try {
    const scale = Math.min(1, MAX_EDGE / Math.max(source.width, source.height));
    const width = Math.max(1, Math.round(source.width * scale));
    const height = Math.max(1, Math.round(source.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('Could not prepare that image');
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, width, height);
    const image = ctx.getImageData(0, 0, width, height);
    const removed = knockOutPaperBackground(image.data, width, height);
    ctx.putImageData(image, 0, 0);

    let out = canvas;
    if (removed) {
      const bounds = contentBounds(image.data, width, height);
      if (bounds && (bounds.w < width - 2 || bounds.h < height - 2)) {
        const cropped = document.createElement('canvas');
        cropped.width = bounds.w;
        cropped.height = bounds.h;
        const cropCtx = cropped.getContext('2d');
        if (cropCtx) {
          cropCtx.drawImage(canvas, bounds.x, bounds.y, bounds.w, bounds.h, 0, 0, bounds.w, bounds.h);
          out = cropped;
        }
      }
    }

    const blob = await new Promise<Blob | null>((resolve) => out.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Could not save that image');
    return blob;
  } finally {
    source.close?.();
  }
}
