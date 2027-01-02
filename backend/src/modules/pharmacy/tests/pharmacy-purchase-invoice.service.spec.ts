import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common';
import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  CreatePharmacyPurchaseInvoiceItemDto,
  PharmacyPurchaseBillTypeDto,
  PharmacyPurchaseInvoiceSourceDto,
  PharmacyPurchaseMasterActionDto,
  ReopenPharmacyPurchaseInvoiceDto,
} from '../dto/pharmacy-purchase-invoice.dto';

describe('PharmacyPurchaseInvoiceService', () => {
  let service: PharmacyPurchaseInvoiceService;
  let prisma: any;

  const branchId = 'branch-1';
  const userId = 'user-1';
  const expectedUpdatedAt = '2026-10-01T01:00:00.000Z';
  const updatedAt = new Date(expectedUpdatedAt);

  const validDto = (): any => ({
    distributorName: 'Linae Distributors',
    distributorGstin: '36ABCDE1234F1Z5',
    distributorDlNo: 'TS/HYD/20B/12345',
    invoiceNumber: 'LD-001',
    invoiceDate: '2026-03-01',
    goodsReceivedDate: '2026-03-02',
    billType: PharmacyPurchaseBillTypeDto.CASH,
    doctorNameOrRegNo: 'Dr. Shravya / TS-MC-12345',
    source: PharmacyPurchaseInvoiceSourceDto.MANUAL,
    grossAmount: 1200,
    tradeDiscount: 100,
    taxableAmount: 1100,
    totalCgst: 66,
    totalSgst: 66,
    totalIgst: 0,
    totalGst: 132,
    rounding: 0,
    netPayable: 1232,
    items: [
      {
        productName: 'Azithral 500 Tablet',
        manufacturer: 'Alembic Pharmaceuticals',
        packSize: 'Strip of 3',
        packUnitType: 'Strip',
        hsnCode: '3004',
        batchNumber: 'AZT2401',
        expiryMonth: 12,
        expiryYear: 2027,
        quantityPurchased: 20,
        freeQuantity: 2,
        mrp: 78,
        discountPercent: 0,
        purchaseRate: 55,
        taxableAmount: 1100,
        cgstPercent: 6,
        sgstPercent: 6,
        igstPercent: 0,
        gstAmount: 132,
        lineTotal: 1232,
      },
    ],
  });

  beforeEach(() => {
    prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{id:'drug-1'},{id:'drug-2'}]),
      auditLog: { create: jest.fn().mockResolvedValue({}), findMany: jest.fn().mockResolvedValue([]) },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $transaction: jest.fn((callback: any) => callback(prisma)),
      pharmacyPurchaseInvoice: {
        create: jest.fn(),
        findMany: jest.fn(),
        count: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      pharmacyPurchaseInvoiceItem: { update: jest.fn().mockResolvedValue({}) },
      drug: {
        findMany: jest.fn().mockResolvedValue([]),
        findFirst: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
      inventoryItem: {
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        update: jest.fn(),
      },
      stockTransaction: {
        create: jest.fn(),
      },
    };
    service = new PharmacyPurchaseInvoiceService(prisma);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  it.each([null, 'receipt-1'])('restores persisted receipt quantities without repeating a stock commit (receipt %s)', async (workflowReceiptId) => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({ id:'posted-1', status:'STOCK_COMMITTED', workflowReceiptId, items:[{ inventoryItemId:'batch-1', productName:'Cream', batchNumber:'A', quantityPurchased:6, freeQuantity:3, packSize:'30ML', ocrFlags:[] }] });
    const invoice = await service.findOne('posted-1', branchId);
    expect(invoice.committedItems).toEqual([expect.objectContaining({inventoryItemId:'batch-1',purchasedQuantity:6,freeQuantity:3,quantityCommitted:workflowReceiptId ? 0 : 9})]);
    expect(prisma.pharmacyPurchaseInvoice.findFirst).toHaveBeenCalledWith(expect.objectContaining({where:{id:'posted-1',branchId}}));
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('stores a clean purchase invoice as a draft without stock mutation', async () => {
    const dto = validDto();
    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) =>
      Promise.resolve({
        id: 'purchase-1',
        ...data,
        items: data.items.create.map((item: any) => ({
          id: `item-${item.lineNumber}`,
          ...item,
        })),
      }),
    );

    const result = await service.createDraft(dto, branchId, userId);

    expect(prisma.pharmacyPurchaseInvoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId,
          createdBy: userId,
          status: 'DRAFT',
          unresolvedOcrFlags: 0,
          reconciliationIssues: undefined,
        }),
      }),
    );
    expect(result.status).toBe('DRAFT');
    expect(result.items).toHaveLength(1);
  });

  it('saves incomplete descriptions as review issues and preserves header OCR flags', async () => {
    const dto = validDto();
    dto.distributorDlNo = '';
    dto.doctorNameOrRegNo = '';
    dto.items[0].manufacturer = '';
    dto.ocrFlags = ['check_supplier'];
    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) => ({ id: 'purchase-1', ...data, items: [] }));
    const saved = await service.createDraft(dto, branchId, userId);
    expect(saved.ocrFlags).toEqual(['check_supplier']);
    expect(saved.status).toBe('OCR_REVIEW_REQUIRED');
    expect(saved.reconciliationIssues).toEqual(expect.arrayContaining([
      'distributorDlNo is required before review',
    ]));
    expect(saved.reconciliationIssues.join(' ')).not.toContain('manufacturer');
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({ ...saved, updatedAt });
    await expect(service.markReviewed(saved.id, { expectedUpdatedAt }, branchId, userId)).rejects.toThrow();
  });

  it('lists only the latest 20 unlinked uploads', async () => {
    prisma.pharmacyPurchaseInvoiceDocument = { findMany: jest.fn().mockResolvedValue([]) };
    await service.listUnlinkedDocuments(branchId);
    expect(prisma.pharmacyPurchaseInvoiceDocument.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { branchId, purchaseInvoiceId: null }, orderBy: { createdAt: 'desc' }, take: 20 }));
  });

  it('saves a line without an MRP for correction and blocks review', async () => {
    const dto = validDto();
    dto.items[0].mrp = 0;
    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) => ({ id: 'purchase-1', ...data, items: [] }));
    const saved = await service.createDraft(dto, branchId, userId);
    expect(saved.reconciliationIssues).toContain('Line 1: mrp is required before review');
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({ ...saved, updatedAt });
    await expect(service.markReviewed(saved.id, { expectedUpdatedAt }, branchId, userId)).rejects.toThrow();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it.each(['b', 'Bot', 'Jar'])('saves a line whose stock unit %p is not a stock unit for correction and blocks review', async (unit) => {
    const dto = validDto();
    dto.items[0].packUnitType = unit;
    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) => ({ id: 'purchase-1', ...data, items: [] }));
    const saved = await service.createDraft(dto, branchId, userId);
    expect(saved.status).toBe('RECONCILIATION_FAILED');
    expect(saved.reconciliationIssues).toEqual(['Line 1: packUnitType must be a stock unit: Strip or Bottle/Tube']);
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({ ...saved, updatedAt });
    await expect(service.markReviewed(saved.id, { expectedUpdatedAt }, branchId, userId)).rejects.toThrow();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it.each(['Strip', 'STRIPS', ' bottles ', 'Tube', 'Vial', 'Ampoule', 'Syringe', 'Box', 'Pack', 'Kit', 'Piece', 'Tablet', 'ML', 'GM', 'syrup', 'Syrup', 'SYP', 'btl', 'Bottle(s)'])('accepts stock unit %p without a unit issue', async (unit) => {
    const dto = validDto();
    dto.items[0].packUnitType = unit;
    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) => ({ id: 'purchase-1', ...data, items: [] }));
    const saved = await service.createDraft(dto, branchId, userId);
    expect(saved.status).toBe('DRAFT');
    expect(saved.reconciliationIssues).toEqual([]);
  });

  it.each(['', undefined, null])('saves and reviews an invoice with manufacturer %p', async (manufacturer) => {
    const dto = validDto();
    dto.items[0].manufacturer = manufacturer;
    expect(await validate(plainToInstance(CreatePharmacyPurchaseInvoiceItemDto, dto.items[0]))).toEqual([]);
    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) => ({
      id: 'purchase-1', ...data, items: data.items.create,
    }));
    const saved = await service.createDraft(dto, branchId, userId);
    expect(saved).toMatchObject({ status: 'DRAFT', unresolvedOcrFlags: 0, reconciliationIssues: [], items: [{ manufacturer: '' }] });
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({ ...saved, updatedAt });
    prisma.pharmacyPurchaseInvoice.update.mockImplementation(({ data }: any) => ({ ...saved, ...data }));
    prisma.drug.findMany.mockResolvedValue([completeDrug()]);
    expect((await service.markReviewed(saved.id, { expectedUpdatedAt }, branchId, userId)).status).toBe('REVIEWED');
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('allows review of a legacy draft blocked only by missing manufacturer without rewriting its lines', async () => {
    const dto = validDto();
    const legacy = { ...dto, id: 'purchase-1', updatedAt, invoiceDate: new Date(dto.invoiceDate),
      goodsReceivedDate: new Date(dto.goodsReceivedDate), status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1,
      reconciliationIssues: JSON.stringify(['AUTO: Line 1: manufacturer is required before review', 'AUTO: Line 1: missing_manufacturer']),
      items: [{ ...dto.items[0], manufacturer: '', ocrFlags: JSON.stringify(['missing_manufacturer']) }],
    };
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(legacy);
    prisma.pharmacyPurchaseInvoice.update.mockImplementation(({ data }: any) => ({ ...legacy, ...data }));
    prisma.drug.findMany.mockResolvedValue([completeDrug()]);
    const result = await service.markReviewed(legacy.id, { expectedUpdatedAt }, branchId, userId);
    expect(result).toMatchObject({ status: 'REVIEWED', unresolvedOcrFlags: 0, reconciliationIssues: [], items: [{ manufacturer: '', ocrFlags: [] }] });
    expect(prisma.pharmacyPurchaseInvoice.update.mock.calls[0][0].data.items).toBeUndefined();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('keeps a legacy draft without a positive MRP out of review', async () => {
    const dto = validDto();
    const legacy = { ...dto, id: 'purchase-1', updatedAt, invoiceDate: new Date(dto.invoiceDate),
      goodsReceivedDate: new Date(dto.goodsReceivedDate), status: 'DRAFT', unresolvedOcrFlags: 0, reconciliationIssues: null,
      items: [{ ...dto.items[0], lineNumber: 1, mrp: 0, ocrFlags: null }],
    };
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(legacy);
    prisma.drug.findMany.mockResolvedValue([completeDrug()]);
    const failure = await service.markReviewed(legacy.id, { expectedUpdatedAt }, branchId, userId).catch(error => error);
    expect(failure).toBeInstanceOf(BadRequestException);
    expect(failure.getResponse()).toMatchObject({ code: 'PURCHASE_REVIEW_REQUIRED',
      issues: [{ message: expect.stringMatching(/mrp is required/), lineNumber: 1 }] });
    expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
  });

  it('keeps unrelated legacy OCR and reconciliation issues blocking review', async () => {
    const dto = validDto();
    const legacy = { ...dto, id: 'purchase-1', updatedAt, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 2,
      reconciliationIssues: JSON.stringify(['AUTO: Line 1: manufacturer is required before review', 'Header GST mismatch']),
      items: [{ ...dto.items[0], manufacturer: '', ocrFlags: JSON.stringify(['missing_manufacturer', 'independent_read_disagrees_batchNumber']) }],
    };
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(legacy);
    const displayed = (service as any).formatPurchaseInvoice(legacy);
    expect(displayed.unresolvedOcrFlags).toBe(1);
    expect(displayed.items[0].ocrFlags).toEqual(['independent_read_disagrees_batchNumber']);
    await expect(service.markReviewed(legacy.id, { expectedUpdatedAt }, branchId, userId)).rejects.toThrow('Resolve OCR flags');
    legacy.unresolvedOcrFlags = 1;
    legacy.items[0].ocrFlags = JSON.stringify(['missing_manufacturer']);
    await expect(service.markReviewed(legacy.id, { expectedUpdatedAt }, branchId, userId)).rejects.toThrow('Header GST mismatch');
    expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
  });

  it.each(['independent_read_disagrees_batchNumber', 'independent_read_disagrees_batchNumber=B12A46'])('counts and blocks review on the second-read flag %s alike', async flag => {
    const dto = validDto();
    const saved = { ...dto, id: 'purchase-1', updatedAt, status: 'OCR_REVIEW_REQUIRED', unresolvedOcrFlags: 1, reconciliationIssues: null,
      items: [{ ...dto.items[0], manufacturer: '', ocrFlags: JSON.stringify(['missing_manufacturer', flag]) }],
    };
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(saved);
    const displayed = (service as any).formatPurchaseInvoice(saved);
    expect(displayed.unresolvedOcrFlags).toBe(1);
    expect(displayed.items[0].ocrFlags).toEqual([flag]);
    const failure = await service.markReviewed(saved.id, { expectedUpdatedAt }, branchId, userId).catch(error => error);
    expect(failure.getResponse()).toMatchObject({ code: 'PURCHASE_REVIEW_REQUIRED' });
    expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
  });

  it('replaces draft lines atomically and clears corrected review issues', async () => {
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.pharmacyPurchaseInvoice.update.mockImplementation(({ data }: any) => ({ id: 'purchase-1', ...data, items: data.items.create }));
    const saved = await service.updateDraft('purchase-1', { ...validDto(), expectedUpdatedAt }, branchId);
    expect(saved.status).toBe('DRAFT');
    expect(saved.reconciliationIssues).toEqual([]);
    expect(prisma.pharmacyPurchaseInvoice.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 'purchase-1', branchId, status: { in: ['DRAFT', 'OCR_REVIEW_REQUIRED', 'RECONCILIATION_FAILED'] }, updatedAt },
    }));
    expect(prisma.pharmacyPurchaseInvoice.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      reconciliationIssues: null, dueDate: null, items: { deleteMany: {}, create: expect.any(Array) },
    }) }));
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('refuses to overwrite reviewed, committed, or another branch invoices', async () => {
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.updateDraft('purchase-1', { ...validDto(), expectedUpdatedAt }, branchId)).rejects.toThrow(ConflictException);
    expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
  });

  it('marks OCR drafts as review-required while explicit flags remain', async () => {
    const dto = validDto();
    dto.source = PharmacyPurchaseInvoiceSourceDto.OCR;
    dto.ocrFlags = ['low_confidence_distributorGstin'];
    dto.items[0].ocrConfidence = 0.72;

    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) =>
      Promise.resolve({ id: 'purchase-1', ...data, items: [] }),
    );

    await service.createDraft(dto, branchId, userId);

    expect(prisma.pharmacyPurchaseInvoice.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'OCR_REVIEW_REQUIRED',
          unresolvedOcrFlags: 1,
        }),
      }),
    );
  });

  it('accepts a difference of exactly Rs 1.00 in whole paise, where the rupee amounts differ by a little more as floats', async () => {
    const dto = { ...validDto(), grossAmount: 15.1, tradeDiscount: 0, taxableAmount: 15.1, totalCgst: 0, totalSgst: 0, totalGst: 0, netPayable: 16.1 };
    dto.items = [{ ...dto.items[0], quantityPurchased: 1, freeQuantity: 0, purchaseRate: 15.1, taxableAmount: 15.1, cgstPercent: 0, sgstPercent: 0, gstAmount: 0, lineTotal: 15.1 }];
    expect(16.1 - 15.1).toBeGreaterThan(1);
    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) => ({ id: 'purchase-1', ...data, items: [] }));
    const saved = await service.createDraft(dto, branchId, userId);
    expect(saved.reconciliationIssues).toEqual([]);
    expect(saved.status).toBe('DRAFT');
  });

  it('flags reconciliation mismatches before review', async () => {
    const dto = validDto();
    dto.netPayable = 1300;

    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) =>
      Promise.resolve({ id: 'purchase-1', ...data, items: [] }),
    );

    const result = await service.createDraft(dto, branchId, userId);

    expect(result.status).toBe('RECONCILIATION_FAILED');
    expect(result.reconciliationIssues.join(' ')).toContain('net payable');
  });

  it.each([
    [0.04, 'DRAFT'], [-0.04, 'DRAFT'], [1, 'DRAFT'], [-1, 'DRAFT'],
    [1.01, 'RECONCILIATION_FAILED'], [-1.01, 'RECONCILIATION_FAILED'],
  ])('reconciles a %s rupee difference with the UI tolerance without changing the reported amount', async (difference, status) => {
    const dto = validDto();
    dto.netPayable += Number(difference);
    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) => ({
      id: 'purchase-1', ...data,
      items: data.items.create.map((item: any) => ({ id: `item-${item.lineNumber}`, ...item })),
    }));

    const saved = await service.createDraft(dto, branchId, userId);

    expect(saved.status).toBe(status);
    expect(Number(saved.netPayable)).toBe(dto.netPayable);
    if (status === 'DRAFT') expect(saved.reconciliationIssues).toEqual([]);
    else expect(saved.reconciliationIssues.join(' ')).toContain('net payable');
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled();
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled();
  });

  it('saves credit bills without due date for correction and blocks review', async () => {
    const dto = validDto();
    dto.billType = PharmacyPurchaseBillTypeDto.CREDIT;
    prisma.pharmacyPurchaseInvoice.create.mockImplementation(({ data }: any) => ({ id: 'purchase-1', ...data, items: [] }));
    const saved = await service.createDraft(dto, branchId, userId);
    expect(saved.reconciliationIssues).toContain('Due date is required for credit purchase bills before review');
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({ ...saved, updatedAt });
    await expect(service.markReviewed(saved.id, { expectedUpdatedAt }, branchId, userId)).rejects.toThrow(BadRequestException);
  });

  it('converts duplicate distributor invoice keys into conflict errors', async () => {
    prisma.pharmacyPurchaseInvoice.create.mockRejectedValue({ code: 'P2002' });

    await expect(
      service.createDraft(validDto(), branchId, userId),
    ).rejects.toThrow(ConflictException);
  });

  it.each([
    [['branchId', 'distributorGstin', 'invoiceNumber'], 'PURCHASE_DUPLICATE_INVOICE', { branchId, distributorGstin: '36ABCDE1234F1Z5', invoiceNumber: 'LD-001' }],
    [['branchId', 'workflowReceiptId'], 'PURCHASE_RECEIPT_ALREADY_LINKED', { branchId, workflowReceiptId: 'receipt-1' }],
  ])('identifies the actual unique constraint without guessing the conflicting purchase (%s)', async (target, code, where) => {
    prisma.pharmacyPurchaseInvoice.create.mockRejectedValue({ code: 'P2002', meta: { target } });
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({ id: 'existing-1', invoiceNumber: 'LD-001', distributorName: 'Linae Distributors', status: 'REVIEWED', workflowReceiptId: null });
    const error = await service.createDraft({ ...validDto(), workflowReceiptId: 'receipt-1' }, branchId, userId, true).catch(e => e);
    expect(error.getResponse()).toMatchObject({ code, existingInvoiceId: 'existing-1', existingInvoice: { id: 'existing-1', invoiceNumber: 'LD-001', distributorName: 'Linae Distributors', status: 'REVIEWED' } });
    expect(prisma.pharmacyPurchaseInvoice.findFirst).toHaveBeenCalledWith({ where, select: { id: true, invoiceNumber: true, distributorName: true, status: true, workflowReceiptId: true } });
  });

  it('does not disclose duplicate invoice identity without read capability', async () => {
    prisma.pharmacyPurchaseInvoice.create.mockRejectedValue({ code: 'P2002', meta: { target: ['branchId', 'distributorGstin', 'invoiceNumber'] } });
    const error = await service.createDraft(validDto(), branchId, userId, false).catch(e => e);
    expect(error.getResponse()).toMatchObject({ code: 'PURCHASE_DUPLICATE_INVOICE' });
    expect(error.getResponse()).not.toHaveProperty('existingInvoiceId');
    expect(prisma.pharmacyPurchaseInvoice.findFirst).not.toHaveBeenCalled();
  });

  it.each(['create', 'update'])('returns the linked PDF owner and status when %s is blocked, without reassigning it', async operation => {
    const existing = { id: 'existing-1', invoiceNumber: 'A003906', distributorName: 'Saved supplier', status: 'DRAFT', workflowReceiptId: null };
    prisma.pharmacyPurchaseInvoiceDocument = { updateMany: jest.fn().mockResolvedValue({ count: 0 }), findFirst: jest.fn().mockResolvedValue({ purchaseInvoiceId: existing.id }) };
    prisma.pharmacyPurchaseInvoice.create.mockResolvedValue({ id: 'attempt-1', items: [] });
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    if (operation === 'update') prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValueOnce({ id: 'attempt-1', status: 'DRAFT', items: [] });
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(existing);
    const dto = { ...validDto(), expectedUpdatedAt, sourceDocumentId: 'original-1' };
    const error = await (operation === 'create' ? service.createDraft(dto, branchId, userId, true) : service.updateDraft('attempt-1', dto, branchId, userId, true)).catch(e => e);
    expect(error.getResponse()).toMatchObject({ code: 'PURCHASE_SOURCE_ALREADY_LINKED', message: expect.stringContaining('already attached'), existingInvoiceId: existing.id, existingInvoice: existing });
    expect(prisma.pharmacyPurchaseInvoiceDocument.findFirst).toHaveBeenCalledWith({ where: { id: 'original-1', branchId }, select: { purchaseInvoiceId: true } });
    expect(prisma.pharmacyPurchaseInvoice.findFirst).toHaveBeenLastCalledWith({ where: { id: existing.id, branchId }, select: { id: true, invoiceNumber: true, distributorName: true, status: true, workflowReceiptId: true } });
    expect(prisma.pharmacyPurchaseInvoiceDocument.updateMany).toHaveBeenCalledTimes(1);
    expect(prisma.pharmacyPurchaseInvoiceDocument.updateMany).toHaveBeenCalledWith({ where: { id: 'original-1', branchId, OR: [{ purchaseInvoiceId: null }, { purchaseInvoiceId: 'attempt-1' }] }, data: { purchaseInvoiceId: 'attempt-1' } });
    expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it.each(['denied', 'missing-document', 'different-branch'])('does not expose PDF owner details for %s', async scenario => {
    prisma.pharmacyPurchaseInvoiceDocument = { updateMany: jest.fn().mockResolvedValue({ count: 0 }), findFirst: jest.fn().mockResolvedValue(scenario === 'missing-document' ? null : { purchaseInvoiceId: 'other-1' }) };
    prisma.pharmacyPurchaseInvoice.create.mockResolvedValue({ id: 'attempt-1', items: [] });
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(null);
    const error = await service.createDraft({ ...validDto(), sourceDocumentId: 'original-1' }, branchId, userId, scenario !== 'denied').catch(e => e);
    expect(error.getResponse()).toMatchObject({ code: 'PURCHASE_SOURCE_UNAVAILABLE' });
    expect(error.getResponse()).not.toHaveProperty('existingInvoice');
    expect(error.getResponse()).not.toHaveProperty('existingInvoiceId');
    if (scenario === 'denied') {
      expect(prisma.pharmacyPurchaseInvoiceDocument.findFirst).not.toHaveBeenCalled();
      expect(prisma.pharmacyPurchaseInvoice.findFirst).not.toHaveBeenCalled();
    }
  });

  it('does not guess a purchase for an unknown unique constraint', async () => {
    prisma.pharmacyPurchaseInvoice.create.mockRejectedValue({ code: 'P2002', meta: { target: ['id'] } });
    const error = await service.createDraft(validDto(), branchId, userId, true).catch(e => e);
    expect(error.getResponse()).toMatchObject({ code: 'PURCHASE_CONFLICT' });
    expect(error.getResponse()).not.toHaveProperty('existingInvoiceId');
    expect(prisma.pharmacyPurchaseInvoice.findFirst).not.toHaveBeenCalled();
  });

  it('rejects review of a different observed revision before validation or effects', async () => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({ id: 'purchase-1', status: 'DRAFT', updatedAt: new Date('2026-10-01T01:00:00Z'), items: [] });
    const error = await service.markReviewed('purchase-1', { expectedUpdatedAt: '2026-10-01T00:00:00Z' }, branchId, userId).catch(e => e);
    expect(error.getResponse()).toMatchObject({ code: 'PURCHASE_STALE_REVISION' });
    expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('requires clear OCR and reconciliation state before review', async () => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({
      id: 'purchase-1',
      branchId,
      invoiceDate: new Date('2026-03-01'),
      goodsReceivedDate: new Date('2026-03-02'),
      updatedAt,
      unresolvedOcrFlags: 1,
      reconciliationIssues: null,
      status: 'OCR_REVIEW_REQUIRED',
      items: [],
    });

    await expect(
      service.markReviewed('purchase-1', { expectedUpdatedAt }, branchId, userId),
    ).rejects.toThrow(BadRequestException);
  });

  it('marks clean purchase invoices reviewed only after goods are received', async () => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue({
      id: 'purchase-1',
      branchId,
      invoiceDate: new Date('2026-03-01'),
      goodsReceivedDate: null,
      updatedAt,
      unresolvedOcrFlags: 0,
      reconciliationIssues: null,
      status: 'DRAFT',
      items: [],
    });
    prisma.pharmacyPurchaseInvoice.update.mockImplementation(({ data }: any) =>
      Promise.resolve({
        id: 'purchase-1',
        branchId,
        invoiceDate: new Date('2026-03-01'),
        unresolvedOcrFlags: 0,
        reconciliationIssues: null,
        status: data.status,
        goodsReceivedDate: data.goodsReceivedDate,
        items: [],
      }),
    );

    const result = await service.markReviewed(
      'purchase-1',
      { expectedUpdatedAt, goodsReceivedDate: '2026-03-02' },
      branchId,
      userId,
    );

    expect(result.status).toBe('REVIEWED');
    expect(prisma.pharmacyPurchaseInvoice.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'REVIEWED',
          goodsReceivedDate: new Date('2026-03-02'),
        }),
      }),
    );
  });

  const reviewedInvoice = (overrides: any = {}) => ({
    id: 'purchase-1',
    branchId,
    distributorName: 'Linae Distributors',
    distributorGstin: '36ABCDE1234F1Z5',
    invoiceNumber: 'LD-001',
    invoiceDate: new Date('2026-03-01'),
    goodsReceivedDate: new Date('2026-03-02'),
    updatedAt,
    unresolvedOcrFlags: 0,
    reconciliationIssues: null,
    status: 'REVIEWED',
    stockCommittedAt: null,
    items: [
      {
        id: 'line-1',
        lineNumber: 1,
        ...validDto().items[0],
        ocrFlags: null,
      },
    ],
    ...overrides,
  });

  const completeDrug = (overrides: any = {}) => ({
    id: 'drug-1',
    name: 'Azithral 500 Tablet',
    price: 78,
    manufacturerName: 'Alembic Pharmaceuticals',
    packSizeLabel: 'Strip of 3',
    composition1: 'Azithromycin',
    category: 'Antibiotic',
    dosageForm: 'Tablet',
    strength: '500mg',
    minStockLevel: 5,
    maxStockLevel: 500,
    ...overrides,
  });

  it.each([
    ['missing', []],
    ['ambiguous', [completeDrug(), completeDrug({ id: 'drug-2' })]],
    ['incomplete', [completeDrug({ composition1: '' })]],
  ])('keeps the draft editable when catalogue resolution is %s', async (reason, drugs) => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(reviewedInvoice({ status: 'DRAFT' }));
    prisma.drug.findMany.mockResolvedValue(drugs);
    await expect(service.markReviewed('purchase-1', { expectedUpdatedAt }, branchId, userId)).rejects.toMatchObject({
      response: { code: 'PURCHASE_CATALOG_REVIEW_REQUIRED', reason, lineNumber: 1 },
    });
    expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it.each([undefined, '', '   '])('rejects purchase invoice review without an actor (%p)', async (actor) => {
    const invoice = reviewedInvoice({ status: 'DRAFT' });
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(invoice);
    prisma.drug.findMany.mockResolvedValue([completeDrug()]);
    prisma.pharmacyPurchaseInvoice.update.mockImplementation(({ data }: any) => ({ ...invoice, ...data }));
    await expect(service.markReviewed(invoice.id, { expectedUpdatedAt }, branchId, actor as string))
      .rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('reviews a corrected catalogue match without adding stock', async () => {
    const invoice = reviewedInvoice({ status: 'DRAFT' });
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(invoice);
    prisma.drug.findMany.mockResolvedValue([completeDrug()]);
    prisma.pharmacyPurchaseInvoice.update.mockImplementation(({ data }: any) => ({ ...invoice, ...data }));
    expect((await service.markReviewed(invoice.id, { expectedUpdatedAt }, branchId, userId)).status).toBe('REVIEWED');
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ entityId: invoice.id, action: 'REVIEWED', userId }),
    }));
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('reopens only the expected reviewed revision and audits the transition without changing lines or stock', async () => {
    const updatedAt = new Date('2026-10-15T08:00:00.000Z');
    const invoice = reviewedInvoice({ updatedAt });
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValueOnce(invoice)
      .mockResolvedValueOnce({ ...invoice, status: 'DRAFT', updatedAt: new Date('2026-10-15T08:01:00.000Z') });
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    const result = await (service as any).reopenReview(invoice.id, { expectedUpdatedAt: updatedAt.toISOString(), reason: ' Correct the product match ' }, branchId, userId);
    expect(result.status).toBe('DRAFT');
    expect(result.items).toEqual(expect.arrayContaining([expect.objectContaining({ productName: invoice.items[0].productName })]));
    expect(prisma.pharmacyPurchaseInvoice.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: invoice.id, branchId } }));
    expect(prisma.pharmacyPurchaseInvoice.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: invoice.id, branchId, status: 'REVIEWED', stockCommittedAt: null, updatedAt },
      data: { status: 'DRAFT', updatedAt: expect.any(Date) },
    }));
    expect(prisma.auditLog.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'REVIEW_REOPENED' }) }));
    expect(JSON.parse(prisma.auditLog.create.mock.calls[0][0].data.newValues).reason).toBe('Correct the product match');
    expect(prisma.pharmacyPurchaseInvoiceItem.update).not.toHaveBeenCalled();
    expect(prisma.drug.update).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it.each([undefined, '', '   '])('requires an operator reason before reopening review: %p', async reason => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(reviewedInvoice());
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    await expect(service.reopenReview('purchase-1', { expectedUpdatedAt: '2026-10-15T08:00:00.000Z', reason } as any, branchId, userId)).rejects.toThrow('reason');
    expect(prisma.pharmacyPurchaseInvoice.updateMany).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
  });

  it('requires a nonblank reopen reason through DTO validation', async () => {
    const dto = plainToInstance(ReopenPharmacyPurchaseInvoiceDto, { expectedUpdatedAt: '2026-10-15T08:00:00.000Z', reason: '   ' });
    expect((await validate(dto)).map(error => error.property)).toContain('reason');
  });

  it.each([
    { status: 'STOCK_COMMITTED' },
    { stockCommittedAt: new Date() },
    { status: 'CANCELLED' },
    { status: 'DRAFT' },
  ])('refuses reopening an ineligible invoice %p', async (override) => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(reviewedInvoice(override));
    await expect((service as any).reopenReview('purchase-1', { expectedUpdatedAt: '2026-10-15T08:00:00.000Z', reason: 'Correct product match' }, branchId, userId)).rejects.toThrow(ConflictException);
    expect(prisma.pharmacyPurchaseInvoice.updateMany).not.toHaveBeenCalled();
  });

  it('rejects a stale revision or a concurrent stock claim without writing an audit', async () => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(reviewedInvoice());
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 0 });
    await expect((service as any).reopenReview('purchase-1', { expectedUpdatedAt: '2026-10-15T08:00:00.000Z', reason: 'Correct product match' }, branchId, userId)).rejects.toThrow(ConflictException);
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('does not reopen invoices outside the selected branch', async () => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(null);
    await expect((service as any).reopenReview('purchase-1', { expectedUpdatedAt: '2026-10-15T08:00:00.000Z', reason: 'Correct product match' }, branchId, userId)).rejects.toThrow('Purchase invoice not found');
    expect(prisma.pharmacyPurchaseInvoice.updateMany).not.toHaveBeenCalled();
  });

  it.each(['Moisturex Hydra Gel Cream', 'Cream', '50 ml'])('CR-15: unrelated names and pack/form-only lines do not suggest Abzorb (%s)', async (productName) => {
    prisma.drug.findMany.mockResolvedValue([completeDrug({ name: 'Abzorb 1% Cream', manufacturerName: 'Sun Pharma', packSizeLabel: '50 ml', dosageForm: 'Cream', strength: '1%', price: 429 })]);
    const result = await service.suggestMasterMatches([{ ...validDto().items[0], productName, manufacturer: 'Sun Pharma', packSize: '50 ml', mrp: 429 }], branchId);
    expect(result.matches[0]).toMatchObject({ candidates: [], recommendedAction: 'CREATE_NEW', matchLabel: 'Not in inventory' });
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled();
  });

  it('suggests the closest saved product for a noisy bill name, below the match recommendation', async () => {
    prisma.drug.findMany.mockResolvedValue([completeDrug({ name: 'Cetaphil Gentle Skin Cleanser', manufacturerName: 'Galderma', packSizeLabel: '125 ml', dosageForm: 'Lotion', strength: null, price: 699, type: 'cosmetic' })]);
    const result = await service.suggestMasterMatches([{ ...validDto().items[0], productName: 'CETAPHIL GNTL SKN CLNSR 125ML 1S', manufacturer: 'Galderma', packSize: '125 ml', mrp: 699 }], branchId);
    expect(result.matches[0]).toMatchObject({ recommendedAction: 'REVIEW_MATCHES', matchLabel: 'Possible match',
      candidates: [expect.objectContaining({ drug: expect.objectContaining({ name: 'Cetaphil Gentle Skin Cleanser' }), confidence: 'LOW' })] });
    expect(result.matches[0].candidates[0].score).toBeLessThan(65);
  });

  describe('a saved product that lacks a distinctive word of the bill line', () => {
    const naos = 'Naos Skin Care India Pvt Ltd';
    const cleanser = (dosageForm: string | null = null) => completeDrug({ id: 'cleanser', name: 'BIODERMA SEBIUM HYDRA CLEANSER', manufacturerName: naos, packSizeLabel: '200 Ml', dosageForm, strength: null, price: 1350, type: 'cosmetic' });
    const moisturiser = () => completeDrug({ id: 'moisturiser', name: 'BIODERMA SEBIUM HYDRA MOISTURISER', manufacturerName: naos, packSizeLabel: '40 Ml', dosageForm: 'Cream', strength: null, price: 1250, type: 'cosmetic' });
    const billLine = (productName: string, packSize: string) => ({ ...validDto().items[0], productName, manufacturer: 'BIODER', packSize, packUnitType: '', mrp: 1250 });

    it.each([null, 'Gel'])('offers no saved product for SEBIUM GEL MOUSSANT when only the hydra cleanser is saved (dosage form %p)', async (dosageForm) => {
      prisma.drug.findMany.mockResolvedValue([cleanser(dosageForm)]);
      const result = await service.suggestMasterMatches([billLine('SEBIUM GEL MOUSSANT', '200 Ml')], branchId);
      expect(result.matches[0]).toMatchObject({ candidates: [], recommendedAction: 'CREATE_NEW', matchLabel: 'Not in inventory' });
    });

    it('offers the hydra moisturiser for SEBIUM HYDRA CREAM and nothing for SEBIUM GEL MOUSSANT on the same bill', async () => {
      prisma.drug.findMany.mockResolvedValue([cleanser(), moisturiser()]);
      const result = await service.suggestMasterMatches([billLine('SEBIUM HYDRA CREAM', '40 Ml'), billLine('SEBIUM GEL MOUSSANT', '200 Ml')], branchId);
      expect(result.matches[0].candidates).toEqual([expect.objectContaining({ drug: expect.objectContaining({ id: 'moisturiser' }), mismatches: ['Product names differ'] })]);
      expect(result.matches[1]).toMatchObject({ candidates: [], recommendedAction: 'CREATE_NEW' });
    });
  });

  describe('a bill line that leaves off the brand of the saved product', () => {
    const suggest = async (productName: string, savedNames: string[]) => {
      prisma.drug.findMany.mockResolvedValue(savedNames.map(name => completeDrug({ id: name, name, manufacturerName: 'Naos Skin Care India Pvt Ltd', packSizeLabel: '', dosageForm: null, strength: null, price: 100, type: 'cosmetic' })));
      const result = await service.suggestMasterMatches([{ ...validDto().items[0], productName, manufacturer: 'BIODER', packSize: '', packUnitType: '' }], branchId);
      return result.matches[0];
    };
    const sebium = ['BIODERMA SEBIUM HYDRA CLEANSER', 'BIODERMA SEBIUM GEL MOUSSANT', 'BIODERMA SEBIUM HYDRA CREAM', 'BIODERMA SEBIUM GLOBAL'];

    it.each([
      ['SEBIUM GEL MOUSSANT NEW', 'BIODERMA SEBIUM GEL MOUSSANT', 'new'],
      ['SEBIUM GEL MOUSSNT IMPORTED', 'BIODERMA SEBIUM GEL MOUSSANT', 'imported'],
      ['SEBIUM HYDRA CRM SPECIAL', 'BIODERMA SEBIUM HYDRA CREAM', 'special'],
      ['SEBIUM GEL MOUSSANT SPECIAL OFFER', 'BIODERMA SEBIUM GEL MOUSSANT', 'special, offer'],
    ])('suggests its saved product for %s, still to be picked by the reviewer', async (billName, savedName, missing) => {
      const match = await suggest(billName, sebium);
      expect(match.candidates).toEqual([expect.objectContaining({ drug: expect.objectContaining({ name: savedName }), confidence: 'LOW', mismatches: ['Product names differ', `Not on the saved product: ${missing}`] })]);
      expect(match.recommendedAction).toBe('REVIEW_MATCHES');
    });

    it.each([
      ['the same number as the saved name', 'AVST 3 MOISTURISER NEW', ['ENVIRON AVST 3 MOISTURISER'], 'ENVIRON AVST 3 MOISTURISER'],
      ['a pack written after the name', 'SEBIUM GEL MOUSSANT NEW 200ML', sebium, 'BIODERMA SEBIUM GEL MOUSSANT'],
      ['an added word that only begins another saved brand', 'SEBIUM GEL MOUSSANT NEW', [...sebium, 'NEWBORN BABY LOTION'], 'BIODERMA SEBIUM GEL MOUSSANT'],
      ['a sale mark that another saved name carries only after a short first word', 'VOLUMISING SHAMPOO PUMP', ['DOVE VOLUMISING SHAMPOO', 'XL PUMP DISPENSER'], 'DOVE VOLUMISING SHAMPOO'],
    ])('suggests the saved product for a line with %s', async (_why, billName, savedNames, savedName) => {
      expect((await suggest(billName, savedNames)).candidates.map(candidate => candidate.drug.name)).toEqual([savedName]);
    });

    it.each([
      ['another product of the brand', 'SEBIUM GEL MOUSSANT NEW', ['BIODERMA SEBIUM HYDRA CLEANSER']],
      ['a serum where the cream is saved', 'SEBIUM HYDRA SERUM', ['BIODERMA SEBIUM HYDRA CREAM']],
      ['a cleanser where the cream is saved', 'SEBIUM HYDRA CLEANSER', ['BIODERMA SEBIUM HYDRA CREAM']],
      ['a line that adds two words', 'SEBIUM GLOBAL COVER FOUNDATION', ['BIODERMA SEBIUM GLOBAL']],
      ['a saved range name that does not say which product', 'SEBIUM GEL MOUSSANT', ['BIODERMA SEBIUM']],
      ['a line that prints another saved brand', 'BABY WASH CETAPHIL', ['AVEENO BABY WASH', 'CETAPHIL GENTLE SKIN CLEANSER']],
      ['a line that prints another saved brand, misread', 'BABY WASH CETAPHL', ['AVEENO BABY WASH', 'CETAPHIL GENTLE SKIN CLEANSER']],
      ['a line that prints another saved brand, badly misread', 'BABY WASH CETARL', ['AVEENO BABY WASH', 'CETAPHIL GENTLE SKIN CLEANSER']],
      ['a line with another number than the saved name', 'AVST 4 MOISTURISER NEW', ['ENVIRON AVST 3 MOISTURISER']],
      ['a line that prints a brand with no saved product', 'BABY WASH SEBAMED', ['CETAPHIL BABY WASH', 'CETAPHIL GENTLE SKIN CLEANSER']],
      ['a line that prints a brand with no saved product', 'SEBIUM GEL MOUSSANT SEBAMED', sebium],
      ['a line that prints a brand with no saved product', 'SEBIUM HYDRA CREAM NEUTROGENA', sebium],
      ['a line that prints a brand with no saved product', 'HYDRO BOOST WATER GEL ZYLORA', ['NEUTROGENA HYDRO BOOST WATER GEL']],
      ['a line that prints a brand with no saved product, after a print mark', 'BABY WASH NEW AVEENO', ['CETAPHIL BABY WASH']],
      ['a line that prints a saved brand spelled like a sale mark', 'VOLUMISING SHAMPOO PUMP', ['DOVE VOLUMISING SHAMPOO', 'PUMP SCALP THERAPY SHAMPOO']],
      ['a line that adds a variant word', 'SEBIUM GEL MOUSSANT LITE', sebium],
      ['a line that adds a word which can mean a bundle', 'SEBIUM GEL MOUSSANT COMBO', sebium],
      ['a line that repeats part of a saved word', 'NIACINAMIDE FACE SERUM SER', ['MINIMALIST NIACINAMIDE FACE SERUM']],
      ['a saved name with no brand and a line with another qualifier', 'SKIN CLEANSER DRY', ['OILY SKIN CLEANSER']],
    ])('offers nothing for %s: %s', async (_why, billName, savedNames) => {
      expect(await suggest(billName, savedNames)).toMatchObject({ candidates: [], recommendedAction: 'CREATE_NEW' });
    });
  });

  const sunscreen = () => completeDrug({ name: 'AKOSMA ECO-SCREEN SUNSCREEN', manufacturerName: 'Akosma', packSizeLabel: '50 ml', dosageForm: 'Gel', strength: null, price: 1099, type: 'cosmetic' });
  const freeLine = (productName: string) => ({ ...validDto().items[0], productName, manufacturer: '', packSize: 'NOS', packUnitType: 'Piece', quantityPurchased: 0, freeQuantity: 20, mrp: 0, purchaseRate: 1 });
  const learnedPick = { invoiceId: 'inv-1', slot: 's1', field: 'product', supplierGstin: '36ABCDE1234F1Z5', rawKey: 'akosma product bag|nos', rawValue: 'AKOSMA PRODUCT BAG',
    finalValue: 'AKOSMA ECO-SCREEN SUNSCREEN', drugId: 'drug-1', provenance: 'HUMAN_CORRECTED', origin: 'HUMAN_REVIEW', identitySnapshot: null, revokedAt: null, committedAt: new Date('2026-12-01T00:00:00Z') };

  it.each([
    'AKOSMA PROMO TOTE BAG',
    'AKOSMA AKOSMA PRODUCT BAG',
    'AKOSMA SOAP',
    'AKOSMA CASE',
    'AKOSMA SACHET',
  ])('offers no saved product that lacks a distinctive word of the bill line (%s), leaving the line to pick or create', async (productName) => {
    prisma.drug.findMany.mockResolvedValue([sunscreen()]);
    const result = await service.suggestMasterMatches([freeLine(productName)], branchId);
    expect(result.matches[0]).toMatchObject({ candidates: [], recommendedAction: 'CREATE_NEW', matchLabel: 'Not in inventory' });
  });

  describe('a saved product that is the same name written another way, or the bill line without a descriptor', () => {
    const saved = (name: string, packSizeLabel: string, overrides: any = {}) => completeDrug({ id: 'saved', name, manufacturerName: '', packSizeLabel, dosageForm: null, strength: null, price: 100, type: 'cosmetic', ...overrides });
    const suggest = async (productName: string, packSize: string, drug: any) => {
      prisma.drug.findMany.mockResolvedValue([drug]);
      const result = await service.suggestMasterMatches([{ ...validDto().items[0], productName, manufacturer: '', packSize, packUnitType: '' }], branchId, '36ABCDE1234F1Z5');
      return result.matches[0];
    };
    const differs = 'Product names differ';

    it.each([
      ['joined words', 'COSGLO NEWCREAM 30GM', '30 Gm', 'COSGLO NEW CREAM', '30 Gm', []],
      ['a name split in the wrong place', 'SEBA MEDCLEANSING BAR', '100 Gm', 'SEBAMED CLEANSING BAR', '100 Gm', []],
      ['spacing that moves letters across several words', 'DERMA FEEL S UNS CREEN GEL', '50 Gm', 'DERMA FEEL SUNSCREEN GEL', '50 Gm', []],
      ['a typo of a generic word', 'SEBIUM HYDRA CRAEM', '40 Ml', 'BIODERMA SEBIUM HYDRA MOISTURISER', '40 Ml', [differs, 'Not on the saved product: craem']],
      ['baume for balm', 'ATODERM INTENSIVE BAUME', '500 Ml', 'BIODERMA ATODERM INTENSIVE BALM', '500 Ml', [differs, 'Not on the saved product: baume']],
      ['moisturiser for moisturising', 'CETAPHIL MOISTURISER', '100 Ml', 'CETAPHIL MOISTURISING LOTION', '100 Ml', [differs, 'Not on the saved product: moisturiser']],
      ['moisturiser for moisturising, no bill pack', 'ENVIRON AVST 3 MOISTURISER', '', 'ENVIRON AVST 3 MOISTURISING CREAM', '50 Ml', [differs, 'Not on the saved product: moisturiser']],
      ['cleansing for cleanser', 'SEBIUM HYDRA CLEANSING', '40 Ml', 'BIODERMA SEBIUM HYDRA CLEANSER', '40 Ml', [differs, 'Not on the saved product: cleansing']],
      ['joined words and one more descriptor', 'COSGLO NEWCREAM ADVANCED 30GM', '30 Gm', 'COSGLO NEW CREAM', '30 Gm', [differs, 'Not on the saved product: newcream, advanced']],
      ['a split name and one more descriptor', 'SEBA MED CLEANSING BAR ADVANCED', '100 Gm', 'SEBAMED CLEANSING BAR', '100 Gm', [differs, 'Not on the saved product: med, advanced']],
    ])('still suggests the saved product for %s, with the same warnings as before', async (_why, billName, billPack, savedName, savedPack, mismatches) => {
      const match = await suggest(billName, billPack, saved(savedName, savedPack));
      expect(match.candidates).toEqual([expect.objectContaining({ drug: expect.objectContaining({ id: 'saved' }), sameName: false, mismatches })]);
      expect(match.recommendedAction).toBe('REVIEW_MATCHES');
    });

    it.each([
      ['COSGLO NEW 30GM CREAM', '30 Gm', 'COSGLO CREAM', '30 Gm', 'new'],
      ['BETADINE ANTISEPTIC SOLN', '100 Ml', 'BETADINE 5% SOLUTION', '100 Ml', 'antiseptic'],
      ['NEUTROGENA OIL FREE ACNE WASH', '175 Ml', 'NEUTROGENA ACNE WASH', '175 Ml', 'oil, free'],
      ['CETAPHIL MOISTURISER FOR DRY SKIN', '100 Ml', 'CETAPHIL MOISTURISER', '100 Ml', 'for, dry, skin'],
    ])('suggests the saved product that is the bill line %p without a descriptor, and names the descriptor', async (billName, billPack, savedName, savedPack, missing) => {
      const match = await suggest(billName, billPack, saved(savedName, savedPack));
      expect(match.candidates).toEqual([expect.objectContaining({ drug: expect.objectContaining({ id: 'saved' }), mismatches: [differs, `Not on the saved product: ${missing}`] })]);
    });

    it.each([
      ['reviewed name', () => prisma.inventoryItem.findMany.mockResolvedValue([{ name: 'SEBIUM GEL MOUSSANT', metadata: JSON.stringify({ nameNormalization: { version: 1, aliases: [] } }), drugs: [{ id: 'saved', branchId }] }])],
      ['learned from one earlier pick', () => { prisma.pharmacyPurchaseLearningExample = { findMany: jest.fn().mockResolvedValue([{ ...learnedPick, rawKey: 'sebium gel moussant|200ML', rawValue: 'SEBIUM GEL MOUSSANT', finalValue: 'BIODERMA SEBIUM HYDRA CLEANSER', drugId: 'saved' }]) }; }],
    ])('suggests a saved product that is known by the bill name as its %s, though its own name lacks a word of it', async (_source, arrange) => {
      arrange();
      const match = await suggest('SEBIUM GEL MOUSSANT 200ML', '200 Ml', saved('BIODERMA SEBIUM HYDRA CLEANSER', ''));
      expect(match.candidates).toEqual([expect.objectContaining({ drug: expect.objectContaining({ id: 'saved' }) })]);
    });

    it('offers nothing for SEBIUM GEL MOUSSANT when the saved product is only known by the shorter name SEBIUM GEL', async () => {
      prisma.inventoryItem.findMany.mockResolvedValue([{ name: 'SEBIUM GEL', metadata: JSON.stringify({ nameNormalization: { version: 1, aliases: [] } }), drugs: [{ id: 'saved', branchId }] }]);
      const match = await suggest('SEBIUM GEL MOUSSANT', '200 Ml', saved('BIODERMA SEBIUM HYDRA CLEANSER', '200 Ml'));
      expect(match).toMatchObject({ candidates: [], recommendedAction: 'CREATE_NEW' });
    });

    it.each([
      ['CETAPHIL BABY WASH', 'CETAPHIL GENTLE SKIN CLEANSER'],
      ['SEBIUM GEL MOUSSNT', 'BIODERMA SEBIUM HYDRA CLEANSER'],
      ['SEBIUM GEL MOUSSANT', 'BIODERMA SEBIUM'],
    ])('still offers nothing for %s against %s, which each name a word the other lacks', async (billName, savedName) => {
      const match = await suggest(billName, '200 Ml', saved(savedName, '200 Ml'));
      expect(match).toMatchObject({ candidates: [], recommendedAction: 'CREATE_NEW' });
    });
  });

  it.each([
    ['reviewed name', () => prisma.inventoryItem.findMany.mockResolvedValue([{ name: 'AKOSMA PRODUCT BAG', metadata: JSON.stringify({ nameNormalization: { version: 1, aliases: [] } }), drugs: [{ id: 'drug-1', branchId }] }])],
    ['learned from one earlier pick', () => { prisma.pharmacyPurchaseLearningExample = { findMany: jest.fn().mockResolvedValue([learnedPick]) }; }],
  ])('says which bill words the saved product lacks when the bill name is its %s', async (_source, arrange) => {
    arrange();
    prisma.drug.findMany.mockResolvedValue([sunscreen()]);
    const result = await service.suggestMasterMatches([freeLine('AKOSMA PRODUCT BAG')], branchId, '36ABCDE1234F1Z5');
    expect(result.matches[0].candidates[0]).toMatchObject({
      drug: expect.objectContaining({ name: 'AKOSMA ECO-SCREEN SUNSCREEN' }), sameName: false, searchMatch: expect.objectContaining({ kind: 'alias' }),
      mismatches: ['Product names differ', 'Not on the saved product: product, bag'], differences: [],
    });
  });

  it('adds no difference to a suggestion that matches more than the brand name', async () => {
    prisma.drug.findMany.mockResolvedValue([completeDrug({ name: 'Cetaphil Gentle Skin Cleanser', manufacturerName: 'Galderma', packSizeLabel: '125 ml', dosageForm: 'Lotion', strength: null, price: 699, type: 'cosmetic' })]);
    const result = await service.suggestMasterMatches([{ ...validDto().items[0], productName: 'CETAPHIL GNTL SKN CLNSR 125ML 1S', manufacturer: 'Galderma', packSize: '125 ml', mrp: 699 }], branchId);
    expect(result.matches[0].candidates[0]).toMatchObject({ confidence: 'LOW', differences: [] });
  });

  it('CR-15: rejects Moisturex to Abzorb confirmation before any catalogue or stock writes', async () => {
    prisma.drug.findFirst.mockResolvedValue(completeDrug({ name: 'Abzorb 1% Cream', packSizeLabel: 'tube of 15 gm Cream', type: 'allopathy', dosageForm: 'Cream', strength: '1%' }));
    prisma.drug.update.mockResolvedValue(completeDrug({ name: 'Abzorb 1% Cream' }));
    await expect(service.confirmMasterRecord({ action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING, drugId: 'drug-1', item: { ...validDto().items[0], productName: 'Moisturex Hydra Gel Cream', packSize: '50 ml' } }, branchId)).rejects.toMatchObject({ response: { code: 'PURCHASE_PRODUCT_MISMATCH', message: 'These look like different products. Confirm anyway?', mismatches: expect.arrayContaining(['Product names differ', 'Pack sizes or types differ']) } });
    expect(prisma.drug.update).not.toHaveBeenCalled();
    expect(prisma.auditLog.create).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it.each([
    [{ productName: 'Azithral 500 Tablet Plus', productKind: 'COSMETIC' }, {}, 'Product kinds differ'],
    [{ packSize: '50 ml' }, { packSizeLabel: '50 gm' }, 'Pack sizes or types differ'],
  ])('CR-15: guards kind mismatches between different names and pack mismatches even with identical names', async (lineChanges, drugChanges, reason) => {
    prisma.drug.findFirst.mockResolvedValue(completeDrug({ type: 'allopathy', ...drugChanges }));
    await expect(service.confirmMasterRecord({ action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING, drugId: 'drug-1', item: { ...validDto().items[0], ...lineChanges } as any }, branchId)).rejects.toMatchObject({ response: { mismatches: expect.arrayContaining([reason]) } });
    expect(prisma.drug.update).not.toHaveBeenCalled();
  });

  it('CR-15: audits original identity and explicit override without changing stock', async () => {
    const drug = completeDrug({ name: 'Abzorb 1% Cream', packSizeLabel: '15 gm', type: 'allopathy' });
    prisma.drug.findFirst.mockResolvedValue(drug);
    prisma.drug.update.mockResolvedValue(drug);
    const item = { ...validDto().items[0], productName: 'Moisturex Hydra Gel Cream', productKind: 'COSMETIC' as const, packSize: '50 ml' };
    const result = await service.confirmMasterRecord({ action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING, drugId: drug.id, item, mismatchAcknowledged: true }, branchId, userId);
    expect(result.linePatch.productName).toBe(drug.name);
    const audit = prisma.auditLog.create.mock.calls[0][0].data;
    expect(audit).toMatchObject({ entity: 'PurchaseProductMatch', userId, action: 'MATCH_CONFIRMED' });
    expect(JSON.parse(audit.oldValues)).toEqual({ branchId, item });
    expect(JSON.parse(audit.newValues)).toMatchObject({ mismatchAcknowledged: true, nameEvidence: false, mismatches: ['Product names differ', 'Product kinds differ', 'Not on the saved product: moisturex, hydra', 'Pack sizes or types differ'] });
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled();
  });

  it('CR-15: same normalized name is labelled Same product without a price or manufacturer boost', async () => {
    prisma.drug.findMany.mockResolvedValue([completeDrug({ manufacturerName: '' })]);
    const result = await service.suggestMasterMatches([{ ...validDto().items[0], manufacturer: '' }], branchId);
    expect(result.matches[0].matchLabel).toBe('Same product');
  });

  it('suggests nearest drug-master matches for OCR purchase lines', async () => {
    prisma.drug.findMany.mockResolvedValue([
      completeDrug({
        id: 'drug-1',
        name: 'Azithral 500mg Tablet',
        manufacturerName: 'Alembic Pharmaceuticals',
        packSizeLabel: 'Strip of 3',
      }),
      completeDrug({
        id: 'drug-2',
        name: 'Cetirizine 10mg Tablet',
        manufacturerName: 'Other Labs',
        packSizeLabel: 'Strip of 10',
      }),
    ]);

    const result = await service.suggestMasterMatches(
      [validDto().items[0]],
      branchId,
    );

    expect(prisma.drug.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId,
          isActive: true,
          isDiscontinued: false,
        }),
      }),
    );
    expect(result.matches[0]).toMatchObject({
      lineIndex: 0,
      recommendedAction: 'MATCH_EXISTING',
      candidates: [
        expect.objectContaining({
          drug: expect.objectContaining({ id: 'drug-1' }),
          confidence: expect.stringMatching(/HIGH|MEDIUM/),
        }),
      ],
    });
  });

  it('matches 20 OCR rows independently, excludes conflicting packs/strengths/forms and performs no writes', async () => {
    prisma.drug.findMany.mockResolvedValue([
      completeDrug({id:'five',name:'Folitrax 5mg Tablet',strength:'5mg',packSizeLabel:'10 Tablets'}),
      completeDrug({id:'different-strength',name:'Folitrax 10mg Tablet',strength:'10mg',packSizeLabel:'10 Tablets'}),
      completeDrug({id:'different-pack',name:'Folitrax 5mg Tablet',strength:'5mg',packSizeLabel:'5 Tablets'}),
      completeDrug({id:'different-form',name:'Folitrax 5mg Injection',dosageForm:'Injection',strength:'5mg',packSizeLabel:'10 Tablets'}),
    ]);
    const items=Array.from({length:20},(_,i)=>({...validDto().items[0],productName:'Folitrax 5mg Tab (DPC)',manufacturer:'',packSize:i%2?'5 Tablets':'10 Tablets',batchNumber:`B${i}`}));
    const before=JSON.stringify(items);
    const result=await service.suggestMasterMatches(items,branchId);
    expect(result.matches.map(m=>m.lineIndex)).toEqual(Array.from({length:20},(_,i)=>i));
    expect(result.matches.map(m=>m.candidates.map(c=>c.drug.id))).toEqual(Array.from({length:20},(_,i)=>[i%2?'different-pack':'five']));
    expect(result.matches[0].candidates[0].reasons).toContain('Search omitted supplier annotation (DPC); verify the original line');
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(prisma.drug.findMany).toHaveBeenCalledTimes(21);
    expect(JSON.stringify(items)).toBe(before);
    for(const entity of [prisma.drug,prisma.inventoryItem,prisma.pharmacyPurchaseInvoice,prisma.stockTransaction]) {
      for(const method of ['create','update','updateMany']) if(entity[method]) expect(entity[method]).not.toHaveBeenCalled();
    }
  });

  it('requests review of a weak candidate instead of recommending a new duplicate', async () => {
    prisma.drug.findMany.mockResolvedValue([completeDrug({name:'Tyrodin Cream',strength:'',dosageForm:'Cream',packSizeLabel:'20g'})]);
    const result=await service.suggestMasterMatches([{...validDto().items[0],productName:'Tyrodni Cream',manufacturer:'',packSize:''}],branchId);
    expect(result.matches[0].recommendedAction).toBe('REVIEW_MATCHES');
    expect(result.matches[0].candidates[0].confidence).toBe('LOW');
    expect(prisma.drug.create).not.toHaveBeenCalled();
  });

  it('reports exact incomplete catalogue fields before review without changing stock', async () => {
    prisma.drug.findMany.mockResolvedValue([completeDrug({ id: 'cosglo', name: 'Cosglo New Cream', packSizeLabel: '30 Gm', composition1: null, category: null, dosageForm: null, strength: null })]);
    const item = { ...validDto().items[0], productName: 'Cosglo New Cream', packSize: '30 Gm' };
    const result = await service.suggestMasterMatches([item], branchId);
    expect(result.matches[0].catalogueResolution).toEqual({ state: 'incomplete', product: expect.objectContaining({ id: 'cosglo', name: 'Cosglo New Cream', packSizeLabel: '30 Gm' }), missingFields: ['composition1', 'category', 'dosageForm', 'strength'] });
    await expect((service as any).resolvePurchaseLineDrug(prisma, { ...item, lineNumber: 1 }, branchId)).rejects.toMatchObject({ response: { code: 'PURCHASE_CATALOG_REVIEW_REQUIRED', reason: 'incomplete', missingFields: ['composition1', 'category', 'dosageForm', 'strength'] } });
    expect(prisma.drug.update).not.toHaveBeenCalled();
    expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('does not treat a complete fuzzy suggestion as exact readiness', async () => {
    prisma.drug.findMany.mockImplementation(({ where }: any) => where.name?.equals ? Promise.resolve([]) : Promise.resolve([completeDrug({ name: 'Tyrodin Cream', dosageForm: 'Cream', packSizeLabel: '20g' })]));
    const result = await service.suggestMasterMatches([{ ...validDto().items[0], productName: 'Tyrodni Cream', manufacturer: '', packSize: '' }], branchId);
    expect(result.matches[0].candidates).toHaveLength(1);
    expect(result.matches[0].catalogueResolution).toEqual({ state: 'missing' });
  });

  it.each([{ isActive: false, branchId }, { isActive: true, branchId: 'other-branch' }])('excludes inactive or other-branch exact records (%p)', async scope => {
    const product = completeDrug({ ...scope, isDiscontinued: false });
    prisma.drug.findMany.mockImplementation(({ where }: any) => Promise.resolve(where.branchId === product.branchId && where.isActive === product.isActive && where.isDiscontinued === product.isDiscontinued ? [product] : []));
    const result = await service.suggestMasterMatches(validDto().items, branchId);
    expect(result.matches[0].catalogueResolution).toEqual({ state: 'missing' });
    expect(prisma.drug.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ branchId: 'branch-1', isActive: true, isDiscontinued: false, name: { equals: 'Azithral 500 Tablet', mode: 'insensitive' } }) }));
    // The compact-name lookup runs only after that finds nothing, and loads its rows under the same scope.
    expect(prisma.$queryRaw).toHaveBeenCalledWith(expect.objectContaining({ values: expect.arrayContaining(['branch-1', 'Azithral 500 Tablet']) }));
    expect(prisma.drug.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ branchId: 'branch-1', isActive: true, isDiscontinued: false, id: { in: ['drug-1', 'drug-2'] } }) }));
  });

  describe('a saved name spaced differently from the invoice', () => {
    const cream = (id: string, name: string, overrides: any = {}) => completeDrug({ id, name, manufacturerName: 'Sidac Pharma', packSizeLabel: '100 g', type: 'cosmetic', category: 'Skin care', composition1: null, dosageForm: null, strength: null, ...overrides });
    const lineFor = (productName: string, packSize = '100 G') => ({ ...validDto().items[0], productName, manufacturer: '', packSize, packUnitType: 'Tube', hsnCode: '33049930', mrp: 499 });
    const resolution = async (drugs: any[], item: any) => (await service.suggestMasterMatches([item], branchId)).matches[0].catalogueResolution;
    // The saved products as the two lookups would load them: by the invoice name as written (main's query), or by the ids the compact-name lookup returned.
    const find = (drugs: any[]) => prisma.drug.findMany.mockImplementation(({ where }: any) => Promise.resolve(drugs.filter((drug: any) =>
      (where.id || drug.name.toLowerCase() === where.name?.equals?.toLowerCase())
      && (!where.manufacturerName || drug.manufacturerName.toLowerCase() === where.manufacturerName.equals.toLowerCase()))));
    const enriched = async (item: any) => { const draft = { items: [item] }; await (service as any).enrichKnownProducts(draft, branchId); return draft.items[0]; };

    it('is ready when the pack is the same', async () => {
      find([cream('spaced', 'Max Rich Yu Cream')]);
      expect(await resolution([], lineFor('MAXRICH YU CREAM'))).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'spaced' }) });
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lineFor('MAXRICH YU CREAM'), lineNumber: 1 }, branchId)).resolves.toMatchObject({ id: 'spaced' });
    });

    it.each([
      ['100 G', 'Tube of 100 g'], ['100 G', 'Jar of 100 grams'], ['100 G', '100 g tube'], ['100 G', 'Tube of 50 g'], ['100 G', '50 G'], ['100 G', '100 ml'], ['100 G', '2 x 100 g'],
      ['Tube of 100 g', '100 G'], ['5 mL ampoule', '5 mL vial'], ['5 mL', '5 mL vial'], ['.5 mL', '5 mL'], ['5 mL', '.5 mL'],
      ['Tube of １50 g', '150 g'], ['150 g', 'Tube of １50 g'], ['50 mL × ②', '50 mL'], ['² × 50 mL', '50 mL'], ['2 x 50 mL', '50 mL'], ['Source-pack 50 mL', '50 mL'],
    ])('does not read the invoice pack %p as the saved pack %p, because container words and spelling are part of the pack', async (packSize, packSizeLabel) => {
      find([cream('spaced', 'Max Rich Yu Cream', { packSizeLabel })]);
      expect(await resolution([], lineFor('MAXRICH YU CREAM', packSize))).toEqual({ state: 'missing' });
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lineFor('MAXRICH YU CREAM', packSize), lineNumber: 1 }, branchId)).rejects.toMatchObject({ response: { code: 'PURCHASE_CATALOG_REVIEW_REQUIRED', reason: 'missing' } });
      expect((await enriched(lineFor('MAXRICH YU CREAM', packSize))).packSize).toBe(packSize);
    });

    it('lets staff confirm it when the saved pack is worded differently, and then reads the corrected line as ready', async () => {
      const product = cream('spaced', 'Max Rich Yu Cream', { packSizeLabel: 'Tube of 100 g' });
      prisma.drug.findMany.mockResolvedValue([product]);
      const item = lineFor('MAXRICH YU CREAM');
      const [match] = (await service.suggestMasterMatches([item], branchId)).matches;
      expect(match.catalogueResolution).toEqual({ state: 'missing' });
      expect(match.candidates[0]).toMatchObject({ drug: expect.objectContaining({ id: 'spaced' }), mismatches: [] });
      prisma.drug.findFirst.mockResolvedValue(product);
      prisma.drug.update.mockResolvedValue(product);
      const confirmed = await service.confirmMasterRecord({ action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING, drugId: 'spaced', item }, branchId);
      expect(confirmed.linePatch).toMatchObject({ productName: 'Max Rich Yu Cream', manufacturer: 'Sidac Pharma', packSize: 'Tube of 100 g' });
      const patched = { ...item, ...confirmed.linePatch };
      expect((await service.suggestMasterMatches([patched], branchId)).matches[0].catalogueResolution).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'spaced' }) });
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...patched, lineNumber: 1 }, branchId)).resolves.toMatchObject({ id: 'spaced' });
    });

    it.each([
      ['an OCR-split decimal strength', 'Thyronorm 12 5 mcg', 'Thyronorm 125 mcg'],
      ['a fraction against a whole number', 'Syringe 1/2 mL', 'Syringe 12 mL'],
    ])('does not read %s as the product it collapses into', async (_label, invoiceName, savedName) => {
      find([cream('other', savedName, { packSizeLabel: '100 g' })]);
      expect(await resolution([], lineFor(invoiceName))).toEqual({ state: 'missing' });
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lineFor(invoiceName), lineNumber: 1 }, branchId)).rejects.toMatchObject({ response: { reason: 'missing' } });
    });

    it('prefers the product spelled exactly like the invoice over one that differs only in spacing', async () => {
      find([cream('spaced', 'Max Rich Yu Cream'), cream('literal', 'MaxRich Yu Cream')]);
      expect(await resolution([], lineFor('MAXRICH YU CREAM'))).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'literal' }) });
      await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lineFor('MAXRICH YU CREAM'), lineNumber: 1 }, branchId)).resolves.toMatchObject({ id: 'literal' });
    });

    it('uses a spacing variant when the spelled-exactly product has another pack', async () => {
      find([cream('spaced', 'Max Rich Yu Cream'), cream('literal', 'MaxRich Yu Cream', { packSizeLabel: '50 g' })]);
      expect(await resolution([], lineFor('MAXRICH YU CREAM'))).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'spaced' }) });
    });

    describe('whatever main matched is matched exactly as main did', () => {
      it('is ready on the spelled-exactly product with no maker, although a spacing variant of another maker also fits', async () => {
        find([cream('literal', 'Dermacare Cream', { manufacturerName: '' }), cream('variant', 'Derma Care Cream', { manufacturerName: 'Maker B' })]);
        expect(await resolution([], lineFor('DERMACARE CREAM'))).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'literal' }) });
        await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lineFor('DERMACARE CREAM'), lineNumber: 1 }, branchId)).resolves.toMatchObject({ id: 'literal' });
        expect((await enriched(lineFor('DERMACARE CREAM'))).manufacturer).toBe('');
      });

      it.each(['Folic Acid 400µg Tablet', 'Straße Soap', 'Beta Care Cream'])('takes what main\'s own name query returns for %p, without running the compact-name lookup or comparing the names again', async name => {
        prisma.drug.findMany.mockResolvedValue([cream('saved', name)]);
        await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lineFor(name), lineNumber: 1 }, branchId)).resolves.toMatchObject({ id: 'saved' });
        expect((await enriched(lineFor(name))).manufacturer).toBe('Sidac Pharma');
        expect(prisma.drug.findMany).toHaveBeenCalledTimes(2);
        expect(prisma.drug.findMany).toHaveBeenNthCalledWith(1, expect.objectContaining({ where: expect.objectContaining({ branchId, isActive: true, isDiscontinued: false, name: { equals: name, mode: 'insensitive' } }) }));
        expect(prisma.$queryRaw).not.toHaveBeenCalled();
      });

      it('is ready on the spelled-exactly product when a spacing variant belongs to another named maker', async () => {
        find([cream('a', 'Derma Care Cream', { manufacturerName: 'Maker A' }), cream('b', 'Dermacare Cream', { manufacturerName: 'Maker B' })]);
        expect(await resolution([], lineFor('DERMACARE CREAM'))).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'b' }) });
        expect((await enriched(lineFor('DERMACARE CREAM'))).manufacturer).toBe('Maker B');
      });
    });

    describe('the compact name rule applies only when main finds nothing', () => {
      const makers = () => [cream('a', 'Derma Care Cream', { manufacturerName: 'Maker A' }), cream('b', 'Dermacare Cream', { manufacturerName: 'Maker B' })];

      it('stays ambiguous across makers when the invoice names none and neither product is spelled like it', async () => {
        find(makers());
        expect(await resolution([], lineFor('DERMA  CARE CREAM'))).toEqual({ state: 'ambiguous' });
        await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lineFor('DERMA  CARE CREAM'), lineNumber: 1 }, branchId)).rejects.toMatchObject({ response: { reason: 'ambiguous' }, status: 409 });
        expect((await enriched(lineFor('DERMA  CARE CREAM'))).manufacturer).toBe('');
      });

      it.each([['Maker A', 'a'], ['Maker B', 'b']])('resolves the same line once the invoice names %s', async (manufacturer, id) => {
        find(makers());
        expect(await resolution([], { ...lineFor('DERMA  CARE CREAM'), manufacturer })).toEqual({ state: 'ready', product: expect.objectContaining({ id }) });
      });

      it('resolves a single product found only by the compact rule and copies its maker', async () => {
        find([makers()[0]]);
        expect(await resolution([], lineFor('DERMACARE CREAM'))).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'a' }) });
        expect((await enriched(lineFor('DERMACARE CREAM'))).manufacturer).toBe('Maker A');
      });
    });

    describe('a saved name with stray spaces', () => {
      it('is preferred as the spelled-exactly product in the compact set when the maker is the same', async () => {
        find([cream('trailing', 'Dermacare Cream '), cream('spaced', 'Derma Care Cream')]);
        expect(await resolution([], lineFor('DERMACARE CREAM'))).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'trailing' }) });
        await expect((service as any).resolvePurchaseLineDrug(prisma, { ...lineFor('DERMACARE CREAM'), lineNumber: 1 }, branchId)).resolves.toMatchObject({ id: 'trailing' });
      });

      it('is still ambiguous across makers when the invoice names none', async () => {
        find([cream('trailing', 'Dermacare Cream ', { manufacturerName: 'Maker A' }), cream('spaced', 'Derma Care Cream', { manufacturerName: 'Maker B' })]);
        expect(await resolution([], lineFor('DERMACARE CREAM'))).toEqual({ state: 'ambiguous' });
      });
    });

    it.each([
      ['two products spelled the same apart from case', [cream('a', 'MaxRich Yu Cream'), cream('b', 'MAXRICH YU CREAM')]],
      ['two spacing variants and none spelled exactly', [cream('a', 'Max Rich Yu Cream'), cream('b', 'Max  Rich Yu Cream')]],
    ])('keeps %s ambiguous', async (_label, drugs) => {
      find(drugs);
      expect(await resolution([], lineFor('MAXRICH YU CREAM'))).toEqual({ state: 'ambiguous' });
    });
  });

  describe('a saved product with the same name that is not exactly the bill line (#316, #318)', () => {
    const serum = (overrides: any = {}) => completeDrug({ id: 'rega', name: 'REGA-NP SERUM', manufacturerName: 'Rega Pharma', packSizeLabel: '30 ml', type: 'cosmetic', composition1: null, dosageForm: null, strength: null, category: 'Skin care', price: 559, ...overrides });
    const line = (overrides: any = {}) => ({ ...validDto().items[0], productName: 'REGA-NP SERUM', manufacturer: '', packSize: '30ML', packUnitType: 'Bottle', mrp: 559, ...overrides });
    const find = (drugs: any[]) => prisma.drug.findMany.mockImplementation(({ where }: any) => Promise.resolve(drugs.filter((drug: any) =>
      !where.manufacturerName || drug.manufacturerName.toLowerCase() === where.manufacturerName.equals.toLowerCase())));
    const matchFor = async (item: any) => (await service.suggestMasterMatches([item], branchId)).matches[0];

    it.each(['30ML', '30 ml', '30 Ml', '30 mL', ' 30 ML '])('reads the bill pack %p as the saved "30 ml" and is ready whatever kind the line carries', async packSize => {
      find([serum()]);
      expect((await matchFor(line({ packSize, productKind: 'MEDICINE' }))).catalogueResolution).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'rega' }) });
    });

    it.each([
      ['another pack', { packSize: '60ML' }, {}, 'Pack: bill 60ML, saved 30 ml'],
      ['a pack worded differently', { packSize: '30ML' }, { packSizeLabel: 'Bottle of 30 ml' }, 'Pack: bill 30ML, saved Bottle of 30 ml'],
      ['no saved pack', {}, { packSizeLabel: '' }, 'Pack: saved product has none recorded, bill says 30ML'],
      ['another maker', { manufacturer: 'Rega Labs' }, {}, 'Maker: bill Rega Labs, saved Rega Pharma'],
    ])('offers the same-name product, and says what differs, when it differs by %s', async (_label, lineChanges, drugChanges, difference) => {
      find([serum(drugChanges)]);
      const match = await matchFor(line(lineChanges));
      expect(match.catalogueResolution).toEqual({ state: 'missing' });
      expect(match.candidates[0]).toMatchObject({ drug: expect.objectContaining({ id: 'rega' }), sameName: true, differences: [difference] });
      expect(match.recommendedAction).not.toBe('CREATE_NEW');
      expect(match.matchLabel).not.toBe('Not in inventory');
    });

    it('does not hide the same-name product because the line carries another product kind', async () => {
      find([serum()]);
      const match = await matchFor(line({ packSize: '60ML', productKind: 'MEDICINE' }));
      expect(match.candidates[0]).toMatchObject({ drug: expect.objectContaining({ id: 'rega', productKind: 'COSMETIC' }), sameName: true, mismatches: ['Pack sizes or types differ'] });
    });

    it('still hides a product with a different name and kind', async () => {
      find([serum({ name: 'REGA-NP SERUM PLUS' })]);
      const match = await matchFor(line({ productKind: 'MEDICINE' }));
      expect(match.candidates).toEqual([]);
    });

    it('lets staff use a same-name product whose kind differs from the line without an acknowledgement', async () => {
      prisma.drug.findFirst.mockResolvedValue(serum());
      prisma.drug.update.mockResolvedValue(serum());
      const item = line({ productKind: 'MEDICINE', packSize: '30 ml' });
      const confirmed = await service.confirmMasterRecord({ action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING, drugId: 'rega', item }, branchId, userId);
      expect(confirmed.linePatch).toMatchObject({ productName: 'REGA-NP SERUM', manufacturer: 'Rega Pharma', packSize: '30 ml' });
      expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
      expect(prisma.inventoryItem.update).not.toHaveBeenCalled();
    });

    it('still asks before using a same-name product whose pack really differs', async () => {
      prisma.drug.findFirst.mockResolvedValue(serum());
      await expect(service.confirmMasterRecord({ action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING, drugId: 'rega', item: line({ packSize: '60ML' }) }, branchId, userId))
        .rejects.toMatchObject({ response: { code: 'PURCHASE_PRODUCT_MISMATCH', mismatches: ['Pack sizes or types differ'] } });
      expect(prisma.drug.update).not.toHaveBeenCalled();
    });

    it('lists the bill maker\'s same-name product first when only another maker\'s pack reads like the bill pack', async () => {
      find([serum({ id: 'labs', manufacturerName: 'Rega Labs', packSizeLabel: 'Bottle of 30 ml' }), serum({ id: 'pharma' })]);
      const match = await matchFor(line({ manufacturer: 'Rega Labs' }));
      expect(match.candidates.map((candidate: any) => candidate.drug.id)).toEqual(['labs', 'pharma']);
      expect(match.candidates[0]).toMatchObject({ sameName: true, differences: ['Pack: bill 30ML, saved Bottle of 30 ml'] });
      expect(match.candidates[1]).toMatchObject({ sameName: true, differences: ['Maker: bill Rega Labs, saved Rega Pharma'] });
    });

    it('keeps the bill maker\'s product ahead when the other maker\'s pack is worded like the bill and its own differs', async () => {
      find([serum({ id: 'labs', manufacturerName: 'Rega Labs', packSizeLabel: '60 ml' }), serum({ id: 'pharma' })]);
      const match = await matchFor(line({ manufacturer: 'Rega Labs' }));
      expect(match.candidates.map((candidate: any) => candidate.drug.id)).toEqual(['labs', 'pharma']);
    });

    it('still hides a same-name product of the same maker whose pack differs when another of that maker fits', async () => {
      find([serum({ id: 'fits', manufacturerName: 'Rega Labs' }), serum({ id: 'other-pack', manufacturerName: 'Rega Labs', packSizeLabel: '60 ml' })]);
      const match = await matchFor(line({ manufacturer: 'Rega Labs' }));
      expect(match.catalogueResolution).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'fits' }) });
      expect(match.candidates.map((candidate: any) => candidate.drug.id)).toEqual(['fits']);
    });

    describe('a saved product with no pack recorded', () => {
      const blank = (overrides: any = {}) => serum({ packSizeLabel: '', ...overrides });
      const confirm = (item: any, canEditProduct?: boolean) => service.confirmMasterRecord({ action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING, drugId: 'rega', item }, branchId, userId, canEditProduct);

      it('is not written to when staff use it; the line carries the choice to the bill save', async () => {
        prisma.drug.findFirst.mockResolvedValue(blank());
        prisma.drug.update.mockResolvedValue(blank());
        const confirmed = await confirm(line({ packSize: '20', packUnitType: 'GM' }), true);
        expect(confirmed.linePatch).toMatchObject({ productName: 'REGA-NP SERUM', manufacturer: 'Rega Pharma', packSize: '20', packUnitType: 'GM', recordPackOnProduct: 'rega' });
        for (const [call] of prisma.drug.update.mock.calls) expect(call.data).not.toHaveProperty('packSizeLabel');
        expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
      });

      it('cannot be used by a role that may not edit products', async () => {
        prisma.drug.findFirst.mockResolvedValue(blank());
        await expect(confirm(line(), false)).rejects.toBeInstanceOf(ForbiddenException);
        await expect(confirm(line())).rejects.toBeInstanceOf(ForbiddenException);
        expect(prisma.drug.update).not.toHaveBeenCalled();
        expect(prisma.auditLog.create).not.toHaveBeenCalled();
      });

      it('needs no product-edit permission when the saved pack is recorded', async () => {
        prisma.drug.findFirst.mockResolvedValue(serum());
        prisma.drug.update.mockResolvedValue(serum());
        const confirmed = await confirm(line({ packSize: '30 ml' }), false);
        expect(confirmed.linePatch).not.toHaveProperty('recordPackOnProduct');
      });

      it('reads the line as ready only while it carries the choice of that product', async () => {
        find([blank()]);
        prisma.drug.findFirst.mockResolvedValue(blank());
        const bill = line({ packSize: '20', packUnitType: 'GM' });
        expect((await matchFor(bill)).catalogueResolution).toEqual({ state: 'missing' });
        expect((await matchFor({ ...bill, recordPackOnProduct: 'rega' })).catalogueResolution).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'rega' }) });
        prisma.drug.findFirst.mockResolvedValue(blank({ name: 'REGA-NP SERUM PLUS' }));
        expect((await matchFor({ ...bill, recordPackOnProduct: 'rega' })).catalogueResolution).toEqual({ state: 'missing' });
        find([serum({ packSizeLabel: '60 ml' })]);
        prisma.drug.findFirst.mockResolvedValue(null);
        expect((await matchFor({ ...bill, recordPackOnProduct: 'rega' })).catalogueResolution).toEqual({ state: 'missing' });
      });

      describe.each([['createDraft'], ['updateDraft']])('when the bill is saved with %s', operation => {
        const chosen = (overrides: any = {}) => ({ ...validDto(), items: [{ ...validDto().items[0], productName: 'REGA-NP SERUM', manufacturer: 'Rega Pharma', packSize: '20', packUnitType: 'GM', recordPackOnProduct: 'rega', ...overrides }] });
        const save = (dto: any, canEditProduct: boolean) => operation === 'createDraft'
          ? service.createDraft(dto, branchId, userId, false, undefined, canEditProduct)
          : service.updateDraft('purchase-1', { ...dto, expectedUpdatedAt }, branchId, userId, false, canEditProduct);
        beforeEach(() => {
          prisma.drug.updateMany = jest.fn().mockResolvedValue({ count: 1 });
          prisma.drug.findFirst.mockResolvedValue(blank());
          prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
          const stored = ({ data }: any) => ({ id: 'purchase-1', ...data, items: (data.items.create as any[]).map((item, index) => ({ id: `item-${index}`, ...item })) });
          prisma.pharmacyPurchaseInvoice.create.mockImplementation(async (args: any) => stored(args));
          prisma.pharmacyPurchaseInvoice.update.mockImplementation(async (args: any) => stored(args));
        });

        it('records a pack that reads as the bill pack, in the same transaction', async () => {
          await save(chosen(), true);
          expect(prisma.$transaction).toHaveBeenCalledTimes(1);
          expect(prisma.drug.updateMany).toHaveBeenCalledWith({ where: expect.objectContaining({ id: 'rega', branchId, isActive: true, isDiscontinued: false }), data: { packSizeLabel: '20 GM' } });
          expect(prisma.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({ entity: 'PurchaseProductMatch', entityId: 'rega', action: 'PACK_RECORDED', userId }) });
          expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
        });

        it('refuses, before any write, for a role that may not edit products', async () => {
          await expect(save(chosen(), false)).rejects.toBeInstanceOf(ForbiddenException);
          expect(prisma.drug.updateMany).not.toHaveBeenCalled();
          expect(prisma.pharmacyPurchaseInvoice.create).not.toHaveBeenCalled();
          expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
        });

        it.each([
          ['a product that has a pack by now', () => prisma.drug.findFirst.mockResolvedValue(serum())],
          ['a product that is gone', () => prisma.drug.findFirst.mockResolvedValue(null)],
          ['a line renamed after the choice', () => prisma.drug.findFirst.mockResolvedValue(blank({ name: 'REGA-NP SERUM PLUS' }))],
        ])('leaves the catalogue alone for %s', async (_label, arrange) => {
          arrange();
          await save(chosen(), true);
          expect(prisma.drug.updateMany).not.toHaveBeenCalled();
        });

        it('writes nothing for a bill that names no product choice', async () => {
          await save(chosen({ recordPackOnProduct: undefined }), true);
          expect(prisma.drug.updateMany).not.toHaveBeenCalled();
        });
      });
    });
  });

  it('keeps duplicate exact products ambiguous independently of ranked suggestions', async () => {
    prisma.drug.findMany.mockImplementation(({ where }: any) => Promise.resolve(where.name?.equals ? [completeDrug(), completeDrug({ id: 'duplicate' })] : [completeDrug()]));
    const result = await service.suggestMasterMatches(validDto().items, branchId);
    expect(result.matches[0].candidates).toHaveLength(1);
    expect(result.matches[0].catalogueResolution).toEqual({ state: 'ambiguous' });
    await expect((service as any).resolvePurchaseLineDrug(prisma, validDto().items[0], branchId)).rejects.toMatchObject({ response: { reason: 'ambiguous' }, status: 409 });
  });

  it.each(['cosmetic', 'consumable'])('uses existing %s requirements and carries the exact product even outside suggestions', async type => {
    const product = completeDrug({ type, composition1: null, dosageForm: null, strength: null, category: 'Skin care' });
    prisma.drug.findMany.mockImplementation(({ where }: any) => Promise.resolve(where.name?.equals ? [product] : []));
    const result = await service.suggestMasterMatches(validDto().items, branchId);
    expect(result.matches[0].candidates).toEqual([]);
    expect(result.matches[0].catalogueResolution).toEqual({ state: 'ready', product: expect.objectContaining({ id: 'drug-1', category: 'Skin care', composition1: null }) });
    expect(await (service as any).resolvePurchaseLineDrug(prisma, validDto().items[0], branchId)).toEqual(product);
  });

  it('updates an existing drug master only after a confirmed OCR match', async () => {
    const item = {
      ...validDto().items[0],
      productName: 'Azithral 500 Tablet',
      manufacturer: 'Alembic',
      mrp: 120,
    };
    prisma.drug.findFirst.mockResolvedValue(
      completeDrug({
        id: 'drug-1',
        name: 'Azithral 500mg Tablet',
        price: 78,
        manufacturerName: 'Alembic Pharmaceuticals',
      }),
    );
    prisma.drug.update.mockResolvedValue(
      completeDrug({
        id: 'drug-1',
        name: 'Azithral 500mg Tablet',
        price: 120,
        manufacturerName: 'Alembic Pharmaceuticals',
      }),
    );

    const result = await service.confirmMasterRecord(
      {
        action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING,
        drugId: 'drug-1',
        mismatchAcknowledged: true,
        item,
      },
      branchId,
    );

    expect(prisma.drug.update).toHaveBeenCalledWith({
      where: { id: 'drug-1' },
      data: { price: 120 },
    });
    expect(prisma.drug.create).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING,
      drug: expect.objectContaining({ id: 'drug-1', price: 120 }),
      linePatch: expect.objectContaining({
        productName: 'Azithral 500mg Tablet',
        manufacturer: 'Alembic Pharmaceuticals',
        packSize: 'Strip of 3',
        mrp: 120,
      }),
    });
  });

  it('creates a new drug master only after an explicit OCR create confirmation', async () => {
    const item = {
      ...validDto().items[0],
      productName: 'Newcold Syrup 60ml',
      manufacturer: 'New Labs',
      packSize: 'Bottle of 60ml',
      packUnitType: 'Bottle',
      mrp: 95,
    };
    prisma.drug.findFirst.mockResolvedValue(null);
    prisma.drug.create.mockImplementation(({ data }: any) =>
      Promise.resolve({ id: 'drug-new', ...data }),
    );

    const result = await service.confirmMasterRecord(
      {
        action: PharmacyPurchaseMasterActionDto.CREATE_NEW,
        item,
        catalog: { productKind: 'MEDICINE', composition1: 'Test ingredient', category: 'Test category', dosageForm: 'Syrup', strength: '1mg/ml', requiresPrescription: true },
      },
      branchId,
    );

    expect(prisma.drug.update).not.toHaveBeenCalled();
    expect(prisma.drug.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId,
          name: 'Newcold Syrup 60ml',
          manufacturerName: 'New Labs',
          price: 95,
          packSizeLabel: 'Bottle of 60ml',
          category: 'Test category',
          isActive: true,
          isDiscontinued: false,
        }),
      }),
    );
    expect(result).toMatchObject({
      action: PharmacyPurchaseMasterActionDto.CREATE_NEW,
      drug: expect.objectContaining({ id: 'drug-new', name: 'Newcold Syrup 60ml' }),
    });
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('rejects malformed drug-master confirmation payloads without mutation', async () => {
    await expect(
      service.confirmMasterRecord(
        {
          action: PharmacyPurchaseMasterActionDto.MATCH_EXISTING,
          drugId: 'drug-1',
        } as any,
        branchId,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.drug.update).not.toHaveBeenCalled();
    expect(prisma.drug.create).not.toHaveBeenCalled();
  });

  it('rejects stock commit unless the purchase invoice is reviewed', async () => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(
      reviewedInvoice({ status: 'DRAFT' }),
    );

    await expect(
      service.commitStock('purchase-1', branchId, userId),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.pharmacyPurchaseInvoice.updateMany).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('refuses to post stock for a reviewed line without a positive MRP', async () => {
    const invoice = reviewedInvoice();
    invoice.items[0].mrp = 0;
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValueOnce(invoice);
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.drug.findMany.mockResolvedValue([completeDrug()]);

    await expect(
      service.commitStock('purchase-1', branchId, userId),
    ).rejects.toThrow(/mrp is required/);

    expect(prisma.pharmacyPurchaseInvoice.updateMany).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('blocks stock commit when product master is missing', async () => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValueOnce(
      reviewedInvoice(),
    );
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.drug.findMany.mockResolvedValue([]);

    await expect(
      service.commitStock('purchase-1', branchId, userId),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.inventoryItem.create).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('CR-15: processing Moisturex creates its own stock without updating Abzorb', async () => {
    const invoice = reviewedInvoice();
    Object.assign(invoice.items[0], { productName: 'Moisturex Hydra Gel Cream', packSize: '50 ml', packUnitType: 'Tube', manufacturer: 'Sun Pharma' });
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValueOnce(invoice).mockResolvedValueOnce({ ...invoice, status: 'STOCK_COMMITTED' });
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.drug.findMany.mockImplementation(async ({ where }: any) => {
      expect(where.name.equals).toBe('Moisturex Hydra Gel Cream');
      return [completeDrug({ id: 'moisturex', name: 'Moisturex Hydra Gel Cream', packSizeLabel: '50 ml', type: 'cosmetic', category: 'Cosmetic' })];
    });
    prisma.inventoryItem.findMany.mockImplementation(async ({ where }: any) => { expect(where.drugs.some.id).toBe('moisturex'); return []; });
    prisma.inventoryItem.create.mockResolvedValue({ id: 'moisturex-stock' });
    await service.commitStock('purchase-1', branchId, userId);
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ itemId: 'moisturex-stock' }) }));
  });

  it('commits reviewed purchase stock into an existing batch exactly once', async () => {
    const invoice = reviewedInvoice();
    const committedAt = new Date('2026-03-02T10:00:00.000Z');
    prisma.pharmacyPurchaseInvoice.findFirst
      .mockResolvedValueOnce(invoice)
      .mockResolvedValueOnce({
        ...invoice,
        status: 'STOCK_COMMITTED',
        stockCommittedAt: committedAt,
        stockCommittedBy: userId,
      });
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.drug.findMany.mockResolvedValue([completeDrug()]);
    prisma.inventoryItem.findMany.mockResolvedValue([
      {
        id: 'inventory-1',
        currentStock: 10,
        unit: 'STRIPS',
        minStockLevel: 5,
        reorderLevel: null,
        expiryDate: new Date(2027, 11, 31, 23, 59, 59, 999),
        mrp: 78,
        status: 'ACTIVE',
      },
    ]);
    prisma.inventoryItem.update.mockResolvedValue({ id: 'inventory-1' });
    prisma.stockTransaction.create.mockResolvedValue({});

    const result = await service.commitStock('purchase-1', branchId, userId);

    expect(result.status).toBe('STOCK_COMMITTED');
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled();
    expect(prisma.inventoryItem.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'inventory-1' },
        data: expect.objectContaining({
          currentStock: { increment: 22 },
          stockStatus: 'IN_STOCK',
        }),
      }),
    );
    expect(prisma.stockTransaction.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId,
          userId,
          itemId: 'inventory-1',
          type: 'PURCHASE',
          quantity: 22,
          unitPrice: 50,
          totalAmount: 1100,
          batchNumber: 'AZT2401',
          supplier: 'Linae Distributors',
        }),
      }),
    );
    expect(
      prisma.stockTransaction.create.mock.calls[0][0].data.notes,
    ).toContain('purchased 20, free 2');
  });

  it('creates a new inventory batch when no matching active batch exists', async () => {
    const invoice = reviewedInvoice();
    prisma.pharmacyPurchaseInvoice.findFirst
      .mockResolvedValueOnce(invoice)
      .mockResolvedValueOnce({ ...invoice, status: 'STOCK_COMMITTED' });
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.drug.findMany.mockResolvedValue([completeDrug()]);
    prisma.inventoryItem.findMany.mockResolvedValue([]);
    prisma.inventoryItem.create.mockResolvedValue({ id: 'inventory-new' });
    prisma.stockTransaction.create.mockResolvedValue({});

    const result = await service.commitStock('purchase-1', branchId, userId);

    expect(result.committedItems).toEqual([
      expect.objectContaining({
        drugId: 'drug-1',
        inventoryItemId: 'inventory-new',
        quantityCommitted: 22,
      }),
    ]);
    expect(prisma.inventoryItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          branchId,
          name: 'Azithral 500 Tablet',
          type: 'MEDICINE',
          category: 'Antibiotic',
          currentStock: 22,
          unit: 'STRIPS',
          stockStatus: 'IN_STOCK',
          drugs: { connect: { id: 'drug-1' } },
        }),
      }),
    );
  });

  it.each([
    ['Pack', '30ML', 'PACKS'],
    ['Tube', '30ML', 'TUBES'],
    ['Vial', '10ML', 'VIALS'],
    ['Ampoule', '2ML', 'AMPOULES'],
    ['Syringe', '1ML', 'SYRINGES'],
    ['Box', '50GM', 'BOXES'],
    ['Kit', '30ML', 'KITS'],
    ['Bottle', '50GM', 'BOTTLES'],
    ['Strip', "10'S", 'STRIPS'],
    ['Piece', '30ML', 'PIECES'],
  ])('posts the declared %s unit for %s without reinterpreting content size', async (packUnitType, packSize, unit) => {
    const invoice = reviewedInvoice();
    Object.assign(invoice.items[0], { packUnitType, packSize, quantityPurchased: 6, freeQuantity: 3 });
    prisma.pharmacyPurchaseInvoice.findFirst
      .mockResolvedValueOnce(invoice)
      .mockResolvedValueOnce({ ...invoice, status: 'STOCK_COMMITTED' });
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.drug.findMany.mockResolvedValue([{ ...completeDrug(), packSizeLabel: packSize }]);
    prisma.inventoryItem.findMany.mockResolvedValue([]);
    prisma.inventoryItem.create.mockResolvedValue({ id: 'inventory-new' });

    await service.commitStock('purchase-1', branchId, userId);

    expect(prisma.inventoryItem.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ unit, packUnit: packUnitType, currentStock: 9 }),
    }));
    expect(prisma.stockTransaction.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ quantity: 9 }),
    }));
  });

  const U = undefined;
  type PackRow = [label: string, strip: number | undefined, box: number | undefined, tablet: number | undefined, tube: number | undefined, bottle: number | undefined];
  const packSizeMatrix: PackRow[] = [
    ['10', 10, 10, 10, 10, 10],
    ['30S', 30, 30, 30, 30, 30],
    ['1x10', 10, 10, 1, 1, 1],
    ['1*10', 10, 10, 1, 1, 1],
    ['1 x 10', 10, 10, 1, 1, 1],
    ['1×10', 10, 10, 1, 1, 1],
    ['1x10 tablets', 10, 10, 1, 1, 1],
    ['1X15', 15, 15, 1, 1, 1],
    ['2x10', 10, 20, 2, 2, 2],
    ['3x10x1', U, U, 3, 3, 3],
    ['10x1', U, 10, 10, 10, 10],
    ['10x10', 10, 100, 10, 10, 10],
    ['1x1', 1, 1, 1, 1, 1],
    ["10's", 10, 10, 10, 10, 10],
    ['Strip of 10', 10, 10, 10, 10, 10],
    ['10 tablets', 10, 10, 10, 10, 10],
    ['100ml', 100, 100, 100, 100, 100],
    ['15gm', 15, 15, 15, 15, 15],
    ['60 caps', 60, 60, 60, 60, 60],
    ['1x15gm', U, U, 1, 1, 1],
    ['1x100ml', U, U, 1, 1, 1],
    ['5x2ml', U, U, 5, 5, 5],
  ];
  const stockUnits = [['Strip', 'STRIPS'], ['Box', 'BOXES'], ['Tablet', 'PIECES'], ['Tube', 'TUBES'], ['Bottle', 'BOTTLES']] as const;

  it.each(
    packSizeMatrix.flatMap(([label, ...counts]) =>
      stockUnits.map(([declared, unit], index) => [label, declared, unit, counts[index]] as const),
    ),
  )('stores pack %s received as a %s (%s) with %s units per stock unit', async (packSize, packUnitType, unit, units) => {
    const invoice = reviewedInvoice();
    Object.assign(invoice.items[0], { packUnitType, packSize });
    prisma.pharmacyPurchaseInvoice.findFirst
      .mockResolvedValueOnce(invoice)
      .mockResolvedValueOnce({ ...invoice, status: 'STOCK_COMMITTED' });
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.drug.findMany.mockResolvedValue([{ ...completeDrug(), packSizeLabel: packSize }]);
    prisma.inventoryItem.findMany.mockResolvedValue([]);
    prisma.inventoryItem.create.mockResolvedValue({ id: 'inventory-new' });

    await service.commitStock('purchase-1', branchId, userId);

    const { data } = prisma.inventoryItem.create.mock.calls[0][0];
    expect({ unit: data.unit, packSize: data.packSize }).toEqual({ unit, packSize: units });
  });

  it.each([
    ['syrup', 'Bottle', '60'], ['Syrup', 'Bottle', '60'], ['SYP', 'Bottle', '60'], ['btl', 'Bottle', '60'], ['Bottle(s)', 'Bottle', '60'],
    ['Bottles', 'Bottle', '60'], ['bottle', 'Bottle', '60'], ['Tablet', 'Piece', 'Strip of 10'], ['capsules', 'Piece', '10'], ['amp', 'Ampoule', '2ML'],
    ['ML', 'ML', '60ML'],
  ])('stores a new batch declared as %p under the %p label', async (packUnitType, label, packSize) => {
    const invoice = reviewedInvoice();
    Object.assign(invoice.items[0], { packUnitType, packSize });
    prisma.pharmacyPurchaseInvoice.findFirst
      .mockResolvedValueOnce(invoice)
      .mockResolvedValueOnce({ ...invoice, status: 'STOCK_COMMITTED' });
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.drug.findMany.mockResolvedValue([{ ...completeDrug(), packSizeLabel: packSize }]);
    prisma.inventoryItem.findMany.mockResolvedValue([]);
    prisma.inventoryItem.create.mockResolvedValue({ id: 'inventory-new' });

    await service.commitStock('purchase-1', branchId, userId);

    expect(prisma.inventoryItem.create.mock.calls[0][0].data.packUnit).toBe(label);
    expect(invoice.items[0].packUnitType).toBe(packUnitType);
  });

  it.each([
    ['Bottle', 'syrup', 'Bottle'], ['SYP', 'Bottle', 'SYP'], ['bottle', 'Bottles', 'bottle'],
    [null, 'SYP', 'Bottle'], ['ML', 'Bottle', 'Bottle'], ['Bottle', 'ML', 'ML'],
  ])('re-delivering a batch labelled %p as %p leaves it labelled %p', async (existing, packUnitType, label) => {
    const invoice = reviewedInvoice();
    Object.assign(invoice.items[0], { packUnitType, packSize: '60ML' });
    prisma.pharmacyPurchaseInvoice.findFirst
      .mockResolvedValueOnce(invoice)
      .mockResolvedValueOnce({ ...invoice, status: 'STOCK_COMMITTED' });
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.drug.findMany.mockResolvedValue([{ ...completeDrug(), packSizeLabel: '60ML' }]);
    prisma.inventoryItem.findMany.mockResolvedValue([{
      id: 'bottle-batch', currentStock: 9, unit: 'BOTTLES', packUnit: existing, status: 'ACTIVE',
      expiryDate: new Date(2027, 11, 31, 23, 59, 59, 999), mrp: 78,
    }]);
    prisma.inventoryItem.update.mockResolvedValue({ id: 'bottle-batch' });

    await service.commitStock('purchase-1', branchId, userId);

    expect(prisma.inventoryItem.create).not.toHaveBeenCalled();
    expect(prisma.inventoryItem.update.mock.calls[0][0].data.packUnit).toBe(label);
  });

  it('rejects a strip line for a batch counted as single units instead of relabelling or adding stock', async () => {
    const invoice = reviewedInvoice();
    Object.assign(invoice.items[0], { packUnitType: 'Strip', packSize: '30ML' });
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(invoice);
    prisma.pharmacyPurchaseInvoice.updateMany.mockResolvedValue({ count: 1 });
    prisma.drug.findMany.mockResolvedValue([{ ...completeDrug(), packSizeLabel: '30ML' }]);
    prisma.inventoryItem.findMany.mockResolvedValue([{
      id: 'legacy-batch', currentStock: 9, unit: 'BOTTLES', status: 'ACTIVE',
      expiryDate: new Date(2027, 11, 31, 23, 59, 59, 999), mrp: 78,
    }]);

    await expect(service.commitStock('purchase-1', branchId, userId)).rejects.toThrow('batch AZT2401 is already in stock counted as Bottle/Tube, but this line says Strip');
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled();
    expect(prisma.inventoryItem.update).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  describe('a line counted in another stock unit than the batch it would add to (#395)', () => {
    const savedBatch = (unit: string, overrides: any = {}) => ({ id: 'saved-batch', currentStock: 9, unit, status: 'ACTIVE',
      expiryDate: new Date(2027, 11, 31, 23, 59, 59, 999), mrp: 78, ...overrides });
    const review = async (units: string[], saved: any[]) => {
      const line = reviewedInvoice().items[0];
      const draft = reviewedInvoice({ status: 'DRAFT', items: units.map((packUnitType, index) => ({ ...line, id: `item-${index + 1}`, lineNumber: index + 1, packUnitType })) });
      prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(draft);
      prisma.pharmacyPurchaseInvoice.update.mockImplementation(({ data }: any) => ({ ...draft, ...data }));
      prisma.drug.findMany.mockResolvedValue([completeDrug()]);
      prisma.inventoryItem.findMany.mockResolvedValue(saved);
      return service.markReviewed('purchase-1', { expectedUpdatedAt }, branchId, userId);
    };
    const refusal = async (units: string[], saved: any[]) => {
      const failure = await review(units, saved).catch(error => error);
      expect(failure).toBeInstanceOf(BadRequestException);
      expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
      return failure.getResponse();
    };

    const advice = 'If it does not, or that unit is wrong, do not add stock; report it. If the review is already saved, reopen it first.';

    it('stops review, naming every such line, both units and what to change', async () => {
      const response = await refusal(['Strip', 'Strip'], [savedBatch('BOTTLES')]);
      const facts = [1, 2].map(line => `Line ${line}: batch AZT2401 is already in stock counted as Bottle/Tube, but this line says Strip. Change line ${line}'s stock unit to Bottle/Tube if that is what its quantity counts.`);
      expect(response).toMatchObject({ code: 'PURCHASE_REVIEW_REQUIRED', message: `${facts.join(' ')} ${advice}` });
      expect(response.issues).toEqual(facts.map((fact, index) => ({ lineNumber: index + 1, field: 'packUnitType', message: `${fact} ${advice}` })));
    });

    it('stops review when two lines of one new batch use different units', async () => {
      const response = await refusal(['Tube', 'Strip'], []);
      expect(response.issues).toEqual([{ lineNumber: 2, field: 'packUnitType',
        message: `Line 2: batch AZT2401 is Bottle/Tube on line 1 but Strip on this line. Change line 2's stock unit to Bottle/Tube if that is what its quantity counts. ${advice}` }]);
    });

    it.each([
      ['the saved batch uses the same unit', ['Tube'], 'TUBES', {}],
      ['the saved batch is another single unit', ['Tube'], 'PACKS', {}],
      ['two lines of one new batch name different single units', ['Tube', 'Bottle'], undefined, {}],
      ['the saved stock is another batch by MRP', ['Strip'], 'BOTTLES', { mrp: 90 }],
    ])('reviews when %s', async (_case, units, unit, overrides) => {
      expect((await review(units, unit ? [savedBatch(unit, overrides)] : [])).status).toBe('REVIEWED');
    });
  });

  it('returns an already committed purchase invoice without mutating stock again', async () => {
    prisma.pharmacyPurchaseInvoice.findFirst.mockResolvedValue(
      reviewedInvoice({
        status: 'STOCK_COMMITTED',
        stockCommittedAt: new Date('2026-03-02T10:00:00.000Z'),
      }),
    );

    const result = await service.commitStock('purchase-1', branchId, userId);

    expect(result.status).toBe('STOCK_COMMITTED');
    expect(prisma.pharmacyPurchaseInvoice.updateMany).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  const analyticsInvoice = (overrides: any = {}) => ({
    id: 'purchase-analytics-1',
    branchId,
    distributorName: 'Linae Distributors',
    distributorGstin: '36ABCDE1234F1Z5',
    invoiceNumber: 'LD-AN-001',
    invoiceDate: new Date('2026-03-01T09:00:00.000Z'),
    status: 'STOCK_COMMITTED',
    items: [
      {
        id: 'analytics-line-1',
        lineNumber: 1,
        productName: 'Azithral 500 Tablet',
        manufacturer: 'Alembic Pharmaceuticals',
        packSize: 'Strip of 3',
        packUnitType: 'Strip',
        inventoryItemId: 'inventory-analytics',
        hsnCode: '3004',
        quantityPurchased: 20,
        freeQuantity: 2,
        discountPercent: 10,
        specialDiscountPercent: 2,
        purchaseRate: 55,
        taxableAmount: 1100,
        gstAmount: 132,
        lineTotal: 1232,
      },
    ],
    ...overrides,
  });

  it('builds distributor analytics from posted purchase invoices only', async () => {
    prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'inventory-analytics', drugs: [{ id: 'master-analytics' }] }]);
    prisma.pharmacyPurchaseInvoice.findMany.mockResolvedValue([
      analyticsInvoice(),
      analyticsInvoice({
        id: 'purchase-analytics-2',
        invoiceNumber: 'LD-AN-002',
        invoiceDate: new Date('2026-03-10T09:00:00.000Z'),
        status: 'STOCK_COMMITTED',
        items: [
          {
            id: 'analytics-line-2',
            lineNumber: 1,
            productName: 'Azithral 500 Tablet',
            manufacturer: 'Alembic Pharmaceuticals',
            packSize: 'Strip of 3',
        packUnitType: 'Strip',
        inventoryItemId: 'inventory-analytics',
            hsnCode: '3004',
            quantityPurchased: 10,
            freeQuantity: 0,
            discountPercent: 4,
            specialDiscountPercent: 0,
            purchaseRate: 60,
            taxableAmount: 600,
            gstAmount: 72,
            lineTotal: 672,
          },
        ],
      }),
    ]);

    const result = await service.getDistributorAnalytics(
      {
        startDate: '2026-03-01',
        endDate: '2026-03-31',
        productName: 'Azithral',
        minDiscountDropPercent: 5,
      },
      branchId,
    );

    expect(prisma.pharmacyPurchaseInvoice.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          branchId,
          status: 'STOCK_COMMITTED',
          invoiceDate: {
            gte: new Date('2026-03-01'),
            lte: new Date('2026-03-31T23:59:59.999Z'),
          },
          items: {
            some: {
              productName: {
                contains: 'Azithral',
                mode: 'insensitive',
              },
            },
          },
        }),
      }),
    );
    expect(result.totals).toMatchObject({
      invoiceCount: 2,
      lineCount: 2,
      taxableAmount: 1700,
      gstAmount: 204,
      lineTotal: 1904,
      purchasedQuantity: 30,
      freeQuantity: 2,
      totalQuantity: 32,
      freeQuantityRatioPercent: 6.25,
      effectiveUnitCost: 53.13,
    });
    expect(result.distributors[0]).toMatchObject({
      distributorName: 'Linae Distributors',
      distributorGstin: '36ABCDE1234F1Z5',
      invoiceCount: 2,
      lineTotal: 1904,
    });
    expect(result.products[0]).toMatchObject({
      productName: 'Azithral 500 Tablet',
      distributorGstin: '36ABCDE1234F1Z5',
      latestPurchaseRate: 60,
      latestDiscountPercent: 4,
    });
    expect(result.discountDropAlerts).toEqual([
      expect.objectContaining({
        productName: 'Azithral 500 Tablet',
        previousDiscountPercent: 12,
        latestDiscountPercent: 4,
        dropPercent: 8,
      }),
    ]);
  });

  it('compares purchases billed in different single units as one unit, and keeps strips apart', async () => {
    const line = { ...analyticsInvoice().items[0], packSize: '60 ML' };
    const report = async (units: string[]) => {
      const invoices = units.map((packUnitType, index) => analyticsInvoice({ id: `purchase-${index}`, invoiceNumber: `SINGLE-${index}`, items: [{ ...line, id: `line-${index}`, packUnitType }] }));
      prisma.pharmacyPurchaseInvoice.findMany.mockResolvedValue(invoices);
      prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'inventory-analytics', drugs: [{ id: 'master-one' }] }]);
      prisma.auditLog.findMany.mockResolvedValue([]);
      return service.getDistributorAnalytics({}, branchId);
    };

    const singles = await report(['Pack', 'Bottle', 'Tube']);
    expect(singles.totals).toMatchObject({ compatibleUnitBasis: true, effectiveUnitCost: 50 });
    expect(singles.products).toHaveLength(1);
    expect((await report(['Pack', 'Strip'])).totals).toMatchObject({ compatibleUnitBasis: false, effectiveUnitCost: null });
  });

  it('keeps the complete filtered ranking and separates product masters and declared pack units', async () => {
    const base = analyticsInvoice();
    const line = base.items[0];
    const invoices = [
      base,
      analyticsInvoice({ id: 'purchase-second-unit', invoiceNumber: 'UNIT-2', items: [{ ...line, id: 'line-unit', packUnitType: 'Tablet', discountPercent: 0, specialDiscountPercent: 0 }] }),
      analyticsInvoice({ id: 'purchase-other-master', invoiceNumber: 'MASTER-2', items: [{ ...line, id: 'line-master', discountPercent: 0 }] }),
      analyticsInvoice({ id: 'reviewed-unposted', status: 'REVIEWED', items: [{ ...line, id: 'line-unposted', taxableAmount: 999999 }] }),
      analyticsInvoice({ id: 'other-product', items: [{ ...line, id: 'line-unrelated', productName: 'Unrelated cream', taxableAmount: 999999 }] }),
    ];
    prisma.pharmacyPurchaseInvoice.findMany.mockResolvedValue(invoices);
    prisma.inventoryItem.findMany.mockResolvedValue([{ id: 'inventory-analytics', drugs: [{ id: 'master-fallback' }] }]);
    prisma.auditLog.findMany.mockResolvedValue(invoices.flatMap(invoice => invoice.items.map((item: any) => ({ entityId: invoice.id, newValues: JSON.stringify({ branchId, lineId: item.id, drugId: invoice.id === 'purchase-other-master' ? 'master-other' : 'master-one' }) }))));
    const result = await service.getDistributorAnalytics({ productName: 'Azithral', hsnCode: '3004', distributorGstin: '36ABCDE1234F1Z5', limit: 1 }, branchId);
    expect(result.products).toHaveLength(3);
    expect(result.totals).toMatchObject({ invoiceCount: 3, lineCount: 3, taxableAmount: 3300, effectiveUnitCost: null, compatibleUnitBasis: false });
    expect(result.products.reduce((sum, row) => sum + row.lineTotal, 0)).toBe(result.totals.lineTotal);
    expect(result.distributors.reduce((sum, row) => sum + row.lineTotal, 0)).toBe(result.totals.lineTotal);
    expect(result.distributors[0].effectiveUnitCost).toBeNull();
    expect(result.discountDropAlerts).toEqual([]);
    expect(result.products.map(row => [row.productIdentityKey, row.packUnitType])).toEqual(expect.arrayContaining([
      ['master:master-one', 'Strip'], ['master:master-one', 'Tablet'], ['master:master-other', 'Strip'],
    ]));
    expect(result.filters.includedStatuses).toEqual(['STOCK_COMMITTED']);
    expect(prisma.pharmacyPurchaseInvoice.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ branchId, status: 'STOCK_COMMITTED', distributorGstin: '36ABCDE1234F1Z5', items: { some: { productName: { contains: 'Azithral', mode: 'insensitive' }, hsnCode: '3004' } } }) }));
  });

  it('keeps historical purchases without verifiable master identity visible but their comparable cost unknown', async () => {
    const invoice = analyticsInvoice();
    invoice.items[0].inventoryItemId = null;
    prisma.pharmacyPurchaseInvoice.findMany.mockResolvedValue([invoice]);
    const result = await service.getDistributorAnalytics({}, branchId);
    expect(result.totals.lineCount).toBe(1);
    expect(result.products[0]).toMatchObject({ productIdentityKnown: false, effectiveUnitCost: null });
    expect(result.discountDropAlerts).toEqual([]);
  });

  it('lists and exports purchase bills by clinic day, so a late-evening bill stays on its own day', async () => {
    expect(
      service.purchaseRegisterWhere({ startDate: '2026-04-01', endDate: '2026-04-30' }, branchId).invoiceDate,
    ).toEqual({
      gte: new Date('2026-03-31T18:30:00.000Z'),
      lt: new Date('2026-04-30T18:30:00.000Z'),
    });
    expect(service.purchaseRegisterWhere({ endDate: '2026-04-30T22:00:00+05:30' }, branchId).invoiceDate).toEqual({
      lt: new Date('2026-04-30T18:30:00.000Z'),
    });
    expect(service.purchaseRegisterWhere({ startDate: '2026-04-30T20:00:00.000Z' }, branchId).invoiceDate).toEqual({
      gte: new Date('2026-04-30T18:30:00.000Z'),
    });
    expect(() => service.purchaseRegisterWhere({ startDate: '2026-04-30', endDate: '2026-04-01' }, branchId)).toThrow(
      'startDate cannot be after endDate',
    );
    expect(() => service.purchaseRegisterWhere({ startDate: '2026-02-30' }, branchId)).toThrow('startDate must be a valid date');
  });

  it('rejects distributor analytics with an inverted date range', async () => {
    await expect(
      service.getDistributorAnalytics(
        { startDate: '2026-04-01', endDate: '2026-03-01' },
        branchId,
      ),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.pharmacyPurchaseInvoice.findMany).not.toHaveBeenCalled();
  });
});
