import { Logger } from '@nestjs/common';
import { InventoryImportService } from '../inventory-import.service';
import { xlsxBuffer } from '../../../shared/testing/xlsx';
import * as ExcelJS from 'exceljs';

const file = async (rows: unknown[][]) =>
  ({
    originalname: 'stock.xlsx',
    buffer: await xlsxBuffer(rows, 'Stock'),
  }) as Express.Multer.File;

describe('Pharmacy stock export compatibility', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([null, ''])(
    'recognizes unnamed header %s and preserves stock, MRP and expiry',
    async (header) => {
      const service = new InventoryImportService({} as any);
      const result = await service.previewStarterExcel(
        await file([
          [
            header,
            'Manufacturer Name',
            'Item Category',
            'Pack Size',
            'Batch',
            'Expiry',
            'Item Gst',
            'Current Stock(Loose)',
            'Average MRP',
            'DOSSAGE FORM',
            'SELLING PRICE',
            'COST PRICE',
          ],
          [],
          [
            'Example medicine',
            'Example manufacturer',
            'Topical',
            '10 g',
            'B1',
            '05/27',
            5,
            12,
            1031.2,
            'Cream',
            1000,
            785.71,
          ],
        ]),
      );
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0]).toMatchObject({
        name: 'Example medicine',
        category: 'Topical',
        dosageForm: 'Cream',
        currentStock: 12,
        hasCurrentStock: true,
        mrp: 1031.2,
        gstRate: 5,
        expiryDate: '2027-05-31T23:59:59.999Z',
      });
    },
  );

  const U = undefined;
  it.each([
    ['1x10', 'PIECES', 1],
    ['1*10', 'PIECES', U],
    ['1 x 10', 'PIECES', 1],
    ['1×10', 'PIECES', U],
    ['1X15', 'PIECES', 1],
    ['2x10', 'PIECES', 2],
    ['3x10x1', 'PIECES', 3],
    ['10x1', 'PIECES', 10],
    ['10x10', 'PIECES', 10],
    ['1x1', 'PIECES', 1],
    ["10's", 'PIECES', U],
    ['Strip of 10', 'STRIPS', 10],
    ['10 tablets', 'STRIPS', 10],
    ['60 caps', 'PIECES', 60],
    ['100ml', 'BOTTLES', 100],
    ['15gm', 'TUBES', 15],
    ['1x15gm', 'PIECES', 1],
    ['1x100ml', 'PIECES', 1],
    ['5x2ml', 'PIECES', 5],
    ['1x10 tablets', 'STRIPS', 10],
    ['1 x 10 Tablets', 'STRIPS', 10],
    ['1×15 capsules', 'STRIPS', 15],
    ['1x10 strip', 'STRIPS', 10],
    ['2x10 strip', 'STRIPS', 10],
    ['10x10 tablets', 'STRIPS', 10],
    ['10x1 tablets', 'STRIPS', U],
    ['3x10x1 tablets', 'STRIPS', U],
    ['1x100ml strip', 'STRIPS', U],
    ['2x10 box', 'BOXES', 20],
    ['10x10 box', 'BOXES', 100],
    ['3x10x1 box', 'BOXES', U],
    ['5x2ml bottle', 'BOTTLES', 5],
    ['1x15gm tube', 'TUBES', 1],
  ])('imports pack size %s as %s with %s units per stock unit', async (packSize, unit, units) => {
    const service = new InventoryImportService({} as any);
    const result = await service.previewStarterExcel(
      await file([
        ['Drug name', 'Pack Size', 'Current Stock(Loose)'],
        ['Tab. Example', packSize, 20],
      ]),
    );
    expect({ unit: result.rows[0].unit, packSize: result.rows[0].packSize }).toEqual({ unit, packSize: units });
  });

  it('does not guess that an arbitrary unnamed column contains medicine names', async () => {
    const service = new InventoryImportService({} as any);
    const result = await service.previewStarterExcel(
      await file([
        ['', 'Price'],
        ['123', 10],
      ]),
    );
    expect(result.rows).toEqual([
      { sourceRow: 2, error: 'Product name is required' },
    ]);
  });

  it.each([
    ['02/28', '2028-02-29T23:59:59.999Z'],
    ['02/2029', '2029-02-28T23:59:59.999Z'],
  ])(
    'reads expiry month %s as the end of that month',
    async (expiry, expected) => {
      const service = new InventoryImportService({} as any);
      const result = await service.previewStarterExcel(
        await file([
          ['Drug name', 'Expiry'],
          ['Example', expiry],
        ]),
      );
      expect(result.rows[0]).toMatchObject({ expiryDate: expected });
    },
  );
});

describe('Stock import continuation and duplicate handling', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it('appends composition-only export rows without creating extra stock rows', async () => {
    const service = new InventoryImportService({} as any);
    const result = await service.previewStarterExcel(
      await file([
        [
          null,
          'Manufacturer Name',
          'Current Stock(Loose)',
          'Average MRP',
          'COMPOSITION',
        ],
        ['Medicine', 'Manufacturer', 10, 100, 'Ingredient A'],
        ['', '', '', '', 'Ingredient B'],
        [],
        ['Second medicine', 'Manufacturer', 2, 20, 'Ingredient C'],
      ]),
    );
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0]).toMatchObject({
      composition1: 'Ingredient A\nIngredient B',
    });
    expect(result.rows[1]).toMatchObject({ composition1: 'Ingredient C' });
  });

  it('rejects both conflicting opening stocks before writing either one, while allowing other batches', async () => {
    const service = new InventoryImportService({} as any);
    const result = await service.previewStarterExcel(
      await file([
        ['Drug name', 'SKU', 'Batch', 'Current stock'],
        ['Medicine', 'SKU1', 'B1', 12],
        ['Other name for same medicine', 'SKU1', 'B1', 11],
        ['Medicine', 'SKU1', 'B2', 5],
      ]),
    );
    expect(
      result.rows.filter((row) => 'error' in row).map((row) => row.sourceRow),
    ).toEqual([2, 3]);
    expect(result.rows[2]).toMatchObject({ batchNumber: 'B2' });
  });

  it('does not match an inventory SKU from a different batch', async () => {
    const service = new InventoryImportService({} as any);
    const tx = {
      inventoryItem: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    await (service as any).findImportedInventoryItem(
      tx,
      { name: 'Medicine', sku: 'SKU1', batchNumber: 'B2' },
      'branch',
    );
    expect(tx.inventoryItem.findFirst.mock.calls[0][0].where).toEqual({
      branchId: 'branch',
      OR: [{ sku: 'SKU1' }],
      batchNumber: { equals: 'B2', mode: 'insensitive' },
    });
  });
});

describe('Opening stock workbook limits and legacy files', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  const legacy = {
    originalname: 'stock.xls',
    buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]),
  } as Express.Multer.File;

  it('tells staff to save a legacy .xls as .xlsx instead of previewing it', async () => {
    const service = new InventoryImportService({} as any);
    await expect(service.previewStarterExcel(legacy)).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/\.xls.*save it as \.xlsx/),
    });
  });

  it('rejects a legacy .xls before creating an import record', async () => {
    const upsert = jest.fn();
    const service = new InventoryImportService({
      inventoryMigration: { upsert },
    } as any);
    await expect(
      service.importStarterExcel(legacy, 'branch', 'user'),
    ).rejects.toMatchObject({ status: 400 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('rejects a legacy file renamed to .xlsx without parsing it', async () => {
    const service = new InventoryImportService({} as any);
    await expect(
      service.previewStarterExcel({
        ...legacy,
        originalname: 'stock.xlsx',
      } as Express.Multer.File),
    ).rejects.toMatchObject({ status: 400 });
  });

  it('rejects an oversize upload with a 400 and no import record', async () => {
    const upsert = jest.fn();
    const service = new InventoryImportService({
      inventoryMigration: { upsert },
    } as any);
    const oversize = {
      originalname: 'stock.xlsx',
      buffer: Buffer.concat([
        Buffer.from([0x50, 0x4b]),
        Buffer.alloc(5 * 1024 * 1024),
      ]),
    } as Express.Multer.File;
    await expect(service.previewStarterExcel(oversize)).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/larger than 5 MB/),
    });
    await expect(
      service.importStarterExcel(oversize, 'branch', 'user'),
    ).rejects.toMatchObject({ status: 400 });
    expect(upsert).not.toHaveBeenCalled();
  });

  it('rejects a workbook with more than 20,000 rows', async () => {
    const service = new InventoryImportService({} as any);
    const rows: unknown[][] = [['Drug name']];
    for (let i = 0; i < 20_000; i++) rows.push([`Medicine ${i}`]);
    await expect(
      service.previewStarterExcel(await file(rows)),
    ).rejects.toMatchObject({
      status: 400,
      message: expect.stringMatching(/more than 20000 rows/),
    });
  }, 60_000);

  it('does not let a __proto__ header pollute Object.prototype or the row', async () => {
    const service = new InventoryImportService({} as any);
    const result = await service.previewStarterExcel(
      await file([
        ['Drug name', '__proto__', 'constructor', 'Current stock'],
        ['Medicine', 'polluted', 'x', 4],
      ]),
    );
    expect(result.rows[0]).toMatchObject({ name: 'Medicine', currentStock: 4 });
    expect(({} as any).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(result.rows[0])).toBe(Object.prototype);
  });

  it('converts an Excel serial expiry date to the matching calendar day', async () => {
    const service = new InventoryImportService({} as any);
    const result = await service.previewStarterExcel(
      await file([
        ['Drug name', 'Expiry'],
        ['Serial 45000', 45000],
        ['Serial 25569', 25569],
      ]),
    );
    expect(result.rows.map((row: any) => row.expiryDate)).toEqual([
      '2023-03-15T00:00:00.000Z',
      '1970-01-01T00:00:00.000Z',
    ]);
  });

  it('keeps a real date cell and a month/year text expiry', async () => {
    const service = new InventoryImportService({} as any);
    const result = await service.previewStarterExcel(
      await file([
        ['Drug name', 'Expiry'],
        ['Date cell', new Date(Date.UTC(2027, 4, 17))],
        ['Text', '11/2028'],
      ]),
    );
    expect(result.rows.map((row: any) => row.expiryDate)).toEqual([
      '2027-05-17T00:00:00.000Z',
      '2028-11-30T23:59:59.999Z',
    ]);
  });

  it('reads a percent-formatted GST cell as a percentage', async () => {
    const service = new InventoryImportService({} as any);
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Stock');
    sheet.addRow(['Drug name', 'GST']);
    sheet.addRow(['Medicine', 0.12]);
    sheet.getCell('B2').numFmt = '0%';
    const result = await service.previewStarterExcel({
      originalname: 'stock.xlsx',
      buffer: Buffer.from(await book.xlsx.writeBuffer()),
    } as Express.Multer.File);
    expect(result.rows[0]).toMatchObject({ name: 'Medicine', gstRate: 12 });
  });
});
