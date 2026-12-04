import * as ExcelJS from 'exceljs';

export type SheetRecord = Record<string, unknown>;

export async function xlsxFromRecords(
  sheets: ReadonlyArray<readonly [name: string, records: SheetRecord[]]>,
  columnWidth?: number,
): Promise<Buffer> {
  const book = new ExcelJS.Workbook();
  for (const [name, records] of sheets) {
    const sheet = book.addWorksheet(name);
    const keys = [...new Set(records.flatMap((record) => Object.keys(record)))];
    if (keys.length) sheet.addRow(keys);
    for (const record of records)
      sheet.addRow(keys.map((key) => cellValue(record[key])));
    if (columnWidth)
      keys.forEach((_, index) => (sheet.getColumn(index + 1).width = columnWidth));
  }
  return Buffer.from(await book.xlsx.writeBuffer());
}

function cellValue(value: unknown): ExcelJS.CellValue {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value;
  return String(value);
}
