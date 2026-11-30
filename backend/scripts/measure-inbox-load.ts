import { PrismaClient, UserRole } from '@prisma/client';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { decodeCursor } from '../src/modules/inbox/inbox.cursor';
import { InboxService } from '../src/modules/inbox/inbox.service';

const rawUrl =
  process.env.INBOX_TEST_DATABASE_URL ??
  'postgresql://postgres:postgres@127.0.0.1:5432/clinic_stack';
const base = new URL(rawUrl);
if (!['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)) {
  throw new Error('The inbox load measurement requires local PostgreSQL');
}

const THREADS = Number(process.env.THREADS ?? 150);
const PER_THREAD = Number(process.env.PER_THREAD ?? 200);
const BIG = Number(process.env.BIG ?? 5000);
const RUNS = 5;
const LOGGED_DATE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)? UTC$/;

type Plan = {
  'Node Type': string;
  'Relation Name'?: string;
  'Actual Rows': number;
  'Actual Loops': number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  Plans?: Plan[];
};

const scanned = (plan: Plan): number =>
  (plan['Relation Name'] === 'inbox_messages'
    ? (plan['Actual Rows'] +
        (plan['Rows Removed by Filter'] ?? 0) +
        (plan['Rows Removed by Index Recheck'] ?? 0)) *
      plan['Actual Loops']
    : 0) + (plan.Plans ?? []).reduce((sum, child) => sum + scanned(child), 0);

async function main() {
  const schema = `inbox_load_${randomUUID().replaceAll('-', '')}`;
  const adminUrl = new URL(base);
  adminUrl.searchParams.set('schema', 'public');
  const admin = new PrismaClient({ datasourceUrl: adminUrl.toString() });
  await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  const url = new URL(base);
  url.searchParams.set('schema', schema);
  const db = new PrismaClient({
    datasourceUrl: url.toString(),
    log: [{ emit: 'event', level: 'query' }],
  });
  try {
    execFileSync(
      process.execPath,
      [
        require.resolve('prisma/build/index.js'),
        'db',
        'push',
        '--skip-generate',
        '--schema',
        path.resolve(__dirname, '../prisma/schema.prisma'),
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, stdio: 'pipe' },
    );
    const branchId = (
      await db.branch.create({ data: { name: 'SYNTHETIC load', address: 'x' } })
    ).id;
    const mk = (role: UserRole) =>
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
    const me = await mk(UserRole.DOCTOR);
    const other = await mk(UserRole.OWNER);
    const t0 = Date.parse('2026-01-01T00:00:00Z');
    const body = `repeat('Synthetic message body. ', 4)`;
    for (let t = 0; t < THREADS; t++) {
      const id = randomUUID();
      const last = new Date(t0 + (t * PER_THREAD + PER_THREAD) * 1000);
      await db.$executeRawUnsafe(
        `INSERT INTO inbox_threads (id, "branchId", subject, "createdById", "createdAt", "lastMessageAt") VALUES ($1,$2,$3,$4,$5,$6)`,
        id,
        branchId,
        `T${t}`,
        other.id,
        new Date(t0),
        last,
      );
      await db.$executeRawUnsafe(
        `INSERT INTO inbox_participants ("threadId","userId","lastReadAt") VALUES ($1,$2,$3),($1,$4,NULL)`,
        id,
        other.id,
        last,
        me.id,
      );
      await db.$executeRawUnsafe(
        `INSERT INTO inbox_messages (id, "threadId", "senderId", body, "createdAt")
         SELECT gen_random_uuid()::text, $1, $2, ${body}, $3::timestamp + (g * interval '1 second')
         FROM generate_series(1, $4) g`,
        id,
        other.id,
        new Date(t0 + t * PER_THREAD * 1000),
        PER_THREAD,
      );
    }
    const bigId = (
      await db.$queryRawUnsafe<{ id: string }[]>(
        `SELECT id FROM inbox_threads ORDER BY "lastMessageAt" DESC LIMIT 1`,
      )
    )[0].id;
    await db.$executeRawUnsafe(
      `INSERT INTO inbox_messages (id, "threadId", "senderId", body, "createdAt")
       SELECT gen_random_uuid()::text, $1, $2, ${body}, now() - (g * interval '1 second')
       FROM generate_series(1, $3) g`,
      bigId,
      other.id,
      BIG,
    );
    await db.$executeRawUnsafe('ANALYZE');
    const totalMessages = (
      await db.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int n FROM inbox_messages`,
      )
    )[0].n;

    let capture = true;
    let logged: { query: string; params: string }[] = [];
    db.$on('query' as never, (e: { query: string; params: string }) => {
      if (capture) logged.push({ query: e.query, params: e.params });
    });
    const service = new InboxService(db as never, { enabled: false } as never);
    const actor = { id: me.id, branchId, role: UserRole.DOCTOR };

    const messageRows = async (queries: typeof logged) => {
      capture = false;
      const rows: { rowsReturned: number; rowsScanned: number }[] = [];
      for (const { query, params } of queries) {
        if (!/^\s*SELECT/i.test(query) || !query.includes('inbox_messages'))
          continue;
        const values = (JSON.parse(params) as unknown[]).map((value) =>
          typeof value === 'string' && LOGGED_DATE.test(value)
            ? new Date(value)
            : value,
        );
        const [{ 'QUERY PLAN': explain }] = await db.$queryRawUnsafe<
          { 'QUERY PLAN': { Plan: Plan }[] }[]
        >(`EXPLAIN (ANALYZE, FORMAT JSON) ${query}`, ...values);
        rows.push({
          rowsReturned: explain[0].Plan['Actual Rows'],
          rowsScanned: scanned(explain[0].Plan),
        });
      }
      capture = true;
      return rows;
    };

    const measure = async (fn: () => Promise<unknown>) => {
      await fn();
      const runs: { ms: number; bytes: number; queries: typeof logged }[] = [];
      for (let i = 0; i < RUNS; i++) {
        logged = [];
        const started = performance.now();
        const result = await fn();
        runs.push({
          ms: performance.now() - started,
          bytes: Buffer.byteLength(JSON.stringify(result)),
          queries: logged,
        });
      }
      const ms = runs.map((run) => run.ms).sort((a, b) => a - b);
      const rows = await messageRows(runs[0].queries);
      return {
        medianMs: +ms[Math.floor(RUNS / 2)].toFixed(1),
        rangeMs: [+ms[0].toFixed(1), +ms[RUNS - 1].toFixed(1)],
        responseBytes: runs[0].bytes,
        queryCount: runs[0].queries.length,
        messageQueries: rows,
      };
    };

    const report: Record<string, unknown> = {
      threads: THREADS,
      totalMessages,
      bigThreadMessages: BIG + PER_THREAD,
      runsPerCase: RUNS,
    };
    report.listFirstPage = await measure(() => service.listThreads(actor));
    let cursor: string | null = null;
    for (let page = 1; page < 5; page++) {
      const { nextCursor } = await service.listThreads(actor, {
        cursor: cursor ? decodeCursor(cursor) : undefined,
      });
      cursor = nextCursor;
    }
    report.listPage5 = await measure(() =>
      service.listThreads(actor, { cursor: decodeCursor(cursor) }),
    );
    const opened = await service.getThread(bigId, actor);
    report.openBigThread = await measure(() => service.getThread(bigId, actor));
    report.loadOlderPage = await measure(() =>
      service.olderMessages(bigId, decodeCursor(opened.olderCursor), actor),
    );
    report.idleAfterPoll = await measure(() =>
      service.newerMessages(bigId, decodeCursor(opened.newerCursor), actor),
    );
    report.unreadCount = await measure(() => service.getUnreadCount(actor));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await db.$disconnect();
    await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
