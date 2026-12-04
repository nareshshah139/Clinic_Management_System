import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PharmacyInvoiceService } from '../pharmacy-invoice.service';

describe('PharmacyInvoiceService defensive stock confirmation', () => {
  let service: PharmacyInvoiceService;
  let prisma: any;
  let tx: any;

  const branchId = 'branch-1';
  const userId = 'user-1';
  const futureExpiry = new Date(Date.now() + 120 * 24 * 60 * 60 * 1000);
  const laterExpiry = new Date(Date.now() + 240 * 24 * 60 * 60 * 1000);
  const expiredDate = new Date(Date.now() - 24 * 60 * 60 * 1000);

  const makeInvoice = (quantity = 5, status = 'DRAFT') => ({
    id: 'invoice-1',
    invoiceNumber: 'PHI-2026-001',
    status,
    items: [
      {
        id: 'invoice-item-1',
        itemType: 'DRUG',
        drugId: 'drug-1',
        drug: {
          id: 'drug-1',
          name: 'Azithral 500',
        },
        quantity,
        unitPrice: 30,
      },
    ],
  });

  beforeEach(() => {
    tx = {
      inventoryItem: {
        findMany: jest.fn(),
        findFirst: jest.fn(),
        updateMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      pharmacyInvoice: {
        update: jest.fn(),
      },
      stockTransaction: {
        create: jest.fn(),
      },
    };

    prisma = {
      pharmacyInvoice: {
        findFirst: jest.fn(),
      },
      inventoryItem: {
        findMany: jest.fn().mockResolvedValue([]),
      },
      stockTransaction: {
        findMany: jest.fn(),
      },
      $transaction: jest.fn(
        (callback: (transactionClient: any) => Promise<unknown>) =>
          callback(tx),
      ),
    };

    tx.$queryRaw = jest.fn().mockResolvedValue([{ id: 'invoice-1' }]);
    tx.pharmacyInvoice.findFirst = prisma.pharmacyInvoice.findFirst;
    service = new PharmacyInvoiceService(prisma, {
      reserve: jest.fn(),
    } as any);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it('queues checkout transactions only within a branch and continues after a rejection', async () => {
    const invalidBill = new BadRequestException('Invalid bill');
    let rejectFirst!: (error: Error) => void;
    const firstTransaction = new Promise((_resolve, reject) => {
      rejectFirst = reject;
    });
    prisma.$transaction
      .mockReturnValueOnce(firstTransaction)
      .mockResolvedValueOnce({ id: 'other-branch' })
      .mockResolvedValueOnce({ id: 'next-in-branch' });
    const dto = {
      patientId: 'patient',
      paymentMethod: 'UPI' as const,
      billingName: 'Test Patient',
      billingPhone: '1234567890',
      items: [],
    };

    const first = service.checkout(
      { ...dto, requestKey: 'first' },
      branchId,
      userId,
    );
    const firstResult = expect(first).rejects.toBe(invalidBill);
    const next = service.checkout(
      { ...dto, requestKey: 'next' },
      branchId,
      userId,
    );
    const other = service.checkout(
      { ...dto, requestKey: 'other' },
      'branch-2',
      userId,
    );

    await expect(other).resolves.toEqual({ id: 'other-branch' });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    rejectFirst(invalidBill);
    await firstResult;
    await expect(next).resolves.toEqual({ id: 'next-in-branch' });
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
  });

  it('blocks confirmation when only expired or insufficient stock is available', async () => {
    prisma.pharmacyInvoice.findFirst.mockResolvedValue(makeInvoice(5));
    tx.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'batch-expired',
        currentStock: 100,
        sellingPrice: 30,
        costPrice: 20,
        batchNumber: 'EXP',
        expiryDate: expiredDate,
        stockStatus: 'IN_STOCK',
      },
      {
        id: 'batch-short',
        currentStock: 3,
        sellingPrice: 30,
        costPrice: 20,
        batchNumber: 'SHORT',
        expiryDate: futureExpiry,
        stockStatus: 'IN_STOCK',
      },
    ]);

    await expect(
      service.updateStatus('invoice-1', 'CONFIRMED', branchId, userId),
    ).rejects.toThrow(BadRequestException);

    expect(tx.pharmacyInvoice.update).not.toHaveBeenCalled();
    expect(tx.stockTransaction.create).not.toHaveBeenCalled();
    expect(tx.inventoryItem.updateMany).not.toHaveBeenCalled();
  });

  it('deducts stock in FEFO order and records batch metadata', async () => {
    const original=makeInvoice(8);Object.assign(original.items[0],{totalAmount:212.4,taxAmount:32.4,taxPercent:18});
    prisma.pharmacyInvoice.findFirst.mockResolvedValue(original);
    tx.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'batch-late',
        currentStock: 10,
        sellingPrice: 35,
        costPrice: 22,
        batchNumber: 'LATE',
        expiryDate: laterExpiry,
        stockStatus: 'IN_STOCK',
      },
      {
        id: 'batch-early',
        currentStock: 3,
        sellingPrice: 30,
        costPrice: 20,
        batchNumber: 'EARLY',
        expiryDate: futureExpiry,
        stockStatus: 'IN_STOCK',
      },
    ]);
    tx.pharmacyInvoice.update
      .mockResolvedValueOnce({ id: 'invoice-1', status: 'CONFIRMED' })
      .mockResolvedValueOnce({
        mutationVersion: 1,
        invoiceNumber: 'PHI-2026-001',
      });
    tx.stockTransaction.create.mockResolvedValue({});
    tx.inventoryItem.findFirst.mockImplementation(({where}:any)=>Promise.resolve({id:where.id,currentStock:where.id==='batch-early'?3:10,heldStock:0}));
    tx.inventoryItem.updateMany.mockResolvedValue({ count: 1 });
    tx.inventoryItem.findUnique
      .mockResolvedValueOnce({
        id: 'batch-early',
        currentStock: 0,
        reorderLevel: 5,
        minStockLevel: 5,
        expiryDate: futureExpiry,
      })
      .mockResolvedValueOnce({
        id: 'batch-late',
        currentStock: 5,
        reorderLevel: 5,
        minStockLevel: 5,
        expiryDate: laterExpiry,
      });
    tx.inventoryItem.update.mockResolvedValue({});

    const result = await service.updateStatus(
      'invoice-1',
      'CONFIRMED',
      branchId,
      userId,
    );

    expect(result).toEqual({ id: 'invoice-1', status: 'CONFIRMED' });
    expect(tx.stockTransaction.create).toHaveBeenCalledTimes(2);
    expect(JSON.parse(tx.stockTransaction.create.mock.calls[0][0].data.notes)).toMatchObject({costPerStockUnit:20,saleTerms:{taxablePerUnit:22.5,taxPerUnit:4.05}});
    expect(tx.stockTransaction.create.mock.calls[0][0].data).toMatchObject({
      itemId: 'batch-early',
      quantity: 3,
      batchNumber: 'EARLY',
      reference: 'INV-PHI-2026-001',
      branchId,
      userId,
    });
    expect(tx.stockTransaction.create.mock.calls[1][0].data).toMatchObject({
      itemId: 'batch-late',
      quantity: 5,
      batchNumber: 'LATE',
      reference: 'INV-PHI-2026-001',
      branchId,
      userId,
    });
    expect(tx.inventoryItem.updateMany.mock.calls[0][0]).toMatchObject({
      where: {
        id: 'batch-early',
        branchId,
        currentStock: 3,
        heldStock: 0,
      },
      data: {
        currentStock: {
          decrement: 3,
        },
      },
    });
    expect(tx.inventoryItem.updateMany.mock.calls[1][0]).toMatchObject({
      where: {
        id: 'batch-late',
        branchId,
        currentStock: 10,
        heldStock: 0,
      },
    });
  });

  it('rejects invalid backwards status transitions without changing the invoice', async () => {
    prisma.pharmacyInvoice.findFirst.mockResolvedValue(
      makeInvoice(1, 'COMPLETED'),
    );

    await expect(
      service.updateStatus('invoice-1', 'CONFIRMED', branchId, userId),
    ).rejects.toThrow(BadRequestException);

    expect(tx.pharmacyInvoice.update).not.toHaveBeenCalled();
  });

  it('builds standardized print data with GST slab and batch allocations', async () => {
    prisma.pharmacyInvoice.findFirst.mockResolvedValue({
      id: 'invoice-1',
      invoiceNumber: 'PHI-2026-001',
      status: 'CONFIRMED',
      paymentStatus: 'COMPLETED',
      invoiceDate: new Date('2026-05-04T10:00:00.000Z'),
      dueDate: null,
      subtotal: 100,
      discountAmount: 0,
      taxAmount: 18,
      totalAmount: 118,
      billingName: 'John Doe',
      billingPhone: '9000001000',
      billingAddress: 'Road 1',
      billingCity: 'Hyderabad',
      billingState: 'TS',
      billingPincode: '500001',
      notes: 'Take as directed',
      patient: {
        id: 'patient-1',
        name: 'John Doe',
        phone: '9000001000',
        address: 'Road 1',
        city: 'Hyderabad',
        state: 'TS',
        pincode: '500001',
      },
      doctor: {
        id: 'doctor-1',
        firstName: 'Asha',
        lastName: 'Rao',
        phone: null,
        email: null,
        metadata: JSON.stringify({ registrationNumber: 'TS-MC-12345' }),
      },
      branch: {
        id: branchId,
        name: 'Main Branch',
        address: 'Clinic Road',
        city: 'Hyderabad',
        state: 'TS',
        pincode: '500001',
        phone: '9999999999',
        email: 'main@clinic.test',
        gstNumber: '36ABCDE1234F1Z5',
        licenseNumber: 'DL-12345',
        openingHours: 'Mon – Sat: 10:00 AM – 7:00 PM',
      },
      payments: [
        {
          id: 'payment-1',
          amount: 118,
          method: 'CASH',
          status: 'COMPLETED',
          reference: 'CASH-1',
          paymentDate: new Date('2026-05-04T10:01:00.000Z'),
        },
      ],
      items: [
        {
          id: 'invoice-item-1',
          itemType: 'DRUG',
          drugId: 'drug-1',
          packageId: null,
          quantity: 2,
          unitPrice: 50,
          discountPercent: 0,
          discountAmount: 0,
          taxPercent: 18,
          taxAmount: 18,
          totalAmount: 118,
          dosage: '1 tablet',
          frequency: 'BID',
          duration: '3 days',
          instructions: 'After food',
          drug: {
            id: 'drug-1',
            name: 'Azithral 500',
            manufacturerName: 'Alembic',
            packSizeLabel: 'Strip of 3',
            composition1: 'Azithromycin',
            composition2: null,
            strength: '500mg',
            dosageForm: 'Tablet',
          },
          package: null,
        },
      ],
    });
    prisma.stockTransaction.findMany.mockResolvedValue([
      {
        id: 'stock-tx-1',
        itemId: 'inventory-1',
        quantity: 2,
        batchNumber: 'AZT2401',
        expiryDate: new Date('2027-12-31T23:59:59.999Z'),
        item: {
          id: 'inventory-1',
          name: 'Azithral 500',
          mrp: 78,
          hsnCode: '3004',
          batchNumber: 'AZT2401',
          expiryDate: new Date('2027-12-31T23:59:59.999Z'),
          drugs: [{ id: 'drug-1' }],
        },
      },
    ]);

    const result = await service.getPrintData('invoice-1', branchId, {
      format: 'A5',
      copyType: 'DUPLICATE',
    });

    expect(result.copyType).toBe('DUPLICATE');
    expect(result.invoice.amountInWords).toBe(
      'One hundred eighteen rupees only',
    );
    expect(result.branch.gstNumber).toBe('36ABCDE1234F1Z5');
    expect(result.branch.drugLicenseNumber).toBe('DL-12345');
    expect(result.branch.openingHours).toBe('Mon – Sat: 10:00 AM – 7:00 PM');
    expect(result.doctor?.registrationNumber).toBe('TS-MC-12345');
    expect(result.gstSummary).toEqual([
      {
        taxPercent: 18,
        taxableAmount: 100,
        cgst: 9,
        sgst: 9,
        igst: 0,
        totalTax: 18,
        grossAmount: 118,
      },
    ]);
    expect(result.lines[0]).toMatchObject({
      name: 'Azithral 500',
      hsnCode: '3004',
      mrp: 78,
      batchAllocations: [
        expect.objectContaining({
          batchNumber: 'AZT2401',
          quantity: 2,
        }),
      ],
    });
    expect(prisma.stockTransaction.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          branchId,
          reference: 'INV-PHI-2026-001',
          type: 'SALE',
        },
      }),
    );
  });

  it('splits an odd-paise slab tax so CGST and SGST add up to it exactly', async () => {
    prisma.pharmacyInvoice.findFirst.mockResolvedValue({
      id: 'invoice-1',
      invoiceNumber: 'PHI-2026-002',
      status: 'CONFIRMED',
      invoiceDate: new Date('2026-05-04T10:00:00.000Z'),
      subtotal: 10.2,
      discountAmount: 0,
      taxAmount: 0.51,
      totalAmount: 10.71,
      billingName: 'John Doe',
      patient: { id: 'patient-1', name: 'John Doe' },
      doctor: null,
      branch: { id: branchId, name: 'Main Branch' },
      payments: [],
      items: [
        {
          id: 'invoice-item-1',
          itemType: 'DRUG',
          drugId: 'drug-1',
          quantity: 1,
          unitPrice: 10.2,
          discountPercent: 0,
          discountAmount: 0,
          taxPercent: 5,
          taxAmount: 0.51,
          totalAmount: 10.71,
          drug: { id: 'drug-1', name: 'Folvite 5mg' },
          package: null,
        },
      ],
    });
    prisma.stockTransaction.findMany.mockResolvedValue([]);

    const { gstSummary } = await service.getPrintData(
      'invoice-1',
      branchId,
      {},
    );

    expect(gstSummary).toEqual([
      {
        taxPercent: 5,
        taxableAmount: 10.2,
        cgst: 0.26,
        sgst: 0.25,
        igst: 0,
        totalTax: 0.51,
        grossAmount: 10.71,
      },
    ]);
  });

  it('does not build print data for invoices outside the branch', async () => {
    prisma.pharmacyInvoice.findFirst.mockResolvedValue(null);

    await expect(
      service.getPrintData('invoice-1', branchId, {}),
    ).rejects.toThrow(NotFoundException);

    expect(prisma.stockTransaction.findMany).not.toHaveBeenCalled();
  });
});
