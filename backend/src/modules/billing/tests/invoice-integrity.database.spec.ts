import 'reflect-metadata';
import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'crypto';
import { execFileSync } from 'child_process';
import { resolve } from 'path';
import { BillingService } from '../billing.service';
import { ClinicBillRegisterService } from '../clinic-bill-register.service';
import { CreateInvoiceDto } from '../dto/invoice.dto';
import { InvoiceNumbersService } from '../../../shared/numbering/invoice-numbers.service';
import { diagnosticValidationPipe } from '../../../shared/logging/http-observability';

const databaseTests = process.env.BILLING_TEST_DATABASE_URL ? describe : describe.skip;

databaseTests('Invoice integrity on PostgreSQL', () => {
  const schema = `invoice_integrity_${randomUUID().replaceAll('-', '')}`;
  let admin: PrismaClient;
  let db: PrismaClient;
  let billing: BillingService;
  let register: ClinicBillRegisterService;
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
    url.searchParams.set('connection_limit', '5');
    db = new PrismaClient({ datasourceUrl: url.toString() });
    await db.branch.create({ data: { id: 'branch', name: 'Branch', address: 'Synthetic' } });
    await db.branch.create({ data: { id: 'other', name: 'Other', address: 'Synthetic' } });
    await db.patient.create({ data: { id: 'patient', name: 'Meera Shah', gender: 'F', phone: '9000000000', branchId: 'branch' } });
    await db.patient.create({ data: { id: 'stranger', name: 'Ravi Nair', gender: 'M', phone: '9000000001', branchId: 'other' } });
    billing = new BillingService(db as any, new InvoiceNumbersService(db as any));
    register = new ClinicBillRegisterService(db as any);
  }, 120000);

  afterAll(async () => {
    await db?.$disconnect();
    if (created) await admin.$executeRawUnsafe(`DROP SCHEMA "${schema}" CASCADE`);
    await admin?.$disconnect();
  });

  const bill = (extra: object = {}, line: object = {}) =>
    billing.createInvoice({ patientId: 'patient', items: [{ name: 'Consultation', quantity: 1, unitPrice: 500, discount: 0, ...line }], ...extra } as any, 'branch');

  it('shows a gateway payment that settles the bill as PAID in the register once it is confirmed', async () => {
    const invoice = await bill({}, { gstRate: 0 });
    const payment = await billing.processPayment({ invoiceId: invoice.id, amount: 500, method: 'UPI', gateway: 'razorpay' } as any, 'branch');
    expect((await register.receipt(invoice.id, 'branch')).bill).toMatchObject({ status: 'PENDING', paid: 0, due: 500 });
    await billing.confirmPayment(payment.id, 'branch');
    expect((await register.receipt(invoice.id, 'branch')).bill).toMatchObject({ status: 'PAID', paid: 500, due: 0 });
  });

  it('never lets an invoice line name a service: the request body drops serviceId before the service runs', async () => {
    const body = { patientId: 'patient', items: [{ name: 'Consultation', description: 'Consultation', quantity: 1, unitPrice: 500, serviceId: 'other-branch-service' }] };
    const parsed = await diagnosticValidationPipe().transform(body, { type: 'body', metatype: CreateInvoiceDto }) as CreateInvoiceDto;
    expect(parsed.items[0]).not.toHaveProperty('serviceId');
    expect(parsed.items[0].gstRate).toBe(18);
  });

  it('bills every line against a service of the caller branch even when a direct caller names another service', async () => {
    const invoice = await bill({}, { gstRate: 0, serviceId: 'other-branch-service' });
    const [line] = await db.newInvoiceItem.findMany({ where: { invoiceId: invoice.id }, include: { service: true } });
    expect(line.serviceId).not.toBe('other-branch-service');
    expect(line.service.branchId).toBe('branch');
  });

  it('refuses to edit a voided bill and leaves it as it was', async () => {
    const invoice = await bill({}, { gstRate: 0 });
    await billing.cancelInvoice(invoice.id, 'branch', 'Entered twice');
    await expect(billing.updateInvoice(invoice.id, { gstin: '27AAAAA0000A1Z5', mode: 'UPI' } as any, 'branch'))
      .rejects.toMatchObject({ status: 400, message: `Bill ${invoice.invoiceNo} is void, so it cannot be changed.` });
    expect(await db.newInvoice.findUniqueOrThrow({ where: { id: invoice.id } })).toMatchObject({ status: 'CANCELLED', gstin: null, mode: null });
  });

  it('stores the same tax on the lines as it charges in the total when the line gives no GST rate', async () => {
    const invoice = await bill({ discount: 10 });
    const lines = await db.newInvoiceItem.findMany({ where: { invoiceId: invoice.id } });
    const explained = lines.reduce((sum, line) => sum + line.total * (1 - 10 / 100) + (line.total * line.gstRate) / 100, 0);
    expect({ total: invoice.total, balance: invoice.balance, explained }).toEqual({ total: 450, balance: 450, explained: 450 });
  });

  it('lists no payments, and counts none, for a patient of another branch', async () => {
    const stranger = await db.newInvoice.create({
      data: { patientId: 'stranger', branchId: 'other', invoiceNo: 'OTHER-1', total: 300, received: 300, balance: 0,
        payments: { create: { amount: 300, mode: 'CASH', reconStatus: 'COMPLETED' } } },
    });
    const mine = await bill({}, { gstRate: 0 });
    await billing.processPayment({ invoiceId: mine.id, amount: 500, method: 'CASH' } as any, 'branch');

    const foreign = await billing.findAllPayments({ patientId: 'stranger' } as any, 'branch');
    expect({ ids: foreign.payments.map((p) => p.invoiceId), total: foreign.pagination.total }).toEqual({ ids: [], total: 0 });
    expect(await billing.getPaymentSummary({ patientId: 'stranger' } as any, 'branch')).toMatchObject({ paymentCount: 0, totalAmount: 0 });
    expect((await billing.findAllPayments({ patientId: 'stranger' } as any, 'other')).pagination.total).toBe(1);
    expect((await billing.findAllPayments({ patientId: 'patient', invoiceId: stranger.id } as any, 'branch')).pagination.total).toBe(0);
  });

  it('refuses a recurring billing cycle instead of dropping it, writing nothing', async () => {
    const before = await db.newInvoice.count();
    for (const cycle of [{ isRecurring: true, recurringFrequency: 'MONTHLY' }, { isRecurring: true }, { recurringFrequency: 'MONTHLY' }]) {
      await expect(bill(cycle)).rejects.toMatchObject({ status: 400, message: 'Recurring invoices are not supported, so a bill cannot be created with a billing cycle.' });
    }
    expect(await db.newInvoice.count()).toBe(before);
    await expect(bill({ isRecurring: false })).resolves.toMatchObject({ id: expect.any(String) });
  });

  it('records no completed sample payment that its invoice never received', async () => {
    const random = jest.spyOn(Math, 'random').mockReturnValue(0.3).mockReturnValueOnce(0.9);
    await db.$executeRawUnsafe(`CREATE FUNCTION "${schema}".refuse_second_credit() RETURNS trigger AS $$
      BEGIN
        IF NEW.received = 2950 AND EXISTS (SELECT 1 FROM "${schema}".new_invoices WHERE received = 2950 AND id <> NEW.id) THEN
          RAISE EXCEPTION 'invoice credit failed';
        END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await db.$executeRawUnsafe(`CREATE TRIGGER refuse_second_credit BEFORE UPDATE ON "${schema}".new_invoices FOR EACH ROW EXECUTE FUNCTION "${schema}".refuse_second_credit()`);
    try {
      await expect(billing.generateSampleInvoices({ maxPatients: 1, perPatient: 2 }, 'branch')).rejects.toThrow('invoice credit failed');
    } finally {
      random.mockRestore();
      await db.$executeRawUnsafe(`DROP TRIGGER refuse_second_credit ON "${schema}".new_invoices`);
    }
    const samples = await db.newPayment.findMany({ where: { reference: 'SAMPLE' }, include: { invoice: true }, orderBy: { id: 'asc' } });
    expect(samples.map((p) => [p.reconStatus, p.invoice.received, p.invoice.balance])).toEqual([['COMPLETED', 2950, 0]]);
  });
});
