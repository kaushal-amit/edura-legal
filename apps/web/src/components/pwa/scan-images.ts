// Browser-side preparation of scanned pages: downsize to about 2000px JPEG so uploads stay small on mobile data.

export const SCAN_LONG_SIDE_PX = 2000;
export const SCAN_JPEG_QUALITY = 0.85;

/** Target size for a page image, keeping its aspect ratio. Never enlarges. */
export function scanTargetSize(width: number, height: number, maxSide = SCAN_LONG_SIDE_PX): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= 0) return { width: 1, height: 1 };
  if (longest <= maxSide) return { width: Math.round(width), height: Math.round(height) };
  const scale = maxSide / longest;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

interface Decoded { source: CanvasImageSource; width: number; height: number; release(): void }

/** Decodes a photo. Uses createImageBitmap when available (it applies EXIF orientation), else an <img>. */
async function decode(file: File): Promise<Decoded> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
      return { source: bitmap, width: bitmap.width, height: bitmap.height, release: () => bitmap.close() };
    } catch {
      // Some browsers reject the options or the format; fall through to an <img> element.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, release: () => undefined };
  } catch {
    throw new Error(`${file.name} is not an image this browser can read.`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Decodes a photo, draws it on white (so transparent PNGs stay readable), and returns a JPEG blob. */
export async function prepareScanPage(file: File): Promise<Blob> {
  const decoded = await decode(file);
  try {
    const size = scanTargetSize(decoded.width, decoded.height);
    const canvas = document.createElement('canvas');
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('This browser cannot prepare images for scanning.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size.width, size.height);
    ctx.drawImage(decoded.source, 0, 0, size.width, size.height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', SCAN_JPEG_QUALITY));
    if (!blob) throw new Error('The page could not be converted to JPEG.');
    return blob;
  } finally {
    decoded.release();
  }
}
