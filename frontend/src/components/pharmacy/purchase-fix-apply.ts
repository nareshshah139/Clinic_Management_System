import { confirmPurchaseChecks, pendingPurchaseOcrFlags, type PurchaseCheckedFields } from './PurchaseFieldReview';
import { splitFlags } from '@/lib/purchase-invoice-review';
import { headerReviewValues } from '@/lib/purchase-invoice-totals';
import type { HeaderForm, LineField, LineForm } from '@/lib/purchase-invoice-types';
import { flagsAfterUndo, isLearnedFlag, learnedFormKey, undoLearnedCorrection, type LearnedCorrection } from '@/lib/purchase-learning';
import type { FixPlan } from '@/lib/purchase-suggested-fixes';

export type CheckedByScope = Record<string, PurchaseCheckedFields>;

export type FixedForm = {
  header: HeaderForm;
  headerFlags: string;
  headerLearned: LearnedCorrection[];
  lines: LineForm[];
  amounts: Record<string, unknown> | null;
  checked: CheckedByScope;
};

const PRODUCT_KEYS: readonly string[] = ['productName', 'manufacturer', 'packSize', 'packUnitType'];

export function withoutStaleScanUnit<T extends LineForm>(before: LineForm, after: T): T {
  return before.productName === after.productName && before.packSize === after.packSize ? after : { ...after, likelyPackUnitType: undefined };
}

export function withoutLearnedCheck(checked: CheckedByScope, scope: string, field: LearnedCorrection['field']): CheckedByScope {
  const key = learnedFormKey(field);
  const entry = checked[scope]?.[key];
  if (!entry) return checked;
  const flags = entry.flags.filter(raw => !isLearnedFlag(raw, field));
  const rest = { ...checked[scope] };
  if (flags.length) rest[key] = { ...entry, flags };
  else delete rest[key];
  return { ...checked, [scope]: rest };
}

function settle(rawFlags: string, values: Record<string, string>, checked: PurchaseCheckedFields | undefined, lineIndex: number | undefined, changed: readonly string[], confirmed: readonly string[]) {
  let review = { flags: pendingPurchaseOcrFlags(splitFlags(rawFlags) || [], values, checked, lineIndex), checked: checked ?? {} };
  for (const field of new Set([...changed, ...confirmed])) review = confirmPurchaseChecks(review.flags, values, review.checked, lineIndex, field, changed.includes(field));
  return review;
}

function withReportedAmounts(amounts: FixedForm['amounts'], lines: readonly LineForm[], plan: FixPlan) {
  const reportedLines = Object.entries(plan.reportedLines);
  if (!amounts || (!Object.keys(plan.amounts).length && !reportedLines.length)) return amounts;
  const next: Record<string, unknown> = { ...amounts, ...plan.amounts };
  if (reportedLines.length && Array.isArray(amounts.items)) {
    const items = [...amounts.items];
    for (const [localId, values] of reportedLines) {
      const index = lines.findIndex(line => line.localId === localId);
      if (items[index]) items[index] = { ...items[index], ...values };
    }
    next.items = items;
  }
  return next;
}

/**
 * @cc [owner:nareshshah139,label:product] fix-apply-reported-amounts
 * A reported-amount patch MUST change only the named reported amounts, and those of the named lines at their current
 * position, MUST NOT change form values outside its own patch, and MUST NOT save the invoice or add stock.
 */
export function applyFixPlan(form: FixedForm, plan: FixPlan, undos: FixPlan['undos'], matched: (line: LineForm, index: number) => LineForm) {
  let { header, headerFlags, headerLearned, checked } = form;
  let clearMatches = false;

  for (const { correction } of undos.filter(undo => undo.scope === 'header')) {
    header = { ...header, ...correction.restore };
    headerFlags = flagsAfterUndo(headerFlags, correction);
    headerLearned = headerLearned.filter(entry => entry.field !== correction.field);
    checked = withoutLearnedCheck(checked, 'header', correction.field);
  }

  const amounts = withReportedAmounts(form.amounts, form.lines, plan);
  const headerKeys = (Object.keys(plan.header) as (keyof HeaderForm)[]).filter(key => plan.header[key] !== header[key]);
  const nextHeader = { ...header, ...plan.header } as HeaderForm;
  const headerReview = settle(headerFlags, headerReviewValues(nextHeader, amounts), checked.header, undefined,
    [...headerKeys, ...Object.keys(plan.amounts)], plan.confirms.filter(confirm => confirm.scope === 'header').map(confirm => confirm.field));
  checked = { ...checked, header: headerReview.checked };

  const lines = form.lines.map((original, index) => {
    let line = matched(original, index);
    const lineUndos = undos.filter(undo => undo.scope === line.localId);
    for (const { correction } of lineUndos) {
      line = undoLearnedCorrection(line as LineForm & Record<string, unknown>, correction, 'ocrFlags');
      checked = withoutLearnedCheck(checked, line.localId, correction.field);
      clearMatches = true;
    }
    const patch = plan.lines[line.localId];
    const confirms = plan.confirms.filter(confirm => confirm.scope === line.localId).map(confirm => confirm.field);
    if (!patch && !confirms.length && !lineUndos.length) return line;
    const keys = patch ? (Object.keys(patch) as LineField[]).filter(key => patch[key] !== line[key]) : [];
    if (keys.some(key => PRODUCT_KEYS.includes(key))) clearMatches = true;
    const next = withoutStaleScanUnit(line, { ...line, ...patch, ...(keys.some(key => PRODUCT_KEYS.includes(key)) ? { recordPackOnProduct: undefined } : {}) });
    const review = settle(next.ocrFlags, next, checked[next.localId], index, keys, confirms);
    checked = { ...checked, [next.localId]: review.checked };
    return { ...next, ocrFlags: review.flags.join(', ') };
  });

  return { header: nextHeader, headerFlags: headerReview.flags.join(', '), headerLearned, lines, amounts, checked, clearMatches };
}
