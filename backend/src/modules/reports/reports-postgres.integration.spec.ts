import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { localDatabase } from '../../shared/testing/local-database';
import { ReportsService } from './reports.service';

const databaseTests = process.env.REPORT_TEST_DATABASE_URL
  ? describe
  : describe.skip;
databaseTests('Report aggregation on PostgreSQL', () => {
  let fixture: Awaited<ReturnType<typeof localDatabase>>;
  let db: PrismaClient;
  beforeAll(async () => {
    fixture = await localDatabase(process.env.REPORT_TEST_DATABASE_URL!);
    db = fixture.prisma;
  }, 60000);
  afterAll(async () => {
    await fixture?.cleanup();
  });

  it('aggregates branch payments without ambiguous SQL columns', async () => {
    const rollback = new Error('rollback synthetic fixtures');
    const suffix = randomUUID();
    try {
      await db.$transaction(
        async (tx) => {
          const branchA = await tx.branch.create({
            data: { name: `A-${suffix}`, address: 'Synthetic' },
          });
          const branchB = await tx.branch.create({
            data: { name: `B-${suffix}`, address: 'Synthetic' },
          });
          const patientA = await tx.patient.create({
            data: {
              branchId: branchA.id,
              name: 'Patient A',
              phone: '1111111',
              gender: 'OTHER',
            },
          });
          const patientB = await tx.patient.create({
            data: {
              branchId: branchB.id,
              name: 'Patient B',
              phone: '2222222',
              gender: 'OTHER',
            },
          });
          const doctor = await tx.user.create({
            data: {
              branchId: branchA.id,
              firstName: 'Synthetic',
              lastName: 'Doctor',
              email: `${suffix}@example.invalid`,
              password: 'none',
              role: 'DOCTOR',
            },
          });
          const visit = await tx.visit.create({
            data: {
              patientId: patientA.id,
              doctorId: doctor.id,
              complaints: '[]',
            },
          });
          const service = await tx.service.create({
            data: {
              branchId: branchA.id,
              name: 'Synthetic treatment',
              type: 'PROCEDURE',
              priceMrp: 100,
              priceNet: 100,
            },
          });
          const invoiceA = await tx.newInvoice.create({
            data: {
              patientId: patientA.id,
              branchId: branchA.id,
              visitId: visit.id,
              invoiceNo: `A-${suffix}`,
              total: 100,
              balance: 0,
              items: {
                create: {
                  serviceId: service.id,
                  name: 'Synthetic treatment',
                  qty: 1,
                  unitPrice: 100,
                  total: 100,
                },
              },
            },
          });
          const invoiceB = await tx.newInvoice.create({
            data: {
              patientId: patientB.id,
              branchId: branchB.id,
              invoiceNo: `B-${suffix}`,
              total: 900,
              balance: 0,
            },
          });
          const now = new Date();
          await tx.newPayment.createMany({
            data: [
              {
                invoiceId: invoiceA.id,
                amount: 30,
                mode: 'CASH',
                reconStatus: 'COMPLETED',
                createdAt: now,
              },
              {
                invoiceId: invoiceA.id,
                amount: 70,
                mode: 'CASH',
                reconStatus: 'COMPLETED',
                createdAt: now,
              },
              {
                invoiceId: invoiceB.id,
                amount: 900,
                mode: 'CASH',
                reconStatus: 'COMPLETED',
                createdAt: now,
              },
            ],
          });
          const newInvoice = await tx.newInvoice.create({
            data: {
              invoiceNo: `NEW-${suffix}`,
              patientId: patientA.id,
              branchId: branchA.id,
              total: 35,
              balance: 0,
            },
          });
          await tx.newPayment.create({
            data: {
              invoiceId: newInvoice.id,
              amount: 35,
              mode: 'CASH',
              reconStatus: 'COMPLETED',
              createdAt: now,
            },
          });
          await tx.newPayment.create({
            data: {
              invoiceId: newInvoice.id,
              amount: -15,
              mode: 'CASH',
              reconStatus: 'COMPLETED',
              reference: 'REFUND: Synthetic reason',
              createdAt: now,
            },
          });
          const foreignInvoice = await tx.newInvoice.create({
            data: {
              invoiceNo: `OTHER-${suffix}`,
              patientId: patientB.id,
              branchId: branchB.id,
              total: 900,
              balance: 0,
            },
          });
          await tx.newPayment.create({
            data: {
              invoiceId: foreignInvoice.id,
              amount: -900,
              mode: 'CASH',
              reconStatus: 'COMPLETED',
              reference: 'REFUND: Foreign',
              createdAt: now,
            },
          });
          const reports = new ReportsService(tx as any);

          const revenue = await reports.generateRevenueReport(
            { includePaymentBreakdown: true } as any,
            branchA.id,
          );
          expect(revenue.totalRevenue).toBe(120);
          expect(revenue.paymentBreakdown[0].transactionCount).toBe(4);
          const filtered = await reports.generateRevenueReport(
            { doctorId: doctor.id, serviceType: 'PROCEDURE' } as any,
            branchA.id,
          );
          expect(filtered.totalRevenue).toBe(100);
          const payments = await reports.generatePaymentReport(
            { includeRefunds: true } as any,
            branchA.id,
          );
          expect(payments.totalPayments).toBe(4);
          expect(payments.totalAmount).toBe(120);
          expect(payments.refundSummary).toMatchObject({
            totalRefunds: 1,
            totalRefundAmount: 15,
            averageRefundAmount: 15,
            refundReasons: [
              { reason: 'Synthetic reason', count: 1, amount: 15 },
            ],
          });
          const dashboard = await reports.generateDashboard(
            {} as any,
            branchA.id,
          );
          expect(dashboard.todayRevenue).toBe(120);
          expect(dashboard.revenueTrends[0].invoiceCount).toBe(4);
          await reports.generatePatientReport({} as any, branchA.id);
          await reports.generateDoctorReport(
            {
              includePerformanceMetrics: true,
              includeRevenueMetrics: true,
            } as any,
            branchA.id,
          );
          await reports.generateAppointmentReport(
            {
              includePeakHours: true,
              includeRoomUtilization: true,
              includeWaitTimes: true,
              includeCancellationReasons: true,
            } as any,
            branchA.id,
          );
          await reports.generateInventoryReport(
            {
              includeLowStock: true,
              includeExpired: true,
              includeTransactionHistory: true,
            } as any,
            branchA.id,
          );
          throw rollback;
        },
        { timeout: 30000 },
      );
    } catch (error) {
      if (error !== rollback) throw error;
    }
  });
});
