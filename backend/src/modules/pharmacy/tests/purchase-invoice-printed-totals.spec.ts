import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';

jest.mock('../../../shared/codex/codex-oauth', () => ({
  extractWithCodexOAuth: jest.fn(),
  purchaseOcrCodexConfig: () => ({ model: 'test', reasoningEffort: 'medium' }),
}));
import { extractWithCodexOAuth } from '../../../shared/codex/codex-oauth';
import { PURCHASE_INVOICE_SOURCE_PROMPT } from '../purchase-invoice-ocr.prompts';
import sharp from 'sharp';

describe('header totals a scanned bill did not print', () => {
  const ALL = [
    'grossAmount',
    'taxableAmount',
    'totalCgst',
    'totalSgst',
    'totalIgst',
    'totalGst',
    'netPayable',
  ];
  const row = (productName: string, taxableAmount: number) => ({
    productName,
    packSize: '10S',
    packUnitType: 'Strip',
    hsnCode: '30049099',
    batchNumber: `B-${productName}`,
    expiryMonth: 12,
    expiryYear: 2028,
    quantityPurchased: 10,
    freeQuantity: 0,
    mrp: 900,
    purchaseRate: taxableAmount / 10,
    taxableAmount,
    cgstPercent: 6,
    sgstPercent: 6,
    igstPercent: 0,
  });
  // Lines: taxable 4000 + 2500 = 6500, GST 12% = 780, total 7280.
  const bill = (totals: Record<string, unknown> = {}) => ({
    distributorName: 'Example Supplies',
    distributorGstin: '36ABCDE1234F1Z5',
    distributorDlNo: 'TEST-DL',
    invoiceNumber: 'SYN-TOTALS',
    invoiceDate: '2026-12-01',
    items: [row('Alpha', 4000), row('Beta', 2500)],
    ...totals,
  });
  const calculated = {
    grossAmount: 6500,
    taxableAmount: 6500,
    totalCgst: 0,
    totalSgst: 0,
    totalIgst: 0,
    totalGst: 780,
    netPayable: 7280,
  };

  let image: string;
  beforeAll(async () => {
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: 'white' },
    })
      .png()
      .toBuffer();
    image = `data:image/png;base64,${png.toString('base64')}`;
  });

  async function scan(raw: Record<string, unknown>) {
    const service = new PharmacyPurchaseInvoiceService({} as never);
    jest.spyOn(service as never, 'buildOcrImageDataUrls').mockResolvedValue({
      imageDataUrls: [image],
      flags: [],
      pageCount: 1,
    } as never);
    jest
      .mocked(extractWithCodexOAuth)
      .mockImplementation((prompt) =>
        Promise.resolve(
          prompt === PURCHASE_INVOICE_SOURCE_PROMPT
            ? '{}'
            : JSON.stringify({ draft: raw }),
        ),
      );
    const result = await service.extractDocumentDraft(
      { buffer: Buffer.from('test'), size: 4 } as Express.Multer.File,
      'branch',
      { verify: false },
    );
    const draft = result.draft as unknown as Record<string, unknown>;
    return {
      notPrinted: result.extraction.totalsNotPrinted,
      amounts: Object.fromEntries(ALL.map((key) => [key, draft[key]])),
      flags: result.draft.ocrFlags,
    };
  }

  it('names every total of a bill that printed none, and still fills each with its calculation and flags the missing ones', async () => {
    const { notPrinted, amounts, flags } = await scan(bill());
    expect(notPrinted).toEqual(ALL);
    expect(amounts).toEqual(calculated);
    expect(flags).toEqual(
      expect.arrayContaining(['missing_netPayable', 'missing_taxableAmount']),
    );
  });

  it.each([['netPayable'], ['totalAmount']])(
    'treats a net printed as %s as printed and nothing else',
    async (field) => {
      const { notPrinted, amounts, flags } = await scan(
        bill({ [field]: 7280 }),
      );
      expect(notPrinted).toEqual(ALL.filter((key) => key !== 'netPayable'));
      expect(amounts).toEqual(calculated);
      expect(flags).not.toContain('missing_netPayable');
    },
  );

  it('counts a GST total read from printed CGST and SGST as printed, but not the IGST the bill left out', async () => {
    const { notPrinted, amounts } = await scan(
      bill({ totalCgst: 390, totalSgst: 390 }),
    );
    expect(notPrinted).toEqual([
      'grossAmount',
      'taxableAmount',
      'totalIgst',
      'netPayable',
    ]);
    expect(amounts).toEqual({ ...calculated, totalCgst: 390, totalSgst: 390 });
  });

  it('does not count a GST total as printed when the printed splits are all zero and the lines supply it', async () => {
    const { notPrinted, amounts } = await scan(
      bill({ totalCgst: 0, totalSgst: 0, totalIgst: 0 }),
    );
    expect(notPrinted).toEqual([
      'grossAmount',
      'taxableAmount',
      'totalGst',
      'netPayable',
    ]);
    expect(amounts).toEqual(calculated);
  });

  it('names none on a bill that printed every total, and keeps the printed amounts', async () => {
    const printed = {
      grossAmount: 6600,
      taxableAmount: 6500,
      totalCgst: 390,
      totalSgst: 390,
      totalIgst: 0,
      totalGst: 780,
      netPayable: 7280,
    };
    const { notPrinted, amounts } = await scan(bill(printed));
    expect(notPrinted).toEqual([]);
    expect(amounts).toEqual(printed);
  });
});
