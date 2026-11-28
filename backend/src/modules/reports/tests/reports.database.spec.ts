import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { resolve } from 'path';
import { ReportsService } from '../reports.service';

const databaseTests = process.env.REPORTS_TEST_DATABASE_URL ? describe : describe.skip;
databaseTests('Reports over live billing tables on PostgreSQL', () => {
  const schema = `reports_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  let reports: ReportsService;
  let created = false;
  const range = { startDate: new Date(Date.now() - 86_400_000).toISOString(), endDate: new Date(Date.now() + 86_400_000).toISOString() };

  beforeAll(async () => {
    const url = new URL(process.env.REPORTS_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Tests require local PostgreSQL');
    url.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasourceUrl: url.toString() });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    url.searchParams.set('schema', schema);
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate', '--schema', resolve('prisma/schema.prisma')],
      { stdio: 'pipe', env: { ...process.env, DATABASE_URL: url.toString() } });
    db = new PrismaClient({ datasourceUrl: url.toString() });
    reports = new ReportsService(db as any);

    for (const id of ['A', 'B']) await db.branch.create({ data: { id, name: `Branch ${id}`, address: 'Synthetic' } });
    for (const id of ['d1', 'd2']) {
      await db.user.create({ data: { id, firstName: 'Dr', lastName: id, email: `${id}@example.test`, password: 'x', role: 'DOCTOR', branchId: 'A' } });
    }
    await db.patient.create({ data: { id: 'p', name: 'Synthetic P', gender: 'F', phone: '9000000001', branchId: 'A' } });
    await db.patient.create({ data: { id: 'q', name: 'Synthetic Q', gender: 'M', phone: '9000000002', branchId: 'B' } });
    for (const [id, gender, age, phone] of [
      ['r', 'F', 25, '9000000003'],
      ['s', 'M', 64, '9000000004'],
    ] as const) {
      await db.patient.create({
        data: { id, name: id, gender, age, phone, branchId: 'A' },
      });
    }
    await db.service.create({ data: { id: 'consult', name: 'Consultation', type: 'Consult', priceMrp: 1000, priceNet: 1000, branchId: 'A' } });
    await db.service.create({ data: { id: 'laser', name: 'Laser', type: 'Procedure', priceMrp: 1000, priceNet: 1000, branchId: 'A' } });
    await db.visit.create({ data: { id: 'v1', patientId: 'p', doctorId: 'd1', complaints: '[]' } });
    await db.visit.create({ data: { id: 'v2', patientId: 'p', doctorId: 'd2', complaints: '[]' } });

    const line = (serviceId: string, total: number, gstRate: number) => ({ serviceId, name: serviceId, qty: 1, unitPrice: total, total, gstRate });
    // I1: 1000 consult at 18% GST plus 1000 laser exempt, total 2180. Half paid, then 109 refunded.
    await db.newInvoice.create({ data: { id: 'i1', invoiceNo: 'R-1', patientId: 'p', visitId: 'v1', branchId: 'A', total: 2180, balance: 1199, received: 981,
      items: { create: [line('consult', 1000, 18), line('laser', 1000, 0)] } } });
    // I2: 500 consult, exempt, paid in full by UPI, plus a pending card payment.
    await db.newInvoice.create({ data: { id: 'i2', invoiceNo: 'R-2', patientId: 'p', visitId: 'v2', branchId: 'A', total: 500, balance: 0, received: 500,
      items: { create: [line('consult', 500, 0)] } } });
    // I3 belongs to another branch and must never show up.
    await db.newInvoice.create({ data: { id: 'i3', invoiceNo: 'R-3', patientId: 'q', branchId: 'B', total: 999, balance: 0, received: 999,
      items: { create: [line('consult', 999, 0)] } } });
    await db.newPayment.createMany({ data: [
      { invoiceId: 'i1', amount: 1090, mode: 'CASH', reconStatus: 'COMPLETED' },
      { invoiceId: 'i1', amount: -109, mode: 'CASH', reconStatus: 'COMPLETED', reference: 'REFUND: overcharge' },
      { invoiceId: 'i2', amount: 500, mode: 'UPI', reconStatus: 'COMPLETED' },
      { invoiceId: 'i2', amount: 100, mode: 'CARD', reconStatus: 'PENDING' },
      { invoiceId: 'i3', amount: 999, mode: 'CASH', reconStatus: 'COMPLETED' },
    ] });
  }, 120000);

  afterAll(async () => {
    await db?.$disconnect();
    if (created) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  it('reports collected revenue, GST share, and per-doctor revenue for the branch', async () => {
    const report = await reports.generateRevenueReport({ ...range, includePaymentBreakdown: true } as any, 'A');

    expect(report.totalRevenue).toBe(1481);
    expect(report.totalInvoices).toBe(2);
    // GST is counted on what was collected: 981 of 2180 on I1 carries 981 * 180 / 2180 = 81.
    expect(report.totalGst).toBeCloseTo(81);
    expect(report.netRevenue).toBeCloseTo(1400);
    expect(Object.fromEntries(report.paymentBreakdown.map((b) => [b.mode, b.amount]))).toEqual({ CASH: 981, UPI: 500 });
    expect(Object.fromEntries(report.doctorBreakdown.map((d) => [d.doctorId, d.revenue]))).toEqual({ d1: 981, d2: 500 });
  });

  it('filters revenue by doctor, payment mode, and service type', async () => {
    expect((await reports.generateRevenueReport({ ...range, doctorId: 'd2' } as any, 'A')).totalRevenue).toBe(500);
    expect((await reports.generateRevenueReport({ ...range, paymentMode: 'UPI' } as any, 'A')).totalRevenue).toBe(500);
    expect((await reports.generateRevenueReport({ ...range, serviceType: 'Procedure' } as any, 'A')).totalRevenue).toBe(981);
  });

  it('reports payments, reconciliation, and refunds for the branch', async () => {
    const report = await reports.generatePaymentReport({ ...range, includeReconciliation: true, includeRefunds: true } as any, 'A');

    expect(report.totalPayments).toBe(4);
    expect(report.successfulPayments).toBe(3);
    expect(report.pendingPayments).toBe(1);
    expect(report.refundSummary.totalRefunds).toBe(1);
    expect(report.refundSummary.totalRefundAmount).toBe(109);
    expect(report.refundSummary.refundReasons).toEqual([expect.objectContaining({ reason: 'overcharge', count: 1, amount: 109 })]);
  });

  it('gives each payment mode its own success rate', async () => {
    const report = await reports.generatePaymentReport(range as any, 'A');

    expect(
      Object.fromEntries(
        report.paymentModeBreakdown.map((m) => [m.mode, m.successRate]),
      ),
    ).toEqual({ CASH: 100, UPI: 100, CARD: 0 });
  });

  it('attributes collected revenue to each doctor in the doctor report', async () => {
    const report = await reports.generateDoctorReport({ ...range, includePerformanceMetrics: true } as any, 'A');
    expect(Object.fromEntries(report.doctorMetrics.map((m) => [m.doctorId, m.totalRevenue]))).toEqual({ d1: 981, d2: 500 });
  });

  it('totals each top patient’s collected revenue in the patient report', async () => {
    const report = await reports.generatePatientReport(range as any, 'A');
    expect(report.topVisitingPatients).toEqual([expect.objectContaining({ patientId: 'p', totalRevenue: 1481 })]);
  });

  it('does not list a patient whose only visit was deleted among the top visiting patients', async () => {
    await db.patient.create({ data: { id: 'z', name: 'Synthetic Z', gender: 'F', phone: '9000000009', branchId: 'A', createdAt: new Date('2020-01-01') } });
    await db.visit.create({ data: { id: 'vz', patientId: 'z', doctorId: 'd1', complaints: '[]', deletedAt: new Date() } });
    try {
      const report = await reports.generatePatientReport(range as any, 'A');
      expect(report.topVisitingPatients.map((p) => p.patientId)).toEqual(['p']);
    } finally {
      await db.visit.delete({ where: { id: 'vz' } });
      await db.patient.delete({ where: { id: 'z' } });
    }
  });

  it('counts a returning patient who visits even when a new registration only has a deleted visit', async () => {
    await db.patient.create({ data: { id: 'e', name: 'Synthetic E', gender: 'F', phone: '9000000010', branchId: 'A', createdAt: new Date('2020-01-01') } });
    await db.patient.create({ data: { id: 'n', name: 'Synthetic N', gender: 'F', phone: '9000000011', branchId: 'A' } });
    await db.visit.create({ data: { id: 've', patientId: 'e', doctorId: 'd1', complaints: '[]' } });
    await db.visit.create({ data: { id: 'vn', patientId: 'n', doctorId: 'd1', complaints: '[]', deletedAt: new Date() } });
    try {
      const report = await reports.generatePatientReport(range as any, 'A');
      expect(report.returningPatients).toBe(1);
    } finally {
      await db.visit.deleteMany({ where: { id: { in: ['ve', 'vn'] } } });
      await db.patient.deleteMany({ where: { id: { in: ['e', 'n'] } } });
    }
  });

  it('averages the recorded ages of the branch patients, skipping patients with no age', async () => {
    const report = await reports.generatePatientReport(range as any, 'A');

    expect(report.averageAge).toBe(44.5);
  });

  it('has no average age when no patient has one', async () => {
    const report = await reports.generatePatientReport(
      { ...range, gender: 'X' } as any,
      'A',
    );

    expect(report.averageAge).toBeNull();
  });
});
