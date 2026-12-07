import { StreamableFile } from '@nestjs/common';
import type { Response } from 'express';

export const ATTACHMENT_IMAGE_TYPES: Readonly<Record<string, string>> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const SERVED_TYPES = new Set(Object.values(ATTACHMENT_IMAGE_TYPES));

/**
 * @cc [owner:nareshshah139,label:security] attachment-response-headers
 * Every response that returns stored visit or draft attachment bytes MUST be built here and
 * MUST send Content-Type only from image/jpeg, image/png, image/webp or image/gif (any other
 * stored type becomes application/octet-stream), X-Content-Type-Options: nosniff,
 * Content-Disposition: attachment and Cache-Control: private, no-store. A stored file MUST
 * never render as a document in the application origin or be cached by a shared cache.
 */
export function attachmentResponse(
  res: Response | undefined,
  data: Buffer,
  contentType?: string | null,
): StreamableFile {
  const type = (contentType ?? '').split(';')[0].trim().toLowerCase();
  res?.set({
    'Content-Type': SERVED_TYPES.has(type) ? type : 'application/octet-stream',
    'X-Content-Type-Options': 'nosniff',
    'Content-Disposition': 'attachment',
    'Cache-Control': 'private, no-store',
  });
  return new StreamableFile(data);
}
