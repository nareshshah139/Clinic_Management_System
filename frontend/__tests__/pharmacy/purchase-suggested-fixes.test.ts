import { formatFixDate, suggestedFixes, type SavedSupplier, type SuggestedFix, type SuggestedFixInput } from '@/lib/purchase-suggested-fixes';
import type { HeaderForm, LineForm, MasterCandidate, MasterMatch } from '@/lib/purchase-invoice-types';
import type { LearnedCorrection } from '@/lib/purchase-learning';
import { gstinValid } from '@/lib/gstin';
import { loadReview, reviewReducer, type ReviewAction, type ReviewState } from '@/lib/purchase-review/model';
import { isBillWide, offeredChoices } from '@/lib/purchase-review/checks';

const GSTIN = '36ABCDE1234F1Z1';
const OTHER_GSTIN = '36ABCDE1234F2Z0';
const FAILS_CHECK = '36ABCDE1234F1Z5';
const ALSO_FAILS_CHECK = '36ABCDE1234F1Z6';

const header = (overrides: Partial<HeaderForm> = {}): HeaderForm => ({
  distributorName: 'Apex Distributors', distributorAddress: '', distributorGstin: GSTIN, distributorDlNo: 'DL-1', distributorFoodLicense: '',
  invoiceNumber: 'APX-001', invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', billType: 'CASH', dueDate: '', eWayBillNo: '', casesTransport: '',
  lrNo: '', salesmanName: '', salesmanContact: '', buyerCode: '', doctorNameOrRegNo: '', urcCode: '', handwrittenNotes: '', source: 'OCR',
  tradeDiscount: '0', specialDiscount: '0', cashDiscount: '0', damageAdjustment: '0', visibilityAmount: '0', creditDebitAdjustment: '0', tcsAmount: '0', rounding: '0',
  ...overrides,
});

const line = (overrides: Partial<LineForm> = {}): LineForm => ({
  localId: 'line-a', serialNumber: '1', productName: 'Azithral 500 Tablet', manufacturer: 'Alembic', packSize: 'Strip of 3', packUnitType: 'Strip',
  hsnCode: '3004', batchNumber: 'B12A45', expiryMonth: '12', expiryYear: '2027', quantityPurchased: '10', freeQuantity: '0', mrp: '120', oldMrp: '',
  discountPercent: '0', specialDiscountPercent: '0', schemeAmount: '0', purchaseRate: '100', cgstPercent: '6', sgstPercent: '6', igstPercent: '0',
  ocrConfidence: '', ocrFlags: '', ...overrides,
});

const input = (overrides: Partial<SuggestedFixInput> = {}): SuggestedFixInput => ({
  header: header(), headerFlags: [], headerLearned: [], lines: [{ line: line(), flags: [] }], printedAmounts: null,
  totals: { taxableAmount: 1000, totalGst: 120, tcsAmount: 0, rounding: 0 }, catalogue: [], masterMatches: [], matchedLines: new Set(),
  suppliers: null, canSaveSupplier: true, today: '2026-12-08', ...overrides,
});

const only = (fixes: SuggestedFix[]) => { expect(fixes).toHaveLength(1); return fixes[0]; };
const patchOf = (fix: SuggestedFix, index: number) => fix.choices[index].patch;
const learnedCorrection = (overrides: Partial<LearnedCorrection> = {}): LearnedCorrection => ({
  field: 'product', from: 'AZITHRAL 500', to: 'Azithral 500 Tablet', support: 3, tier: 'APPLY',
  restore: { productName: 'AZITHRAL 500', manufacturer: '', packSize: '3' }, applied: { productName: 'Azithral 500 Tablet' }, restoreFlags: [], ...overrides,
});

/** The review as loaded from what a fix input describes, so a fix can be applied the way the table applies it. */
const stateOf = (given: SuggestedFixInput): ReviewState => loadReview({
  header: given.header, lines: given.lines.map(entry => ({ ...entry.line, ocrFlags: entry.flags.join(', ') })),
  headerFlags: given.headerFlags, headerLearned: given.headerLearned, reported: given.printedAmounts,
});
const act = (state: ReviewState, ...actions: ReviewAction[]) => actions.reduce(reviewReducer, state);
const choose = (state: ReviewState, fix: SuggestedFix, choice: number) => reviewReducer(state, { type: 'applyChoice', fix, choice });
const unitsOf = (state: ReviewState) => state.lines.map(entry => entry.packUnitType);

describe('suggested fixes: second read', () => {
  const read = (flag: string, overrides: Partial<LineForm> = {}) => suggestedFixes(input({ lines: [{ line: line(overrides), flags: [flag] }] }));

  it('offers the bill value and the second read for a line field', () => {
    const fix = only(read('independent_read_disagrees_batchNumber=B12A46'));
    expect(fix).toMatchObject({ id: 'line-a:batchNumber', where: 'Line 1', what: 'Batch', target: 'line-a-batch', check: { scope: 'line-a', field: 'batchNumber' } });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['bill', 'B12A45'], ['second read', 'B12A46']]);
    expect(patchOf(fix, 0)).toBeNull();
    expect(patchOf(fix, 1)).toEqual({ target: 'line', localId: 'line-a', values: { batchNumber: 'B12A46' } });
  });

  it.each([
    ['productName', 'Azithral%20250%20Tablet', 'Azithral 250 Tablet'], ['hsnCode', '3005', '3005'], ['packSize', 'Strip%20of%2010', 'Strip of 10'],
    ['quantityPurchased', '12', '12'], ['freeQuantity', '2', '2'], ['mrp', '121.5', '121.5'], ['purchaseRate', '99', '99'],
  ])('offers the second read of %s', (field, encoded, value) => {
    const fix = only(read(`independent_read_disagrees_${field}=${encoded}`));
    expect(patchOf(fix, 1)).toEqual({ target: 'line', localId: 'line-a', values: { [field]: value } });
  });

  it('offers the expiry as one month and year, so one pick settles both reads', () => {
    const fix = only(suggestedFixes(input({ lines: [{ line: line(), flags: ['independent_read_disagrees_expiryMonth=11', 'independent_read_disagrees_expiryYear=2028'] }] })));
    expect(fix).toMatchObject({ id: 'line-a:expiry', what: 'Expiry', check: { scope: 'line-a', field: 'expiryMonth' }, target: 'line-a-expiry-month' });
    expect(fix.choices.map(choice => [choice.text, choice.patch])).toEqual([
      ['12/2027', null], ['11/2028', { target: 'line', localId: 'line-a', values: { expiryMonth: '11', expiryYear: '2028' } }],
    ]);
  });

  it('keeps the bill month when only the expiry year was read differently', () => {
    expect(patchOf(only(read('independent_read_disagrees_expiryYear=2028')), 1)).toEqual({ target: 'line', localId: 'line-a', values: { expiryMonth: '12', expiryYear: '2028' } });
  });

  it('resolves an expiry year check through the expiry check, since year and month share one', () => {
    expect(only(read('independent_read_disagrees_expiryYear=2028')).check).toEqual({ scope: 'line-a', field: 'expiryMonth' });
  });

  it('offers header identity second reads, and the printed total as a reported amount', () => {
    const fixes = suggestedFixes(input({
      headerFlags: ['independent_read_disagrees_distributorGstin=' + OTHER_GSTIN, 'independent_read_disagrees_invoiceNumber=APX-002', 'independent_read_disagrees_invoiceDate=2026-05-03', 'independent_read_disagrees_netPayable=1122.5'],
      printedAmounts: { netPayable: 1120 },
    }));
    expect(fixes.map(fix => [fix.id, fix.what])).toEqual([
      ['header:distributorGstin', 'Supplier GSTIN'], ['header:invoiceNumber', 'Invoice number'], ['header:invoiceDate', 'Invoice date'], ['header:netPayable', 'Net payable'],
    ]);
    expect(fixes.map(fix => fix.choices[1].patch)).toEqual([
      { target: 'header', values: { distributorGstin: OTHER_GSTIN } }, { target: 'header', values: { invoiceNumber: 'APX-002' } },
      { target: 'header', values: { invoiceDate: '2026-05-03' } }, { target: 'amounts', values: { netPayable: '1122.5' } },
    ]);
    expect(fixes[3].check).toEqual({ scope: 'header', field: 'netPayable' });
    expect(fixes[3].choices[0].text).toBe('1120');
  });

  it.each([
    ['a plain flag with no second value', 'independent_read_disagrees_batchNumber', {}],
    ['a second read equal to the bill', 'independent_read_disagrees_batchNumber=B12A45', {}],
    ['an expiry month that is not a month', 'independent_read_disagrees_expiryMonth=13', {}],
    ['a quantity that is not a whole number', 'independent_read_disagrees_quantityPurchased=1.5', {}],
    ['a negative rate', 'independent_read_disagrees_purchaseRate=-4', {}],
    ['a value that does not decode', 'independent_read_disagrees_batchNumber=%E0%A4%A', {}],
    ['a field with no second-read fix', 'independent_read_disagrees_row_count', {}],
    ['a field that is not on the line', 'independent_read_disagrees_manufacturer=Cipla', {}],
  ])('offers no fix for %s', (_label, flag, overrides) => {
    expect(read(flag, overrides)).toEqual([]);
  });

  it('offers no header fix for a GSTIN that is not valid or a date that is not a date', () => {
    expect(suggestedFixes(input({ headerFlags: ['independent_read_disagrees_distributorGstin=NOT-A-GSTIN', 'independent_read_disagrees_invoiceDate=12/05/2026'] }))).toEqual([]);
  });

  it('keeps one fix per field and prefers the flag that carries a value', () => {
    const fixes = suggestedFixes(input({ lines: [{ line: line(), flags: ['independent_read_disagrees_batchNumber', 'OCR: independent_read_disagrees_batchNumber=B12A46', 'Line 1: independent_read_disagrees_batchNumber=B12A47'] }] }));
    expect(only(fixes).choices[1].text).toBe('B12A46');
  });

  it('shows a blank bill value as blank', () => {
    expect(only(read('independent_read_disagrees_hsnCode=3004', { hsnCode: '' })).choices[0].text).toBe('(blank)');
  });

  it('does not offer a line amount that the lines disagree with, only second reads', () => {
    const fixes = suggestedFixes(input({ lines: [{ line: line(), flags: ['uncertain_taxableAmount', 'Line 1: printed taxable differs from the calculated amount'] }], printedAmounts: { items: [{ taxableAmount: 900 }] } }));
    expect(fixes).toEqual([]);
  });
});

describe('suggested fixes: learned corrections', () => {
  const learned = (correction: LearnedCorrection, flag: string, overrides: Partial<LineForm> = {}) =>
    suggestedFixes(input({ lines: [{ line: line({ learnedCorrections: JSON.stringify([correction]), ...overrides }), flags: [flag] }] }));

  it('offers the learned value and the first read of a learned product that is at APPLY tier', () => {
    const fix = only(learned(learnedCorrection(), 'learned_product_needs_confirmation'));
    expect(fix).toMatchObject({ id: 'line-a:productName:learned', where: 'Line 1', what: 'Product', check: { scope: 'line-a', field: 'productName' } });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['learned', 'Azithral 500 Tablet'], ['first read', 'AZITHRAL 500']]);
    expect(patchOf(fix, 0)).toBeNull();
    expect(patchOf(fix, 1)).toMatchObject({ target: 'undo-learning', scope: 'line-a', correction: expect.objectContaining({ field: 'product', from: 'AZITHRAL 500' }) });
  });

  it('offers a trusted learned product and a learned supplier name', () => {
    expect(only(learned(learnedCorrection({ tier: 'TRUSTED' }), 'learned_product_needs_confirmation')).id).toBe('line-a:productName:learned');
    const supplier = suggestedFixes(input({
      headerFlags: ['learned_distributor_needs_confirmation'],
      headerLearned: [learnedCorrection({ field: 'distributorName', from: 'APEX DIST', to: 'Apex Distributors', restore: { distributorName: 'APEX DIST' }, applied: { distributorName: 'Apex Distributors' } })],
    }));
    expect(only(supplier)).toMatchObject({ id: 'header:distributorName:learned', where: 'Bill', what: 'Supplier', check: { scope: 'header', field: 'distributorName' } });
  });

  it('offers a learned manufacturer with its blank first read', () => {
    const fix = only(learned(learnedCorrection({ field: 'manufacturer', from: '', to: 'Alembic', restore: { manufacturer: '' }, applied: { manufacturer: 'Alembic' } }), 'learned_manufacturer_needs_confirmation'));
    expect(fix).toMatchObject({ what: 'Manufacturer' });
    expect(fix.choices[1].text).toBe('(blank)');
  });

  it('offers nothing for a suggestion that was never applied or a lesson with no pending check', () => {
    expect(learned(learnedCorrection({ tier: 'SUGGEST' }), 'learned_product_needs_confirmation')).toEqual([]);
    expect(learned(learnedCorrection(), 'uncertain_batchNumber')).toEqual([]);
  });

  it('shows the learned choice instead of a second read of the same field', () => {
    const fixes = suggestedFixes(input({ lines: [{ line: line({ learnedCorrections: JSON.stringify([learnedCorrection()]) }), flags: ['learned_product_needs_confirmation', 'independent_read_disagrees_productName=AZITHRAL%20500'] }] }));
    expect(only(fixes).id).toBe('line-a:productName:learned');
  });
});

describe('suggested fixes: product', () => {
  const candidate = (overrides: Partial<MasterCandidate> = {}): MasterCandidate => ({
    drug: { id: 'rega', name: 'REGA-NP SERUM', price: 559, manufacturerName: 'Rega Pharma', packSizeLabel: '60 ml' }, score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'], ...overrides,
  });
  const match = (lineIndex: number, ...candidates: MasterCandidate[]): MasterMatch => ({ lineIndex, ocr: {}, candidates, recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'missing' } });
  const row = (lineIndex: number, localId = 'line-a', state: 'missing' | 'ready' = 'missing') => ({ localId, lineIndex, name: 'REGA NP SERUM', resolution: state === 'missing' ? { state } as const : { state, product: { id: 'x', name: 'x', price: 0, manufacturerName: '', packSizeLabel: '' } } });

  it('offers a match that differs only in the spelling of its name', () => {
    const fix = only(suggestedFixes(input({ lines: [{ line: line({ manufacturer: 'Rega Pharma Ltd' }), flags: [] }], catalogue: [row(0)], masterMatches: [match(0, candidate())] })));
    expect(fix).toMatchObject({ id: 'line-a:product', where: 'Line 1', what: 'Product', notes: ['Product names differ'], target: 'purchase-product-search-1' });
    expect(fix.choices).toHaveLength(1);
    expect(fix.choices[0]).toMatchObject({ source: 'saved product', text: 'REGA NP SERUM → REGA-NP SERUM · 60 ml · Rega Pharma' });
    expect(patchOf(fix, 0)).toMatchObject({ target: 'product', lineIndex: 0, candidate: { drug: { id: 'rega' } } });
  });

  it.each([
    [{ mismatches: [], differences: ['Pack: bill 30ML, saved 60 ml'] }],
    [{ mismatches: ['Pack sizes or types differ'], differences: ['Pack: bill 30ML, saved 60 ml'] }],
    [{ mismatches: ['Product names differ', 'Product kinds differ'], differences: [] }],
  ])('notes any difference of a match beyond the name: %j', overrides => {
    const fix = only(suggestedFixes(input({ catalogue: [row(0)], masterMatches: [match(0, candidate(overrides))] })));
    expect(fix.notes.length).toBeGreaterThan(0);
  });

  it('skips lines that are ready, already matched, or have no candidate', () => {
    expect(suggestedFixes(input({ catalogue: [row(0, 'line-a', 'ready')], masterMatches: [match(0, candidate())] }))).toEqual([]);
    expect(suggestedFixes(input({ catalogue: [row(0)], masterMatches: [match(0, candidate())], matchedLines: new Set([0]) }))).toEqual([]);
    expect(suggestedFixes(input({ catalogue: [row(0)], masterMatches: [match(0)] }))).toEqual([]);
  });

  it('leaves the other fields of a matched line to the product', () => {
    const fixes = suggestedFixes(input({
      catalogue: [row(0)], masterMatches: [match(0, candidate())],
      lines: [{ line: line(), flags: ['independent_read_disagrees_productName=AZITHRAL', 'independent_read_disagrees_packSize=30', 'independent_read_disagrees_batchNumber=B12A46'] }],
    }));
    expect(fixes.map(fix => fix.id)).toEqual(['line-a:product', 'line-a:batchNumber']);
  });
});

describe('suggested fixes: supplier', () => {
  const saved = [{ id: 's1', name: 'Apex Distributors Pvt Ltd', gstNumber: GSTIN }, { id: 's2', name: 'Zenith Pharma', gstNumber: '36ZZZZZ9999Z1Z1' }];
  const supplierFixes = (overrides: Partial<SuggestedFixInput>) => suggestedFixes(input(overrides));

  it('offers nothing when the bill already resolves to one saved supplier, or the list is not loaded', () => {
    expect(supplierFixes({ suppliers: [{ id: 's1', name: 'APEX DISTRIBUTORS', gstNumber: GSTIN.toLowerCase() }] })).toEqual([]);
    expect(supplierFixes({ suppliers: null })).toEqual([]);
  });

  it('offers the saved supplier with the identical GSTIN when only the name is spelled differently', () => {
    const fix = only(supplierFixes({ suppliers: saved }));
    expect(fix).toMatchObject({ id: 'header:supplier', where: 'Bill', what: 'Supplier', notes: [], target: 'distributor-name' });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['bill', `Apex Distributors · ${GSTIN}`], ['saved supplier', `Apex Distributors Pvt Ltd · ${GSTIN}`]]);
    expect(patchOf(fix, 1)).toEqual({ target: 'header', values: { distributorName: 'Apex Distributors Pvt Ltd', distributorGstin: GSTIN } });
    expect(patchOf(fix, 0)).toBeNull();
  });

  it('notes a saved supplier whose GSTIN differs, whether found by name or by closeness', () => {
    const byName = only(supplierFixes({ suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: OTHER_GSTIN }] }));
    expect(byName).toMatchObject({ notes: ['GSTIN differs from the saved supplier'] });
    expect(patchOf(byName, 1)).toMatchObject({ values: { distributorName: 'Apex Distributors', distributorGstin: OTHER_GSTIN } });
    const close = only(supplierFixes({ header: header({ distributorName: 'Apex Distribtors' }), suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: OTHER_GSTIN }, saved[1]] }));
    expect(close.notes).toEqual(['GSTIN differs from the saved supplier']);
    expect(close.choices[1].text).toContain('Apex Distributors');
  });

  it('says so when the bill has no GSTIN', () => {
    const fix = only(supplierFixes({ header: header({ distributorGstin: '' }), suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: GSTIN }] }));
    expect(fix).toMatchObject({ notes: ['Bill has no GSTIN'] });
  });

  it('offers to save a new supplier when none is saved or close', () => {
    const fix = only(supplierFixes({ suppliers: [saved[1]] }));
    expect(fix).toMatchObject({ id: 'header:new-supplier', notes: ['Not in saved suppliers'] });
    expect(fix.choices).toHaveLength(1);
    expect(fix.choices[0]).toMatchObject({ source: 'new supplier', text: `Save Apex Distributors · ${GSTIN} as a new supplier`, patch: { target: 'new-supplier', name: 'Apex Distributors', gstNumber: GSTIN } });
  });

  it.each([
    ['without permission to save suppliers', { canSaveSupplier: false }],
    ['with a GSTIN that is not valid', { header: header({ distributorGstin: 'UNREADABLE' }) }],
    ['with no supplier name', { header: header({ distributorName: ' ' }) }],
  ])('does not offer a new supplier %s', (_label, overrides) => {
    expect(supplierFixes({ suppliers: [saved[1]], ...overrides })).toEqual([]);
  });

  it('offers nothing when two saved suppliers match equally', () => {
    expect(supplierFixes({ suppliers: [{ id: 'a', name: 'Apex Distributors', gstNumber: null }, { id: 'b', name: 'APEX DISTRIBUTORS', gstNumber: null }] })).toEqual([]);
    expect(supplierFixes({ suppliers: [{ id: 'a', name: 'Other', gstNumber: GSTIN }, { id: 'b', name: 'Another', gstNumber: GSTIN }] })).toEqual([]);
  });

  it('settles a GSTIN second read before suggesting a supplier built on that GSTIN', () => {
    const fixes = supplierFixes({ suppliers: saved, headerFlags: [`independent_read_disagrees_distributorGstin=${OTHER_GSTIN}`] });
    expect(fixes.map(fix => fix.id)).toEqual(['header:distributorGstin']);
  });
});

describe('suggested fixes: rounding', () => {
  const rounded = (printedNet: unknown, totals: Partial<SuggestedFixInput['totals']> = {}) =>
    suggestedFixes(input({ printedAmounts: { netPayable: printedNet }, totals: { taxableAmount: 1000, totalGst: 120, tcsAmount: 0, rounding: 0, ...totals } }));

  it('offers the round-off that makes the total equal the printed bill', () => {
    const fix = only(rounded(1120.4));
    expect(fix).toMatchObject({ id: 'header:rounding', where: 'Bill', what: 'Rounding', target: 'rounding' });
    expect(fix.choices).toHaveLength(1);
    expect(fix.choices[0]).toMatchObject({ source: 'calculated', text: 'Rounding 0.40', patch: { target: 'header', values: { rounding: '0.4' } } });
    expect(fix.notes).toEqual(['Printed total ₹1,120.40, lines add up to ₹1,120.00']);
    expect(only(rounded(1119.6)).choices[0].patch).toEqual({ target: 'header', values: { rounding: '-0.4' } });
  });

  it('accepts a round-off of exactly one rupee, and no more', () => {
    expect(only(rounded(1121)).choices[0].patch).toEqual({ target: 'header', values: { rounding: '1' } });
    expect(rounded(1121.01)).toEqual([]);
    expect(rounded(1000)).toEqual([]);
  });

  it('offers nothing when the total already equals the printed bill or no total was printed', () => {
    expect(rounded(1120)).toEqual([]);
    expect(rounded(1120.4, { rounding: 0.4 })).toEqual([]);
    expect(rounded(undefined)).toEqual([]);
    expect(rounded('')).toEqual([]);
    expect(suggestedFixes(input({ printedAmounts: null }))).toEqual([]);
  });

  it('counts tax collected at source before the gap', () => {
    expect(only(rounded(1130.3, { tcsAmount: 10 })).choices[0].patch).toEqual({ target: 'header', values: { rounding: '0.3' } });
  });

  it('leaves the printed total alone while a second read of it is pending', () => {
    const fixes = suggestedFixes(input({ printedAmounts: { netPayable: 1120.4 }, headerFlags: ['independent_read_disagrees_netPayable=1150'] }));
    expect(fixes.map(fix => fix.id)).toEqual(['header:netPayable']);
  });
});

describe('suggested fixes: goods received date', () => {
  const dated = (overrides: Partial<HeaderForm>, today = '2026-12-08') => suggestedFixes(input({ header: header(overrides), today }));

  it('offers the invoice date or today when goods arrived before the invoice', () => {
    const fix = only(dated({ invoiceDate: '2026-05-10', goodsReceivedDate: '2026-05-02' }));
    expect(fix).toMatchObject({ id: 'header:goodsReceivedDate', what: 'Goods received date', target: 'goods-date' });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['invoice date', '10 May 2026'], ['today', '8 Dec 2026']]);
    expect(patchOf(fix, 1)).toEqual({ target: 'header', values: { goodsReceivedDate: '2026-12-08' } });
  });

  it('offers one choice when the invoice is dated today', () => {
    const fix = only(dated({ invoiceDate: '2026-12-08', goodsReceivedDate: '2026-12-01' }));
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['invoice date', 'Invoice date 8 Dec 2026']]);
  });

  it.each([
    ['received on the invoice date', { invoiceDate: '2026-05-02', goodsReceivedDate: '2026-05-02' }],
    ['received after the invoice', { invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02' }],
    ['an invoice dated in the future', { invoiceDate: '2026-12-20', goodsReceivedDate: '2026-12-01' }],
    ['no received date', { invoiceDate: '2026-05-01', goodsReceivedDate: '' }],
  ])('offers nothing for %s', (_label, overrides) => {
    expect(dated(overrides)).toEqual([]);
  });

  it('formats a date without a time zone shift', () => {
    expect(formatFixDate('2026-01-01')).toBe('1 Jan 2026');
    expect(formatFixDate('2026-12-31')).toBe('31 Dec 2026');
  });
});

describe('applying a fix through the review', () => {
  const batchInput = () => input({ lines: [{ line: line(), flags: ['independent_read_disagrees_batchNumber=B12A46'] }] });
  const batch = () => only(suggestedFixes(batchInput()));

  it('offers a choice only while it would change what the cell shows', () => {
    const fix = batch();
    const state = stateOf(batchInput());
    expect(offeredChoices(state, fix)).toEqual([1]);
    const second = choose(state, fix, 1);
    expect(second.lines[0].batchNumber).toBe('B12A46');
    expect(offeredChoices(second, fix)).toEqual([]);
    const typed = act(state, { type: 'edit', ref: { row: 'line-a', field: 'batchNumber' }, value: 'B12A46' });
    expect(offeredChoices(typed, fix)).toEqual([]);
    const edited = act(state, { type: 'edit', ref: { row: 'line-a', field: 'batchNumber' }, value: 'B99' });
    expect(offeredChoices(edited, fix)).toEqual([1]);
  });

  it('changes nothing for a choice that is the bill value or does not exist', () => {
    const state = stateOf(batchInput());
    expect(choose(state, batch(), 0)).toBe(state);
    expect(choose(state, batch(), 5)).toBe(state);
  });

  it('lands each applied choice where it belongs', () => {
    const given = input({
      printedAmounts: { netPayable: 1120.4 }, headerFlags: ['independent_read_disagrees_invoiceNumber=APX-009', 'learned_distributor_needs_confirmation'],
      headerLearned: [learnedCorrection({ field: 'distributorName', from: 'APEX', to: 'Apex Distributors', restore: { distributorName: 'APEX' }, applied: { distributorName: 'Apex Distributors' } })],
      lines: [{ line: line(), flags: ['independent_read_disagrees_batchNumber=B12A46'] }],
    });
    const fixes = suggestedFixes(given);
    expect(fixes.map(fix => fix.id)).toEqual(['header:distributorName:learned', 'header:invoiceNumber', 'header:rounding', 'line-a:batchNumber']);
    const applied = fixes.reduce((state, fix) => choose(state, fix, fix.choices.length - 1), stateOf(given));
    expect(applied.header).toMatchObject({ distributorName: 'APEX', invoiceNumber: 'APX-009', rounding: '0.4' });
    expect(applied.lines[0].batchNumber).toBe('B12A46');
    expect(applied.printed.header.netPayable).toBe('1120.4');
  });

  it('records a second read of the net payable as the printed amount, and leaves the header and lines alone', () => {
    const given = input({ printedAmounts: { netPayable: 1120 }, headerFlags: ['independent_read_disagrees_netPayable=1150'], suppliers: [] });
    const fixes = suggestedFixes(given);
    expect(fixes.map(fix => fix.id)).toEqual(['header:netPayable', 'header:new-supplier']);
    const state = stateOf(given);
    const applied = fixes.reduce((next, fix) => choose(next, fix, fix.choices.length - 1), state);
    expect(applied.printed.header.netPayable).toBe('1150');
    expect(applied.header).toEqual(state.header);
    expect(applied.lines).toEqual(state.lines);
  });

  it('offers a new supplier as a save that the server makes, not as a change to the table', () => {
    const given = input({ suppliers: [] });
    const fix = only(suggestedFixes(given));
    expect(patchOf(fix, 0)).toEqual({ target: 'new-supplier', name: 'Apex Distributors', gstNumber: GSTIN });
    const state = stateOf(given);
    expect(offeredChoices(state, fix)).toEqual([0]);
    expect(choose(state, fix, 0).header).toEqual(state.header);
  });
});

describe('suggested fixes: GSTIN check digit', () => {
  const VALID = '36AERFS5763B1ZO';
  const MISREAD = '36AERFS5763B1Z0';
  const gstinRead = (billValue: string, secondRead: string) => suggestedFixes(input({
    header: header({ distributorName: 'Sidac Pharma', distributorGstin: billValue }),
    headerFlags: [`independent_read_disagrees_distributorGstin=${secondRead}`], suppliers: [],
  }));

  it('offers to confirm the bill GSTIN when only it passes the check digit, and still offers to save the supplier', () => {
    const fixes = gstinRead(VALID, MISREAD);
    const gstin = fixes.find(fix => fix.id === 'header:distributorGstin')!;
    expect(gstin).toMatchObject({ notes: [`Second read ${MISREAD} fails the GSTIN check`], check: { scope: 'header', field: 'distributorGstin' } });
    expect(gstin.choices).toEqual([{ source: 'bill', text: VALID, patch: null }]);
    expect(fixes.find(fix => fix.id === 'header:new-supplier')?.choices[0].patch).toEqual({ target: 'new-supplier', name: 'Sidac Pharma', gstNumber: VALID });
  });

  it('notes that the bill value fails when only the second read passes the check digit', () => {
    const fixes = gstinRead(MISREAD, VALID);
    const gstin = only(fixes);
    expect(gstin).toMatchObject({ notes: ['Bill value fails the GSTIN check'] });
    expect(patchOf(gstin, 1)).toEqual({ target: 'header', values: { distributorGstin: VALID } });
  });

  it('offers both reads with no note when both or neither pass', () => {
    expect(only(gstinRead(GSTIN, OTHER_GSTIN)).notes).toEqual([]);
    expect(gstinRead(FAILS_CHECK, ALSO_FAILS_CHECK).find(fix => fix.id === 'header:distributorGstin')?.notes).toEqual([]);
  });

  it('saves a new supplier under the one look-alike GSTIN that passes, when both reads fail the check', () => {
    const fix = only(suggestedFixes(input({ header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), suppliers: [] })));
    expect(fix).toMatchObject({ id: 'header:new-supplier', notes: ['Not in saved suppliers', `Bill reads ${MISREAD}, which fails the GSTIN check`] });
    expect(fix.choices[0].text).toBe(`Save Sidac Pharma · ${VALID} as a new supplier`);
    expect(patchOf(fix, 0)).toEqual({ target: 'new-supplier', name: 'Sidac Pharma', gstNumber: VALID });
  });

  it('offers the saved supplier whose GSTIN the look-alike swap matches', () => {
    const fix = only(suggestedFixes(input({ header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), suppliers: [{ id: 's1', name: 'Sidac Pharma Pvt Ltd', gstNumber: VALID }] })));
    expect(fix).toMatchObject({ id: 'header:supplier', notes: [`Bill reads ${MISREAD}, which fails the GSTIN check`] });
    expect(fix.choices.map(choice => choice.text)).toEqual([`Sidac Pharma · ${MISREAD}`, `Sidac Pharma Pvt Ltd · ${VALID}`]);
  });

  it('corrects the GSTIN on its own when no supplier row carries it', () => {
    const fix = only(suggestedFixes(input({ header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), suppliers: null })));
    expect(fix).toMatchObject({ id: 'header:distributorGstin', covers: ['header:distributorGstin'] });
    expect(fix.choices).toEqual([{ source: 'check digit', text: VALID, patch: { target: 'header', values: { distributorGstin: VALID } } }]);
  });

  describe('a supplier whose GSTIN fails the check digit', () => {
    const billed = (gstin: string, overrides: Partial<SuggestedFixInput> = {}) =>
      suggestedFixes(input({ header: header({ distributorName: 'Apex Medical Agencies', distributorGstin: gstin }), suppliers: [], ...overrides }));

    it('is not offered as a new supplier, and the review says the GSTIN fails the check', () => {
      const fix = only(billed(FAILS_CHECK));
      expect(fix).toMatchObject({
        id: 'header:gstin-check', where: 'Bill', what: 'Supplier GSTIN', choices: [], target: 'distributor-gstin',
        notes: [`Bill reads ${FAILS_CHECK}, which fails the GSTIN check`, 'Correct it against the bill to save this supplier'],
      });
      expect(offeredChoices(stateOf(input({ header: header({ distributorName: 'Apex Medical Agencies', distributorGstin: FAILS_CHECK }), suppliers: [] })), fix)).toEqual([]);
    });

    it('is offered again once the GSTIN passes the check', () => {
      expect(only(billed(GSTIN)).id).toBe('header:new-supplier');
      expect(billed(FAILS_CHECK).map(fix => fix.id)).not.toContain('header:new-supplier');
    });

    it('is not flagged for a GSTIN that is not even in the GSTIN format, or when saving a supplier is not allowed', () => {
      expect(billed('UNREADABLE')).toEqual([]);
      expect(billed(FAILS_CHECK, { canSaveSupplier: false })).toEqual([]);
      expect(billed(FAILS_CHECK, { suppliers: null })).toEqual([]);
    });

    it('offers the printed GSTIN of the bill whose O was scanned for a Q, never the misread one', () => {
      const fix = only(billed('36ABOAA7391K1Z0'));
      expect(fix).toMatchObject({ id: 'header:new-supplier', notes: ['Not in saved suppliers', 'Bill reads 36ABOAA7391K1Z0, which fails the GSTIN check'] });
      expect(fix.choices[0]).toMatchObject({ text: 'Save Apex Medical Agencies · 36ABQAA7391K1Z0 as a new supplier', patch: { target: 'new-supplier', name: 'Apex Medical Agencies', gstNumber: '36ABQAA7391K1Z0' } });
    });

    it('offers nothing to save when two look-alike swaps both pass the check', () => {
      const fixes = billed('36BBQQN7788D8ZQ');
      expect(fixes.map(fix => fix.id)).toEqual(['header:gstin-check']);
    });

    it('never offers to save a new supplier whose GSTIN fails the check, whichever choice is picked', () => {
      const saved: string[] = [];
      for (const gstin of [FAILS_CHECK, '36ABOAA7391K1Z0', '36BBQQN7788D8ZQ', GSTIN]) {
        for (const fix of billed(gstin)) {
          for (const choice of fix.choices) if (choice.patch?.target === 'new-supplier') saved.push(choice.patch.gstNumber);
        }
      }
      expect(saved).toEqual(['36ABQAA7391K1Z0', GSTIN]);
      expect(saved.every(gstinValid)).toBe(true);
    });
  });

  it('suggests nothing for a GSTIN no single look-alike swap fixes', () => {
    expect(suggestedFixes(input({ header: header({ distributorGstin: FAILS_CHECK }), suppliers: null }))).toEqual([]);
  });
});

describe('suggested fixes: stock unit', () => {
  const unitInput = (...lines: Partial<LineForm>[]) => input({
    lines: lines.map((overrides, index) => ({ line: line({ localId: `line-${index}`, packUnitType: '', ...overrides }), flags: [] })),
  });
  const unitFixes = (...lines: Partial<LineForm>[]) => suggestedFixes(unitInput(...lines)).filter(fix => fix.what === 'Stock unit');

  it('offers one unit for every line it fits, read from the product and pack', () => {
    const cream = { productName: 'MAXRICH YU CREAM', packSize: '100 G' };
    const fix = only(unitFixes(cream, cream, cream, cream));
    expect(fix).toMatchObject({ where: 'Lines 1–4', target: 'line-0-unit', covers: ['line-0:packUnitType', 'line-1:packUnitType', 'line-2:packUnitType', 'line-3:packUnitType'] });
    expect(fix.choices.map(choice => choice.text)).toEqual(['Tube']);
    const state = stateOf(unitInput(cream, cream, cream, cream));
    expect(isBillWide(state, fix)).toBe(true);
    expect(unitsOf(choose(state, fix, 0))).toEqual(['Tube', 'Tube', 'Tube', 'Tube']);
    expect(unitsOf(act(state, { type: 'pickBillWide', fix, choice: 0 }, { type: 'pickBillWide', fix, choice: null }))).toEqual(['', '', '', '']);
  });

  it.each([
    ['REGA-NP SERUM', '30ML', 'Bottle'], ['Azithral 500', '3S', 'Strip'], ['Dolo 650 Tablet', '15', 'Strip'], ['Calamine Lotion', '100 ml', 'Bottle'],
    ['Sunscreen SPF 50', '50 GM', 'Tube'], ['Kojic Acid', '15g', 'Tube'], ['Clobetasol', '30 GMS', 'Tube'], ['Minoxidil 5%', '60 MLS', 'Bottle'],
    ['Kojic Soap', '75 G', 'Piece'], ['Gel Face Wash', '100 ML', 'Bottle'], ['Hydrocortisone Cream', '15 G', 'Tube'],
  ])('reads %s %s as %s', (productName, packSize, unit) => {
    expect(only(unitFixes({ productName, packSize })).choices[0].text).toBe(unit);
  });

  it.each([
    ['Moisturising Cream', '100 ML'], ['Ceftriaxone Injection', '1 G'], ['Calcium Tablet', '1 G'], ['Folitrax 5MG', '10'], ['Vitamin D3 Sachet', '1 KG'],
  ])('offers no unit for %s %s, where the hints disagree or say nothing', (productName, packSize) => {
    expect(unitFixes({ productName, packSize })).toEqual([]);
  });

  it('offers the unit the scan judged most likely, which staff can pick or change', () => {
    const fixes = unitFixes(
      { productName: 'Moisturising Cream', packSize: '100 ML', likelyPackUnitType: 'Bottle' },
      { productName: 'Ceftriaxone Injection', packSize: '1 G', likelyPackUnitType: 'Vial' },
      { productName: 'Lacto Calamine', packSize: '120 ML', likelyPackUnitType: 'Bottle' },
      { productName: 'Hydrocortisone Cream', packSize: '15 G' },
    );
    expect(fixes.map(fix => [fix.where, fix.choices[0].source, fix.choices[0].text])).toEqual([
      ['Lines 1, 3', 'scan', 'Bottle'], ['Line 2', 'scan', 'Vial'], ['Line 4', 'pack', 'Tube'],
    ]);
    const state = stateOf(unitInput(
      { productName: 'Moisturising Cream', packSize: '100 ML', likelyPackUnitType: 'Bottle' },
      { productName: 'Ceftriaxone Injection', packSize: '1 G', likelyPackUnitType: 'Vial' },
      { productName: 'Lacto Calamine', packSize: '120 ML', likelyPackUnitType: 'Bottle' },
      { productName: 'Hydrocortisone Cream', packSize: '15 G' },
    ));
    expect(unitsOf(choose(state, fixes[0], 0))).toEqual(['Bottle', '', 'Bottle', '']);
  });

  it.each([
    ['Ceftriaxone Injection', '1 VIAL', '', 'Ampoule', 'Vial'], ['Minoxidil 5%', 'BOTTLE 60 ML', '', 'Tube', 'Bottle'],
    ['Dolo 650 Tablet', '15', 'TAB', 'Strip', 'Strip'],
  ])('lets %s %s %s on the bill outrank the scan judgement', (productName, packSize, packUnitType, likelyPackUnitType, unit) => {
    expect(unitFixes({ productName, packSize, packUnitType, likelyPackUnitType }).map(fix => [fix.choices[0].source, fix.choices[0].text]))
      .toEqual([['pack', unit]]);
  });

  it('offers the scan judgement when the printed package word agrees', () => {
    expect(only(unitFixes({ productName: 'Ceftriaxone Injection', packSize: '1 VIAL', likelyPackUnitType: 'Vial' })).choices.map(choice => [choice.source, choice.text])).toEqual([['scan', 'Vial']]);
  });

  it.each([['BOX OF 10 VIALS', 'Box'], ['KIT OF 1 VIAL AND 1 SYRINGE', 'Vial']])('offers the scan judgement when %s names more than one package', (packSize, likelyPackUnitType) => {
    expect(unitFixes({ productName: 'Ceftriaxone Injection', packSize, likelyPackUnitType }).map(fix => [fix.choices[0].source, fix.choices[0].text]))
      .toEqual([['scan', likelyPackUnitType]]);
  });

  it('infers no unit from a pack size that names an outer and an inner package', () => {
    expect(unitFixes({ productName: 'Ceftriaxone Injection', packSize: 'BOX OF 10 VIALS' })).toEqual([]);
  });

  it('puts the units back as read when a grouped pick is undone, and applies nothing to the lines left once one has a unit', () => {
    const lotion = { productName: 'Lacto Calamine', packSize: '120 ML', likelyPackUnitType: 'Bottle' };
    const state = stateOf(unitInput(lotion, lotion, lotion));
    const [group] = unitFixes(lotion, lotion, lotion);
    const picked = act(state, { type: 'pickBillWide', fix: group, choice: 0 });
    expect(unitsOf(picked)).toEqual(['Bottle', 'Bottle', 'Bottle']);
    const undone = act(picked, { type: 'pickBillWide', fix: group, choice: null });
    expect(unitsOf(undone)).toEqual(['', '', '']);
    const [rest] = unitFixes({ ...lotion, packUnitType: 'Tube' }, lotion, lotion);
    expect(rest.where).toBe('Lines 2–3');
    expect(offeredChoices(undone, rest)).toEqual([0]);
  });

  it('keeps a pick on grouped units from reaching a line that joins later', () => {
    const serum = { productName: 'REGA-NP SERUM', packSize: '30ML' };
    const [alone] = unitFixes(serum, { productName: 'Folitrax 5MG', packSize: '10' });
    const [grown] = unitFixes(serum, serum);
    expect(grown.where).toBe('Lines 1–2');
    const state = stateOf(unitInput(serum, serum));
    const picked = choose(state, alone, 0);
    expect(unitsOf(picked)).toEqual(['Bottle', '']);
    expect(offeredChoices(picked, grown)).toEqual([0]);
    expect(unitsOf(choose(picked, grown, 0))).toEqual(['Bottle', 'Bottle']);
  });

  it.each(['productName', 'packSize'])('holds the unit while the %s second read is open', field => {
    const fixes = suggestedFixes(input({ lines: [{ line: line({ localId: 'line-0', packUnitType: '', productName: 'Lacto Calamine', packSize: '120 ML', likelyPackUnitType: 'Bottle' }), flags: [`independent_read_disagrees_${field}=X`] }] }));
    expect(fixes.filter(fix => fix.what === 'Stock unit')).toEqual([]);
  });

  it('ignores a scan judgement that is not a stock unit, and any line whose bill prints a unit', () => {
    expect(unitFixes({ productName: 'Dolo 650 Tablet', packSize: '15', likelyPackUnitType: 'Tablet' })
      .map(fix => [fix.choices[0].source, fix.choices[0].text])).toEqual([['pack', 'Strip']]);
    expect(unitFixes({ productName: 'Kojic Cream', packSize: '30 G', packUnitType: 'Tube', likelyPackUnitType: 'Bottle' })).toEqual([]);
  });

  it('splits lines by unit and leaves injections and known units alone', () => {
    const fixes = unitFixes({ productName: 'REGA-NP SERUM', packSize: '30ML' }, { productName: 'Ceftriaxone Injection', packSize: '1 G' }, { productName: 'Hydrocortisone Cream', packSize: '15 G' }, { productName: 'Dolo 650 Tablet', packSize: '15', packUnitType: 'Strip' });
    expect(fixes.map(fix => [fix.where, fix.choices[0].text])).toEqual([['Line 1', 'Bottle'], ['Line 3', 'Tube']]);
  });
});

describe('suggested fixes: payment terms', () => {
  const credit = (supplier: Partial<SavedSupplier> | null, overrides: Partial<HeaderForm> = {}) => suggestedFixes(input({
    header: header({ billType: 'CREDIT', invoiceDate: '2026-12-03', goodsReceivedDate: '2026-12-04', ...overrides }),
    suppliers: supplier ? [{ id: 's1', name: 'Apex Distributors', gstNumber: GSTIN, ...supplier }] : [],
    canSaveSupplier: false,
  })).find(fix => fix.id === 'header:dueDate');

  it('offers the due date from the credit days of the saved supplier on the bill', () => {
    const fix = credit({ creditDays: 45 })!;
    expect(fix).toMatchObject({ what: 'Payment', notes: ['Apex Distributors: 45 days credit'], covers: ['header:dueDate'], target: 'due-date' });
    expect(fix.choices.map(choice => [choice.source, choice.text, choice.patch])).toEqual([
      ['credit', 'Due 17 Jan 2027', { target: 'header', values: { dueDate: '2027-01-17' } }],
      ['cash', 'No due date', { target: 'header', values: { billType: 'CASH', dueDate: '' } }],
    ]);
  });

  it('uses the invoice date for a supplier with no credit', () => {
    expect(credit({ creditDays: 0 })!.choices[0].patch).toEqual({ target: 'header', values: { dueDate: '2026-12-03' } });
  });

  it('suggests the credit days of a saved supplier matched by name alone', () => {
    const fix = credit({ creditDays: 30, gstNumber: OTHER_GSTIN })!;
    expect(fix).toMatchObject({ notes: ['Apex Distributors: 30 days credit'] });
    expect(fix.choices[0].text).toBe('Due 2 Jan 2027');
  });

  it('suggests 30 days for a supplier not saved yet', () => {
    const fix = credit(null)!;
    expect(fix).toMatchObject({ notes: ['30 days credit by default'] });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['credit', 'Due 2 Jan 2027'], ['cash', 'No due date']]);
  });

  it('uses 30 days for a saved supplier whose list entry has no credit days', () => {
    expect(credit({})!).toMatchObject({ notes: ['Apex Distributors: 30 days credit'] });
  });

  it.each<[string, Partial<HeaderForm>]>([
    ['a cash bill', { billType: 'CASH' }], ['a credit bill with a due date', { dueDate: '2027-01-02' }], ['a credit bill with no invoice date', { invoiceDate: '' }],
  ])('offers nothing for %s', (_, overrides) => {
    expect(credit({ creditDays: 30 }, overrides)).toBeUndefined();
  });
});

describe('suggested fixes that wait for another pick', () => {
  it('offers no round-off while a quantity or rate second read is unpicked, since either changes the lines', () => {
    const fixes = suggestedFixes(input({ printedAmounts: { netPayable: 1120.4 }, lines: [{ line: line(), flags: ['independent_read_disagrees_purchaseRate=100.04'] }] }));
    expect(fixes.map(fix => fix.id)).toEqual(['line-a:purchaseRate']);
  });

  it('offers no due date or goods date while the invoice date is undecided', () => {
    const fixes = suggestedFixes(input({
      header: header({ billType: 'CREDIT', invoiceDate: '2026-12-03', goodsReceivedDate: '2026-12-01' }), headerFlags: ['independent_read_disagrees_invoiceDate=2026-12-08'],
    }));
    expect(fixes.map(fix => fix.id)).toEqual(['header:invoiceDate']);
  });

  it.each([
    ['quantity', 'independent_read_disagrees_quantityPurchased'], ['rate', 'independent_read_disagrees_purchaseRate'],
    ['rate', 'independent_read_disagrees_purchaseRate=abc'], ['rate', 'independent_read_disagrees_purchaseRate=100'],
  ])('offers no round-off while an unreadable or matching %s read is still open (%s)', (_, flag) => {
    const fixes = suggestedFixes(input({ printedAmounts: { netPayable: 1120.4 }, lines: [{ line: line(), flags: [flag] }] }));
    expect(fixes.map(fix => fix.id)).not.toContain('header:rounding');
  });

  it('offers no round-off while the net payable read is still open', () => {
    const fixes = suggestedFixes(input({ printedAmounts: { netPayable: 1120.4 }, headerFlags: ['independent_read_disagrees_netPayable'] }));
    expect(fixes.map(fix => fix.id)).not.toContain('header:rounding');
  });

  it.each(['independent_read_disagrees_invoiceDate', 'independent_read_disagrees_invoiceDate=31-02-2026'])(
    'offers no due date or goods date while an unreadable invoice date read is still open (%s)', (flag) => {
      const fixes = suggestedFixes(input({
        header: header({ billType: 'CREDIT', invoiceDate: '2026-12-03', goodsReceivedDate: '2026-12-01' }), headerFlags: [flag],
        suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: GSTIN, creditDays: 30 }],
      }));
      expect(fixes.map(fix => fix.id)).not.toEqual(expect.arrayContaining(['header:dueDate']));
      expect(fixes.map(fix => fix.id)).not.toContain('header:goodsReceivedDate');
    });
});

describe('suggested fixes: evidence noted beside a choice', () => {
  it('notes a product match whose saved maker differs from the bill', () => {
    const fix = only(suggestedFixes(input({
      catalogue: [{ localId: 'line-a', lineIndex: 0, name: 'REGA NP SERUM', resolution: { state: 'missing' } }],
      masterMatches: [{ lineIndex: 0, ocr: {}, recommendedAction: 'REVIEW_MATCHES', candidates: [{ drug: { id: 'rega', name: 'REGA-NP SERUM', price: 559, manufacturerName: 'Zenith Labs', packSizeLabel: '60 ml' }, score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'] }] } as unknown as MasterMatch],
    })));
    expect(fix).toMatchObject({ notes: ['Product names differ', 'Maker differs: Alembic on the bill, Zenith Labs saved'] });
  });

  it('notes a saved supplier found through a look-alike GSTIN whose name differs from the bill', () => {
    const fixes = suggestedFixes(input({ header: header({ billType: 'CREDIT', distributorName: 'Northside Medical', distributorGstin: '36AERFS5763B1Z0', goodsReceivedDate: '2026-05-01' }), suppliers: [{ id: 's1', name: 'Sidac Pharma', gstNumber: '36AERFS5763B1ZO', creditDays: 21 }] }));
    expect(fixes.find(fix => fix.id === 'header:supplier')).toMatchObject({ notes: ['Bill reads 36AERFS5763B1Z0, which fails the GSTIN check', 'Supplier names differ'] });
    expect(fixes.find(fix => fix.id === 'header:dueDate')).toMatchObject({ notes: ['Sidac Pharma: 21 days credit'] });
  });

  it.each([
    ['Hand Sanitizer Gel', '100 ML Bottle', 'Bottle'], ['Clobetasol Cream', '1 Tube of 30 G', 'Tube'],
  ])('takes the unit printed in the pack of %s over the product-name hint', (productName, packSize, unit) => {
    const fixes = suggestedFixes(input({ lines: [{ line: line({ productName, packSize, packUnitType: '' }), flags: [] }] }));
    expect(only(fixes).choices[0].text).toBe(unit);
  });

  it('suggests no unit when the product name and pack point to different units', () => {
    expect(suggestedFixes(input({ lines: [{ line: line({ productName: 'Moisturising Cream', packSize: '100 ML', packUnitType: '' }), flags: [] }] }))).toEqual([]);
  });
});

describe('suggested fixes: a bill that prints one combined GST rate', () => {
  const untaxed = (localId: string, quantityPurchased: string) =>
    line({ localId, quantityPurchased, purchaseRate: '100', cgstPercent: '0', sgstPercent: '0', igstPercent: '0' });
  const threeLines = () => [untaxed('line-a', '10'), untaxed('line-b', '20'), untaxed('line-c', '5')];
  const printed = (overrides: Record<string, unknown> = {}) => ({
    taxableAmount: 3500, totalGst: 630, totalCgst: 0, totalSgst: 0, totalIgst: 0,
    items: [{ taxableAmount: 1000, gstAmount: 0, lineTotal: 1180 }, { taxableAmount: 2000, gstAmount: 0, lineTotal: 2360 }, { taxableAmount: 500, gstAmount: 0, lineTotal: 590 }],
    ...overrides,
  });
  const combined = (overrides: Partial<SuggestedFixInput> = {}) => suggestedFixes(input({
    lines: threeLines().map(entry => ({ line: entry, flags: [] })), printedAmounts: printed(),
    totals: { taxableAmount: 3500, totalGst: 0, tcsAmount: 0, rounding: 0 }, ...overrides,
  }));
  const stateWith = (amounts: Record<string, unknown> = printed()) => stateOf(input({ lines: threeLines().map(entry => ({ line: entry, flags: [] })), printedAmounts: amounts }));
  const rates = (state: ReviewState) => state.lines.map(({ cgstPercent, sgstPercent, igstPercent }) => [cgstPercent, sgstPercent, igstPercent]);
  const printedGst = (state: ReviewState) => Object.values(state.printed.lines).map(entry => entry.gstAmount);

  it('offers the two GST splits for every line', () => {
    const fix = only(combined());
    expect(fix).toMatchObject({ where: 'Lines 1–3', what: 'GST rate' });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['same state', 'CGST 9% + SGST 9%'], ['other state', 'IGST 18%']]);
    expect(fix.notes).toEqual([
      'Bill reads 0% on every line; printed GST total ₹630.00 is 18% of taxable ₹3,500.00',
      'Supplier GSTIN state 36',
      'Line GST and CGST/SGST amounts the bill does not print are left blank',
    ]);
    const state = stateWith();
    expect(isBillWide(state, fix)).toBe(true);
    expect(offeredChoices(state, fix)).toEqual([0, 1]);
    expect(rates(state)).toEqual([['0', '0', '0'], ['0', '0', '0'], ['0', '0', '0']]);
  });

  it('sets the halves on every line and leaves the unprinted GST amounts blank, not 0', () => {
    const fix = only(combined());
    const before = stateWith();
    const applied = choose(before, fix, 0);
    expect(rates(applied)).toEqual([['9', '9', '0'], ['9', '9', '0'], ['9', '9', '0']]);
    expect(applied.printed.header).toMatchObject({ totalCgst: null, totalSgst: null, totalIgst: null, totalGst: '630', taxableAmount: '3500' });
    expect(Object.values(applied.printed.lines).map(({ gstAmount, lineTotal, taxableAmount }) => [gstAmount, lineTotal, taxableAmount]))
      .toEqual([[null, '1180', '1000'], [null, '2360', '2000'], [null, '590', '500']]);
    expect(printedGst(before)).toEqual(['0', '0', '0']);
    expect(offeredChoices(applied, fix)).toEqual([1]);
  });

  it('waits to judge a printed line total until the GST rate is settled', () => {
    const discounted = line({ quantityPurchased: '1', purchaseRate: '100', discountPercent: '5', cgstPercent: '0', sgstPercent: '0', igstPercent: '0' });
    const fixes = suggestedFixes(input({
      lines: [{ line: discounted, flags: [] }],
      printedAmounts: { taxableAmount: 95, totalGst: 4.75, totalCgst: 0, totalSgst: 0, totalIgst: 0, items: [{ taxableAmount: 95, gstAmount: 0, lineTotal: 100 }] },
      totals: { taxableAmount: 95, totalGst: 0, tcsAmount: 0, rounding: 0 },
    }));
    expect(fixes.map(fix => fix.id)).toEqual(['lines:gst-rate']);
  });

  it('offers no rounding worked out from zero GST while the GST rate is open', () => {
    const small = line({ quantityPurchased: '1', purchaseRate: '25', cgstPercent: '0', sgstPercent: '0', igstPercent: '0' });
    const fixes = suggestedFixes(input({
      lines: [{ line: small, flags: [] }],
      printedAmounts: { taxableAmount: 25, totalGst: 1.25, totalCgst: 0, totalSgst: 0, totalIgst: 0, netPayable: 26, items: [{ taxableAmount: 25, gstAmount: 0 }] },
      totals: { taxableAmount: 25, totalGst: 0, tcsAmount: 0, rounding: 0 },
    }));
    expect(fixes.map(fix => fix.id)).toEqual(['lines:gst-rate']);
  });

  it('offers only the splits whose per-line rounded GST still matches the printed total', () => {
    const lines = Array.from({ length: 61 }, (_, index) =>
      line({ localId: `line-${index}`, quantityPurchased: '1', purchaseRate: '100.5', cgstPercent: '0', sgstPercent: '0', igstPercent: '0' }));
    const fix = only(suggestedFixes(input({
      lines: lines.map(entry => ({ line: entry, flags: [] })),
      printedAmounts: { taxableAmount: 6130.5, totalGst: 1103, totalCgst: 0, totalSgst: 0, totalIgst: 0, items: [] },
      totals: { taxableAmount: 6130.5, totalGst: 0, tcsAmount: 0, rounding: 0 },
    })));
    expect(fix.choices.map(choice => choice.source)).toEqual(['other state']);
  });

  it.each([
    ['exactly Rs 1.00', 32.2, ['same state', 'other state']],
    ['Rs 1.01', 32.21, ['other state']],
  ])('compares a split with the printed GST in whole paise: a split %s away', (_label, totalGst, expected) => {
    const lines = Array.from({ length: 104 }, (_, index) =>
      line({ localId: `line-${index}`, quantityPurchased: '1', purchaseRate: '1.72', cgstPercent: '0', sgstPercent: '0', igstPercent: '0' }));
    const fix = only(suggestedFixes(input({
      lines: lines.map(entry => ({ line: entry, flags: [] })),
      printedAmounts: { taxableAmount: 178.88, totalGst, totalCgst: 0, totalSgst: 0, totalIgst: 0, items: [] },
      totals: { taxableAmount: 178.88, totalGst: 0, tcsAmount: 0, rounding: 0 },
    })));
    expect(fix.choices.map(choice => choice.source)).toEqual(expected);
  });

  it('sets IGST on every line for a supplier in another state', () => {
    const fix = only(combined());
    expect(rates(choose(stateWith(), fix, 1))).toEqual([['0', '0', '18'], ['0', '0', '18'], ['0', '0', '18']]);
  });

  it('keeps a GST amount the bill does print as read', () => {
    const amounts = printed({ items: [{ taxableAmount: 1000, gstAmount: 180, lineTotal: 1180 }, { taxableAmount: 2000, gstAmount: 0, lineTotal: 2360 }, { taxableAmount: 500, lineTotal: 590 }] });
    const fix = only(combined({ printedAmounts: amounts }));
    expect(printedGst(choose(stateWith(amounts), fix, 0))).toEqual(['180', null, null]);
  });

  it('undoes a pick, putting back the rates and the printed line amounts as read', () => {
    const fix = only(combined());
    const before = stateWith();
    const undone = act(before, { type: 'pickBillWide', fix, choice: 1 }, { type: 'pickBillWide', fix, choice: null });
    expect(rates(undone)).toEqual(rates(before));
    expect(undone.printed.lines).toEqual(before.printed.lines);
  });

  it('undoes a pick, putting back the printed CGST, SGST and IGST totals as read', () => {
    const fix = only(combined());
    const before = stateWith();
    const undone = act(before, { type: 'pickBillWide', fix, choice: 0 }, { type: 'pickBillWide', fix, choice: null });
    expect(undone.printed.header).toEqual(before.printed.header);
  });

  it.each([
    ['the lines carry two rates', { lines: [untaxed('line-a', '10'), untaxed('line-b', '10')], printed: { totalGst: 230, items: [] }, taxable: 2000 }],
    ['more than one slab fits', { lines: [line({ quantityPurchased: '1', purchaseRate: '10', cgstPercent: '0', sgstPercent: '0' })], printed: { totalGst: 1.5, items: [] }, taxable: 10 }],
    ['the bill is zero-rated', { lines: threeLines(), printed: { totalGst: 0 }, taxable: 3500 }],
    ['a line already has a rate', { lines: [...threeLines().slice(0, 2), line({ localId: 'line-c', quantityPurchased: '5', cgstPercent: '9', sgstPercent: '9' })], printed: {}, taxable: 3500 }],
    ['the bill prints a CGST amount', { lines: threeLines(), printed: { totalCgst: 315 }, taxable: 3500 }],
  ])('offers no GST fix when %s', (_, { lines, printed: over, taxable }) => {
    const fixes = suggestedFixes(input({ lines: lines.map(entry => ({ line: entry, flags: [] })), printedAmounts: printed(over), totals: { taxableAmount: taxable, totalGst: 0, tcsAmount: 0, rounding: 0 } }));
    expect(fixes.filter(fix => fix.what === 'GST rate')).toEqual([]);
  });

  it('offers no GST fix while a second read on a rate is open', () => {
    const fixes = combined({ lines: threeLines().map((entry, index) => ({ line: entry, flags: index ? [] : ['independent_read_disagrees_purchaseRate=110'] })) });
    expect(fixes.filter(fix => fix.what === 'GST rate')).toEqual([]);
  });
});

describe('suggested fixes: a line total read from the product value column', () => {
  it.each([
    ['exactly Rs 1.00', '1', 0],
    ['Rs 1.01', '1.01', 1],
  ])('compares a printed line total with the calculated one in whole paise: %s away', (_label, schemeAmount, count) => {
    const entry = line({ quantityPurchased: '1', purchaseRate: '16.1', schemeAmount, cgstPercent: '0', sgstPercent: '0', igstPercent: '0' });
    const fixes = suggestedFixes(input({ lines: [{ line: entry, flags: [] }], printedAmounts: { items: [{ lineTotal: 16.1 }] } }));
    expect(fixes.filter(fix => fix.what === 'Line total')).toHaveLength(count);
  });

  const discounted = (overrides: Partial<LineForm> = {}) =>
    line({ quantityPurchased: '4', purchaseRate: '250', discountPercent: '10', cgstPercent: '6', sgstPercent: '6', ...overrides });
  const productValue = (entry: LineForm, lineTotal: number) => suggestedFixes(input({
    lines: [{ line: entry, flags: [] }], printedAmounts: { items: [{ taxableAmount: 900, gstAmount: 108, lineTotal }] },
  }));

  it('offers the bill value and the calculated total as not printed', () => {
    const fix = only(productValue(discounted(), 1000));
    expect(fix).toMatchObject({ where: 'Line 1', what: 'Line total', target: 'line-a-reported-lineTotal' });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['bill', '1,000.00'], ['calculated', '1,008.00 (not printed)']]);
    expect(fix.notes).toEqual(['1,000.00 = 4 × 250, the value before discount and GST']);
    expect(patchOf(fix, 0)).toBeNull();
  });

  it('marks only that line total not printed', () => {
    const entry = discounted();
    const given = input({ lines: [{ line: entry, flags: [] }], printedAmounts: { netPayable: 1008, items: [{ taxableAmount: 900, gstAmount: 108, lineTotal: 1000 }] } });
    const fix = only(suggestedFixes(given));
    const state = stateOf(given);
    const applied = choose(state, fix, 1);
    expect(applied.printed.lines['line-a']).toEqual({ taxableAmount: '900', gstAmount: '108', lineTotal: null });
    expect(applied.printed.header).toEqual(state.printed.header);
    expect(applied.lines).toEqual(state.lines);
    expect(applied.header).toEqual(state.header);
    expect(state.printed.lines['line-a'].lineTotal).toBe('1000');
  });

  it.each([
    ['the line has no discount and no GST', discounted({ discountPercent: '0', cgstPercent: '0', sgstPercent: '0' }), 1000],
    ['the bill total matches taxable plus GST', discounted(), 1008],
  ])('offers no line total fix when %s', (_, entry, lineTotal) => {
    expect(productValue(entry, lineTotal)).toEqual([]);
  });
});

describe('suggested fixes wait for the reviewer', () => {
  const VALID = '36AERFS5763B1ZO';
  const MISREAD = '36AERFS5763B1Z0';
  const product: MasterCandidate = { drug: { id: 'rega', name: 'REGA-NP SERUM', price: 559, manufacturerName: 'Rega Pharma', packSizeLabel: '60 ml' }, score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'] };
  const learnedSupplier = learnedCorrection({ field: 'distributorName', from: 'APEX DIST', to: 'Apex Distributors', restore: { distributorName: 'APEX DIST' }, applied: { distributorName: 'Apex Distributors' } });

  it.each<[string, Partial<SuggestedFixInput>]>([
    ['a learned product at APPLY tier', { lines: [{ line: line({ learnedCorrections: JSON.stringify([learnedCorrection()]) }), flags: ['learned_product_needs_confirmation'] }] }],
    ['a learned product at TRUSTED tier', { lines: [{ line: line({ learnedCorrections: JSON.stringify([learnedCorrection({ tier: 'TRUSTED' })]) }), flags: ['learned_product_needs_confirmation'] }] }],
    ['a learned supplier name', { headerFlags: ['learned_distributor_needs_confirmation'], headerLearned: [learnedSupplier] }],
    ['a product match that differs only in spelling', {
      lines: [{ line: line({ manufacturer: 'Rega Pharma Ltd' }), flags: [] }],
      catalogue: [{ localId: 'line-a', lineIndex: 0, name: 'REGA NP SERUM', resolution: { state: 'missing' } }],
      masterMatches: [{ lineIndex: 0, ocr: {}, candidates: [product], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'missing' } }],
    }],
    ['a saved supplier with the identical GSTIN', { suppliers: [{ id: 's1', name: 'Apex Distributors Pvt Ltd', gstNumber: GSTIN }] }],
    ['a round-off of at most Rs 1', { printedAmounts: { netPayable: 1120.4 } }],
    ['a bill GSTIN that passes when the second read fails', { header: header({ distributorName: 'Sidac Pharma', distributorGstin: VALID }), headerFlags: [`independent_read_disagrees_distributorGstin=${MISREAD}`], suppliers: [] }],
    ['a second-read GSTIN that passes when the bill fails', { header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), headerFlags: [`independent_read_disagrees_distributorGstin=${VALID}`], suppliers: [] }],
    ['the single look-alike GSTIN repair', { header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), suppliers: null }],
    ['a saved supplier reached through the look-alike GSTIN', { header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), suppliers: [{ id: 's1', name: 'Sidac Pharma Pvt Ltd', gstNumber: VALID }] }],
    ['a due date from the saved supplier credit days', {
      header: header({ billType: 'CREDIT', invoiceDate: '2026-12-03', goodsReceivedDate: '2026-12-04' }),
      suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: GSTIN, creditDays: 45 }], canSaveSupplier: false,
    }],
    ['the stock unit the scan judged most likely', { lines: [{ line: line({ packUnitType: '', productName: 'Ceftriaxone Injection', packSize: '1 VIAL', likelyPackUnitType: 'Vial' }), flags: [] }] }],
  ])('leaves %s for the reviewer to pick, so nothing applies on load', (_label, overrides) => {
    const given = input(overrides);
    const fixes = suggestedFixes(given);
    const state = stateOf(given);
    expect(fixes.length).toBeGreaterThan(0);
    expect(fixes.flatMap(fix => offeredChoices(state, fix)).length).toBeGreaterThan(0);
    expect(state.header).toEqual(given.header);
    expect(state.lines).toEqual(given.lines.map(entry => ({ ...entry.line, ocrFlags: '' })));
  });

  it('offers the scan judgement as one group, whether or not the pack names more than one package', () => {
    const fixes = suggestedFixes(input({
      lines: [
        { line: line({ localId: 'line-0', packUnitType: '', productName: 'Ceftriaxone Injection', packSize: '1 VIAL', likelyPackUnitType: 'Vial' }), flags: [] },
        { line: line({ localId: 'line-1', packUnitType: '', productName: 'Ceftriaxone Injection', packSize: 'KIT OF 1 VIAL AND 1 SYRINGE', likelyPackUnitType: 'Vial' }), flags: [] },
      ],
    }));
    expect(fixes.map(fix => [fix.where, fix.choices[0].source, fix.choices[0].text])).toEqual([['Lines 1–2', 'scan', 'Vial']]);
  });
});
