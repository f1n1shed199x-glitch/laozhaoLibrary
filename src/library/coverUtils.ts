const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/gif',
]);

export const MAX_COVER_BYTES = 5 * 1024 * 1024; // 5 MB

export function inferRasterMimeFromPath(pathOrName: string): string | null {
  const lower = pathOrName.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return null;
}

/**
 * Inspect file magic bytes to verify a cover Blob is a genuine safe raster image
 * (JPEG, PNG, WebP, or GIF) and never an SVG/HTML payload.
 */
export async function validateRasterCoverBlob(
  blob: Blob,
  declaredMime?: string | null,
): Promise<{ ok: true; mimeType: string; blob: Blob } | { ok: false; reason: string }> {
  if (blob.size === 0) {
    return { ok: false, reason: '封面文件为空。' };
  }
  if (blob.size > MAX_COVER_BYTES) {
    return { ok: false, reason: '封面图片超过 5 MB 大小限制。' };
  }

  const headBuf = await blob.slice(0, 12).arrayBuffer();
  const bytes = new Uint8Array(headBuf);

  let detectedMime: string | null = null;
  // JPEG: FF D8 FF
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    detectedMime = 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  else if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    detectedMime = 'image/png';
  }
  // GIF: GIF87a / GIF89a
  else if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38
  ) {
    detectedMime = 'image/gif';
  }
  // WebP: RIFF....WEBP
  else if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    detectedMime = 'image/webp';
  }

  const candidateMime = detectedMime || (declaredMime || blob.type || '').toLowerCase();
  if (!detectedMime || !ALLOWED_IMAGE_MIMES.has(candidateMime)) {
    return {
      ok: false,
      reason: '仅支持 JPG、PNG、WebP 或 GIF 格式的封面图片。',
    };
  }

  const normalizedBlob =
    blob.type === detectedMime ? blob : new Blob([blob], { type: detectedMime });
  return { ok: true, mimeType: detectedMime, blob: normalizedBlob };
}
