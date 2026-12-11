import { NotFoundException } from '@nestjs/common';
import { VisitsService } from '../visits.service';
import { PrismaService } from '../../../shared/database/prisma.service';

type Row = Record<string, unknown>;

function service(doctor: Row) {
  const visits: Row[] = [];
  const matches = (row: Row, where: Row) => Object.entries(where).every(([key, value]) => row[key] === value);
  const db = {
    patient: {
      findFirst: async ({ where }: { where: Row }) => (matches({ id: 'patient', branchId: 'branch' }, where) ? { id: 'patient' } : null),
      updateMany: async () => ({ count: 0 }),
    },
    user: { findFirst: async ({ where }: { where: Row }) => (matches(doctor, where) ? doctor : null) },
    visit: {
      findFirst: async () => null,
      create: async ({ data }: { data: Row }) => {
        visits.push(data);
        return { id: 'visit', ...data, plan: null, doctor: null };
      },
    },
    $queryRaw: async () => [{ id: 'patient' }],
    $transaction: async (run: (tx: unknown) => unknown) => run(db),
  };
  return { visits, service: new VisitsService(db as unknown as PrismaService) };
}

const dto = { patientId: 'patient', doctorId: 'doctor', complaints: [] } as never;
const doctor = { id: 'doctor', branchId: 'branch', role: 'DOCTOR' };

describe('visit doctor assignment', () => {
  it('refuses to create a visit for a deactivated doctor and stores nothing', async () => {
    const { service: visits, visits: stored } = service({ ...doctor, isActive: false });
    await expect(visits.create(dto, 'branch')).rejects.toBeInstanceOf(NotFoundException);
    expect(stored).toHaveLength(0);
  });

  it('creates a visit for an active doctor in the branch', async () => {
    const { service: visits, visits: stored } = service({ ...doctor, isActive: true });
    await expect(visits.create(dto, 'branch')).resolves.toMatchObject({ id: 'visit' });
    expect(stored).toHaveLength(1);
  });

  it('refuses a doctor from another branch', async () => {
    const { service: visits, visits: stored } = service({ ...doctor, branchId: 'other', isActive: true });
    await expect(visits.create(dto, 'branch')).rejects.toBeInstanceOf(NotFoundException);
    expect(stored).toHaveLength(0);
  });
});
