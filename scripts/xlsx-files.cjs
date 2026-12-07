"use strict";
const path = require("node:path");
const { createRequire } = require("node:module");
const { Readable } = require("node:stream");
const ExcelJS = createRequire(path.resolve(__dirname, "../backend/package.json"))("exceljs");

const loadBook = async (source) => {
  const book = new ExcelJS.Workbook();
  if (Buffer.isBuffer(source)) await book.xlsx.load(source);
  else await book.xlsx.readFile(source);
  return book;
};

const sheetValues = (sheet) => {
  const rows = [];
  sheet.eachRow((row) => {
    const values = [];
    row.eachCell((cell, column) => {
      if (cell.type !== ExcelJS.ValueType.Merge) values[column - 1] = cell.value;
    });
    rows.push(values);
  });
  return rows;
};

const keyed = ([headers = [], ...rows]) =>
  rows.map((row) => Object.fromEntries(headers.flatMap((header, index) => (row[index] === undefined ? [] : [[String(header), row[index]]]))));

exports.sheetNames = async (source) => (await loadBook(source)).worksheets.map((sheet) => sheet.name);
exports.sheetArrays = async (source, sheetName) => {
  const book = await loadBook(source);
  return sheetValues(sheetName ? book.getWorksheet(sheetName) : book.worksheets[0]);
};
exports.sheetObjects = async (source, sheetName) => keyed(await exports.sheetArrays(source, sheetName));
exports.csvObjects = async (buffer) => keyed(sheetValues(await new ExcelJS.Workbook().csv.read(Readable.from(buffer))));

exports.xlsxFromArrays = async (rows, sheetName = "Sheet1") => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet(sheetName).addRows(rows);
  return Buffer.from(await book.xlsx.writeBuffer());
};
exports.xlsxFromObjects = async (records, sheetName = "Sheet1") => {
  const keys = [...new Set(records.flatMap((record) => Object.keys(record)))];
  return exports.xlsxFromArrays([keys, ...records.map((record) => keys.map((key) => record[key] ?? null))], sheetName);
};
