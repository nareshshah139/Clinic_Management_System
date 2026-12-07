import { loadXlsx, sheetArrays, sheetObjects } from '../testing/xlsx';
import { xlsxFromRecords } from './write-spreadsheet';

describe('xlsxFromRecords', () => {
  it('writes one sheet per entry with the union of keys as headings and skips missing values', async () => {
    const file = await xlsxFromRecords([
      [
        'Bills',
        [
          { 'Bill No': 'A-1', Amount: 10.5, Paid: true, Note: '' },
          { 'Bill No': 'A-2', Amount: null, Extra: 'later column' },
        ],
      ],
      ['Originals', []],
    ]);
    const book = await loadXlsx(file);
    expect(book.worksheets.map((sheet) => sheet.name)).toEqual(['Bills', 'Originals']);
    expect(await sheetArrays(file, 'Bills')).toEqual([
      ['Bill No', 'Amount', 'Paid', 'Note', 'Extra'],
      ['A-1', 10.5, true, ''],
      ['A-2', undefined, undefined, undefined, 'later column'],
    ]);
    expect(await sheetArrays(file, 'Originals')).toEqual([]);
  });

  it('keeps text that looks like a formula as text and drops numbers a spreadsheet cannot hold', async () => {
    const file = await xlsxFromRecords([
      ['Rows', [{ Name: '=HYPERLINK("http://example.invalid")', Qty: NaN, Total: Infinity, Count: 3 }]],
    ]);
    expect(await sheetObjects(file, 'Rows')).toEqual([
      { Name: '=HYPERLINK("http://example.invalid")', Count: 3 },
    ]);
  });

  it('applies the requested column width to every column', async () => {
    const file = await xlsxFromRecords([['Rows', [{ a: 1, b: 2 }]]], 22);
    const sheet = (await loadXlsx(file)).worksheets[0];
    expect([sheet.getColumn(1).width, sheet.getColumn(2).width]).toEqual([22, 22]);
  });
});
