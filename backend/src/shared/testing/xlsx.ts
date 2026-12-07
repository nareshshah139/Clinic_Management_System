import * as ExcelJS from 'exceljs';

export async function xlsxBuffer(rows: unknown[][], sheetName = 'Sheet1') {
  const book = new ExcelJS.Workbook();
  book.addWorksheet(sheetName).addRows(rows);
  return Buffer.from(await book.xlsx.writeBuffer());
}

export async function loadXlsx(buffer: Buffer) {
  return new ExcelJS.Workbook().xlsx.load(buffer as unknown as ExcelJS.Buffer);
}

export async function sheetArrays(buffer: Buffer, sheetName?: string) {
  const book = await loadXlsx(buffer);
  const sheet = sheetName ? book.getWorksheet(sheetName)! : book.worksheets[0];
  const rows: unknown[][] = [];
  sheet.eachRow((row) => {
    const values: unknown[] = [];
    row.eachCell((cell, column) => {
      if (cell.type !== ExcelJS.ValueType.Merge) values[column - 1] = cell.value;
    });
    rows.push(values);
  });
  return rows;
}

export async function sheetObjects(buffer: Buffer, sheetName?: string) {
  const [headers, ...rows] = await sheetArrays(buffer, sheetName);
  return rows.map((row) =>
    Object.fromEntries(
      headers.flatMap((header, index) =>
        row[index] === undefined ? [] : [[String(header), row[index]]],
      ),
    ),
  );
}
