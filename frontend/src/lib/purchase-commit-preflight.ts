import { isCalendarDate } from '@/lib/calendar-date';
import { purchaseExpiryInvalid } from '@/lib/purchase-field-review';
import { gstinFormatOk } from '@/lib/gstin';
import type { HeaderForm, LineForm } from '@/lib/purchase-invoice-types';
import { printedHeaderAmounts, reportedAmountErrors, reportedLineAmounts } from '@/lib/purchase-invoice-totals';
import { stockUnitFor } from '@/lib/stock-unit';

type Fields = Record<string, unknown> | null;

export type LineAmounts = { gross: number; taxable: number; cgst: number; sgst: number; igst: number; gst: number; total: number };

export const money = (value: number) => Math.round(value * 100) / 100;

export function numeric(value: string | number | undefined | null) {
  if (value === '' || value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function calculateLine(line: LineForm): LineAmounts {
  const purchasedQty = numeric(line.quantityPurchased);
  const rate = numeric(line.purchaseRate);
  const discountPercent = Math.min(100, Math.max(0, numeric(line.discountPercent)));
  const specialDiscountPercent = Math.min(100, Math.max(0, numeric(line.specialDiscountPercent)));
  const discountMultiplier = Math.max(0, 1 - (discountPercent + specialDiscountPercent) / 100);
  const gross = money(purchasedQty * rate);
  const taxable = money(gross * discountMultiplier - numeric(line.schemeAmount));
  const cgst = money((taxable * numeric(line.cgstPercent)) / 100);
  const sgst = money((taxable * numeric(line.sgstPercent)) / 100);
  const igst = money((taxable * numeric(line.igstPercent)) / 100);
  const gst = money(cgst + sgst + igst);
  return { gross, taxable, cgst, sgst, igst, gst, total: money(taxable + gst) };
}

const headerDiscountTotal = (header: HeaderForm) => money(
  numeric(header.tradeDiscount) + numeric(header.specialDiscount) + numeric(header.cashDiscount)
  + numeric(header.damageAdjustment) + numeric(header.visibilityAmount) + numeric(header.creditDebitAdjustment),
);

export function calculateTotals(header: HeaderForm, lines: LineForm[]) {
  const lineAmounts = lines.map(calculateLine);
  const sum = (pick: (amounts: LineAmounts) => number) => money(lineAmounts.reduce((total, amounts) => total + pick(amounts), 0));
  const taxableAmount = sum(amounts => amounts.taxable);
  const totalCgst = sum(amounts => amounts.cgst);
  const totalSgst = sum(amounts => amounts.sgst);
  const totalIgst = sum(amounts => amounts.igst);
  const totalGst = money(totalCgst + totalSgst + totalIgst);
  const grossAmount = money(taxableAmount + headerDiscountTotal(header));
  const tcsAmount = money(numeric(header.tcsAmount));
  const rounding = money(numeric(header.rounding));
  const netPayable = money(taxableAmount + totalGst + tcsAmount + rounding);
  return { grossAmount, taxableAmount, totalCgst, totalSgst, totalIgst, totalGst, tcsAmount, rounding, netPayable };
}

const parseDateInput = (value: string) => isCalendarDate(value) ? new Date(`${value}T00:00:00`) : undefined;

function isExpiredLine(line: LineForm) {
  const month = numeric(line.expiryMonth);
  const year = numeric(line.expiryYear);
  if (!Number.isInteger(month) || !Number.isInteger(year)) return false;
  return new Date(year, month, 0, 23, 59, 59, 999).getTime() < Date.now();
}

export function missingStockFieldErrors(header: HeaderForm, lines: LineForm[]) {
  return [
    ...(!header.distributorDlNo.trim() ? ['distributorDlNo is required before review'] : []),
    ...(!header.goodsReceivedDate ? ['goodsReceivedDate is required before review'] : []),
    ...(header.billType === 'CREDIT' && !header.dueDate ? ['dueDate is required before review'] : []),
    ...lines.flatMap((line, index) => (['productName', 'packSize', 'packUnitType', 'hsnCode', 'batchNumber'] as const)
      .filter(field => field === 'packUnitType' ? !stockUnitFor(line.packUnitType) : !line[field].trim())
      .map(field => `Line ${index + 1}: ${field} is required before review`)),
  ];
}

export function validateDraft(header: HeaderForm, lines: LineForm[]) {
  const errors: string[] = [];
  const requiredHeader: Array<[keyof HeaderForm, string]> = [
    ['distributorName', 'Distributor name'], ['distributorGstin', 'Distributor GSTIN'], ['invoiceNumber', 'Invoice number'], ['invoiceDate', 'Invoice date'],
  ];
  for (const [key, label] of requiredHeader) {
    if (!header[key].trim()) errors.push(`${label} is required`);
  }
  if (!['CASH', 'CREDIT'].includes(header.billType)) errors.push('Select the verified bill type');
  const gstin = header.distributorGstin.trim().toUpperCase();
  if (gstin && !gstinFormatOk(gstin)) errors.push('Distributor GSTIN must be a valid 15-character GSTIN');

  const invoiceDate = parseDateInput(header.invoiceDate);
  const goodsDate = header.goodsReceivedDate ? parseDateInput(header.goodsReceivedDate) : undefined;
  const dueDate = header.dueDate ? parseDateInput(header.dueDate) : undefined;
  if (!invoiceDate) errors.push('Invoice date must be valid');
  if (header.goodsReceivedDate && !goodsDate) errors.push('Goods received date must be valid');
  if (header.dueDate && !dueDate) errors.push('Due date must be valid');
  if (invoiceDate && goodsDate && goodsDate < invoiceDate) errors.push('Goods received date cannot be before invoice date');
  if (invoiceDate && dueDate && dueDate < invoiceDate) errors.push('Due date cannot be before invoice date');
  if (Math.abs(numeric(header.rounding)) > 1) errors.push('Rounding adjustment cannot exceed Rs. 1');
  if (lines.length === 0) errors.push('At least one purchase line is required');

  lines.forEach((line, index) => {
    const prefix = `Line ${index + 1}`;
    if (!line.productName?.trim()) errors.push(`${prefix}: product is required`);
    for (const field of ['quantityPurchased', 'freeQuantity', 'purchaseRate', 'mrp', 'discountPercent', 'specialDiscountPercent', 'schemeAmount', 'cgstPercent', 'sgstPercent', 'igstPercent'] as const) {
      if (line[field].trim() && !Number.isFinite(Number(line[field]))) errors.push(`${prefix}: ${field} must be a finite number`);
    }
    if (Number(line.igstPercent) > 0 && (Number(line.cgstPercent) > 0 || Number(line.sgstPercent) > 0)) errors.push(`${prefix}: use either IGST or CGST and SGST, not both`);
    const purchased = numeric(line.quantityPurchased);
    const free = numeric(line.freeQuantity);
    if (!Number.isInteger(purchased) || !Number.isInteger(free)) errors.push(`${prefix}: purchase and free quantities must be whole numbers`);
    if (purchased < 0 || free < 0) errors.push(`${prefix}: quantities cannot be negative`);
    if (purchased + free <= 0) errors.push(`${prefix}: purchased plus free quantity must be greater than zero`);
    if (numeric(line.purchaseRate) < 0 || numeric(line.mrp) < 0) errors.push(`${prefix}: purchase rate and MRP cannot be negative`);
    if (purchaseExpiryInvalid(line.expiryMonth, line.expiryYear)) errors.push(`${prefix}: expiry month/year is invalid`);
    if (numeric(line.schemeAmount) < 0 || calculateLine(line).taxable < 0) errors.push(`${prefix}: scheme amount must be nonnegative and cannot exceed discounted line value`);
    const discount = numeric(line.discountPercent);
    const specialDiscount = numeric(line.specialDiscountPercent);
    if (discount < 0 || discount > 100 || specialDiscount < 0 || specialDiscount > 100) errors.push(`${prefix}: discount percentages must be between 0 and 100`);
    if (discount + specialDiscount > 100) errors.push(`${prefix}: combined discounts cannot exceed 100%`);
    for (const [field, label] of [[line.cgstPercent, 'CGST'], [line.sgstPercent, 'SGST'], [line.igstPercent, 'IGST']] as Array<[string, string]>) {
      const rate = numeric(field);
      if (rate < 0 || rate > 100) errors.push(`${prefix}: ${label} must be 0 to 100`);
    }
    if (line.ocrConfidence.trim()) {
      const confidence = numeric(line.ocrConfidence);
      if (confidence < 0 || confidence > 1) errors.push(`${prefix}: OCR confidence must be between 0 and 1`);
    }
  });
  return errors;
}

export const draftWarnings = (lines: LineForm[]) => lines
  .map((line, index) => isExpiredLine(line) ? `Line ${index + 1}: expired batches can be saved for correction but cannot be reviewed or committed` : undefined)
  .filter(Boolean) as string[];

function printedAmountErrors(printed: Fields, values: Record<string, unknown>, fields: Record<string, string>, prefix: string) {
  const errors: string[] = [];
  for (const [key, label] of Object.entries(fields)) {
    if (printed?.[key] != null && printed[key] !== '' && Math.abs(Math.round(Number(printed[key]) * 100) - Math.round(Number(values[key]) * 100)) > 100) {
      errors.push(`${prefix}${label} differs from the calculated amount. Correct the printed value or line entries against the original.`);
    }
  }
  return errors;
}

export function commitPreflightErrors(header: HeaderForm, lines: LineForm[], printed: Fields, missingStockFields: readonly string[]) {
  const errors = [...validateDraft(header, lines), ...reportedAmountErrors(printed), ...draftWarnings(lines), ...missingStockFields];
  errors.push(...printedAmountErrors(printed, calculateTotals(header, lines), printedHeaderAmounts(printed), 'Printed '));
  if (Array.isArray(printed?.items)) {
    printed.items.forEach((item: Record<string, unknown>, index: number) => {
      const line = lines[index];
      if (!line) return;
      const amounts = calculateLine(line);
      errors.push(...printedAmountErrors(item, { taxableAmount: amounts.taxable, gstAmount: amounts.gst, lineTotal: amounts.total }, reportedLineAmounts, `Line ${index + 1} printed `));
    });
  }
  return errors;
}
