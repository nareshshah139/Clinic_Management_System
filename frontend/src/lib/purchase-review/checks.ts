import { resolvedServerIssues } from '../purchase-current-issues';
import { gstinFormatOk, gstinOf, gstinValid } from '../gstin';
import { purchaseRateCheckUnsettled, purchaseRateRequired, purchaseReviewIssue, type PurchaseReviewIssue } from '../purchase-invoice-review';
import type { HeaderForm, LineForm } from '../purchase-invoice-types';
import { learnedFormKey, readLearnedCorrections, type LearnedCorrection } from '../purchase-learning';
import type { SavedSupplier, SuggestedFix } from '../purchase-suggested-fixes';
import { stockUnitFor } from '../stock-unit';
import {
  amountDiffMessage, amountDiffs, buildDraftPayload, calculateTotals, comparedPrinted, draftIssues, draftWarnings, lineAmountDiffs, missingStockFields,
  paise, preserveInvoiceTotals, printedNumber, purchaseExpiryInvalid, reportedAmountErrors, reportedHeaderAmounts, reportedLineAmounts,
  type AmountDiff, type DraftIssue, type ReportedAmountKey,
} from './calc';
import {
  EMPTY_PRINTED_LINE, HEADER_CELLS, LINE_CELLS, cellForField, cellForTarget, readCell, reviewReducer, rowVerified,
  type CellRef, type LocalId, type Printed, type PrintedLineKey, type ReviewState, type RowEvidence, type RowId,
} from './model';

/**
 * @cc [owner:nareshshah139,label:validation] checked-field-eligibility
 * Missing flagged fields, malformed GSTIN, incomplete credit terms, invalid expiry and invalid
 * stock quantities or prices MUST remain unconfirmable even after a correction event, as MUST a
 * line GST-rate check until the rate is a positive standard slab or explicitly confirmed as 0%.
 */
export function purchaseCheckInvalid(issue: PurchaseReviewIssue, values: Record<string, string>) {
  const value = issue.field ? values[issue.field]?.trim() : undefined;
  return !!issue.requiresUpload || purchaseRateCheckUnsettled(issue, values) || (!!issue.field && issue.field !== 'manufacturer' && !value)
    || (issue.field === 'expiryMonth' && purchaseExpiryInvalid(values.expiryMonth, values.expiryYear))
    || (issue.field === 'packUnitType' && !stockUnitFor(value))
    || (issue.field === 'distributorGstin' && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(value || ''))
    || (issue.field === 'billType' && values.billType === 'CREDIT' && !values.dueDate)
    || (!!issue.field && ['quantityPurchased', 'freeQuantity', 'purchaseRate', 'mrp', 'netPayable'].includes(issue.field) && (!Number.isFinite(Number(value)) || Number(value) < 0))
    || (!!issue.field && ['quantityPurchased', 'freeQuantity'].includes(issue.field) && !Number.isInteger(Number(value)));
}

/** Owner question Q2: whether each row of a typed (manual) bill needs Verify. Flip `verifyTypedRows` to change it. */
export type ReviewPolicy = { verifyTypedRows: boolean };
export const REVIEW_POLICY: ReviewPolicy = { verifyTypedRows: true };

export type ReviewContext = {
  policy?: ReviewPolicy;
  /** Saved suppliers, or null while they are not loaded or not readable. */
  suppliers?: readonly SavedSupplier[] | null;
  fixes?: readonly SuggestedFix[];
  serverIssues?: readonly string[];
};

export type OpenCheck = {
  kind: 'invalid' | 'flag' | 'product' | 'amount' | 'gstin' | 'supplier' | 'server';
  cell: CellRef | null;
  message: string;
  issue?: PurchaseReviewIssue;
};

const REREAD = /^(?:(?:AUTO|OCR):\s*)*(?:uncertain|independent_read_disagrees)[_-]/i;
type FlagKind = 'confirmable' | 'totals' | 'blocking';

function flagKind(flag: string, values: Record<string, string>, lineIndex?: number): FlagKind {
  const issue = purchaseReviewIssue(flag, lineIndex);
  if (!issue.field && issue.category === 'totals' && REREAD.test(flag)) return 'totals';
  const known = issue.field || issue.category === 'manual' || /independent_read_disagrees_row_count/i.test(flag);
  return known && !issue.requiresUpload && !purchaseCheckInvalid(issue, values) ? 'confirmable' : 'blocking';
}

const position = (state: ReviewState, row: LocalId) => state.lines.findIndex(line => line.localId === row);

function flagValues(state: ReviewState, row: RowId): Record<string, string> {
  if (row === 'header') return { ...state.header, netPayable: state.printed.header.netPayable ?? '' } as Record<string, string>;
  return { ...(state.lines.find(line => line.localId === row) as Record<string, string> | undefined) };
}

/** The cell an issue names: its field's cell, or the cell of its row that its target id points at. */
function issueCell(row: RowId, issue: PurchaseReviewIssue): CellRef | null {
  if (issue.field) return cellForField(row, issue.field);
  return issue.rowTarget && issue.target && row !== 'header' ? cellForTarget(row, issue.target) : null;
}

const savedPayload = (state: ReviewState) => preserveInvoiceTotals(buildDraftPayload(state.header, state.lines), state.printed, state.lines);

/**
 * States are immutable, so whole-bill results are computed once per state (and context) and shared by every row and
 * cell that asks; a 50-line bill renders about a thousand cells.
 */
function perState<T>(compute: (state: ReviewState) => T) {
  const cache = new WeakMap<ReviewState, T>();
  return (state: ReviewState) => {
    if (!cache.has(state)) cache.set(state, compute(state));
    return cache.get(state)!;
  };
}
function perStateAndContext<T>(compute: (state: ReviewState, ctx: ReviewContext) => T) {
  const cache = new WeakMap<ReviewState, WeakMap<ReviewContext, T>>();
  return (state: ReviewState, ctx: ReviewContext) => {
    let byContext = cache.get(state);
    if (!byContext) cache.set(state, byContext = new WeakMap());
    if (!byContext.has(ctx)) byContext.set(ctx, compute(state, ctx));
    return byContext.get(ctx)!;
  };
}
const billIssues = perState(state => draftIssues(state.header, state.lines));
const billMissingStock = perState(state => missingStockFields(state.header, state.lines));
const billLineDiffs = perState(state => lineAmountDiffs(state.lines, state.printed));

const LINE_ISSUE = /^(\s*(?:(?:AUTO|OCR):\s*)*)Line (\d+):/i;

/** A saved line issue renumbered to where its line is now, or null when that line was removed. */
function renumbered(state: ReviewState, raw: string): string | null {
  const line = LINE_ISSUE.exec(raw);
  if (!line) return raw;
  const id = state.savedLines[Number(line[2]) - 1];
  const at = id === undefined ? -1 : position(state, id);
  return at < 0 ? null : raw.replace(LINE_ISSUE, `$1Line ${at + 1}:`);
}

const currentServerIssues = perStateAndContext((state, ctx) => {
  const issues = (ctx.serverIssues ?? []).flatMap(raw => renumbered(state, raw) ?? []);
  if (!issues.length) return [];
  const resolved = resolvedServerIssues(issues, savedPayload(state));
  return issues.filter(raw => !resolved.has(raw)).map(raw => purchaseReviewIssue(raw));
});

const issueOn = (issue: DraftIssue, row: RowId, index: number) => row === 'header' ? issue.scope === 'header' : issue.scope === index;

function savedSupplier(header: HeaderForm, suppliers: readonly SavedSupplier[]) {
  const gstin = gstinOf(header.distributorGstin);
  const name = header.distributorName.trim().toUpperCase();
  return suppliers.some(supplier => gstin ? gstinOf(supplier.gstNumber) === gstin : supplier.name.trim().toUpperCase() === name);
}

const PRODUCT_CHECK: Record<string, string> = {
  missing: 'Not in inventory', ambiguous: 'More than one saved product could be this one',
  incomplete: 'The saved product is missing details', unchecked: 'The product has not been checked against inventory yet',
};

const NO_CONTEXT: ReviewContext = {};
const rowChecks = perStateAndContext(() => new Map<RowId, OpenCheck[]>());

/**
 * @cc [owner:nareshshah139,label:product] review-row-open-checks
 * Verify MUST be blocked while the row has an invalid value, an upload, catalogue, historical or unknown check, a
 * product that is not exact-ready, a printed line amount more than Rs 1 from its calculated amount, a GSTIN that fails
 * its check digit, or a current saved server issue. The header MUST also be blocked by a supplier that is not saved,
 * but only when the context carries the loaded supplier list, which it does only for a user who can save suppliers.
 * A saved line issue MUST follow its line through adds and removes and MUST be dropped with a removed line. Each check
 * MUST name its cause and its cell.
 */
export function openChecks(state: ReviewState, row: RowId, ctx: ReviewContext = NO_CONTEXT): OpenCheck[] {
  const cached = rowChecks(state, ctx);
  if (!cached.has(row)) cached.set(row, computeOpenChecks(state, row, ctx));
  return cached.get(row)!;
}

function computeOpenChecks(state: ReviewState, row: RowId, ctx: ReviewContext): OpenCheck[] {
  const index = row === 'header' ? -1 : position(state, row);
  if (row !== 'header' && index < 0) return [];
  const checks: OpenCheck[] = [];
  const add = (check: OpenCheck) => {
    if (!checks.some(entry => entry.message === check.message)) checks.push(check);
  };
  const cellOf = (field?: string) => field ? cellForField(row, field) : null;

  for (const issue of billIssues(state)) if (issueOn(issue, row, index)) add({ kind: 'invalid', cell: cellOf(issue.field), message: issue.message });
  const values = flagValues(state, row);
  const flags = row === 'header' ? state.flags.header : state.flags.lines[row] ?? [];
  const flagged = new Set<string>();
  for (const flag of flags) {
    const issue = purchaseReviewIssue(flag, row === 'header' ? undefined : index);
    if (issue.field) flagged.add(issue.field);
    if (flagKind(flag, values, row === 'header' ? undefined : index) === 'blocking') add({ kind: 'flag', cell: issueCell(row, issue), message: issue.message, issue });
  }
  for (const issue of billMissingStock(state)) {
    if (issueOn(issue, row, index) && !flagged.has(issue.field ?? '')) add({ kind: 'invalid', cell: cellOf(issue.field), message: issue.message });
  }

  if (row === 'header') {
    const gstin = gstinOf(state.header.distributorGstin);
    if (gstinFormatOk(gstin) && !gstinValid(gstin)) add({ kind: 'gstin', cell: { row, field: 'distributorGstin' }, message: `GSTIN ${gstin} fails its check digit` });
    if (ctx.suppliers && state.header.distributorName.trim() && !savedSupplier(state.header, ctx.suppliers)) {
      add({ kind: 'supplier', cell: { row, field: 'distributorName' }, message: 'The supplier is not saved yet' });
    }
  } else {
    const resolution = state.products[row];
    if (resolution?.state !== 'ready') add({ kind: 'product', cell: { row, field: 'productName' }, message: PRODUCT_CHECK[resolution?.state ?? 'unchecked'] });
    const printed = state.printed.lines[row] ?? EMPTY_PRINTED_LINE;
    for (const key of Object.keys(reportedLineAmounts) as PrintedLineKey[]) {
      const value = printed[key];
      if (value !== null && (printedNumber(value) === undefined || Number(value) < 0)) {
        add({ kind: 'invalid', cell: { row, field: key }, message: `Line ${index + 1} reported ${reportedLineAmounts[key]}: enter a non-negative amount from the invoice.` });
      }
    }
    for (const diff of billLineDiffs(state)) {
      if (diff.localId === row) add({ kind: 'amount', cell: { row, field: diff.key }, message: `Printed ${reportedLineAmounts[diff.key]} ${diff.printed.toFixed(2)} differs from the calculated ${diff.calculated.toFixed(2)}` });
    }
  }

  for (const issue of currentServerIssues(state, ctx)) {
    const onRow = row === 'header' ? issue.lineIndex === undefined : issue.lineIndex === index;
    if (!onRow || (issue.field && !purchaseCheckInvalid(issue, values))) continue;
    add({ kind: 'server', cell: issueCell(row, issue), message: issue.message, issue });
  }
  return checks;
}

export function requiresVerification(state: Pick<ReviewState, 'header'>, policy: ReviewPolicy = REVIEW_POLICY) {
  return state.header.source !== 'MANUAL' || policy.verifyTypedRows;
}

/** `entered`: a typed row the policy lets through without Verify. */
export type RowStatus = 'verified' | 'entered' | 'open';

/**
 * @cc [owner:nareshshah139,label:product] review-row-status
 * A row MUST count as verified only when the reviewer verified it at its current values and it has no open check. A row
 * with an open check MUST stay open whatever its evidence says. Rows of scanned or imported bills MUST need Verify; rows
 * of a typed bill MUST need it exactly when the review policy says so.
 */
export function rowStatus(state: ReviewState, row: RowId, ctx: ReviewContext = NO_CONTEXT): RowStatus {
  if (openChecks(state, row, ctx).length) return 'open';
  if (rowVerified(state, row)) return 'verified';
  return requiresVerification(state, ctx.policy) ? 'open' : 'entered';
}

/**
 * @cc [owner:nareshshah139,label:product] review-zero-gst-offer
 * A line MUST offer the explicit 0% GST confirmation only while a missing or non-standard GST rate flag was read on it
 * and its rates read 0, or while the confirmation is given, so it can be taken back. The header never offers it.
 */
export function zeroGstOffered(state: ReviewState, row: RowId) {
  const index = row === 'header' ? -1 : position(state, row);
  const line = state.lines[index];
  if (!line || !(state.flags.lines[row] ?? []).some(flag => purchaseRateRequired(purchaseReviewIssue(flag, index)))) return false;
  return line.gstZeroConfirmed === 'yes' || [line.cgstPercent, line.sgstPercent, line.igstPercent].every(rate => Number(rate || 0) === 0);
}

export const canVerify = (state: ReviewState, row: RowId, ctx: ReviewContext = NO_CONTEXT) => !!state.evidence[row] && !openChecks(state, row, ctx).length;

export const reviewRows = (state: Pick<ReviewState, 'lines'>): RowId[] => ['header', ...state.lines.map(line => line.localId)];

function rowOf(ref: CellRef): RowId | null {
  return ref.row === 'totals' ? null : ref.row;
}

/** Every cell a fix's choices would change, or the flagged cell it settles. */
export function fixCells(state: ReviewState, fix: SuggestedFix): CellRef[] {
  const cells: CellRef[] = [];
  const add = (cell: CellRef | null) => {
    if (cell && !cells.some(entry => entry.row === cell.row && entry.field === cell.field)) cells.push(cell);
  };
  for (const { patch } of fix.choices) {
    if (!patch) continue;
    switch (patch.target) {
      case 'header': Object.keys(patch.values).forEach(key => add(cellForField('header', key))); break;
      case 'line': Object.keys(patch.values).forEach(key => add(cellForField(patch.localId, key))); break;
      case 'lines':
        for (const [id, values] of Object.entries(patch.values)) Object.keys(values).forEach(key => add(cellForField(id, key)));
        for (const [id, keys] of Object.entries(patch.reported?.lines ?? {})) Object.keys(keys).forEach(key => add(cellForField(id, key)));
        break;
      case 'amounts': Object.keys(patch.values).forEach(key => add({ row: 'totals', field: key as ReportedAmountKey })); break;
      case 'product': { const id = state.lines[patch.lineIndex]?.localId; if (id) add({ row: id, field: 'productName' }); break; }
      case 'new-supplier': add({ row: 'header', field: 'distributorName' }); break;
      case 'undo-learning': add(cellForField(patch.scope, learnedFormKey(patch.correction.field))); break;
    }
  }
  if (fix.check) add(cellForField(fix.check.scope, fix.check.field));
  for (const key of fix.covers ?? []) {
    const split = key.lastIndexOf(':');
    add(cellForField(key.slice(0, split), key.slice(split + 1)));
  }
  return cells;
}

export function isBillWide(state: ReviewState, fix: SuggestedFix) {
  return new Set(fixCells(state, fix).map(rowOf).filter(row => row !== null && row !== 'header')).size > 1;
}

/** Choices that would change something. A choice equal to what the cells already show is not offered. */
export function offeredChoices(state: ReviewState, fix: SuggestedFix): number[] {
  return fix.choices.flatMap((choice, index) => {
    if (!choice.patch) return [];
    if (choice.patch.target === 'product' || choice.patch.target === 'new-supplier') return [index];
    const after = reviewReducer(state, { type: 'applyChoice', fix, choice: index });
    return fixCells(state, fix).some(cell => readCell(after, cell) !== readCell(state, cell)) ? [index] : [];
  });
}

export type CellView = {
  value: string;
  /** The value read or last verified, struck through, when the cell no longer shows it. */
  was?: string;
  hot: boolean;
  why?: string;
  fixes: SuggestedFix[];
  learned?: LearnedCorrection;
};

function learnedFor(state: ReviewState, ref: CellRef): LearnedCorrection | undefined {
  if (ref.row === 'totals') return undefined;
  const corrections = ref.row === 'header' ? state.headerLearned : readLearnedCorrections(state.lines.find(line => line.localId === ref.row)?.learnedCorrections);
  return corrections.find(correction => correction.tier !== 'SUGGEST' && learnedFormKey(correction.field) === ref.field);
}

const sameCell = (a: CellRef | null, b: CellRef) => !!a && a.row === b.row && a.field === b.field;

/** Fixes that sit in one cell, by cell, with at least one choice that would change something. */
const cellFixes = perStateAndContext((state, ctx) => {
  const byCell = new Map<string, SuggestedFix[]>();
  for (const fix of ctx.fixes ?? []) {
    if (isBillWide(state, fix) || !offeredChoices(state, fix).length) continue;
    for (const cell of fixCells(state, fix)) {
      const key = `${cell.row}:${cell.field}`;
      byCell.set(key, [...(byCell.get(key) ?? []), fix]);
    }
  }
  return byCell;
});

/** Checks on the bill's own cells, which belong to no row: an adjustment that is not an amount, an invalid printed total. */
const totalsCellChecks = perState(state => {
  const checks: { field: string; message: string }[] = billIssues(state).flatMap(issue => issue.scope === 'bill' && issue.field ? [{ field: issue.field, message: issue.message }] : []);
  for (const [key, label] of Object.entries(reportedHeaderAmounts)) {
    const value = state.printed.header[key as ReportedAmountKey];
    if (value !== null && (printedNumber(value) === undefined || Number(value) < 0)) checks.push({ field: key, message: `Reported ${label}: enter a non-negative amount from the invoice.` });
  }
  return checks;
});

export function cellView(state: ReviewState, ref: CellRef, ctx: ReviewContext = NO_CONTEXT): CellView {
  const value = readCell(state, ref);
  const row = rowOf(ref);
  const checks = row ? openChecks(state, row, ctx).filter(check => sameCell(check.cell, ref))
    : totalsCellChecks(state).filter(check => check.field === ref.field);
  const fixes = cellFixes(state, ctx).get(`${ref.row}:${ref.field}`) ?? [];
  const learned = learnedFor(state, ref);
  const base = row ? state.evidence[row]?.base[ref.field] : undefined;
  const was = learned && value === learned.to ? learned.from : base !== undefined && base !== value ? base : undefined;
  const flagged = row && !rowVerified(state, row)
    ? (row === 'header' ? state.flags.header : state.flags.lines[row] ?? [])
      .map(flag => purchaseReviewIssue(flag, row === 'header' ? undefined : position(state, row)))
      .filter(issue => sameCell(issueCell(row, issue), ref))
    : [];
  const why = checks[0]?.message ?? flagged[0]?.message;
  return { value, was, hot: !!(checks.length || flagged.length || fixes.length), why, fixes, learned };
}

export type TotalsComparison = {
  key: ReportedAmountKey;
  place: 'row' | 'detail';
  calculated: number;
  printed: number | null;
  difference: number | null;
  state: 'unknown' | 'match' | 'within' | 'differs';
};
export type TotalsView = {
  comparisons: TotalsComparison[];
  lineDiffs: Extract<AmountDiff, { scope: 'line' }>[];
  /** Problems with the bill as a whole: invalid printed totals or adjustments, rounding over Rs 1, no lines. */
  issues: string[];
  /** Whether the bill prints at least one total to compare. */
  printed: boolean;
  agree: boolean;
};

const TOTALS_ROW: readonly ReportedAmountKey[] = ['grossAmount', 'taxableAmount', 'totalGst', 'netPayable'];

/**
 * @cc [owner:nareshshah139,label:calculation] invoice-total-tolerance
 * Differences up to and including Rs 1 MUST show their amount as informational, not as an error and not as
 * verification. Larger differences MUST request correction. A missing printed total MUST stay unknown. Totals MUST show
 * as agreeing only when every printed total (gross, taxable, GST and net, and any printed CGST, SGST or IGST) agrees
 * within that tolerance, no line's printed amount differs from its calculated amount by more than Rs 1, and the bill
 * prints at least one total to compare; a bill that prints none MUST read as having no printed totals to compare, not
 * as agreeing. That MUST hold from the first open of a fresh scan, where a calculated total the scan filled in and named
 * as not printed MUST NOT count as printed, and still after the bill is saved and reopened, where a calculated total the
 * save stored where the bill printed none MUST NOT count as printed. A GST total the scan read from printed CGST, SGST or
 * IGST counts as printed; a CGST, SGST and IGST all read as 0 beside a positive GST total MUST NOT. Amounts MUST be
 * compared in whole paise. Each differing line MUST be listed with both amounts. Totals MUST be computed and MUST NOT be
 * verified by a click.
 */
export function totalsView(state: ReviewState): TotalsView {
  const totals = calculateTotals(state.header, state.lines);
  const compared = comparedPrinted(state.printed.header);
  const comparisons = (Object.keys(reportedHeaderAmounts) as ReportedAmountKey[]).map((key): TotalsComparison => {
    const printed = printedNumber(compared[key]) ?? null;
    const difference = printed === null ? null : (paise(totals[key]) - paise(printed)) / 100;
    const comparison = difference === null ? 'unknown' : difference === 0 ? 'match' : Math.abs(difference) <= 1 ? 'within' : 'differs';
    return { key, place: TOTALS_ROW.includes(key) ? 'row' : 'detail', calculated: totals[key], printed, difference, state: comparison };
  });
  const lineDiffs = lineAmountDiffs(state.lines, state.printed);
  const headerPrintedErrors = reportedAmountErrors({ header: state.printed.header, lines: {} }, []);
  const issues = [...draftIssues(state.header, state.lines).filter(issue => issue.scope === 'bill').map(issue => issue.message), ...headerPrintedErrors];
  const printed = comparisons.some(entry => entry.state !== 'unknown');
  return { comparisons, lineDiffs, issues, printed, agree: printed && !comparisons.some(entry => entry.state === 'differs') && !lineDiffs.length };
}

export type NextStep =
  | { kind: 'next-row'; row: RowId; cell: CellRef; left: number; label: string }
  | { kind: 'check-totals'; label: string }
  | { kind: 'final' };

/**
 * @cc [owner:nareshshah139,label:product] purchase-next-step-order
 * The step MUST be the first that applies: the next row needing verification, then the first totals difference, then
 * the final action under its own label. The label MUST name the count of rows left. A server issue counts only while it
 * is current: one the values to be saved already satisfy MUST NOT block. Walking past a row MUST never leave the final
 * action out of reach once every row is verified and totals agree.
 */
export function nextStep(state: ReviewState, ctx: ReviewContext = NO_CONTEXT, after?: RowId): NextStep {
  const rows = reviewRows(state);
  const open = rows.filter(row => rowStatus(state, row, ctx) === 'open');
  if (open.length) {
    const start = after === undefined ? -1 : rows.indexOf(after);
    const row = open.find(entry => rows.indexOf(entry) > start) ?? open[0];
    const first = openChecks(state, row, ctx).find(check => check.cell && check.cell.row !== 'totals')?.cell;
    const cell = first ?? (row === 'header' ? { row, field: HEADER_CELLS[0].field } : { row, field: LINE_CELLS[0].field });
    return { kind: 'next-row', row, cell, left: open.length, label: `Next to verify · ${open.length} left` };
  }
  const totals = totalsView(state);
  if (!totals.agree || totals.issues.length) return { kind: 'check-totals', label: 'Check totals' };
  return { kind: 'final' };
}

function reviewedFlags(state: ReviewState, ctx: ReviewContext, settleEntered: boolean) {
  const agree = totalsView(state).agree;
  const settle = (row: RowId, flags: readonly string[]) => {
    const status = rowStatus(state, row, ctx);
    const settled = status === 'verified' || (settleEntered && status === 'entered');
    const values = flagValues(state, row);
    const index = row === 'header' ? undefined : position(state, row);
    return flags.filter(flag => {
      const kind = flagKind(flag, values, index);
      return kind === 'blocking' || (kind === 'confirmable' && !settled) || (kind === 'totals' && !(agree && settled));
    });
  };
  return {
    header: settle('header', state.flags.header),
    lines: Object.fromEntries(state.lines.map(line => [line.localId, settle(line.localId, state.flags.lines[line.localId] ?? [])])) as Record<LocalId, string[]>,
  };
}

/**
 * @cc [owner:nareshshah139,label:state] changed-checks-remain-pending
 * Flags of a row not verified at its current values MUST stay pending for counts, cell colours, approval guards and
 * saved drafts. Existing server flags MUST stay pending until their row is verified. Verifying MUST NOT erase the flags
 * as read.
 */
export function pendingFlags(state: ReviewState, ctx: ReviewContext = NO_CONTEXT) {
  return reviewedFlags(state, ctx, false);
}

export type ReviewedDraft = {
  header: HeaderForm;
  lines: LineForm[];
  headerFlags: string[];
  printed: Printed;
  evidence: Record<RowId, RowEvidence>;
};

export const NO_PRINTED_TOTALS = 'Enter at least the net payable printed on the bill, so the totals can be compared.';
const REMAINING_CHECKS = 'Resolve the remaining upload or invoice checks before confirming. Unknown checks require correction and another scan, or complete manual entry from the original.';

/**
 * @cc [owner:nareshshah139,label:state] current-reviewed-submission
 * Final confirmation MUST capture current values, every row's verification, and printed amounts together. Invalid
 * values, unknown checks, rows not verified at their current values, unreconciled amounts and a bill with no printed
 * total to compare MUST yield no submission.
 */
export function submission(state: ReviewState, ctx: ReviewContext = NO_CONTEXT): { draft: ReviewedDraft; errors: [] } | { draft: null; errors: string[] } {
  const errors = [
    ...draftIssues(state.header, state.lines).map(issue => issue.message),
    ...reportedAmountErrors(state.printed, state.lines),
    ...draftWarnings(state.lines),
    ...missingStockFields(state.header, state.lines).map(issue => issue.message),
    ...amountDiffs(state.header, state.lines, state.printed).map(amountDiffMessage),
    ...(totalsView(state).printed ? [] : [NO_PRINTED_TOTALS]),
  ];
  const left = reviewRows(state).filter(row => rowStatus(state, row, ctx) === 'open').length;
  if (left) errors.push(`${left} ${left === 1 ? 'row' : 'rows'} to verify`);
  const flags = reviewedFlags(state, ctx, true);
  if (!left && (flags.header.length || Object.values(flags.lines).some(entry => entry.length))) errors.push(REMAINING_CHECKS);
  if (errors.length) return { draft: null, errors };
  return {
    draft: {
      header: { ...state.header },
      lines: state.lines.map(line => ({ ...line, ocrFlags: (flags.lines[line.localId] ?? []).join(', ') })),
      headerFlags: flags.header,
      printed: state.printed,
      evidence: state.evidence,
    },
    errors: [],
  };
}
