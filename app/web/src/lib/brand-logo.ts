import 'server-only';
import sharp from 'sharp';
import { MAX_LOGO_BYTES } from '@redmeet/core';

/** Decode and re-encode a single bounded raster. Do not serve uploaded markup or metadata. */
export async function cleanLogo(data: string): Promise<string> {
  const bytes = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
  if (!bytes.length || bytes.length > MAX_LOGO_BYTES) throw new Error('Invalid logo size');
  // Reject non-raster input before invoking an image decoder.
  const png = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const webp = bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (!png && !jpeg && !webp) throw new Error('Invalid logo type');
  const image = sharp(bytes, { limitInputPixels: 16_777_216, failOn: 'warning' });
  const info = await image.metadata();
  if (!['jpeg', 'png', 'webp'].includes(info.format) || (info.pages ?? 1) > 1) {
    throw new Error('Use a still image');
  }
  const result = await image.rotate().resize(768, 512, {
    fit: 'inside', withoutEnlargement: true,
  }).webp({ quality: 90 }).toBuffer();
  return 'data:image/webp;base64,' + result.toString('base64');
}
