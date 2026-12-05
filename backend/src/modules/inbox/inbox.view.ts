import { Prisma, UserRole } from '@prisma/client';

export const INBOX_ROLES = [
  UserRole.OWNER,
  UserRole.ADMIN,
  UserRole.MANAGER,
  UserRole.DOCTOR,
  UserRole.NURSE,
  UserRole.RECEPTION,
  UserRole.PHARMACIST,
  UserRole.ACCOUNTANT,
];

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
export const CLAUDE_ANNOUNCEMENT_AUTHOR = 'Claude (announcement)';

export type ClaudeNotice = 'fix-deployed' | 'announcement';

const CLAUDE_AUTHORS = new Map<string, ClaudeNotice>([
  [CLAUDE_AUTHOR, 'fix-deployed'],
  [CLAUDE_ANNOUNCEMENT_AUTHOR, 'announcement'],
]);

export const isAnnouncement = (thread: {
  createdById: string | null;
  githubIssueNumber: number | null;
}) => thread.createdById === null && thread.githubIssueNumber === null;

export type StaffView = Prisma.UserGetPayload<{ select: typeof STAFF_SELECT }>;
export type MessageRow = Prisma.InboxMessageGetPayload<{
  include: typeof WITH_SENDER;
}>;
export type InboxAuthor =
  | ({ kind: 'staff' } & StaffView)
  | { kind: 'claude'; notice: ClaudeNotice }
  | { kind: 'developer'; login: string };

export function toAuthor(
  message: Pick<MessageRow, 'sender' | 'externalAuthor'>,
): InboxAuthor {
  if (message.sender) return { kind: 'staff', ...message.sender };
  const login = message.externalAuthor as string;
  const notice = CLAUDE_AUTHORS.get(login);
  if (notice) return { kind: 'claude', notice };
  return { kind: 'developer', login };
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
