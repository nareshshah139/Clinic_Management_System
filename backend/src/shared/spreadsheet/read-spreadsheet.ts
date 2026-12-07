import { BadRequestException } from '@nestjs/common';
import csvParser from 'csv-parser';
import * as ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { Readable } from 'node:stream';

export const SPREADSHEET_MAX_BYTES = 5 * 1024 * 1024;
export const SPREADSHEET_MAX_ROWS = 20_000;
export const SPREADSHEET_MAX_COLUMNS = 200;
const ZIP_MAX_ENTRIES = 256;
const ZIP_MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const CSV_MAX_ROW_BYTES = 256 * 1024;
const ZIP_MAGIC = Buffer.from([0x50, 0x4b]);
const OLE2_MAGIC = Buffer.from([0xd0, 0xcf, 0x11, 0xe0]);
const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

export const legacyXlsMessage = (saveAs = '.xlsx') =>
  `Legacy .xls files are not supported. Open the file in Excel, save it as ${saveAs}, and upload that file.`;

export type SpreadsheetRow = Record<string, unknown>;

export interface SpreadsheetTable {
  sheetNames: string[];
  headers: string[];
  rows: SpreadsheetRow[];
}

type GridRow = { number: number; cells: unknown[] };

const rejected = (message: string) => new BadRequestException(message);

export function rejectLegacyXls(fileName: string | undefined, saveAs?: string) {
  if (/\.xls$/i.test(fileName || '')) throw rejected(legacyXlsMessage(saveAs));
}

/**
 * @cc [owner:nareshshah139,label:security] spreadsheet-untrusted-input-limits
 * Uploaded workbooks and CSV files MUST be parsed only here. Input over SPREADSHEET_MAX_BYTES, a
 * legacy .xls, a zip whose entries inflate past the entry or uncompressed-byte budget, and more than
 * SPREADSHEET_MAX_ROWS rows or SPREADSHEET_MAX_COLUMNS columns MUST be rejected with a 400 before
 * the workbook is expanded into rows. Only the first sheet is returned. Every row MUST be an
 * Object.create(null) map so a header named __proto__, constructor or prototype cannot reach
 * Object.prototype. Cell values MUST be primitives or Dates, never formulas or rich-text objects.
 */
export async function readXlsxRows(buffer: Buffer): Promise<SpreadsheetTable> {
  assertSize(buffer);
  if (buffer.subarray(0, 4).equals(OLE2_MAGIC)) throw rejected(legacyXlsMessage());
  if (!buffer.subarray(0, 2).equals(ZIP_MAGIC))
    throw rejected('The file is not a valid .xlsx workbook');
  const book = new ExcelJS.Workbook();
  try {
    await assertZipBudget(buffer);
    await book.xlsx.load(buffer as unknown as ExcelJS.Buffer, {
      maxRows: SPREADSHEET_MAX_ROWS,
      maxCols: SPREADSHEET_MAX_COLUMNS,
    } as unknown as Partial<ExcelJS.XlsxReadOptions>);
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    const message = error instanceof Error ? error.message : '';
    if (/^Max row count/.test(message)) throw tooManyRows();
    if (/^Max column count/.test(message)) throw tooManyColumns();
    throw rejected('The file could not be read as an .xlsx workbook');
  }
  const sheet = book.worksheets[0];
  if (!sheet) throw rejected('Workbook does not contain any sheets');
  if (sheet.rowCount > SPREADSHEET_MAX_ROWS) throw tooManyRows();
  const grid: GridRow[] = [];
  sheet.eachRow((row, number) => {
    if (row.cellCount > SPREADSHEET_MAX_COLUMNS) throw tooManyColumns();
    const cells: unknown[] = [];
    row.eachCell((cell, column) => {
      const value = plainValue(cell);
      if (value !== null) cells[column - 1] = value;
    });
    if (cells.length) grid.push({ number, cells });
  });
  return tableFromGrid(
    book.worksheets.map((worksheet) => worksheet.name),
    grid,
  );
}

export async function readCsvRows(buffer: Buffer): Promise<SpreadsheetTable> {
  assertSize(buffer);
  const grid: GridRow[] = [];
  try {
    const body = buffer.subarray(buffer.subarray(0, 3).equals(UTF8_BOM) ? 3 : 0);
    const records = Readable.from([body]).pipe(
      csvParser({ headers: false, maxRowBytes: CSV_MAX_ROW_BYTES }),
    );
    for await (const record of records) {
      if (grid.length >= SPREADSHEET_MAX_ROWS) throw tooManyRows();
      const cells = Object.values(record as Record<string, unknown>);
      if (cells.length > SPREADSHEET_MAX_COLUMNS) throw tooManyColumns();
      if (cells.some((cell) => cell !== ''))
        grid.push({ number: grid.length + 1, cells });
    }
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw rejected('The file could not be read as CSV');
  }
  return tableFromGrid(['Sheet1'], grid);
}

export function excelSerialToDate(serial: number): Date | undefined {
  if (!Number.isFinite(serial) || serial < 1 || serial >= 2958466)
    return undefined;
  const day = Math.floor(serial);
  if (day === 60) return undefined;
  return new Date(Date.UTC(1899, 11, day < 60 ? 31 : 30) + day * 86_400_000);
}

const tooManyRows = () =>
  rejected(`The file has more than ${SPREADSHEET_MAX_ROWS} rows`);
const tooManyColumns = () =>
  rejected(`The file has more than ${SPREADSHEET_MAX_COLUMNS} columns`);

function assertSize(buffer: Buffer) {
  if (buffer.length > SPREADSHEET_MAX_BYTES)
    throw rejected(
      `The file is larger than ${SPREADSHEET_MAX_BYTES / 1024 / 1024} MB`,
    );
}

async function assertZipBudget(buffer: Buffer) {
  const zip = await JSZip.loadAsync(buffer);
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  const tooLarge = () => rejected('The workbook expands to more data than is allowed');
  if (entries.length > ZIP_MAX_ENTRIES) throw tooLarge();
  let total = 0;
  for (const entry of entries)
    await new Promise<void>((resolve, reject) => {
      const stream = entry.nodeStream('nodebuffer');
      stream
        .on('data', (chunk: Buffer) => {
          total += chunk.length;
          if (total > ZIP_MAX_UNCOMPRESSED_BYTES) {
            stream.pause();
            reject(tooLarge());
          }
        })
        .on('error', reject)
        .on('end', resolve);
    });
}

function plainValue(cell: ExcelJS.Cell): unknown {
  if (cell.type === ExcelJS.ValueType.Merge) return null;
  return plain(cell.value, cell.numFmt);
}

function plain(value: ExcelJS.CellValue | undefined, numFmt?: string): unknown {
  if (value === null || value === undefined) return null;
  const format = (numFmt ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '');
  if (typeof value === 'number')
    return format.includes('%')
      ? `${Number((value * 100).toPrecision(12))}%`
      : Number(value.toPrecision(15));
  if (value instanceof Date)
    return /y/i.test(format) && /m/i.test(format) && !/d/i.test(format)
      ? `${String(value.getUTCMonth() + 1).padStart(2, '0')}/${value.getUTCFullYear()}`
      : value;
  if (typeof value !== 'object') return value;
  if ('result' in value) return plain(value.result as ExcelJS.CellValue, numFmt);
  if ('richText' in value) return value.richText.map((part) => part.text).join('');
  if ('hyperlink' in value) return plain(value.text);
  if ('error' in value) return value.error;
  return null;
}

function tableFromGrid(sheetNames: string[], grid: GridRow[]): SpreadsheetTable {
  if (!grid.length) return { sheetNames, headers: [], rows: [] };
  const first = grid.reduce(
    (min, { cells }) => Math.min(min, cells.findIndex((cell) => cell !== undefined)),
    Infinity,
  );
  const end = grid.reduce((max, { cells }) => Math.max(max, cells.length), 0);
  const headers = Array.from({ length: end - first }, (_, index) => {
    const header = grid[0].cells[first + index];
    return header === undefined
      ? ''
      : header instanceof Date
        ? header.toISOString()
        : String(header);
  });
  const keys: string[] = [];
  for (const header of headers) {
    const base = header || '__EMPTY';
    let key = base;
    for (let n = 1; keys.includes(key); n++) key = `${base}_${n}`;
    keys.push(key);
  }
  const rows = grid.slice(1).map(({ number, cells }) => {
    const row: SpreadsheetRow = Object.create(null);
    Object.defineProperty(row, '__rowNum__', {
      value: number - 1,
      enumerable: false,
      writable: true,
    });
    keys.forEach((key, index) => {
      row[key] = cells[first + index] ?? '';
    });
    return row;
  });
  return { sheetNames, headers, rows };
}
