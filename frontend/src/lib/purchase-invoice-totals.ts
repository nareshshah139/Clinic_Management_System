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

export function amountsAsRead(draft: Fields | null): Fields | null {
  if (!draft) return null;
  let header = draft;
  if (taxableNotRead(draft)) {
    const derivedGross = headerAdjustments.reduce((total, key) => total + Number(draft[key] || 0), Number(draft.taxableAmount || 0));
    header = without(draft, ['taxableAmount',
      ...(Math.abs(Number(draft.grossAmount) - derivedGross) < 0.005 ? ['grossAmount'] : []),
      ...(Number(draft.totalGst) === 0 ? ['totalGst', ...gstSplitKeys] : [])]);
  }
  if (!Array.isArray(header.items)) return header;
  const items = header.items.map((item: Fields) => taxableNotRead(item)
    ? without(item, ['taxableAmount',
      ...(Number(item.gstAmount) === 0 ? ['gstAmount'] : []),
      ...(Number(item.lineTotal) === Number(item.gstAmount) ? ['lineTotal'] : [])])
    : item);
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
