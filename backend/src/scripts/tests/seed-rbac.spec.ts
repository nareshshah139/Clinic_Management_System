import { PrismaClient, UserRole } from '@prisma/client';
import { backfillUserPermissions } from '../../../scripts/seed_rbac';
import { ROLE_PERMISSIONS } from '../../shared/access/role-permissions';
import { localDatabase } from '../../shared/testing/local-database';

interface FakeUserRow {
  id: string;
  role: UserRole;
  permissions: string | null;
}

interface UpdateManyWhere {
  id?: string;
  role?: UserRole;
  permissions?: string | null;
  OR?: Array<{ permissions?: string | null }>;
}

function matchesWhere(row: FakeUserRow, where?: UpdateManyWhere): boolean {
  if (!where) return true;
  if (where.id !== undefined && row.id !== where.id) return false;
  if (where.role !== undefined && row.role !== where.role) return false;
  if ('permissions' in where && row.permissions !== where.permissions) {
    return false;
  }
  if (where.OR && where.OR.length > 0) {
    const anyMatch = where.OR.some(
      (clause) =>
        'permissions' in clause && row.permissions === clause.permissions,
    );
    if (!anyMatch) return false;
  }
  return true;
}

function createFakeClient(
  rows: FakeUserRow[],
  hooks: {
    onFindMany?: () => void;
    onBeforeUpdateMany?: (where?: UpdateManyWhere) => void;
  } = {},
): PrismaClient {
  return {
    user: {
      findMany: () => {
        const snapshot = rows.map((row) => ({ ...row }));
        hooks.onFindMany?.();
        return Promise.resolve(snapshot);
      },
      update: ({
        where,
        data,
      }: {
        where: { id: string };
        data: { permissions?: string | null };
      }) => {
        const target = rows.find((row) => row.id === where.id);
        if (!target) {
          return Promise.reject(new Error(`User not found: ${where.id}`));
        }
        if (data.permissions !== undefined) {
          target.permissions = data.permissions;
        }
        return Promise.resolve({ ...target });
      },
      updateMany: ({
        where,
        data,
      }: {
        where?: UpdateManyWhere;
        data: { permissions?: string | null };
      }) => {
        hooks.onBeforeUpdateMany?.(where);
        let count = 0;
        for (const row of rows) {
          if (matchesWhere(row, where)) {
            if (data.permissions !== undefined) {
              row.permissions = data.permissions;
            }
            count += 1;
          }
        }
        return Promise.resolve({ count });
      },
    },
  } as unknown as PrismaClient;
}

describe('seed_rbac backfillUserPermissions', () => {
  it('does not overwrite a custom permission saved after the backfill snapshot', async () => {
    const rows: FakeUserRow[] = [
      { id: 'lab-tech-1', role: UserRole.LAB_TECH, permissions: null },
    ];
    const customPermissions = JSON.stringify(['patients:read']);
    let concurrentWriteApplied = false;
    const applyConcurrentWrite = () => {
      if (!concurrentWriteApplied) {
        concurrentWriteApplied = true;
        rows[0].permissions = customPermissions;
      }
    };
    const client = createFakeClient(rows, {
      onFindMany: applyConcurrentWrite,
      onBeforeUpdateMany: (where) => {
        if (!where?.role || where.role === UserRole.LAB_TECH) {
          applyConcurrentWrite();
        }
      },
    });

    await backfillUserPermissions(client);

    expect(concurrentWriteApplied).toBe(true);
    expect(rows[0].permissions).toBe(customPermissions);
  });

  it('backfills null and empty permissions while preserving existing custom permissions', async () => {
    const rows: FakeUserRow[] = [
      { id: 'u-null', role: UserRole.DOCTOR, permissions: null },
      { id: 'u-empty', role: UserRole.NURSE, permissions: '' },
      {
        id: 'u-custom',
        role: UserRole.LAB_TECH,
        permissions: JSON.stringify(['patients:read']),
      },
      {
        id: 'u-explicit-empty-array',
        role: UserRole.DOCTOR,
        permissions: '[]',
      },
    ];
    const client = createFakeClient(rows);

    await backfillUserPermissions(client);

    expect(rows.find((r) => r.id === 'u-null')!.permissions).toBe(
      JSON.stringify(ROLE_PERMISSIONS.DOCTOR),
    );
    expect(rows.find((r) => r.id === 'u-empty')!.permissions).toBe(
      JSON.stringify(ROLE_PERMISSIONS.NURSE),
    );
    expect(rows.find((r) => r.id === 'u-custom')!.permissions).toBe(
      JSON.stringify(['patients:read']),
    );
    expect(
      rows.find((r) => r.id === 'u-explicit-empty-array')!.permissions,
    ).toBe('[]');
  });
});

const databaseTests = process.env.FORMAL_REPLAY_TEST_DATABASE_URL
  ? describe
  : describe.skip;

databaseTests('seed_rbac backfillUserPermissions on PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof localDatabase>>;
  let prisma: PrismaClient;
  let secondClient: PrismaClient;
  let branchId: string;

  beforeAll(async () => {
    fixture = await localDatabase(process.env.FORMAL_REPLAY_TEST_DATABASE_URL!);
    prisma = fixture.prisma;
    const url = new URL(process.env.FORMAL_REPLAY_TEST_DATABASE_URL!);
    url.searchParams.set('schema', fixture.schema);
    secondClient = new PrismaClient({ datasourceUrl: url.toString() });
    const branch = await prisma.branch.create({
      data: { name: 'RBAC Backfill', address: 'Synthetic' },
    });
    branchId = branch.id;
  }, 120_000);

  afterAll(async () => {
    await secondClient?.$disconnect();
    await fixture?.cleanup();
  });

  it('does not overwrite a custom permission saved concurrently during backfill', async () => {
    const labTech = await prisma.user.create({
      data: {
        firstName: 'Lab',
        lastName: 'Tech',
        email: 'lab-tech-race@example.test',
        password: 'synthetic-hash',
        role: UserRole.LAB_TECH,
        branchId,
        permissions: null,
      },
    });
    const doctor = await prisma.user.create({
      data: {
        firstName: 'Doc',
        lastName: 'Null',
        email: 'doctor-null@example.test',
        password: 'synthetic-hash',
        role: UserRole.DOCTOR,
        branchId,
        permissions: null,
      },
    });
    const nurse = await prisma.user.create({
      data: {
        firstName: 'Nurse',
        lastName: 'Empty',
        email: 'nurse-empty@example.test',
        password: 'synthetic-hash',
        role: UserRole.NURSE,
        branchId,
        permissions: '',
      },
    });

    const customPermissions = JSON.stringify(['patients:read']);
    let releaseTx!: () => void;
    let lockAcquired!: () => void;
    const txLocked = new Promise<void>((resolve) => {
      lockAcquired = resolve;
    });
    const txRelease = new Promise<void>((resolve) => {
      releaseTx = resolve;
    });

    // Connection 1 updates labTech.permissions inside an open transaction, holding the row lock.
    // Under READ COMMITTED, a concurrent snapshot sees permissions=null, then any write blocks
    // until this transaction commits.
    let txPid = 0;
    const concurrentUpdate = secondClient.$transaction(
      async (tx) => {
        const [{ pid }] = await tx.$queryRaw<{ pid: number }[]>`
          SELECT pg_backend_pid() AS pid
        `;
        txPid = pid;
        await tx.user.update({
          where: { id: labTech.id },
          data: { permissions: customPermissions },
        });
        lockAcquired();
        await txRelease;
      },
      { timeout: 15_000 },
    );

    await txLocked;

    // Start backfill on Connection 2 while Connection 1 still holds the uncommitted write lock.
    const backfillDone = backfillUserPermissions(prisma);

    // Wait until Connection 2 is blocked on Connection 1's row lock, then commit custom permissions.
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const blocked = await secondClient.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND state = 'active'
          AND ${txPid} = ANY(pg_blocking_pids(pid))
      `;
      if (Number(blocked[0]?.n ?? 0) > 0) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    releaseTx();

    await Promise.all([concurrentUpdate, backfillDone]);

    const updatedLabTech = await prisma.user.findUniqueOrThrow({
      where: { id: labTech.id },
    });
    const updatedDoctor = await prisma.user.findUniqueOrThrow({
      where: { id: doctor.id },
    });
    const updatedNurse = await prisma.user.findUniqueOrThrow({
      where: { id: nurse.id },
    });

    expect(updatedLabTech.permissions).toBe(customPermissions);
    expect(updatedDoctor.permissions).toBe(
      JSON.stringify(ROLE_PERMISSIONS.DOCTOR),
    );
    expect(updatedNurse.permissions).toBe(
      JSON.stringify(ROLE_PERMISSIONS.NURSE),
    );
  }, 60_000);
});
