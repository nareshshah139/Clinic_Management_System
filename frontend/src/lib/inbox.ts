import { UserRole } from '@cms/shared-types';
import { displayClinicDate } from './date-display';
import { enumLabel } from './labels';

export const INBOX_PATH = '/dashboard/inbox';

export type InboxKind = 'messages' | 'reports';
export type InboxUnread = { unread: number; messages: number; reports: number };

export const inboxKindOf = (thread: { githubIssueNumber: number | null }): InboxKind => (thread.githubIssueNumber === null ? 'messages' : 'reports');

export function inboxUrl(tab: InboxKind, threadId: string | null) {
  const params = new URLSearchParams();
  if (tab === 'reports') params.set('tab', tab);
  if (threadId) params.set('thread', threadId);
  const query = params.toString();
  return query ? `${INBOX_PATH}?${query}` : INBOX_PATH;
}

export const inboxEntryUrl = ({ unread, messages }: InboxUnread) => inboxUrl(unread > 0 && messages === 0 ? 'reports' : 'messages', null);

export type InboxStaff = { id: string; firstName: string; lastName: string; role: string };
export type ClaudeNotice = 'fix-deployed' | 'announcement';
export type InboxAuthor = ({ kind: 'staff' } & InboxStaff) | { kind: 'claude'; notice: ClaudeNotice } | { kind: 'developer'; login: string };
export type InboxMessage = { id: string; body: string; createdAt: string; author: InboxAuthor; forwardedToGithub?: boolean };
export type InboxThreadSummary = {
  id: string;
  subject: string | null;
  githubIssueNumber: number | null;
  announcement: boolean;
  createdAt: string;
  lastMessageAt: string;
  participants: InboxStaff[];
  lastMessage: { body: string; createdAt: string; author: InboxAuthor } | null;
  unreadCount: number;
};
export type InboxThreadPage = { threads: InboxThreadSummary[]; nextCursor: string | null };
export type InboxThreadDetail = Omit<InboxThreadSummary, 'lastMessage' | 'unreadCount'> & {
  messages: InboxMessage[];
  olderCursor: string | null;
  newerCursor: string | null;
  canReply: boolean;
};
export type InboxOlderMessages = { messages: InboxMessage[]; olderCursor: string | null };
export type InboxNewerMessages = { messages: InboxMessage[]; newerCursor: string; hasMore: boolean };

const ROLE_ORDER: string[] = [
  UserRole.OWNER, UserRole.ADMIN, UserRole.MANAGER, UserRole.DOCTOR, UserRole.NURSE,
  UserRole.RECEPTION, UserRole.PHARMACIST, UserRole.ACCOUNTANT,
];

export const staffName = (staff: Pick<InboxStaff, 'firstName' | 'lastName'>) => `${staff.firstName} ${staff.lastName}`.trim();

const CLAUDE_NOTICE_LABEL: Record<ClaudeNotice, string> = {
  'fix-deployed': 'Claude · fix deployed',
  announcement: 'Claude · announcement',
};

export function authorName(author: InboxAuthor) {
  if (author.kind === 'staff') return staffName(author);
  return author.kind === 'claude' ? CLAUDE_NOTICE_LABEL[author.notice] : `Developer (@${author.login})`;
}

export const issueLabel = (issueNumber: number) => `GitHub issue #${issueNumber}`;

export function participantsLabel(
  thread: Pick<InboxThreadSummary, 'participants' | 'githubIssueNumber' | 'announcement'>,
  meId: string | undefined,
) {
  const others = thread.participants.filter((participant) => participant.id !== meId).map(staffName);
  if (others.length) return others.join(', ');
  if (thread.githubIssueNumber) return issueLabel(thread.githubIssueNumber);
  return thread.announcement ? 'From Claude' : 'Only you';
}

export function relativeTime(iso: string, now = new Date()) {
  const minutes = Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  if (minutes < 10_080) return `${Math.floor(minutes / 1440)} d ago`;
  return displayClinicDate(iso, '');
}

export type RecipientGroup = { role: string; label: string; members: InboxStaff[] };

export function groupByRole(recipients: InboxStaff[]): RecipientGroup[] {
  const rank = (role: string) => (ROLE_ORDER.includes(role) ? ROLE_ORDER.indexOf(role) : ROLE_ORDER.length);
  const roles = [...new Set(recipients.map((recipient) => recipient.role))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  return roles.map((role) => ({ role, label: enumLabel('role', role), members: recipients.filter((recipient) => recipient.role === role) }));
}

export const INBOX_LIMITS = { body: 4000, subject: 120, recipients: 50 } as const;

const withoutIds = <T extends { id: string }>(items: T[], taken: T[]) => {
  const ids = new Set(taken.map((item) => item.id));
  return items.filter((item) => !ids.has(item.id));
};

export const mergeFirstThreadPage = (loaded: InboxThreadSummary[], first: InboxThreadSummary[]) => [
  ...first,
  ...withoutIds(loaded, first),
];

export const appendThreadPage = (loaded: InboxThreadSummary[], next: InboxThreadSummary[]) => [
  ...loaded,
  ...withoutIds(next, loaded),
];

export function mergeMessages(current: InboxMessage[], incoming: InboxMessage[]) {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) {
    if (!byId.has(message.id) || message.forwardedToGithub === true) {
      byId.set(message.id, message);
    }
  }
  return [...byId.values()].sort(
    (a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}
