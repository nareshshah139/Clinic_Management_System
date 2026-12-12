import { fieldWords, plainIssueText, splitFlags } from '../purchase-invoice-review';
import type { HeaderForm, LineForm } from '../purchase-invoice-types';
import { stockUnitFor } from '../stock-unit';
import type { Printed, PrintedLineKey } from './model';

export const reportedLineAmounts = { taxableAmount: 'Taxable', gstAmount: 'GST', lineTotal: 'Line total' } as const;
export const reportedHeaderAmounts = { grossAmount: 'Gross', taxableAmount: 'Taxable', totalCgst: 'CGST', totalSgst: 'SGST', totalIgst: 'IGST', totalGst: 'GST total', netPayable: 'Net payable' } as const;
export type ReportedAmountKey = keyof typeof reportedHeaderAmounts;

const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const TOLERANCE = 1;

export type LineAmounts = { gross: number; taxable: number; cgst: number; sgst: number; igst: number; gst: number; total: number };

/**
 * @cc [owner:nareshshah139,label:calculation] purchase-paise-rounding
 * An amount MUST round to whole paise on its decimal value, half away from zero, so 2.675 is 2.68 and -2.675 is
 * -2.68. Posting, comparing and showing an amount MUST all use this one rounding.
 */
export function paise(value: number) {
  const scaled = Number((Math.abs(value) * 100).toPrecision(15));
  return Math.sign(value) * Math.round(scaled);
}

export function money(value: number) {
  return paise(value) / 100;
}

const GROUPED = /^(?:\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d+)?$/;

/**
 * @cc [owner:nareshshah139,label:validation] purchase-amount-input
 * A typed amount MUST be stored as a plain number when its reading is unambiguous: en-IN ("1,00,000.50") or
 * international ("100,000.50") digit grouping and a leading minus sign, "-" or "−", are removed. Any other text MUST be
 * stored as typed, so it stays visible and invalid.
 */
export function plainAmount(text: string) {
  const trimmed = text.trim();
  const sign = /^[-−]/.test(trimmed) ? '-' : '';
  const digits = sign ? trimmed.slice(1).trim() : trimmed;
  if (GROUPED.test(digits)) return sign + digits.replace(/,/g, '');
  return sign && digits !== '' && Number.isFinite(Number(digits)) && !/^[-+]/.test(digits) ? sign + digits : text;
}

export function numeric(value: string | number | undefined | null) {
  if (value === '' || value === null || value === undefined) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function optionalString(value: string) {
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** A printed amount that can stand in for the calculated one: a finite number, never blank. */
export function printedNumber(value: string | null | undefined) {
  if (value === null || value === undefined || value.trim() === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

export function calculateLine(line: LineForm): LineAmounts {
  const discountPercent = Math.min(100, Math.max(0, numeric(line.discountPercent)));
  const specialDiscountPercent = Math.min(100, Math.max(0, numeric(line.specialDiscountPercent)));
  const discountMultiplier = Math.max(0, 1 - (discountPercent + specialDiscountPercent) / 100);
  const gross = money(numeric(line.quantityPurchased) * numeric(line.purchaseRate));
  const taxable = money(gross * discountMultiplier - numeric(line.schemeAmount));
  const cgst = money((taxable * numeric(line.cgstPercent)) / 100);
  const sgst = money((taxable * numeric(line.sgstPercent)) / 100);
  const igst = money((taxable * numeric(line.igstPercent)) / 100);
  const gst = money(cgst + sgst + igst);
  return { gross, taxable, cgst, sgst, igst, gst, total: money(taxable + gst) };
}

/** Bill adjustments a reviewer types in the totals details, each an amount. */
export const ADJUSTMENT_LABELS = {
  tradeDiscount: 'Trade discount', specialDiscount: 'Special discount', cashDiscount: 'Cash discount', damageAdjustment: 'Damage adjustment',
  visibilityAmount: 'Visibility amount', creditDebitAdjustment: 'Credit/debit adjustment', tcsAmount: 'TCS', rounding: 'Rounding',
} as const;

function headerDiscountTotal(header: HeaderForm) {
  return money(numeric(header.tradeDiscount) + numeric(header.specialDiscount) + numeric(header.cashDiscount)
    + numeric(header.damageAdjustment) + numeric(header.visibilityAmount) + numeric(header.creditDebitAdjustment));
}

export function calculateTotals(header: HeaderForm, lines: readonly LineForm[]) {
  const lineAmounts = lines.map(calculateLine);
  const sum = (key: keyof LineAmounts) => money(lineAmounts.reduce((total, line) => total + line[key], 0));
  const taxableAmount = sum('taxable');
  const totalCgst = sum('cgst');
  const totalSgst = sum('sgst');
  const totalIgst = sum('igst');
  const totalGst = money(totalCgst + totalSgst + totalIgst);
  const tcsAmount = money(numeric(header.tcsAmount));
  const rounding = money(numeric(header.rounding));
  return {
    grossAmount: money(taxableAmount + headerDiscountTotal(header)),
    taxableAmount, totalCgst, totalSgst, totalIgst, totalGst, tcsAmount, rounding,
    netPayable: money(taxableAmount + totalGst + tcsAmount + rounding),
  };
}

/**
 * @cc [owner:nareshshah139,label:calculation] purchase-receipt-margin-basis
 * Quantity summaries MUST use paid plus free quantities in each declared stock unit, without
 * multiplying by pack contents. Indicative margin MUST compare tax-exclusive MRP sales for
 * those received units with taxable line cost; missing MRP MUST remain unknown.
 */
export function calculateReceiptSummary(lines: readonly LineForm[]) {
  const paid = lines.reduce((sum, line) => sum + numeric(line.quantityPurchased), 0);
  const free = lines.reduce((sum, line) => sum + numeric(line.freeQuantity), 0);
  let expectedSales = 0;
  let taxableCost = 0;
  let marginKnown = lines.length > 0;
  for (const line of lines) {
    const quantity = Number(line.quantityPurchased) + Number(line.freeQuantity || 0);
    const mrp = Number(line.mrp);
    const gstRate = Number(line.cgstPercent || 0) + Number(line.sgstPercent || 0) + Number(line.igstPercent || 0);
    const cost = calculateLine(line).taxable;
    if (!Number.isFinite(quantity) || quantity <= 0 || Number(line.quantityPurchased) < 0 || Number(line.freeQuantity || 0) < 0
      || !Number.isFinite(mrp) || mrp <= 0 || !Number.isFinite(gstRate) || gstRate < 0 || !Number.isFinite(cost) || cost < 0) {
      marginKnown = false;
      continue;
    }
    expectedSales += (quantity * mrp) / (1 + gstRate / 100);
    taxableCost += cost;
  }
  return {
    paid, free, received: paid + free,
    marginPercent: marginKnown && expectedSales > 0 ? ((expectedSales - taxableCost) / expectedSales) * 100 : null,
  };
}

function parseDateInput(value: string) {
  const parsed = new Date(`${value}T00:00:00`);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function isExpiredLine(line: LineForm) {
  const month = numeric(line.expiryMonth);
  const year = numeric(line.expiryYear);
  if (!Number.isInteger(month) || !Number.isInteger(year)) return false;
  return new Date(year, month, 0, 23, 59, 59, 999).getTime() < Date.now();
}

/**
 * @cc [owner:nareshshah139,label:validation] purchase-expiry-bounds
 * Expiry checks and draft saves MUST reject missing, noninteger or out-of-range dates:
 * month 1–12 and year 2020–2100 inclusive. Invalid expiry MUST never be confirmable.
 */
export function purchaseExpiryInvalid(month: string, year: string) {
  const m = Number(month), y = Number(year);
  return !Number.isInteger(m) || m < 1 || m > 12 || !Number.isInteger(y) || y < 2020 || y > 2100;
}

export type DraftIssue = { scope: 'header' | 'bill' | number; field?: string; message: string };

export function draftIssues(header: HeaderForm, lines: readonly LineForm[]): DraftIssue[] {
  const issues: DraftIssue[] = [];
  const onHeader = (message: string, field?: string) => issues.push({ scope: 'header', field, message });
  for (const [key, label] of [['distributorName', 'Distributor name'], ['distributorGstin', 'Distributor GSTIN'], ['invoiceNumber', 'Invoice number'], ['invoiceDate', 'Invoice date']] as const) {
    if (!header[key].trim()) onHeader(`${label} is required`, key);
  }
  if (!['CASH', 'CREDIT'].includes(header.billType)) onHeader('Select the verified bill type', 'billType');
  const gstin = header.distributorGstin.trim().toUpperCase();
  if (gstin && !GSTIN_PATTERN.test(gstin)) onHeader('Distributor GSTIN must be a valid 15-character GSTIN', 'distributorGstin');
  const invoiceDate = parseDateInput(header.invoiceDate);
  const goodsDate = header.goodsReceivedDate ? parseDateInput(header.goodsReceivedDate) : undefined;
  const dueDate = header.dueDate ? parseDateInput(header.dueDate) : undefined;
  if (!invoiceDate) onHeader('Invoice date must be valid', 'invoiceDate');
  if (header.goodsReceivedDate && !goodsDate) onHeader('Goods received date must be valid', 'goodsReceivedDate');
  if (header.dueDate && !dueDate) onHeader('Due date must be valid', 'dueDate');
  if (invoiceDate && goodsDate && goodsDate < invoiceDate) onHeader('Goods received date cannot be before invoice date', 'goodsReceivedDate');
  if (invoiceDate && dueDate && dueDate < invoiceDate) onHeader('Due date cannot be before invoice date', 'dueDate');
  for (const [key, label] of Object.entries(ADJUSTMENT_LABELS) as [keyof typeof ADJUSTMENT_LABELS, string][]) {
    if (header[key].trim() && !Number.isFinite(Number(header[key]))) issues.push({ scope: 'bill', field: key, message: `${label} must be an amount, such as 1000.00` });
  }
  if (Math.abs(numeric(header.rounding)) > 1) issues.push({ scope: 'bill', field: 'rounding', message: 'Rounding adjustment cannot exceed Rs. 1' });
  if (lines.length === 0) issues.push({ scope: 'bill', message: 'At least one purchase line is required' });

  lines.forEach((line, index) => {
    const onLine = (message: string, field?: string) => issues.push({ scope: index, field, message: `Line ${index + 1}: ${message}` });
    if (!line.productName?.trim()) onLine('product is required', 'productName');
    for (const field of ['quantityPurchased', 'freeQuantity', 'purchaseRate', 'mrp', 'oldMrp', 'discountPercent', 'specialDiscountPercent', 'schemeAmount', 'cgstPercent', 'sgstPercent', 'igstPercent'] as const) {
      if (line[field].trim() && !Number.isFinite(Number(line[field]))) onLine(`${fieldWords(field)} must be a finite number`, field);
    }
    if (Number(line.igstPercent) > 0 && (Number(line.cgstPercent) > 0 || Number(line.sgstPercent) > 0)) onLine('use either IGST or CGST and SGST, not both', 'igstPercent');
    const purchased = numeric(line.quantityPurchased);
    const free = numeric(line.freeQuantity);
    if (!Number.isInteger(purchased) || !Number.isInteger(free)) onLine('purchase and free quantities must be whole numbers', Number.isInteger(purchased) ? 'freeQuantity' : 'quantityPurchased');
    if (purchased < 0 || free < 0) onLine('quantities cannot be negative', purchased < 0 ? 'quantityPurchased' : 'freeQuantity');
    if (purchased + free <= 0) onLine('purchased plus free quantity must be greater than zero', 'quantityPurchased');
    if (numeric(line.purchaseRate) < 0 || numeric(line.mrp) < 0) onLine('purchase rate and MRP cannot be negative', numeric(line.purchaseRate) < 0 ? 'purchaseRate' : 'mrp');
    if (purchaseExpiryInvalid(line.expiryMonth, line.expiryYear)) onLine('expiry month/year is invalid', 'expiryMonth');
    if (numeric(line.schemeAmount) < 0 || calculateLine(line).taxable < 0) onLine('scheme amount must be nonnegative and cannot exceed discounted line value', 'schemeAmount');
    const discount = numeric(line.discountPercent);
    const specialDiscount = numeric(line.specialDiscountPercent);
    if (discount < 0 || discount > 100 || specialDiscount < 0 || specialDiscount > 100) onLine('discount percentages must be between 0 and 100', discount < 0 || discount > 100 ? 'discountPercent' : 'specialDiscountPercent');
    if (discount + specialDiscount > 100) onLine('combined discounts cannot exceed 100%', 'discountPercent');
    for (const [field, label] of [['cgstPercent', 'CGST'], ['sgstPercent', 'SGST'], ['igstPercent', 'IGST']] as const) {
      const rate = numeric(line[field]);
      if (rate < 0 || rate > 100) onLine(`${label} must be 0 to 100`, field);
    }
    if (line.ocrConfidence.trim()) {
      const confidence = numeric(line.ocrConfidence);
      if (confidence < 0 || confidence > 1) onLine('OCR confidence must be between 0 and 1', 'ocrConfidence');
    }
  });
  return issues;
}

export function validateDraft(header: HeaderForm, lines: readonly LineForm[]) {
  return draftIssues(header, lines).map(issue => issue.message);
}

export function draftWarnings(lines: readonly LineForm[]) {
  return lines.flatMap((line, index) => isExpiredLine(line)
    ? [`Line ${index + 1}: expired batches can be saved for correction but cannot be reviewed or committed`] : []);
}

const STOCK_LINE_FIELDS = ['productName', 'packSize', 'packUnitType', 'hsnCode', 'batchNumber'] as const;

/** Fields the server requires before a bill can be reviewed or add stock, each named in words ("Due date is missing."). */
export function missingStockFields(header: HeaderForm, lines: readonly LineForm[]): DraftIssue[] {
  const missing = (field: string) => plainIssueText(`missing_${field}`);
  return [
    ...(!header.distributorDlNo.trim() ? [{ scope: 'header' as const, field: 'distributorDlNo', message: missing('distributorDlNo') }] : []),
    ...(!header.goodsReceivedDate ? [{ scope: 'header' as const, field: 'goodsReceivedDate', message: missing('goodsReceivedDate') }] : []),
    ...(header.billType === 'CREDIT' && !header.dueDate ? [{ scope: 'header' as const, field: 'dueDate', message: missing('dueDate') }] : []),
    ...lines.flatMap((line, index) => STOCK_LINE_FIELDS
      .filter(field => field === 'packUnitType' ? !stockUnitFor(line.packUnitType) : !line[field].trim())
      .map(field => ({ scope: index, field, message: `Line ${index + 1}: ${missing(field)}` }))),
  ];
}

export function buildDraftPayload(header: HeaderForm, lines: readonly LineForm[]) {
  const totals = calculateTotals(header, lines);
  const payload: Record<string, unknown> = {
    distributorName: header.distributorName.trim(),
    distributorAddress: optionalString(header.distributorAddress),
    distributorGstin: header.distributorGstin.trim().toUpperCase(),
    distributorDlNo: header.distributorDlNo.trim(),
    distributorFoodLicense: optionalString(header.distributorFoodLicense),
    invoiceNumber: header.invoiceNumber.trim(),
    invoiceDate: header.invoiceDate,
    goodsReceivedDate: optionalString(header.goodsReceivedDate),
    billType: header.billType,
    dueDate: header.billType === 'CREDIT' ? optionalString(header.dueDate) : undefined,
    eWayBillNo: optionalString(header.eWayBillNo),
    casesTransport: optionalString(header.casesTransport),
    lrNo: optionalString(header.lrNo),
    salesmanName: optionalString(header.salesmanName),
    salesmanContact: optionalString(header.salesmanContact),
    buyerCode: optionalString(header.buyerCode),
    doctorNameOrRegNo: header.doctorNameOrRegNo.trim(),
    urcCode: optionalString(header.urcCode),
    handwrittenNotes: optionalString(header.handwrittenNotes),
    source: header.source,
    grossAmount: totals.grossAmount,
    tradeDiscount: money(numeric(header.tradeDiscount)),
    specialDiscount: money(numeric(header.specialDiscount)),
    cashDiscount: money(numeric(header.cashDiscount)),
    damageAdjustment: money(numeric(header.damageAdjustment)),
    visibilityAmount: money(numeric(header.visibilityAmount)),
    creditDebitAdjustment: money(numeric(header.creditDebitAdjustment)),
    taxableAmount: totals.taxableAmount,
    totalCgst: totals.totalCgst,
    totalSgst: totals.totalSgst,
    totalIgst: totals.totalIgst,
    totalGst: totals.totalGst,
    tcsAmount: totals.tcsAmount,
    rounding: totals.rounding,
    netPayable: totals.netPayable,
    items: lines.map((line, index) => {
      const amounts = calculateLine(line);
      return {
        ocrSourceRef: line.ocrSourceRef,
        ocrLineKey: line.ocrLineKey,
        serialNumber: Number(line.serialNumber || index + 1),
        recordPackOnProduct: line.recordPackOnProduct || undefined,
        productName: line.productName.trim(),
        manufacturer: line.manufacturer.trim(),
        packSize: line.packSize.trim(),
        packUnitType: line.packUnitType.trim(),
        likelyPackUnitType: line.likelyPackUnitType || undefined,
        hsnCode: line.hsnCode.trim(),
        batchNumber: line.batchNumber.trim(),
        expiryMonth: Number(line.expiryMonth),
        expiryYear: Number(line.expiryYear),
        quantityPurchased: money(numeric(line.quantityPurchased)),
        freeQuantity: money(numeric(line.freeQuantity)),
        mrp: money(numeric(line.mrp)),
        oldMrp: line.oldMrp.trim() ? money(numeric(line.oldMrp)) : undefined,
        discountPercent: money(numeric(line.discountPercent)),
        specialDiscountPercent: money(numeric(line.specialDiscountPercent)),
        schemeAmount: money(numeric(line.schemeAmount)),
        purchaseRate: money(numeric(line.purchaseRate)),
        taxableAmount: amounts.taxable,
        cgstPercent: money(numeric(line.cgstPercent)),
        sgstPercent: money(numeric(line.sgstPercent)),
        igstPercent: money(numeric(line.igstPercent)),
        gstAmount: amounts.gst,
        lineTotal: amounts.total,
        ocrConfidence: line.ocrConfidence.trim() ? numeric(line.ocrConfidence) : undefined,
        ocrFlags: splitFlags(line.ocrFlags) || [],
      };
    }),
  };
  Object.keys(payload).forEach(key => { if (payload[key] === undefined) delete payload[key]; });
  return payload;
}

export function reportedAmountErrors(printed: Printed, lines: readonly LineForm[]): string[] {
  const invalid = (value: string | null | undefined) => value !== null && value !== undefined && (value.trim() === '' || !Number.isFinite(Number(value)) || Number(value) < 0);
  return [
    ...Object.entries(reportedHeaderAmounts).flatMap(([key, label]) => invalid(printed.header[key as ReportedAmountKey])
      ? [`Reported ${label}: enter a non-negative amount from the invoice.`] : []),
    ...lines.flatMap((line, index) => Object.entries(reportedLineAmounts).flatMap(([key, label]) => invalid(printed.lines[line.localId]?.[key as PrintedLineKey])
      ? [`Line ${index + 1} reported ${label}: enter a non-negative amount from the invoice.`] : [])),
  ];
}

/**
 * Printed amounts are evidence from the document, independent of calculations. A changed quantity or rate
 * MUST produce a mismatch until the printed value is explicitly corrected, also when rows are added or removed,
 * so each printed line amount follows its line, not its position. Each MUST post rounded to paise, as the table shows it.
 */
export function preserveInvoiceTotals<T extends Record<string, unknown>>(payload: T, printed: Printed, lines: readonly LineForm[]): T {
  const copy = (target: Record<string, unknown>, source: Partial<Record<string, string | null>> | undefined, keys: readonly string[]) => {
    for (const key of keys) {
      const value = printedNumber(source?.[key]);
      if (value !== undefined) target[key] = money(value);
    }
  };
  const items = Array.isArray(payload.items) ? payload.items.map((item: Record<string, unknown>, index: number) => {
    const next = { ...item };
    const id = lines[index]?.localId;
    if (id) copy(next, printed.lines[id], Object.keys(reportedLineAmounts));
    return next;
  }) : payload.items;
  const result: Record<string, unknown> = { ...payload, items };
  copy(result, printed.header, Object.keys(reportedHeaderAmounts));
  return result as T;
}

export type AmountDiff =
  | { scope: 'header'; key: ReportedAmountKey; printed: number; calculated: number }
  | { scope: 'line'; localId: string; position: number; key: PrintedLineKey; printed: number; calculated: number };

const differs = (printed: number | undefined, calculated: number) => printed !== undefined && Math.abs(paise(printed) - paise(calculated)) > paise(TOLERANCE);

export function lineAmountDiffs(lines: readonly LineForm[], printed: Printed): Extract<AmountDiff, { scope: 'line' }>[] {
  return lines.flatMap((line, position) => {
    const amounts = calculateLine(line);
    const calculated: Record<PrintedLineKey, number> = { taxableAmount: amounts.taxable, gstAmount: amounts.gst, lineTotal: amounts.total };
    return (Object.keys(reportedLineAmounts) as PrintedLineKey[]).flatMap(key => {
      const value = printedNumber(printed.lines[line.localId]?.[key]);
      return differs(value, calculated[key]) ? [{ scope: 'line' as const, localId: line.localId, position, key, printed: value!, calculated: calculated[key] }] : [];
    });
  });
}

const GST_SPLIT = ['totalCgst', 'totalSgst', 'totalIgst'] as const;

/**
 * @cc [owner:nareshshah139,label:product;calculation] purchase-unprinted-gst-split
 * A bill that prints a positive GST total and no CGST, SGST or IGST amount (read as 0, blank or not printed) MUST NOT
 * have those split amounts compared with the calculated split; saving MUST keep them as stored, so a reopened bill still
 * reads them as unprinted. Any printed non-zero split amount MUST keep all three compared, and the printed GST total
 * MUST always be compared.
 */
export function comparedPrinted(header: Printed['header']): Printed['header'] {
  const total = printedNumber(header.totalGst);
  const unprinted = total !== undefined && total > 0 && GST_SPLIT.every(key => header[key] === null || header[key]!.trim() === '' || Number(header[key]) === 0);
  return unprinted ? { ...header, totalCgst: null, totalSgst: null, totalIgst: null } : header;
}

export function amountDiffs(header: HeaderForm, lines: readonly LineForm[], printed: Printed): AmountDiff[] {
  const totals = calculateTotals(header, lines);
  const compared = comparedPrinted(printed.header);
  const headerDiffs = (Object.keys(reportedHeaderAmounts) as ReportedAmountKey[]).flatMap(key => {
    const value = printedNumber(compared[key]);
    return differs(value, totals[key]) ? [{ scope: 'header' as const, key, printed: value!, calculated: totals[key] }] : [];
  });
  return [...headerDiffs, ...lineAmountDiffs(lines, printed)];
}

export function amountDiffMessage(diff: AmountDiff) {
  const subject = diff.scope === 'header' ? `Printed ${reportedHeaderAmounts[diff.key]}` : `Line ${diff.position + 1} printed ${reportedLineAmounts[diff.key]}`;
  return `${subject} differs from the calculated amount. Correct the printed value or line entries against the original.`;
}
