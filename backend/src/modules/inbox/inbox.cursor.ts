import { BadRequestException } from '@nestjs/common';

export interface Cursor {
  at: Date;
  id: string;
}

export const encodeCursor = ({ at, id }: Cursor) =>
  Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');

export function decodeCursor(raw: unknown): Cursor {
  if (typeof raw === 'string') {
    const text = Buffer.from(raw, 'base64url').toString('utf8');
    const split = text.indexOf('|');
    const at = new Date(text.slice(0, split));
    const id = text.slice(split + 1);
    if (
      split > 0 &&
      id &&
      !Number.isNaN(at.getTime()) &&
      encodeCursor({ at, id }) === raw
    ) {
      return { at, id };
    }
  }
  throw new BadRequestException('Invalid cursor');
}
