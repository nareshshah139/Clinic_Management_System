import { PrismaClient, User, UserRole } from '@prisma/client';
import { INestApplication, Logger, ValidationPipe } from '@nestjs/common';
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
import { InboxController } from './inbox.controller';
import { InboxService } from './inbox.service';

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
  let otherBranchDoctor: User;
  const githubEnv: Record<string, string> = { GITHUB_ISSUES_TOKEN: 'ghp_test' };

  const http = (user: User) => ({
    get: (url: string) =>
      requestHttp(app.getHttpServer()).get(url).set('x-test-user', user.id),
    post: (url: string) =>
      requestHttp(app.getHttpServer()).post(url).set('x-test-user', user.id),
  });
  const unread = async (user: User) =>
    (await http(user).get('/inbox/unread-count').expect(200)).body.unread;
  const threadUnread = async (user: User, threadId: string) => {
    const threads = (await http(user).get('/inbox/threads').expect(200)).body;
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
    otherBranchDoctor = await user('DOCTOR', { branchId: otherBranchId });

    const module = await Test.createTestingModule({
      controllers: [InboxController],
      providers: [
        InboxService,
        GithubIssuesClient,
        { provide: PrismaService, useValue: db },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => githubEnv[key] },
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

    const listed = (await http(doctor).get('/inbox/threads').expect(200))
      .body[0];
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
    const threads = (await http(reception).get('/inbox/threads').expect(200))
      .body;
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
    ).toEqual([]);
    expect(
      await db.inboxMessage.count({ where: { threadId: thread.id } }),
    ).toBe(1);
  });

  it('only lets active, non-patient staff of the sender branch be recipients', async () => {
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

  it('serves every staff role and refuses PATIENT with 403', async () => {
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
      const status = role === 'PATIENT' ? 403 : 200;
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
        issueNumber: 4102,
        subject: 'Printer jams',
        body: 'It jams',
      });
      const appended = await service.appendExternalMessage(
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
          9999,
          'dev-login',
          'No thread for this issue',
          'comment:2',
        ),
      ).toBeNull();

      expect(await unread(nurse)).toBe(1);
      const listed = (await http(nurse).get('/inbox/threads').expect(200))
        .body[0];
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
        issueNumber: 4104,
        subject: 'Printer jams',
        body: 'It jams',
      });
      const first = await service.appendExternalMessage(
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
        4104,
        'dev-login',
        'Looking into it',
        'comment:77',
      );
      expect(again).toEqual(first);
      expect(await stamp()).toBe(afterFirst);

      const racing = await Promise.all([
        service.appendExternalMessage(4104, 'dev-login', 'Fixed', 'comment:78'),
        service.appendExternalMessage(4104, 'dev-login', 'Fixed', 'comment:78'),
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

      const issueThread = (issueNumber: number) =>
        service.createIssueThread({
          branchId,
          reporterId: nurse.id,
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
        expect(githubCalls).toEqual([
          {
            url: 'https://api.github.com/repos/nareshshah139/Clinic_Management_System/issues/4105/comments',
            method: 'POST',
            body: {
              body: '<!-- linae-inbox -->\n**Synthetic NURSE** (NURSE) replied in the app:\n\nThanks, that fixed it',
            },
          },
        ]);
      });

      it('stays saved and says it was not delivered when GitHub refuses it', async () => {
        const { id } = await issueThread(4106);
        githubStatus = 500;
        const res = await reply(id, 'Thanks').expect(201);

        expect(res.body).toMatchObject({
          body: 'Thanks',
          forwardedToGithub: false,
        });
        expect(await db.inboxMessage.count({ where: { threadId: id } })).toBe(
          2,
        );
      });

      it('is not sent anywhere when the conversation is not tied to an issue', async () => {
        const thread = await start(nurse, [doctor]);
        const res = await reply(thread.id, 'Hello').expect(201);

        expect(res.body).not.toHaveProperty('forwardedToGithub');
        expect(githubCalls).toEqual([]);
      });
    });

    it('stores every message under exactly one author', async () => {
      const { id } = await service.createIssueThread({
        branchId,
        reporterId: nurse.id,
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
});
