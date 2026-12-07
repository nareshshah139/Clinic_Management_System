import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, UserRole, UserStatus } from '@prisma/client';
import { PrismaService } from '../../shared/database/prisma.service';
import { GithubIssuesClient } from '../../shared/github/github-issues.client';
import { inboxReplyComment } from '../../shared/github/inbox-comment';
import {
  CreateThreadDto,
  MESSAGE_PAGE,
  THREAD_PAGE,
  ThreadKind,
  ThreadPageQuery,
} from './dto/inbox.dto';
import { Cursor, encodeCursor } from './inbox.cursor';
import {
  CLAUDE_ANNOUNCEMENT_AUTHOR,
  PREVIEW_LENGTH,
  STAFF_SELECT,
  WITH_SENDER,
  isAnnouncement,
  toMessage,
  toPreview,
} from './inbox.view';

export interface Actor {
  id: string;
  branchId: string;
  role: string;
}

const THREAD_REF = { id: true, githubIssueNumber: true } as const;

const THREAD_SELECT = {
  id: true,
  subject: true,
  githubIssueNumber: true,
  createdById: true,
  createdAt: true,
  lastMessageAt: true,
} satisfies Prisma.InboxThreadSelect;

const repoKey = (repo: string) => repo.trim().toLowerCase();

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError &&
  error.code === 'P2002';

const threadsBefore = ({ at, id }: Cursor): Prisma.InboxThreadWhereInput => ({
  lastMessageAt: { lte: at },
  OR: [{ lastMessageAt: { lt: at } }, { id: { lt: id } }],
});

const threadsOfKind = (kind: ThreadKind): Prisma.InboxThreadWhereInput => ({
  githubIssueNumber: kind === 'reports' ? { not: null } : null,
});

const messagesBefore = ({ at, id }: Cursor): Prisma.InboxMessageWhereInput => ({
  createdAt: { lte: at },
  OR: [{ createdAt: { lt: at } }, { id: { lt: id } }],
});

const messagesAfter = ({ at, id }: Cursor): Prisma.InboxMessageWhereInput => ({
  createdAt: { gte: at },
  OR: [{ createdAt: { gt: at } }, { id: { gt: id } }],
});

export const LATE_COMMIT_WINDOW_MS = 5_000;

const messagesJustBefore = ({
  at,
  id,
}: Cursor): Prisma.InboxMessageWhereInput => ({
  createdAt: {
    gte: new Date(at.getTime() - LATE_COMMIT_WINDOW_MS),
    lte: at,
  },
  OR: [{ createdAt: { lt: at } }, { id: { lt: id } }],
});

const messageCursor = ({ createdAt, id }: { createdAt: Date; id: string }) =>
  encodeCursor({ at: createdAt, id });

type PreviewRow = {
  threadId: string;
  body: string;
  createdAt: Date;
  externalAuthor: string | null;
  senderId: string | null;
  firstName: string | null;
  lastName: string | null;
  role: UserRole | null;
};

const UNREAD_OF_PARTICIPANT = Prisma.sql`
  CROSS JOIN LATERAL (
    SELECT COUNT(*)::int AS "unread"
    FROM "inbox_messages" m
    WHERE m."threadId" = p."threadId"
      AND m."senderId" IS DISTINCT FROM p."userId"
      AND m."createdAt" > COALESCE(p."lastReadAt", '-infinity'::timestamp)
  ) c`;

const ACTIVE_STAFF = {
  status: UserStatus.ACTIVE,
  isActive: true,
  role: { notIn: [UserRole.PATIENT, UserRole.LAB_TECH] },
} satisfies Prisma.UserWhereInput;

const activeStaff = (branchId: string): Prisma.UserWhereInput => ({
  branchId,
  ...ACTIVE_STAFF,
});

const anyOf = <T>(values: T[] | undefined) =>
  values?.length ? { in: values } : undefined;

const ANNOUNCEMENT_RECIPIENT_SELECT = {
  ...STAFF_SELECT,
  branchId: true,
  branch: { select: { name: true } },
} satisfies Prisma.UserSelect;

export type AudienceFilter = {
  roles?: UserRole[];
  branchIds?: string[];
  userIds?: string[];
};

export type AnnouncementRecipient = Prisma.UserGetPayload<{
  select: typeof ANNOUNCEMENT_RECIPIENT_SELECT;
}>;

export type Announcement = {
  key: string;
  subject: string;
  body: string;
  recipients: Pick<AnnouncementRecipient, 'id' | 'branchId'>[];
};

const announcementMessageId = (key: string, userId: string) =>
  `announcement:${key}:${userId}`;

const NO_READER = 'No one else in this conversation can read it';

@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly github: GithubIssuesClient,
  ) {}

  listRecipients(actor: Actor) {
    return this.prisma.user.findMany({
      where: { ...activeStaff(actor.branchId), id: { not: actor.id } },
      select: STAFF_SELECT,
      orderBy: [{ firstName: 'asc' }, { lastName: 'asc' }, { id: 'asc' }],
    });
  }

  async listThreads(
    actor: Actor,
    {
      kind = 'messages',
      cursor,
      limit = THREAD_PAGE.default,
    }: ThreadPageQuery = {},
  ) {
    const rows = await this.prisma.inboxThread.findMany({
      where: {
        branchId: actor.branchId,
        participants: { some: { userId: actor.id } },
        ...threadsOfKind(kind),
        ...(cursor && threadsBefore(cursor)),
      },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      select: {
        ...THREAD_SELECT,
        participants: {
          select: { user: { select: STAFF_SELECT } },
          orderBy: { user: { firstName: 'asc' } },
        },
      },
    });
    const page = rows.slice(0, limit);
    const ids = page.map((thread) => thread.id);
    const [previews, unread] = await Promise.all([
      this.latestMessages(ids),
      this.unreadByThread(actor.id, ids),
    ]);
    const last = page[page.length - 1];
    return {
      threads: page.map(({ participants, createdById, ...thread }) => ({
        ...thread,
        announcement: isAnnouncement({ createdById, ...thread }),
        participants: participants.map((participant) => participant.user),
        lastMessage: previews.get(thread.id) ?? null,
        unreadCount: unread.get(thread.id) ?? 0,
      })),
      nextCursor:
        rows.length > limit
          ? encodeCursor({ at: last.lastMessageAt, id: last.id })
          : null,
    };
  }

  async getUnreadCount(actor: Actor) {
    const rows = await this.prisma.$queryRaw<
      { isReport: boolean; unread: number }[]
    >`
      SELECT t."githubIssueNumber" IS NOT NULL AS "isReport",
             SUM(c."unread")::int AS "unread"
      FROM "inbox_participants" p
      JOIN "inbox_threads" t ON t."id" = p."threadId"
      ${UNREAD_OF_PARTICIPANT}
      WHERE p."userId" = ${actor.id}
      GROUP BY 1`;
    const unreadOf = (isReport: boolean) =>
      rows.find((row) => row.isReport === isReport)?.unread ?? 0;
    const messages = unreadOf(false);
    const reports = unreadOf(true);
    return { unread: messages + reports, messages, reports };
  }

  async createThread(dto: CreateThreadDto, actor: Actor) {
    if (dto.recipientIds.includes(actor.id)) {
      throw new BadRequestException('You cannot message yourself');
    }
    const recipients = await this.prisma.user.count({
      where: { ...activeStaff(actor.branchId), id: { in: dto.recipientIds } },
    });
    if (recipients !== dto.recipientIds.length) {
      throw new BadRequestException(
        'Every recipient must be active staff in your branch',
      );
    }
    const now = new Date();
    const thread = await this.prisma.inboxThread.create({
      data: {
        branchId: actor.branchId,
        subject: dto.subject || null,
        createdById: actor.id,
        createdAt: now,
        lastMessageAt: now,
        participants: {
          create: [
            { userId: actor.id, lastReadAt: now },
            ...dto.recipientIds.map((userId) => ({ userId })),
          ],
        },
        messages: {
          create: { senderId: actor.id, body: dto.body, createdAt: now },
        },
      },
      select: { id: true },
    });
    return this.getThread(thread.id, actor);
  }

  async getThread(threadId: string, actor: Actor) {
    const thread = await this.prisma.inboxThread.findFirst({
      where: {
        id: threadId,
        branchId: actor.branchId,
        participants: { some: { userId: actor.id } },
      },
      select: {
        ...THREAD_SELECT,
        participants: {
          select: { user: { select: STAFF_SELECT } },
          orderBy: { user: { firstName: 'asc' } },
        },
      },
    });
    if (!thread) throw new NotFoundException('Conversation not found');
    const { participants, createdById, ...rest } = thread;
    const { messages, olderCursor } = await this.messagePage(
      threadId,
      MESSAGE_PAGE.default,
    );
    const newest = messages[messages.length - 1];
    return {
      ...rest,
      announcement: isAnnouncement({ createdById, ...rest }),
      canReply: await this.canReply(threadId, rest.githubIssueNumber, actor),
      participants: participants.map((participant) => participant.user),
      messages,
      olderCursor,
      newerCursor: newest ? messageCursor(newest) : null,
    };
  }

  async olderMessages(
    threadId: string,
    before: Cursor,
    actor: Actor,
    limit: number = MESSAGE_PAGE.default,
  ) {
    await this.requireParticipant(threadId, actor);
    return this.messagePage(threadId, limit, before);
  }

  async newerMessages(
    threadId: string,
    after: Cursor,
    actor: Actor,
    limit: number = MESSAGE_PAGE.max,
  ) {
    await this.requireParticipant(threadId, actor);
    const [overlap, rows] = await Promise.all([
      this.prisma.inboxMessage.findMany({
        where: { threadId, ...messagesJustBefore(after) },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        include: WITH_SENDER,
      }),
      this.prisma.inboxMessage.findMany({
        where: { threadId, ...messagesAfter(after) },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        take: limit + 1,
        include: WITH_SENDER,
      }),
    ]);
    const page = rows.slice(0, limit);
    const newest = page[page.length - 1];
    return {
      messages: [...overlap, ...page].map(toMessage),
      newerCursor: newest ? messageCursor(newest) : encodeCursor(after),
      hasMore: rows.length > limit,
    };
  }

  async sendMessage(threadId: string, body: string, actor: Actor) {
    const { githubIssueNumber } = await this.requireParticipant(
      threadId,
      actor,
    );
    if (!(await this.canReply(threadId, githubIssueNumber, actor))) {
      throw new ConflictException(NO_READER);
    }
    const now = new Date();
    const [message, thread] = await this.prisma.$transaction([
      this.prisma.inboxMessage.create({
        data: {
          threadId,
          senderId: actor.id,
          body,
          createdAt: now,
          forwardedToGithub: githubIssueNumber === null ? null : false,
        },
        include: WITH_SENDER,
      }),
      this.prisma.inboxThread.update({
        where: { id: threadId },
        data: { lastMessageAt: now },
        select: { githubIssueNumber: true, githubIssueRepo: true },
      }),
      this.prisma.inboxParticipant.update({
        where: { threadId_userId: { threadId, userId: actor.id } },
        data: { lastReadAt: now },
      }),
    ]);
    return {
      message: toMessage(message),
      githubIssueNumber: thread.githubIssueNumber,
      githubIssueRepo: thread.githubIssueRepo,
    };
  }

  async reply(threadId: string, body: string, actor: Actor) {
    const { message, githubIssueNumber, githubIssueRepo } =
      await this.sendMessage(threadId, body, actor);
    if (
      githubIssueNumber === null ||
      githubIssueRepo === null ||
      message.author.kind !== 'staff'
    ) {
      return message;
    }
    try {
      await this.github.createComment(
        githubIssueRepo,
        githubIssueNumber,
        inboxReplyComment(message.author, message.body),
      );
      await this.prisma.inboxMessage.update({
        where: { id: message.id },
        data: { forwardedToGithub: true },
        select: { id: true },
      });
      return { ...message, forwardedToGithub: true };
    } catch (error) {
      this.logger.error(
        `Could not confirm delivery of inbox reply ${message.id} to GitHub issue ${githubIssueRepo}#${githubIssueNumber}: ${(error as Error).message}`,
      );
      return message;
    }
  }

  async markRead(threadId: string, actor: Actor) {
    const lastReadAt = new Date();
    const { count } = await this.prisma.inboxParticipant.updateMany({
      where: {
        threadId,
        userId: actor.id,
        thread: { branchId: actor.branchId },
      },
      data: { lastReadAt },
    });
    if (count === 0) throw new NotFoundException('Conversation not found');
    return { lastReadAt };
  }

  async createIssueThread(input: {
    branchId: string;
    reporterId: string;
    issueRepo: string;
    issueNumber: number;
    subject: string;
    body: string;
  }) {
    const now = new Date();
    const githubIssueRepo = repoKey(input.issueRepo);
    try {
      return await this.prisma.inboxThread.create({
        data: {
          branchId: input.branchId,
          subject: input.subject,
          createdById: input.reporterId,
          githubIssueRepo,
          githubIssueNumber: input.issueNumber,
          createdAt: now,
          lastMessageAt: now,
          participants: {
            create: { userId: input.reporterId, lastReadAt: now },
          },
          messages: {
            create: {
              senderId: input.reporterId,
              body: input.body,
              createdAt: now,
            },
          },
        },
        select: THREAD_REF,
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return this.prisma.inboxThread.findUniqueOrThrow({
        where: {
          githubIssueRepo_githubIssueNumber: {
            githubIssueRepo,
            githubIssueNumber: input.issueNumber,
          },
        },
        select: THREAD_REF,
      });
    }
  }

  async appendExternalMessage(
    issueRepo: string,
    githubIssueNumber: number,
    login: string,
    body: string,
    externalId: string,
  ) {
    const thread = await this.prisma.inboxThread.findUnique({
      where: {
        githubIssueRepo_githubIssueNumber: {
          githubIssueRepo: repoKey(issueRepo),
          githubIssueNumber,
        },
      },
      select: { id: true },
    });
    if (!thread) return null;
    const now = new Date();
    try {
      const [message] = await this.prisma.$transaction([
        this.prisma.inboxMessage.create({
          data: {
            threadId: thread.id,
            externalAuthor: login,
            externalId,
            body,
            createdAt: now,
          },
          include: WITH_SENDER,
        }),
        this.prisma.inboxThread.update({
          where: { id: thread.id },
          data: { lastMessageAt: now },
        }),
      ]);
      return toMessage(message);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      return toMessage(
        await this.prisma.inboxMessage.findUniqueOrThrow({
          where: { externalId },
          include: WITH_SENDER,
        }),
      );
    }
  }

  announcementAudience({ roles, branchIds, userIds }: AudienceFilter = {}) {
    return this.prisma.user.findMany({
      where: {
        AND: [
          ACTIVE_STAFF,
          {
            role: anyOf(roles),
            branchId: anyOf(branchIds),
            id: anyOf(userIds),
          },
        ],
      },
      select: ANNOUNCEMENT_RECIPIENT_SELECT,
      orderBy: [
        { branch: { name: 'asc' } },
        { firstName: 'asc' },
        { lastName: 'asc' },
        { id: 'asc' },
      ],
    });
  }

  async announce({ key, subject, body, recipients }: Announcement) {
    let delivered = 0;
    for (const recipient of recipients) {
      const now = new Date();
      try {
        await this.prisma.inboxThread.create({
          data: {
            branchId: recipient.branchId,
            subject,
            createdAt: now,
            lastMessageAt: now,
            participants: { create: { userId: recipient.id } },
            messages: {
              create: {
                externalAuthor: CLAUDE_ANNOUNCEMENT_AUTHOR,
                externalId: announcementMessageId(key, recipient.id),
                body,
                createdAt: now,
              },
            },
          },
          select: { id: true },
        });
        delivered += 1;
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
      }
    }
    return {
      recipients: recipients.length,
      delivered,
      alreadyDelivered: recipients.length - delivered,
    };
  }

  private async requireParticipant(threadId: string, actor: Actor) {
    const participant = await this.prisma.inboxParticipant.findFirst({
      where: {
        threadId,
        userId: actor.id,
        thread: { branchId: actor.branchId },
      },
      select: { thread: { select: { githubIssueNumber: true } } },
    });
    if (!participant) throw new NotFoundException('Conversation not found');
    return participant.thread;
  }

  private async canReply(
    threadId: string,
    githubIssueNumber: number | null,
    actor: Actor,
  ) {
    if (githubIssueNumber !== null) return true;
    const readers = await this.prisma.inboxParticipant.count({
      where: {
        threadId,
        userId: { not: actor.id },
        user: activeStaff(actor.branchId),
      },
    });
    return readers > 0;
  }

  private async messagePage(threadId: string, limit: number, before?: Cursor) {
    const rows = await this.prisma.inboxMessage.findMany({
      where: { threadId, ...(before && messagesBefore(before)) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      include: WITH_SENDER,
    });
    const page = rows.slice(0, limit);
    const oldest = page[page.length - 1];
    return {
      messages: page.reverse().map(toMessage),
      olderCursor: rows.length > limit ? messageCursor(oldest) : null,
    };
  }

  private async latestMessages(threadIds: string[]) {
    const rows = await this.prisma.$queryRaw<PreviewRow[]>`
      SELECT t."id" AS "threadId", m."body", m."createdAt", m."externalAuthor",
             u."id" AS "senderId", u."firstName", u."lastName", u."role"
      FROM unnest(${threadIds}::text[]) AS t("id")
      JOIN LATERAL (
        SELECT "senderId", "externalAuthor", "createdAt",
               left("body", ${PREVIEW_LENGTH + 1}::int) AS "body"
        FROM "inbox_messages"
        WHERE "threadId" = t."id"
        ORDER BY "createdAt" DESC, "id" DESC
        LIMIT 1
      ) m ON TRUE
      LEFT JOIN "users" u ON u."id" = m."senderId"`;
    return new Map(
      rows.map((row) => [
        row.threadId,
        toPreview({
          body: row.body,
          createdAt: row.createdAt,
          externalAuthor: row.externalAuthor,
          sender: row.senderId
            ? {
                id: row.senderId,
                firstName: row.firstName as string,
                lastName: row.lastName as string,
                role: row.role as UserRole,
              }
            : null,
        }),
      ]),
    );
  }

  private async unreadByThread(userId: string, threadIds?: string[]) {
    const only = threadIds
      ? Prisma.sql`AND p."threadId" = ANY(${threadIds}::text[])`
      : Prisma.empty;
    const rows = await this.prisma.$queryRaw<
      { threadId: string; unread: number }[]
    >`
      SELECT p."threadId", c."unread"
      FROM "inbox_participants" p
      ${UNREAD_OF_PARTICIPANT}
      WHERE p."userId" = ${userId} ${only} AND c."unread" > 0`;
    return new Map(rows.map((row) => [row.threadId, row.unread]));
  }
}
