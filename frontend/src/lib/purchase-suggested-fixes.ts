import { isCalendarDate } from './calendar-date';
import type { CatalogueRow } from './purchase-invoice-catalogue';
import { purchaseReviewIssue } from './purchase-invoice-review';
import type { HeaderField, HeaderForm, LineField, LineForm, MasterCandidate, MasterMatch } from './purchase-invoice-types';
import type { ReportedAmountKey, reportedLineAmounts } from './purchase-invoice-totals';
import { HEADER_SOURCE_IDS, LINE_SOURCE_IDS } from './purchase-invoice-source';
import { calculateTotals } from './purchase-commit-preflight';
import { gstinFormatOk, gstinLookAlike, gstinOf, gstinValid } from './gstin';
import { STOCK_UNITS, stockUnitFor } from './stock-unit';
import { isLearnedFlag, learnedFormKey, readLearnedCorrections, type LearnedCorrection } from './purchase-learning';

export type FixSource = 'bill' | 'second read' | 'learned' | 'first read' | 'saved supplier' | 'saved product' | 'calculated' | 'invoice date' | 'today' | 'new supplier' | 'check digit' | 'pack' | 'scan' | 'credit' | 'cash' | 'same state' | 'other state' | 'zero gst' | 'keep';

type ReportedLineKey = keyof typeof reportedLineAmounts;
export type NotPrinted = {
  header?: Partial<Record<ReportedAmountKey, null>>;
  lines?: Record<string, Partial<Record<ReportedLineKey, null>>>;
};

export type FixPatch =
  | { target: 'header'; values: Partial<Record<HeaderField, string>> }
  | { target: 'line'; localId: string; values: Partial<Record<LineField | 'gstZeroConfirmed', string>> }
  | { target: 'lines'; values: Record<string, Partial<Record<LineField, string>>>; reported?: NotPrinted }
  | { target: 'amounts'; values: Partial<Record<ReportedAmountKey, string>> }
  | { target: 'product'; lineIndex: number; match: MasterMatch; candidate: MasterCandidate }
  | { target: 'new-supplier'; name: string; gstNumber: string }
  | { target: 'undo-learning'; scope: string; correction: LearnedCorrection }
  | { target: 'keep'; signature: string };

export type FixChoice = { source: FixSource; text: string; patch: FixPatch | null };

export type SuggestedFix = {
  id: string;
  where: string;
  what: string;
  choices: readonly FixChoice[];
  preselect: number | null;
  blocking?: boolean;
  notes: readonly string[];
  check?: { scope: 'header' | string; field: string };
  covers?: readonly string[];
  target?: string;
  assumes?: readonly SuggestedFix[];
};

export type SavedSupplier = { id: string; name: string; gstNumber: string | null; creditDays?: number | null };

export type SuggestedFixInput = {
  header: HeaderForm;
  headerFlags: readonly string[];
  headerLearned: readonly LearnedCorrection[];
  lines: readonly { line: LineForm; flags: readonly string[] }[];
  printedAmounts: Record<string, unknown> | null;
  totals: { taxableAmount: number; totalGst: number; tcsAmount: number; rounding: number };
  catalogue: readonly CatalogueRow[];
  masterMatches: readonly MasterMatch[];
  matchedLines: ReadonlySet<number>;
  suppliers: readonly SavedSupplier[] | null;
  canSaveSupplier: boolean;
  today: string;
  clinicGstin?: string;
  keptGstSplits?: readonly string[];
};

type ValueKind = 'text' | 'gstin' | 'date' | 'count' | 'amount' | 'month' | 'year';

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const SECOND_READ = /^(?:(?:AUTO|OCR):\s*)*(?:Line \d+:\s*)?independent_read_disagrees_([A-Za-z]+)(?:=([\w.!~*'()%-]*))?$/;
const UNIT_HINTS: readonly [RegExp, string][] = [
  [/\b(?:INJ|INJECTION|VIALS?|AMPS?|AMPOULES?)\b/, ''],
  [/\b(?:TABS?|TABLETS?|CAPS?|CAPSULES?)\b|\b\d+\s*'?S\b/, 'Strip'],
  [/\b(?:CREAM|GEL|OINT|OINTMENT|PASTE)\b/, 'Tube'],
  [/\b(?:SERUM|SYRUP|SYP|LOTION|DROPS?|SUSP|SUSPENSION|SOLUTION|SHAMPOO|OIL|WASH|TONIC|LIQUID|SPRAY)\b/, 'Bottle'],
  [/\b(?:SOAP|BAR)\b/, 'Piece'],
];
const MEASURES: readonly [RegExp, readonly string[]][] = [
  [/\d\s*MLS?\b/, ['Bottle']],
  [/\d\s*(?:G|GMS?|GRAMS?)\b/, ['Tube', 'Piece']],
];
const UNIT_WORDS = new Map(STOCK_UNITS.flatMap(({ stored, label }) => [[label.toUpperCase(), label], [stored, label]] as const));
const OUTER_UNITS = new Set(['Box', 'Pack', 'Piece']);
const EXPIRY_READS = ['expiryMonth', 'expiryYear'];
const AMOUNT_READS = new Set(['quantityPurchased', 'purchaseRate']);
const DEFAULT_CREDIT_DAYS = 30;
const GST_SLABS = [5, 12, 18, 28, 40];
const GST_RATES = ['cgstPercent', 'sgstPercent', 'igstPercent'] as const;
const GST_SPLITS = ['totalCgst', 'totalSgst', 'totalIgst'] as const;
const PAYMENT_FIX = 'header:payment';
const inr = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const formatRupees = (value: number) => inr.format(value);

export const FIX_COPY = {
  credit: (due: string) => `Credit, due ${formatFixDate(due)}`,
  cash: 'Cash',
  defaultCredit: (days: number) => `${days} days credit by default`,
  supplierCredit: (supplier: string, days: number) => `${supplier}: ${days} days credit`,
  printedDue: 'Due date as printed on the bill',
} as const;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const HEADER_READS: Record<string, { field: HeaderField; what: string; kind: ValueKind }> = {
  distributorGstin: { field: 'distributorGstin', what: 'Supplier GSTIN', kind: 'gstin' },
  invoiceNumber: { field: 'invoiceNumber', what: 'Invoice number', kind: 'text' },
  invoiceDate: { field: 'invoiceDate', what: 'Invoice date', kind: 'date' },
};

const LINE_READS: Record<string, { field: LineField; what: string; kind: ValueKind }> = {
  productName: { field: 'productName', what: 'Product', kind: 'text' },
  hsnCode: { field: 'hsnCode', what: 'HSN', kind: 'text' },
  packSize: { field: 'packSize', what: 'Pack size', kind: 'text' },
  batchNumber: { field: 'batchNumber', what: 'Batch', kind: 'text' },
  expiryMonth: { field: 'expiryMonth', what: 'Expiry month', kind: 'month' },
  expiryYear: { field: 'expiryYear', what: 'Expiry year', kind: 'year' },
  quantityPurchased: { field: 'quantityPurchased', what: 'Quantity', kind: 'count' },
  freeQuantity: { field: 'freeQuantity', what: 'Free quantity', kind: 'count' },
  mrp: { field: 'mrp', what: 'MRP', kind: 'amount' },
  purchaseRate: { field: 'purchaseRate', what: 'Rate', kind: 'amount' },
};

function printedPackUnits(line: LineForm) {
  return line.packSize.toUpperCase().split(/[^A-Z]+/).flatMap(word => UNIT_WORDS.get(word) ?? []);
}

function inferredStockUnit(line: LineForm) {
  const one = (units: Iterable<string>) => {
    const distinct = new Set(units);
    return distinct.size === 1 ? [...distinct][0] || undefined : undefined;
  };
  const printed = printedPackUnits(line);
  const inner = printed.filter(unit => !OUTER_UNITS.has(unit));
  if (inner.length) return inner.length === printed.length ? one(inner) : undefined;
  const text = `${line.productName} ${line.packSize}`.toUpperCase();
  const hinted = UNIT_HINTS.filter(([pattern]) => pattern.test(text)).map(([, unit]) => unit);
  const measures = MEASURES.filter(([pattern]) => pattern.test(text)).map(([, fits]) => fits);
  if (measures.length > 1) return undefined;
  const [fits] = measures;
  if (!fits) return one(hinted);
  return hinted.length ? one(hinted.filter(unit => fits.includes(unit))) : fits[0];
}

function addDays(iso: string, days: number) {
  const date = new Date(`${iso}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export function lineSpan(indexes: readonly number[]) {
  if (indexes.length === 1) return `Line ${indexes[0] + 1}`;
  const contiguous = indexes.every((value, position) => !position || value === indexes[position - 1] + 1);
  return contiguous ? `Lines ${indexes[0] + 1}–${indexes[indexes.length - 1] + 1}` : `Lines ${indexes.map(index => index + 1).join(', ')}`;
}

const identity = (value: string) => value.toUpperCase().replace(/[^A-Z0-9]/g, '');
const round2 = (value: number) => Math.round(value * 100) / 100;
const withinRupee = (a: number, b: number) => Math.abs(Math.round(a * 100) - Math.round(b * 100)) <= 100;
const finite = (value: unknown) => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

const numeric = (value: unknown) => finite(value) ?? 0;

function calculatedLine(line: LineForm) {
  const discount = Math.max(0, 1 - (Math.min(100, Math.max(0, numeric(line.discountPercent))) + Math.min(100, Math.max(0, numeric(line.specialDiscountPercent)))) / 100);
  const gross = round2(numeric(line.quantityPurchased) * numeric(line.purchaseRate));
  const taxable = round2(gross * discount - numeric(line.schemeAmount));
  const gst = round2(GST_RATES.reduce((sum, field) => sum + round2(taxable * numeric(line[field]) / 100), 0));
  return { gross, taxable, gst, total: round2(taxable + gst) };
}

function decoded(value: string | undefined) {
  if (value === undefined) return undefined;
  try {
    return decodeURIComponent(value).trim() || undefined;
  } catch {
    return undefined;
  }
}

function secondReads(flags: readonly string[]) {
  const reads = new Map<string, { value?: string; flag: string }>();
  for (const flag of flags) {
    const parsed = SECOND_READ.exec(flag.trim());
    if (!parsed) continue;
    const value = decoded(parsed[2]);
    const previous = reads.get(parsed[1]);
    if (!previous || (value !== undefined && previous.value === undefined)) reads.set(parsed[1], { value, flag });
  }
  return reads;
}

function usable(kind: ValueKind, value: string): string | undefined {
  const number = Number(value);
  switch (kind) {
    case 'gstin': return gstinFormatOk(gstinOf(value)) ? gstinOf(value) : undefined;
    case 'date': return isCalendarDate(value) ? value : undefined;
    case 'count': return /^\d+$/.test(value) ? String(number) : undefined;
    case 'amount': return value !== '' && Number.isFinite(number) && number >= 0 ? String(number) : undefined;
    case 'month': return Number.isInteger(number) && number >= 1 && number <= 12 ? String(number) : undefined;
    case 'year': return Number.isInteger(number) && number >= 2020 && number <= 2100 ? String(number) : undefined;
    default: return value || undefined;
  }
}

function sameValue(kind: ValueKind, a: string, b: string) {
  if (['count', 'amount', 'month', 'year'].includes(kind)) return a.trim() !== '' && Number(a) === Number(b);
  return kind === 'gstin' ? gstinOf(a) === gstinOf(b) : a.trim() === b.trim();
}

const shown = (value: string) => value.trim() || '(blank)';

export function formatFixDate(iso: string) {
  const [year, month, day] = iso.split('-').map(Number);
  return `${day} ${MONTHS[month - 1] ?? ''} ${year}`;
}

const distance = (a: string, b: string) => {
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(previous[j] + 1, row[j - 1] + 1, previous[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    previous = row;
  }
  return previous[b.length];
};

function nameSimilarity(a: string, b: string) {
  const [x, y] = [identity(a), identity(b)];
  if (!x || !y) return 0;
  if (Math.min(x.length, y.length) >= 5 && (x.includes(y) || y.includes(x))) return 0.9;
  return 1 - distance(x, y) / Math.max(x.length, y.length);
}

const SUPPLIER_NAME_THRESHOLD = 0.75;

function taxNamedByStates(supplierGstin: string, clinicGstin: string) {
  if (!gstinValid(supplierGstin) || !gstinValid(clinicGstin)) return undefined;
  return supplierGstin.slice(0, 2) === clinicGstin.slice(0, 2) ? 'same state' as const : 'other state' as const;
}

function supplierText(name: string, gstin: string) {
  return `${name.trim() || '(no name)'} · ${gstin || 'no GSTIN'}`;
}

type Candidate = { supplier: SavedSupplier; sameGstin: boolean };

function savedSupplierFor(name: string, gstin: string, suppliers: readonly SavedSupplier[]): Candidate | 'ambiguous' | null {
  const byGstin = gstin ? suppliers.filter(supplier => gstinOf(supplier.gstNumber) === gstin) : [];
  if (byGstin.length > 1) return 'ambiguous';
  if (byGstin.length === 1) return { supplier: byGstin[0], sameGstin: true };
  const byName = suppliers.filter(supplier => identity(supplier.name) === identity(name));
  if (byName.length > 1) return 'ambiguous';
  if (byName.length === 1) return { supplier: byName[0], sameGstin: false };
  const ranked = suppliers.map(supplier => ({ supplier, score: nameSimilarity(name, supplier.name) })).filter(entry => entry.score >= SUPPLIER_NAME_THRESHOLD).sort((a, b) => b.score - a.score);
  if (!ranked.length) return null;
  if (ranked[1] && ranked[1].score === ranked[0].score) return 'ambiguous';
  return { supplier: ranked[0].supplier, sameGstin: false };
}

const LEARNED_WHAT: Record<LearnedCorrection['field'], string> = { product: 'Product', manufacturer: 'Manufacturer', distributorName: 'Supplier' };
const LEARNED_TARGET: Record<LearnedCorrection['field'], string> = { product: 'product', manufacturer: 'manufacturer', distributorName: 'distributor-name' };
const PRODUCT_FIELDS: readonly LineField[] = ['productName', 'manufacturer', 'packSize', 'packUnitType'];
const SUPPLIER_FIX = 'header:supplier';
const NEW_SUPPLIER_FIX = 'header:new-supplier';
const GSTIN_CHECK_FIX = 'header:gstin-check';

/**
 * @cc [owner:nareshshah139,label:product] purchase-suggested-fix-safety
 * A suggested fix MUST start picked only for a spelling-only product match, a learned product or supplier name at
 * APPLY or TRUSTED tier, a saved supplier with the identical GSTIN, a round-off of at most Rs 1, the one GSTIN whose
 * check digit holds when the bill's read fails it (the other read, or the single look-alike character swap), or a due
 * date from the credit days of the saved supplier whose GSTIN matches the bill (30 unless changed) when the bill already
 * states Credit, or the stock unit the scan judged most likely for a line whose bill prints no unit and whose pack size
 * names no package or only that one, while its product and pack have no open second read, or the tax type of the
 * combined GST rate row. The owner chose that GSTIN-based pre-pick: the row MUST start with CGST and SGST picked when
 * the supplier GSTIN and the clinic GSTIN share their first two characters, and with IGST picked when they differ, only
 * when both pass their GSTIN check digit, no second read of the supplier GSTIN is open, no open row offers another
 * supplier GSTIN (a saved supplier with a different GSTIN included), and the row offers that choice. A missing GSTIN, a
 * GSTIN that fails its check digit (a look-alike repair still waiting to be applied included) or a clinic record that
 * cannot be read MUST leave both unpicked. A pick is a selection in the row only: nothing MUST be written to the draft
 * until staff choose Accept suggested or a choice, and staff MUST be able to switch it, a split that then disagrees with
 * the GSTINs coming back as the open check of purchase-gst-split-matches-gstins. A bill type that is not clear on
 * the bill MUST NOT start picked, whatever the supplier, and picking Credit for it MUST keep a due date the bill prints
 * when that date is valid and not before the invoice date. A pick on a row that groups lines MUST NOT reach a line that
 * joined it later.
 * A supplier saved from the bill MUST carry the GSTIN its row shows, and that GSTIN MUST pass its check digit: a bill GSTIN
 * that fails it with no single look-alike repair MUST be shown as failing the GSTIN check, with nothing to pick, instead of
 * offered as a new supplier. When a look-alike repair exists, the repair MUST stay its own picked row beside an unpicked
 * new-supplier row. A second read, any amount (the product value line total, and the combined GST rate wherever the
 * GSTINs above do not name the tax, included), identity or other stock change, and any other date MUST start unpicked.
 * A round-off or date computed from a field whose second-read check is still open, readable or not, MUST NOT be offered.
 * While a picked fix is about to change a line's GST rate, a round-off MUST be worked out from the lines those rates
 * produce, not from the totals they replace (a Rs 25 line at 2.5% + 2.5% rounds differently from 5% IGST), so one
 * Accept suggested saves both and Confirm never follows with a round-off left behind. It MUST apply only together with
 * that rate fix's picked choice: applied on its own it brings that choice with it, and beside another choice for that
 * row, keep as printed included, it MUST NOT apply.
 * Applying fixes MUST NOT save the invoice for review or add stock.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-combined-gst-rate-fix
 * When every line reads 0% GST, the reported header splits read 0 or nothing and the printed total GST is above 0, a GST
 * rate fix MUST be offered only when exactly one standard slab times the taxable total matches that total within Rs 1
 * (compared in whole paise, so exactly Rs 1.00 matches) and no quantity, rate or net payable second read is open. It
 * MUST offer CGST+SGST halves and IGST as separate choices for every line, each only when its GST rounded per line and
 * per component, as confirmation adds it, is within Rs 1 of the printed total. Neither choice MUST start picked, except
 * that the owner's GSTIN-based pre-pick in purchase-suggested-fix-safety MAY pick the one the supplier and clinic GSTINs
 * name. While the rate is open, no line total or rounding fix worked out from 0% GST MUST be offered. It MUST leave
 * non-zero reported amounts as read, and MUST mark only exact-zero reported line GST and header split amounts as not
 * printed.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-gst-split-matches-gstins
 * While the supplier GSTIN and the clinic GSTIN both pass their check digit, no second read of the supplier GSTIN is open
 * and no open row offers another supplier GSTIN, a line that carries IGST while the two GSTINs share their first two
 * characters, or CGST or SGST while they differ, MUST raise the GST rate row again as an open check that blocks Confirm
 * until staff apply its choice or correct a GSTIN. The row MUST start with the tax the GSTINs name picked, MUST change
 * only the lines that disagree and keep each line's own total rate, and MUST NOT change any rate by itself: a rate
 * changes only when staff apply the choice or Accept suggested takes it. The tax type follows the place of supply, and
 * real bills differ from the two GSTIN states (an SEZ supply is IGST inside one state), so the owner added a second
 * choice, "Keep as printed on the bill", that settles the check and changes no rate. It MUST start unpicked and MUST NOT
 * be taken by Accept suggested, which takes the tax the GSTINs name. A keep MUST be remembered only for the current
 * draft, for the same two GSTINs and the same rates on the same disagreeing lines, so a new GSTIN or a rate edit MUST
 * reopen the check. It MUST NOT be raised for lines that read 0% GST, where the combined GST rate row asks, or while a
 * rate on a disagreeing line has an open second read.
 */
/**
 * @cc [owner:nareshshah139,label:product] purchase-product-value-line-total-fix
 * A reported line total within Rs 0.01 of quantity × rate, on a line whose discount or GST makes taxable + GST differ from
 * it by more than Rs 1 (both compared in whole paise), MUST get one unpicked fix whose calculated choice marks that line total not printed. The bill value
 * MUST stay the first choice. No such fix MUST be offered while that line's quantity or rate has an open second read,
 * or while the bill-wide GST rate is open (lines read 0% against a printed GST total one slab explains).
 */
export function suggestedFixes(input: SuggestedFixInput): SuggestedFix[] {
  const claimed = new Set<string>();
  const claim = (...keys: string[]) => {
    if (keys.some(key => claimed.has(key))) return false;
    keys.forEach(key => claimed.add(key));
    return true;
  };
  const header: SuggestedFix[] = [];
  const perLine: SuggestedFix[][] = input.lines.map(() => []);
  const { lines } = input;

  for (const row of input.catalogue) {
    const line = lines[row.lineIndex]?.line;
    if (row.resolution.state !== 'missing' || input.matchedLines.has(row.lineIndex) || !line || line.localId !== row.localId) continue;
    const match = input.masterMatches.find(entry => entry.lineIndex === row.lineIndex);
    const candidate = match?.candidates[0];
    if (!match || !candidate) continue;
    claim(...PRODUCT_FIELDS.map(field => `${line.localId}:${field}`));
    const maker = candidate.drug.manufacturerName || '';
    const makerDiffers = !!line.manufacturer.trim() && !!maker && nameSimilarity(line.manufacturer, maker) < SUPPLIER_NAME_THRESHOLD;
    const differences = [...new Set([...(candidate.mismatches || []), ...(candidate.differences || []), ...(makerDiffers ? [`Maker differs: ${line.manufacturer.trim()} on the bill, ${maker} saved`] : [])])];
    const spellingOnly = differences.every(difference => difference === 'Product names differ');
    const product = [candidate.drug.name, candidate.drug.packSizeLabel, candidate.drug.manufacturerName].filter(Boolean).join(' · ');
    perLine[row.lineIndex].push({
      id: `${line.localId}:product`, where: `Line ${row.lineIndex + 1}`, what: 'Product', notes: differences,
      choices: [{ source: 'saved product', text: `${row.name} → ${product}`, patch: { target: 'product', lineIndex: row.lineIndex, match, candidate } }],
      preselect: spellingOnly ? 0 : null, target: `purchase-product-search-${row.lineIndex + 1}`,
    });
  }

  const learned = (scope: string, flags: readonly string[], corrections: readonly LearnedCorrection[], push: (fix: SuggestedFix) => void, where: string) => {
    for (const correction of corrections) {
      if (correction.tier === 'SUGGEST' || !flags.some(flag => isLearnedFlag(flag, correction.field))) continue;
      const key = learnedFormKey(correction.field);
      if (!claim(...[key, ...Object.keys(correction.restore)].map(field => `${scope}:${field}`))) continue;
      const trusted = correction.field !== 'manufacturer' && ['APPLY', 'TRUSTED'].includes(correction.tier);
      push({
        id: `${scope}:${key}:learned`, where, what: LEARNED_WHAT[correction.field], notes: [], preselect: trusted ? 0 : null,
        choices: [
          { source: 'learned', text: shown(correction.to), patch: null },
          { source: 'first read', text: shown(correction.from), patch: { target: 'undo-learning', scope, correction } },
        ],
        check: { scope, field: key },
        target: scope === 'header' ? LEARNED_TARGET[correction.field] : `${scope}-${LEARNED_TARGET[correction.field]}`,
      });
    }
  };
  learned('header', input.headerFlags, input.headerLearned, fix => header.push(fix), 'Bill');
  lines.forEach(({ line, flags }, index) =>
    learned(line.localId, flags, readLearnedCorrections(line.learnedCorrections), fix => perLine[index].push(fix), `Line ${index + 1}`));

  const headerReads = secondReads(input.headerFlags);
  for (const [name, spec] of Object.entries(HEADER_READS)) {
    const read = headerReads.get(name);
    const other = read?.value === undefined ? undefined : usable(spec.kind, read.value);
    const current = input.header[spec.field];
    if (!read || other === undefined || sameValue(spec.kind, current, other) || claimed.has(`header:${spec.field}`)) continue;
    const fix = { id: `header:${spec.field}`, where: 'Bill', what: spec.what, check: { scope: 'header', field: purchaseReviewIssue(read.flag).field || spec.field }, target: HEADER_SOURCE_IDS[spec.field] };
    const [billValid, readValid] = spec.kind === 'gstin' ? [gstinValid(gstinOf(current)), gstinValid(other)] : [false, false];
    if (billValid && !readValid) {
      header.push({ ...fix, notes: [`Second read ${other} fails the GSTIN check`], preselect: 0, choices: [{ source: 'bill', text: shown(current), patch: null }] });
      continue;
    }
    claim(`header:${spec.field}`);
    header.push({
      ...fix, notes: readValid && !billValid ? ['Bill value fails the GSTIN check'] : [], preselect: readValid && !billValid ? 1 : null,
      choices: [
        { source: 'bill', text: shown(current), patch: null },
        { source: 'second read', text: other, patch: { target: 'header', values: { [spec.field]: other } } },
      ],
    });
  }
  const net = headerReads.get('netPayable');
  const printedNet = input.printedAmounts?.netPayable;
  const otherNet = net?.value === undefined ? undefined : usable('amount', net.value);
  if (net && otherNet !== undefined && finite(printedNet) !== undefined && !sameValue('amount', String(printedNet), otherNet) && claim('header:netPayable')) {
    header.push({
      id: 'header:netPayable', where: 'Bill', what: 'Net payable', notes: [], preselect: null,
      choices: [
        { source: 'bill', text: shown(String(printedNet)), patch: null },
        { source: 'second read', text: otherNet, patch: { target: 'amounts', values: { netPayable: otherNet } } },
      ],
      check: { scope: 'header', field: 'netPayable' }, target: 'invoice-reported-netPayable',
    });
  }
  lines.forEach(({ line, flags }, index) => {
    const reads = secondReads(flags);
    for (const [name, spec] of Object.entries(LINE_READS)) {
      if (EXPIRY_READS.includes(name)) continue;
      const read = reads.get(name);
      const other = read?.value === undefined ? undefined : usable(spec.kind, read.value);
      const current = line[spec.field];
      if (!read || other === undefined || sameValue(spec.kind, current, other) || !claim(`${line.localId}:${spec.field}`)) continue;
      perLine[index].push({
        id: `${line.localId}:${spec.field}`, where: `Line ${index + 1}`, what: spec.what, notes: [], preselect: null,
        choices: [
          { source: 'bill', text: shown(current), patch: null },
          { source: 'second read', text: other, patch: { target: 'line', localId: line.localId, values: { [spec.field]: other } } },
        ],
        check: { scope: line.localId, field: purchaseReviewIssue(read.flag, index).field || spec.field }, target: `${line.localId}-${LINE_SOURCE_IDS[spec.field]}`,
      });
    }
    const [month, year] = EXPIRY_READS.map(name => reads.get(name));
    const otherMonth = month?.value === undefined ? undefined : usable('month', month.value);
    const otherYear = year?.value === undefined ? undefined : usable('year', year.value);
    if ((!month && !year) || (month && otherMonth === undefined) || (year && otherYear === undefined)) return;
    const next = { expiryMonth: otherMonth ?? line.expiryMonth, expiryYear: otherYear ?? line.expiryYear };
    if (sameValue('month', line.expiryMonth, next.expiryMonth) && sameValue('year', line.expiryYear, next.expiryYear)) return;
    if (!claim(...EXPIRY_READS.map(field => `${line.localId}:${field}`))) return;
    perLine[index].push({
      id: `${line.localId}:expiry`, where: `Line ${index + 1}`, what: 'Expiry', notes: [], preselect: null,
      choices: [
        { source: 'bill', text: `${shown(line.expiryMonth)}/${shown(line.expiryYear)}`, patch: null },
        { source: 'second read', text: `${next.expiryMonth}/${next.expiryYear}`, patch: { target: 'line', localId: line.localId, values: next } },
      ],
      check: { scope: line.localId, field: 'expiryMonth' }, target: `${line.localId}-${LINE_SOURCE_IDS.expiryMonth}`,
    });
  });

  const unitless = new Map<string, { source: 'scan' | 'pack'; unit: string; picked: boolean; indexes: number[] }>();
  lines.forEach(({ line, flags }, index) => {
    if (stockUnitFor(line.packUnitType) || claimed.has(`${line.localId}:packUnitType`)) return;
    if (['productName', 'packSize'].some(field => secondReads(flags).has(field))) return;
    const printed = new Set<string>(printedPackUnits(line));
    const scanned = line.packUnitType.trim() || (printed.size && !printed.has(line.likelyPackUnitType ?? ''))
      ? undefined : STOCK_UNITS.find(({ label }) => label === line.likelyPackUnitType)?.label;
    const unit = scanned ?? inferredStockUnit(line);
    if (!unit) return;
    const source = scanned ? 'scan' : 'pack';
    const picked = source === 'scan' && printed.size < 2;
    const key = `${source}:${unit}${picked ? '' : ':open'}`;
    const group = unitless.get(key) ?? { source, unit, picked, indexes: [] };
    unitless.set(key, { ...group, indexes: [...group.indexes, index] });
  });
  for (const [key, { source, unit, picked, indexes }] of unitless) {
    const ids = indexes.map(index => lines[index].line.localId);
    ids.forEach(id => claim(`${id}:packUnitType`));
    perLine[indexes[0]].push({
      id: `lines:packUnitType:${key}`, where: lineSpan(indexes), what: 'Stock unit', notes: [], preselect: picked ? 0 : null,
      covers: ids.map(id => `${id}:packUnitType`),
      choices: [{ source, text: unit, patch: { target: 'lines', values: Object.fromEntries(ids.map(id => [id, { packUnitType: unit }])) } }],
      target: `${ids[0]}-${LINE_SOURCE_IDS.packUnitType}`,
    });
  }

  const amountsSettled = !headerReads.has('netPayable') && !lines.some(({ flags }) => [...secondReads(flags).keys()].some(field => AMOUNT_READS.has(field)));
  const reportedItems: readonly Record<string, unknown>[] = Array.isArray(input.printedAmounts?.items) ? input.printedAmounts.items : [];
  const printedGst = finite(input.printedAmounts?.totalGst);
  const taxable = input.totals.taxableAmount;
  const slabs = GST_SLABS.filter(slab => withinRupee(taxable * slab / 100, printedGst ?? 0));
  const ids = lines.map(({ line }) => line.localId);
  let gstRateOpen = false;
  let statePickedRate: { fix: SuggestedFix; unpicked: SuggestedFix } | undefined;
  if (amountsSettled && ids.length && printedGst !== undefined && printedGst > 0 && slabs.length === 1
    && lines.every(({ line }) => GST_RATES.every(field => !numeric(line[field]))) && GST_SPLITS.every(key => !numeric(input.printedAmounts?.[key]))
    && claim(...ids.flatMap(id => GST_RATES.map(field => `${id}:${field}`)))) {
    const [slab] = slabs;
    const reported: NotPrinted = {
      header: Object.fromEntries(GST_SPLITS.filter(key => finite(input.printedAmounts?.[key]) === 0).map(key => [key, null])),
      lines: Object.fromEntries(ids.flatMap((id, index) => finite(reportedItems[index]?.gstAmount) === 0 ? [[id, { gstAmount: null }]] : [])),
    };
    const rates = (cgst: number, igst: number): FixPatch => ({
      target: 'lines', reported,
      values: Object.fromEntries(ids.map(id => [id, { cgstPercent: String(cgst), sgstPercent: String(cgst), igstPercent: String(igst) }])),
    });
    const supplierGstin = gstinOf(input.header.distributorGstin);
    const lineRoundedGst = (cgst: number, igst: number) => round2(lines.reduce((sum, { line }) =>
      sum + calculatedLine({ ...line, cgstPercent: String(cgst), sgstPercent: String(cgst), igstPercent: String(igst) }).gst, 0));
    const choices = [
      { source: 'same state' as const, text: `CGST ${slab / 2}% + SGST ${slab / 2}%`, patch: rates(slab / 2, 0), gst: lineRoundedGst(slab / 2, 0) },
      { source: 'other state' as const, text: `IGST ${slab}%`, patch: rates(0, slab), gst: lineRoundedGst(0, slab) },
    ].filter(choice => withinRupee(choice.gst, printedGst)).map(({ gst: _gst, ...choice }) => choice);
    const clinicGstin = gstinOf(input.clinicGstin);
    const taxFromStates = headerReads.has('distributorGstin') ? undefined : taxNamedByStates(supplierGstin, clinicGstin);
    const picked = choices.findIndex(choice => choice.source === taxFromStates);
    gstRateOpen = true;
    const rateFix = (pick: number): SuggestedFix => ({
      id: 'lines:gst-rate', where: lineSpan(ids.map((_, index) => index)), what: 'GST rate', preselect: pick < 0 ? null : pick, target: `${ids[0]}-${LINE_SOURCE_IDS.cgstPercent}`,
      covers: ids.flatMap(id => [`${id}:reported:gstAmount`, `${id}:reported:lineTotal`]),
      notes: [
        `Bill reads 0% on every line; printed GST total Rs ${printedGst.toFixed(2)} is ${slab}% of taxable Rs ${taxable.toFixed(2)}`,
        ...(pick >= 0 ? [`Supplier GSTIN state ${supplierGstin.slice(0, 2)}, clinic GSTIN state ${clinicGstin.slice(0, 2)}`] : gstinFormatOk(supplierGstin) ? [`Supplier GSTIN state ${supplierGstin.slice(0, 2)}`] : []),
        'Line GST and CGST/SGST amounts the bill does not print are left blank',
      ],
      choices,
    });
    if (choices.length) {
      const fix = rateFix(picked);
      perLine[0].push(fix);
      if (picked >= 0) statePickedRate = { fix, unpicked: rateFix(-1) };
    }
  }

  lines.forEach(({ line, flags }, index) => {
    const reportedTotal = finite(reportedItems[index]?.lineTotal);
    if (gstRateOpen || reportedTotal === undefined || [...secondReads(flags).keys()].some(field => AMOUNT_READS.has(field))) return;
    const { gross, taxable: lineTaxable, gst, total } = calculatedLine(line);
    if (Math.abs(Math.round(reportedTotal * 100) - Math.round(gross * 100)) > 1 || (gross === lineTaxable && !gst) || withinRupee(total, reportedTotal)) return;
    if (!claim(`${line.localId}:lineTotal`)) return;
    perLine[index].push({
      id: `${line.localId}:lineTotal`, where: `Line ${index + 1}`, what: 'Line total', preselect: null, target: `${line.localId}-reported-lineTotal`,
      notes: [`${reportedTotal.toFixed(2)} = ${numeric(line.quantityPurchased)} × ${numeric(line.purchaseRate)}, the value before discount and GST`],
      choices: [
        { source: 'bill', text: reportedTotal.toFixed(2), patch: null },
        { source: 'calculated', text: `not printed, ${total.toFixed(2)}`, patch: { target: 'lines', values: { [line.localId]: {} }, reported: { lines: { [line.localId]: { lineTotal: null } } } } },
      ],
    });
  });

  const name = input.header.distributorName.trim();
  const readGstin = gstinOf(input.header.distributorGstin);
  const lookAlike = claimed.has('header:distributorGstin') ? undefined : gstinLookAlike(readGstin);
  const gstin = lookAlike || readGstin;
  const lookAlikeNotes = lookAlike ? [`Bill reads ${readGstin}, which fails the GSTIN check`] : [];
  const resolved = input.suppliers?.find(supplier => identity(supplier.name) === identity(name) && gstinOf(supplier.gstNumber) === gstin);
  let billSupplier = resolved && { supplier: resolved, sameGstin: true };
  if (input.suppliers && (name || gstin) && !resolved) {
    const found = savedSupplierFor(name, gstin, input.suppliers);
    if (found && found !== 'ambiguous' && claim('header:distributorName', 'header:distributorGstin')) {
      const { supplier, sameGstin } = found;
      const trusted = sameGstin && (!lookAlike || nameSimilarity(name, supplier.name) >= SUPPLIER_NAME_THRESHOLD);
      billSupplier = { supplier, sameGstin: trusted };
      header.push({
        id: SUPPLIER_FIX, where: 'Bill', what: 'Supplier', preselect: trusted ? 1 : null,
        notes: sameGstin ? [...lookAlikeNotes, ...(trusted ? [] : ['Supplier names differ'])] : [!gstin ? 'Bill has no GSTIN' : gstinOf(supplier.gstNumber) ? 'GSTIN differs from the saved supplier' : 'Saved supplier has no GSTIN'],
        choices: [
          { source: 'bill', text: supplierText(name, readGstin), patch: null },
          { source: 'saved supplier', text: supplierText(supplier.name, gstinOf(supplier.gstNumber)), patch: { target: 'header', values: { distributorName: supplier.name, distributorGstin: gstinOf(supplier.gstNumber) } } },
        ],
        target: HEADER_SOURCE_IDS.distributorName,
      });
    } else if (!found && input.canSaveSupplier && name.length >= 2 && gstinFormatOk(gstin) && claim(...(lookAlike ? ['header:distributorName'] : ['header:distributorName', 'header:distributorGstin']))) {
      header.push(gstinValid(gstin) ? {
        id: NEW_SUPPLIER_FIX, where: 'Bill', what: 'Supplier', notes: ['Not in saved suppliers', ...lookAlikeNotes], preselect: null,
        choices: [{ source: 'new supplier', text: `Save ${supplierText(name, gstin)} as a new supplier`, patch: { target: 'new-supplier', name, gstNumber: gstin } }],
        target: HEADER_SOURCE_IDS.distributorName,
      } : {
        id: GSTIN_CHECK_FIX, where: 'Bill', what: 'Supplier GSTIN', preselect: null, choices: [],
        notes: [`Bill reads ${gstin}, which fails the GSTIN check`, 'Correct it against the bill to save this supplier'],
        target: HEADER_SOURCE_IDS.distributorGstin,
      });
    }
  }

  if (lookAlike && claim('header:distributorGstin')) {
    header.push({
      id: 'header:distributorGstin', where: 'Bill', what: 'Supplier GSTIN', notes: lookAlikeNotes, preselect: 0, covers: ['header:distributorGstin'],
      choices: [{ source: 'check digit', text: lookAlike, patch: { target: 'header', values: { distributorGstin: lookAlike } } }],
      target: HEADER_SOURCE_IDS.distributorGstin,
    });
  }

  const supplierGstinMayChange = header.some(fix => fix.choices.some(({ patch }) =>
    patch?.target === 'header' && patch.values.distributorGstin !== undefined && gstinOf(patch.values.distributorGstin) !== readGstin));
  if (statePickedRate && supplierGstinMayChange) perLine[0][perLine[0].indexOf(statePickedRate.fix)] = statePickedRate.unpicked;

  const clinicGstin = gstinOf(input.clinicGstin);
  const stateNamed = headerReads.has('distributorGstin') || supplierGstinMayChange ? undefined : taxNamedByStates(readGstin, clinicGstin);
  if (stateNamed && !gstRateOpen) {
    const ratesOf = ({ line }: { line: LineForm }) => ({ cgst: numeric(line.cgstPercent), sgst: numeric(line.sgstPercent), igst: numeric(line.igstPercent) });
    const wrong = lines.flatMap((entry, index) => {
      const { cgst, sgst, igst } = ratesOf(entry);
      return (stateNamed === 'same state' ? igst > 0 : cgst > 0 || sgst > 0) ? [index] : [];
    });
    const wrongIds = wrong.map(index => lines[index].line.localId);
    const rateReadOpen = wrong.some(index => [...secondReads(lines[index].flags).keys()].some(field => (GST_RATES as readonly string[]).includes(field)));
    if (wrong.length && !rateReadOpen && claim(...wrongIds.flatMap(id => GST_RATES.map(field => `${id}:${field}`)))) {
      const tidy = (value: number) => Math.round(value * 10000) / 10000;
      const totals = wrong.map(index => { const { cgst, sgst, igst } = ratesOf(lines[index]); return tidy(cgst + sgst + igst); });
      const sameTotal = totals.every(total => total === totals[0]);
      const named = stateNamed === 'same state'
        ? { text: sameTotal ? `CGST ${tidy(totals[0] / 2)}% + SGST ${tidy(totals[0] / 2)}%` : 'CGST and SGST at half of each line\'s GST rate', rates: (total: number) => ({ cgstPercent: String(tidy(total / 2)), sgstPercent: String(tidy(total / 2)), igstPercent: '0' }) }
        : { text: sameTotal ? `IGST ${totals[0]}%` : 'IGST at each line\'s GST rate', rates: (total: number) => ({ cgstPercent: '0', sgstPercent: '0', igstPercent: String(total) }) };
      const carried = wrong.map(index => ratesOf(lines[index]));
      const sameRates = carried.every(({ cgst, sgst, igst }) => cgst === carried[0].cgst && sgst === carried[0].sgst && igst === carried[0].igst);
      const carriedText = sameRates
        ? [carried[0].cgst > 0 && `CGST ${carried[0].cgst}%`, carried[0].sgst > 0 && `SGST ${carried[0].sgst}%`, carried[0].igst > 0 && `IGST ${carried[0].igst}%`].filter(Boolean).join(' + ')
        : stateNamed === 'same state' ? 'IGST' : 'CGST and SGST';
      const signature = JSON.stringify([readGstin, clinicGstin, wrong.map(index => [lines[index].line.localId, ...Object.values(ratesOf(lines[index]))])]);
      if (!input.keptGstSplits?.includes(signature)) perLine[wrong[0]].push({
        id: 'lines:gst-state', where: lineSpan(wrong), what: 'GST rate', preselect: 1, blocking: true, target: `${wrongIds[0]}-${LINE_SOURCE_IDS.cgstPercent}`,
        notes: [
          `Supplier GSTIN state ${readGstin.slice(0, 2)}, clinic GSTIN state ${clinicGstin.slice(0, 2)}`,
          stateNamed === 'same state' ? 'Both GSTINs are in one state, so CGST and SGST apply' : 'The GSTINs are in two states, so IGST applies',
        ],
        choices: [
          { source: 'bill', text: carriedText, patch: null },
          { source: stateNamed, text: named.text, patch: { target: 'lines', values: Object.fromEntries(wrongIds.map((id, position) => [id, named.rates(totals[position])])) } },
          { source: 'keep', text: 'Keep as printed on the bill', patch: { target: 'keep', signature } },
        ],
      });
    }
  }

  const { invoiceDate, goodsReceivedDate, billType, dueDate } = input.header;
  const invoiceDateSettled = ISO_DATE.test(invoiceDate) && !headerReads.has('invoiceDate');
  const billTypeUnclear = billType === '';
  if ((billTypeUnclear || (billType === 'CREDIT' && !dueDate)) && invoiceDateSettled && claim('header:dueDate', 'header:billType')) {
    const saved = billSupplier?.supplier;
    const days = saved?.creditDays ?? DEFAULT_CREDIT_DAYS;
    const printedDue = usable('date', dueDate) && dueDate >= invoiceDate ? dueDate : undefined;
    const due = printedDue ?? addDays(invoiceDate, days);
    header.push({
      id: PAYMENT_FIX, where: 'Bill', what: 'Payment', covers: ['header:billType', 'header:dueDate'],
      target: billTypeUnclear ? HEADER_SOURCE_IDS.billType : HEADER_SOURCE_IDS.dueDate,
      preselect: !billTypeUnclear && billSupplier?.sameGstin ? 0 : null,
      notes: [printedDue ? FIX_COPY.printedDue : saved ? FIX_COPY.supplierCredit(saved.name, days) : FIX_COPY.defaultCredit(days)],
      ...(billTypeUnclear ? { check: { scope: 'header', field: 'billType' } } : {}),
      choices: [
        { source: 'credit', text: FIX_COPY.credit(due), patch: { target: 'header', values: { billType: 'CREDIT', dueDate: due } } },
        { source: 'cash', text: FIX_COPY.cash, patch: { target: 'header', values: { billType: 'CASH', dueDate: '' } } },
      ],
    });
  }

  if (invoiceDateSettled && ISO_DATE.test(goodsReceivedDate) && goodsReceivedDate < invoiceDate && invoiceDate <= input.today && claim('header:goodsReceivedDate')) {
    header.push({
      id: 'header:goodsReceivedDate', where: 'Bill', what: 'Goods received date', notes: ['Received before the invoice date'], preselect: null, covers: ['header:goodsReceivedDate'],
      choices: [
        { source: 'invoice date', text: `${input.today === invoiceDate ? 'Invoice date ' : ''}${formatFixDate(invoiceDate)}`, patch: { target: 'header', values: { goodsReceivedDate: invoiceDate } } },
        ...(input.today === invoiceDate ? [] : [{ source: 'today' as const, text: formatFixDate(input.today), patch: { target: 'header' as const, values: { goodsReceivedDate: input.today } } }]),
      ],
      target: HEADER_SOURCE_IDS.goodsReceivedDate,
    });
  }

  const printed = finite(input.printedAmounts?.netPayable);
  const rateChanges = new Map<string, Partial<Record<LineField, string>>>();
  const assumes = [...header, ...perLine.flat()].filter(fix => {
    const patch = fix.preselect === null ? undefined : fix.choices[fix.preselect]?.patch;
    const changed: [string, Partial<Record<LineField, string>>][] = patch?.target === 'lines' ? Object.entries(patch.values) : patch?.target === 'line' ? [[patch.localId, patch.values]] : [];
    const rates = changed.filter(([, values]) => GST_RATES.some(field => field in values));
    rates.forEach(([localId, values]) => rateChanges.set(localId, { ...rateChanges.get(localId), ...values }));
    return rates.length > 0;
  });
  if (printed !== undefined && amountsSettled && !gstRateOpen) {
    const { taxableAmount, totalGst, tcsAmount, rounding } = assumes.length
      ? calculateTotals(input.header, input.lines.map(({ line }) => ({ ...line, ...rateChanges.get(line.localId) })))
      : input.totals;
    const before = round2(taxableAmount + totalGst + tcsAmount);
    const gap = round2(printed - before);
    if (Math.abs(gap) <= 1 && gap !== round2(rounding) && claim('header:rounding', 'header:netPayable')) {
      header.push({
        id: 'header:rounding', where: 'Bill', what: 'Rounding', preselect: 0, target: HEADER_SOURCE_IDS.rounding,
        notes: [`Printed total Rs ${printed.toFixed(2)}, lines add up to Rs ${round2(before + rounding).toFixed(2)}`],
        choices: [{ source: 'calculated', text: `Rounding ${gap.toFixed(2)}${assumes.length ? ' with the GST change' : ''}`, patch: { target: 'header', values: { rounding: String(gap) } } }],
        ...(assumes.length ? { assumes } : {}),
      });
    }
  }

  return [...header, ...perLine.flat()];
}

export type FixCoverage = {
  fields: ReadonlySet<string>;
  productLines: ReadonlySet<number>;
  learned: ReadonlySet<string>;
  supplier: boolean;
};

export function fixCoverage(fixes: readonly SuggestedFix[]): FixCoverage {
  const coverage = { fields: new Set<string>(), productLines: new Set<number>(), learned: new Set<string>(), supplier: false };
  for (const fix of fixes) {
    if (fix.check) coverage.fields.add(`${fix.check.scope}:${fix.check.field}`);
    fix.covers?.forEach(key => coverage.fields.add(key));
    if (fix.id === SUPPLIER_FIX || fix.id === NEW_SUPPLIER_FIX) coverage.supplier = true;
    for (const { patch } of fix.choices) {
      if (patch?.target === 'product') coverage.productLines.add(patch.lineIndex);
      if (patch?.target === 'undo-learning') coverage.learned.add(`${patch.scope}:${patch.correction.field}`);
    }
  }
  return coverage;
}

function patchSignature(patch: FixPatch | null): unknown {
  if (!patch) return null;
  switch (patch.target) {
    case 'product': return [patch.lineIndex, patch.candidate.drug.id];
    case 'undo-learning': return [patch.scope, patch.correction.field, patch.correction.from, patch.correction.to];
    case 'new-supplier': return [patch.name, patch.gstNumber];
    case 'lines': {
      const distinct = (values: Record<string, object>) => [...new Set(Object.values(values).map(value => JSON.stringify(value)))].sort();
      const changes = distinct(patch.values);
      return patch.reported ? [changes, patch.reported.header ?? {}, distinct(patch.reported.lines ?? {})] : changes;
    }
    default: return patch;
  }
}

export function fixKey(fix: SuggestedFix) {
  return `${fix.id}#${JSON.stringify(fix.choices.map(choice => [choice.source, choice.text, patchSignature(choice.patch)]))}`;
}

export type FixPicks = Record<string, number | null>;

function pickKeys(fix: SuggestedFix) {
  const key = fixKey(fix);
  const lineIds = [...new Set(fix.choices.flatMap(({ patch }) => patch?.target === 'lines' ? Object.keys(patch.values) : []))];
  return lineIds.length ? lineIds.map(id => `${key}@${id}`) : [key];
}

export function pickFix(picks: FixPicks, fix: SuggestedFix, index: number | null): FixPicks {
  return { ...picks, ...Object.fromEntries(pickKeys(fix).map(key => [key, index])) };
}

export function pickedIndex(fix: SuggestedFix, picks: FixPicks) {
  const keys = pickKeys(fix);
  const stored = keys.filter(key => Object.hasOwn(picks, key)).map(key => picks[key]);
  const picked = !stored.length ? fix.preselect : stored.length === keys.length && new Set(stored).size === 1 ? stored[0] : null;
  return picked !== null && picked >= 0 && picked < fix.choices.length ? picked : null;
}

export function appliedFixes(fixes: readonly SuggestedFix[], picks: FixPicks) {
  const chosen = fixes.flatMap(fix => {
    const index = pickedIndex(fix, picks);
    const choice = index === null ? undefined : fix.choices[index];
    return choice && (choice.patch || fix.check) ? [{ fix, choice, index: index! }] : [];
  });
  const byId = new Map(chosen.map(entry => [entry.fix.id, entry]));
  const applied: { fix: SuggestedFix; choice: FixChoice }[] = [];
  for (const { fix, choice } of chosen) {
    const assumed = fix.assumes ?? [];
    if (assumed.some(other => byId.has(other.id) && byId.get(other.id)!.index !== other.preselect)) continue;
    for (const other of assumed) {
      if (byId.has(other.id) || other.preselect === null) continue;
      byId.set(other.id, { fix: other, choice: other.choices[other.preselect], index: other.preselect });
      applied.push({ fix: other, choice: other.choices[other.preselect] });
    }
    applied.push({ fix, choice });
  }
  return applied;
}

export type FixPlan = {
  count: number;
  products: { lineIndex: number; match: MasterMatch; candidate: MasterCandidate }[];
  newSupplier: { name: string; gstNumber: string } | null;
  header: Partial<Record<HeaderField, string>>;
  lines: Record<string, Partial<Record<LineField | 'gstZeroConfirmed', string>>>;
  amounts: Partial<Record<ReportedAmountKey, string | null>>;
  reportedLines: Record<string, Partial<Record<ReportedLineKey, null>>>;
  undos: { scope: string; correction: LearnedCorrection }[];
  confirms: { scope: string; field: string }[];
  keeps: string[];
};

export function planFixes(applied: ReturnType<typeof appliedFixes>): FixPlan {
  const plan: FixPlan = { count: applied.length, products: [], newSupplier: null, header: {}, lines: {}, amounts: {}, reportedLines: {}, undos: [], confirms: [], keeps: [] };
  for (const { fix, choice } of applied) {
    const patch = choice.patch;
    if (fix.check && patch?.target !== 'undo-learning') plan.confirms.push(fix.check);
    if (!patch) continue;
    switch (patch.target) {
      case 'header': Object.assign(plan.header, patch.values); break;
      case 'line': plan.lines[patch.localId] = { ...plan.lines[patch.localId], ...patch.values }; break;
      case 'lines':
        for (const [localId, values] of Object.entries(patch.values)) plan.lines[localId] = { ...plan.lines[localId], ...values };
        Object.assign(plan.amounts, patch.reported?.header);
        for (const [localId, values] of Object.entries(patch.reported?.lines ?? {})) plan.reportedLines[localId] = { ...plan.reportedLines[localId], ...values };
        break;
      case 'amounts': Object.assign(plan.amounts, patch.values); break;
      case 'product': plan.products.push({ lineIndex: patch.lineIndex, match: patch.match, candidate: patch.candidate }); break;
      case 'new-supplier': plan.newSupplier = { name: patch.name, gstNumber: patch.gstNumber }; break;
      case 'undo-learning': plan.undos.push({ scope: patch.scope, correction: patch.correction }); break;
      case 'keep': plan.keeps.push(patch.signature); break;
    }
  }
  return plan;
}
