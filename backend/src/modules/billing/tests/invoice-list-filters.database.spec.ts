import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { resolve } from 'path';
import { BillingService } from '../billing.service';
import { InvoiceNumbersService } from '../../../shared/numbering/invoice-numbers.service';

const databaseTests = process.env.BILLING_TEST_DATABASE_URL ? describe : describe.skip;

/** Every filter QueryInvoicesDto declares narrows GET /billing/invoices. */
databaseTests('Invoice list filters on PostgreSQL', () => {
  const schema = `invoice_list_filters_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  let billing: BillingService;
  let created = false;

  beforeAll(async () => {
    const url = new URL(process.env.BILLING_TEST_DATABASE_URL!);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw new Error('Tests require local PostgreSQL');
    url.searchParams.set('schema', 'public');
    admin = new PrismaClient({ datasourceUrl: url.toString() });
    await admin.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
    created = true;
    url.searchParams.set('schema', schema);
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'db', 'push', '--skip-generate', '--schema', resolve('prisma/schema.prisma')],
      { stdio: 'pipe', env: { ...process.env, DATABASE_URL: url.toString() } });
    db = new PrismaClient({ datasourceUrl: url.toString() });
    await db.branch.create({ data: { id: 'branch', name: 'branch', address: 'Synthetic' } });
    await db.user.create({ data: { id: 'doc', firstName: 'Doc', lastName: 'Branch', email: 'doc@example.test', password: 'x', role: 'DOCTOR', branchId: 'branch' } });
    await db.patient.create({ data: { id: 'patient', name: 'Meera Shah', gender: 'F', phone: '9000000000', branchId: 'branch' } });
    for (const id of ['first-visit', 'second-visit']) {
      await db.appointment.create({ data: { id, branchId: 'branch', patientId: 'patient', doctorId: 'doc', date: new Date('2099-03-01'), slot: '10:00-10:15' } });
    }
    await db.service.create({ data: { id: 'peel', name: 'Chemical Peel', type: 'Procedure', priceMrp: 2500, priceNet: 2500, branchId: 'branch' } });
    await db.service.create({ data: { id: 'consult', name: 'Consultation', type: 'Consult', priceMrp: 500, priceNet: 500, branchId: 'branch' } });
    await db.visit.create({ data: { id: 'visit', patientId: 'patient', doctorId: 'doc', appointmentId: 'first-visit', complaints: '[]' } });
    const invoice = (id: string, link: { appointmentId: string } | { visitId: string }, serviceId: string, createdAt: string, dueDate: string) =>
      db.newInvoice.create({
        data: {
          id, invoiceNo: id, patientId: 'patient', branchId: 'branch', ...link, total: 500, balance: 500,
          createdAt: new Date(createdAt), dueDate: new Date(dueDate),
          items: { create: { serviceId, name: serviceId, unitPrice: 500, total: 500 } },
        },
      });
    await invoice('peel-bill', { appointmentId: 'first-visit' }, 'peel', '2099-03-01T10:00:00+05:30', '2099-04-10T00:00:00+05:30');
    await invoice('consult-bill', { appointmentId: 'second-visit' }, 'consult', '2099-03-05T10:00:00+05:30', '2099-04-20T00:00:00+05:30');
    await invoice('visit-bill', { visitId: 'visit' }, 'consult', '2099-03-10T10:00:00+05:30', '2099-05-01T00:00:00+05:30');
    billing = new BillingService(db as any, new InvoiceNumbersService(db as any));
  }, 120000);

  afterAll(async () => {
    await db?.$disconnect();
    if (created) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  const listed = async (query: Record<string, string>) => {
    const { invoices, pagination } = await billing.findAllInvoices(query as any, 'branch');
    return { ids: invoices.map((invoice) => invoice.id), total: pagination.total };
  };

  it('lists every invoice without filters', async () => {
    expect(await listed({})).toEqual({ ids: ['visit-bill', 'consult-bill', 'peel-bill'], total: 3 });
  });

  it('lists only the invoices of the requested appointment, including those linked through its visit', async () => {
    expect(await listed({ appointmentId: 'first-visit' })).toEqual({ ids: ['visit-bill', 'peel-bill'], total: 2 });
    expect(await listed({ appointmentId: 'second-visit' })).toEqual({ ids: ['consult-bill'], total: 1 });
  });

  it('lists only invoices raised within the clinic-day date range', async () => {
    expect(await listed({ startDate: '2099-03-01', endDate: '2099-03-01' })).toEqual({ ids: ['peel-bill'], total: 1 });
    expect(await listed({ startDate: '2099-03-02', endDate: '2099-03-05' })).toEqual({ ids: ['consult-bill'], total: 1 });
  });

  it('lists only invoices due on the requested clinic day, also when given a timestamp', async () => {
    expect(await listed({ dueDate: '2099-04-20' })).toEqual({ ids: ['consult-bill'], total: 1 });
    expect(await listed({ dueDate: '2099-04-20T15:00:00+05:30' })).toEqual({ ids: ['consult-bill'], total: 1 });
    expect(await listed({ dueDate: '2099-04-20T15:00:00+0530' })).toEqual({ ids: ['consult-bill'], total: 1 });
  });

  it('lists only invoices with an item of the requested service category', async () => {
    expect(await listed({ category: 'procedure' })).toEqual({ ids: ['peel-bill'], total: 1 });
  });

  it('refuses a date the clinic calendar cannot read', async () => {
    await expect(listed({ startDate: '20990301' })).rejects.toMatchObject({ status: 400 });
    await expect(listed({ dueDate: '20990420' })).rejects.toMatchObject({ status: 400 });
  });
});
