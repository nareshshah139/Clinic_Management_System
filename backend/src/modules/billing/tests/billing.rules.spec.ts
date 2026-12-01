import { BadRequestException, NotFoundException } from '@nestjs/common';
import { BillingService } from '../billing.service';
import { paise } from '../clinic-bill-register';
import { InvoiceStatus } from '../dto/invoice.dto';

type Invoice = {
  id: string;
  invoiceNo: string;
  branchId: string;
  patientId: string;
  total: number;
  received: number;
  balance: number;
  dueDate: Date | null;
  status?: InvoiceStatus;
};
type Payment = {
  id: string;
  invoiceId: string;
  amount: number;
  mode: string;
  reconStatus: string;
};
type InvoiceListQuery = {
  where: { branchId: string; status?: InvoiceStatus | { not: InvoiceStatus } };
};

function setup(
  seed: {
    invoices?: Invoice[];
    payments?: Payment[];
    patients?: { id: string; branchId: string }[];
  } = {},
) {
  const invoices = [...(seed.invoices ?? [])];
  const payments = [...(seed.payments ?? [])];
  const patients = seed.patients ?? [{ id: 'pat-1', branchId: 'branch-a' }];
  const created: any[] = [];
  const listedInvoices = ({ where: { branchId, status } }: InvoiceListQuery) =>
    invoices.filter(
      (invoice) =>
        invoice.branchId === branchId &&
        (typeof status === 'object'
          ? invoice.status !== status.not
          : status === undefined || invoice.status === status),
    );
  const prisma: any = {
    patient: {
      findFirst: jest.fn(
        async ({ where }) =>
          patients.find(
            (p) => p.id === where.id && p.branchId === where.branchId,
          ) ?? null,
      ),
    },
    visit: { findFirst: jest.fn(async () => null) },
    service: { create: jest.fn(async () => ({ id: 'svc' })) },
    newInvoice: {
      findMany: jest.fn((query: InvoiceListQuery) =>
        Promise.resolve(listedInvoices(query)),
      ),
      count: jest.fn((query: InvoiceListQuery) =>
        Promise.resolve(listedInvoices(query).length),
      ),
      create: jest.fn(async ({ data }) => {
        created.push(data);
        return { id: 'inv-new', ...data };
      }),
      findFirst: jest.fn(async ({ where }) => {
        const row = invoices.find(
          (i) =>
            i.id === where.id &&
            (where.branchId === undefined || i.branchId === where.branchId),
        );
        return row ? { ...row, payments: [] } : null;
      }),
      update: jest.fn(async ({ where, data }) =>
        Object.assign(invoices.find((i) => i.id === where.id)!, data),
      ),
      updateMany: jest.fn(async ({ where, data }) => {
        const row: any = invoices.find(
          (i: any) =>
            i.id === where.id &&
            Object.entries(where).every(
              ([key, test]: [string, any]) =>
                key === 'id' ||
                ('not' in test ? i[key] !== test.not : i[key] >= test.gte),
            ),
        );
        if (!row) return { count: 0 };
        for (const [key, change] of Object.entries<any>(data))
          row[key] += change.increment ?? -change.decrement;
        return { count: 1 };
      }),
      findUniqueOrThrow: jest.fn(async ({ where }) =>
        invoices.find((i) => i.id === where.id),
      ),
    },
    newPayment: {
      create: jest.fn(async ({ data }) => {
        const row = {
          id: `pay-${payments.length + 1}`,
          reconStatus: 'PENDING',
          ...data,
        };
        payments.push(row);
        return row;
      }),
      findFirst: jest.fn(async ({ where }) => {
        const row = payments.find((p) => p.id === where.id);
        const invoice = row && invoices.find((i) => i.id === row.invoiceId);
        const branch =
          where.invoice?.patient?.branchId ?? where.invoice?.branchId;
        if (
          !row ||
          !invoice ||
          (branch !== undefined && invoice.branchId !== branch)
        )
          return null;
        return { ...row, invoice };
      }),
      findMany: jest.fn(async ({ where }) =>
        payments.filter(
          (p: any) =>
            p.invoiceId === where.invoiceId &&
            (p.reconStatus ?? 'COMPLETED') === where.reconStatus,
        ),
      ),
    },
  };
  prisma.$transaction = jest.fn(async (command: any) => command(prisma));
  prisma.$queryRaw = jest.fn(async (_sql: TemplateStringsArray, id: string) =>
    invoices.filter((i) => i.id === id),
  );
  const numbers: any = {
    reserve: jest.fn(async () => ({ sequence: 7, periodKey: '2611' })),
  };
  return {
    service: new BillingService(prisma, numbers),
    prisma,
    invoices,
    payments,
    created,
  };
}

const invoiceOf = (over: Partial<Invoice> = {}): Invoice => ({
  id: 'inv-1',
  invoiceNo: 'INV-20261110-007',
  branchId: 'branch-a',
  patientId: 'pat-1',
  total: 1180,
  received: 0,
  balance: 1180,
  dueDate: null,
  ...over,
});

describe('outstanding invoice overdue status', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-11-11T20:00:00Z') });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it.each([
    ['today by default', {}, [true, true, false, false, false], 2],
    [
      'the requested cutoff',
      { overdueAfter: '2026-11-11' },
      [true, false, false, false, false],
      1,
    ],
    [
      'the clinic day of the requested timestamp',
      { overdueAfter: '2026-11-10T23:00:00-06:00' },
      [true, false, false, false, false],
      1,
    ],
  ])('marks invoices due before %s', async (_, query, flags, overdueCount) => {
    const { service } = setup({
      invoices: [
        invoiceOf({ dueDate: new Date('2026-11-10') }),
        invoiceOf({ dueDate: new Date('2026-11-11') }),
        invoiceOf({ dueDate: new Date('2026-11-12') }),
        invoiceOf({ dueDate: new Date('2026-11-13') }),
        invoiceOf(),
      ],
    });

    const result = await service.getOutstandingInvoices(query, 'branch-a');

    expect(result.invoices.map((invoice) => invoice.isOverdue)).toEqual(flags);
    expect(result.overdueCount).toBe(overdueCount);
  });

  it('rejects a cutoff that cannot be parsed as a date', async () => {
    const { service } = setup();

    await expect(
      service.getOutstandingInvoices({ overdueAfter: '2026-W49' }, 'branch-a'),
    ).rejects.toThrow(BadRequestException);
  });
});

describe('billing invoice listing', () => {
  it.each([
    { status: InvoiceStatus.CANCELLED, expectedIds: ['cancelled'] },
    { status: InvoiceStatus.REFUNDED, expectedIds: [] },
    { status: undefined, expectedIds: ['pending', 'cancelled'] },
  ])(
    'returns and counts only matching invoices for status $status',
    async ({ status, expectedIds }) => {
      const { service } = setup({
        invoices: [
          invoiceOf({ id: 'pending', status: InvoiceStatus.PENDING }),
          invoiceOf({ id: 'cancelled', status: InvoiceStatus.CANCELLED }),
          invoiceOf({
            id: 'other-branch',
            branchId: 'branch-b',
            status: InvoiceStatus.CANCELLED,
          }),
        ],
      });

      const result = await service.findAllInvoices(
        status ? { status } : {},
        'branch-a',
      );

      expect(result.invoices.map(({ id }) => id)).toEqual(expectedIds);
      expect(result.pagination.total).toBe(expectedIds.length);
    },
  );
});

describe('billing invoice totals', () => {
  const totalFor = async (items: any[], discount?: number) => {
    const { service, created } = setup();
    await service.createInvoice(
      { patientId: 'pat-1', items, discount } as any,
      'branch-a',
    );
    return created[0];
  };

  it('adds 18 percent GST to a plain line', async () => {
    const data = await totalFor([{ qty: 2, unitPrice: 500, gstRate: 18 }]);
    expect(data.total).toBeCloseTo(1180, 6);
    expect(data.balance).toBeCloseTo(1180, 6);
  });

  it('applies the line discount before GST and the overall discount to the subtotal only', async () => {
    const data = await totalFor(
      [{ qty: 3, unitPrice: 1000, gstRate: 12, discount: 10 }],
      5,
    );
    expect(data.total).toBeCloseTo(2565 + 324, 6);
  });

  it('sums mixed GST rates per line', async () => {
    const data = await totalFor([
      { qty: 1, unitPrice: 500, gstRate: 0 },
      { qty: 1, unitPrice: 8000, gstRate: 18 },
    ]);
    expect(data.total).toBeCloseTo(500 + 8000 + 1440, 6);
  });

  it('adds no GST for a line without a rate, as for exempt clinic services', async () => {
    const data = await totalFor([{ qty: 1, unitPrice: 1000 }]);
    expect(data.total).toBeCloseTo(1000, 6);
  });

  it('rounds a total with fractional paise to the nearest paisa the desk can collect', async () => {
    const data = await totalFor([{ qty: 3, unitPrice: 33.33, gstRate: 18 }]);
    expect([data.total, data.balance]).toEqual([117.99, 117.99]);
  });

  it('rounds a half paisa away from zero, as Postgres ROUND does, for refunds too', () => {
    expect([paise(264.025), paise(-264.025), paise(-0.004), paise(NaN)]).toEqual([26403, -26403, 0, NaN]);
  });

  it('rounds a discounted GST total just under half a paisa down, not up', async () => {
    const data = await totalFor([{ qty: 1, unitPrice: 1620.02, gstRate: 18, discount: 17.38 }], 4.26);
    expect(data.total).toBe(1522.36);
  });

  it('charges GST on the line amounts even when the overall discount is a hundred percent', async () => {
    const data = await totalFor([{ qty: 1, unitPrice: 750, gstRate: 18 }], 100);
    expect(data.total).toBeCloseTo(135, 6);
    expect(data.total).toBeGreaterThanOrEqual(0);
  });

  it('rejects an invoice without items before touching the database', async () => {
    const { service, prisma } = setup();
    await expect(
      service.createInvoice(
        { patientId: 'pat-1', items: [] } as any,
        'branch-a',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.newInvoice.create).not.toHaveBeenCalled();
  });
});

describe('billing payment application', () => {
  it('records a partial payment and leaves the remaining balance', async () => {
    const { service, invoices } = setup({ invoices: [invoiceOf()] });
    await service.processPayment(
      { invoiceId: 'inv-1', amount: 500, method: 'CASH' } as any,
      'branch-a',
    );
    expect(invoices[0]).toMatchObject({ received: 500, balance: 680 });
  });

  it('settles the invoice when payments add up to the total', async () => {
    const { service, invoices } = setup({ invoices: [invoiceOf()] });
    await service.processPayment(
      { invoiceId: 'inv-1', amount: 500, method: 'CASH' } as any,
      'branch-a',
    );
    await service.processPayment(
      { invoiceId: 'inv-1', amount: 680, method: 'UPI' } as any,
      'branch-a',
    );
    expect(invoices[0]).toMatchObject({ received: 1180, balance: 0 });
  });

  it('refuses an overpayment, naming what is due, and writes nothing', async () => {
    const { service, prisma, invoices } = setup({ invoices: [invoiceOf()] });
    await expect(
      service.processPayment(
        { invoiceId: 'inv-1', amount: 1500, method: 'CASH' } as any,
        'branch-a',
      ),
    ).rejects.toThrow(
      'Only ₹1,180 is due on bill INV-20261110-007, so ₹1,500 cannot be recorded.',
    );
    expect(prisma.newPayment.create).not.toHaveBeenCalled();
    expect(invoices[0]).toMatchObject({ received: 0, balance: 1180 });
  });

  it('keeps fractional balances exact to the paisa', async () => {
    const { service, invoices } = setup({
      invoices: [invoiceOf({ total: 117.99, balance: 117.99 })],
    });
    await service.processPayment(
      { invoiceId: 'inv-1', amount: 100.5, method: 'CASH' } as any,
      'branch-a',
    );
    expect(invoices[0].balance).toBeCloseTo(17.49, 6);
  });

  it('refuses to apply a payment to another branch invoice', async () => {
    const { service, prisma, invoices } = setup({
      invoices: [invoiceOf({ branchId: 'branch-b' })],
    });
    await expect(
      service.processPayment(
        { invoiceId: 'inv-1', amount: 100, method: 'CASH' } as any,
        'branch-a',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.newPayment.create).not.toHaveBeenCalled();
    expect(invoices[0]).toMatchObject({ received: 0, balance: 1180 });
  });
});

describe('billing refunds', () => {
  const paid = (over: Partial<Payment> = {}): Payment => ({
    id: 'pay-1',
    invoiceId: 'inv-1',
    amount: 1000,
    mode: 'CASH',
    reconStatus: 'COMPLETED',
    ...over,
  });
  const paidInvoice = () => invoiceOf({ received: 1000, balance: 180 });

  it('records a partial refund as a negative payment and reopens the balance', async () => {
    const { service, invoices, payments } = setup({
      invoices: [paidInvoice()],
      payments: [paid()],
    });
    const refund = await service.processRefund(
      { paymentId: 'pay-1', amount: 400 } as any,
      'branch-a',
    );
    expect(refund.amount).toBe(-400);
    expect(payments).toHaveLength(2);
    expect(invoices[0]).toMatchObject({ received: 600, balance: 580 });
  });

  it('allows refunding exactly what was paid', async () => {
    const { service, invoices } = setup({
      invoices: [paidInvoice()],
      payments: [paid()],
    });
    await service.processRefund(
      { paymentId: 'pay-1', amount: 1000 } as any,
      'branch-a',
    );
    expect(invoices[0]).toMatchObject({ received: 0, balance: 1180 });
  });

  it.each([1000.01, 5000])(
    'rejects a refund of %s above the paid amount without writing',
    async (amount) => {
      const { service, prisma, invoices } = setup({
        invoices: [paidInvoice()],
        payments: [paid()],
      });
      await expect(
        service.processRefund(
          { paymentId: 'pay-1', amount } as any,
          'branch-a',
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(prisma.newPayment.create).not.toHaveBeenCalled();
      expect(invoices[0]).toMatchObject({ received: 1000, balance: 180 });
    },
  );

  it.each([0, -50])('rejects a refund amount of %s', async (amount) => {
    const { service, prisma } = setup({
      invoices: [paidInvoice()],
      payments: [paid()],
    });
    await expect(
      service.processRefund({ paymentId: 'pay-1', amount } as any, 'branch-a'),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.newPayment.create).not.toHaveBeenCalled();
  });

  it('rejects refunding a payment that is not completed', async () => {
    const { service, prisma } = setup({
      invoices: [paidInvoice()],
      payments: [paid({ reconStatus: 'PENDING' })],
    });
    await expect(
      service.processRefund(
        { paymentId: 'pay-1', amount: 100 } as any,
        'branch-a',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.newPayment.create).not.toHaveBeenCalled();
  });

  it('rejects refunding a refund row', async () => {
    const { service } = setup({
      invoices: [paidInvoice()],
      payments: [paid({ amount: -400 })],
    });
    await expect(
      service.processRefund(
        { paymentId: 'pay-1', amount: 100 } as any,
        'branch-a',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('stops repeated refunds of one payment once the invoice has nothing left received', async () => {
    const { service, prisma, invoices } = setup({
      invoices: [paidInvoice()],
      payments: [paid()],
    });
    await service.processRefund(
      { paymentId: 'pay-1', amount: 700 } as any,
      'branch-a',
    );
    await expect(
      service.processRefund(
        { paymentId: 'pay-1', amount: 400 } as any,
        'branch-a',
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.newPayment.create).toHaveBeenCalledTimes(1);
    expect(invoices[0]).toMatchObject({ received: 300, balance: 880 });
    await service.processRefund(
      { paymentId: 'pay-1', amount: 300 } as any,
      'branch-a',
    );
    expect(invoices[0]).toMatchObject({ received: 0, balance: 1180 });
  });

  it('denies a refund on another branch payment', async () => {
    const { service, prisma, invoices } = setup({
      invoices: [{ ...paidInvoice(), branchId: 'branch-b' }],
      payments: [paid()],
    });
    await expect(
      service.processRefund(
        { paymentId: 'pay-1', amount: 100 } as any,
        'branch-a',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.newPayment.create).not.toHaveBeenCalled();
    expect(invoices[0].received).toBe(1000);
  });
});

describe('billing payment listing branch scope', () => {
  const rows = [
    {
      id: 'p1',
      amount: 100,
      mode: 'CASH',
      reconStatus: 'COMPLETED',
      createdAt: new Date('2026-11-01'),
      patientId: 'pat-1',
      branchId: 'branch-a',
    },
    {
      id: 'p2',
      amount: 250,
      mode: 'UPI',
      reconStatus: 'COMPLETED',
      createdAt: new Date('2026-11-02'),
      patientId: 'pat-1',
      branchId: 'branch-b',
    },
    {
      id: 'p3',
      amount: 400,
      mode: 'CASH',
      reconStatus: 'COMPLETED',
      createdAt: new Date('2026-11-03'),
      patientId: 'pat-2',
      branchId: 'branch-a',
    },
  ];
  const matches = (row: (typeof rows)[number], where: any) => {
    const invoice = where.invoice ?? {};
    return (
      (invoice.patientId === undefined ||
        invoice.patientId === row.patientId) &&
      (invoice.patient?.id === undefined ||
        invoice.patient.id === row.patientId) &&
      (invoice.patient?.branchId === undefined ||
        invoice.patient.branchId === row.branchId)
    );
  };
  const make = () => {
    const pick = (where: any) => rows.filter((row) => matches(row, where));
    const prisma: any = {
      newPayment: {
        findMany: jest.fn(async ({ where }) => pick(where)),
        count: jest.fn(async ({ where }) => pick(where).length),
        aggregate: jest.fn(async ({ where }) => ({
          _sum: {
            amount: pick(where).reduce((sum, row) => sum + row.amount, 0),
          },
        })),
        groupBy: jest.fn(async () => []),
      },
    };
    return new BillingService(prisma, {} as any);
  };

  it('lists only the branch payments when no patient filter is given', async () => {
    const result = await make().findAllPayments({} as any, 'branch-a');
    expect(result.payments.map((p: any) => p.id)).toEqual(['p1', 'p3']);
  });

  it('keeps the branch boundary when filtering by a patient who also has another branch payments', async () => {
    const result = await make().findAllPayments(
      { patientId: 'pat-1' } as any,
      'branch-a',
    );
    expect(result.payments.map((p: any) => p.id)).toEqual(['p1']);
  });

  it('keeps the branch boundary in the payment summary patient filter', async () => {
    const summary = await make().getPaymentSummary(
      { patientId: 'pat-1' } as any,
      'branch-a',
    );
    expect(summary.totalAmount).toBe(100);
    expect(summary.paymentCount).toBe(1);
  });

  it('returns nothing for a patient that belongs to another branch', async () => {
    const result = await make().findAllPayments(
      { patientId: 'pat-1' } as any,
      'branch-c',
    );
    expect(result.payments).toEqual([]);
  });
});

describe('billing invoice visit and patient scope', () => {
  const items = [{ qty: 1, unitPrice: 100, gstRate: 0 }];

  it('rejects an invoice for a patient outside the branch before writing', async () => {
    const { service, prisma } = setup({
      patients: [{ id: 'pat-1', branchId: 'branch-b' }],
    });
    await expect(
      service.createInvoice({ patientId: 'pat-1', items } as any, 'branch-a'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.newInvoice.create).not.toHaveBeenCalled();
  });

  it('rejects a visit that does not belong to the invoice patient in the branch', async () => {
    const { service, prisma } = setup();
    await expect(
      service.createInvoice(
        { patientId: 'pat-1', visitId: 'visit-of-someone-else', items } as any,
        'branch-a',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.visit.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: {
        id: 'visit-of-someone-else',
        patientId: 'pat-1',
        patient: { branchId: 'branch-a' },
      },
    }));
    expect(prisma.newInvoice.create).not.toHaveBeenCalled();
  });

  it('accepts a visit of the patient and stores it on the invoice', async () => {
    const { service, prisma, created } = setup();
    prisma.visit.findFirst.mockResolvedValueOnce({ id: 'visit-1' });
    await service.createInvoice(
      { patientId: 'pat-1', visitId: 'visit-1', items } as any,
      'branch-a',
    );
    expect(created[0]).toMatchObject({
      visitId: 'visit-1',
      patientId: 'pat-1',
      balance: 100,
    });
  });

  it('creates a visit-less invoice without looking up a visit', async () => {
    const { service, prisma, created } = setup();
    await service.createInvoice(
      { patientId: 'pat-1', items } as any,
      'branch-a',
    );
    expect(prisma.visit.findFirst).not.toHaveBeenCalled();
    expect(created).toHaveLength(1);
  });
});
