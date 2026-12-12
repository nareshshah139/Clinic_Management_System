import { confirmPurchaseChecks } from '@/lib/purchase-field-review';
import { gstinFormatOk, gstinOf } from './gstin';
import { commitPreflightErrors } from './purchase-commit-preflight';
import { catalogueFieldLabels, type CatalogueRow } from './purchase-invoice-catalogue';
import { purchaseBlockingIssues, purchaseReviewField, purchaseReviewIssue, type PurchaseReviewIssue } from './purchase-invoice-review';
import { HEADER_SOURCE_IDS, LINE_SOURCE_IDS } from './purchase-invoice-source';
import { headerReviewValues, reportedLineAmounts } from './purchase-invoice-totals';
import type { HeaderField, HeaderForm, LineForm } from './purchase-invoice-types';
import { fixKey, formatFixDate, formatRupees, lineSpan, suggestedFixes, type FixChoice, type SuggestedFix, type SuggestedFixInput } from './purchase-suggested-fixes';

export type CatalogueStatus = 'unchecked' | 'pending' | 'failed' | 'assessed';

export type ReviewRowsInput = SuggestedFixInput & {
  missingStockFields: readonly string[];
  serverIssues: readonly string[];
  catalogueStatus: CatalogueStatus;
  catalogueProductSaved?: boolean;
  staleLineIssues?: boolean;
  canCreateProducts: boolean;
  canEditProduct: boolean;
};

export type ReviewRowKind =
  | 'supplier-gstin' | 'supplier' | 'payment' | 'bill-total' | 'second-read' | 'stock-unit' | 'learned' | 'saved-product' | 'fix'
  | 'header-field' | 'line-fields' | 'check' | 'upload' | 'catalogue' | 'new-products' | 'compare';

export type RowChoice = FixChoice & { label: string };
export type CompareItem = { where: string; what: string; billValue: string; note?: string };
export type RowInput = { field: HeaderField; label: string; value: string; type: 'text' | 'date' };
export type RowJump = { lineIndex: number; label: string; target: string };

export type ReviewRow = {
  key: string;
  kind: ReviewRowKind;
  where: string;
  what: string;
  billValue: string;
  notes: readonly string[];
  choices: readonly RowChoice[];
  preselect: number | null;
  blocking: boolean;
  covers: readonly string[];
  target?: string;
  cropField?: string;
  lines?: readonly number[];
  jumps?: readonly RowJump[];
  fix?: SuggestedFix;
  fixKey?: string;
  input?: RowInput;
  fields?: readonly string[];
  items?: readonly CompareItem[];
  reason?: 'incomplete' | 'ambiguous' | 'unchecked' | 'pending' | 'failed';
  canAct?: boolean;
};

export type ReviewRows = { rows: ReviewRow[]; blockingCount: number; acceptable: string[] };

export const ROW_COPY = {
  nothingToFix: 'Nothing to fix. Compare with the bill, then add stock.',
  notClear: 'Not clear on the bill',
  creditNoDueDate: 'Credit, no due date',
  notPrinted: 'Not printed',
  notRead: 'Not read',
  failsGstinCheck: 'fails the GSTIN check',
  notSaved: 'not saved yet',
  compareWhat: 'Compare with the bill',
  readingConfidence: 'Reading confidence',
  printedAmounts: 'Printed amounts',
  printedAmountsDiffer: (count: number) => `${count} printed amounts differ from the calculated amounts`,
  needsProductEditor: 'A colleague with product-edit permission must complete this saved product.',
  needsProductCreator: 'A colleague with product-create permission must add the new products.',
  ambiguousProduct: 'More than one saved product matches. Ask a catalogue editor.',
  checkingProducts: 'Checking products…',
  productsNotChecked: 'Products could not be checked.',
  productSavedNotChecked: 'Product details saved. Invoice check could not finish. Retry the check without saving again.',
  readAgainAs: (value: string) => `Read again as ${value}`,
  learnedAs: (value: string) => `Learned: ${value}`,
  firstRead: (value: string) => `First read: ${value}`,
  sameState: (value: string) => `Same state: ${value}`,
  otherState: (value: string) => `Other state: ${value}`,
  printed: (amount: number) => `₹${formatRupees(amount)} printed`,
  linesShort: (calculated: number, gap: number) => `Lines add up to ₹${formatRupees(calculated)}, ₹${formatRupees(gap)} short of the bill.`,
  linesOver: (calculated: number, gap: number) => `Lines add up to ₹${formatRupees(calculated)}, ₹${formatRupees(gap)} over the bill.`,
  newProducts: (count: number) => `${count} ${count === 1 ? 'product' : 'products'} not saved yet`,
  missingCatalogueFields: (labels: readonly string[]) => `Missing ${labels.join(', ')}`,
  emptyFields: (labels: readonly string[]) => `${labels.length} ${labels.length === 1 ? 'field' : 'fields'} empty: ${labels.join(', ')}`,
  unsure: (count: number) => count === 1
    ? 'The scan was unsure of 1 value. It is kept as read when you add stock.'
    : `The scan was unsure of ${count} values. They are kept as read when you add stock.`,
  zeroGst: 'This product is 0% GST',
  zeroGstEveryLine: '0% GST on every line',
  staleLineIssues: 'Saved line checks are out of date because a row was removed. Save the bill to check it again.',
  confidence: (line: number, percent?: number) => `Line ${line} read ${percent === undefined ? 'below 98%' : `at ${percent}%`} confidence; automatic import needs 98%`,
} as const;

const BILL_TOTAL_KEY = 'header:bill-total';
const PRINTED_AMOUNTS_KEY = 'lines:reported';
const GST_RATE_FIX = 'lines:gst-rate';
const CATALOGUE_URL = 'purchase-master-matching';
const TOTALS_URL = 'purchase-totals';
const BILL_TOTAL_MESSAGE = /differs from the calculated amount|\breported\b[^:]*: enter a non-negative amount/i;
const LINE_AMOUNT_KEYS = new Map(Object.entries(reportedLineAmounts).map(([key, label]) => [label.toLowerCase(), key]));
const LINE_AMOUNT_MESSAGE = new RegExp(`^Line (\\d+) (?:printed|reported) (${[...LINE_AMOUNT_KEYS.keys()].join('|')})(?: differs from the calculated amount|: enter a non-negative amount)`, 'i');
const TOTALS_UNCERTAIN = /^(?:(?:AUTO|OCR):\s*)*(?:uncertain|independent_read_disagrees)[_-]/i;
const RATE_NEEDS_ANSWER = /:gst-rate-(?:not-slab|missing)$/;
const SERVER_CONFIDENCE = /OCR confidence must be at least 98%/i;
const SAVED_FLAG_COPY = /^(?:AUTO:\s*)*OCR:\s*\S/i;
const bareFlag = (raw: string) => raw.replace(/^(?:(?:AUTO|OCR):\s*)+/i, '').trim();
const SUPPLIER_MATCH_KEY = 'header:supplier-match';
const STALE_LINE_ISSUES_KEY = 'header:stale-line-issues';
const SUPPLIER_FIXES = new Set(['header:supplier', 'header:new-supplier', 'header:gstin-check']);
const HEADER_RANK: Partial<Record<ReviewRowKind, number>> = { 'header-field': 0, 'second-read': 1, learned: 2, fix: 3, upload: 4, check: 5 };
const LINE_RANK: Partial<Record<ReviewRowKind, number>> = { 'second-read': 0, 'stock-unit': 1, 'line-fields': 2, learned: 3, 'saved-product': 4, catalogue: 5, upload: 6, check: 7, fix: 8 };
const PRODUCT_FIELDS = ['productName', 'manufacturer', 'packSize', 'packUnitType'] as const;
const LINE_EMPTY_FIELDS = new Set(['productName', 'packSize', 'packUnitType', 'hsnCode', 'batchNumber']);
const HEADER_INPUTS: Partial<Record<HeaderField, { label: string; type: 'text' | 'date' }>> = {
  distributorName: { label: 'Supplier', type: 'text' },
  distributorGstin: { label: 'Supplier GSTIN', type: 'text' },
  distributorDlNo: { label: 'Drug licence no.', type: 'text' },
  invoiceNumber: { label: 'Invoice number', type: 'text' },
  invoiceDate: { label: 'Invoice date', type: 'date' },
  goodsReceivedDate: { label: 'Goods received date', type: 'date' },
};

const round2 = (value: number) => Math.round(value * 100) / 100;
const capitalise = (text: string) => text ? `${text[0].toUpperCase()}${text.slice(1)}` : text;
const withoutLinePrefix = (message: string) => message.replace(/^Line \d+:\s*/i, '');
const finiteNumber = (value: unknown) => {
  if (value === null || value === undefined || value === '') return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

type NeedKind = 'field' | 'other' | 'upload' | 'bill-total' | 'line-amount';
type Need = { key: string; kind: NeedKind; scope: string; lineIndex?: number; field?: string; empty: boolean; issue: PurchaseReviewIssue; messages: string[]; seq: number };
type Entry = { row: ReviewRow; section: number; sub: number; line: number; seq: number };
type FlagInfo = { raw: string; issue: PurchaseReviewIssue; scope: string; hard: boolean };

function choiceLabel(choice: FixChoice) {
  switch (choice.source) {
    case 'second read': return ROW_COPY.readAgainAs(choice.text);
    case 'learned': return ROW_COPY.learnedAs(choice.text);
    case 'first read': return ROW_COPY.firstRead(choice.text);
    case 'same state': return ROW_COPY.sameState(choice.text);
    case 'other state': return ROW_COPY.otherState(choice.text);
    default: return choice.text;
  }
}

function fixKind(fix: SuggestedFix): ReviewRowKind {
  if (fix.id === 'header:payment') return 'payment';
  if (fix.id === GST_RATE_FIX) return 'bill-total';
  if (fix.id === 'header:supplier' || fix.id === 'header:new-supplier') return 'supplier';
  if (fix.id === 'header:gstin-check' || fix.choices.some(choice => choice.source === 'check digit')) return 'supplier-gstin';
  if (fix.id.startsWith('lines:packUnitType:')) return 'stock-unit';
  if (fix.id.endsWith(':product')) return 'saved-product';
  if (fix.choices.some(choice => choice.source === 'learned')) return 'learned';
  if (fix.choices.some(choice => choice.source === 'second read')) return 'second-read';
  return 'fix';
}

function fixCovers(fix: SuggestedFix, localIds: readonly string[]) {
  const keys = new Set<string>(fix.covers ?? []);
  if (fix.check) keys.add(`${fix.check.scope}:${fix.check.field}`);
  for (const { patch } of fix.choices) {
    if (!patch) continue;
    switch (patch.target) {
      case 'header':
      case 'amounts':
        Object.keys(patch.values).forEach(field => keys.add(`header:${field}`));
        break;
      case 'line':
        Object.keys(patch.values).forEach(field => keys.add(`${patch.localId}:${field}`));
        break;
      case 'lines':
        for (const [localId, values] of Object.entries(patch.values)) Object.keys(values).forEach(field => keys.add(`${localId}:${field}`));
        if (patch.reported) {
          keys.add(BILL_TOTAL_KEY);
          for (const [localId, values] of Object.entries(patch.reported.lines ?? {})) Object.keys(values).forEach(amount => keys.add(`${localId}:reported:${amount}`));
        }
        break;
      case 'product': {
        const localId = localIds[patch.lineIndex];
        if (localId) [...PRODUCT_FIELDS, 'catalogue'].forEach(field => keys.add(`${localId}:${field}`));
        break;
      }
      default:
        break;
    }
  }
  return [...keys];
}

export const isAcceptable = (row: ReviewRow) => {
  const choice = row.preselect === null ? undefined : row.fix?.choices[row.preselect];
  return !!row.fixKey && !!choice && (!!choice.patch || !!row.fix?.check);
};

export function purchaseReviewRows(input: ReviewRowsInput): ReviewRows {
  const { header, lines } = input;
  const lineForms = lines.map(entry => entry.line);
  const localIds = lineForms.map(line => line.localId);
  const lineIndexOf = new Map(localIds.map((id, index) => [id, index]));
  const reviewValues = headerReviewValues(header, input.printedAmounts);
  const assessed = input.catalogueStatus === 'assessed' && input.catalogue.length === lines.length;
  const fixes = suggestedFixes({ ...input, catalogue: assessed ? input.catalogue : [] });

  const needs = new Map<string, Need>();
  let seq = 0;
  const scopeOf = (lineIndex?: number) => lineIndex === undefined ? 'header' : localIds[lineIndex];
  const addNeed = (raw: string, lineIndexHint?: number) => {
    const issue = purchaseReviewIssue(raw, lineIndexHint);
    const scope = scopeOf(issue.lineIndex);
    if (!scope) return;
    const text = withoutLinePrefix(issue.message);
    let need: Omit<Need, 'seq' | 'messages'> & { message: string };
    const amount = LINE_AMOUNT_MESSAGE.exec(raw.trim().replace(/^(?:(?:AUTO|OCR):\s*)+/i, ''));
    const amountLine = amount ? Number(amount[1]) - 1 : -1;
    if (amount && localIds[amountLine]) {
      const field = LINE_AMOUNT_KEYS.get(amount[2].toLowerCase()) as string;
      need = {
        key: `${localIds[amountLine]}:reported:${field}`, kind: 'line-amount', scope: localIds[amountLine], lineIndex: amountLine, field, empty: false, issue,
        message: capitalise(raw.trim().replace(/^(?:(?:AUTO|OCR):\s*)*Line \d+ /i, '')),
      };
    } else if (BILL_TOTAL_MESSAGE.test(raw)) {
      need = { key: BILL_TOTAL_KEY, kind: 'bill-total', scope: 'header', empty: false, issue, message: text };
    } else if (issue.requiresUpload) {
      need = { key: `${scope}:#${issue.key}`, kind: 'upload', scope, lineIndex: issue.lineIndex, empty: false, issue, message: text };
    } else if (issue.field) {
      need = { key: `${scope}:${issue.field}`, kind: 'field', scope, lineIndex: issue.lineIndex, field: issue.field, empty: issue.key.endsWith(':missing'), issue, message: text };
    } else {
      need = { key: `${scope}:#other`, kind: 'other', scope, lineIndex: issue.lineIndex, empty: false, issue, message: text };
    }
    const known = needs.get(need.key);
    if (known) {
      known.empty = known.empty || need.empty;
      if (!known.messages.includes(need.message)) known.messages.push(need.message);
      return;
    }
    const { message, ...rest } = need;
    needs.set(need.key, { ...rest, messages: [message], seq: seq++ });
  };

  const errors = commitPreflightErrors(header, lineForms, input.printedAmounts, input.missingStockFields);
  errors.forEach(error => addNeed(error));

  const classify = (flags: readonly string[], values: Record<string, string>, lineIndex?: number): FlagInfo[] => {
    const list = purchaseBlockingIssues([...flags]);
    const stuck = new Set(confirmPurchaseChecks(list, values, {}, lineIndex).flags);
    return list.map(raw => {
      const issue = purchaseReviewIssue(raw, lineIndex);
      const settledAtConfirm = issue.category === 'totals' && TOTALS_UNCERTAIN.test(raw);
      return { raw, issue, scope: scopeOf(issue.lineIndex) ?? 'header', hard: stuck.has(raw) && !settledAtConfirm };
    });
  };
  const savedCopies = input.serverIssues.filter(raw => SAVED_FLAG_COPY.test(raw.trim()));
  const liveFlags = new Set(input.headerFlags.map(bareFlag));
  const savedOnly = [...new Map(savedCopies.filter(raw => !liveFlags.has(bareFlag(raw))).map(raw => [bareFlag(raw), raw])).values()];
  const flagInfos = [
    ...classify([...input.headerFlags, ...savedOnly], reviewValues),
    ...lines.flatMap(({ line, flags }, index) => classify(flags, line as unknown as Record<string, string>, index)),
  ];
  flagInfos.filter(info => info.hard).forEach(info => addNeed(info.raw, info.issue.lineIndex));

  const catalogueNeeds = new Set<string>();
  let catalogueStatusRow: ReviewRow | undefined;
  const statusRow = (reason: 'pending' | 'failed' | 'unchecked'): ReviewRow => ({
    key: `catalogue:${reason}`, kind: 'catalogue', where: '', what: 'Products', billValue: reason === 'pending' ? ROW_COPY.checkingProducts : reason === 'failed' && input.catalogueProductSaved ? ROW_COPY.productSavedNotChecked : ROW_COPY.productsNotChecked,
    notes: [], choices: [], preselect: null, blocking: true, covers: localIds.map(id => `${id}:catalogue`), target: CATALOGUE_URL, reason,
  });
  if (input.catalogueStatus === 'pending' || input.catalogueStatus === 'failed') catalogueStatusRow = statusRow(input.catalogueStatus);
  else if (!assessed) catalogueStatusRow = statusRow('unchecked');
  else {
    for (const row of input.catalogue) {
      const localId = localIds[row.lineIndex];
      if (row.resolution.state !== 'ready' && localId) catalogueNeeds.add(`${localId}:catalogue`);
    }
  }

  const serverConfidence: number[] = [];
  let supplierMatch: PurchaseReviewIssue | undefined;
  let headerConfidence = false;
  for (const raw of input.serverIssues) {
    if (savedCopies.includes(raw)) continue;
    const issue = purchaseReviewIssue(raw);
    if (SERVER_CONFIDENCE.test(raw) || (issue.category === 'manual' && issue.key.endsWith(':confidence'))) {
      if (issue.lineIndex !== undefined && lineForms[issue.lineIndex]) serverConfidence.push(issue.lineIndex);
      else headerConfidence = true;
    } else if (issue.key === SUPPLIER_MATCH_KEY) supplierMatch = issue;
    else addNeed(raw);
  }

  const covered = new Set<string>();
  const entries: Entry[] = [];
  const blockingNeedKeys = new Set([...needs.keys(), ...catalogueNeeds]);
  const printedNet = finiteNumber(input.printedAmounts?.netPayable);
  const lineLabel = (lineIndex: number) => `Line ${lineIndex + 1}`;
  const addsUpNote = () => {
    if (printedNet === undefined) return [];
    const calculated = round2(input.totals.taxableAmount + input.totals.totalGst + input.totals.tcsAmount + input.totals.rounding);
    const gap = round2(Math.abs(printedNet - calculated));
    if (gap < 0.005) return [];
    return [printedNet > calculated ? ROW_COPY.linesShort(calculated, gap) : ROW_COPY.linesOver(calculated, gap)];
  };
  const sourceTarget = (target: string | undefined, single: number | undefined) => {
    if (!target) return undefined;
    if (Object.values(HEADER_SOURCE_IDS).includes(target)) return target;
    if (single === undefined) return undefined;
    return Object.values(LINE_SOURCE_IDS).some(id => target === `${localIds[single]}-${id}`) ? target : undefined;
  };
  const place = (row: ReviewRow, lineIndex?: number) => {
    const isLine = lineIndex !== undefined;
    const section = row.kind === 'supplier-gstin' ? 10 : row.kind === 'supplier' ? 20 : row.kind === 'payment' ? 30 : row.kind === 'bill-total' ? 50
      : row.kind === 'new-products' || (row.kind === 'catalogue' && !isLine) ? 70 : row.kind === 'compare' ? 80 : isLine ? 60 : 40;
    const sub = isLine ? LINE_RANK[row.kind] ?? 9 : HEADER_RANK[row.kind] ?? 6;
    entries.push({ row, section, sub, line: lineIndex ?? -1, seq: entries.length });
  };

  for (const fix of fixes) {
    const kind = fixKind(fix);
    const covers = fixCovers(fix, localIds);
    const owned = covers.filter(key => !covered.has(key));
    covers.forEach(key => covered.add(key));
    const rowLines = [...new Set(covers.map(key => lineIndexOf.get(key.slice(0, key.indexOf(':')))).filter((index): index is number => index !== undefined))].sort((a, b) => a - b);
    const lineScoped = kind !== 'bill-total' && rowLines.length > 0;
    const readGstin = gstinOf(header.distributorGstin);
    const billChoice = fix.choices.find(choice => choice.source === 'bill' || choice.source === 'learned');
    let billValue = billChoice?.text ?? '';
    let notes: readonly string[] = fix.notes;
    switch (kind) {
      case 'stock-unit': billValue = ROW_COPY.notPrinted; break;
      case 'payment': billValue = header.billType === '' ? ROW_COPY.notClear : ROW_COPY.creditNoDueDate; break;
      case 'supplier-gstin':
        billValue = `${readGstin} · ${ROW_COPY.failsGstinCheck}`;
        notes = fix.notes.filter(note => !/^Bill reads .*fails the GSTIN check$/.test(note));
        break;
      case 'supplier': {
        const bill = `${header.distributorName.trim() || '(no name)'} · ${readGstin || 'no GSTIN'}`;
        billValue = fix.id === 'header:new-supplier' ? `${bill} · ${ROW_COPY.notSaved}` : bill;
        break;
      }
      case 'bill-total':
        billValue = ROW_COPY.zeroGstEveryLine;
        break;
      case 'saved-product': billValue = lineForms[rowLines[0]]?.productName ?? ''; break;
      default:
        if (fix.id === 'header:rounding') billValue = `Rounding ${header.rounding || '0'}`;
        if (fix.id === 'header:goodsReceivedDate') billValue = formatFixDate(header.goodsReceivedDate);
    }
    place({
      key: fix.id, kind, where: fix.where, what: fix.what, billValue, notes, choices: fix.choices.map(choice => ({ ...choice, label: choiceLabel(choice) })),
      preselect: fix.preselect, blocking: !!fix.blocking || owned.some(key => blockingNeedKeys.has(key)), covers, target: fix.target,
      cropField: sourceTarget(fix.target, rowLines.length === 1 ? rowLines[0] : undefined),
      ...(lineScoped ? { lines: rowLines } : {}), fix, fixKey: fixKey(fix),
    }, lineScoped ? rowLines[0] : undefined);
  }

  const lineEmpty = new Map<number, Need[]>();
  const lineAmounts = new Map<number, Need[]>();
  const generic = new Map<string, Need[]>();
  for (const need of [...needs.values()].sort((a, b) => a.seq - b.seq)) {
    if (covered.has(need.key)) continue;
    const { lineIndex } = need;
    const where = lineIndex === undefined ? 'Bill' : lineLabel(lineIndex);
    switch (need.kind) {
      case 'bill-total':
        place({
          key: BILL_TOTAL_KEY, kind: 'bill-total', where, what: 'Bill total', billValue: printedNet === undefined ? '' : ROW_COPY.printed(printedNet),
          notes: addsUpNote(), choices: [], preselect: null, blocking: true, covers: [BILL_TOTAL_KEY], target: TOTALS_URL,
        });
        break;
      case 'line-amount':
        lineAmounts.set(lineIndex as number, [...(lineAmounts.get(lineIndex as number) ?? []), need]);
        break;
      case 'upload':
        place({
          key: need.key, kind: 'upload', where, what: capitalise(need.issue.label), billValue: need.messages[0], notes: [], choices: [], preselect: null,
          blocking: true, covers: [need.key], target: need.issue.target, ...(lineIndex === undefined ? {} : { lines: [lineIndex] }),
        }, lineIndex);
        break;
      case 'field': {
        const field = need.field as string;
        const spec = need.scope === 'header' ? HEADER_INPUTS[field as HeaderField] : undefined;
        if (spec) {
          const value = header[field as HeaderField] as string;
          place({
            key: need.key, kind: 'header-field', where, what: spec.label, billValue: value.trim() ? value : ROW_COPY.notRead, notes: [], choices: [], preselect: null,
            blocking: true, covers: [need.key], target: HEADER_SOURCE_IDS[field], cropField: HEADER_SOURCE_IDS[field],
            input: { field: field as HeaderField, label: spec.label, value, type: spec.type },
          });
        } else if (lineIndex !== undefined && need.empty && LINE_EMPTY_FIELDS.has(field)) {
          lineEmpty.set(lineIndex, [...(lineEmpty.get(lineIndex) ?? []), need]);
        } else {
          place({
            key: need.key, kind: 'check', where, what: capitalise(need.issue.label), billValue: need.messages[0], notes: need.messages.slice(1), choices: [],
            preselect: null, blocking: true, covers: [need.key], target: need.issue.target && lineIndex !== undefined ? `${need.scope}-${need.issue.target}` : need.issue.target,
            ...(lineIndex === undefined ? {} : { lines: [lineIndex] }),
          }, lineIndex);
        }
        break;
      }
      default:
        generic.set(need.scope, [...(generic.get(need.scope) ?? []), need]);
    }
  }

  for (const [lineIndex, group] of lineEmpty) {
    const labelled = group.map(need => ({ need, label: purchaseReviewField(need.field as string)?.label ?? need.field as string }))
      .sort((a, b) => a.label.toLowerCase().localeCompare(b.label.toLowerCase()));
    const labels = labelled.map(entry => entry.label);
    place({
      key: `${localIds[lineIndex]}:fields`, kind: 'line-fields', where: lineLabel(lineIndex), what: ROW_COPY.emptyFields(labels), billValue: ROW_COPY.notRead, notes: [],
      choices: [], preselect: null, blocking: true, covers: labelled.map(entry => entry.need.key), target: `${localIds[lineIndex]}-review`, lines: [lineIndex], fields: labels,
    }, lineIndex);
  }

  const reportedLines = [...lineAmounts].sort(([a], [b]) => a - b);
  if (reportedLines.length) {
    const grouped = reportedLines.length > 1;
    const lineIndexes = reportedLines.map(([lineIndex]) => lineIndex);
    const needsOf = reportedLines.flatMap(([, group]) => group);
    const messages = [...new Set(needsOf.flatMap(need => need.messages))];
    const targetOf = ([lineIndex, group]: [number, Need[]]) => `${localIds[lineIndex]}-reported-${group[0].field}`;
    place({
      key: PRINTED_AMOUNTS_KEY, kind: 'check', where: lineSpan(lineIndexes), what: ROW_COPY.printedAmounts, billValue: grouped ? ROW_COPY.printedAmountsDiffer(needsOf.length) : messages[0],
      notes: grouped ? [] : messages.slice(1), choices: [], preselect: null, blocking: true, covers: needsOf.map(need => need.key), target: targetOf(reportedLines[0]), lines: lineIndexes,
      ...(grouped ? { jumps: reportedLines.map(entry => ({ lineIndex: entry[0], label: lineLabel(entry[0]), target: targetOf(entry) })) } : {}),
    }, lineIndexes[0]);
  }

  for (const [scope, group] of generic) {
    const lineIndex = lineIndexOf.get(scope);
    const messages = [...new Set(group.flatMap(need => need.messages))];
    const labels = [...new Set(group.map(need => capitalise(need.issue.label)))];
    const zeroGst: SuggestedFix | undefined = lineIndex !== undefined && group.some(need => RATE_NEEDS_ANSWER.test(need.issue.key)) ? {
      id: `${scope}:gst-zero`, where: lineLabel(lineIndex), what: 'GST rate', preselect: null, notes: [],
      choices: [{ source: 'zero gst', text: ROW_COPY.zeroGst, patch: { target: 'line', localId: scope, values: { cgstPercent: '0', sgstPercent: '0', igstPercent: '0', gstZeroConfirmed: 'yes' } } }],
    } : undefined;
    place({
      key: `${scope}:other`, kind: 'check', where: lineIndex === undefined ? 'Bill' : lineLabel(lineIndex), what: labels.length === 1 ? labels[0] : 'Invoice details',
      billValue: messages[0], notes: messages.slice(1), choices: zeroGst ? zeroGst.choices.map(choice => ({ ...choice, label: choiceLabel(choice) })) : [], preselect: null, blocking: true,
      covers: group.map(need => need.key),
      target: lineIndex !== undefined && group[0].issue.target === 'purchase-line-items' ? `${scope}-review` : group[0].issue.target,
      ...(lineIndex === undefined ? {} : { lines: [lineIndex] }),
      ...(zeroGst ? { fix: zeroGst, fixKey: fixKey(zeroGst) } : {}),
    }, lineIndex);
  }

  const compare = new Map<string, CompareItem>();
  const addCompare = (key: string, item: CompareItem) => { if (!compare.has(key)) compare.set(key, item); };
  const confidenceOf = (lineIndex: number) => {
    const text = lineForms[lineIndex]?.ocrConfidence?.trim();
    const parsed = text ? Number(text) : NaN;
    return Number.isFinite(parsed) ? Math.floor(Math.round(parsed * 1e6) / 100) / 100 : undefined;
  };
  const confidenceItem = (lineIndex: number): CompareItem => {
    const percent = confidenceOf(lineIndex);
    return { where: lineLabel(lineIndex), what: ROW_COPY.readingConfidence, billValue: percent === undefined ? '' : `${percent}%`, note: ROW_COPY.confidence(lineIndex + 1, percent) };
  };
  for (const info of flagInfos) {
    if (info.hard) continue;
    const { issue, scope } = info;
    const { lineIndex } = issue;
    const fieldKey = issue.field ? `${scope}:${issue.field}` : undefined;
    if (fieldKey && (covered.has(fieldKey) || needs.has(fieldKey))) continue;
    if (!issue.field && issue.key.endsWith(':confidence')) {
      addCompare(`${scope}:confidence`, lineIndex === undefined ? { where: 'Bill', what: ROW_COPY.readingConfidence, billValue: '' } : confidenceItem(lineIndex));
      continue;
    }
    const value = issue.field ? (lineIndex === undefined ? reviewValues[issue.field] : (lineForms[lineIndex] as unknown as Record<string, string>)[issue.field]) : undefined;
    addCompare(fieldKey ?? `${scope}:#${issue.key}`, { where: lineIndex === undefined ? 'Bill' : lineLabel(lineIndex), what: capitalise(issue.label), billValue: value ?? '' });
  }
  serverConfidence.forEach(lineIndex => addCompare(`${localIds[lineIndex]}:confidence`, confidenceItem(lineIndex)));
  if (headerConfidence) addCompare('header:confidence', { where: 'Bill', what: ROW_COPY.readingConfidence, billValue: '' });
  if (supplierMatch && !fixes.some(fix => SUPPLIER_FIXES.has(fix.id))) {
    place({
      key: SUPPLIER_MATCH_KEY, kind: 'check', where: 'Bill', what: capitalise(supplierMatch.label), billValue: supplierMatch.message, notes: [], choices: [], preselect: null,
      blocking: false, covers: [], target: supplierMatch.target,
    });
  }

  if (input.staleLineIssues) {
    place({
      key: STALE_LINE_ISSUES_KEY, kind: 'check', where: 'Bill', what: 'Saved checks', billValue: ROW_COPY.staleLineIssues, notes: [], choices: [], preselect: null,
      blocking: false, covers: [],
    });
  }

  if (assessed) {
    const newProducts: number[] = [];
    for (const row of input.catalogue as readonly CatalogueRow[]) {
      const localId = localIds[row.lineIndex];
      const key = `${localId}:catalogue`;
      if (!catalogueNeeds.has(key) || covered.has(key)) continue;
      const { resolution } = row;
      if (resolution.state === 'missing') {
        if (input.matchedLines.has(row.lineIndex)) catalogueStatusRow ??= statusRow('pending');
        else newProducts.push(row.lineIndex);
      } else if (resolution.state === 'incomplete') {
        place({
          key, kind: 'catalogue', where: lineLabel(row.lineIndex), what: 'Saved product details',
          billValue: ROW_COPY.missingCatalogueFields(resolution.missingFields.map(field => catalogueFieldLabels[field])),
          notes: input.canEditProduct ? [] : [ROW_COPY.needsProductEditor], choices: [], preselect: null, blocking: true, covers: [key], target: CATALOGUE_URL,
          lines: [row.lineIndex], reason: 'incomplete', canAct: input.canEditProduct,
        }, row.lineIndex);
      } else if (resolution.state === 'ambiguous') {
        place({
          key, kind: 'catalogue', where: lineLabel(row.lineIndex), what: 'Saved product', billValue: ROW_COPY.ambiguousProduct,
          notes: [], choices: [], preselect: null, blocking: true, covers: [key], target: CATALOGUE_URL, lines: [row.lineIndex], reason: 'ambiguous', canAct: input.canEditProduct,
        }, row.lineIndex);
      } else {
        catalogueStatusRow ??= statusRow('unchecked');
      }
    }
    if (newProducts.length) {
      place({
        key: 'new-products', kind: 'new-products', where: '', what: 'New products', billValue: ROW_COPY.newProducts(newProducts.length),
        notes: input.canCreateProducts ? [] : [ROW_COPY.needsProductCreator], choices: [], preselect: null, blocking: true,
        covers: newProducts.map(index => `${localIds[index]}:catalogue`), target: CATALOGUE_URL, lines: newProducts, canAct: input.canCreateProducts,
      });
    }
  }
  if (catalogueStatusRow) place(catalogueStatusRow);

  if (compare.size) {
    const items = [...compare.values()];
    place({
      key: 'compare', kind: 'compare', where: '', what: ROW_COPY.compareWhat, billValue: '', notes: [ROW_COPY.unsure(items.length)], choices: [], preselect: null,
      blocking: false, covers: [], items,
    });
  }

  const rows = entries.sort((a, b) => a.section - b.section || a.sub - b.sub || a.line - b.line || a.seq - b.seq).map(entry => entry.row);
  return {
    rows,
    blockingCount: rows.filter(row => row.blocking).length,
    acceptable: rows.filter(isAcceptable).map(row => row.fixKey as string),
  };
}

export function reviewInputError(input: RowInput, value: string): string | null {
  const text = value.trim();
  if (!text) return `Enter the ${input.label.toLowerCase()} as printed on the bill.`;
  if (input.field === 'distributorGstin' && !gstinFormatOk(gstinOf(text))) return 'That is not a GSTIN. It has 15 letters and digits.';
  if (input.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(text)) return `Enter the ${input.label.toLowerCase()} as a date.`;
  return null;
}

export function readOnlyReviewRows(serverIssues: readonly string[], confidences: readonly (number | string | null | undefined)[]): ReviewRow[] {
  const entries: { rank: number; row: ReviewRow }[] = [];
  const seen = new Set<string>();
  const percentOf = (lineIndex: number) => {
    const read = confidences[lineIndex];
    const parsed = typeof read === 'number' ? read : Number(typeof read === 'string' && read.trim() ? read : NaN);
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? Math.floor(Math.round(parsed * 1e6) / 100) / 100 : undefined;
  };
  for (const raw of serverIssues) {
    const issue = purchaseReviewIssue(raw);
    const { lineIndex } = issue;
    const where = lineIndex === undefined ? 'Bill' : `Line ${lineIndex + 1}`;
    const confidence = SERVER_CONFIDENCE.test(raw) || (issue.category === 'manual' && issue.key.endsWith(':confidence'));
    const key = confidence ? `${where}:confidence` : issue.key;
    if (seen.has(key)) continue;
    seen.add(key);
    const base = { notes: [], choices: [], preselect: null, blocking: false, covers: [] } as const;
    const row: ReviewRow = confidence
      ? {
        ...base, key, kind: 'check', where, what: ROW_COPY.readingConfidence, billValue: lineIndex === undefined ? withoutLinePrefix(issue.message) : ROW_COPY.confidence(lineIndex + 1, percentOf(lineIndex)),
      }
      : { ...base, key, kind: 'check', where, what: capitalise(issue.label), billValue: withoutLinePrefix(issue.message) };
    entries.push({ rank: issue.key === SUPPLIER_MATCH_KEY ? 0 : confidence ? 1 : 2, row });
  }
  return entries.map((entry, index) => ({ ...entry, index })).sort((a, b) => a.rank - b.rank || a.index - b.index).map(entry => entry.row);
}
