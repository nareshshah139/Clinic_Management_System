import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ROLE_PERMISSIONS } from '../../shared/access/role-permissions';
import { localDatabase } from '../../shared/testing/local-database';

const databaseUrl = process.env.FORMAL_REPLAY_TEST_DATABASE_URL;
const databaseTests = databaseUrl ? describe : describe.skip;
const runFile = promisify(execFile);

databaseTests('RBAC seeding', () => {
  let fixture: Awaited<ReturnType<typeof localDatabase>>;
  let url: URL;

  beforeAll(async () => {
    fixture = await localDatabase(databaseUrl!);
    url = new URL(databaseUrl!);
    url.searchParams.set('schema', fixture.schema);
  }, 120_000);

  afterAll(() => fixture?.cleanup());

  function seed() {
    return runFile(
      process.execPath,
      [
        require.resolve('ts-node/dist/bin.js'),
        '--transpile-only',
        resolve('scripts/seed_rbac.ts'),
      ],
      { env: { ...process.env, DATABASE_URL: url.toString() }, timeout: 25_000 },
    );
  }

  it('stores exactly one row per permission name when two seeders overlap', async () => {
    let seeders: Promise<PromiseSettledResult<Awaited<ReturnType<typeof seed>>>[]> | undefined;
    try {
      await fixture.prisma.$transaction(async (tx) => {
        // Let both seeders read but hold their writes until both reach INSERT.
        await tx.$executeRaw`LOCK TABLE "permissions" IN SHARE MODE`;
        seeders = Promise.allSettled([seed(), seed()]);
        const deadline = Date.now() + 15_000;
        while (true) {
          const [{ waiting }] = await tx.$queryRaw<{ waiting: number }[]>`
            SELECT COUNT(*)::int AS waiting FROM pg_locks
            WHERE relation = 'permissions'::regclass
              AND mode = 'RowExclusiveLock' AND NOT granted
          `;
          if (waiting === 2) break;
          if (Date.now() >= deadline) throw new Error('Both seeders did not reach the permission insert');
          await delay(20);
        }
      }, { timeout: 20_000 });
    } finally {
      for (const result of (await seeders) ?? []) {
        if (result.status === 'rejected') throw result.reason;
      }
    }

    const permissions = await fixture.prisma.permission.groupBy({
      by: ['name'],
      _count: true,
    });
    expect(permissions.filter(({ _count }) => _count !== 1)).toEqual([]);
    const expectedNames = new Set(Object.values(ROLE_PERMISSIONS).flat());
    expectedNames.delete('*');
    expect(new Set(permissions.map(({ name }) => name))).toEqual(expectedNames);
  }, 30_000);
});
