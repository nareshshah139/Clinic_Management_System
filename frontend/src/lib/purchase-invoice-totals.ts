type Fields = Record<string, unknown>;
export const reportedLineAmounts = { taxableAmount: 'Taxable', gstAmount: 'GST', lineTotal: 'Line total' };
export const reportedHeaderAmounts = { grossAmount: 'Gross', taxableAmount: 'Taxable', totalCgst: 'CGST', totalSgst: 'SGST', totalIgst: 'IGST', totalGst: 'GST total', netPayable: 'Net payable' };
export type ReportedAmountKey = keyof typeof reportedHeaderAmounts;
const gstSplitKeys = ['totalCgst', 'totalSgst', 'totalIgst'] as const;

/**
 * @cc [owner:nareshshah139,label:product;calculation] purchase-unprinted-gst-split
 * A bill that prints a positive GST total and no CGST, SGST or IGST amount (read as 0, null or
 * absent) MUST NOT have those split amounts compared with the calculated split, and saving MUST
 * keep them as 0 so a reopened draft still reads them as unprinted. Any printed non-zero split
 * amount MUST keep all three compared, and the printed GST total MUST always be compared.
 */
export function printedHeaderAmounts(printed: Fields | null): Partial<typeof reportedHeaderAmounts> {
  const total = Number(printed?.totalGst);
  const unprintedSplit = Number.isFinite(total) && total > 0 && gstSplitKeys.every(key => {
    const value = printed?.[key];
    return value === undefined || value === null || value === '' || Number(value) === 0;
  });
  if (!unprintedSplit) return reportedHeaderAmounts;
  return Object.fromEntries(Object.entries(reportedHeaderAmounts).filter(([key]) => !(gstSplitKeys as readonly string[]).includes(key)));
}

const taxableNotRead = (values: Fields) => Array.isArray(values.ocrFlags) && values.ocrFlags.includes('missing_taxableAmount');
const without = (values: Fields, keys: string[]): Fields => Object.fromEntries(Object.entries(values).filter(([key]) => !keys.includes(key)));
const headerAdjustments = ['tradeDiscount', 'specialDiscount', 'cashDiscount', 'damageAdjustment', 'visibilityAmount', 'creditDebitAdjustment'];
const splitRates = { totalCgst: 'cgstPercent', totalSgst: 'sgstPercent', totalIgst: 'igstPercent' };
const sumOf = <T,>(values: T[], amount: (value: T) => unknown) => values.reduce((total, value) => total + Number(amount(value) || 0), 0);
const rateAmount = (item: Fields, rate: string) => Math.round(Number(item.taxableAmount || 0) * Number(item[rate] || 0)) / 100;
const matches = (value: unknown, calculated: number) => Math.abs(Number(value || 0) - calculated) < 0.05;
const rowGst = (item: Fields) => sumOf(Object.values(splitRates), rate => rateAmount(item, rate));

export function amountsAsRead(draft: Fields | null): Fields | null {
  if (!draft) return null;
  const rows: Fields[] = Array.isArray(draft.items) ? draft.items : [];
  const billUnread = taxableNotRead(draft);
  const derived: string[] = [];
  if (billUnread) {
    derived.push('taxableAmount');
    if (matches(draft.grossAmount, Number(draft.taxableAmount || 0) + sumOf(headerAdjustments, key => draft[key]))) derived.push('grossAmount');
  }
  if (rows.some(item => taxableNotRead(item) && matches(item.gstAmount, rowGst(item))) && matches(draft.totalGst, sumOf(rows, item => item.gstAmount)) &&
    Object.entries(splitRates).every(([key, rate]) => matches(draft[key], 0) || matches(draft[key], sumOf(rows, item => rateAmount(item, rate))))) {
    derived.push('totalGst', ...gstSplitKeys);
  }
  const header = without(draft, derived);
  if (!Array.isArray(draft.items)) return header;
  const items = rows.map(item => {
    if (!taxableNotRead(item)) return item;
    const taxable = Number(item.taxableAmount || 0);
    const gst = rowGst(item);
    return without(item, ['taxableAmount',
      ...(matches(item.gstAmount, gst) ? ['gstAmount'] : []),
      ...(matches(item.lineTotal, taxable + gst) || matches(item.lineTotal, taxable + Number(item.gstAmount || 0)) ? ['lineTotal'] : [])]);
  });
  return { ...header, items };
}

export function headerReviewValues<T extends Record<string, unknown>>(header: T, printed: Fields | null) {
  const net = printed?.netPayable;
  return { ...header, printedAmounts: JSON.stringify(printed), netPayable: net === undefined || net === null ? '' : String(net) } as Record<string, string>;
}
export function reportedAmountErrors(original: Fields | null): string[] {
  if (!original) return [];
  const check = (values: Fields, labels: Fields, prefix: string) => Object.entries(labels).flatMap(([key, label]) => {
    const value = values[key];
    if (value === undefined || value === null) return [];
    return value === '' || !Number.isFinite(Number(value)) || Number(value) < 0 ? [`${prefix} ${label}: enter a non-negative amount from the invoice.`] : [];
  });
  return [...check(original, reportedHeaderAmounts, 'Reported'),
    ...(Array.isArray(original.items) ? original.items.flatMap((item: Fields, index: number) => check(item, reportedLineAmounts, `Line ${index + 1} reported`)) : [])];
}
const copyAmounts = (target: Fields, source: Fields, keys: string[]) => {
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value))) target[key] = Number(value);
  }
};

// Reported amounts are evidence from the document, independent of calculations.
// A changed quantity/rate must produce a mismatch until the reported value is
// explicitly corrected, including when rows are added or removed.
export function preserveInvoiceTotals(payload: Fields, original: Fields | null): Fields {
  if (!original) return payload;
  const previous: Fields[] = Array.isArray(original.items) ? original.items : [];
  const items = Array.isArray(payload.items) ? payload.items.map((item: Fields, index: number) => {
    const next = { ...item };
    if (previous[index]) copyAmounts(next, previous[index], Object.keys(reportedLineAmounts));
    return next;
  }) : payload.items;
  const result = { ...payload, items };
  // An unprinted split is kept as its stored 0, so reopening the draft still reads it as unprinted.
  copyAmounts(result, original, Object.keys(reportedHeaderAmounts));
  return result;
}
