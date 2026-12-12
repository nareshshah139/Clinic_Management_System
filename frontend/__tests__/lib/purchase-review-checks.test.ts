import {
  NO_PRINTED_TOTALS, REVIEW_POLICY, canVerify, cellView, isBillWide, nextStep, offeredChoices, openChecks, pendingFlags, rowStatus, submission, totalsView, type ReviewContext,
} from '@/lib/purchase-review/checks';
import { buildDraftPayload, lineAmountDiffs, missingStockFields, validateDraft } from '@/lib/purchase-review/calc';
import type { ReviewState } from '@/lib/purchase-review/model';
import type { SuggestedFix } from '@/lib/purchase-suggested-fixes';
import { FAILS_CHECK, GSTIN, act, header, line, loaded, verify } from './purchase-review.fixture';

const allVerified = (state: ReviewState) => act(state, verify('header'), ...state.lines.map(entry => verify(entry.localId)));
const kinds = (state: ReviewState, row: string, ctx?: ReviewContext) => openChecks(state, row, ctx).map(check => [check.kind, check.cell && `${check.cell.row}.${check.cell.field}`]);
const typed = { verifyTypedRows: false };
const asTyped = (state: ReviewState) => ({ ...state, header: { ...state.header, source: 'MANUAL' as const } });

describe('review checks: messages in words', () => {
  it('names a field the server requires in words, never by its key', () => {
    const state = loaded();
    const issues = missingStockFields({ ...state.header, billType: 'CREDIT', dueDate: '', distributorDlNo: '' }, [{ ...state.lines[0], batchNumber: '', packSize: '' }]);
    expect(issues.map(issue => issue.message)).toEqual(['Supplier drug license is missing.', 'Due date is missing.', 'Line 1: Pack size is missing.', 'Line 1: Batch is missing.']);
  });

  it('names a typed amount that is not a number in words', () => {
    const state = loaded();
    expect(validateDraft(state.header, [{ ...state.lines[0], schemeAmount: 'x' }])).toContain('Line 1: scheme amount must be a finite number');
  });
});

describe('review checks: what blocks Verify', () => {
  it('blocks nothing on a clean bill, so every row can be verified', () => {
    const state = loaded();
    expect(['header', 'a', 'b'].map(row => openChecks(state, row))).toEqual([[], [], []]);
    expect(canVerify(state, 'a')).toBe(true);
  });

  it('names an invalid value and its cell', () => {
    const state = act(loaded(), { type: 'edit', ref: { row: 'a', field: 'freeQuantity' }, value: '1.5' });
    expect(kinds(state, 'a')).toEqual([['invalid', 'a.freeQuantity']]);
    expect(canVerify(state, 'a')).toBe(false);
    expect(kinds(act(loaded(), { type: 'edit', ref: { row: 'a', field: 'expiry' }, value: '13/2028' }), 'a')).toEqual([['invalid', 'a.expiry']]);
  });

  it('blocks on an upload or unknown flag but lets Verify settle a known, valid field flag', () => {
    const state = loaded({ lines: [line('a', { ocrFlags: 'uncertain_batchNumber, page_missing_upload_required' })], reported: null });
    const checks = openChecks(state, 'a');
    expect(checks.map(check => check.kind)).toEqual(['flag']);
    expect(checks[0].issue).toBeDefined();
    expect(openChecks(loaded({ lines: [line('a', { ocrFlags: 'uncertain_batchNumber' })], reported: null }), 'a')).toEqual([]);
  });

  it('blocks on a flagged field that is empty, and points at its cell', () => {
    const state = loaded({ lines: [line('a', { ocrFlags: 'missing_packUnitType', packUnitType: '' })], reported: null });
    expect(kinds(state, 'a')).toEqual([['flag', 'a.packUnitType']]);
  });

  it('blocks a line whose product is not exact-ready', () => {
    expect(kinds(act(loaded(), { type: 'productResolved', id: 'a', resolution: { state: 'missing' } }), 'a')).toEqual([['product', 'a.productName']]);
  });

  it('blocks a printed line amount more than Rs 1 from its calculated amount, and not one within Rs 1', () => {
    expect(kinds(act(loaded(), { type: 'edit', ref: { row: 'a', field: 'lineTotal' }, value: '1121' }), 'a')).toEqual([]);
    const off = act(loaded(), { type: 'edit', ref: { row: 'a', field: 'lineTotal' }, value: '1122' });
    expect(kinds(off, 'a')).toEqual([['amount', 'a.lineTotal']]);
    expect(openChecks(off, 'a')[0].message).toBe('Printed Line total 1122.00 differs from the calculated 1120.00');
  });

  it('blocks the header on a GSTIN that fails its check digit, and on a supplier not saved yet', () => {
    expect(kinds(loaded({ header: header({ distributorGstin: FAILS_CHECK }) }), 'header')).toEqual([['gstin', 'header.distributorGstin']]);
    const suppliers = [{ id: 's1', name: 'Other Traders', gstNumber: '36ZZZZZ9999Z1Z1' }];
    expect(kinds(loaded(), 'header', { suppliers })).toEqual([['supplier', 'header.distributorName']]);
    expect(kinds(loaded(), 'header', { suppliers: [...suppliers, { id: 's2', name: 'Synthetic Traders Pvt Ltd', gstNumber: GSTIN }] })).toEqual([]);
    expect(kinds(loaded(), 'header', { suppliers: null })).toEqual([]);
  });

  it('ignores a saved server issue the current values already satisfy', () => {
    const stale = { serverIssues: ['Line 1: packUnitType must be a stock unit: Strip, Bottle, Tube'] };
    expect(kinds(loaded(), 'a', stale)).toEqual([]);
    expect(kinds(act(loaded(), { type: 'edit', ref: { row: 'a', field: 'packUnitType' }, value: 'Jar' }), 'a', stale)).toContainEqual(['server', 'a.packUnitType']);
  });
});

describe('review checks: row status and the typed-bill policy', () => {
  it('keeps a row with an open check red even when its evidence says verified', () => {
    const state = act(loaded(), verify('a'), { type: 'productResolved', id: 'a', resolution: { state: 'ambiguous' } });
    expect(rowStatus(state, 'a')).toBe('open');
  });

  it('needs Verify on every row of a scanned bill under either policy', () => {
    for (const policy of [REVIEW_POLICY, typed]) expect(rowStatus(loaded(), 'a', { policy })).toBe('open');
  });

  it('needs Verify on every row of a typed bill by default, and on none when the policy says so', () => {
    expect(REVIEW_POLICY.verifyTypedRows).toBe(true);
    expect(rowStatus(asTyped(loaded()), 'a')).toBe('open');
    expect(rowStatus(asTyped(loaded()), 'a', { policy: typed })).toBe('entered');
    const broken = act(asTyped(loaded()), { type: 'edit', ref: { row: 'a', field: 'purchaseRate' }, value: '-1' });
    expect(rowStatus(broken, 'a', { policy: typed })).toBe('open');
  });
});

describe('review checks: totals', () => {
  it('agrees when every printed total and line amount is within Rs 1, and shows the difference as information', () => {
    const view = totalsView(act(loaded(), { type: 'edit', ref: { row: 'totals', field: 'netPayable' }, value: '2240.6' }));
    expect(view.agree).toBe(true);
    expect(view.comparisons.find(entry => entry.key === 'netPayable')).toMatchObject({ state: 'within', difference: -0.6, place: 'row' });
  });

  it('leaves a total the bill does not print unknown, never a difference', () => {
    const view = totalsView(act(loaded(), { type: 'edit', ref: { row: 'totals', field: 'grossAmount' }, value: '' }));
    expect(view.comparisons.find(entry => entry.key === 'grossAmount')).toMatchObject({ state: 'unknown', printed: null, difference: null });
    expect(view.agree).toBe(true);
  });

  it('disagrees on a total more than Rs 1 off, or on any line more than Rs 1 off, and lists that line with both amounts', () => {
    expect(totalsView(act(loaded(), { type: 'edit', ref: { row: 'totals', field: 'netPayable' }, value: '2250' })).agree).toBe(false);
    const view = totalsView(act(loaded(), { type: 'edit', ref: { row: 'b', field: 'taxableAmount' }, value: '990' }));
    expect(view.agree).toBe(false);
    expect(view.lineDiffs).toEqual([{ scope: 'line', localId: 'b', position: 1, key: 'taxableAmount', printed: 990, calculated: 1000 }]);
    expect(view.comparisons.every(entry => ['match', 'unknown'].includes(entry.state))).toBe(true);
  });

  it('makes totals agree after a bill-wide GST pick without verifying any row', () => {
    const untaxed = loaded({
      lines: [line('a', { cgstPercent: '0', sgstPercent: '0' }), line('b', { cgstPercent: '0', sgstPercent: '0' })],
      reported: { taxableAmount: 2000, totalGst: 360, netPayable: 2360, items: [{ lineTotal: 1180 }, { lineTotal: 1180 }] },
    });
    expect(totalsView(untaxed).agree).toBe(false);
    const fix: SuggestedFix = { id: 'lines:gst-rate', where: 'Lines 1–2', what: 'GST rate', notes: [], choices: [{ source: 'same state', text: 'CGST 9% + SGST 9%', patch: { target: 'lines', values: { a: { cgstPercent: '9', sgstPercent: '9' }, b: { cgstPercent: '9', sgstPercent: '9' } } } }] };
    const picked = act(untaxed, { type: 'pickBillWide', fix, choice: 0 });
    expect(totalsView(picked).agree).toBe(true);
    expect(['header', 'a', 'b'].map(row => rowStatus(picked, row))).toEqual(['open', 'open', 'open']);
  });

  it('uses the same line comparison the final gate uses', () => {
    const state = act(loaded(), { type: 'edit', ref: { row: 'a', field: 'gstAmount' }, value: '100' });
    expect(totalsView(state).lineDiffs).toEqual(lineAmountDiffs(state.lines, state.printed));
    expect(submission(allVerified(state)).errors).toContain('Line 1 printed GST differs from the calculated amount. Correct the printed value or line entries against the original.');
  });
});

describe('review checks: the next step', () => {
  it('walks red rows in order, naming how many are left, then totals, then the final action', () => {
    const state = loaded();
    expect(nextStep(state)).toMatchObject({ kind: 'next-row', row: 'header', left: 3, label: 'Next to verify · 3 left', cell: { row: 'header', field: 'distributorName' } });
    expect(nextStep(state, {}, 'header')).toMatchObject({ row: 'a' });
    expect(nextStep(state, {}, 'b')).toMatchObject({ row: 'header' });
    const off = act(allVerified(loaded()), { type: 'edit', ref: { row: 'totals', field: 'netPayable' }, value: '2300' });
    expect(nextStep(off)).toEqual({ kind: 'check-totals', label: 'Check totals' });
    expect(nextStep(allVerified(loaded()))).toEqual({ kind: 'final' });
  });

  it('lands on the first cell with an open check', () => {
    const state = act(loaded(), { type: 'edit', ref: { row: 'a', field: 'batchNumber' }, value: '' });
    expect(nextStep(state, {}, 'header')).toMatchObject({ row: 'a', cell: { row: 'a', field: 'batchNumber' } });
  });

  it('skips typed rows only when the policy lets them through', () => {
    const state = asTyped(loaded());
    expect(nextStep(state)).toMatchObject({ kind: 'next-row', left: 3 });
    expect(nextStep(state, { policy: typed })).toEqual({ kind: 'final' });
  });
});

describe('review checks: pending flags and submission', () => {
  const flagged = () => loaded({
    headerFlags: ['uncertain_invoiceNumber'],
    lines: [line('a', { ocrFlags: 'uncertain_batchNumber' }), line('b', { serialNumber: '2', ocrFlags: 'uncertain_taxableAmount' })],
  });

  it('keeps every flag pending until its row is verified, and never erases the flags as read', () => {
    const state = flagged();
    expect(pendingFlags(state)).toEqual({ header: ['uncertain_invoiceNumber'], lines: { a: ['uncertain_batchNumber'], b: ['uncertain_taxableAmount'] } });
    const verified = act(state, verify('a'));
    expect(pendingFlags(verified).lines.a).toEqual([]);
    expect(verified.flags.lines.a).toEqual(['uncertain_batchNumber']);
    const edited = act(verified, { type: 'edit', ref: { row: 'a', field: 'batchNumber' }, value: 'TB-q' });
    expect(pendingFlags(edited).lines.a).toEqual(['uncertain_batchNumber']);
  });

  it('settles a totals reread on a verified row only while totals agree', () => {
    const verified = allVerified(flagged());
    expect(pendingFlags(verified).lines.b).toEqual([]);
    expect(pendingFlags(act(verified, { type: 'edit', ref: { row: 'totals', field: 'netPayable' }, value: '2300' })).lines.b).toEqual(['uncertain_taxableAmount']);
  });

  it('yields no submission while a row is not verified at its current values', () => {
    const result = submission(act(flagged(), verify('header'), verify('a')));
    expect(result.draft).toBeNull();
    expect(result.errors).toEqual(['1 row to verify']);
  });

  it('captures current values, every verification and the printed amounts together', () => {
    const state = allVerified(flagged());
    const result = submission(state);
    expect(result.errors).toEqual([]);
    expect(result.draft).toMatchObject({ headerFlags: [], printed: state.printed, evidence: state.evidence });
    expect(result.draft!.lines.map(entry => entry.ocrFlags)).toEqual(['', '']);
  });

  it('lets a typed bill through without Verify only under the relaxed policy, confirming its known flags', () => {
    const state = asTyped(flagged());
    expect(submission(state).errors).toEqual(['3 rows to verify']);
    expect(submission(state, { policy: typed })).toMatchObject({ errors: [], draft: { headerFlags: [] } });
  });

  it('keeps an upload check pending and blocks the submission', () => {
    const state = allVerified(loaded({ lines: [line('a', { ocrFlags: 'page_missing_upload_required' })], reported: null }));
    expect(submission(state).draft).toBeNull();
    expect(pendingFlags(state).lines.a).toEqual(['page_missing_upload_required']);
  });
});

describe('review checks: cells and fixes', () => {
  const batchFix: SuggestedFix = {
    id: 'a:batchNumber', where: 'Line 1', what: 'Batch', notes: [], check: { scope: 'a', field: 'batchNumber' },
    choices: [{ source: 'bill', text: 'TB-a', patch: null }, { source: 'second read', text: 'TB-a2', patch: { target: 'line', localId: 'a', values: { batchNumber: 'TB-a2' } } }],
  };
  const gstFix: SuggestedFix = { id: 'lines:gst-rate', where: 'Lines 1–2', what: 'GST rate', notes: [], choices: [{ source: 'other state', text: 'IGST 12%', patch: { target: 'lines', values: { a: { cgstPercent: '0', sgstPercent: '0', igstPercent: '12' }, b: { cgstPercent: '0', sgstPercent: '0', igstPercent: '12' } } } }] };

  it('marks a flagged cell hot with its reason until the row is verified', () => {
    const state = loaded({ lines: [line('a', { ocrFlags: 'uncertain_batchNumber' })], reported: null });
    expect(cellView(state, { row: 'a', field: 'batchNumber' })).toMatchObject({ hot: true, why: expect.stringContaining('batch') });
    expect(cellView(act(state, verify('a')), { row: 'a', field: 'batchNumber' }).hot).toBe(false);
  });

  it('offers a one-row fix in its cell, and a fix across lines only above the table', () => {
    const ctx = { fixes: [batchFix, gstFix] };
    expect(cellView(loaded(), { row: 'a', field: 'batchNumber' }, ctx).fixes).toEqual([batchFix]);
    expect(cellView(loaded(), { row: 'a', field: 'gst' }, ctx).fixes).toEqual([]);
    expect([isBillWide(loaded(), batchFix), isBillWide(loaded(), gstFix)]).toEqual([false, true]);
  });

  it('stops offering a choice once the cell already shows its value, so typing it removes the suggestion', () => {
    expect(offeredChoices(loaded(), batchFix)).toEqual([1]);
    const typedIn = act(loaded(), { type: 'edit', ref: { row: 'a', field: 'batchNumber' }, value: 'TB-a2' });
    expect(offeredChoices(typedIn, batchFix)).toEqual([]);
    expect(cellView(typedIn, { row: 'a', field: 'batchNumber' }, { fixes: [batchFix] }).fixes).toEqual([]);
  });
});

/** The flag rules the old per-field checklist enforced, now settled by Verify on the row. */
describe('review checks: which flags Verify may settle', () => {
  const lineFlags = (ocrFlags: string, values: Partial<Parameters<typeof line>[1]> = {}) => loaded({ lines: [line('a', { ocrFlags, ...values })], reported: null });
  const headerFlags = (flags: string[], values: Partial<ReturnType<typeof header>> = {}, reported: Record<string, unknown> | null = null) => loaded({ header: header(values), headerFlags: flags, lines: [line('a')], reported });
  const blocked = (state: ReviewState, row: string) => openChecks(state, row).some(check => check.kind === 'flag' || check.kind === 'invalid');
  const settled = (state: ReviewState, row: string) => {
    const pending = pendingFlags(act(state, verify(row)));
    return row === 'header' ? pending.header : pending.lines[row];
  };

  it('settles duplicate uncertainties about one valid field with one Verify', () => {
    const state = lineFlags('missing_packUnitType, uncertain_packUnitType', { packUnitType: 'Tube' });
    expect(blocked(state, 'a')).toBe(false);
    expect(settled(state, 'a')).toEqual([]);
  });

  it.each(['', 'b', 'ML', 'x1'])('keeps a stock unit check open for %p, which is not a stock unit', packUnitType => {
    expect(blocked(lineFlags('missing_packUnitType', { packUnitType }), 'a')).toBe(true);
  });

  it.each(['Bottle', 'STRIPS', 'tube', 'Tablet'])('lets Verify settle a stock unit check for %p', packUnitType => {
    const state = lineFlags('missing_packUnitType', { packUnitType });
    expect(blocked(state, 'a')).toBe(false);
    expect(settled(state, 'a')).toEqual([]);
  });

  it('settles a manufacturer disagreement even when the manufacturer is blank', () => {
    expect(settled(lineFlags('independent_read_disagrees_manufacturer', { manufacturer: '' }), 'a')).toEqual([]);
  });

  it('settles a second-read flag with its value, and brings it back once the batch changes', () => {
    const flags = ['independent_read_disagrees_batchNumber=B12A46', 'uncertain_batchNumber'];
    const state = act(lineFlags(flags.join(', '), { batchNumber: 'B12A45' }), verify('a'));
    expect(pendingFlags(state).lines.a).toEqual([]);
    const edited = act(state, { type: 'edit', ref: { row: 'a', field: 'batchNumber' }, value: 'B12A99' });
    expect(pendingFlags(edited).lines.a).toEqual(flags);
  });

  it.each([
    ['13', '2028'], ['0', '2028'], ['1.5', '2028'], ['', '2028'],
    ['12', ''], ['12', '2019'], ['12', '2101'], ['12', '2028.5'], ['NaN', '2028'],
  ])('keeps an expiry check open for the invalid expiry %s/%s', (expiryMonth, expiryYear) => {
    expect(blocked(lineFlags('uncertain_expiry', { expiryMonth, expiryYear }), 'a')).toBe(true);
  });

  it.each([['1', '2020'], ['12', '2100']])('lets Verify settle the boundary expiry %s/%s', (expiryMonth, expiryYear) => {
    expect(settled(lineFlags('uncertain_expiry', { expiryMonth, expiryYear }), 'a')).toEqual([]);
  });

  it('settles a net payable disagreement only while the printed net is a valid amount', () => {
    const flag = 'independent_read_disagrees_netPayable=1698.5';
    expect(settled(headerFlags([flag], {}, { netPayable: '1698.50' }), 'header')).toEqual([]);
    for (const netPayable of [null, 'abc', '-5']) expect(blocked(headerFlags([flag], {}, { netPayable }), 'header')).toBe(true);
  });

  it('keeps an unreadable GSTIN and credit terms without a due date open', () => {
    const state = headerFlags(['independent_read_disagrees_distributorGstin', 'uncertain_bill_type'], { distributorGstin: 'UNREADABLE', billType: 'CREDIT', dueDate: '' });
    expect(blocked(state, 'header')).toBe(true);
    expect(pendingFlags(act(state, verify('header'))).header).toEqual(['independent_read_disagrees_distributorGstin', 'uncertain_bill_type']);
  });

  it.each(['missing_pages', 'pdf_truncated_to_5_pages', 'not_a_purchase_invoice', 'new_unknown_server_obligation', 'Confirm the product master record'])('never lets Verify settle %p', flag => {
    const state = headerFlags([flag]);
    expect(blocked(state, 'header')).toBe(true);
    expect(pendingFlags(act(state, verify('header'))).header).toEqual([flag]);
  });

  it('settles a learned product flag only once the product name is present', () => {
    expect(settled(lineFlags('learned_product_needs_confirmation', { productName: 'Dolo 650mg Tablet' }), 'a')).toEqual([]);
    expect(blocked(lineFlags('learned_product_needs_confirmation', { productName: '  ' }), 'a')).toBe(true);
  });

  it('settles the learned supplier flag against the supplier it was verified with, and brings it back when the name changes', () => {
    const verified = act(headerFlags(['learned_distributor_needs_confirmation'], { distributorName: 'Apex Pharma' }), verify('header'));
    expect(pendingFlags(verified).header).toEqual([]);
    expect(pendingFlags(act(verified, { type: 'edit', ref: { row: 'header', field: 'distributorName' }, value: 'Apex Pharmaceuticals' })).header).toEqual(['learned_distributor_needs_confirmation']);
  });

  it('settles a GST rate taken from the bill total on Verify, and brings it back when the header changes', () => {
    const flag = 'gst_rate_inferred_from_bill_total';
    const state = headerFlags([flag]);
    expect(blocked(state, 'header')).toBe(false);
    expect(pendingFlags(state).header).toEqual([flag]);
    const verified = act(state, verify('header'));
    expect(pendingFlags(verified).header).toEqual([]);
    expect(pendingFlags(act(verified, { type: 'edit', ref: { row: 'header', field: 'invoiceNumber' }, value: 'INV-2' })).header).toEqual([flag]);
  });
});

describe('review checks: defects found in review', () => {
  const tcs = { row: 'totals', field: 'tcsAmount' } as const;

  it.each([
    ['TCS', tcs],
    ['trade discount', { row: 'totals', field: 'tradeDiscount' }],
    ['rounding', { row: 'totals', field: 'rounding' }],
  ] as const)('makes a %s that is not an amount hot, and blocks the final step, submission and save', (_label, ref) => {
    const state = allVerified(act(loaded(), { type: 'edit', ref, value: 'Rs 10' }));
    const view = cellView(state, ref);
    expect(view.hot).toBe(true);
    expect(view.why).toMatch(/must be an amount, such as 1000\.00/);
    expect(nextStep(state).kind).toBe('check-totals');
    expect(submission(state).errors).toContain(view.why);
    expect(validateDraft(state.header, state.lines)).toContain(view.why);
  });

  it('accepts a grouped amount typed in a money cell as the amount it reads', () => {
    const state = allVerified(act(loaded({ reported: { netPayable: 3240, items: [{ lineTotal: 1120 }, { lineTotal: 1120 }] } }), { type: 'edit', ref: tcs, value: '1,000.00' }));
    expect(cellView(state, tcs).hot).toBe(false);
    expect(submission(state).errors).toEqual([]);
    expect((buildDraftPayload(state.header, state.lines) as { tcsAmount: number }).tcsAmount).toBe(1000);
  });

  it('blocks Verify of a line whose Old MRP is not an amount, on its cell', () => {
    const state = act(loaded(), { type: 'edit', ref: { row: 'a', field: 'oldMrp' }, value: 'old' });
    expect(kinds(state, 'a')).toEqual([['invalid', 'a.oldMrp']]);
    expect(cellView(state, { row: 'a', field: 'oldMrp' }).hot).toBe(true);
  });

  it('does not read totals as agreeing when the bill prints no total, and keeps totals flags pending', () => {
    const flagged = loaded({ headerFlags: ['uncertain_grand_total'], reported: { items: [{ lineTotal: 1120 }, { lineTotal: 1120 }] } });
    const state = allVerified(flagged);
    expect(totalsView(state)).toMatchObject({ printed: false, agree: false });
    expect(nextStep(state).kind).toBe('check-totals');
    expect(pendingFlags(state).header).toEqual(['uncertain_grand_total']);
    expect(submission(state).errors).toContain(NO_PRINTED_TOTALS);
    const net = act(state, { type: 'edit', ref: { row: 'totals', field: 'netPayable' }, value: '2240' });
    expect(totalsView(net)).toMatchObject({ printed: true, agree: true });
    expect(pendingFlags(net).header).toEqual([]);
    expect(nextStep(net).kind).toBe('final');
  });

  it('treats a difference of exactly Rs 1.00 as within tolerance, in paise', () => {
    const lineAt = (lineTotal: string) => loaded({ lines: [line('a', { quantityPurchased: '1', purchaseRate: '15.10', cgstPercent: '0', sgstPercent: '0' })], reported: { netPayable: 15.1, items: [{ lineTotal }] } });
    expect(lineAmountDiffs(lineAt('16.10').lines, lineAt('16.10').printed)).toEqual([]);
    expect(kinds(lineAt('16.10'), 'a')).toEqual([]);
    expect(lineAmountDiffs(lineAt('16.11').lines, lineAt('16.11').printed)).toHaveLength(1);
  });

  it('keeps a saved line issue on its own line after lines are added or removed, and drops it with its line', () => {
    const ctx = { serverIssues: ['Line 2: packUnitType must be a stock unit: Strip, Bottle, Tube'] };
    const server = (state: ReviewState, row: string) => kinds(state, row, ctx).filter(([kind]) => kind === 'server');
    const state = act(loaded(), { type: 'edit', ref: { row: 'b', field: 'packUnitType' }, value: 'Jar' });
    expect(server(state, 'b')).toEqual([['server', 'b.packUnitType']]);
    const c = line('c', { packUnitType: 'Jar' });
    const moved = act(state, { type: 'removeLine', id: 'a' }, { type: 'addLine', line: c });
    expect(server(moved, 'b')).toEqual([['server', 'b.packUnitType']]);
    expect(openChecks(moved, 'b', ctx).find(check => check.kind === 'server')?.message).toMatch(/^Line 1:/);
    expect(server(moved, 'c')).toEqual([]);
    const gone = act(state, { type: 'removeLine', id: 'b' }, { type: 'addLine', line: c });
    expect(server(gone, 'c')).toEqual([]);
    expect(server(act(gone, { type: 'saved', lines: ['a', 'c'] }), 'c')).toEqual([['server', 'c.packUnitType']]);
  });
});
