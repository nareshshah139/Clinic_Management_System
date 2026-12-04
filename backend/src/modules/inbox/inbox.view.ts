import { Prisma } from '@prisma/client';

export const STAFF_SELECT = {
  id: true,
  firstName: true,
  lastName: true,
  role: true,
} satisfies Prisma.UserSelect;

export const WITH_SENDER = {
  sender: { select: STAFF_SELECT },
} satisfies Prisma.InboxMessageInclude;

export const PREVIEW_LENGTH = 160;
export const CLAUDE_AUTHOR = 'Claude (deploy notice)';

export type StaffView = Prisma.UserGetPayload<{ select: typeof STAFF_SELECT }>;
export type MessageRow = Prisma.InboxMessageGetPayload<{
  include: typeof WITH_SENDER;
}>;
export type InboxAuthor =
  | ({ kind: 'staff' } & StaffView)
  | { kind: 'claude' }
  | { kind: 'developer'; login: string };

export function toAuthor(
  message: Pick<MessageRow, 'sender' | 'externalAuthor'>,
): InboxAuthor {
  if (message.sender) return { kind: 'staff', ...message.sender };
  if (message.externalAuthor === CLAUDE_AUTHOR) return { kind: 'claude' };
  return { kind: 'developer', login: message.externalAuthor as string };
}

export function toMessage(message: MessageRow) {
  return {
    id: message.id,
    body: message.body,
    createdAt: message.createdAt,
    author: toAuthor(message),
    ...(message.forwardedToGithub != null && {
      forwardedToGithub: message.forwardedToGithub,
    }),
  };
}

export function toPreview(
  message: Pick<MessageRow, 'body' | 'createdAt' | 'sender' | 'externalAuthor'>,
) {
  return {
    body:
      message.body.length > PREVIEW_LENGTH
        ? `${message.body.slice(0, PREVIEW_LENGTH)}…`
        : message.body,
    createdAt: message.createdAt,
    author: toAuthor(message),
  };
}
