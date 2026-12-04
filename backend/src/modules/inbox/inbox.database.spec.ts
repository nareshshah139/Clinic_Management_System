import { PrismaClient, User, UserRole } from '@prisma/client';
import {
  BadRequestException,
  INestApplication,
  Logger,
  ValidationPipe,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Reflector } from '@nestjs/core';
import requestHttp from 'supertest';
import { randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { PrismaService } from '../../shared/database/prisma.service';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { RolesGuard } from '../../shared/guards/roles.guard';
import { PermissionsGuard } from '../../shared/guards/permissions.guard';
import { GithubIssuesClient } from '../../shared/github/github-issues.client';
import { UsersService } from '../users/users.service';
import { ClaudeAnnouncementsController } from './claude-announcements.controller';
import { InboxController } from './inbox.controller';
import { encodeCursor } from './inbox.cursor';
import { InboxService, LATE_COMMIT_WINDOW_MS } from './inbox.service';
import { CLAUDE_AUTHOR } from './inbox.view';

const databaseTests = process.env.INBOX_TEST_DATABASE_URL
  ? describe
  : describe.skip;
databaseTests('Staff inbox against PostgreSQL', () => {
  const schema = `inbox_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  let created = false;
  let app: INestApplication;
  let service: InboxService;
  let branchId: string;
  let reception: User;
  let doctor: User;
  let nurse: User;
  let outsider: User;
  let inactive: User;
  let patientUser: User;
  let labTech: User;
  let otherBranchDoctor: User;
  const REPO_A = 'acme/clinic-issues';
  const REPO_B = 'acme/clinic-issues-2';
  const appEnv: Record<string, string> = {
    GITHUB_ISSUES_TOKEN: 'ghp_test',
    GITHUB_ISSUES_REPO: REPO_A,
  };

  const http = (user: User) => ({
    get: (url: string) =>
      requestHttp(app.getHttpServer()).get(url).set('x-test-user', user.id),
    post: (url: string) =>
      requestHttp(app.getHttpServer()).post(url).set('x-test-user', user.id),
  });
  const unread = async (user: User) =>
    (await http(user).get('/inbox/unread-count').expect(200)).body.unread;
  const threadUnread = async (user: User, threadId: string) => {
    const { threads } = (await http(user).get('/inbox/threads').expect(200))
      .body;
    return threads.find((t: { id: string }) => t.id === threadId)?.unreadCount;
  };
  const start = async (
    from: User,
    recipients: User[],
    body = 'Please review the new schedule',
  ) =>
    (
      await http(from)
        .post('/inbox/threads')
        .send({
          recipientIds: recipients.map((r) => r.id),
          subject: 'Schedule',
          body,
        })
        .expect(201)
    ).body;

  beforeAll(async () => {
    const url = new URL(process.env.INBOX_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      throw new Error('Tests require local PostgreSQL');
    url.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasourceUrl: url.toString() });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    url.searchParams.set('schema', schema);
    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'db',
        'push',
        '--skip-generate',
        '--schema',
        resolve('prisma/schema.prisma'),
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );
    db = new PrismaClient({ datasourceUrl: url.toString() });
    const migration = readFileSync(
      resolve('prisma/migrations/20261130100000_staff_inbox/migration.sql'),
      'utf8',
    );
    await db.$executeRawUnsafe(
      migration
        .split(';')
        .find((statement) =>
          statement.includes('inbox_messages_author_check'),
        )!,
    );

    await db.$executeRawUnsafe(
      readFileSync(
        resolve(
          'prisma/migrations/20261130140000_inbox_issue_repo/migration.sql',
        ),
        'utf8',
      )
        .split(';')
        .find((statement) =>
          statement.includes('inbox_threads_github_issue_check'),
        )!,
    );

    branchId = (
      await db.branch.create({
        data: { name: 'SYNTHETIC Inbox', address: 'Test' },
      })
    ).id;
    const otherBranchId = (
      await db.branch.create({
        data: { name: 'SYNTHETIC Other', address: 'Test' },
      })
    ).id;
    const user = (
      role: UserRole,
      extra: {
        branchId?: string;
        status?: 'INACTIVE';
        isActive?: boolean;
      } = {},
    ) =>
      db.user.create({
        data: {
          branchId: extra.branchId ?? branchId,
          firstName: 'Synthetic',
          lastName: role,
          email: `${randomUUID()}@example.invalid`,
          password: 'NO_LOGIN',
          role,
          status: extra.status,
          isActive: extra.isActive,
        },
      });
    reception = await user('RECEPTION');
    doctor = await user('DOCTOR');
    nurse = await user('NURSE');
    outsider = await user('ACCOUNTANT');
    inactive = await user('NURSE', { status: 'INACTIVE', isActive: false });
    patientUser = await user('PATIENT');
    labTech = await user('LAB_TECH');
    otherBranchDoctor = await user('DOCTOR', { branchId: otherBranchId });

    const module = await Test.createTestingModule({
      controllers: [InboxController, ClaudeAnnouncementsController],
      providers: [
        InboxService,
        GithubIssuesClient,
        { provide: PrismaService, useValue: db },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => appEnv[key] },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    service = module.get(InboxService);
    app = module.createNestApplication();
    app.use(async (req: any, _res: any, next: () => void) => {
      const id = req.headers['x-test-user'];
      const found = id ? await db.user.findUnique({ where: { id } }) : null;
      req.user = found && {
        id: found.id,
        branchId: found.branchId,
        role: found.role,
      };
      next();
    });
    const reflector = new Reflector();
    app.useGlobalGuards(
      new RolesGuard(reflector),
      new PermissionsGuard(reflector, db as PrismaService),
    );
    app.useGlobalPipes(
      new ValidationPipe({ transform: true, whitelist: true }),
    );
    await app.init();
  }, 60000);

  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
    if (created)
      await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  afterEach(async () => {
    appEnv.GITHUB_ISSUES_REPO = REPO_A;
    delete appEnv.CLAUDE_INBOX_TOKEN;
    await db.inboxThread.deleteMany({});
  });

  it('shows a new message as unread to its recipients only, until they read it', async () => {
    const thread = await start(reception, [doctor, nurse]);
    expect(thread.messages).toHaveLength(1);
    expect(thread.participants.map((p: { id: string }) => p.id).sort()).toEqual(
      [reception.id, doctor.id, nurse.id].sort(),
    );

    expect(await threadUnread(doctor, thread.id)).toBe(1);
    expect(await unread(doctor)).toBe(1);
    expect(await unread(nurse)).toBe(1);
    expect(await threadUnread(reception, thread.id)).toBe(0);
    expect(await unread(reception)).toBe(0);
    expect(await unread(outsider)).toBe(0);

    const listed = (await http(doctor).get('/inbox/threads').expect(200)).body
      .threads[0];
    expect(listed).toMatchObject({
      subject: 'Schedule',
      lastMessage: {
        body: 'Please review the new schedule',
        author: { kind: 'staff', id: reception.id, role: 'RECEPTION' },
      },
    });

    await http(doctor).post(`/inbox/threads/${thread.id}/read`).expect(200);
    await http(doctor).post(`/inbox/threads/${thread.id}/read`).expect(200);
    expect(await unread(doctor)).toBe(0);
    expect(await threadUnread(doctor, thread.id)).toBe(0);
    expect(await unread(nurse)).toBe(1);
  });

  it('makes a reply unread for everyone else in the thread and counts across threads', async () => {
    const first = await start(reception, [doctor]);
    await http(doctor).post(`/inbox/threads/${first.id}/read`).expect(200);
    expect(await unread(reception)).toBe(0);

    const reply = await http(doctor)
      .post(`/inbox/threads/${first.id}/messages`)
      .send({ body: '  On it  ' })
      .expect(201);
    expect(reply.body).toMatchObject({
      body: 'On it',
      author: { kind: 'staff', id: doctor.id },
    });
    expect(await threadUnread(reception, first.id)).toBe(1);
    expect(await unread(doctor)).toBe(0);

    const second = await start(nurse, [reception]);
    expect(await unread(reception)).toBe(2);
    const { threads } = (
      await http(reception).get('/inbox/threads').expect(200)
    ).body;
    expect(threads.map((t: { id: string }) => t.id)).toEqual([
      second.id,
      first.id,
    ]);

    await http(reception).post(`/inbox/threads/${first.id}/read`).expect(200);
    expect(await unread(reception)).toBe(1);
    const detail = (
      await http(reception).get(`/inbox/threads/${first.id}`).expect(200)
    ).body;
    expect(detail.messages.map((m: { body: string }) => m.body)).toEqual([
      'Please review the new schedule',
      'On it',
    ]);
  });

  it('answers 404 to anyone outside a thread, on every route that takes its id', async () => {
    const thread = await start(reception, [doctor]);
    await http(outsider).get(`/inbox/threads/${thread.id}`).expect(404);
    await http(outsider)
      .post(`/inbox/threads/${thread.id}/messages`)
      .send({ body: 'hi' })
      .expect(404);
    await http(outsider).post(`/inbox/threads/${thread.id}/read`).expect(404);
    await http(otherBranchDoctor)
      .get(`/inbox/threads/${thread.id}`)
      .expect(404);
    await http(outsider).get('/inbox/threads/does-not-exist').expect(404);
    expect(
      (await http(outsider).get('/inbox/threads').expect(200)).body,
    ).toEqual({ threads: [], nextCursor: null });
    expect(
      await db.inboxMessage.count({ where: { threadId: thread.id } }),
    ).toBe(1);
  });

  it('keeps a lab technician out of the inbox, the recipient list and every thread', async () => {
    const thread = await start(reception, [doctor]);
    await http(labTech).get('/inbox/recipients').expect(403);
    await http(labTech).get('/inbox/threads').expect(403);
    await http(labTech).get('/inbox/unread-count').expect(403);
    await http(labTech).get(`/inbox/threads/${thread.id}`).expect(403);
    await http(labTech)
      .post('/inbox/threads')
      .send({ recipientIds: [doctor.id], body: 'hello' })
      .expect(403);
    await http(labTech).post(`/inbox/threads/${thread.id}/read`).expect(403);
    expect(
      (await http(reception).get('/inbox/recipients').expect(200)).body.map(
        (r: { id: string }) => r.id,
      ),
    ).not.toContain(labTech.id);
    expect(await db.inboxThread.count()).toBe(1);
  });

  it('only lets active clinic staff of the sender branch be recipients', async () => {
    expect(
      (await http(reception).get('/inbox/recipients').expect(200)).body
        .map((r: { id: string }) => r.id)
        .sort(),
    ).toEqual([doctor.id, nurse.id, outsider.id].sort());
    expect(
      (await http(reception).get('/inbox/recipients').expect(200)).body[0],
    ).toEqual({
      id: expect.any(String),
      firstName: 'Synthetic',
      lastName: expect.any(String),
      role: expect.any(String),
    });

    for (const recipientIds of [
      [otherBranchDoctor.id],
      [inactive.id],
      [patientUser.id],
      [labTech.id],
      [doctor.id, labTech.id],
      [doctor.id, otherBranchDoctor.id],
      ['missing'],
      [reception.id],
      [doctor.id, reception.id],
    ]) {
      await http(reception)
        .post('/inbox/threads')
        .send({ recipientIds, body: 'hello' })
        .expect(400);
    }
    expect(await db.inboxThread.count()).toBe(0);
  });

  it('validates a new message before storing anything', async () => {
    const send = (payload: object) =>
      http(reception).post('/inbox/threads').send(payload);
    await send({ recipientIds: [], body: 'hello' }).expect(400);
    await send({ recipientIds: [doctor.id, doctor.id], body: 'hello' }).expect(
      400,
    );
    await send({
      recipientIds: Array.from({ length: 51 }, (_, i) => `user-${i}`),
      body: 'hello',
    }).expect(400);
    await send({ recipientIds: [doctor.id], body: '   ' }).expect(400);
    await send({ recipientIds: [doctor.id], body: 'x'.repeat(4001) }).expect(
      400,
    );
    await send({
      recipientIds: [doctor.id],
      body: 'hello',
      subject: 'x'.repeat(121),
    }).expect(400);
    const thread = await start(reception, [doctor]);
    await http(doctor)
      .post(`/inbox/threads/${thread.id}/messages`)
      .send({ body: '  ' })
      .expect(400);
    expect(await db.inboxThread.count()).toBe(1);
    expect(await db.inboxMessage.count()).toBe(1);
    const blankSubject = await send({
      recipientIds: [doctor.id],
      body: 'hello',
      subject: '  ',
    }).expect(201);
    expect(blankSubject.body.subject).toBeNull();
  });

  it('serves every clinic staff role and refuses PATIENT and LAB_TECH with 403', async () => {
    for (const role of Object.values(UserRole)) {
      const member = await db.user.create({
        data: {
          branchId,
          firstName: 'Synthetic',
          lastName: role,
          email: `${randomUUID()}@example.invalid`,
          password: 'NO_LOGIN',
          role,
        },
      });
      const status = role === 'PATIENT' || role === 'LAB_TECH' ? 403 : 200;
      for (const path of [
        '/inbox/recipients',
        '/inbox/threads',
        '/inbox/unread-count',
      ]) {
        await http(member).get(path).expect(status);
      }
    }
    const thread = await start(reception, [doctor]);
    await http(patientUser).get(`/inbox/threads/${thread.id}`).expect(403);
    await http(patientUser)
      .get(`/inbox/threads/${thread.id}/messages`)
      .query({ after: thread.newerCursor })
      .expect(403);
    await http(patientUser)
      .post('/inbox/threads')
      .send({ recipientIds: [doctor.id], body: 'hi' })
      .expect(403);
    await http(patientUser)
      .post(`/inbox/threads/${thread.id}/messages`)
      .send({ body: 'hi' })
      .expect(403);
    await http(patientUser)
      .post(`/inbox/threads/${thread.id}/read`)
      .expect(403);
  });

  describe('GitHub issue threads', () => {
    it('opens one thread per issue, read for the reporter, and returns the same thread when asked again', async () => {
      const input = {
        branchId,
        reporterId: nurse.id,
        issueRepo: REPO_A,
        issueNumber: 4101,
        subject: 'Printer jams',
        body: 'The printer jams on page two',
      };
      const thread = await service.createIssueThread(input);
      expect(thread.githubIssueNumber).toBe(4101);
      expect(await service.createIssueThread(input)).toEqual(thread);
      expect(await db.inboxThread.count()).toBe(1);
      expect(await db.inboxMessage.count()).toBe(1);
      expect(await unread(nurse)).toBe(0);
    });

    it('shows a developer message as unread to the reporter, then lets the reporter answer for GitHub to pick up', async () => {
      const { id } = await service.createIssueThread({
        branchId,
        reporterId: nurse.id,
        issueRepo: REPO_A,
        issueNumber: 4102,
        subject: 'Printer jams',
        body: 'It jams',
      });
      const appended = await service.appendExternalMessage(
        REPO_A,
        4102,
        'dev-login',
        'Fixed in the next release',
        'comment:1',
      );
      expect(appended).toMatchObject({
        body: 'Fixed in the next release',
        author: { kind: 'developer', login: 'dev-login' },
      });
      expect(
        await service.appendExternalMessage(
          REPO_A,
          9999,
          'dev-login',
          'No thread for this issue',
          'comment:2',
        ),
      ).toBeNull();

      expect(await unread(nurse)).toBe(1);
      const listed = (
        await http(nurse)
          .get('/inbox/threads')
          .query({ kind: 'reports' })
          .expect(200)
      ).body.threads[0];
      expect(listed).toMatchObject({
        githubIssueNumber: 4102,
        unreadCount: 1,
        lastMessage: { author: { kind: 'developer', login: 'dev-login' } },
      });
      const detail = (await http(nurse).get(`/inbox/threads/${id}`).expect(200))
        .body;
      expect(
        detail.messages.map((m: { author: { kind: string } }) => m.author.kind),
      ).toEqual(['staff', 'developer']);

      await http(nurse).post(`/inbox/threads/${id}/read`).expect(200);
      expect(await unread(nurse)).toBe(0);

      const sent = await service.sendMessage(id, 'Thanks', {
        id: nurse.id,
        branchId,
        role: nurse.role,
      });
      expect(sent).toMatchObject({
        githubIssueNumber: 4102,
        message: { body: 'Thanks', author: { kind: 'staff', id: nurse.id } },
      });
      expect(
        (
          await db.inboxThread.findUniqueOrThrow({ where: { id } })
        ).lastMessageAt.getTime(),
      ).toBeGreaterThanOrEqual(
        (
          await db.inboxMessage.findFirstOrThrow({
            where: { threadId: id, senderId: nurse.id },
            orderBy: { createdAt: 'desc' },
          })
        ).createdAt.getTime(),
      );
    });

    it('keeps one message per GitHub event however often it is delivered', async () => {
      const { id } = await service.createIssueThread({
        branchId,
        reporterId: nurse.id,
        issueRepo: REPO_A,
        issueNumber: 4104,
        subject: 'Printer jams',
        body: 'It jams',
      });
      const first = await service.appendExternalMessage(
        REPO_A,
        4104,
        'dev-login',
        'Looking into it',
        'comment:77',
      );
      const stamp = async () =>
        (
          await db.inboxThread.findUniqueOrThrow({ where: { id } })
        ).lastMessageAt.getTime();
      const afterFirst = await stamp();

      const again = await service.appendExternalMessage(
        REPO_A,
        4104,
        'dev-login',
        'Looking into it',
        'comment:77',
      );
      expect(again).toEqual(first);
      expect(await stamp()).toBe(afterFirst);

      const racing = await Promise.all([
        service.appendExternalMessage(
          REPO_A,
          4104,
          'dev-login',
          'Fixed',
          'comment:78',
        ),
        service.appendExternalMessage(
          REPO_A,
          4104,
          'dev-login',
          'Fixed',
          'comment:78',
        ),
      ]);
      expect(racing[0]!.id).toBe(racing[1]!.id);
      expect(await db.inboxMessage.count({ where: { threadId: id } })).toBe(3);
      expect(await unread(nurse)).toBe(2);
    });

    describe('a reply from the reporter', () => {
      const realFetch = global.fetch;
      let githubCalls: { url: string; method?: string; body: unknown }[];
      let githubStatus: number;

      beforeEach(() => {
        githubCalls = [];
        githubStatus = 201;
        jest
          .spyOn(Logger.prototype, 'error')
          .mockImplementation(() => undefined);
        global.fetch = jest.fn(
          async (url: string | URL | Request, init?: RequestInit) => {
            githubCalls.push({
              url: String(url),
              method: init?.method,
              body: JSON.parse(String(init?.body)),
            });
            return new Response('{}', { status: githubStatus });
          },
        ) as typeof fetch;
      });

      afterEach(() => {
        global.fetch = realFetch;
        jest.restoreAllMocks();
      });

      const issueThread = (issueNumber: number, issueRepo = REPO_A) =>
        service.createIssueThread({
          branchId,
          reporterId: nurse.id,
          issueRepo,
          issueNumber,
          subject: 'Printer jams',
          body: 'It jams',
        });
      const reply = (threadId: string, body: string) =>
        http(nurse).post(`/inbox/threads/${threadId}/messages`).send({ body });

      it('is posted to the GitHub issue as a comment the webhook can recognise', async () => {
        const { id } = await issueThread(4105);
        const res = await reply(id, 'Thanks, that fixed it').expect(201);

        expect(res.body).toMatchObject({
          body: 'Thanks, that fixed it',
          author: { kind: 'staff', id: nurse.id },
          forwardedToGithub: true,
        });
        const reopened = await http(nurse)
          .get(`/inbox/threads/${id}`)
          .expect(200);
        expect(reopened.body.messages[0]).not.toHaveProperty('forwardedToGithub');
        expect(reopened.body.messages).toContainEqual(res.body);
        expect(githubCalls).toEqual([
          {
            url: 'https://api.github.com/repos/acme/clinic-issues/issues/4105/comments',
            method: 'POST',
            body: {
              body: '<!-- linae-inbox -->\nA **nurse** replied in the app:\n\nThanks, that fixed it',
            },
          },
        ]);
      });

      it('goes to the repository of its own thread, not the one configured now', async () => {
        const old = await issueThread(12);
        appEnv.GITHUB_ISSUES_REPO = REPO_B;
        const current = await issueThread(12, REPO_B);

        await reply(old.id, 'About the old one').expect(201);
        await reply(current.id, 'About the new one').expect(201);

        expect(githubCalls.map((call) => call.url)).toEqual([
          'https://api.github.com/repos/acme/clinic-issues/issues/12/comments',
          'https://api.github.com/repos/acme/clinic-issues-2/issues/12/comments',
        ]);
      });

      it('still reports unconfirmed delivery when a reply is reopened after GitHub refuses it', async () => {
        const { id } = await issueThread(4106);
        githubStatus = 500;
        const res = await reply(id, 'Thanks').expect(201);

        expect(res.body).toMatchObject({
          body: 'Thanks',
          forwardedToGithub: false,
        });
        expect(githubCalls).toHaveLength(1);
        expect(await db.inboxMessage.count({ where: { threadId: id } })).toBe(
          2,
        );
        const reopened = await http(nurse)
          .get(`/inbox/threads/${id}`)
          .expect(200);
        expect(reopened.body.messages).toContainEqual(res.body);
      });

      it('is not sent anywhere when the conversation is not tied to an issue', async () => {
        const thread = await start(nurse, [doctor]);
        const res = await reply(thread.id, 'Hello').expect(201);

        expect(res.body).not.toHaveProperty('forwardedToGithub');
        expect(githubCalls).toEqual([]);
      });
    });

    describe('after the issues repository changes', () => {
      const issueIn = (
        issueRepo: string,
        reporterId: string,
        issueNumber = 12,
      ) =>
        service.createIssueThread({
          branchId,
          reporterId,
          issueRepo,
          issueNumber,
          subject: 'Printer jams',
          body: 'It jams',
        });
      const reportsOf = async (user: User) =>
        (
          await http(user)
            .get('/inbox/threads')
            .query({ kind: 'reports' })
            .expect(200)
        ).body.threads.map((thread: { id: string }) => thread.id);

      it('opens a new thread for a repeated issue number, and still answers the same thread to the same issue', async () => {
        const old = await issueIn(REPO_A, nurse.id);
        appEnv.GITHUB_ISSUES_REPO = REPO_B;
        const current = await issueIn(REPO_B, doctor.id);

        expect(current.id).not.toBe(old.id);
        expect(current.githubIssueNumber).toBe(12);
        expect(await issueIn(REPO_B, doctor.id)).toEqual(current);
        expect(await issueIn(REPO_A, nurse.id)).toEqual(old);
        expect(await db.inboxThread.count()).toBe(2);
        expect(await reportsOf(nurse)).toEqual([old.id]);
        expect(await reportsOf(doctor)).toEqual([current.id]);
      });

      it('treats the repository name as the same whatever its letter case', async () => {
        const thread = await issueIn(REPO_A, nurse.id);
        expect(await issueIn('Acme/Clinic-Issues', nurse.id)).toEqual(thread);
        expect(
          await service.appendExternalMessage(
            'ACME/CLINIC-ISSUES',
            12,
            'dev-login',
            'Looking',
            'comment:case',
          ),
        ).toMatchObject({ body: 'Looking' });
        expect(await db.inboxThread.count()).toBe(1);
        expect(
          await db.inboxMessage.count({ where: { threadId: thread.id } }),
        ).toBe(2);
      });

      it('lands a developer message only in the thread of its own repository', async () => {
        const old = await issueIn(REPO_A, nurse.id);
        const current = await issueIn(REPO_B, doctor.id);
        await service.appendExternalMessage(
          REPO_B,
          12,
          'dev-login',
          'Fixed',
          'comment:b12',
        );
        const bodies = async (threadId: string) =>
          (await db.inboxMessage.findMany({ where: { threadId } })).map(
            (message) => message.body,
          );
        expect(await bodies(old.id)).toEqual(['It jams']);
        expect(await bodies(current.id)).toHaveLength(2);
        expect(
          await service.appendExternalMessage(
            'acme/other',
            12,
            'dev-login',
            'Nowhere',
            'comment:none',
          ),
        ).toBeNull();
      });

      it('refuses an issue number without a repository, and a repository without a number', async () => {
        const insert = (
          githubIssueRepo: string | null,
          githubIssueNumber: number | null,
        ) =>
          db.inboxThread.create({
            data: {
              branchId,
              createdById: nurse.id,
              githubIssueRepo,
              githubIssueNumber,
            },
          });
        await expect(insert(null, 12)).rejects.toThrow(
          /inbox_threads_github_issue_check/,
        );
        await expect(insert(REPO_A, null)).rejects.toThrow(
          /inbox_threads_github_issue_check/,
        );
        await insert(REPO_A, 12);
        await insert(null, null);
      });
    });

    it('stores every message under exactly one author', async () => {
      const { id } = await service.createIssueThread({
        branchId,
        reporterId: nurse.id,
        issueRepo: REPO_A,
        issueNumber: 4103,
        subject: 'x',
        body: 'x',
      });
      const insert = (senderId: string | null, externalAuthor: string | null) =>
        db.inboxMessage.create({
          data: { threadId: id, senderId, externalAuthor, body: 'x' },
        });
      await expect(insert(null, null)).rejects.toThrow(
        /inbox_messages_author_check/,
      );
      await expect(insert(nurse.id, 'dev-login')).rejects.toThrow(
        /inbox_messages_author_check/,
      );
      await insert(null, 'dev-login');
    });
  });

  describe('paging', () => {
    type Listed = { id: string; unreadCount: number; lastMessage: any };
    type Shown = { id: string; body: string };

    const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute));
    const seedThread = (
      id: string,
      createdAt: Date,
      githubIssueNumber?: number,
    ) =>
      db.inboxThread.create({
        data: {
          id,
          branchId,
          githubIssueRepo: githubIssueNumber ? REPO_A : undefined,
          githubIssueNumber,
          createdById: reception.id,
          createdAt,
          lastMessageAt: createdAt,
          participants: {
            create: [
              { userId: reception.id, lastReadAt: createdAt },
              { userId: doctor.id },
            ],
          },
          messages: {
            create: {
              senderId: reception.id,
              body: `hello ${id}`,
              createdAt,
            },
          },
        },
      });
    const walkThreads = async (limit: number) => {
      const pages: Listed[][] = [];
      let cursor: string | null = null;
      do {
        const { body } = await http(doctor)
          .get('/inbox/threads')
          .query({ limit, ...(cursor && { cursor }) })
          .expect(200);
        pages.push(body.threads);
        cursor = body.nextCursor;
      } while (cursor);
      return pages;
    };
    const ids = (messages: Shown[]) => messages.map((m) => m.id);
    const bodies = (messages: Shown[]) => messages.map((m) => m.body);

    it('lists every conversation exactly once, newest first, across pages that split a tie on lastMessageAt', async () => {
      for (const [i, minute] of [5, 4, 4, 4, 4, 3, 3, 1].entries()) {
        await seedThread(`th${i}`, at(minute));
      }
      const expected = (
        await db.inboxThread.findMany({
          orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
          select: { id: true },
        })
      ).map((t) => t.id);

      const pages = await walkThreads(3);
      expect(pages.map((page) => page.length)).toEqual([3, 3, 2]);
      expect(pages.flat().map((t) => t.id)).toEqual(expected);
      for (const thread of pages.flat()) {
        expect(thread).toMatchObject({
          unreadCount: 1,
          lastMessage: { body: `hello ${thread.id}` },
        });
      }

      expect(await walkThreads(8)).toHaveLength(1);
      expect(await walkThreads(4)).toHaveLength(2);
    });

    describe('conversations and reports', () => {
      const listKind = (user: User, kind?: string, cursor?: string) =>
        http(user)
          .get('/inbox/threads')
          .query({
            ...(kind !== undefined && { kind }),
            ...(cursor && { cursor }),
            limit: 2,
          });
      const walkKind = async (kind: string) => {
        const pages: Listed[][] = [];
        let cursor: string | undefined;
        do {
          const { body } = await listKind(doctor, kind, cursor).expect(200);
          pages.push(body.threads);
          cursor = body.nextCursor ?? undefined;
        } while (cursor);
        return pages;
      };
      const seedBoth = async () => {
        await seedThread('chat-1', at(1));
        await seedThread('report-1', at(2), 501);
        await seedThread('chat-2', at(3));
        await seedThread('report-2', at(4), 502);
        await seedThread('chat-3', at(5));
        await seedThread('report-3', at(6), 503);
        await seedThread('chat-4', at(7));
      };

      it('lists a colleague conversation only under messages and an issue report only under reports', async () => {
        await seedThread('chat', at(1));
        await seedThread('report', at(2), 501);

        const idsOf = async (kind?: string) =>
          ids((await listKind(doctor, kind).expect(200)).body.threads);
        expect(await idsOf('messages')).toEqual(['chat']);
        expect(await idsOf('reports')).toEqual(['report']);
        expect(await idsOf()).toEqual(['chat']);
      });

      it('refuses any other kind with 400', async () => {
        for (const kind of ['', 'all', 'Reports', 'report']) {
          await listKind(doctor, kind).expect(400);
        }
        await http(doctor)
          .get('/inbox/threads?kind=messages&kind=reports')
          .expect(400);
      });

      it('pages each kind completely, newest first, without the other kind in it', async () => {
        await seedBoth();

        const messages = await walkKind('messages');
        expect(messages.map(ids)).toEqual([
          ['chat-4', 'chat-3'],
          ['chat-2', 'chat-1'],
        ]);
        const reports = await walkKind('reports');
        expect(reports.map(ids)).toEqual([
          ['report-3', 'report-2'],
          ['report-1'],
        ]);
      });

      it('lets a cursor from one kind continue the other without leaking or failing', async () => {
        await seedBoth();
        const { body } = await listKind(doctor, 'messages').expect(200);
        expect(ids(body.threads)).toEqual(['chat-4', 'chat-3']);

        const across = (
          await listKind(doctor, 'reports', body.nextCursor).expect(200)
        ).body;
        expect(ids(across.threads)).toEqual(['report-2', 'report-1']);
        expect(across.nextCursor).toBeNull();
      });

      it('keeps reports of other people out of the list', async () => {
        await seedThread('report', at(2), 501);
        const { body } = await listKind(nurse, 'reports').expect(200);
        expect(body.threads).toEqual([]);
      });

      it('splits the unread count by kind, and the parts add up', async () => {
        const counts = async (user: User) =>
          (await http(user).get('/inbox/unread-count').expect(200)).body;
        expect(await counts(doctor)).toEqual({
          unread: 0,
          messages: 0,
          reports: 0,
        });

        const first = await start(reception, [doctor], 'one');
        const second = await start(reception, [doctor], 'two');
        await http(reception)
          .post(`/inbox/threads/${second.id}/messages`)
          .send({ body: 'three' })
          .expect(201);
        await service.createIssueThread({
          branchId,
          reporterId: doctor.id,
          issueRepo: REPO_A,
          issueNumber: 601,
          subject: 'Printer jams',
          body: 'It jams',
        });
        await service.appendExternalMessage(
          REPO_A,
          601,
          'dev',
          'Looking',
          'comment:601a',
        );
        await service.appendExternalMessage(
          REPO_A,
          601,
          'dev',
          'Fixed',
          'comment:601b',
        );

        expect(await counts(doctor)).toEqual({
          unread: 5,
          messages: 3,
          reports: 2,
        });
        expect(await unread(doctor)).toBe(5);

        await http(doctor).post(`/inbox/threads/${first.id}/read`).expect(200);
        expect(await counts(doctor)).toEqual({
          unread: 4,
          messages: 2,
          reports: 2,
        });
        const [report] = (await listKind(doctor, 'reports').expect(200)).body
          .threads;
        await http(doctor).post(`/inbox/threads/${report.id}/read`).expect(200);
        expect(await counts(doctor)).toEqual({
          unread: 2,
          messages: 2,
          reports: 0,
        });
      });
    });

    it('opens on the newest 50 messages and walks back through the rest without a gap or a repeat, ties included', async () => {
      const t0 = Date.UTC(2026, 0, 1);
      await seedThread('big', new Date(t0));
      await db.inboxMessage.createMany({
        data: Array.from({ length: 119 }, (_, i) => ({
          id: `msg${String(i).padStart(3, '0')}`,
          threadId: 'big',
          senderId: i % 2 ? doctor.id : reception.id,
          body: `m${i}`,
          createdAt: new Date(t0 + 1000 + Math.floor(i / 3) * 1000),
        })),
      });
      const expected = ids(
        await db.inboxMessage.findMany({
          where: { threadId: 'big' },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
      );
      expect(expected).toHaveLength(120);
      const older = (before: string, limit?: number) =>
        http(doctor)
          .get('/inbox/threads/big/messages')
          .query({ before, ...(limit && { limit }) })
          .expect(200);

      const opened = (await http(doctor).get('/inbox/threads/big').expect(200))
        .body;
      expect(ids(opened.messages)).toEqual(expected.slice(-50));
      expect(opened.olderCursor).toEqual(expect.any(String));

      const second = (await older(opened.olderCursor)).body;
      expect(ids(second.messages)).toEqual(expected.slice(-100, -50));
      const third = (await older(second.olderCursor)).body;
      expect(ids(third.messages)).toEqual(expected.slice(0, 20));
      expect(third.olderCursor).toBeNull();

      const walked: string[] = [];
      let cursor: string | null = opened.olderCursor;
      while (cursor) {
        const { body } = await older(cursor, 4);
        expect(body.messages.length).toBeLessThanOrEqual(4);
        walked.unshift(...ids(body.messages));
        cursor = body.olderCursor;
      }
      expect(walked).toEqual(expected.slice(0, 70));
    });

    it('opens a short conversation whole, with nothing older to load', async () => {
      const thread = await start(reception, [doctor]);
      expect(thread.messages).toHaveLength(1);
      expect(thread.olderCursor).toBeNull();
      expect(thread.newerCursor).toEqual(expect.any(String));
    });

    it('returns only what is newer than the cursor, in order, and says when more is waiting', async () => {
      await seedThread('quiet', at(0));
      const thread = (
        await http(doctor).get('/inbox/threads/quiet').expect(200)
      ).body;
      const newer = (after: string, limit?: number) =>
        http(doctor)
          .get(`/inbox/threads/${thread.id}/messages`)
          .query({ after, ...(limit && { limit }) })
          .expect(200);

      expect((await newer(thread.newerCursor)).body).toEqual({
        messages: [],
        newerCursor: thread.newerCursor,
        hasMore: false,
      });

      await http(doctor)
        .post(`/inbox/threads/${thread.id}/messages`)
        .send({ body: 'On it' })
        .expect(201);
      const one = (await newer(thread.newerCursor)).body;
      expect(bodies(one.messages)).toEqual(['On it']);
      expect(one.newerCursor).not.toBe(thread.newerCursor);
      expect((await newer(one.newerCursor)).body.messages).toEqual([]);

      const base = Date.now() + 60_000;
      await db.inboxMessage.createMany({
        data: [1, 2, 3].map((n) => ({
          threadId: thread.id,
          senderId: reception.id,
          body: `later ${n}`,
          createdAt: new Date(base + n * 1000),
        })),
      });
      const first = (await newer(one.newerCursor, 2)).body;
      expect(bodies(first.messages)).toEqual(['later 1', 'later 2']);
      expect(first.hasMore).toBe(true);
      const rest = (await newer(first.newerCursor, 2)).body;
      expect(bodies(rest.messages)).toEqual(['later 1', 'later 3']);
      expect(rest.hasMore).toBe(false);
    });

    it('orders messages that share a timestamp by id when polling after one of them', async () => {
      const thread = await start(reception, [doctor]);
      const stamp = new Date(Date.now() + 60_000);
      await db.inboxMessage.createMany({
        data: ['tie1', 'tie2'].map((id) => ({
          id,
          threadId: thread.id,
          senderId: reception.id,
          body: id,
          createdAt: stamp,
        })),
      });
      const after = async (id: string) =>
        ids(
          (
            await http(doctor)
              .get(`/inbox/threads/${thread.id}/messages`)
              .query({ after: encodeCursor({ at: stamp, id }) })
              .expect(200)
          ).body.messages,
        );

      expect(await after('tie1')).toEqual(['tie2']);
      expect(await after('tie2')).toEqual(['tie1']);
    });

    describe('a message that commits after a newer one was already polled', () => {
      const stamp = new Date(Date.now() + 60_000);
      const arrive = (threadId: string, id: string, createdAt: Date) =>
        db.inboxMessage.create({
          data: { id, threadId, senderId: reception.id, body: id, createdAt },
        });
      const newer = (threadId: string, after: string) =>
        http(doctor)
          .get(`/inbox/threads/${threadId}/messages`)
          .query({ after })
          .expect(200);

      it('reaches the open conversation on its next poll, and the cursor stays on the true newest', async () => {
        const thread = await start(reception, [doctor]);
        await arrive(thread.id, 'second', stamp);
        const polled = (await newer(thread.id, thread.newerCursor)).body;
        expect(ids(polled.messages)).toEqual(['second']);
        expect(polled.newerCursor).toBe(
          encodeCursor({ at: stamp, id: 'second' }),
        );

        await arrive(thread.id, 'late', new Date(stamp.getTime() - 1000));
        const next = (await newer(thread.id, polled.newerCursor)).body;
        expect(ids(next.messages)).toEqual(['late']);
        expect(next.newerCursor).toBe(polled.newerCursor);
        expect(next.hasMore).toBe(false);
      });

      it('is looked for only as far back as the window', async () => {
        const thread = await start(reception, [doctor]);
        await arrive(thread.id, 'second', stamp);
        await arrive(
          thread.id,
          'too-old',
          new Date(stamp.getTime() - LATE_COMMIT_WINDOW_MS - 1),
        );
        await arrive(
          thread.id,
          'edge',
          new Date(stamp.getTime() - LATE_COMMIT_WINDOW_MS),
        );
        const { body } = await newer(
          thread.id,
          encodeCursor({ at: stamp, id: 'second' }),
        );
        expect(ids(body.messages)).toEqual(['edge']);
      });
    });

    it('previews each conversation with its true latest message, whoever wrote it', async () => {
      const issue = (issueNumber: number) =>
        service.createIssueThread({
          branchId,
          reporterId: nurse.id,
          issueRepo: REPO_A,
          issueNumber,
          subject: `Issue ${issueNumber}`,
          body: 'It jams',
        });
      const withDeveloper = await issue(4201);
      await service.appendExternalMessage(
        REPO_A,
        4201,
        'dev-login',
        'Fixed in the next release',
        'comment:4201',
      );
      const withClaude = await issue(4202);
      await db.inboxMessage.create({
        data: {
          threadId: withClaude.id,
          externalAuthor: CLAUDE_AUTHOR,
          body: 'The fix is live',
          createdAt: new Date(Date.now() + 1000),
        },
      });
      const colleagues = await start(reception, [nurse], 'x'.repeat(4000));
      await db.inboxMessage.create({
        data: {
          threadId: colleagues.id,
          senderId: reception.id,
          body: 'older than the first message',
          createdAt: new Date(Date.now() - 3_600_000),
        },
      });

      const listKind = async (kind: string) =>
        (await http(nurse).get('/inbox/threads').query({ kind }).expect(200))
          .body.threads;
      const threads = [
        ...(await listKind('messages')),
        ...(await listKind('reports')),
      ];
      const preview = (id: string) =>
        threads.find((t: Listed) => t.id === id).lastMessage;
      expect(preview(withDeveloper.id)).toMatchObject({
        body: 'Fixed in the next release',
        author: { kind: 'developer', login: 'dev-login' },
      });
      expect(preview(withClaude.id)).toMatchObject({
        body: 'The fix is live',
        author: { kind: 'claude', notice: 'fix-deployed' },
      });
      expect(preview(colleagues.id)).toMatchObject({
        body: `${'x'.repeat(160)}…`,
        author: { kind: 'staff', id: reception.id },
      });
    });

    it('answers 404 to anyone outside a conversation on its message pages', async () => {
      const thread = await start(reception, [doctor]);
      for (const user of [outsider, otherBranchDoctor]) {
        for (const key of ['before', 'after']) {
          await http(user)
            .get(`/inbox/threads/${thread.id}/messages`)
            .query({ [key]: thread.newerCursor })
            .expect(404);
        }
      }
      await http(doctor)
        .get('/inbox/threads/does-not-exist/messages')
        .query({ after: thread.newerCursor })
        .expect(404);
    });

    it('refuses a malformed cursor, a missing or doubled direction and an out-of-range limit with 400', async () => {
      const thread = await start(reception, [doctor]);
      const encode = (text: string) => Buffer.from(text).toString('base64url');
      const malformed = [
        'garbage',
        encode('no separator'),
        encode('not-a-date|id'),
        encode('2026-01-01|id'),
        encode('2026-01-01T00:00:00.000Z|'),
        thread.newerCursor.slice(0, 20),
      ];
      const messages = `/inbox/threads/${thread.id}/messages`;
      for (const cursor of malformed) {
        await http(doctor).get('/inbox/threads').query({ cursor }).expect(400);
        await http(doctor).get(messages).query({ before: cursor }).expect(400);
        await http(doctor).get(messages).query({ after: cursor }).expect(400);
      }
      await http(doctor).get(messages).expect(400);
      await http(doctor)
        .get(messages)
        .query({ before: thread.newerCursor, after: thread.newerCursor })
        .expect(400);
      for (const limit of ['0', '51', 'many']) {
        await http(doctor).get('/inbox/threads').query({ limit }).expect(400);
      }
      for (const limit of ['0', '201']) {
        await http(doctor)
          .get(messages)
          .query({ after: thread.newerCursor, limit })
          .expect(400);
      }
      await http(doctor)
        .get(messages)
        .query({ after: thread.newerCursor, limit: 200 })
        .expect(200);
    });
  });
  describe('replying when no one else can read it', () => {
    const NOBODY = 'No one else in this conversation can read it';
    const makeUser = (role: UserRole, extra: { isActive?: boolean } = {}) =>
      db.user.create({
        data: {
          branchId,
          firstName: 'Synthetic',
          lastName: role,
          email: `${randomUUID()}@example.invalid`,
          password: 'NO_LOGIN',
          role,
          ...extra,
        },
      });
    const reply = (user: User, threadId: string) =>
      http(user)
        .post(`/inbox/threads/${threadId}/messages`)
        .send({ body: 'Hello?' });
    const canReply = async (user: User, threadId: string) =>
      (await http(user).get(`/inbox/threads/${threadId}`).expect(200)).body
        .canReply;
    const refused = async (user: User, threadId: string) => {
      const res = await reply(user, threadId).expect(409);
      expect(res.body.message).toBe(NOBODY);
      expect(await db.inboxMessage.count({ where: { threadId } })).toBe(1);
    };

    it('refuses a reply once the only other member was deleted, and writes nothing', async () => {
      const actor = await makeUser('ADMIN');
      const gone = await makeUser('NURSE');
      const thread = await start(reception, [gone]);
      await new UsersService(db as PrismaService, {} as any).deleteUser(
        gone.id,
        branchId,
        actor.id,
      );

      expect(await canReply(reception, thread.id)).toBe(false);
      await refused(reception, thread.id);
    });

    it('refuses a reply once the only other member moved to a role the inbox does not admit', async () => {
      const mover = await makeUser('NURSE');
      const thread = await start(reception, [mover]);
      expect(await canReply(reception, thread.id)).toBe(true);

      await db.user.update({
        where: { id: mover.id },
        data: { role: 'LAB_TECH' },
      });
      expect(await canReply(reception, thread.id)).toBe(false);
      await refused(reception, thread.id);

      await db.user.update({
        where: { id: mover.id },
        data: { role: 'PATIENT' },
      });
      await refused(reception, thread.id);
    });

    it('refuses a reply once the only other member is inactive', async () => {
      const sleeper = await makeUser('NURSE');
      const thread = await start(reception, [sleeper]);

      await db.user.update({
        where: { id: sleeper.id },
        data: { isActive: false },
      });
      expect(await canReply(reception, thread.id)).toBe(false);
      await refused(reception, thread.id);

      await db.user.update({
        where: { id: sleeper.id },
        data: { isActive: true, status: 'INACTIVE' },
      });
      await refused(reception, thread.id);
    });

    it('accepts a reply while at least one other member can still read it', async () => {
      const stays = await makeUser('NURSE');
      const leaves = await makeUser('NURSE');
      const thread = await start(reception, [stays, leaves]);
      await db.user.update({
        where: { id: leaves.id },
        data: { role: 'LAB_TECH' },
      });

      expect(await canReply(reception, thread.id)).toBe(true);
      await reply(reception, thread.id).expect(201);
      expect(
        await db.inboxMessage.count({ where: { threadId: thread.id } }),
      ).toBe(2);
    });

    it('does not count the sender as a reader', async () => {
      const thread = await start(reception, [doctor]);
      await db.inboxParticipant.deleteMany({
        where: { threadId: thread.id, userId: doctor.id },
      });

      expect(await canReply(reception, thread.id)).toBe(false);
      await refused(reception, thread.id);
    });

    it('lets a report thread take a reply with no other member, because the developer reads it on GitHub', async () => {
      const report = await service.createIssueThread({
        branchId,
        reporterId: nurse.id,
        issueRepo: REPO_A,
        issueNumber: 4210,
        subject: 'Printer jams',
        body: 'It jams',
      });
      const realFetch = global.fetch;
      global.fetch = jest.fn(
        async () => new Response('{}', { status: 201 }),
      ) as typeof fetch;
      try {
        expect(await canReply(nurse, report.id)).toBe(true);
        await reply(nurse, report.id).expect(201);
      } finally {
        global.fetch = realFetch;
      }
    });
  });

  describe('announcements from Claude', () => {
    const TOKEN = 'claude-inbox-test-token-0123456789';
    const post = (body: object) =>
      requestHttp(app.getHttpServer())
        .post('/integrations/claude/announcements')
        .set('authorization', `Bearer ${TOKEN}`)
        .send(body);
    const announcement = (audience: object, extra: object = {}) => ({
      key: 'pr-247',
      subject: 'You now have an Inbox',
      body: 'Open Inbox from the top bar to read messages from your colleagues.',
      audience,
      ...extra,
    });
    const idsOf = (people: { id: string }[]) => people.map((p) => p.id).sort();
    const threadsOf = async (user: User, kind = 'messages') =>
      (await http(user).get('/inbox/threads').query({ kind }).expect(200)).body
        .threads;

    beforeEach(() => {
      appEnv.CLAUDE_INBOX_TOKEN = TOKEN;
    });

    describe('who receives it', () => {
      it('lists every active clinic staff user across branches for an empty audience, and sends nothing on a dry run', async () => {
        const res = await post(announcement({}, { dryRun: true })).expect(200);
        const ids = res.body.recipients.map((r: { id: string }) => r.id);
        expect(res.body).toMatchObject({
          dryRun: true,
          recipientCount: ids.length,
        });
        expect(ids).toEqual(
          expect.arrayContaining([
            reception.id,
            doctor.id,
            nurse.id,
            outsider.id,
            otherBranchDoctor.id,
          ]),
        );
        for (const excluded of [inactive, patientUser, labTech]) {
          expect(ids).not.toContain(excluded.id);
        }
        const reported = res.body.recipients.find(
          (r: { id: string }) => r.id === otherBranchDoctor.id,
        );
        expect(reported).toEqual({
          id: otherBranchDoctor.id,
          name: 'Synthetic DOCTOR',
          role: 'DOCTOR',
          branch: {
            id: otherBranchDoctor.branchId,
            name: 'SYNTHETIC Other',
          },
        });
        expect(await db.inboxThread.count()).toBe(0);
        expect(await db.inboxMessage.count()).toBe(0);
        expect(await unread(doctor)).toBe(0);
      });

      it('narrows by role, by branch and by person, and combines the filters', async () => {
        type Listed = { id: string; role: string; branch: { id: string } };
        const dry = async (audience: object): Promise<Listed[]> =>
          (await post(announcement(audience, { dryRun: true })).expect(200))
            .body.recipients;
        const nurses = await dry({ roles: ['NURSE'] });
        expect(nurses.map((r) => r.id)).toContain(nurse.id);
        expect(nurses.map((r) => r.id)).not.toContain(doctor.id);
        expect(new Set(nurses.map((r) => r.role))).toEqual(new Set(['NURSE']));

        const doctorsAndNurses = await dry({ roles: ['DOCTOR', 'NURSE'] });
        expect(doctorsAndNurses.map((r) => r.id)).toEqual(
          expect.arrayContaining([doctor.id, nurse.id, otherBranchDoctor.id]),
        );
        expect(doctorsAndNurses.map((r) => r.id)).not.toContain(reception.id);

        const elsewhere = await dry({
          branchIds: [otherBranchDoctor.branchId],
        });
        expect(elsewhere.map((r) => r.id)).toEqual([otherBranchDoctor.id]);
        const here = await dry({ branchIds: [branchId] });
        expect(here.map((r) => r.id)).not.toContain(otherBranchDoctor.id);
        expect(new Set(here.map((r) => r.branch.id))).toEqual(
          new Set([branchId]),
        );

        expect(idsOf(await dry({ userIds: [reception.id, nurse.id] }))).toEqual(
          idsOf([reception, nurse]),
        );
        expect(
          (
            await dry({
              roles: ['DOCTOR'],
              branchIds: [otherBranchDoctor.branchId],
            })
          ).map((r) => r.id),
        ).toEqual([otherBranchDoctor.id]);
        expect(
          idsOf(
            await dry({
              roles: ['DOCTOR', 'NURSE'],
              userIds: [doctor.id, nurse.id, reception.id],
            }),
          ),
        ).toEqual(idsOf([doctor, nurse]));
      });

      it.each([
        ['a staff user who is inactive', () => ({ userIds: [inactive.id] })],
        ['a patient', () => ({ userIds: [patientUser.id] })],
        ['a lab technician', () => ({ userIds: [labTech.id] })],
        ['an id nobody has', () => ({ userIds: ['no-such-user'] })],
        [
          'filters that exclude each other',
          () => ({
            roles: ['NURSE'],
            userIds: [doctor.id],
          }),
        ],
        ['a branch nobody works in', () => ({ branchIds: ['no-such-branch'] })],
      ])(
        'answers 400 and sends nothing when the audience is %s',
        async (_name, audience) => {
          for (const dryRun of [true, false]) {
            const res = await post(announcement(audience(), { dryRun })).expect(
              400,
            );
            expect(res.body.message).toBe(
              'The audience matches no active staff',
            );
          }
          expect(await db.inboxThread.count()).toBe(0);
        },
      );
    });

    describe('what a recipient sees', () => {
      const people = () => [reception, doctor, otherBranchDoctor];
      const send = (extra: object = {}) =>
        post(announcement({ userIds: idsOf(people()) }, extra));

      it('gives each recipient a conversation of their own in Messages, from Claude, unread and closed to replies', async () => {
        const res = await send().expect(200);
        expect(res.body).toMatchObject({
          dryRun: false,
          recipientCount: 3,
          delivered: 3,
          alreadyDelivered: 0,
        });
        expect(idsOf(res.body.recipients)).toEqual(idsOf(people()));

        const seen: string[] = [];
        for (const user of people()) {
          const [thread, ...rest] = await threadsOf(user);
          expect(rest).toEqual([]);
          seen.push(thread.id);
          expect(thread).toMatchObject({
            subject: 'You now have an Inbox',
            announcement: true,
            githubIssueNumber: null,
            unreadCount: 1,
            participants: [{ id: user.id }],
            lastMessage: {
              body: 'Open Inbox from the top bar to read messages from your colleagues.',
              author: { kind: 'claude', notice: 'announcement' },
            },
          });
          expect(thread.participants).toHaveLength(1);
          expect(await threadsOf(user, 'reports')).toEqual([]);
          expect(await unread(user)).toBe(1);
          expect(
            (await http(user).get('/inbox/unread-count').expect(200)).body,
          ).toEqual({ unread: 1, messages: 1, reports: 0 });

          const detail = (
            await http(user).get(`/inbox/threads/${thread.id}`).expect(200)
          ).body;
          expect(detail).toMatchObject({
            announcement: true,
            canReply: false,
            subject: 'You now have an Inbox',
          });
          expect(detail.messages).toHaveLength(1);
          expect(detail.messages[0].author).toEqual({
            kind: 'claude',
            notice: 'announcement',
          });
          expect(JSON.stringify(detail)).not.toContain('Claude (announcement)');
        }
        expect(new Set(seen).size).toBe(3);
        const stored = await db.inboxThread.findMany({
          where: { id: { in: seen } },
        });
        expect(stored.map((t) => t.branchId).sort()).toEqual(
          [branchId, branchId, otherBranchDoctor.branchId].sort(),
        );
      });

      it('hides it from everyone else, by list, by count and by id', async () => {
        await send().expect(200);
        const [{ id }] = await threadsOf(doctor);
        for (const other of [nurse, outsider]) {
          expect(await threadsOf(other)).toEqual([]);
          expect(await unread(other)).toBe(0);
          await http(other).get(`/inbox/threads/${id}`).expect(404);
          await http(other)
            .get(`/inbox/threads/${id}/messages`)
            .query({ after: encodeCursor({ at: new Date(0), id: 'c0' }) })
            .expect(404);
        }
        await http(reception).get(`/inbox/threads/${id}`).expect(404);
      });

      it('refuses a reply, whoever sends it, and keeps the one message', async () => {
        await send().expect(200);
        const [{ id }] = await threadsOf(doctor);
        await http(doctor)
          .post(`/inbox/threads/${id}/messages`)
          .send({ body: 'Thanks!' })
          .expect(409);
        await http(nurse)
          .post(`/inbox/threads/${id}/messages`)
          .send({ body: 'Thanks!' })
          .expect(404);
        expect(await db.inboxMessage.count({ where: { threadId: id } })).toBe(
          1,
        );
      });

      it('stops counting as unread once its recipient opens it', async () => {
        await send().expect(200);
        const [{ id }] = await threadsOf(doctor);
        await http(doctor).post(`/inbox/threads/${id}/read`).expect(200);
        expect(await unread(doctor)).toBe(0);
        expect(await threadUnread(doctor, id)).toBe(0);
        expect(await unread(reception)).toBe(1);
      });

      it('answers a second identical request with nothing new, and leaves a read conversation read', async () => {
        await send().expect(200);
        const [{ id }] = await threadsOf(doctor);
        await http(doctor).post(`/inbox/threads/${id}/read`).expect(200);
        const before = await db.inboxMessage.count();

        const again = await send().expect(200);
        expect(again.body).toMatchObject({
          recipientCount: 3,
          delivered: 0,
          alreadyDelivered: 3,
        });
        expect(await db.inboxMessage.count()).toBe(before);
        expect(await db.inboxThread.count()).toBe(3);
        expect(await db.inboxParticipant.count()).toBe(3);
        expect(await unread(doctor)).toBe(0);
        expect(await threadsOf(doctor)).toHaveLength(1);
      });

      it('delivers to a late addition only, when the same key goes to a wider audience', async () => {
        await send().expect(200);
        const wider = await post(
          announcement({ userIds: idsOf([...people(), nurse]) }),
        ).expect(200);
        expect(wider.body).toMatchObject({
          recipientCount: 4,
          delivered: 1,
          alreadyDelivered: 3,
        });
        expect(await threadsOf(nurse)).toHaveLength(1);
        expect(await threadsOf(doctor)).toHaveLength(1);
      });

      it('treats another key as another announcement, and a dry run of the same key as nothing', async () => {
        await send().expect(200);
        await send({ dryRun: true }).expect(200);
        expect(await db.inboxThread.count()).toBe(3);
        const second = await post(
          announcement({ userIds: idsOf(people()) }, { key: 'pr-248' }),
        ).expect(200);
        expect(second.body).toMatchObject({
          delivered: 3,
          alreadyDelivered: 0,
        });
        expect(await threadsOf(doctor)).toHaveLength(2);
      });

      it('delivers exactly once to each recipient when the same request arrives twice at once', async () => {
        const [first, second] = await Promise.all([send(), send()]);
        expect(first.status).toBe(200);
        expect(second.status).toBe(200);
        expect(first.body.delivered + second.body.delivered).toBe(3);
        expect(first.body.alreadyDelivered + second.body.alreadyDelivered).toBe(
          3,
        );
        expect(await db.inboxThread.count()).toBe(3);
        expect(await db.inboxMessage.count()).toBe(3);
        expect(await db.inboxParticipant.count()).toBe(3);
      });

      it('trims the subject and body it stores', async () => {
        await post(
          announcement(
            { userIds: [doctor.id] },
            { subject: '  Padded  ', body: '\n Hello \n' },
          ),
        ).expect(200);
        const [thread] = await threadsOf(doctor);
        expect(thread.subject).toBe('Padded');
        expect(thread.lastMessage.body).toBe('Hello');
      });

      it('leaves colleague conversations and report threads unflagged', async () => {
        const colleagues = await start(reception, [doctor]);
        const report = await service.createIssueThread({
          branchId,
          reporterId: doctor.id,
          issueRepo: REPO_A,
          issueNumber: 5001,
          subject: 'Printer',
          body: 'It jams',
        });
        await send().expect(200);
        const flags = async (user: User, kind: string) =>
          Object.fromEntries(
            (await threadsOf(user, kind)).map(
              (t: { id: string; announcement: boolean }) => [
                t.id,
                t.announcement,
              ],
            ),
          );
        expect(await flags(doctor, 'reports')).toEqual({ [report.id]: false });
        const messages = await flags(doctor, 'messages');
        expect(Object.values(messages).sort()).toEqual([false, true]);
        expect(messages[colleagues.id]).toBe(false);
        expect(
          (
            await http(doctor)
              .get(`/inbox/threads/${colleagues.id}`)
              .expect(200)
          ).body.announcement,
        ).toBe(false);
        expect(
          (await http(doctor).get(`/inbox/threads/${report.id}`).expect(200))
            .body.announcement,
        ).toBe(false);
      });
    });

    it('lets a recipient be deleted, because they never wrote and created nothing', async () => {
      const actor = await db.user.create({
        data: {
          branchId,
          firstName: 'Synthetic',
          lastName: 'ADMIN',
          email: `${randomUUID()}@example.invalid`,
          password: 'NO_LOGIN',
          role: 'ADMIN',
        },
      });
      const recipient = await db.user.create({
        data: {
          branchId,
          firstName: 'Synthetic',
          lastName: 'NURSE',
          email: `${randomUUID()}@example.invalid`,
          password: 'NO_LOGIN',
          role: 'NURSE',
        },
      });
      await post(announcement({ userIds: [recipient.id] })).expect(200);

      await expect(
        new UsersService(db as PrismaService, {} as any).deleteUser(
          recipient.id,
          branchId,
          actor.id,
        ),
      ).resolves.toEqual({ message: 'User deleted successfully' });
      expect(
        await db.user.findUnique({ where: { id: recipient.id } }),
      ).toBeNull();
    });
  });

  describe('deleting a user with inbox rows', () => {
    const makeUser = (role: UserRole) =>
      db.user.create({
        data: {
          branchId,
          firstName: 'Synthetic',
          lastName: role,
          email: `${randomUUID()}@example.invalid`,
          password: 'NO_LOGIN',
          role,
        },
      });
    const users = () => new UsersService(db as PrismaService, {} as any);

    it('deletes a recipient who never wrote, dropping only their participation', async () => {
      const actor = await makeUser('ADMIN');
      const recipient = await makeUser('NURSE');
      const thread = await start(reception, [doctor, recipient]);

      await expect(
        users().deleteUser(recipient.id, branchId, actor.id),
      ).resolves.toEqual({ message: 'User deleted successfully' });

      expect(
        await db.user.findUnique({ where: { id: recipient.id } }),
      ).toBeNull();
      const detail = (
        await http(reception).get(`/inbox/threads/${thread.id}`).expect(200)
      ).body;
      expect(
        detail.participants.map((p: { id: string }) => p.id).sort(),
      ).toEqual([reception.id, doctor.id].sort());
      expect(detail.messages).toHaveLength(1);
      expect(
        await db.inboxParticipant.count({ where: { userId: recipient.id } }),
      ).toBe(0);
    });

    it('refuses a user who wrote a message and changes nothing', async () => {
      const actor = await makeUser('ADMIN');
      const sender = await makeUser('NURSE');
      const thread = await start(reception, [sender]);
      await http(sender)
        .post(`/inbox/threads/${thread.id}/messages`)
        .send({ body: 'On it' })
        .expect(201);

      await expect(
        users().deleteUser(sender.id, branchId, actor.id),
      ).rejects.toThrow(
        new BadRequestException(
          'Cannot delete user with inbox messages; deactivate the account instead',
        ),
      );

      expect(
        await db.user.findUnique({ where: { id: sender.id } }),
      ).not.toBeNull();
      expect(
        await db.inboxParticipant.count({ where: { threadId: thread.id } }),
      ).toBe(2);
      expect(
        await db.inboxMessage.count({ where: { threadId: thread.id } }),
      ).toBe(2);
    });

    it('refuses a user who created a thread', async () => {
      const actor = await makeUser('ADMIN');
      const creator = await makeUser('NURSE');
      const thread = await start(creator, [doctor]);
      await db.inboxMessage.deleteMany({ where: { threadId: thread.id } });

      await expect(
        users().deleteUser(creator.id, branchId, actor.id),
      ).rejects.toThrow(BadRequestException);

      expect(
        await db.user.findUnique({ where: { id: creator.id } }),
      ).not.toBeNull();
      expect(
        await db.inboxParticipant.count({ where: { threadId: thread.id } }),
      ).toBe(2);
    });
  });
});
