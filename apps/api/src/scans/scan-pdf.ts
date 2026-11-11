import { PDFDocument } from 'pdf-lib';
import type { ScanImageType } from '@edura/shared';

export interface ScanPageImage { buffer: Buffer; mimeType: ScanImageType }

/** Longest side of each PDF page, in points (A4 height). */
const PAGE_LONG_SIDE_PT = 842;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Detects JPEG or PNG from the first bytes, ignoring the client's content type. */
export function sniffScanImage(buf: Buffer): ScanImageType | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return 'image/png';
  return null;
}

/** One PDF page per image, scaled so the longest side is A4 height. The images are embedded as they are. */
export async function buildScanPdf(pages: ScanPageImage[], title: string): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.setTitle(title.slice(0, 200));
  doc.setProducer('Edura Legal');
  doc.setCreator('Edura Legal scan');
  for (const p of pages) {
    const image = p.mimeType === 'image/png' ? await doc.embedPng(p.buffer) : await doc.embedJpg(p.buffer);
    const scale = PAGE_LONG_SIDE_PT / Math.max(image.width, image.height, 1);
    const width = image.width * scale;
    const height = image.height * scale;
    const page = doc.addPage([width, height]);
    page.drawImage(image, { x: 0, y: 0, width, height });
  }
  return Buffer.from(await doc.save());
}
