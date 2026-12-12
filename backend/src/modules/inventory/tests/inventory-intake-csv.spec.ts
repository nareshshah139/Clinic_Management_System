import { BadRequestException } from '@nestjs/common';
import { InventoryIntakeService } from '../inventory-intake.service';

const columns = [
  'invoiceNumber',
  'distributorGstin',
  'invoiceDate',
  'goodsReceivedDate',
  'dueDate',
  'billType',
  'distributorName',
  'productName',
  'manufacturer',
  'batchNumber',
  'expiryMonth',
  'expiryYear',
  'quantityPurchased',
  'mrp',
  'purchaseRate',
  'taxableAmount',
  'gstAmount',
  'lineTotal',
];

const line = (overrides: Record<string, string> = {}) => {
  const base: Record<string, string> = {
    invoiceNumber: 'INV-9',
    distributorGstin: '29ABCDE1234F1Z5',
    invoiceDate: '2026-11-30',
    goodsReceivedDate: '',
    dueDate: '',
    billType: '',
    distributorName: 'Acme, Pharma "Distributors"',
    productName: 'Cream, 15 g',
    manufacturer: 'Acme',
    batchNumber: 'B1',
    expiryMonth: '12',
    expiryYear: '2028',
    quantityPurchased: '10',
    mrp: '120',
    purchaseRate: '80',
    taxableAmount: '800',
    gstAmount: '40',
    lineTotal: '840',
    ...overrides,
  };
  return columns
    .map((key) => `"${base[key].replaceAll('"', '""')}"`)
    .join(',');
};

const csv = (...lines: string[]) =>
  Buffer.from([columns.join(','), ...lines].join('\r\n'));

const file = (buffer: Buffer, originalname = 'bill.csv') =>
  ({ buffer, originalname }) as Express.Multer.File;

describe('InventoryIntakeService.csv', () => {
  const actor = { id: 'user-1', branchId: 'branch-1' } as any;
  let upsert: jest.Mock;
  let service: InventoryIntakeService;

  beforeEach(() => {
    upsert = jest.fn(async ({ create }) => ({
      id: 'doc-1',
      fileName: create.fileName,
      mimeType: create.mimeType,
      sizeBytes: create.sizeBytes,
      purchaseInvoiceId: null,
    }));
    service = new InventoryIntakeService(
      { pharmacyPurchaseInvoiceDocument: { upsert } } as any,
      { require: jest.fn(async () => undefined) } as any,
      {} as any,
    );
  });

  it('keeps quoted commas and escaped quotes inside a single cell', async () => {
    const result: any = await service.csv(actor, file(csv(line())));
    expect(result.issues).toEqual([]);
    expect(result.rowCount).toBe(1);
    expect(result.draft.distributorName).toBe('Acme, Pharma "Distributors"');
    expect(result.draft.items[0]).toMatchObject({
      productName: 'Cream, 15 g',
      quantityPurchased: 10,
      lineTotal: 840,
    });
  });

  it('reads a UTF-8 file with a byte order mark', async () => {
    const withBom = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      csv(line()),
    ]);
    const result: any = await service.csv(actor, file(withBom));
    expect(result.draft.invoiceNumber).toBe('INV-9');
    expect(result.issues).toEqual([]);
  });

  it('reports a row whose bill identity differs from the first row', async () => {
    const result: any = await service.csv(
      actor,
      file(csv(line(), line({ invoiceNumber: 'INV-10' }))),
    );
    expect(result.issues).toEqual([
      'Row 3: invoiceNumber identifies a different invoice',
    ]);
  });

  it.each(['2026-04-31', '2026-02-29', '2026-13-01'])(
    'reports %s on the bill header by row instead of carrying it into a draft silently',
    async (day) => {
      const result: any = await service.csv(
        actor,
        file(
          csv(
            line({ invoiceDate: day, goodsReceivedDate: day, dueDate: day }),
            line({ invoiceDate: day, goodsReceivedDate: day, dueDate: day }),
          ),
        ),
      );
      expect(result.issues).toEqual([
        'Row 2: invoiceDate must be a real calendar date in YYYY-MM-DD format',
        'Row 2: goodsReceivedDate must be a real calendar date in YYYY-MM-DD format',
        'Row 2: dueDate must be a real calendar date in YYYY-MM-DD format',
      ]);
    },
  );

  it.each(['goodsReceivedDate', 'dueDate'])(
    'reports an impossible %s on a later row and keeps the first row as the header',
    async (key) => {
      const result: any = await service.csv(
        actor,
        file(
          csv(
            line({ goodsReceivedDate: '2026-12-01', dueDate: '2026-12-30' }),
            line({ goodsReceivedDate: '2026-12-01', dueDate: '2026-12-30' }),
            line({
              goodsReceivedDate: '2026-12-01',
              dueDate: '2026-12-30',
              [key]: '2026-04-31',
            }),
          ),
        ),
      );
      expect(result.issues).toEqual([
        `Row 4: ${key} must be a real calendar date in YYYY-MM-DD format`,
      ]);
      expect(result.draft).toMatchObject({
        goodsReceivedDate: '2026-12-01',
        dueDate: '2026-12-30',
      });
    },
  );

  it('reports a bad date once per distinct value, on the first row that has it', async () => {
    const bad = line({ dueDate: '2026-02-30' });
    const result: any = await service.csv(
      actor,
      file(csv(line(), bad, bad, line({ dueDate: '2026-02-31' }))),
    );
    expect(result.issues).toEqual([
      'Row 3: dueDate must be a real calendar date in YYYY-MM-DD format',
      'Row 5: dueDate must be a real calendar date in YYYY-MM-DD format',
    ]);
  });

  it('keeps a bad date on a row the draft header does not take out of the header checks', async () => {
    const result: any = await service.csv(
      actor,
      file(
        csv(
          line({ billType: 'CASH' }),
          line({ billType: 'CASH', dueDate: '2026-04-31' }),
          line({ billType: 'CASH', goodsReceivedDate: '2026-02-30' }),
        ),
      ),
    );
    expect(result.issues).toEqual([
      'Row 3: dueDate must be a real calendar date in YYYY-MM-DD format',
      'Row 4: goodsReceivedDate must be a real calendar date in YYYY-MM-DD format',
    ]);
    expect(result.draft.ocrFlags).toEqual([]);
  });

  it('keeps a bad due date on a cash bill out of the header checks', async () => {
    const result: any = await service.csv(
      actor,
      file(csv(line({ billType: 'CASH', dueDate: '2026-04-31' }))),
    );
    expect(result.issues).toEqual([
      'Row 2: dueDate must be a real calendar date in YYYY-MM-DD format',
    ]);
    expect(result.draft.ocrFlags).toEqual([]);
  });

  it('flags a bad due date on the first row of a credit bill as a header check', async () => {
    const result: any = await service.csv(
      actor,
      file(csv(line({ billType: 'CREDIT', dueDate: '2026-04-31' }))),
    );
    const flag =
      'Row 2: dueDate must be a real calendar date in YYYY-MM-DD format';
    expect(result.issues).toEqual([flag]);
    expect(result.draft.ocrFlags).toEqual([flag]);
  });

  it('accepts a leap day and leaves the bill dates unchanged', async () => {
    const result: any = await service.csv(
      actor,
      file(
        csv(
          line({
            invoiceDate: '2024-02-29',
            goodsReceivedDate: '2024-03-01',
            dueDate: '2024-04-15',
          }),
        ),
      ),
    );
    expect(result.issues).toEqual([]);
    expect(result.draft).toMatchObject({
      invoiceDate: '2024-02-29',
      goodsReceivedDate: '2024-03-01',
      dueDate: '2024-04-15',
    });
  });

  it('rejects a file over 5 MB before reading it', async () => {
    const oversize = Buffer.alloc(5 * 1024 * 1024 + 1, 'a');
    await expect(service.csv(actor, file(oversize))).rejects.toThrow(
      new BadRequestException('Choose a CSV under 5 MB'),
    );
    expect(upsert).not.toHaveBeenCalled();
  });

  it('rejects more than 1,000 invoice lines without storing the source', async () => {
    const many = csv(...Array.from({ length: 1001 }, () => line()));
    await expect(service.csv(actor, file(many))).rejects.toThrow(
      'CSV must contain 1–1,000 invoice lines',
    );
    expect(upsert).not.toHaveBeenCalled();
  });

  it('rejects more rows than the shared reader allows with a 400', async () => {
    const huge = Buffer.from(
      `a\n${Array.from({ length: 20_001 }, () => 'x').join('\n')}`,
    );
    await expect(service.csv(actor, file(huge))).rejects.toThrow(
      /more than 20000 rows/,
    );
    expect(upsert).not.toHaveBeenCalled();
  });

  it('rejects a binary file and a spreadsheet extension', async () => {
    await expect(
      service.csv(actor, file(Buffer.from([0x61, 0, 0x62]))),
    ).rejects.toThrow('Choose a UTF-8 CSV invoice');
    await expect(
      service.csv(actor, file(csv(line()), 'bill.xlsx')),
    ).rejects.toThrow('Choose a UTF-8 CSV invoice');
    expect(upsert).not.toHaveBeenCalled();
  });

  it('does not let a __proto__ column reach Object.prototype', async () => {
    const hostile = Buffer.from(
      `${columns.join(',')},__proto__\n${line().concat(',polluted')}`,
    );
    const result: any = await service.csv(actor, file(hostile));
    expect(result.rowCount).toBe(1);
    expect(({} as any).polluted).toBeUndefined();
    expect((Object.prototype as any).polluted).toBeUndefined();
  });
});
