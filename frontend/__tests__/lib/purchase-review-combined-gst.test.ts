import { buildDraftPayload, preserveInvoiceTotals } from '@/lib/purchase-review/calc';
import { canVerify, cellView, openChecks, pendingFlags, submission, totalsView, zeroGstOffered } from '@/lib/purchase-review/checks';
import { rowVerified, type ReviewState } from '@/lib/purchase-review/model';
import type { SuggestedFix } from '@/lib/purchase-suggested-fixes';
import { act, line, loaded, verify } from './purchase-review.fixture';

// Synthetic bills shaped like a combined-GST% distributor bill (#355): rows print one GST%, the footer prints one GST
// total and no CGST, SGST or IGST amount, which the scan and the saved invoice store as 0.
const SPLIT = ['totalCgst', 'totalSgst', 'totalIgst'] as const;
const combined = (split: Partial<Record<(typeof SPLIT)[number], number | null | undefined>> = { totalCgst: 0, totalSgst: 0, totalIgst: 0 }, totalGst = 180) => loaded({
  lines: [line('a', { cgstPercent: '9', sgstPercent: '9' })],
  reported: { grossAmount: 1000, taxableAmount: 1000, ...split, totalGst, netPayable: 1000 + totalGst, items: [{ taxableAmount: 1000, gstAmount: 180, lineTotal: 1180 }] },
});
const allVerified = (state: ReviewState) => act(state, verify('header'), ...state.lines.map(entry => verify(entry.localId)));
const compared = (state: ReviewState) => totalsView(state).comparisons.filter(entry => entry.state !== 'unknown').map(entry => entry.key);

describe('a bill that prints only a combined GST total', () => {
  it.each([['0', 0], ['null', null], ['absent', undefined]])('leaves out CGST, SGST and IGST read as %s', (_, value) => {
    const state = combined({ totalCgst: value, totalSgst: value, totalIgst: value });
    expect(compared(state)).toEqual(['grossAmount', 'taxableAmount', 'totalGst', 'netPayable']);
    expect(totalsView(state).agree).toBe(true);
    expect(submission(allVerified(state)).errors).toEqual([]);
  });

  it('saves the unprinted split as 0, so the reopened bill still reads it as unprinted', () => {
    const state = combined();
    const saved = preserveInvoiceTotals(buildDraftPayload(state.header, state.lines), state.printed, state.lines);
    expect(saved).toMatchObject({ totalCgst: 0, totalSgst: 0, totalIgst: 0, totalGst: 180, netPayable: 1180 });
    const reopened = loaded({ lines: [line('a', { cgstPercent: '9', sgstPercent: '9' })], reported: saved });
    expect(compared(reopened)).not.toContain('totalCgst');
    // A later correction of the rows to 12% is compared with the GST total only.
    const corrected = act(reopened, { type: 'edit', ref: { row: 'a', field: 'gst' }, value: '6+6' }, { type: 'edit', ref: { row: 'totals', field: 'totalGst' }, value: '120' },
      { type: 'edit', ref: { row: 'totals', field: 'netPayable' }, value: '1120' }, { type: 'edit', ref: { row: 'a', field: 'gstAmount' }, value: '120' }, { type: 'edit', ref: { row: 'a', field: 'lineTotal' }, value: '1120' });
    expect(totalsView(corrected).agree).toBe(true);
  });

  it.each([
    ['CGST and SGST', { totalCgst: 90, totalSgst: 90, totalIgst: 0 }],
    ['IGST', { totalCgst: 0, totalSgst: 0, totalIgst: 180 }],
  ])('keeps every split amount compared when the bill prints %s', (_, split) => {
    const state = combined(split);
    expect(compared(state)).toEqual(expect.arrayContaining([...SPLIT]));
    expect(preserveInvoiceTotals({ ...buildDraftPayload(state.header, state.lines), totalCgst: 1, totalSgst: 1, totalIgst: 1 }, state.printed, state.lines)).toMatchObject(split);
  });

  it('still blocks a printed CGST and SGST that differ from the calculated amounts', () => {
    const state = combined({ totalCgst: 40, totalSgst: 140, totalIgst: 0 });
    expect(totalsView(state).agree).toBe(false);
    expect(submission(allVerified(state)).errors).toEqual(expect.arrayContaining([
      'Printed CGST differs from the calculated amount. Correct the printed value or line entries against the original.',
      'Printed SGST differs from the calculated amount. Correct the printed value or line entries against the original.',
    ]));
  });

  it('keeps a printed 0 split compared on a bill without GST', () => {
    const state = loaded({ lines: [line('a', { cgstPercent: '0', sgstPercent: '0' })], reported: { grossAmount: 1000, taxableAmount: 1000, totalCgst: 0, totalSgst: 0, totalIgst: 0, totalGst: 0, netPayable: 1000 } });
    expect(compared(state)).toEqual(expect.arrayContaining([...SPLIT]));
  });
});

// A free-only row: taxable 0, so every amount check passes at any rate and only the rate check can hold it.
const freeRow = (flag: string, extra = {}) => line('b', { serialNumber: '2', productName: 'Testcream free pack', quantityPurchased: '0', freeQuantity: '5', cgstPercent: '0', sgstPercent: '0', ocrFlags: flag, ...extra });
const withFreeRow = (flag: string, extra = {}) => loaded({
  lines: [line('a'), freeRow(flag, extra)],
  reported: { grossAmount: 1000, taxableAmount: 1000, totalGst: 120, netPayable: 1120, items: [{ taxableAmount: 1000, gstAmount: 120, lineTotal: 1120 }, { taxableAmount: 0, gstAmount: 0, lineTotal: 0 }] },
});
const gstCheck = (state: ReviewState) => openChecks(state, 'b').filter(check => check.cell?.field === 'gst').map(check => check.message);
const tick = (confirmed = true) => ({ type: 'confirmZeroGst' as const, row: 'b', confirmed });
const editGst = (value: string) => ({ type: 'edit' as const, ref: { row: 'b', field: 'gst' as const }, value });

describe('a row whose GST rate must be set before it can be verified', () => {
  it.each([
    ['gst_rate_not_standard_slab', 'Line 2: The GST rate read from this product is not a standard GST rate, so it was left at 0%.'],
    ['gst_rate_missing', 'Line 2: This product shows a GST amount but no GST rate was read.'],
  ])('holds %s as a check on the GST cell, in words, so Verify stays blocked at 0%', (flag, message) => {
    const state = withFreeRow(flag);
    expect(gstCheck(state)).toEqual([message]);
    expect(canVerify(state, 'b')).toBe(false);
    expect(cellView(state, { row: 'b', field: 'gst' })).toMatchObject({ hot: true, why: message });
    expect(submission(allVerified(state)).errors).toContain('1 row to verify');
  });

  it.each(['gst_rate_not_standard_slab', 'gst_rate_missing'])('settles %s once a standard rate is set and the row is verified', flag => {
    const state = act(withFreeRow(flag), editGst('9+9'));
    expect(gstCheck(state)).toEqual([]);
    const done = allVerified(state);
    expect(pendingFlags(done).lines.b).toEqual([]);
    expect(submission(done).errors).toEqual([]);
  });

  it('does not take a non-standard rate as set', () => {
    expect(gstCheck(act(withFreeRow('gst_rate_not_standard_slab'), editGst('7+7')))).toHaveLength(1);
  });

  it('settles at 0% only after the explicit 0% tick, which any rate edit undoes', () => {
    const state = withFreeRow('gst_rate_not_standard_slab');
    expect(zeroGstOffered(state, 'b')).toBe(true);
    const ticked = act(state, tick());
    expect(gstCheck(ticked)).toEqual([]);
    const edited = act(ticked, editGst('5'));
    expect(edited.lines[1].gstZeroConfirmed).toBe('');
    expect(zeroGstOffered(edited, 'b')).toBe(false);
    const back = act(edited, editGst('0'));
    expect(gstCheck(back)).toHaveLength(1);
    const done = allVerified(act(back, tick()));
    expect(rowVerified(done, 'b')).toBe(true);
    expect(pendingFlags(done).lines.b).toEqual([]);
    expect(submission(done).draft?.lines[1]).toMatchObject({ cgstPercent: '0', sgstPercent: '0', igstPercent: '0', ocrFlags: '' });
  });

  it('turns a verified row red again when the 0% tick is taken back', () => {
    const done = act(withFreeRow('gst_rate_missing'), tick(), verify('b'));
    expect(rowVerified(done, 'b')).toBe(true);
    const undone = act(done, tick(false));
    expect(rowVerified(undone, 'b')).toBe(false);
    expect(gstCheck(undone)).toHaveLength(1);
  });

  it('clears the 0% tick when a bill-wide pick changes the row, and again when the pick is undone', () => {
    const fix: SuggestedFix = { id: 'lines:gst-rate', where: 'Lines', what: 'GST rate', notes: [],
      choices: [{ source: 'same state', text: 'CGST 9% + SGST 9%', patch: { target: 'lines', values: { b: { cgstPercent: '9', sgstPercent: '9', igstPercent: '0' } } } }] };
    const picked = act(withFreeRow('gst_rate_not_standard_slab'), tick(), { type: 'pickBillWide', fix, choice: 0 });
    expect(picked.lines[1]).toMatchObject({ cgstPercent: '9', gstZeroConfirmed: '' });
    const undone = act(picked, tick(), { type: 'pickBillWide', fix, choice: null });
    expect(undone.lines[1]).toMatchObject({ cgstPercent: '0', gstZeroConfirmed: '' });
    expect(gstCheck(undone)).toHaveLength(1);
  });

  it('keeps the 0% tick through an edit that leaves the rates alone', () => {
    expect(act(withFreeRow('gst_rate_missing'), tick(), { type: 'edit', ref: { row: 'b', field: 'batchNumber' }, value: 'TB-x' }).lines[1].gstZeroConfirmed).toBe('yes');
  });

  it('offers no 0% tick on a row without a rate flag, or on a flagged row whose rate is set', () => {
    expect(zeroGstOffered(withFreeRow(''), 'b')).toBe(false);
    expect(zeroGstOffered(act(withFreeRow('gst_rate_missing'), editGst('9+9')), 'b')).toBe(false);
    expect(zeroGstOffered(withFreeRow('gst_amount_disagrees_with_rate'), 'b')).toBe(false);
  });
});

describe('a row whose printed GST amount disagrees with its rate', () => {
  const flagged = (rate: string, gstAmount: number) => loaded({
    lines: [line('a', { cgstPercent: rate, sgstPercent: rate, ocrFlags: 'gst_amount_disagrees_with_rate' })],
    reported: { grossAmount: 1000, taxableAmount: 1000, totalGst: 180, netPayable: 1180, items: [{ taxableAmount: 1000, gstAmount, lineTotal: 1000 + gstAmount }] },
  });

  it('shows the flag in words on the GST cell and lets Verify settle it once the row agrees', () => {
    const state = flagged('9', 180);
    expect(cellView(state, { row: 'a', field: 'gst' })).toMatchObject({ hot: true, why: 'Line 1: The GST amount printed for this product does not match its GST rate.' });
    expect(canVerify(state, 'a')).toBe(true);
    expect(pendingFlags(allVerified(state)).lines.a).toEqual([]);
  });

  it('keeps blocking a row whose rate still disagrees with its printed GST amount', () => {
    const state = flagged('6', 180);
    expect(canVerify(state, 'a')).toBe(false);
    expect(submission(allVerified(state)).errors).toContain('Line 1 printed GST differs from the calculated amount. Correct the printed value or line entries against the original.');
  });
});
