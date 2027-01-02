import type { CreatePharmacyPurchaseInvoiceItemDto as Line } from './dto/pharmacy-purchase-invoice.dto';
import { canonicalPurchasePack, normalizedIdentity } from './purchase-invoice-identity';

export const REPEATED_COPY_FLAG = 'duplicate_invoice_copy_ignored';

const lineKey = (line: Line) => JSON.stringify([
  line.productName.toUpperCase().replace(/\s+/g, ''), normalizedIdentity(line.batchNumber),
  line.expiryMonth, line.expiryYear, line.quantityPurchased, line.freeQuantity || 0, line.mrp,
]);

const gstRate = (line: Line) => (line.cgstPercent || 0) + (line.sgstPercent || 0) + (line.igstPercent || 0);

const readValue = (read: unknown, value: unknown) => read === null || read === undefined || read === '' ? undefined : value;

// A narrower copy leaves columns out, so only a value the read left empty counts as "not printed here".
// A printed zero is a value: free goods can repeat a paid line with a 0.00 amount.
const printedValues = (line: Line, row: any) => [
  [row?.packSize ?? row?.pack, canonicalPurchasePack(line.packSize, line.packUnitType)],
  [row?.hsnCode ?? row?.hsn, normalizedIdentity(line.hsnCode)],
  [row?.purchaseRate ?? row?.rate ?? row?.ptr, line.purchaseRate],
  [row?.discountPercent ?? row?.discount, line.discountPercent],
  [row?.specialDiscountPercent, line.specialDiscountPercent],
  [row?.taxableAmount ?? row?.taxableValue, line.taxableAmount],
  [row?.gstPercent ?? row?.cgstPercent ?? row?.sgstPercent ?? row?.igstPercent, gstRate(line)],
  [row?.cgstPercent ?? row?.sgstPercent ?? row?.igstPercent, `${line.cgstPercent}/${line.sgstPercent}/${line.igstPercent}`],
].map(([read, value]) => readValue(read, value));

// The read may calculate these two when a copy does not print them, so they only have to agree within rounding.
const roundedAmounts = (line: Line, row: any) => [
  readValue(row?.gstAmount ?? row?.taxAmount, line.gstAmount),
  readValue(row?.lineTotal ?? row?.totalAmount ?? row?.amount, line.lineTotal),
] as (number | undefined)[];

/**
 * The rows to keep when every line of a read appears the same number of times, two or more: for each
 * line, the row with the most printed values and the serial number of its first appearance. Undefined
 * when the rows are not such repeats, including when two of them print different values.
 * `rows` are the read's own rows, in the same order as the normalized `lines`.
 */
export function repeatedLineSets(lines: Line[], rows: unknown[], within: (expected: number, actual: number) => boolean) {
  const groups = new Map<string, number[]>();
  lines.forEach((line, index) => groups.set(lineKey(line), [...(groups.get(lineKey(line)) || []), index]));
  const sets = [...groups.values()];
  const copies = sets[0]?.length ?? 0;
  if (copies < 2 || sets.some(set => set.length !== copies)) return;
  const values = lines.map((line, index) => printedValues(line, rows[index]));
  const amounts = lines.map((line, index) => roundedAmounts(line, rows[index]));
  const disagree = sets.some(set => values[set[0]].some((_, field) =>
    new Set(set.map(index => values[index][field]).filter(value => value !== undefined)).size > 1) ||
    amounts[set[0]].some((_, field) => {
      const read = set.map(index => amounts[index][field]).filter(value => value !== undefined);
      return read.length > 1 && !within(Math.max(...read), Math.min(...read));
    }));
  if (disagree) return;
  const printed = (index: number) => [...values[index], ...amounts[index]].filter(value => value !== undefined).length;
  return {
    copies,
    rows: sets.map(set => ({
      index: set.reduce((best, index) => printed(index) > printed(best) ? index : best),
      serialNumber: lines[set[0]].serialNumber,
    })),
  };
}

const taxableOf = (line: Line) => line.taxableAmount || line.quantityPurchased * line.purchaseRate *
  (1 - (line.discountPercent + (line.specialDiscountPercent || 0)) / 100) - (line.schemeAmount || 0);

/**
 * @cc [owner:nareshshah139,label:product] purchase-ocr-one-copy-per-bill
 * Rows that repeat line for line MUST be reduced to one set only when a printed taxable or net total
 * equals that one set and neither printed total equals all the repeats. Totals that cover every row,
 * or that settle nothing, MUST leave every row in place. So MUST a discount or adjustment below the
 * rows, which can bring a total down to one of two genuine rows.
 */
export function totalsCoverOneSet(
  lines: Line[],
  copies: number,
  bill: { taxableAmount?: number; netPayable?: number; charges: number; adjustments: (number | undefined)[] },
  within: (expected: number, actual: number) => boolean,
) {
  if (bill.adjustments.some(Boolean)) return false;
  const taxable = lines.reduce((sum, line) => sum + taxableOf(line), 0);
  const total = lines.reduce((sum, line) => sum + (line.lineTotal || taxableOf(line) * (1 + gstRate(line) / 100)), 0);
  const covers = (sets: number) =>
    (bill.taxableAmount !== undefined && within(sets * taxable, bill.taxableAmount)) ||
    (bill.netPayable !== undefined && within(sets * total + bill.charges, bill.netPayable));
  return covers(1) && !covers(copies);
}

/**
 * The location read may list every printed copy. Keeps as many rows of each line as were kept from
 * the read, preferring those it placed the most fields on. Rows that match no kept line are untouched.
 */
export function locatedRowsForKeptLines(located: any, items: any[]) {
  if (!Array.isArray(located?.items)) return located;
  const key = (row: any) => ['productName', 'batchNumber', 'packSize'].map(field => normalizedIdentity(row?.[field])).join('|');
  const wanted = new Map<string, number>();
  for (const item of items) wanted.set(key(item), (wanted.get(key(item)) || 0) + 1);
  const placed = (row: any) => Object.keys(row?.sourceRegions || {}).length;
  const kept = new Set([...located.items].sort((a, b) => placed(b) - placed(a)).filter(row => {
    const left = wanted.get(key(row));
    if (left === undefined) return true;
    wanted.set(key(row), left - 1);
    return left > 0;
  }));
  return { ...located, items: located.items.filter((row: unknown) => kept.has(row)) };
}
