import { BadRequestException } from '@nestjs/common';
import * as ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { xlsxBuffer } from '../testing/xlsx';
import {
  excelSerialToDate,
  legacyXlsMessage,
  readCsvRows,
  readXlsxRows,
  rejectLegacyXls,
  SPREADSHEET_MAX_BYTES,
  SPREADSHEET_MAX_COLUMNS,
  SPREADSHEET_MAX_ROWS,
} from './read-spreadsheet';

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error) => error,
  );

describe('readXlsxRows', () => {
  it('returns header-keyed rows from the first sheet, skipping blank rows but keeping row numbers', async () => {
    const book = new ExcelJS.Workbook();
    book.addWorksheet('Stock').addRows([
      ['Name', 'Qty', null, 'Name'],
      [],
      ['Gel', 4, 'x', 'dup'],
    ]);
    book.addWorksheet('Ignored').addRows([['Other'], ['value']]);
    const table = await readXlsxRows(
      Buffer.from(await book.xlsx.writeBuffer()),
    );
    expect(table.sheetNames).toEqual(['Stock', 'Ignored']);
    expect(table.headers).toEqual(['Name', 'Qty', '', 'Name']);
    expect(table.rows).toHaveLength(1);
    expect({ ...table.rows[0] }).toEqual({
      Name: 'Gel',
      Qty: 4,
      __EMPTY: 'x',
      Name_1: 'dup',
    });
    expect((table.rows[0] as { __rowNum__: number }).__rowNum__).toBe(2);
  });

  it('maps formulas, rich text, hyperlinks, merged cells, dates and percentages to plain values', async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Mixed');
    sheet.addRows([
      ['formula', 'rich', 'link', 'date', 'percent', 'flag', 'merged', 'tail'],
      [
        { formula: 'A1', result: 7 },
        { richText: [{ text: 'a' }, { text: 'b' }] },
        { text: 'site', hyperlink: 'https://example.invalid' },
        new Date(Date.UTC(2027, 4, 1)),
        0.05,
        true,
        'top',
        'end',
      ],
    ]);
    sheet.getCell('E2').numFmt = '0.00%';
    sheet.mergeCells('G2:H2');
    const { rows } = await readXlsxRows(
      Buffer.from(await book.xlsx.writeBuffer()),
    );
    expect({ ...rows[0] }).toEqual({
      formula: 7,
      rich: 'ab',
      link: 'site',
      date: new Date(Date.UTC(2027, 4, 1)),
      percent: '5%',
      flag: true,
      merged: 'top',
      tail: '',
    });
  });

  it('reads month-year dates as the month shown, drops float noise, and keeps full dates as dates', async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Stock');
    sheet.addRows([
      ['expiry', 'sum', 'full'],
      [
        new Date(Date.UTC(2027, 4, 1)),
        0.1 + 0.2,
        new Date(Date.UTC(2027, 4, 15)),
      ],
    ]);
    sheet.getCell('A2').numFmt = 'mm/yy';
    sheet.getCell('C2').numFmt = 'dd-mmm-yyyy';
    const { rows } = await readXlsxRows(
      Buffer.from(await book.xlsx.writeBuffer()),
    );
    expect({ ...rows[0] }).toEqual({
      expiry: '05/2027',
      sum: 0.3,
      full: new Date(Date.UTC(2027, 4, 15)),
    });
  });

  it('builds rows that a header named __proto__, constructor or prototype cannot pollute', async () => {
    const before = Object.getOwnPropertyNames(Object.prototype);
    const table = await readXlsxRows(
      await xlsxBuffer(
        [
          ['__proto__', 'constructor', 'prototype', 'polluted', 'name'],
          ['a', 'b', 'c', 'yes', 'Gel'],
        ],
        '__proto__',
      ),
    );
    const row = table.rows[0];
    expect(Object.getPrototypeOf(row)).toBeNull();
    expect(Object.keys(row)).toEqual([
      '__proto__',
      'constructor',
      'prototype',
      'polluted',
      'name',
    ]);
    expect(row.name).toBe('Gel');
    expect(({} as { polluted?: string }).polluted).toBeUndefined();
    expect(Object.getPrototypeOf({})).toBe(Object.prototype);
    expect(Object.getOwnPropertyNames(Object.prototype)).toEqual(before);
  });

  it('rejects a file over the byte limit before reading it', async () => {
    const oversize = Buffer.alloc(SPREADSHEET_MAX_BYTES + 1);
    oversize.write('PK');
    const error = await rejection(readXlsxRows(oversize));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe('The file is larger than 5 MB');
  });

  it('rejects a legacy .xls workbook with instructions to save it as .xlsx or CSV', async () => {
    const legacy = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    const error = await rejection(readXlsxRows(legacy));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe(legacyXlsMessage());
    expect(() => rejectLegacyXls('Stock.XLS')).toThrow(BadRequestException);
    expect(() => rejectLegacyXls('Stock.XLS', '.xlsx or CSV')).toThrow(
      'save it as .xlsx or CSV',
    );
    expect(() => rejectLegacyXls('stock.xlsx')).not.toThrow();
    expect(() => rejectLegacyXls(undefined)).not.toThrow();
  });

  it('rejects bytes that are not a workbook', async () => {
    await expect(
      readXlsxRows(Buffer.from('not a workbook')),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      readXlsxRows(Buffer.from('PK\u0003\u0004 truncated')),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects more rows than the limit', async () => {
    const rows = Array.from({ length: SPREADSHEET_MAX_ROWS + 1 }, (_, i) => [i]);
    const error = await rejection(readXlsxRows(await xlsxBuffer(rows)));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe(`The file has more than ${SPREADSHEET_MAX_ROWS} rows`);
  });

  it('rejects a single row that sits beyond the row limit without scanning to it', async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Sparse');
    sheet.getCell('A1').value = 'header';
    sheet.getCell('A1048576').value = 'far away';
    const error = await rejection(
      readXlsxRows(Buffer.from(await book.xlsx.writeBuffer())),
    );
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toMatch(/more than 20000 rows/);
  });

  it('rejects more columns than the limit', async () => {
    const wide = [Array.from({ length: SPREADSHEET_MAX_COLUMNS + 1 }, (_, i) => `c${i}`)];
    const error = await rejection(readXlsxRows(await xlsxBuffer(wide)));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe(`The file has more than ${SPREADSHEET_MAX_COLUMNS} columns`);
  });

  it('accepts exactly the column limit', async () => {
    const wide = [Array.from({ length: SPREADSHEET_MAX_COLUMNS }, (_, i) => `c${i}`)];
    const table = await readXlsxRows(await xlsxBuffer([...wide, wide[0]]));
    expect(table.headers).toHaveLength(SPREADSHEET_MAX_COLUMNS);
    expect(table.rows).toHaveLength(1);
  });

  it('rejects a small workbook that inflates past the uncompressed budget', async () => {
    const book = new ExcelJS.Workbook();
    const sheet = book.addWorksheet('Bomb');
    sheet.addRow(['header']);
    for (let i = 0; i < 6; i++) sheet.addRow([`${i}${'x'.repeat(10 * 1024 * 1024)}`]);
    const bomb = Buffer.from(await book.xlsx.writeBuffer());
    expect(bomb.length).toBeLessThan(SPREADSHEET_MAX_BYTES);
    const error = await rejection(readXlsxRows(bomb));
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe('The workbook expands to more data than is allowed');
  });

  it('accepts a workbook at the row limit', async () => {
    const rows = Array.from({ length: SPREADSHEET_MAX_ROWS }, (_, i) => [`row ${i}`, i]);
    const table = await readXlsxRows(await xlsxBuffer([['name', 'n'], ...rows.slice(1)]));
    expect(table.rows).toHaveLength(SPREADSHEET_MAX_ROWS - 1);
    expect((table.rows[SPREADSHEET_MAX_ROWS - 2] as { __rowNum__: number }).__rowNum__).toBe(SPREADSHEET_MAX_ROWS - 1);
  });

  it('rejects a workbook with too many zip entries', async () => {
    const zip = await JSZip.loadAsync(await xlsxBuffer([['a'], ['b']]));
    for (let i = 0; i < 300; i++) zip.file(`xl/media/${i}.txt`, 'x');
    const error = await rejection(
      readXlsxRows(await zip.generateAsync({ type: 'nodebuffer' })),
    );
    expect(error).toBeInstanceOf(BadRequestException);
    expect(error.message).toBe('The workbook expands to more data than is allowed');
  });
});

describe('readCsvRows', () => {
  it('parses quoted fields containing commas, quotes and line breaks', async () => {
    const csv = [
      '﻿invoiceNumber,productName,note',
      'INV-1,"Gel, 50 g","say ""hi"""',
      '',
      ',,',
      'INV-1,Cream,"two',
      'lines"',
    ].join('\r\n');
    const table = await readCsvRows(Buffer.from(csv));
    expect(table.headers).toEqual(['invoiceNumber', 'productName', 'note']);
    expect(table.rows.map((row) => ({ ...row }))).toEqual([
      { invoiceNumber: 'INV-1', productName: 'Gel, 50 g', note: 'say "hi"' },
      { invoiceNumber: 'INV-1', productName: 'Cream', note: 'two\r\nlines' },
    ]);
  });

  it('keeps numbers as the text in the file and builds pollution-proof rows', async () => {
    const table = await readCsvRows(
      Buffer.from('__proto__,constructor,qty\n{},x,007\n'),
    );
    expect(table.rows[0].qty).toBe('007');
    expect(Object.getPrototypeOf(table.rows[0])).toBeNull();
    expect(({} as { polluted?: string }).polluted).toBeUndefined();
  });

  it('rejects a file over the byte limit, too many rows and too many columns', async () => {
    await expect(
      readCsvRows(Buffer.alloc(SPREADSHEET_MAX_BYTES + 1, 'a')),
    ).rejects.toMatchObject({ message: 'The file is larger than 5 MB' });
    const tall = ['h', ...Array.from({ length: SPREADSHEET_MAX_ROWS + 1 }, () => 'v')].join('\n');
    await expect(readCsvRows(Buffer.from(tall))).rejects.toBeInstanceOf(BadRequestException);
    const wide = Array.from({ length: SPREADSHEET_MAX_COLUMNS + 1 }, () => 'c').join(',');
    await expect(readCsvRows(Buffer.from(`${wide}\n${wide}`))).rejects.toBeInstanceOf(BadRequestException);
  });
});

describe('excelSerialToDate', () => {
  it.each([
    [45000, '2023-03-15'],
    [45000.75, '2023-03-15'],
    [25569, '1970-01-01'],
    [1, '1900-01-01'],
    [59, '1900-02-28'],
    [61, '1900-03-01'],
    [2958465, '9999-12-31'],
  ])('converts serial %s to %s', (serial, day) => {
    expect(excelSerialToDate(serial)?.toISOString().slice(0, 10)).toBe(day);
  });

  it.each([60, 0, -1, 2958466, NaN, Infinity])(
    'returns no date for serial %s',
    (serial) => {
      expect(excelSerialToDate(serial)).toBeUndefined();
    },
  );
});
