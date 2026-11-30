import { PrismaClient, User } from '@prisma/client';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { createHmac, randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { PrismaService } from '../../shared/database/prisma.service';
import { GithubIssuesClient } from '../../shared/github/github-issues.client';
import { INBOX_COMMENT_MARKER } from '../../shared/github/inbox-comment';
import { JwtAuthGuard } from '../../shared/guards/jwt-auth.guard';
import { RolesGuard } from '../../shared/guards/roles.guard';
import { configureRequestBody } from '../../shared/http/request-body';
import { diagnosticValidationPipe } from '../../shared/logging/http-observability';
import { InboxService } from '../inbox/inbox.service';
import { GithubWebhookController } from './github-webhook.controller';

const SECRET = 'whsec_test_secret';
const REPO = 'acme/clinic';

const databaseTests = process.env.INBOX_TEST_DATABASE_URL
  ? describe
  : describe.skip;
databaseTests('GitHub webhook against PostgreSQL', () => {
  const schema = `webhook_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  let created = false;
  let app: INestApplication;
  let service: InboxService;
  let env: Record<string, string | undefined>;
  let branchId: string;
  let reporter: User;

  const sign = (raw: string, secret = SECRET) =>
    `sha256=${createHmac('sha256', secret).update(raw).digest('hex')}`;
  const deliver = (
    event: string,
    payload: object,
    options: { signature?: string | null; raw?: string } = {},
  ) => {
    const raw = options.raw ?? JSON.stringify(payload);
    const hook = request(app.getHttpServer())
      .post('/integrations/github/webhook')
      .set('Content-Type', 'application/json')
      .set('X-GitHub-Event', event);
    const signature =
      options.signature === undefined ? sign(raw) : options.signature;
    return (
      signature === null ? hook : hook.set('X-Hub-Signature-256', signature)
    ).send(raw);
  };
  const conversation = async (issueNumber: number, issueRepo = REPO) => {
    const thread = await service.createIssueThread({
      branchId,
      reporterId: reporter.id,
      issueRepo,
      issueNumber,
      subject: `Report #${issueNumber}: Printer jams`,
      body: 'It jams',
    });
    const read = async () =>
      (
        await service.getThread(thread.id, {
          id: reporter.id,
          branchId,
          role: reporter.role,
        })
      ).messages;
    return { id: thread.id, read };
  };
  const comment = (issueNumber: number, overrides: object = {}) => ({
    action: 'created',
    repository: { full_name: REPO },
    issue: { number: issueNumber },
    comment: {
      id: 9001,
      body: 'Fixed in the next release',
      author_association: 'COLLABORATOR',
      user: { login: 'dev-login', type: 'User' },
      ...overrides,
    },
  });
  const issueState = (
    action: 'closed' | 'reopened',
    issueNumber: number,
    overrides: object = {},
  ) => ({
    action,
    repository: { full_name: REPO },
    issue: {
      number: issueNumber,
      id: 555,
      state_reason: 'completed',
      closed_at: '2026-11-30T09:00:00Z',
      updated_at: '2026-11-30T09:05:00Z',
      ...overrides,
    },
    sender: { login: 'dev-login', type: 'User' },
  });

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
        data: { name: 'SYNTHETIC Webhook', address: 'Test' },
      })
    ).id;
    reporter = await db.user.create({
      data: {
        branchId,
        firstName: 'Synthetic',
        lastName: 'NURSE',
        email: `${randomUUID()}@example.invalid`,
        password: 'NO_LOGIN',
        role: 'NURSE',
      },
    });

    const module = await Test.createTestingModule({
      controllers: [GithubWebhookController],
      providers: [
        InboxService,
        GithubIssuesClient,
        { provide: PrismaService, useValue: db },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => env[key] },
        },
      ],
    }).compile();
    service = module.get(InboxService);
    app = module.createNestApplication<NestExpressApplication>();
    configureRequestBody(app as NestExpressApplication);
    const reflector = new Reflector();
    app.useGlobalGuards(new JwtAuthGuard(reflector), new RolesGuard(reflector));
    app.useGlobalPipes(diagnosticValidationPipe());
    await app.init();
  }, 60000);

  afterAll(async () => {
    await app?.close();
    await db?.$disconnect();
    if (created)
      await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  beforeEach(() => {
    env = { GITHUB_WEBHOOK_SECRET: SECRET, GITHUB_ISSUES_REPO: REPO };
  });

  afterEach(async () => {
    await db.inboxThread.deleteMany({});
  });

  it('puts a collaborator comment into the reporter thread, and one redelivery changes nothing', async () => {
    const { id, read } = await conversation(4201);

    const first = await deliver('issue_comment', comment(4201)).expect(200);
    expect(first.body).toEqual({ ok: true, result: 'delivered' });
    await deliver('issue_comment', comment(4201)).expect(200);

    const messages = await read();
    expect(messages).toHaveLength(2);
    expect(messages[1]).toMatchObject({
      body: 'Fixed in the next release',
      author: { kind: 'developer', login: 'dev-login' },
    });
    expect(await db.inboxMessage.count({ where: { threadId: id } })).toBe(2);
  });

  it('keeps two different comments as two messages', async () => {
    const { read } = await conversation(4202);
    await deliver(
      'issue_comment',
      comment(4202, { id: 1, body: 'First' }),
    ).expect(200);
    await deliver(
      'issue_comment',
      comment(4202, { id: 2, body: 'Second' }),
    ).expect(200);
    expect((await read()).map((m) => m.body)).toEqual([
      'It jams',
      'First',
      'Second',
    ]);
  });

  it('refuses a delivery signed with the wrong secret, tampered after signing, or unsigned, and writes nothing', async () => {
    const { read } = await conversation(4203);
    const raw = JSON.stringify(comment(4203));

    await deliver('issue_comment', comment(4203), {
      signature: sign(raw, 'not-the-secret'),
    }).expect(401);
    await deliver('issue_comment', comment(4203), {
      signature: sign(JSON.stringify(comment(4203, { body: 'Original' }))),
    }).expect(401);
    await deliver('issue_comment', comment(4203), { signature: null }).expect(
      401,
    );
    await deliver('issue_comment', comment(4203), { signature: '' }).expect(
      401,
    );
    await deliver('issue_comment', comment(4203), {
      signature: 'sha256=abc',
    }).expect(401);
    await deliver('issue_comment', comment(4203), {
      signature: sign(raw).replace('sha256=', 'sha1='),
    }).expect(401);

    expect(await read()).toHaveLength(1);
    await deliver('issue_comment', comment(4203)).expect(200);
    expect(await read()).toHaveLength(2);
  });

  it('answers 503 and writes nothing when no secret is configured, even for a delivery that would otherwise pass', async () => {
    const { read } = await conversation(4204);
    for (const secret of [undefined, '', '   ']) {
      env = { GITHUB_ISSUES_REPO: REPO, GITHUB_WEBHOOK_SECRET: secret };
      await deliver('issue_comment', comment(4204)).expect(503);
      await deliver('issue_comment', comment(4204), { signature: null }).expect(
        503,
      );
    }
    expect(await read()).toHaveLength(1);
  });

  it('answers 202 and writes nothing for an event from another repository', async () => {
    const { read } = await conversation(4205);
    const res = await deliver('issue_comment', {
      ...comment(4205),
      repository: { full_name: 'someone/else' },
    }).expect(202);
    expect(res.body).toMatchObject({ ok: true, result: 'ignored' });
    await deliver('issue_comment', {
      ...comment(4205),
      repository: undefined,
    }).expect(202);
    expect(await read()).toHaveLength(1);
  });

  it('matches the configured repository whatever its letter case', async () => {
    const { read } = await conversation(4206);
    env = { ...env, GITHUB_ISSUES_REPO: 'Acme/Clinic' };
    await deliver('issue_comment', comment(4206)).expect(200);
    expect(await read()).toHaveLength(2);
  });

  it('delivers a comment only to the thread of its own repository when two repositories have the same issue number', async () => {
    const old = await conversation(12);
    env = { ...env, GITHUB_ISSUES_REPO: 'acme/clinic-issues' };
    const current = await conversation(12, 'acme/clinic-issues');

    await deliver('issue_comment', {
      ...comment(12),
      repository: { full_name: 'acme/clinic-issues' },
    }).expect(200);
    await deliver('issues', {
      ...issueState('closed', 12),
      repository: { full_name: 'ACME/Clinic-Issues' },
    }).expect(200);

    expect(await current.read()).toHaveLength(3);
    expect(await old.read()).toHaveLength(1);
  });

  it('trusts the issues repository and not the code repository', async () => {
    const { read } = await conversation(4209);
    env = { ...env, GITHUB_CODE_REPO: 'acme/clinic-code' };
    await deliver('issue_comment', {
      ...comment(4209),
      repository: { full_name: 'acme/clinic-code' },
    }).expect(202);
    expect(await read()).toHaveLength(1);
    await deliver('issue_comment', comment(4209)).expect(200);
    expect(await read()).toHaveLength(2);
  });

  it.each([
    ['a stranger on a public repository', { author_association: 'NONE' }],
    ['a past contributor', { author_association: 'CONTRIBUTOR' }],
    ['a bot', { user: { login: 'ci[bot]', type: 'Bot' } }],
    [
      'the reporter’s own reply coming back from GitHub',
      {
        body: `${INBOX_COMMENT_MARKER}\n**Synthetic NURSE** (NURSE) replied in the app:\n\nThanks`,
      },
    ],
  ])(
    'answers 202 and keeps a comment from %s out of the thread',
    async (_who, overrides) => {
      const { read } = await conversation(4207);
      const res = await deliver(
        'issue_comment',
        comment(4207, overrides),
      ).expect(202);
      expect(res.body).toMatchObject({ ok: true, result: 'ignored' });
      expect(await read()).toHaveLength(1);
    },
  );

  it('answers 202 for an issue that has no conversation', async () => {
    const res = await deliver('issue_comment', comment(999999)).expect(202);
    expect(res.body).toMatchObject({ ok: true, result: 'ignored' });
    expect(await db.inboxMessage.count()).toBe(0);
  });

  it('tells the reporter when the issue is resolved or reopened, once per event', async () => {
    const { read } = await conversation(4208);

    await deliver('issues', issueState('closed', 4208)).expect(200);
    await deliver('issues', issueState('closed', 4208)).expect(200);
    await deliver('issues', issueState('reopened', 4208)).expect(200);
    await deliver(
      'issues',
      issueState('closed', 4208, {
        state_reason: 'not_planned',
        closed_at: '2026-12-01T09:00:00Z',
      }),
    ).expect(200);

    const messages = await read();
    expect(messages.map((m) => m.body)).toEqual([
      'It jams',
      'Marked as resolved on GitHub.',
      'Reopened on GitHub.',
      'Closed on GitHub as not planned.',
    ]);
    expect(messages[1].author).toEqual({
      kind: 'developer',
      login: 'dev-login',
    });
  });

  it.each([
    [
      'ping',
      { zen: 'Keep it logically awesome.', repository: { full_name: REPO } },
    ],
    ['issues', { ...issueState('closed', 4209), action: 'labeled' }],
    ['pull_request', { action: 'closed', repository: { full_name: REPO } }],
  ])(
    'acknowledges a %s event with 202 and writes nothing',
    async (event, payload) => {
      const { read } = await conversation(4209);
      await deliver(event, payload).expect(202);
      expect(await read()).toHaveLength(1);
    },
  );

  it('needs no sign-in, only the signature', async () => {
    await conversation(4210);
    await deliver('issue_comment', comment(4210)).expect(200);
  });
});
