/**
 * Pictures made ready to be looked at.
 *
 * The models that see, and the modeler's own image viewer, take PNG and JPEG
 * of a sensible size. A project can hold anything a phone or a web page saves
 * (AVIF, WebP, SVG, a 40-megapixel photo), so pictures are decoded here in the
 * window, which can read all of those, and handed on as a plain PNG or JPEG.
 */

export interface PreparedImage {
  /** The file name to keep it under, ending in .png or .jpg. */
  name: string;
  dataUrl: string;
}

function decode(blob: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('This picture could not be opened.')); };
    img.src = url;
  });
}

/**
 * A file in a project as a PNG or JPEG data URL, no larger than `maxSide` on
 * its longer side. JPEG for looking at (small); PNG to keep as a reference.
 */
export async function projectImage(
  projectId: string,
  filePath: string,
  options: { maxSide?: number; as?: 'jpeg' | 'png' } = {},
): Promise<PreparedImage> {
  const res = await fetch(`/api/projects/files?id=${encodeURIComponent(projectId)}&name=${encodeURIComponent(filePath)}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`${filePath} could not be read.`);
  const img = await decode(await res.blob());
  // A vector drawing has no size of its own; give it one.
  const width = img.naturalWidth || 1024;
  const height = img.naturalHeight || 1024;
  const scale = Math.min(1, (options.maxSide ?? 1280) / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('This picture could not be prepared.');
  const jpeg = (options.as ?? 'jpeg') === 'jpeg';
  if (jpeg) {
    // JPEG has no transparency; a clear background would come out black.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const stem = filePath.slice(filePath.lastIndexOf('/') + 1).replace(/(\.[A-Za-z0-9]{1,5})+$/, '') || 'picture';
  return {
    name: `${stem}.${jpeg ? 'jpg' : 'png'}`,
    dataUrl: jpeg ? canvas.toDataURL('image/jpeg', 0.86) : canvas.toDataURL('image/png'),
  };
}
