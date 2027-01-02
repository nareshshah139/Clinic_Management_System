import sharp from 'sharp';
import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';
import { PURCHASE_INVOICE_EXTRACTION_PROMPT, PURCHASE_INVOICE_SOURCE_PROMPT, PURCHASE_INVOICE_VERIFICATION_PROMPT } from '../purchase-invoice-ocr.prompts';

jest.mock('../../../shared/codex/codex-oauth', () => ({
  extractWithCodexOAuth: jest.fn(),
  purchaseOcrCodexConfig: () => ({ model: 'test', reasoningEffort: 'medium' }),
}));
import { extractWithCodexOAuth } from '../../../shared/codex/codex-oauth';

const COPY_FLAG = 'duplicate_invoice_copy_ignored';

const row = (changes: Record<string, unknown> = {}) => ({
  serialNumber: 1, productName: 'Synthetic Hair Serum 60ML', packSize: '60ML', packUnitType: 'Bottle', hsnCode: '33059011',
  batchNumber: 'SYN0001', expiryMonth: 7, expiryYear: 2028, quantityPurchased: 10, freeQuantity: 0, mrp: 900,
  purchaseRate: 500, taxableAmount: 5000, gstPercent: 18, ocrConfidence: 0.99, ocrFlags: [], ...changes,
});
// The office copy of the same bill is narrower: it prints no HSN, rate or value column.
const officeRow = row({ hsnCode: null, purchaseRate: null, taxableAmount: null });

const bill = (items: unknown[], totals: Record<string, unknown> = {}) => ({
  distributorName: 'Synthetic Distributors', distributorGstin: '36ABCDE1234F1Z5', distributorDlNo: 'SYN-20B', invoiceNumber: 'SYN-0001',
  invoiceDate: '2026-12-01', billType: 'CASH', taxableAmount: 5000, totalGst: 900, rounding: 0, netPayable: 5900, ocrFlags: [], items, ...totals,
});

const located = (regions: Record<string, unknown>) => ({ productName: 'Synthetic Hair Serum 60ML', batchNumber: 'SYN0001', packSize: '60ML', sourceRegions: regions });

describe('A scanned file that holds more than one printed copy of a bill', () => {
  const service = new PharmacyPurchaseInvoiceService({} as any);
  let photo: Express.Multer.File;

  beforeAll(async () => {
    const buffer = await sharp({ create: { width: 64, height: 64, channels: 3, background: 'white' } }).png().toBuffer();
    photo = { originalname: 'bill.png', mimetype: 'image/png', buffer, size: buffer.length } as Express.Multer.File;
  });

  const scan = (extraction: ReturnType<typeof bill>, secondRead: unknown[] = extraction.items, locations: unknown[] = []) => {
    jest.mocked(extractWithCodexOAuth).mockReset().mockImplementation(async (prompt: string) => {
      if (prompt === PURCHASE_INVOICE_EXTRACTION_PROMPT) return JSON.stringify({ draft: extraction });
      if (prompt === PURCHASE_INVOICE_VERIFICATION_PROMPT) return JSON.stringify({ ...extraction, complete: true, items: secondRead });
      if (prompt === PURCHASE_INVOICE_SOURCE_PROMPT) return JSON.stringify({ items: locations });
      throw new Error('unexpected prompt');
    });
    return service.extractDocumentDraft(photo, 'branch-1');
  };

  it('enters the line once, from the fullest copy, and says a copy was ignored', async () => {
    const { draft } = await scan(bill([officeRow, row({ serialNumber: 2 })], { cashDiscount: 0 }), [row()]);

    expect(draft.items).toHaveLength(1);
    expect(draft.items[0]).toMatchObject({ serialNumber: 1, quantityPurchased: 10, hsnCode: '33059011', purchaseRate: 500, taxableAmount: 5000, ocrFlags: [] });
    expect(draft.ocrFlags).toEqual([COPY_FLAG]);
    expect(draft.netPayable).toBe(5900);
  });

  it('treats a calculated GST amount and line total a paisa off the printed ones as the same line', async () => {
    const calculated = { ...officeRow, gstAmount: 899.99, lineTotal: 5899.99 };

    const { draft } = await scan(bill([calculated, row({ gstAmount: 900, lineTotal: 5900 })]), [row()]);

    expect(draft.items).toHaveLength(1);
    expect(draft.items[0]).toMatchObject({ gstAmount: 900, lineTotal: 5900 });
    expect(draft.ocrFlags).toEqual([COPY_FLAG]);
  });

  it('does not report a row disagreement when the second read also lists every copy', async () => {
    const { draft } = await scan(bill([officeRow, row()]), [officeRow, row()]);

    expect(draft.items).toHaveLength(1);
    expect(draft.items[0].ocrFlags).toEqual([]);
    expect(draft.ocrFlags).toEqual([COPY_FLAG]);
  });

  it('keeps one copy of every product when the whole bill is printed twice', async () => {
    const lotion = row({ productName: 'Synthetic Lotion', batchNumber: 'SYN0002', quantityPurchased: 2, mrp: 600, purchaseRate: 400, taxableAmount: 800 });
    const copy = [row(), lotion];

    const { draft } = await scan(bill([...copy, ...copy], { taxableAmount: 5800, totalGst: 1044, netPayable: 6844 }), copy);

    expect(draft.items.map(item => item.batchNumber)).toEqual(['SYN0001', 'SYN0002']);
    expect(draft.ocrFlags).toEqual([COPY_FLAG]);
  });

  it('highlights the kept line on the copy it was read from', async () => {
    const office = located({ productName: [1, 10, 10, 200, 40] });
    const full = located({ productName: [1, 500, 10, 800, 40], taxableAmount: [1, 900, 10, 990, 40] });

    const { draft, sourceMap } = await scan(bill([officeRow, row()]), [row()], [office, full]);

    expect(draft.items).toHaveLength(1);
    expect(sourceMap!.rows).toHaveLength(1);
    expect(sourceMap!.rows[0].regions).toEqual({ productName: [1, 500, 10, 800, 40], taxableAmount: [1, 900, 10, 990, 40] });
  });

  it('keeps both highlights when one copy itself lists two identical rows', async () => {
    const first = located({ productName: [1, 10, 10, 200, 40] });
    const second = located({ productName: [1, 10, 60, 200, 90] });
    const twice = bill([row(), row({ serialNumber: 2 })], { taxableAmount: 10000, netPayable: 11800, ocrFlags: [COPY_FLAG] });

    const { sourceMap } = await scan(twice, twice.items, [first, second]);

    expect(sourceMap!.rows.map(line => line.regions.productName)).toEqual([[1, 10, 10, 200, 40], [1, 10, 60, 200, 90]]);
  });

  it('checks both identical rows of one copy against a second read that agrees', async () => {
    const twice = bill([row(), row({ serialNumber: 2 })], { taxableAmount: 10000, netPayable: 11800, ocrFlags: [COPY_FLAG] });

    const { draft } = await scan(twice);

    expect(draft.items.map(item => item.ocrFlags)).toEqual([[], []]);
    expect(draft.ocrFlags).toEqual([COPY_FLAG]);
  });

  const both = { taxableAmount: 10000, totalGst: 1800, netPayable: 11800 };
  it.each([
    ['the same product arrives in two batches', [row(), row({ batchNumber: 'SYN0003' })], both],
    ['the bill total covers both identical rows', [row(), row()], both],
    ['the bill prints no total to settle it', [row(), row()], { taxableAmount: null, netPayable: null }],
    ['the two rows print different rates', [row(), row({ purchaseRate: 450, taxableAmount: 4500 })], {}],
    ['only one of two products is repeated', [row(), row(), row({ batchNumber: 'SYN0002' })], {}],
    ['the second row prints a zero amount, as free goods do', [row(), row({ taxableAmount: 0 })], {}],
    ['a discount below the rows brings the payable down to one of them', [row(), row()], { taxableAmount: null, cashDiscount: 5900 }],
    ['a discount below the rows brings the subtotal down to one of them', [row(), row()], { tradeDiscount: 5000 }],
    ['the two rows print different GST amounts', [row({ gstAmount: 900 }), row({ gstAmount: 600 })], {}],
    ['the two rows print different line totals', [row({ lineTotal: 5900 }), row({ lineTotal: 5600 })], {}],
    ['the two rows print line totals 80 paise apart', [row({ lineTotal: 5900.8 }), row({ lineTotal: 5900 })], {}],
    ['the two rows split GST differently', [row({ gstPercent: null, cgstPercent: 9, sgstPercent: 9 }), row({ gstPercent: null, igstPercent: 18 })], {}],
  ] as const)('keeps every row when %s', async (_, items, totals) => {
    const { draft } = await scan(bill([...items], totals));

    expect(draft.items).toHaveLength(items.length);
    expect(draft.ocrFlags).not.toContain(COPY_FLAG);
  });
});
