import { ConflictException } from '@nestjs/common';
import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';

describe('Automatic purchase invoice intake', () => {
  let service: PharmacyPurchaseInvoiceService;
  let prisma: any;
  let stored: any;
  let draft: any;
  const file = { buffer: Buffer.from('synthetic'), size: 9 } as Express.Multer.File;

  beforeEach(() => {
    stored = undefined;
    draft = {
      distributorName: 'Example Supplies', distributorGstin: '36ABCDE1234F1Z5',
      distributorDlNo: 'TEST-DL', invoiceNumber: 'AUTO-001', invoiceDate: '2026-01-01',
      goodsReceivedDate: '2026-01-02', billType: 'CASH', doctorNameOrRegNo: 'Example Clinic',
      source: 'OCR', grossAmount: 1000, taxableAmount: 1000, totalCgst: 60,
      totalSgst: 60, totalIgst: 0, totalGst: 120, netPayable: 1120, ocrFlags: [],
      items: [{
        productName: 'Example Cream', manufacturer: 'Example Pharma', packSize: '20g',
        packUnitType: 'Tube', hsnCode: '3004', batchNumber: 'TEST-B1',
        expiryMonth: 12, expiryYear: 2099, quantityPurchased: 10, freeQuantity: 2,
        mrp: 150, purchaseRate: 100, discountPercent: 0, taxableAmount: 1000,
        cgstPercent: 6, sgstPercent: 6, igstPercent: 0, gstAmount: 120,
        lineTotal: 1120, ocrConfidence: 0.99, ocrFlags: [],
      }],
    };
    prisma = {
      auditLog: { create: jest.fn().mockResolvedValue({}) },
      pharmacyPurchaseInvoiceItem: { update: jest.fn().mockResolvedValue({}) },
      supplier: { findMany: jest.fn(async () => [{ id:'supplier-1', name:'Example Supplies', gstNumber:'36ABCDE1234F1Z5' }]) },
      pharmacyPurchaseInvoiceDocument: { updateMany: jest.fn(async () => ({ count: 1 })) },
      pharmacyPurchaseInvoice: {
        create: jest.fn(async ({ data }: any) => {
          stored = { ...data, id: 'invoice-1', updatedAt: new Date(),
            items: data.items.create.map((item: any) => ({ ...item, id: 'line-1' })) };
          return stored;
        }),
        findFirst: jest.fn(async () => stored),
        update: jest.fn(async ({ data }: any) => { stored = { ...stored, ...data }; return stored; }),
        updateMany: jest.fn(async ({ data }: any) => { stored = { ...stored, ...data }; return { count: 1 }; }),
      },
      drug: {
        findMany: jest.fn(async () => [{
          id: 'drug-1', name: 'Example Cream', manufacturerName: 'Example Pharma', packSizeLabel: '20g',
          composition1: 'Example', category: 'Topical', dosageForm: 'Cream', strength: '1%',
        }]),
        create: jest.fn(), update: jest.fn(),
      },
      inventoryItem: { findMany: jest.fn(async () => []), create: jest.fn(async () => ({ id: 'stock-1' })), update: jest.fn() },
      stockTransaction: { create: jest.fn() },
      $executeRaw: jest.fn().mockResolvedValue(1),
      $queryRaw: jest.fn(async () => [{ id: 'drug-1' }]),
      $transaction: jest.fn(async (callback: any) => {
        const previous = structuredClone(stored);
        try { return await callback(prisma); } catch (error) { stored = previous; throw error; }
      }),
    };
    service = new PharmacyPurchaseInvoiceService(prisma);
    jest.spyOn(service, 'archiveOriginal').mockResolvedValue({ id: 'document-1', fileName: 'synthetic.jpg', mimeType: 'image/jpeg', sizeBytes: 9, sha256: 'synthetic', createdAt: new Date(), purchaseInvoiceId: null, uploadedBy: 'user-1' });
    jest.spyOn(service, 'extractDocumentDraft').mockImplementation(async () => ({
      draft, extraction: { provider: 'codex-oauth' },
    } as any));
  });

  const importInvoice = () => (service as any).importFromDocument(file, 'branch-1', 'user-1', '2026-01-02', [], true);

  it('normalizes absent manufacturer without an OCR blocker and preserves genuine identity uncertainty', () => {
    const normalized = (service as any).normalizeExtractedPurchaseLine({ ...draft.items[0], manufacturer: null,
      ocrFlags: ['missing_manufacturer', 'independent_read_disagrees_batchNumber', 'uncertain_manufacturer'],
    }, 1);
    expect(normalized.manufacturer).toBe('');
    expect(normalized.ocrFlags).toEqual(['independent_read_disagrees_batchNumber', 'uncertain_manufacturer']);
    expect(normalized.ocrConfidence).toBe(0.99);
  });

  it('commits a saved invoice with no manufacturer against one matching product and pack', async () => {
    delete draft.items[0].manufacturer;
    draft.items[0].ocrFlags = ['missing_manufacturer'];
    const saved = await service.createDraft(draft, 'branch-1', 'user-1');
    expect(saved.items[0]).toMatchObject({ manufacturer: '', ocrFlags: [] });
    const result = await service.processInvoice(saved.id, 'branch-1', 'user-1');
    expect(result.automation.status).toBe('STOCK_COMMITTED');
    expect(prisma.drug.findMany.mock.calls[0][0].where.manufacturerName).toBeUndefined();
    expect(prisma.stockTransaction.create).toHaveBeenCalledTimes(1);
  });

  it('imports and commits when both the invoice and saved product have no manufacturer', async () => {
    draft.items[0].manufacturer = '';
    const drug = (await prisma.drug.findMany())[0];
    prisma.drug.findMany.mockResolvedValue([{ ...drug, manufacturerName: '' }]);
    const result = await importInvoice();
    expect(result.automation.status).toBe('STOCK_COMMITTED');
    expect(result.invoice.items[0].manufacturer).toBe('');
  });

  it('keeps ambiguous products blocked when manufacturer is omitted', async () => {
    draft.items[0].manufacturer = '';
    const drug = (await prisma.drug.findMany())[0];
    prisma.drug.findMany.mockResolvedValue([drug, { ...drug, id: 'drug-2', manufacturerName: 'Another Pharma' }]);
    const result = await importInvoice();
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(result.automation.issues.join(' ')).toContain('multiple active product master records');
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('preserves fractional quantities and blocks them before stock commit', async () => {
    const normalized = (service as any).normalizeExtractedPurchaseLine({ ...draft.items[0], freeQuantity: 0.004 }, 1);
    expect(normalized.freeQuantity).toBe(0.004);
    draft.items[0] = normalized;
    const result = await importInvoice();
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it.each([
    ['no printed payment terms', 'STOCK_COMMITTED', null, '2026-02-01', []],
    ['unreadable or conflicting printed payment terms', 'SAVED_FOR_REVIEW', 'UNCERTAIN', '2026-02-01', []],
    ['no bill type but a model uncertainty flag', 'SAVED_FOR_REVIEW', null, '2026-02-01', ['uncertain_bill_type']],
    ['an approval bill', 'SAVED_FOR_REVIEW', 'APPROVAL', '2026-02-01', []],
    ['printed Cash', 'STOCK_COMMITTED', 'CASH', undefined, []],
    ['printed Credit', 'STOCK_COMMITTED', 'CREDIT', '2026-02-01', []],
  ])('automatic intake of a scan with %s ends as %s', async (_name, status, billType, dueDate, ocrFlags) => {
    draft = (service as any).normalizeExtractedPurchaseDraft({ ...draft, billType, dueDate, ocrFlags }, []);
    const result = await importInvoice();
    expect(result.automation.status).toBe(status);
    expect(prisma.stockTransaction.create).toHaveBeenCalledTimes(status === 'STOCK_COMMITTED' ? 1 : 0);
  });

  it('keeps a printed Cash bill as Cash when it also prints a due date', async () => {
    draft = (service as any).normalizeExtractedPurchaseDraft({ ...draft, billType: 'CASH', dueDate: '2026-02-01', ocrFlags: [] }, []);
    const result = await importInvoice();
    expect(result.automation.status).toBe('STOCK_COMMITTED');
    expect(prisma.pharmacyPurchaseInvoice.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ billType: 'CASH' }) }));
  });

  it('does not require a doctor on a supplier purchase invoice', async () => {
    draft.doctorNameOrRegNo = '';
    const result = await importInvoice();
    expect(result.automation.status).toBe('STOCK_COMMITTED');
  });

  it('does not run OCR or add stock if original-file archiving fails', async () => {
    jest.mocked(service.archiveOriginal).mockRejectedValueOnce(new Error('Synthetic storage failure'));
    await expect(importInvoice()).rejects.toThrow('Synthetic storage failure');
    expect(service.extractDocumentDraft).not.toHaveBeenCalled();
    expect(prisma.pharmacyPurchaseInvoice.create).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('saves extracted headers and rows and commits fully validated stock in one operation', async () => {
    const result = await importInvoice();
    expect(result.automation.status).toBe('STOCK_COMMITTED');
    expect(result.invoice.status).toBe('STOCK_COMMITTED');
    expect(prisma.pharmacyPurchaseInvoice.create).toHaveBeenCalledTimes(1);
    expect(prisma.stockTransaction.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({
      branchId: 'branch-1', userId: 'user-1', quantity: 12, type: 'PURCHASE',
    }) }));
    expect(prisma.drug.create).not.toHaveBeenCalled();
    expect(prisma.drug.update).not.toHaveBeenCalled();
  });

  it.each([
    ['OCR flag', (value: any) => { value.items[0].ocrFlags = ['unclear_batch']; }],
    ['low confidence', (value: any) => { value.items[0].ocrConfidence = 0.97; }],
    ['missing confidence', (value: any) => { delete value.items[0].ocrConfidence; }],
    ['mismatched totals', (value: any) => { value.netPayable = 1200; }],
    ['mismatched rate and quantity', (value: any) => { value.items[0].quantityPurchased = 100; }],
    ['expired batch', (value: any) => { value.items[0].expiryYear = 2020; }],
    ['fractional stock', (value: any) => { value.items[0].freeQuantity = 0.5; }],

  ])('saves %s for correction without changing stock', async (_label, change) => {
    change(draft);
    const result = await importInvoice();
    expect(result.invoice.id).toBe('invoice-1');
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(result.automation.issues.length).toBeGreaterThan(0);
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  describe('a scanned bill whose GST rate came only from its GST total', () => {
    const INFERRED = 'gst_rate_inferred_from_bill_total';
    const mixedBill = () => {
      const { cgstPercent, sgstPercent, igstPercent, gstAmount, lineTotal, ...base } = draft.items[0];
      const row = (batchNumber: string, taxableAmount: number) => ({
        ...base, batchNumber, freeQuantity: 0, quantityPurchased: 10, purchaseRate: taxableAmount / 10, taxableAmount,
      });
      return (service as any).normalizeExtractedPurchaseDraft({
        ...draft, items: [row('TEST-B1', 600), row('TEST-B2', 700)], grossAmount: 1300, taxableAmount: 1300,
        totalCgst: 78, totalSgst: 78, totalIgst: 0, totalGst: 156, netPayable: 1456, ocrFlags: [],
      }, []);
    };

    it('saves the bill for review and adds no stock, although its totals match', async () => {
      draft = mixedBill();
      expect(draft.ocrFlags).toEqual([INFERRED]);
      const result = await importInvoice();
      expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
      expect(result.automation.issues).toEqual([`OCR: ${INFERRED}`]);
      expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
    });

    it('adds the stock once staff have confirmed the check and the saved draft no longer carries it', async () => {
      draft = mixedBill();
      draft.ocrFlags = draft.ocrFlags.filter((flag: string) => flag !== INFERRED);
      const result = await importInvoice();
      expect(result.automation.status).toBe('STOCK_COMMITTED');
      expect(prisma.stockTransaction.create).toHaveBeenCalledTimes(2);
    });
  });

  it('enriches a uniquely matched product from its saved manufacturer and canonical pack', async () => {
    draft.items[0].manufacturer = '';
    draft.items[0].packSize = '20';
    draft.items[0].packUnitType = 'GM';
    const result = await importInvoice();
    expect(result.automation.status).toBe('STOCK_COMMITTED');
    expect(result.invoice.items[0].manufacturer).toBe('Example Pharma');
  });

  it('blocks a valid-looking GSTIN that disagrees with the saved supplier', async () => {
    draft.distributorGstin = '36AACDE1234F1Z5';
    const result = await importInvoice();
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(result.automation.issues.join(' ')).toContain('GSTIN does not match');
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('keeps a header OCR issue once when automatic processing also reports it', async () => {
    draft.ocrFlags = ['independent_read_disagrees_distributorGstin'];
    const result = await importInvoice();
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(result.invoice.reconciliationIssues.filter((issue: string) => issue.includes('independent_read_disagrees_distributorGstin')))
      .toEqual(['OCR: independent_read_disagrees_distributorGstin']);
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('blocks automatic stock on a second-read flag that carries the other value, and keeps it once', async () => {
    draft.ocrFlags = ['independent_read_disagrees_distributorGstin=36AAICV6118K1ZY'];
    const result = await importInvoice();
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(result.invoice.unresolvedOcrFlags).toBeGreaterThan(0);
    expect(result.invoice.reconciliationIssues.filter((issue: string) => issue.includes('independent_read_disagrees_distributorGstin')))
      .toEqual(['OCR: independent_read_disagrees_distributorGstin=36AAICV6118K1ZY']);
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('preserves low OCR confidence after human correction while keeping automatic stock blocked', async () => {
    draft.items[0].ocrConfidence = 0.86;
    draft.items[0].ocrFlags = [];
    const saved = await service.createDraft(draft, 'branch-1', 'user-1');
    expect(saved.status).toBe('DRAFT');
    expect(saved.items[0].ocrConfidence).toBe(0.86);
    const result = await service.processInvoice(saved.id, 'branch-1', 'user-1');
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('does not guess a missing receipt date', async () => {
    delete draft.goodsReceivedDate;
    const result = await (service as any).importFromDocument(file, 'branch-1', 'user-1');
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it.each(['missing', 'ambiguous'])('saves an invoice with %s product matches for review', async (kind) => {
    prisma.drug.findMany.mockResolvedValue(kind === 'missing' ? [] : [{ id: 'a' }, { id: 'b' }]);
    const result = await importInvoice();
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(prisma.inventoryItem.create).not.toHaveBeenCalled();
  });

  it('returns an existing duplicate without overwriting or committing it', async () => {
    stored = { id: 'existing', ...draft, items: [], status: 'DRAFT' };
    prisma.pharmacyPurchaseInvoice.create.mockRejectedValue({ code: 'P2002', meta:{ target:['branchId','distributorGstin','invoiceNumber'] } });
    const result = await importInvoice();
    expect(result.automation.status).toBe('DUPLICATE');
    expect(result.invoice.id).toBe('existing');
    expect(prisma.pharmacyPurchaseInvoiceDocument.updateMany).not.toHaveBeenCalled();
    expect(prisma.pharmacyPurchaseInvoice.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { branchId: 'branch-1', distributorGstin: draft.distributorGstin, invoiceNumber: draft.invoiceNumber },
    }));
    expect(prisma.pharmacyPurchaseInvoice.update).not.toHaveBeenCalled();
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('does not disclose a duplicate to importers without read capability', async () => {
    stored = { id: 'existing', ...draft, items: [], status: 'DRAFT' };
    prisma.pharmacyPurchaseInvoice.create.mockRejectedValue({code:'P2002',meta:{target:['branchId','distributorGstin','invoiceNumber']}});
    const result = await service.importFromDocument(file,'branch-1','user-1','2026-01-02',[],false);
    expect(result.automation.status).toBe('NOT_SAVED');
    expect(result.invoice).toBeNull();
    expect(prisma.pharmacyPurchaseInvoice.findFirst).not.toHaveBeenCalled();
    expect(prisma.pharmacyPurchaseInvoiceDocument.updateMany).not.toHaveBeenCalled();
  });

  it('does not interpret unrelated conflicts as a duplicate', async () => {
    jest.spyOn(service,'createDraft').mockRejectedValue(new ConflictException({code:'PURCHASE_LOCKED',message:'Locked original'}));
    const result = await importInvoice();
    expect(result.automation.status).toBe('NOT_SAVED');
    expect(result.invoice).toBeNull();
    expect(prisma.pharmacyPurchaseInvoice.findFirst).not.toHaveBeenCalled();
    expect(prisma.pharmacyPurchaseInvoiceDocument.updateMany).not.toHaveBeenCalled();
  });

  it('requires read capability before returning an already-linked original invoice', async () => {
    (service.archiveOriginal as jest.Mock).mockResolvedValue({id:'document-1',purchaseInvoiceId:'existing'});
    await expect(service.importFromDocument(file,'branch-1','user-1','2026-01-02',[],false)).rejects.toThrow('invoice read permission');
    expect(prisma.pharmacyPurchaseInvoice.findFirst).not.toHaveBeenCalled();
  });

  it('keeps the extracted form available if required identity or expiry is unreadable', async () => {
    draft.distributorGstin = '';
    draft.items[0].expiryMonth = 0;
    const result = await importInvoice();
    expect(result.automation.status).toBe('NOT_SAVED');
    expect(result.invoice).toBeNull();
    expect(result.draft.items).toHaveLength(1);
    expect(prisma.pharmacyPurchaseInvoice.create).not.toHaveBeenCalled();
  });

  it('leaves the saved draft unreviewed when stock writing fails', async () => {
    prisma.stockTransaction.create.mockRejectedValue(new Error('synthetic database failure'));
    const result = await importInvoice();
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(result.invoice.status).toBe('DRAFT');
    expect(result.automation.issues).toContain('Automatic stock processing failed. The invoice is saved; retry processing it.');
  });

  it('reprocessing an already committed invoice does not add stock again', async () => {
    await importInvoice();
    prisma.stockTransaction.create.mockClear();
    const result = await (service as any).processInvoice('invoice-1', 'branch-1', 'user-1');
    expect(result.automation.status).toBe('STOCK_COMMITTED');
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();
  });

  it('does not invent an expiry date or round confidence upward during extraction normalization', () => {
    const item = (service as any).normalizeExtractedPurchaseLine({
      ...draft.items[0], expiryMonth: undefined, expiryYear: undefined, ocrConfidence: 0.979,
    }, 1);
    expect(item.expiryMonth).toBe(0);
    expect(item.expiryYear).toBe(0);
    expect(item.ocrFlags).toContain('missing_expiry');
    expect(item.ocrConfidence).toBe(0.979);
  });

  it('flags missing printed amounts and quantities even when fallback arithmetic is possible', async () => {
    delete draft.netPayable;
    delete draft.taxableAmount;
    delete draft.items[0].purchaseRate;
    draft = (service as any).normalizeExtractedPurchaseDraft(draft, []);
    expect(draft.netPayable).toBe(1120);
    expect(draft.items[0].purchaseRate).toBe(100);
    expect(draft.ocrFlags).toEqual(expect.arrayContaining(['missing_netPayable', 'missing_taxableAmount']));
    expect(draft.items[0].ocrFlags).toContain('missing_purchaseRate');
    const result = await importInvoice();
    expect(result.automation.status).toBe('SAVED_FOR_REVIEW');
    expect(prisma.stockTransaction.create).not.toHaveBeenCalled();

    const line = (service as any).normalizeExtractedPurchaseLine({ ...draft.items[0], quantityPurchased: undefined, taxableAmount: undefined }, 1);
    expect(line.ocrFlags).toEqual(expect.arrayContaining(['missing_quantityPurchased', 'missing_taxableAmount']));
  });
});
