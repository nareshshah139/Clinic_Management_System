import type { CatalogueResolution } from '../purchase-invoice-catalogue';
import { purchaseBlockingIssues, splitFlags } from '../purchase-invoice-review';
import type { HeaderForm, LineForm } from '../purchase-invoice-types';
import { flagsAfterUndo, parseLearnedCorrections, serializeLearnedCorrections, undoLearnedCorrection, type LearnedCorrection } from '../purchase-learning';
import { stockUnitLabel } from '../stock-unit';
import type { FixPatch, SuggestedFix } from '../purchase-suggested-fixes';
import { calculateLine, calculateTotals, paise, plainAmount, printedNumber, type ReportedAmountKey } from './calc';
import type { EvidenceRecord } from './persist';

export type LocalId = LineForm['localId'];
export type RowId = 'header' | LocalId;
export type PrintedKey = ReportedAmountKey;
export type PrintedLineKey = 'taxableAmount' | 'gstAmount' | 'lineTotal';
export type PrintedLine = Record<PrintedLineKey, string | null>;
/** Amounts as printed on the bill. null means the bill does not print it. */
export type Printed = { header: Record<PrintedKey, string | null>; lines: Record<LocalId, PrintedLine> };

export type HeaderCell = 'distributorName' | 'distributorGstin' | 'invoiceNumber' | 'invoiceDate' | 'goodsReceivedDate' | 'billType' | 'dueDate'
  | 'distributorDlNo' | 'distributorAddress' | 'distributorFoodLicense' | 'doctorNameOrRegNo' | 'eWayBillNo' | 'lrNo' | 'buyerCode' | 'urcCode'
  | 'salesmanName' | 'salesmanContact' | 'handwrittenNotes';
export type LineCell = 'productName' | 'batchNumber' | 'expiry' | 'quantityPurchased' | 'freeQuantity' | 'purchaseRate' | 'gst' | 'lineTotal'
  | 'packSize' | 'packUnitType' | 'hsnCode' | 'manufacturer' | 'mrp' | 'oldMrp' | 'discountPercent' | 'specialDiscountPercent' | 'schemeAmount'
  | 'taxableAmount' | 'gstAmount';
export type AdjustmentKey = 'tradeDiscount' | 'specialDiscount' | 'cashDiscount' | 'damageAdjustment' | 'visibilityAmount' | 'creditDebitAdjustment' | 'tcsAmount' | 'rounding';
export type TotalsCell = PrintedKey | AdjustmentKey;
export type CellRef =
  | { row: 'header'; field: HeaderCell }
  | { row: LocalId; field: LineCell }
  | { row: 'totals'; field: TotalsCell };

type LineData = { line: LineForm; printed: PrintedLine };
type TotalsData = { header: HeaderForm; printed: Printed['header'] };
export type CellSpec<F extends string, D> = {
  field: F;
  label: string;
  place: 'row' | 'detail';
  /** DOM id suffixes. The first is the cell's own id; the rest are ids the cell also answers to. */
  ids: readonly string[];
  /**
   * A money value, stored as a plain number. Outside editing an amount shows rounded to paise, as it posts; a price (rate,
   * MRP) shows every decimal it holds, since the line's amounts are calculated from all of them.
   */
  money?: 'amount' | 'price';
  read: (data: D) => string;
  write: (data: D, value: string) => D;
};

const pad = (month: string) => /^\d$/.test(month) ? `0${month}` : month;
const numberText = (value: string) => value.trim() !== '' && Number.isFinite(Number(value)) ? String(Number(value)) : value;

export function formatExpiry(month: string, year: string) {
  return year ? `${pad(month)}/${year}` : month;
}

export function parseExpiry(text: string): { expiryMonth: string; expiryYear: string } {
  const parts = /^(\d{1,2})\s*[/.-]\s*(\d{2}|\d{4})$/.exec(text.trim());
  if (!parts) return { expiryMonth: text.trim(), expiryYear: '' };
  return { expiryMonth: String(Number(parts[1])), expiryYear: parts[2].length === 2 ? `20${parts[2]}` : parts[2] };
}

const RATES = ['cgstPercent', 'sgstPercent', 'igstPercent'] as const;

export function formatGst(line: Pick<LineForm, 'cgstPercent' | 'sgstPercent' | 'igstPercent'>) {
  if (RATES.some(field => line[field].trim() !== '' && !Number.isFinite(Number(line[field])))) return [line.cgstPercent, line.sgstPercent, line.igstPercent].filter(Boolean).join(' ');
  const [cgst, sgst, igst] = RATES.map(field => Number(line[field] || 0));
  return igst && !cgst && !sgst ? `IGST ${igst}` : `${cgst}+${sgst}`;
}

/** "9+9" splits, "IGST 18" or "18 IGST" is IGST, a single "18" or "18%" splits in halves. */
export function parseGst(text: string): Pick<LineForm, 'cgstPercent' | 'sgstPercent' | 'igstPercent'> {
  const value = text.trim().toUpperCase();
  const igst = /^I(?:GST)?\s*(\d+(?:\.\d+)?)%?$/.exec(value) || /^(\d+(?:\.\d+)?)%?\s*I(?:GST)?$/.exec(value);
  if (igst) return { cgstPercent: '0', sgstPercent: '0', igstPercent: numberText(igst[1]) };
  const split = /^(\d+(?:\.\d+)?)%?\s*\+\s*(\d+(?:\.\d+)?)%?$/.exec(value);
  if (split) return { cgstPercent: numberText(split[1]), sgstPercent: numberText(split[2]), igstPercent: '0' };
  const whole = /^(\d+(?:\.\d+)?)%?$/.exec(value);
  if (whole) return { cgstPercent: String(Number(whole[1]) / 2), sgstPercent: String(Number(whole[1]) / 2), igstPercent: '0' };
  return { cgstPercent: text.trim(), sgstPercent: '', igstPercent: '' };
}

const lineField = (field: keyof LineForm & LineCell, label: string, place: 'row' | 'detail', id: string): CellSpec<LineCell, LineData> => ({
  field, label, place, ids: [id],
  read: ({ line }) => String(line[field] ?? ''),
  write: (data, value) => ({ ...data, line: { ...data.line, [field]: value } }),
});
const printedLineField = (field: PrintedLineKey, label: string, place: 'row' | 'detail'): CellSpec<LineCell, LineData> => ({
  field, label: `Reported ${label}`, place, ids: [`reported-${field}`], money: 'amount',
  read: ({ printed }) => printed[field] ?? '',
  write: (data, value) => ({ ...data, printed: { ...data.printed, [field]: value.trim() === '' ? null : value.trim() } }),
});

export const LINE_CELLS: readonly CellSpec<LineCell, LineData>[] = [
  lineField('productName', 'Product', 'row', 'product'),
  lineField('batchNumber', 'Batch', 'row', 'batch'),
  {
    field: 'expiry', label: 'Expiry', place: 'row', ids: ['expiry-month', 'expiry-year'],
    read: ({ line }) => formatExpiry(line.expiryMonth, line.expiryYear),
    write: (data, value) => ({ ...data, line: { ...data.line, ...parseExpiry(value) } }),
  },
  lineField('quantityPurchased', 'Paid Qty', 'row', 'qty'),
  lineField('freeQuantity', 'Free Qty', 'row', 'free-qty'),
  { ...lineField('purchaseRate', 'Rate', 'row', 'rate'), money: 'price' },
  {
    field: 'gst', label: 'GST %', place: 'row', ids: ['cgst', 'sgst', 'igst'],
    read: ({ line }) => formatGst(line),
    write: (data, value) => ({ ...data, line: { ...data.line, ...parseGst(value) } }),
  },
  printedLineField('lineTotal', 'Line total', 'row'),
  lineField('packSize', 'Pack Size', 'detail', 'pack-size'),
  { ...lineField('packUnitType', 'Stock unit', 'detail', 'unit'), read: ({ line }) => stockUnitLabel(line.packUnitType) ?? line.packUnitType },
  lineField('hsnCode', 'HSN', 'detail', 'hsn'),
  lineField('manufacturer', 'Manufacturer (optional)', 'detail', 'manufacturer'),
  { ...lineField('mrp', 'MRP', 'detail', 'mrp'), money: 'price' },
  { ...lineField('oldMrp', 'Old MRP', 'detail', 'old-mrp'), money: 'price' },
  lineField('discountPercent', 'Disc %', 'detail', 'discount'),
  lineField('specialDiscountPercent', 'Special %', 'detail', 'special-discount'),
  { ...lineField('schemeAmount', 'Scheme amount (₹)', 'detail', 'scheme'), money: 'amount' },
  printedLineField('taxableAmount', 'Taxable', 'detail'),
  printedLineField('gstAmount', 'GST', 'detail'),
];

const headerField = (field: HeaderCell, label: string, place: 'row' | 'detail', id: string): CellSpec<HeaderCell, HeaderForm> => ({
  field, label, place, ids: [id],
  read: header => header[field],
  write: (header, value) => ({ ...header, [field]: field === 'billType' ? billType(value) : value }),
});
const billType = (value: string) => {
  const upper = value.trim().toUpperCase();
  return upper === 'CASH' || upper === 'CREDIT' ? upper : '';
};

export const HEADER_CELLS: readonly CellSpec<HeaderCell, HeaderForm>[] = [
  headerField('distributorName', 'Distributor', 'row', 'distributor-name'),
  headerField('distributorGstin', 'GSTIN', 'row', 'distributor-gstin'),
  headerField('invoiceNumber', 'Invoice No.', 'row', 'invoice-number'),
  headerField('invoiceDate', 'Invoice Date', 'row', 'invoice-date'),
  headerField('goodsReceivedDate', 'Goods Received', 'row', 'goods-date'),
  headerField('billType', 'Bill Type', 'row', 'bill-type'),
  headerField('dueDate', 'Due Date', 'row', 'due-date'),
  headerField('distributorDlNo', 'DL No.', 'detail', 'distributor-dl'),
  headerField('distributorAddress', 'Distributor address', 'detail', 'distributor-address'),
  headerField('distributorFoodLicense', 'Food License', 'detail', 'food-license'),
  headerField('doctorNameOrRegNo', 'Doctor / Reg. No. (optional)', 'detail', 'doctor-reg'),
  headerField('eWayBillNo', 'E-Way Bill', 'detail', 'eway-bill'),
  headerField('lrNo', 'LR No.', 'detail', 'lr-no'),
  headerField('buyerCode', 'Buyer Code', 'detail', 'buyer-code'),
  headerField('urcCode', 'URC Code', 'detail', 'urc-code'),
  headerField('salesmanName', 'Salesman', 'detail', 'salesman'),
  headerField('salesmanContact', 'Salesman Contact', 'detail', 'salesman-contact'),
  headerField('handwrittenNotes', 'Notes', 'detail', 'purchase-notes'),
];

const printedHeaderField = (field: PrintedKey, label: string, place: 'row' | 'detail'): CellSpec<TotalsCell, TotalsData> => ({
  field, label: `Reported ${label}`, place, ids: [`invoice-reported-${field}`], money: 'amount',
  read: ({ printed }) => printed[field] ?? '',
  write: (data, value) => ({ ...data, printed: { ...data.printed, [field]: value.trim() === '' ? null : value.trim() } }),
});
const adjustmentField = (field: AdjustmentKey, label: string, id: string): CellSpec<TotalsCell, TotalsData> => ({
  field, label, place: 'detail', ids: [id], money: 'amount',
  read: ({ header }) => header[field],
  write: (data, value) => ({ ...data, header: { ...data.header, [field]: value } }),
});

export const TOTALS_CELLS: readonly CellSpec<TotalsCell, TotalsData>[] = [
  printedHeaderField('grossAmount', 'Gross', 'row'),
  printedHeaderField('taxableAmount', 'Taxable', 'row'),
  printedHeaderField('totalGst', 'GST total', 'row'),
  printedHeaderField('netPayable', 'Net payable', 'row'),
  printedHeaderField('totalCgst', 'CGST', 'detail'),
  printedHeaderField('totalSgst', 'SGST', 'detail'),
  printedHeaderField('totalIgst', 'IGST', 'detail'),
  adjustmentField('tradeDiscount', 'Trade Disc.', 'trade-discount'),
  adjustmentField('specialDiscount', 'Special Disc.', 'special-discount'),
  adjustmentField('cashDiscount', 'Cash Disc.', 'cash-discount'),
  adjustmentField('damageAdjustment', 'Damage Adj.', 'damage-adjustment'),
  adjustmentField('visibilityAmount', 'Visibility', 'visibility-amount'),
  adjustmentField('creditDebitAdjustment', 'Cr/Db Adj.', 'credit-debit-adjustment'),
  adjustmentField('tcsAmount', 'TCS', 'tcs-amount'),
  adjustmentField('rounding', 'Rounding', 'rounding'),
];

export function cellDomId(ref: CellRef) {
  if (ref.row === 'header') return HEADER_CELLS.find(spec => spec.field === ref.field)!.ids[0];
  if (ref.row === 'totals') return TOTALS_CELLS.find(spec => spec.field === ref.field)!.ids[0];
  return `${ref.row}-${LINE_CELLS.find(spec => spec.field === ref.field)!.ids[0]}`;
}

export function cellForField(row: 'header' | LocalId, field: string): CellRef | null {
  if (row === 'header') {
    if (HEADER_CELLS.some(spec => spec.field === field)) return { row, field: field as HeaderCell };
    return TOTALS_CELLS.some(spec => spec.field === field) ? { row: 'totals', field: field as TotalsCell } : null;
  }
  const composite = field === 'expiryMonth' || field === 'expiryYear' ? 'expiry' : (RATES as readonly string[]).includes(field) ? 'gst' : field;
  return LINE_CELLS.some(spec => spec.field === composite) ? { row, field: composite as LineCell } : null;
}

/** The line cell that answers to a DOM id suffix, such as `cgst` for the GST cell. */
export function cellForTarget(row: LocalId, target: string): CellRef | null {
  const spec = LINE_CELLS.find(entry => entry.ids.includes(target));
  return spec ? { row, field: spec.field } : null;
}

export type RowValues = Readonly<Record<string, string>>;
/** Who verified a row, as the server stamped it. A verification made in this tab has none: it is the current user's. */
export type Verifier = { id: string; name?: string };
export type RowEvidence = {
  base: RowValues;
  verified: null | { crop: boolean; at: string; by?: Verifier };
  /** The reviewer verified or un-verified this row since the reading loaded, so a late saved record leaves it alone. */
  acted?: true;
};

export type ReviewState = {
  header: HeaderForm;
  /** Lines carry no flags here; flags live in `flags`, as read. */
  lines: LineForm[];
  printed: Printed;
  flags: { header: string[]; lines: Record<LocalId, string[]> };
  headerLearned: LearnedCorrection[];
  products: Record<LocalId, CatalogueResolution>;
  evidence: Record<RowId, RowEvidence>;
  billWide: Record<string, BillWidePick>;
  revision: string | null;
  /** Line ids in the order the saved invoice holds them, so a saved line issue finds its line after adds and removes. */
  savedLines: LocalId[];
};

type FieldChange<T> = { before: Partial<T>; wrote: Partial<T> };
type BillWidePick = { choice: number; lines: Record<LocalId, { line: FieldChange<LineForm>; printed: FieldChange<PrintedLine> }>; printedHeader: FieldChange<Printed['header']> };

export const EMPTY_PRINTED_LINE: PrintedLine = { taxableAmount: null, gstAmount: null, lineTotal: null };
const PRINTED_KEYS: readonly PrintedKey[] = ['grossAmount', 'taxableAmount', 'totalCgst', 'totalSgst', 'totalIgst', 'totalGst', 'netPayable'];
const LINE_KEYS: readonly PrintedLineKey[] = ['taxableAmount', 'gstAmount', 'lineTotal'];

const printedText = (value: unknown) => value === null || value === undefined ? null : String(value);

/** Printed amounts from a saved or scanned reading, whose items follow line order. */
export function printedFromReported(reported: Record<string, unknown> | null | undefined, lines: readonly Pick<LineForm, 'localId'>[]): Printed {
  const items: Record<string, unknown>[] = Array.isArray(reported?.items) ? reported.items : [];
  return {
    header: Object.fromEntries(PRINTED_KEYS.map(key => [key, printedText(reported?.[key])])) as Printed['header'],
    lines: Object.fromEntries(lines.map((line, index) => [line.localId, Object.fromEntries(LINE_KEYS.map(key => [key, printedText(items[index]?.[key])])) as PrintedLine])),
  };
}

const productIdentity = (resolution: CatalogueResolution | undefined) => !resolution ? 'unchecked'
  : resolution.state === 'ready' || resolution.state === 'incomplete' ? `${resolution.state}:${resolution.product.id}` : resolution.state;

/**
 * @cc [owner:nareshshah139,label:product] row-verification-identity
 * A row verification MUST record every value the row shows, detail included, and its product resolution. Any
 * difference MUST invalidate it. The header row MUST include supplier identity, bill type, invoice date and due date,
 * so a change to any of them invalidates the header's verification.
 */
export function rowValues(state: Pick<ReviewState, 'header' | 'lines' | 'printed' | 'products'>, row: RowId): RowValues {
  if (row === 'header') return Object.fromEntries(HEADER_CELLS.map(spec => [spec.field, spec.read(state.header)]));
  const line = state.lines.find(entry => entry.localId === row);
  if (!line) return {};
  const data = { line, printed: state.printed.lines[row] ?? EMPTY_PRINTED_LINE };
  return {
    ...Object.fromEntries(LINE_CELLS.map(spec => [spec.field, spec.read(data)])), product: productIdentity(state.products[row]),
    ...(line.gstZeroConfirmed === 'yes' ? { gstZero: 'yes' } : {}),
  };
}

export function sameValues(a: RowValues, b: RowValues) {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every(key => a[key] === b[key]);
}

export function rowVerified(state: ReviewState, row: RowId) {
  const evidence = state.evidence[row];
  return !!evidence?.verified && sameValues(rowValues(state, row), evidence.base);
}

export function readCell(state: Pick<ReviewState, 'header' | 'lines' | 'printed'>, ref: CellRef): string {
  if (ref.row === 'header') return HEADER_CELLS.find(spec => spec.field === ref.field)!.read(state.header);
  if (ref.row === 'totals') return TOTALS_CELLS.find(spec => spec.field === ref.field)!.read({ header: state.header, printed: state.printed.header });
  const line = state.lines.find(entry => entry.localId === ref.row);
  return line ? LINE_CELLS.find(spec => spec.field === ref.field)!.read({ line, printed: state.printed.lines[ref.row] ?? EMPTY_PRINTED_LINE }) : '';
}

function writeCell(state: ReviewState, ref: CellRef, typed: string): ReviewState {
  const spec = ref.row === 'header' ? undefined : ref.row === 'totals' ? TOTALS_CELLS.find(entry => entry.field === ref.field) : LINE_CELLS.find(entry => entry.field === ref.field);
  const value = spec?.money ? plainAmount(typed) : typed;
  if (ref.row === 'header') return { ...state, header: HEADER_CELLS.find(spec => spec.field === ref.field)!.write(state.header, value) };
  if (ref.row === 'totals') {
    const next = TOTALS_CELLS.find(spec => spec.field === ref.field)!.write({ header: state.header, printed: state.printed.header }, value);
    return { ...state, header: next.header, printed: { ...state.printed, header: next.printed } };
  }
  const id = ref.row;
  const line = state.lines.find(entry => entry.localId === id);
  if (!line) return state;
  const next = LINE_CELLS.find(spec => spec.field === ref.field)!.write({ line, printed: state.printed.lines[id] ?? EMPTY_PRINTED_LINE }, value);
  return {
    ...state,
    lines: state.lines.map(entry => entry.localId === id ? identityEdited(entry, next.line) : entry),
    printed: { ...state.printed, lines: { ...state.printed.lines, [id]: next.printed } },
  };
}

const PRODUCT_FIELDS = ['productName', 'manufacturer', 'packSize', 'packUnitType'] as const;

/** An edit to what the product is drops a pack choice and a scan unit made for the old identity. */
function identityEdited(before: LineForm, after: LineForm): LineForm {
  const identity = PRODUCT_FIELDS.some(field => before[field] !== after[field]);
  const scanBasis = before.productName !== after.productName || before.packSize !== after.packSize;
  return {
    ...after,
    ...(identity ? { recordPackOnProduct: undefined } : {}),
    ...(scanBasis ? { likelyPackUnitType: undefined } : {}),
  };
}

export type ReviewLoad = {
  header: HeaderForm;
  /** Lines as read, with their OCR flags in `ocrFlags`. */
  lines: LineForm[];
  headerFlags: readonly string[];
  headerLearned?: readonly LearnedCorrection[];
  /** Printed amounts as read, items in line order. */
  reported?: Record<string, unknown> | null;
  revision?: string | null;
  evidence?: EvidenceRecord | null;
};

/** The catalogue resolves products after loading, so a restored row turns green once its product resolves the same way. */
const withoutProduct = (values: RowValues) => Object.fromEntries(Object.entries(values).filter(([key]) => key !== 'product'));

const freshEvidence = (state: Omit<ReviewState, 'evidence'>, row: RowId): RowEvidence => ({ base: rowValues(state, row), verified: null });

/**
 * @cc [owner:nareshshah139,label:state] review-load-resets-evidence
 * Loading a different reading MUST start every row at needs verification. Evidence restored for a saved invoice MUST
 * apply only when its revision equals the invoice's updatedAt, and only to rows whose values equal its base.
 */
export function loadReview(input: ReviewLoad): ReviewState {
  const lines = input.lines.map(line => ({ ...line, ocrFlags: '' }));
  const base: Omit<ReviewState, 'evidence'> = {
    header: { ...input.header },
    lines,
    printed: printedFromReported(input.reported, lines),
    flags: { header: purchaseBlockingIssues([...input.headerFlags]), lines: Object.fromEntries(input.lines.map(line => [line.localId, splitFlags(line.ocrFlags) ?? []])) },
    headerLearned: [...(input.headerLearned ?? [])],
    products: {},
    billWide: {},
    revision: input.revision ?? null,
    savedLines: lines.map(line => line.localId),
  };
  const rows: RowId[] = ['header', ...lines.map(line => line.localId)];
  return restoreEvidence({ ...base, evidence: Object.fromEntries(rows.map(row => [row, freshEvidence(base, row)])) }, input.evidence);
}

/**
 * A saved invoice stores the calculated amount where the bill printed none, so reopened it reads as printed. A record
 * that saw the amount as not printed takes it back to not printed, but only while it still equals the calculation.
 */
function unprintedAsRecorded(state: ReviewState, row: LocalId, base: RowValues): PrintedLine | null {
  const line = state.lines.find(entry => entry.localId === row);
  const printed = state.printed.lines[row];
  if (!line || !printed) return null;
  const amounts = calculateLine(line);
  const calculated: Record<PrintedLineKey, number> = { taxableAmount: amounts.taxable, gstAmount: amounts.gst, lineTotal: amounts.total };
  let changed = false;
  const next = { ...printed };
  for (const key of LINE_KEYS) {
    const value = printed[key];
    if (base[key] !== '' || value === null || value.trim() === '' || !Number.isFinite(Number(value))) continue;
    if (paise(Number(value)) !== paise(calculated[key])) return null;
    next[key] = null;
    changed = true;
  }
  return changed ? next : null;
}

/** Header totals the same way: a total the record saw as not printed is not printed again while it equals the calculation. */
function totalsAsRecorded(state: ReviewState, record: EvidenceRecord): Printed['header'] {
  const totals = calculateTotals(state.header, state.lines);
  const header = { ...state.printed.header };
  for (const key of record.totalsNotPrinted) {
    const value = printedNumber(header[key]);
    if (value !== undefined && paise(value) === paise(totals[key])) header[key] = null;
  }
  return header;
}

/**
 * @cc [owner:nareshshah139,label:state] restored-evidence-never-overrides
 * A saved record that arrives after loading MUST follow the same revision and value rules as one given at load. It
 * MUST NOT change a row the reviewer verified or un-verified in the meantime. An amount the record saw as not printed
 * MUST match a reopened amount only when that amount equals the line's calculated amount, and the row then reads it
 * as not printed again; any other amount MUST NOT match. A header total the record saw as not printed MUST read as not
 * printed again only while the reopened total equals the calculated total in paise; any other total MUST stay as
 * stored, so a changed total reads as differing, never as agreeing.
 */
function restoreEvidence(state: ReviewState, record: EvidenceRecord | null | undefined): ReviewState {
  if (!record || !state.revision || record.revision !== state.revision) return state;
  const evidence = { ...state.evidence };
  const printedLines = { ...state.printed.lines };
  for (const entry of record.rows) {
    const row = entry.key === 'header' ? 'header' : state.lines[entry.key]?.localId;
    if (!row || !evidence[row] || evidence[row].verified || evidence[row].acted) continue;
    const unprinted = row === 'header' ? null : unprintedAsRecorded(state, row, entry.base);
    const candidate = unprinted ? { ...state, printed: { ...state.printed, lines: { ...state.printed.lines, [row]: unprinted } } } : state;
    if (!sameValues(withoutProduct(rowValues(candidate, row)), withoutProduct(entry.base))) continue;
    evidence[row] = { base: entry.base, verified: entry.verified };
    if (unprinted) printedLines[row] = unprinted;
  }
  return { ...state, evidence, printed: { header: totalsAsRecorded(state, record), lines: printedLines } };
}

/** Whether a change altered what any line's product is, or removed a line, so catalogue answers by line no longer hold. */
export function lineIdentityChanged(before: Pick<ReviewState, 'lines'>, after: Pick<ReviewState, 'lines'>) {
  return before.lines.some(line => {
    const next = after.lines.find(entry => entry.localId === line.localId);
    return !next || next.productName !== line.productName || next.packSize !== line.packSize || next.packUnitType !== line.packUnitType;
  });
}

export type ReviewAction =
  | { type: 'load'; input: ReviewLoad }
  | { type: 'restoreEvidence'; record: EvidenceRecord | null }
  | { type: 'edit'; ref: CellRef; value: string }
  | { type: 'applyChoice'; fix: SuggestedFix; choice: number }
  | { type: 'pickBillWide'; fix: SuggestedFix; choice: number | null }
  | { type: 'verify'; row: RowId; crop: boolean; at: string }
  | { type: 'unverify'; row: RowId }
  | { type: 'addLine'; line: LineForm }
  | { type: 'removeLine'; id: LocalId }
  | { type: 'productResolved'; id: LocalId; resolution: CatalogueResolution; patch?: Partial<LineForm> }
  | { type: 'undoLearning'; scope: RowId; correction: LearnedCorrection }
  | { type: 'confirmZeroGst'; row: LocalId; confirmed: boolean }
  | { type: 'saved'; lines: LocalId[] };

function applyPatch(state: ReviewState, patch: FixPatch): ReviewState {
  switch (patch.target) {
    case 'header':
      return { ...state, header: { ...state.header, ...patch.values } as HeaderForm };
    case 'line':
      return { ...state, lines: state.lines.map(line => line.localId === patch.localId ? identityEdited(line, { ...line, ...patch.values }) : line) };
    case 'amounts':
      return { ...state, printed: { ...state.printed, header: { ...state.printed.header, ...patch.values } } };
    case 'undo-learning':
      return undoLearning(state, patch.scope, patch.correction);
    default:
      return state;
  }
}

function undoLearning(state: ReviewState, scope: RowId, correction: LearnedCorrection): ReviewState {
  if (scope === 'header') {
    return {
      ...state,
      header: { ...state.header, ...correction.restore },
      flags: { ...state.flags, header: splitFlags(flagsAfterUndo(state.flags.header.join(', '), correction)) ?? [] },
      headerLearned: state.headerLearned.filter(entry => entry.field !== correction.field),
    };
  }
  const line = state.lines.find(entry => entry.localId === scope);
  if (!line) return state;
  const undone = undoLearnedCorrection({ ...line, ocrFlags: (state.flags.lines[scope] ?? []).join(', ') } as LineForm & Record<string, unknown>, correction, 'ocrFlags');
  return {
    ...state,
    lines: state.lines.map(entry => entry.localId === scope ? identityEdited(entry, { ...undone, ocrFlags: '' }) : entry),
    flags: { ...state.flags, lines: { ...state.flags.lines, [scope]: splitFlags(undone.ocrFlags) ?? [] } },
  };
}

/** The values a pick replaced, for every field that still holds what the pick wrote; a field edited since keeps its edit. */
function untouched<T extends object>(current: T, change: FieldChange<T>): Partial<T> {
  return Object.fromEntries(Object.entries(change.before).filter(([key]) => current[key as keyof T] === change.wrote[key as keyof T])) as Partial<T>;
}

function change<T extends object>(current: T, values: Partial<T> | undefined): FieldChange<T> {
  const keys = Object.keys(values ?? {}) as (keyof T)[];
  return { before: Object.fromEntries(keys.map(key => [key, current[key]])) as Partial<T>, wrote: { ...values } as Partial<T> };
}

/**
 * @cc [owner:nareshshah139,label:state] bill-wide-pick-keeps-edits
 * Undoing or switching a bill-wide pick MUST put back only the fields that still hold what the pick wrote. A field the
 * reviewer edited after the pick MUST keep the edit.
 */
function unpickBillWide(state: ReviewState, fixId: string): ReviewState {
  const picked = state.billWide[fixId];
  if (!picked) return state;
  const billWide = { ...state.billWide };
  delete billWide[fixId];
  return {
    ...state,
    billWide,
    lines: state.lines.map(line => picked.lines[line.localId] ? { ...line, ...untouched(line, picked.lines[line.localId].line) } : line),
    printed: {
      header: { ...state.printed.header, ...untouched(state.printed.header, picked.printedHeader) },
      lines: Object.fromEntries(Object.entries(state.printed.lines).map(([id, printed]) => [id, picked.lines[id] ? { ...printed, ...untouched(printed, picked.lines[id].printed) } : printed])),
    },
  };
}

function pickBillWide(state: ReviewState, fix: SuggestedFix, choice: number | null): ReviewState {
  const cleared = unpickBillWide(state, fix.id);
  const patch = choice === null ? null : fix.choices[choice]?.patch;
  if (!patch || patch.target !== 'lines') return cleared;
  const changes: BillWidePick['lines'] = {};
  const lines = cleared.lines.map(line => {
    const values = patch.values[line.localId];
    const notPrinted = patch.reported?.lines?.[line.localId];
    if (!values && !notPrinted) return line;
    changes[line.localId] = { line: change(line, values), printed: change(cleared.printed.lines[line.localId] ?? EMPTY_PRINTED_LINE, notPrinted) };
    return values ? identityEdited(line, { ...line, ...values }) : line;
  });
  const printedLines = { ...cleared.printed.lines };
  for (const [id, keys] of Object.entries(patch.reported?.lines ?? {})) {
    if (printedLines[id]) printedLines[id] = { ...printedLines[id], ...keys };
  }
  return {
    ...cleared,
    lines,
    printed: { header: { ...cleared.printed.header, ...patch.reported?.header }, lines: printedLines },
    billWide: { ...cleared.billWide, [fix.id]: { choice: choice!, lines: changes, printedHeader: change(cleared.printed.header, patch.reported?.header) } },
  };
}

/**
 * @cc [owner:nareshshah139,label:product] explicit-current-value-review
 * Verifying a row MAY settle that row's known, valid field uncertainty and recognised manual OCR confidence checks.
 * Upload, catalogue, historical and unknown checks MUST stay open, keep their correction route, and block that row's
 * Verify.
 */
export function reviewReducer(state: ReviewState, action: ReviewAction): ReviewState {
  const next = reduce(state, action);
  return action.type === 'load' ? next : zeroGstFollowsRates(state, next);
}

/**
 * @cc [owner:nareshshah139,label:state] zero-gst-confirmation-follows-rates
 * A line's explicit 0% GST confirmation holds for the rates it was given with. Any change to that line's CGST, SGST
 * or IGST, by an edit, a fix, a bill-wide pick or its undo, MUST clear it. A change that leaves the rates alone MUST
 * keep it.
 */
function zeroGstFollowsRates(before: ReviewState, after: ReviewState): ReviewState {
  if (after.lines === before.lines) return after;
  let cleared = false;
  const lines = after.lines.map(line => {
    if (line.gstZeroConfirmed !== 'yes') return line;
    const was = before.lines.find(entry => entry.localId === line.localId);
    if (!was || RATES.every(field => was[field] === line[field])) return line;
    cleared = true;
    return { ...line, gstZeroConfirmed: '' };
  });
  return cleared ? { ...after, lines } : after;
}

function reduce(state: ReviewState, action: ReviewAction): ReviewState {
  switch (action.type) {
    case 'load':
      return loadReview(action.input);
    case 'restoreEvidence':
      return restoreEvidence(state, action.record);
    case 'edit':
      return writeCell(state, action.ref, action.value);
    case 'applyChoice': {
      const patch = action.fix.choices[action.choice]?.patch;
      if (!patch) return state;
      return patch.target === 'lines' ? pickBillWide(state, action.fix, action.choice) : applyPatch(state, patch);
    }
    case 'pickBillWide':
      return pickBillWide(state, action.fix, action.choice);
    case 'verify':
      if (!state.evidence[action.row]) return state;
      return { ...state, evidence: { ...state.evidence, [action.row]: { base: rowValues(state, action.row), verified: { crop: action.crop, at: action.at }, acted: true } } };
    case 'unverify':
      if (!state.evidence[action.row]) return state;
      return { ...state, evidence: { ...state.evidence, [action.row]: { ...state.evidence[action.row], verified: null, acted: true } } };
    case 'addLine': {
      const line = { ...action.line, serialNumber: String(state.lines.length + 1), ocrFlags: '' };
      const next = { ...state, lines: [...state.lines, line], printed: { ...state.printed, lines: { ...state.printed.lines, [line.localId]: EMPTY_PRINTED_LINE } }, flags: { ...state.flags, lines: { ...state.flags.lines, [line.localId]: [] } } };
      return { ...next, evidence: { ...next.evidence, [line.localId]: freshEvidence(next, line.localId) } };
    }
    case 'removeLine': {
      if (state.lines.length <= 1 || !state.lines.some(line => line.localId === action.id)) return state;
      const drop = <T,>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => id !== action.id));
      return {
        ...state,
        lines: state.lines.filter(line => line.localId !== action.id).map((line, index) => ({ ...line, serialNumber: String(index + 1) })),
        printed: { ...state.printed, lines: drop(state.printed.lines) },
        flags: { ...state.flags, lines: drop(state.flags.lines) },
        products: drop(state.products),
        evidence: drop(state.evidence),
      };
    }
    case 'productResolved':
      return {
        ...state,
        lines: action.patch ? state.lines.map(line => line.localId === action.id ? { ...identityEdited(line, { ...line, ...action.patch }), recordPackOnProduct: action.patch?.recordPackOnProduct } : line) : state.lines,
        products: { ...state.products, [action.id]: action.resolution },
      };
    case 'undoLearning':
      return undoLearning(state, action.scope, action.correction);
    case 'confirmZeroGst':
      return { ...state, lines: state.lines.map(line => line.localId === action.row ? { ...line, gstZeroConfirmed: action.confirmed ? 'yes' : '' } : line) };
    case 'saved':
      return { ...state, savedLines: [...action.lines] };
  }
}

export function defaultHeader(today: string): HeaderForm {
  return {
    distributorName: '', distributorAddress: '', distributorGstin: '', distributorDlNo: '', distributorFoodLicense: '',
    invoiceNumber: '', invoiceDate: today, goodsReceivedDate: today, billType: 'CASH', dueDate: '', eWayBillNo: '', casesTransport: '',
    lrNo: '', salesmanName: '', salesmanContact: '', buyerCode: '', doctorNameOrRegNo: '', urcCode: '', handwrittenNotes: '', source: 'MANUAL',
    tradeDiscount: '0', specialDiscount: '0', cashDiscount: '0', damageAdjustment: '0', visibilityAmount: '0', creditDebitAdjustment: '0', tcsAmount: '0', rounding: '0',
  };
}

export function emptyLine(localId: string, serialNumber: number, expiryYear: string): LineForm {
  return {
    localId, serialNumber: String(serialNumber), productName: '', manufacturer: '', packSize: '', packUnitType: 'Strip', hsnCode: '', batchNumber: '',
    expiryMonth: '12', expiryYear, quantityPurchased: '1', freeQuantity: '0', mrp: '0', oldMrp: '', discountPercent: '0', specialDiscountPercent: '0',
    schemeAmount: '0', purchaseRate: '0', cgstPercent: '6', sgstPercent: '6', igstPercent: '0', ocrConfidence: '', ocrFlags: '',
  };
}

export type ExtractedPurchaseLine = Partial<{
  productKind: LineForm['productKind'];
  ocrSourceRef: string;
  ocrLineKey: string;
  learnedCorrections: unknown;
  serialNumber: number | string;
  productName: string;
  manufacturer: string;
  packSize: string;
  packUnitType: string;
  likelyPackUnitType: string | null;
  hsnCode: string;
  batchNumber: string;
  expiryMonth: number | string;
  expiryYear: number | string;
  quantityPurchased: number | string;
  freeQuantity: number | string;
  mrp: number | string;
  oldMrp: number | string;
  discountPercent: number | string;
  specialDiscountPercent: number | string;
  schemeAmount: number | string;
  purchaseRate: number | string;
  cgstPercent: number | string;
  sgstPercent: number | string;
  igstPercent: number | string;
  ocrConfidence: number | string;
  ocrFlags: string[];
}>;

export function formString(value: unknown, fallback = '') {
  if (value === null || value === undefined) return fallback;
  return String(value);
}

export function lineFromExtracted(item: ExtractedPurchaseLine, index: number, base: LineForm): LineForm {
  return {
    ...base,
    ocrSourceRef: item.ocrSourceRef,
    ocrLineKey: item.ocrLineKey,
    learnedCorrections: serializeLearnedCorrections(parseLearnedCorrections(item.learnedCorrections)),
    productKind: item.productKind,
    serialNumber: formString(item.serialNumber, String(index + 1)),
    productName: formString(item.productName),
    manufacturer: formString(item.manufacturer),
    packSize: formString(item.packSize),
    packUnitType: formString(item.packUnitType),
    likelyPackUnitType: item.likelyPackUnitType || undefined,
    hsnCode: formString(item.hsnCode),
    batchNumber: formString(item.batchNumber),
    expiryMonth: formString(item.expiryMonth),
    expiryYear: formString(item.expiryYear),
    quantityPurchased: formString(item.quantityPurchased, base.quantityPurchased),
    freeQuantity: formString(item.freeQuantity, base.freeQuantity),
    mrp: formString(item.mrp, base.mrp),
    oldMrp: formString(item.oldMrp),
    discountPercent: formString(item.discountPercent, base.discountPercent),
    schemeAmount: formString(item.schemeAmount, '0'),
    specialDiscountPercent: formString(item.specialDiscountPercent, base.specialDiscountPercent),
    purchaseRate: formString(item.purchaseRate, base.purchaseRate),
    cgstPercent: formString(item.cgstPercent, base.cgstPercent),
    sgstPercent: formString(item.sgstPercent, base.sgstPercent),
    igstPercent: formString(item.igstPercent, base.igstPercent),
    ocrConfidence: formString(item.ocrConfidence),
    ocrFlags: purchaseBlockingIssues(item.ocrFlags || []).join(', '),
  };
}
