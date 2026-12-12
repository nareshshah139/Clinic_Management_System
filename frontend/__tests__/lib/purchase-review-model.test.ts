import { buildDraftPayload, money, preserveInvoiceTotals } from '@/lib/purchase-review/calc';
import { cellView, totalsView } from '@/lib/purchase-review/checks';
import {
  LINE_CELLS, cellDomId, formatGst, loadReview, parseGst, printedFromReported, readCell, rowValues, rowVerified, type ReviewState,
} from '@/lib/purchase-review/model';
import { decodeEvidence, encodeEvidence } from '@/lib/purchase-review/persist';
import type { SuggestedFix } from '@/lib/purchase-suggested-fixes';
import { act, bill, line, loaded, verify } from './purchase-review.fixture';

const red = (state: ReviewState) => ['header', ...state.lines.map(entry => entry.localId)].filter(row => !rowVerified(state, row));

const gstRateFix = (ids: string[]): SuggestedFix => ({
  id: 'lines:gst-rate', where: 'Lines', what: 'GST rate', notes: [],
  choices: [
    { source: 'same state', text: 'CGST 9% + SGST 9%', patch: { target: 'lines', values: Object.fromEntries(ids.map(id => [id, { cgstPercent: '9', sgstPercent: '9', igstPercent: '0' }])), reported: { lines: { [ids[0]]: { gstAmount: null } } } } },
    { source: 'other state', text: 'IGST 18%', patch: { target: 'lines', values: Object.fromEntries(ids.map(id => [id, { cgstPercent: '0', sgstPercent: '0', igstPercent: '18' }])) } },
  ],
});

describe('review model: loading a reading', () => {
  it('starts every row red, with the flags as read kept beside the lines', () => {
    const state = loadReview(bill({ headerFlags: ['uncertain_invoiceNumber'], lines: [line('a', { ocrFlags: 'uncertain_batchNumber' })] }));
    expect(red(state)).toEqual(['header', 'a']);
    expect(state.flags).toEqual({ header: ['uncertain_invoiceNumber'], lines: { a: ['uncertain_batchNumber'] } });
    expect(state.lines[0].ocrFlags).toBe('');
  });

  it('keys printed line amounts by line, so they follow the line when another is removed', () => {
    const state = act(loaded(), { type: 'removeLine', id: 'a' });
    expect(state.printed.lines).toEqual({ b: { taxableAmount: '1000', gstAmount: '120', lineTotal: '1120' } });
    const edited = act(state, { type: 'edit', ref: { row: 'b', field: 'lineTotal' }, value: '1121' });
    const payload = preserveInvoiceTotals(buildDraftPayload(edited.header, edited.lines), edited.printed, edited.lines) as { items: { lineTotal: number }[] };
    expect(payload.items.map(item => item.lineTotal)).toEqual([1121]);
  });

  it('reads a missing printed amount as not printed', () => {
    expect(printedFromReported({ netPayable: 10, items: [{ lineTotal: 0 }] }, [{ localId: 'x' }])).toEqual({
      header: { grossAmount: null, taxableAmount: null, totalCgst: null, totalSgst: null, totalIgst: null, totalGst: null, netPayable: '10' },
      lines: { x: { taxableAmount: null, gstAmount: null, lineTotal: '0' } },
    });
  });
});

describe('review model: verify and invalidation', () => {
  it('turns a row green only through Verify, and red again on any edit, showing the verified value struck through', () => {
    const verified = act(loaded(), verify('header'));
    expect(red(verified)).toEqual(['a', 'b']);
    const edited = act(verified, { type: 'edit', ref: { row: 'header', field: 'invoiceNumber' }, value: 'SYN-001X' });
    expect(red(edited)).toEqual(['header', 'a', 'b']);
    expect(cellView(edited, { row: 'header', field: 'invoiceNumber' })).toMatchObject({ value: 'SYN-001X', was: 'SYN-001' });
  });

  it('shows the value as read struck through when a cell is edited before the first Verify', () => {
    const edited = act(loaded(), { type: 'edit', ref: { row: 'a', field: 'batchNumber' }, value: 'TB-9' });
    expect(cellView(edited, { row: 'a', field: 'batchNumber' })).toMatchObject({ value: 'TB-9', was: 'TB-a' });
    expect(cellView(edited, { row: 'a', field: 'quantityPurchased' }).was).toBeUndefined();
  });

  it('turns the row green again when Esc puts back exactly the verified value', () => {
    const verified = act(loaded(), verify('a'));
    const typed = act(verified, { type: 'edit', ref: { row: 'a', field: 'quantityPurchased' }, value: '99' });
    expect(rowVerified(typed, 'a')).toBe(false);
    expect(rowVerified(act(typed, { type: 'edit', ref: { row: 'a', field: 'quantityPurchased' }, value: '10' }), 'a')).toBe(true);
  });

  it.each([
    ['a detail cell', { type: 'edit', ref: { row: 'a', field: 'discountPercent' }, value: '10' }],
    ['a printed line amount', { type: 'edit', ref: { row: 'a', field: 'taxableAmount' }, value: '999' }],
    ['the product resolution', { type: 'productResolved', id: 'a', resolution: { state: 'missing' } }],
    ['an inline fix', { type: 'applyChoice', fix: { id: 'a:batchNumber', where: 'Line 1', what: 'Batch', notes: [], choices: [{ source: 'second read', text: 'TB-b2', patch: { target: 'line', localId: 'a', values: { batchNumber: 'TB-b2' } } }] }, choice: 0 }],
  ] as const)('invalidates a verified line on %s', (_label, action) => {
    expect(rowVerified(act(loaded(), verify('a'), action as never), 'a')).toBe(false);
  });

  it('invalidates the header on its supplier, bill type, dates and detail values', () => {
    for (const [field, value] of [['distributorGstin', '36ABCDE1234F2Z0'], ['billType', 'CREDIT'], ['invoiceDate', '2026-05-02'], ['dueDate', '2026-06-01'], ['distributorDlNo', 'DL-2']] as const) {
      expect(rowVerified(act(loaded(), verify('header'), { type: 'edit', ref: { row: 'header', field }, value }), 'header')).toBe(false);
    }
  });

  it('does not let an Unverify or a removed row leave a green row behind', () => {
    expect(rowVerified(act(loaded(), verify('a'), { type: 'unverify', row: 'a' }), 'a')).toBe(false);
    const removed = act(loaded(), verify('a'), { type: 'removeLine', id: 'a' });
    expect(removed.evidence.a).toBeUndefined();
    expect(rowVerified(removed, 'a')).toBe(false);
  });

  it('starts an added line red and keeps the last line', () => {
    const added = act(loaded(), { type: 'addLine', line: line('c') });
    expect(added.lines.map(entry => [entry.localId, entry.serialNumber])).toEqual([['a', '1'], ['b', '2'], ['c', '3']]);
    expect(rowVerified(added, 'c')).toBe(false);
    const single = loaded({ lines: [line('a')], reported: null });
    expect(act(single, { type: 'removeLine', id: 'a' }).lines).toHaveLength(1);
  });
});

describe('review model: bill-wide picks', () => {
  it('changes every listed line, verifies nothing, and undoes to the values before the pick', () => {
    const before = act(loaded(), verify('a'), verify('b'));
    const fix = gstRateFix(['a', 'b']);
    const picked = act(before, { type: 'pickBillWide', fix, choice: 0 });
    expect(picked.lines.map(formatGst)).toEqual(['9+9', '9+9']);
    expect(picked.printed.lines.a.gstAmount).toBeNull();
    expect(red(picked)).toEqual(['header', 'a', 'b']);
    const undone = act(picked, { type: 'pickBillWide', fix, choice: null });
    expect(undone.lines.map(formatGst)).toEqual(['6+6', '6+6']);
    expect(undone.printed.lines.a.gstAmount).toBe('120');
    expect(red(undone)).toEqual(['header']);
  });

  it('switches from one choice to another without stacking them, and keeps later edits to other fields', () => {
    const fix = gstRateFix(['a', 'b']);
    const picked = act(loaded(), { type: 'pickBillWide', fix, choice: 0 }, { type: 'edit', ref: { row: 'a', field: 'batchNumber' }, value: 'TB-x' }, { type: 'pickBillWide', fix, choice: 1 });
    expect(picked.lines.map(formatGst)).toEqual(['IGST 18', 'IGST 18']);
    expect(picked.printed.lines.a.gstAmount).toBe('120');
    expect(act(picked, { type: 'pickBillWide', fix, choice: null }).lines[0].batchNumber).toBe('TB-x');
  });

  it('keeps a hand edit made after the pick when the pick is undone or switched', () => {
    const fix = gstRateFix(['a', 'b']);
    const edited = act(loaded(), { type: 'pickBillWide', fix, choice: 0 }, { type: 'edit', ref: { row: 'a', field: 'gst' }, value: '5+5' }, { type: 'edit', ref: { row: 'a', field: 'gstAmount' }, value: '100' });
    const undone = act(edited, { type: 'pickBillWide', fix, choice: null });
    expect(undone.lines.map(formatGst)).toEqual(['5+5', '6+6']);
    expect(undone.printed.lines.a.gstAmount).toBe('100');
    const switched = act(edited, { type: 'pickBillWide', fix, choice: 1 });
    expect(switched.printed.lines.a.gstAmount).toBe('100');
    expect(act(switched, { type: 'pickBillWide', fix, choice: null }).lines.map(formatGst)).toEqual(['5+5', '6+6']);
  });

  it('never reaches a line that joined after the pick', () => {
    const picked = act(loaded(), { type: 'pickBillWide', fix: gstRateFix(['a', 'b']), choice: 0 }, { type: 'addLine', line: line('c') });
    expect(formatGst(picked.lines[2])).toBe('6+6');
  });
});

describe('review model: typed amounts', () => {
  it.each([
    [{ row: 'totals', field: 'tcsAmount' }, '1,000.00', '1000.00'],
    [{ row: 'totals', field: 'cashDiscount' }, '1,00,000.50', '100000.50'],
    [{ row: 'totals', field: 'rounding' }, '−0.40', '-0.40'],
    [{ row: 'totals', field: 'netPayable' }, '2,240', '2240'],
    [{ row: 'a', field: 'oldMrp' }, '1,250.50', '1250.50'],
    [{ row: 'a', field: 'purchaseRate' }, '1,000', '1000'],
    [{ row: 'a', field: 'lineTotal' }, '1,120.00', '1120.00'],
  ] as const)('stores %o typed as %s as the plain amount %s', (ref, typed, stored) => {
    expect(readCell(act(loaded(), { type: 'edit', ref, value: typed }), ref)).toBe(stored);
  });

  it.each(['1,0', '10,00', 'Rs 10', '1.000,50', '--5'])('keeps %s as typed, since it is not one plain amount', typed => {
    expect(readCell(act(loaded(), { type: 'edit', ref: { row: 'totals', field: 'tcsAmount' }, value: typed }), { row: 'totals', field: 'tcsAmount' })).toBe(typed);
  });

  it('posts a printed amount rounded to paise, as the table shows it', () => {
    const state = act(loaded(), { type: 'edit', ref: { row: 'a', field: 'lineTotal' }, value: '1120.555' });
    const payload = preserveInvoiceTotals(buildDraftPayload(state.header, state.lines), state.printed, state.lines) as { items: { lineTotal: number }[] };
    expect(payload.items[0].lineTotal).toBe(1120.56);
  });

  it('rounds half a paisa away from zero on the decimal value, as posting does', () => {
    expect([money(2.675), money(-2.675), money(1.005), money(0.125)]).toEqual([2.68, -2.68, 1.01, 0.13]);
    const payload = buildDraftPayload(loaded().header, [line('a', { quantityPurchased: '1', purchaseRate: '2.675', cgstPercent: '0', sgstPercent: '0' })]) as { items: { lineTotal: number }[] };
    expect(payload.items[0].lineTotal).toBe(2.68);
  });
});

describe('review model: composite cells and the cell registry', () => {
  it('reads and writes expiry as month/year', () => {
    const state = loaded();
    expect(readCell(state, { row: 'a', field: 'expiry' })).toBe('12/2028');
    const edited = act(state, { type: 'edit', ref: { row: 'a', field: 'expiry' }, value: '3/29' });
    expect([edited.lines[0].expiryMonth, edited.lines[0].expiryYear]).toEqual(['3', '2029']);
    expect(readCell(edited, { row: 'a', field: 'expiry' })).toBe('03/2029');
    const garbled = act(state, { type: 'edit', ref: { row: 'a', field: 'expiry' }, value: 'soon' });
    expect([garbled.lines[0].expiryMonth, garbled.lines[0].expiryYear]).toEqual(['soon', '']);
  });

  it.each([
    ['9+9', ['9', '9', '0']], ['2.5 + 2.5', ['2.5', '2.5', '0']], ['IGST 18', ['0', '0', '18']], ['18 IGST', ['0', '0', '18']],
    ['I12', ['0', '0', '12']], ['18', ['9', '9', '0']], ['5%', ['2.5', '2.5', '0']], ['abc', ['abc', '', '']],
  ])('reads GST %s as CGST, SGST and IGST', (text, [cgstPercent, sgstPercent, igstPercent]) => {
    expect(parseGst(text)).toEqual({ cgstPercent, sgstPercent, igstPercent });
  });

  it('keeps the DOM ids the review already uses, composite cells answering to both of their ids', () => {
    expect(cellDomId({ row: 'a', field: 'batchNumber' })).toBe('a-batch');
    expect(cellDomId({ row: 'header', field: 'distributorGstin' })).toBe('distributor-gstin');
    expect(cellDomId({ row: 'totals', field: 'netPayable' })).toBe('invoice-reported-netPayable');
    expect(LINE_CELLS.find(spec => spec.field === 'expiry')!.ids).toEqual(['expiry-month', 'expiry-year']);
    expect(LINE_CELLS.find(spec => spec.field === 'gst')!.ids).toEqual(['cgst', 'sgst', 'igst']);
  });

  it('records every value the row shows, detail and product included', () => {
    expect(Object.keys(rowValues(loaded(), 'a')).sort()).toEqual([...LINE_CELLS.map(spec => spec.field), 'product'].sort());
  });
});

describe('review model: learned corrections and undo', () => {
  const learned = { field: 'product' as const, from: 'TESTCRM', to: 'Testcream a', support: 3, tier: 'APPLY' as const, restore: { productName: 'TESTCRM' }, applied: { productName: 'Testcream a' }, restoreFlags: [] };

  it('shows the learned value with the first read struck through, and undo restores the read and drops the learned flag', () => {
    const state = loaded({ lines: [line('a', { learnedCorrections: JSON.stringify([learned]), ocrFlags: 'learned_product_needs_confirmation' })], reported: null });
    expect(cellView(state, { row: 'a', field: 'productName' })).toMatchObject({ value: 'Testcream a', was: 'TESTCRM', learned: expect.objectContaining({ to: 'Testcream a' }) });
    const verified = act(state, verify('a'));
    const undone = act(verified, { type: 'undoLearning', scope: 'a', correction: learned });
    expect(undone.lines[0].productName).toBe('TESTCRM');
    expect(undone.flags.lines.a).toEqual([]);
    expect(rowVerified(undone, 'a')).toBe(false);
  });
});

describe('review model: evidence across save and recovery', () => {
  const revision = '2026-12-01T08:00:00.000Z';

  it('restores green rows only for the exact revision and only where the values still equal the verified ones', () => {
    const verified = act(loaded(), verify('header'), verify('a'), verify('b'));
    const record = decodeEvidence(JSON.parse(JSON.stringify(encodeEvidence(verified, revision))));
    const reopened = (overrides = {}) => loadReview(bill({ evidence: record, ...overrides }));
    const withProducts = (state: ReviewState) => act(state, ...verified.lines.map(entry => ({ type: 'productResolved' as const, id: entry.localId, resolution: verified.products[entry.localId] })));
    const sameIds = (lines = bill().lines) => ({ lines });

    expect(red(withProducts(reopened(sameIds())))).toEqual([]);
    const stale = withProducts(reopened({ revision: '2026-12-02T08:00:00.000Z' }));
    expect(red(stale)).toEqual(['header', 'a', 'b']);
    expect(cellView(stale, { row: 'a', field: 'batchNumber' }).was).toBeUndefined();
    const changed = withProducts(reopened({ lines: [line('a', { batchNumber: 'TB-z' }), line('b', { serialNumber: '2' })] }));
    expect(red(changed)).toEqual(['a']);
  });

  it('applies a record that arrives after loading by the same rules, and keeps a verification made in the meantime', () => {
    const verified = act(loaded(), verify('header'), verify('a'), verify('b'));
    const record = decodeEvidence(JSON.parse(JSON.stringify(encodeEvidence(verified, revision))));
    const withProducts = (state: ReviewState) => act(state, ...verified.lines.map(entry => ({ type: 'productResolved' as const, id: entry.localId, resolution: verified.products[entry.localId] })));
    const meantime = { type: 'verify' as const, row: 'b', crop: true, at: '2026-12-10T11:00:00.000Z' };
    const opened = act(withProducts(loaded({ revision })), { type: 'edit', ref: { row: 'a', field: 'batchNumber' }, value: 'TB-z' }, meantime);

    const restored = act(opened, { type: 'restoreEvidence', record });
    expect(red(restored)).toEqual(['a']);
    expect(restored.evidence.b.verified).toEqual({ crop: true, at: meantime.at });
    expect(red(act(withProducts(loaded({ revision: '2026-12-02T08:00:00.000Z' })), { type: 'restoreEvidence', record }))).toEqual(['header', 'a', 'b']);
    expect(red(act(withProducts(loaded({ revision: null })), { type: 'restoreEvidence', record }))).toEqual(['header', 'a', 'b']);
  });

  it('leaves a row the reviewer un-verified in the meantime alone when a late record arrives', () => {
    const verified = act(loaded(), verify('header'), verify('a'), verify('b'));
    const record = decodeEvidence(JSON.parse(JSON.stringify(encodeEvidence(verified, revision))));
    const withProducts = (state: ReviewState) => act(state, ...verified.lines.map(entry => ({ type: 'productResolved' as const, id: entry.localId, resolution: verified.products[entry.localId] })));
    const opened = act(withProducts(loaded({ revision })), verify('b'), { type: 'unverify', row: 'b' });
    expect(red(act(opened, { type: 'restoreEvidence', record }))).toEqual(['b']);
  });

  it('reopens a saved line green when the bill printed none of its amounts, and red when a stored amount no longer equals the calculation', () => {
    const unprinted = loaded({ reported: { netPayable: 2240, items: [{}, { taxableAmount: 1000, gstAmount: 120, lineTotal: 1120 }] } });
    const verified = act(unprinted, verify('header'), verify('a'), verify('b'));
    const record = decodeEvidence(JSON.parse(JSON.stringify(encodeEvidence(verified, revision))));
    const saved = preserveInvoiceTotals(buildDraftPayload(verified.header, verified.lines), verified.printed, verified.lines) as Record<string, unknown> & { items: Record<string, unknown>[] };
    const withProducts = (state: ReviewState) => act(state, ...verified.lines.map(entry => ({ type: 'productResolved' as const, id: entry.localId, resolution: verified.products[entry.localId] })));
    const reopen = (reported: Record<string, unknown>) => withProducts(loadReview(bill({ reported, evidence: record })));

    expect(saved.items[0]).toMatchObject({ taxableAmount: 1000, gstAmount: 120, lineTotal: 1120 });
    const same = reopen(saved);
    expect(red(same)).toEqual([]);
    expect(same.printed.lines.a).toEqual({ taxableAmount: null, gstAmount: null, lineTotal: null });
    expect(red(reopen({ ...saved, items: [{ ...saved.items[0], lineTotal: 1500 }, saved.items[1]] }))).toEqual(['a']);
    expect(red(act(withProducts(loadReview(bill({ reported: saved }))), { type: 'restoreEvidence', record }))).toEqual([]);
  });

  describe('a bill that printed no header totals, saved and reopened', () => {
    const items = [{ taxableAmount: 1000, gstAmount: 120, lineTotal: 1120 }, { taxableAmount: 1000, gstAmount: 120, lineTotal: 1120 }];
    const save = (state: ReviewState) => ({
      saved: preserveInvoiceTotals(buildDraftPayload(state.header, state.lines), state.printed, state.lines) as Record<string, unknown>,
      record: decodeEvidence(JSON.parse(JSON.stringify(encodeEvidence(state, revision)))),
    });
    const noTotals = loaded({ reported: { items } });

    it('reopens with no printed totals to compare, whether or not any row was verified, at load or when the record arrives later', () => {
      for (const state of [noTotals, act(noTotals, verify('header'), verify('a'), verify('b'))]) {
        const { saved, record } = save(state);
        expect(saved).toMatchObject({ grossAmount: 2000, taxableAmount: 2000, totalGst: 240, netPayable: 2240 });
        expect(totalsView(loadReview(bill({ reported: saved, revision, evidence: record }))).printed).toBe(false);
        expect(totalsView(act(loadReview(bill({ reported: saved, revision })), { type: 'restoreEvidence', record })).printed).toBe(false);
      }
    });

    it('keeps a printed net typed before the save, and reads a changed stored total as differing, never as agreeing', () => {
      const { saved, record } = save(act(noTotals, { type: 'edit', ref: { row: 'totals', field: 'netPayable' }, value: '2240' }));
      const reopened = totalsView(loadReview(bill({ reported: saved, revision, evidence: record })));
      expect(reopened).toMatchObject({ printed: true, agree: true });
      expect(reopened.comparisons.filter(entry => entry.state !== 'unknown').map(entry => entry.key)).toEqual(['netPayable']);

      const changed = totalsView(loadReview(bill({ reported: { ...saved, grossAmount: 2100 }, revision, evidence: save(noTotals).record })));
      expect(changed).toMatchObject({ printed: true, agree: false });
      expect(changed.comparisons.find(entry => entry.key === 'grossAmount')?.state).toBe('differs');
    });

    it('leaves the stored totals as printed for a stale record or one saved before totals were recorded', () => {
      const { saved, record } = save(noTotals);
      expect(totalsView(loadReview(bill({ reported: saved, revision: '2026-12-02T08:00:00.000Z', evidence: record }))).printed).toBe(true);
      const older = decodeEvidence({ version: 1, revision, rows: [] });
      expect(totalsView(loadReview(bill({ reported: saved, revision, evidence: older }))).agree).toBe(true);
    });
  });

  it('keeps the verifier the server stamped on each row, with its name', () => {
    const raw = { version: 1, revision, rows: [{ key: 'header', base: {}, verified: { crop: false, at: revision, by: { id: 'u-asha', name: 'Asha Rao' } } }, { key: 0, base: {}, verified: { crop: true, at: revision, by: { id: 'u-gone' } } }] };
    expect(decodeEvidence(raw)?.rows.map(row => row.verified?.by)).toEqual([{ id: 'u-asha', name: 'Asha Rao' }, { id: 'u-gone' }]);
  });

  it('decodes a malformed record to nothing', () => {
    for (const raw of [null, {}, { version: 2, revision: 'r', rows: [] }, { version: 1, revision: 'r', rows: [{ key: -1, base: {}, verified: null }] }, { version: 1, revision: 'r', rows: [{ key: 0, base: { a: 1 }, verified: null }] },
      { version: 1, revision: 'r', rows: [{ key: 0, base: {}, verified: { crop: false, at: 'r', by: { id: 5 } } }] }]) {
      expect(decodeEvidence(raw)).toBeNull();
    }
  });
});
