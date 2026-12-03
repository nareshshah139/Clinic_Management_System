import { PrismaClient } from '@prisma/client';
import { PharmacyPrescriptionQueueService } from '../pharmacy-prescription-queue.service';
import { QueryPrescriptionQueueDto } from '../dto/pharmacy-prescription-queue.dto';
import { localDatabase } from '../../../shared/testing/local-database';

const databaseTests = process.env.QUEUE_COVERAGE_TEST_DATABASE_URL ? describe : describe.skip;

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 60 * 60 * 1000);

databaseTests("A patient's billable prescriptions with PostgreSQL", () => {
  let fixture: Awaited<ReturnType<typeof localDatabase>>;
  let db: PrismaClient;
  let queue: PharmacyPrescriptionQueueService;

  beforeAll(async () => {
    fixture = await localDatabase(process.env.QUEUE_COVERAGE_TEST_DATABASE_URL!);
    db = fixture.prisma;
    await db.$executeRawUnsafe(`ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ACTIVE'`);
    await db.$executeRawUnsafe(`ALTER TABLE visits ADD COLUMN IF NOT EXISTS "deletedAt" timestamp(3)`);
    await db.$executeRawUnsafe(`ALTER TABLE prescriptions ADD COLUMN IF NOT EXISTS "validUntil" timestamp(3)`);
    queue = new PharmacyPrescriptionQueueService(db as any, {} as any);
  }, 60000);
  afterAll(async () => {
    await fixture?.cleanup();
  });

  it('lists the newest billable prescription first, with a true total, behind newer dispensed and lapsed ones', async () => {
    const branchId = (await db.branch.create({ data: { name: 'Billable lookup', address: 'test' } })).id;
    const doctorId = (await db.user.create({
      data: { branchId, firstName: 'Test', lastName: 'Doctor', email: `${branchId}@example.invalid`, password: 'no-login', role: 'DOCTOR' },
    })).id;
    const patient = async (name: string) =>
      (await db.patient.create({ data: { branchId, name, phone: '0000000000', gender: 'FEMALE' } })).id;
    const asha = await patient('Asha');
    const bina = await patient('Bina');
    let invoiceCount = 0;
    const prescribe = async (id: string, patientId: string, createdAt: Date, state: { invoice?: string; lapsed?: boolean } = {}) => {
      const visit = await db.visit.create({ data: { patientId, doctorId, complaints: '[]' } });
      await db.prescription.create({ data: { id, visitId: visit.id, createdAt, items: JSON.stringify([{ drugName: 'Paracetamol' }]) } });
      if (state.lapsed) await db.$executeRaw`UPDATE prescriptions SET "validUntil" = ${hoursAgo(1)} WHERE id = ${id}`;
      if (state.invoice) {
        await db.pharmacyInvoice.create({
          data: {
            branchId, prescriptionId: id, patientId, doctorId, invoiceNumber: `INV-${++invoiceCount}`, status: state.invoice as any,
            subtotal: 10, totalAmount: 10, balanceAmount: 10, paymentMethod: 'CASH', billingName: 'Test patient', billingPhone: '0000000000',
          },
        });
      }
    };
    await prescribe('asha-old', asha, hoursAgo(120));
    await prescribe('asha-billable', asha, hoursAgo(5));
    await prescribe('asha-dispensed', asha, hoursAgo(3), { invoice: 'COMPLETED' });
    await prescribe('asha-lapsed', asha, hoursAgo(2), { lapsed: true });
    await prescribe('bina-billable', bina, hoursAgo(1));
    const ask = (query: Partial<QueryPrescriptionQueueDto>) => queue.findAll({ page: 1, limit: 1, ...query } as QueryPrescriptionQueueDto, branchId);

    const everything = await ask({ patientId: asha });
    const billable = await ask({ patientId: asha, billable: true } as Partial<QueryPrescriptionQueueDto>);
    const olderBillable = await ask({ patientId: asha, billable: true, page: 2 } as Partial<QueryPrescriptionQueueDto>);

    expect(everything.data.map(entry => entry.prescriptionId)).toEqual(['asha-lapsed']);
    expect(everything.pagination.total).toBe(4);
    expect(billable.data.map(entry => entry.prescriptionId)).toEqual(['asha-billable']);
    expect(billable.pagination.total).toBe(2);
    expect(olderBillable.data.map(entry => entry.prescriptionId)).toEqual(['asha-old']);
    expect(billable.counts).toEqual(everything.counts);
    expect(billable.counts.dispensed).toBe(1);
  });
});
