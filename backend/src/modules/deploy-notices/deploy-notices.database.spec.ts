import { PrismaClient, User } from '@prisma/client';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { PrismaService } from '../../shared/database/prisma.service';
import { GithubIssuesClient } from '../../shared/github/github-issues.client';
import { InboxService } from '../inbox/inbox.service';
import { CLAUDE_AUTHOR } from '../inbox/inbox.view';
import { DEFAULT_STAFF_NOTE } from './deploy-notice.plan';
import { DeployNoticesService } from './deploy-notices.service';

type ShippedPulls = Record<number, { body: string | null; merged?: boolean }>;

const databaseTests = process.env.INBOX_TEST_DATABASE_URL
  ? describe
  : describe.skip;
databaseTests('Deploy notices against PostgreSQL', () => {
  const schema = `deploy_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  let created = false;
  let inbox: InboxService;
  let deploy: DeployNoticesService;
  let env: Record<string, string | undefined>;
  let branchId: string;
  let reporter: User;
  let logged: { error: jest.SpyInstance; warn: jest.SpyInstance };

  const github = {
    enabled: true,
    issuesRepo: 'acme/clinic',
    codeRepo: 'acme/clinic',
    createComment: jest.fn(),
    compareCommits: jest.fn(),
    mergedPullNumbersForCommit: jest.fn(),
    getPullRequest: jest.fn(),
  };
  const slowly = () => new Promise((done) => setTimeout(done, 15));
  const ship = (
    commits: { sha: string; subject: string; prs?: number[] }[],
    pulls: ShippedPulls,
  ) => {
    github.compareCommits.mockResolvedValue({
      commits,
      total: commits.length,
    });
    github.mergedPullNumbersForCommit.mockImplementation(
      async (sha: string) =>
        commits.find((commit) => commit.sha === sha)?.prs ?? [],
    );
    github.getPullRequest.mockImplementation(async (number: number) => {
      await slowly();
      const pull = pulls[number];
      return pull
        ? { number, body: pull.body, merged: pull.merged ?? true }
        : null;
    });
  };
  const deployAs = (sha: string) => {
    env = { ...env, RAILWAY_GIT_COMMIT_SHA: sha };
    return deploy.announce();
  };
  const actor = () => ({
    id: reporter.id,
    branchId,
    role: reporter.role,
  });
  const report = async (issueNumber: number, issueRepo = github.issuesRepo) => {
    const thread = await inbox.createIssueThread({
      branchId,
      reporterId: reporter.id,
      issueRepo,
      issueNumber,
      subject: `Report #${issueNumber}: Printer jams`,
      body: 'It jams',
    });
    await db.inboxParticipant.updateMany({
      where: { threadId: thread.id },
      data: { lastReadAt: new Date(Date.now() - 600_000) },
    });
    return thread.id;
  };
  const messagesOn = (issueNumber: number) =>
    db.inboxMessage.findMany({
      where: {
        thread: {
          githubIssueRepo: github.issuesRepo,
          githubIssueNumber: issueNumber,
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  const noticesOn = async (issueNumber: number) =>
    (await messagesOn(issueNumber)).filter(
      (message) => message.externalAuthor === CLAUDE_AUTHOR,
    );
  const unreadOn = async (issueNumber: number) =>
    (await inbox.listThreads(actor(), { kind: 'reports' })).threads.find(
      (thread) => thread.githubIssueNumber === issueNumber,
    )?.unreadCount;
  const announced = async () =>
    (await db.deployAnnouncement.findMany({ orderBy: { sha: 'asc' } })).map(
      (row) => row.sha,
    );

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
        data: { name: 'SYNTHETIC Deploys', address: 'Test' },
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
      providers: [
        DeployNoticesService,
        InboxService,
        { provide: GithubIssuesClient, useValue: github },
        { provide: PrismaService, useValue: db },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => env[key] },
        },
      ],
    }).compile();
    inbox = module.get(InboxService);
    deploy = module.get(DeployNoticesService);
  }, 60000);

  afterAll(async () => {
    await db?.$disconnect();
    if (created)
      await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    github.enabled = true;
    github.issuesRepo = 'acme/clinic';
    env = { RAILWAY_GIT_COMMIT_SHA: 'sha-1' };
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    logged = {
      error: jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined),
      warn: jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined),
    };
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await db.inboxThread.deleteMany({});
    await db.deployAnnouncement.deleteMany({});
  });

  it('treats the first deploy it sees as a baseline and announces nothing', async () => {
    await report(237);

    await expect(deployAs('sha-1')).resolves.toEqual({ status: 'baseline' });

    expect(await announced()).toEqual(['sha-1']);
    expect(github.compareCommits).not.toHaveBeenCalled();
    expect(await noticesOn(237)).toHaveLength(0);
    expect(await unreadOn(237)).toBe(0);
  });

  it('tells the reporter of each fixed issue in their own thread, once per pull request', async () => {
    const t237 = await report(237);
    await report(238);
    await report(300);
    await deployAs('sha-1');
    ship(
      [
        {
          sha: 'c1',
          subject: 'fix(visits): keep both saves (#240)',
          prs: [240],
        },
        {
          sha: 'c2',
          subject: 'feat(print): logo on every bill (#241)',
          prs: [241],
        },
        { sha: 'c3', subject: 'fix: rebased without a number', prs: [242] },
        { sha: 'c4', subject: 'refactor: no issue (#243)', prs: [243] },
      ],
      {
        240: {
          body: '## Why\nRace in VisitsService.update\n\nFixes #237\n\n## For staff\nSaving a visit twice no longer loses edits.\n\n## Verification\nRan it.',
        },
        241: { body: 'Fixes #238\nFixes #999' },
        242: { body: 'Closes #237' },
        243: { body: 'Only tidies code.' },
      },
    );

    const result = await deployAs('sha-2');

    expect(result).toEqual({ status: 'announced', planned: 4, delivered: 3 });
    expect(github.compareCommits).toHaveBeenCalledWith('sha-1', 'sha-2');
    expect(github.mergedPullNumbersForCommit.mock.calls).toEqual([
      ['c1'],
      ['c2'],
      ['c3'],
      ['c4'],
    ]);
    expect((await noticesOn(237)).map((m) => [m.externalId, m.body])).toEqual([
      ['deployed:237:240', 'Saving a visit twice no longer loses edits.'],
      ['deployed:237:242', DEFAULT_STAFF_NOTE],
    ]);
    expect((await noticesOn(238)).map((m) => [m.externalId, m.body])).toEqual([
      ['deployed:238:241', DEFAULT_STAFF_NOTE],
    ]);
    expect(await noticesOn(300)).toHaveLength(0);
    expect(await unreadOn(237)).toBe(2);
    expect(await unreadOn(238)).toBe(1);
    expect(await unreadOn(300)).toBe(0);
    expect(await announced()).toEqual(['sha-1', 'sha-2']);

    const thread = await inbox.getThread(t237, actor());
    expect(thread.messages.map((message) => message.author.kind)).toEqual([
      'staff',
      'claude',
      'claude',
    ]);
    const everything = JSON.stringify(await db.inboxMessage.findMany());
    expect(everything).not.toContain('VisitsService');
    expect(everything).not.toContain('Ran it.');
    expect(everything).not.toContain('logo on every bill');
  });

  it('tells the reporter only of issues named in the issues repository once it is not the code repository', async () => {
    github.issuesRepo = 'acme/clinic-issues';
    await report(237);
    await report(238);
    await report(239);
    await deployAs('sha-1');
    ship(
      [
        {
          sha: 'c1',
          subject: 'fix(visits): keep both saves (#240)',
          prs: [240],
        },
      ],
      {
        240: {
          body: 'Fixes acme/clinic-issues#237\nFixes #238\nFixes https://github.com/acme/clinic-issues/issues/239\nFixes acme/clinic#300',
        },
      },
    );

    const result = await deployAs('sha-2');

    expect(result).toEqual({ status: 'announced', planned: 2, delivered: 2 });
    expect((await noticesOn(237)).map((m) => m.externalId)).toEqual([
      'deployed:237:240',
    ]);
    expect(await noticesOn(238)).toHaveLength(0);
    expect((await noticesOn(239)).map((m) => m.externalId)).toEqual([
      'deployed:239:240',
    ]);
  });

  it('tells only the reporter in the current issues repository when an old repository had the same issue number', async () => {
    const old = await report(237, 'acme/clinic');
    github.issuesRepo = 'acme/clinic-issues';
    const current = await report(237);
    await deployAs('sha-1');
    ship(
      [
        {
          sha: 'c1',
          subject: 'fix(visits): keep both saves (#240)',
          prs: [240],
        },
      ],
      {
        240: { body: 'Fixes acme/clinic-issues#237' },
      },
    );

    await expect(deployAs('sha-2')).resolves.toEqual({
      status: 'announced',
      planned: 1,
      delivered: 1,
    });

    const notices = (threadId: string) =>
      db.inboxMessage.count({
        where: { threadId, externalAuthor: CLAUDE_AUTHOR },
      });
    expect(await notices(current)).toBe(1);
    expect(await notices(old)).toBe(0);
  });

  it('posts nothing when the same deploy starts again', async () => {
    await report(237);
    await deployAs('sha-1');
    ship([{ sha: 'c1', subject: 'fix: saves (#240)', prs: [240] }], {
      240: { body: 'Fixes #237' },
    });
    await deployAs('sha-2');

    await expect(deployAs('sha-2')).resolves.toEqual({
      status: 'already-announced',
    });

    expect(github.compareCommits).toHaveBeenCalledTimes(1);
    expect(await noticesOn(237)).toHaveLength(1);
    expect(await unreadOn(237)).toBe(1);
  });

  it('posts one message per fix when two replicas announce the same deploy at once', async () => {
    await report(237);
    await report(238);
    await deployAs('sha-1');
    ship(
      [
        { sha: 'c1', subject: 'fix: one (#240)', prs: [240] },
        { sha: 'c2', subject: 'fix: two (#241)', prs: [241] },
      ],
      { 240: { body: 'Fixes #237' }, 241: { body: 'Fixes #238' } },
    );
    env = { ...env, RAILWAY_GIT_COMMIT_SHA: 'sha-2' };

    const results = await Promise.all([deploy.announce(), deploy.announce()]);

    expect(results.map((result) => result.status)).toEqual([
      'announced',
      'announced',
    ]);
    expect(await noticesOn(237)).toHaveLength(1);
    expect(await noticesOn(238)).toHaveLength(1);
    expect(await unreadOn(237)).toBe(1);
    expect(await announced()).toEqual(['sha-1', 'sha-2']);
  });

  it('finishes the remaining notices on the next start after stopping part way', async () => {
    await report(237);
    await report(238);
    await deployAs('sha-1');
    ship(
      [
        { sha: 'c1', subject: 'fix: one (#240)', prs: [240] },
        { sha: 'c2', subject: 'fix: two (#241)', prs: [241] },
      ],
      { 240: { body: 'Fixes #237' }, 241: { body: 'Fixes #238' } },
    );
    const real = inbox.appendExternalMessage.bind(inbox);
    let calls = 0;
    const append = jest
      .spyOn(inbox, 'appendExternalMessage')
      .mockImplementation(async (...args) => {
        calls += 1;
        if (calls === 2) throw new Error('connection lost');
        return real(...args);
      });

    await expect(deployAs('sha-2')).rejects.toThrow('connection lost');
    expect(await announced()).toEqual(['sha-1']);
    expect(await noticesOn(237)).toHaveLength(1);
    expect(await noticesOn(238)).toHaveLength(0);

    append.mockRestore();
    await expect(deployAs('sha-2')).resolves.toMatchObject({
      status: 'announced',
    });

    expect(await noticesOn(237)).toHaveLength(1);
    expect(await noticesOn(238)).toHaveLength(1);
    expect(await announced()).toEqual(['sha-1', 'sha-2']);
  });

  it('skips an issue nobody reported through the app and still records the deploy', async () => {
    await deployAs('sha-1');
    ship([{ sha: 'c1', subject: 'fix: thing (#240)', prs: [240] }], {
      240: { body: 'Fixes #4040' },
    });

    await expect(deployAs('sha-2')).resolves.toEqual({
      status: 'announced',
      planned: 1,
      delivered: 0,
    });

    expect(await db.inboxMessage.count()).toBe(0);
    expect(await announced()).toEqual(['sha-1', 'sha-2']);
  });

  it('announces the pull request GitHub associates with a commit, not the number its subject ends with', async () => {
    await report(237);
    await report(238);
    await deployAs('sha-1');
    ship([{ sha: 'c1', subject: 'fix: rebased thing (#27)', prs: [90] }], {
      27: { body: 'Fixes #238' },
      90: { body: 'Fixes #237' },
    });

    await expect(deployAs('sha-2')).resolves.toEqual({
      status: 'announced',
      planned: 1,
      delivered: 1,
    });

    expect(github.getPullRequest.mock.calls).toEqual([[90]]);
    expect((await noticesOn(237)).map((m) => m.externalId)).toEqual([
      'deployed:237:90',
    ]);
    expect(await noticesOn(238)).toHaveLength(0);
  });

  it('announces nothing for a commit GitHub associates with no merged pull request', async () => {
    await report(237);
    await deployAs('sha-1');
    ship([{ sha: 'c1', subject: 'fix: direct push (#240)' }], {
      240: { body: 'Fixes #237' },
    });

    await expect(deployAs('sha-2')).resolves.toMatchObject({ planned: 0 });

    expect(github.getPullRequest).not.toHaveBeenCalled();
    expect(await noticesOn(237)).toHaveLength(0);
  });

  it('ignores a number that is not a pull request and a pull request that never merged', async () => {
    await report(237);
    await report(238);
    await deployAs('sha-1');
    ship(
      [
        { sha: 'c1', subject: 'mentions an issue (#237)' },
        { sha: 'c2', subject: 'closed unmerged (#241)', prs: [241] },
      ],
      { 241: { body: 'Fixes #238', merged: false } },
    );

    await expect(deployAs('sha-2')).resolves.toMatchObject({ planned: 0 });

    expect(await noticesOn(237)).toHaveLength(0);
    expect(await noticesOn(238)).toHaveLength(0);
  });

  it('compares against the most recent deploy it announced', async () => {
    await db.deployAnnouncement.create({
      data: { sha: 'sha-old', createdAt: new Date('2026-11-01T00:00:00Z') },
    });
    await db.deployAnnouncement.create({
      data: { sha: 'sha-new', createdAt: new Date('2026-11-20T00:00:00Z') },
    });
    ship([], {});

    await deployAs('sha-next');

    expect(github.compareCommits).toHaveBeenCalledWith('sha-new', 'sha-next');
  });

  it('warns when GitHub lists fewer commits than the deploy holds', async () => {
    await deployAs('sha-1');
    github.compareCommits.mockResolvedValue({
      commits: [{ sha: 'c1', subject: 'fix: thing (#240)' }],
      total: 400,
    });
    github.mergedPullNumbersForCommit.mockResolvedValue([]);

    await deployAs('sha-2');

    expect(logged.warn).toHaveBeenCalledWith(
      expect.stringContaining('1 of 400 commits'),
    );
  });

  it('takes the new deploy as its baseline when GitHub no longer knows the previous one', async () => {
    await report(237);
    await deployAs('sha-1');
    github.compareCommits.mockResolvedValue(null);

    await expect(deployAs('sha-2')).resolves.toEqual({ status: 'baseline' });

    expect(await announced()).toEqual(['sha-1', 'sha-2']);
    expect(await noticesOn(237)).toHaveLength(0);
    expect(logged.warn).toHaveBeenCalledWith(
      expect.stringMatching(/sha-1.*sha-2/),
    );

    ship([{ sha: 'c1', subject: 'fix: saves (#240)', prs: [240] }], {
      240: { body: 'Fixes #237' },
    });
    await expect(deployAs('sha-3')).resolves.toMatchObject({
      status: 'announced',
      delivered: 1,
    });
    expect(github.compareCommits).toHaveBeenLastCalledWith('sha-2', 'sha-3');
  });

  it('keeps the previous deploy as its baseline and tries again when GitHub fails for any other reason', async () => {
    await deployAs('sha-1');
    github.compareCommits.mockRejectedValue(new Error('GitHub is down'));

    await expect(deployAs('sha-2')).rejects.toThrow('GitHub is down');

    expect(await announced()).toEqual(['sha-1']);
  });

  it('does nothing and records nothing while GitHub is not connected or the deploy is unknown', async () => {
    github.enabled = false;
    await expect(deployAs('sha-1')).resolves.toEqual({ status: 'skipped' });

    github.enabled = true;
    env = {};
    await expect(deploy.announce()).resolves.toEqual({ status: 'skipped' });
    env = { DEPLOY_COMMIT_SHA: '  ', RAILWAY_GIT_COMMIT_SHA: '' };
    await expect(deploy.announce()).resolves.toEqual({ status: 'skipped' });

    expect(await announced()).toEqual([]);
  });

  it('takes the deploy from DEPLOY_COMMIT_SHA before the Railway one', async () => {
    env = {
      DEPLOY_COMMIT_SHA: 'sha-explicit',
      RAILWAY_GIT_COMMIT_SHA: 'sha-railway',
    };
    await deploy.announce();
    expect(await announced()).toEqual(['sha-explicit']);

    env = { DEPLOY_COMMIT_SHA: '', RAILWAY_GIT_COMMIT_SHA: 'sha-railway' };
    ship([], {});
    await deploy.announce();
    expect(await announced()).toEqual(['sha-explicit', 'sha-railway']);
  });

  describe('when the server starts', () => {
    it('returns at once and logs the failure when GitHub cannot be reached', async () => {
      await deployAs('sha-1');
      const failure = new Error('GitHub is down');
      github.compareCommits.mockRejectedValue(failure);
      env = { ...env, RAILWAY_GIT_COMMIT_SHA: 'sha-2' };
      const announce = jest.spyOn(deploy, 'announce');

      expect(deploy.onApplicationBootstrap()).toBeUndefined();
      await announce.mock.results[0].value.catch(() => undefined);

      expect(logged.error).toHaveBeenCalledWith(
        expect.stringContaining('GitHub is down'),
        expect.any(String),
      );
      expect(await announced()).toEqual(['sha-1']);
    });

    it('announces the deploy in the background', async () => {
      await report(237);
      await deployAs('sha-1');
      ship([{ sha: 'c1', subject: 'fix: thing (#240)', prs: [240] }], {
        240: { body: 'Fixes #237' },
      });
      env = { ...env, RAILWAY_GIT_COMMIT_SHA: 'sha-2' };
      const announce = jest.spyOn(deploy, 'announce');

      deploy.onApplicationBootstrap();
      await announce.mock.results[0].value;

      expect(await noticesOn(237)).toHaveLength(1);
    });

    it('stays out of the way in tests', async () => {
      env = { NODE_ENV: 'test', RAILWAY_GIT_COMMIT_SHA: 'sha-1' };
      const announce = jest.spyOn(deploy, 'announce');

      deploy.onApplicationBootstrap();

      expect(announce).not.toHaveBeenCalled();
    });
  });
});
