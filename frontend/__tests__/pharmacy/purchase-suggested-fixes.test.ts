import { appliedFixes, fixCoverage, fixKey, formatFixDate, pickedIndex, pickFix, planFixes, suggestedFixes, type SavedSupplier, type SuggestedFix, type SuggestedFixInput } from '@/lib/purchase-suggested-fixes';
import type { HeaderForm, LineForm, MasterCandidate, MasterMatch } from '@/lib/purchase-invoice-types';
import type { LearnedCorrection } from '@/lib/purchase-learning';
import { gstinValid } from '@/lib/gstin';
import { applyFixPlan, type FixedForm } from '@/components/pharmacy/purchase-fix-apply';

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

describe('suggested fixes: second read', () => {
  const read = (flag: string, overrides: Partial<LineForm> = {}) => suggestedFixes(input({ lines: [{ line: line(overrides), flags: [flag] }] }));

  it('offers the bill value and the second read for a line field, and starts with neither picked', () => {
    const fix = only(read('independent_read_disagrees_batchNumber=B12A46'));
    expect(fix).toMatchObject({ id: 'line-a:batchNumber', where: 'Line 1', what: 'Batch', preselect: null, target: 'line-a-batch', check: { scope: 'line-a', field: 'batchNumber' } });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['bill', 'B12A45'], ['second read', 'B12A46']]);
    expect(patchOf(fix, 0)).toBeNull();
    expect(patchOf(fix, 1)).toEqual({ target: 'line', localId: 'line-a', values: { batchNumber: 'B12A46' } });
  });

  it.each([
    ['productName', 'Azithral%20250%20Tablet', 'Azithral 250 Tablet'], ['hsnCode', '3005', '3005'], ['packSize', 'Strip%20of%2010', 'Strip of 10'],
    ['quantityPurchased', '12', '12'], ['freeQuantity', '2', '2'], ['mrp', '121.5', '121.5'], ['purchaseRate', '99', '99'],
  ])('offers the second read of %s', (field, encoded, value) => {
    const fix = only(read(`independent_read_disagrees_${field}=${encoded}`));
    expect(fix.preselect).toBeNull();
    expect(patchOf(fix, 1)).toEqual({ target: 'line', localId: 'line-a', values: { [field]: value } });
  });

  it('offers the expiry as one month and year, so one pick settles both reads', () => {
    const fix = only(suggestedFixes(input({ lines: [{ line: line(), flags: ['independent_read_disagrees_expiryMonth=11', 'independent_read_disagrees_expiryYear=2028'] }] })));
    expect(fix).toMatchObject({ id: 'line-a:expiry', what: 'Expiry', preselect: null, check: { scope: 'line-a', field: 'expiryMonth' }, target: 'line-a-expiry-month' });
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
    expect(fixes.map(fix => [fix.id, fix.what, fix.preselect])).toEqual([
      ['header:distributorGstin', 'Supplier GSTIN', null], ['header:invoiceNumber', 'Invoice number', null], ['header:invoiceDate', 'Invoice date', null], ['header:netPayable', 'Net payable', null],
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

  it('offers the learned value and the first read, and picks a learned product that is at APPLY tier', () => {
    const fix = only(learned(learnedCorrection(), 'learned_product_needs_confirmation'));
    expect(fix).toMatchObject({ id: 'line-a:productName:learned', where: 'Line 1', what: 'Product', preselect: 0, check: { scope: 'line-a', field: 'productName' } });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['learned', 'Azithral 500 Tablet'], ['first read', 'AZITHRAL 500']]);
    expect(patchOf(fix, 0)).toBeNull();
    expect(patchOf(fix, 1)).toMatchObject({ target: 'undo-learning', scope: 'line-a', correction: expect.objectContaining({ field: 'product', from: 'AZITHRAL 500' }) });
  });

  it('picks a trusted learned product and a learned supplier name', () => {
    expect(only(learned(learnedCorrection({ tier: 'TRUSTED' }), 'learned_product_needs_confirmation')).preselect).toBe(0);
    const supplier = suggestedFixes(input({
      headerFlags: ['learned_distributor_needs_confirmation'],
      headerLearned: [learnedCorrection({ field: 'distributorName', from: 'APEX DIST', to: 'Apex Distributors', restore: { distributorName: 'APEX DIST' }, applied: { distributorName: 'Apex Distributors' } })],
    }));
    expect(only(supplier)).toMatchObject({ id: 'header:distributorName:learned', where: 'Bill', what: 'Supplier', preselect: 0, check: { scope: 'header', field: 'distributorName' } });
  });

  it('leaves a learned manufacturer unpicked', () => {
    const fix = only(learned(learnedCorrection({ field: 'manufacturer', from: '', to: 'Alembic', restore: { manufacturer: '' }, applied: { manufacturer: 'Alembic' } }), 'learned_manufacturer_needs_confirmation'));
    expect(fix).toMatchObject({ what: 'Manufacturer', preselect: null });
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

  it('picks a match that differs only in the spelling of its name', () => {
    const fix = only(suggestedFixes(input({ lines: [{ line: line({ manufacturer: 'Rega Pharma Ltd' }), flags: [] }], catalogue: [row(0)], masterMatches: [match(0, candidate())] })));
    expect(fix).toMatchObject({ id: 'line-a:product', where: 'Line 1', what: 'Product', preselect: 0, notes: ['Product names differ'], target: 'purchase-product-search-1' });
    expect(fix.choices).toHaveLength(1);
    expect(fix.choices[0]).toMatchObject({ source: 'saved product', text: 'REGA NP SERUM → REGA-NP SERUM · 60 ml · Rega Pharma' });
    expect(patchOf(fix, 0)).toMatchObject({ target: 'product', lineIndex: 0, candidate: { drug: { id: 'rega' } } });
  });

  it.each([
    [{ mismatches: [], differences: ['Pack: bill 30ML, saved 60 ml'] }],
    [{ mismatches: ['Pack sizes or types differ'], differences: ['Pack: bill 30ML, saved 60 ml'] }],
    [{ mismatches: ['Product names differ', 'Product kinds differ'], differences: [] }],
    [{ mismatches: ['Product names differ', 'Not on the saved product: product, bag'], differences: [] }],
  ])('starts a match with any difference beyond the name unpicked: %j', overrides => {
    const fix = only(suggestedFixes(input({ catalogue: [row(0)], masterMatches: [match(0, candidate(overrides))] })));
    expect(fix.preselect).toBeNull();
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

  it('picks the saved supplier with the identical GSTIN when only the name is spelled differently', () => {
    const fix = only(supplierFixes({ suppliers: saved }));
    expect(fix).toMatchObject({ id: 'header:supplier', where: 'Bill', what: 'Supplier', preselect: 1, notes: [], target: 'distributor-name' });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['bill', `Apex Distributors · ${GSTIN}`], ['saved supplier', `Apex Distributors Pvt Ltd · ${GSTIN}`]]);
    expect(patchOf(fix, 1)).toEqual({ target: 'header', values: { distributorName: 'Apex Distributors Pvt Ltd', distributorGstin: GSTIN } });
    expect(patchOf(fix, 0)).toBeNull();
  });

  it('leaves a saved supplier unpicked when the GSTIN differs, whether found by name or by closeness', () => {
    const byName = only(supplierFixes({ suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: OTHER_GSTIN }] }));
    expect(byName).toMatchObject({ preselect: null, notes: ['GSTIN differs from the saved supplier'] });
    expect(patchOf(byName, 1)).toMatchObject({ values: { distributorName: 'Apex Distributors', distributorGstin: OTHER_GSTIN } });
    const close = only(supplierFixes({ header: header({ distributorName: 'Apex Distribtors' }), suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: OTHER_GSTIN }, saved[1]] }));
    expect(close.preselect).toBeNull();
    expect(close.choices[1].text).toContain('Apex Distributors');
  });

  it('says so when the bill has no GSTIN', () => {
    const fix = only(supplierFixes({ header: header({ distributorGstin: '' }), suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: GSTIN }] }));
    expect(fix).toMatchObject({ preselect: null, notes: ['Bill has no GSTIN'] });
  });

  it('offers to save a new supplier when none is saved or close, and leaves it unpicked', () => {
    const fix = only(supplierFixes({ suppliers: [saved[1]] }));
    expect(fix).toMatchObject({ id: 'header:new-supplier', preselect: null, notes: ['Not in saved suppliers'] });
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

  it('picks the round-off that makes the total equal the printed bill', () => {
    const fix = only(rounded(1120.4));
    expect(fix).toMatchObject({ id: 'header:rounding', where: 'Bill', what: 'Rounding', preselect: 0, target: 'rounding' });
    expect(fix.choices).toHaveLength(1);
    expect(fix.choices[0]).toMatchObject({ source: 'calculated', text: 'Rounding 0.40', patch: { target: 'header', values: { rounding: '0.4' } } });
    expect(fix.notes).toEqual(['Printed total Rs 1120.40, lines add up to Rs 1120.00']);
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

  it('offers the invoice date or today when goods arrived before the invoice, and picks neither', () => {
    const fix = only(dated({ invoiceDate: '2026-05-10', goodsReceivedDate: '2026-05-02' }));
    expect(fix).toMatchObject({ id: 'header:goodsReceivedDate', what: 'Goods received date', preselect: null, target: 'goods-date' });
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

describe('what the rows cover', () => {
  const candidate: MasterCandidate = { drug: { id: 'rega', name: 'REGA-NP SERUM', price: 559, manufacturerName: 'Rega Pharma', packSizeLabel: '60 ml' }, score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'] };
  const missing = (lineIndex: number, localId: string) => ({ localId, lineIndex, name: 'REGA NP SERUM', resolution: { state: 'missing' } as const });
  const matchOf = (lineIndex: number): MasterMatch => ({ lineIndex, ocr: {}, candidates: [candidate], recommendedAction: 'REVIEW_MATCHES', catalogueResolution: { state: 'missing' } });
  const saved = [{ id: 's1', name: 'Apex Distributors Pvt Ltd', gstNumber: GSTIN }];

  it('covers nothing when there are no rows', () => {
    const coverage = fixCoverage([]);
    expect([coverage.fields.size, coverage.productLines.size, coverage.learned.size, coverage.supplier]).toEqual([0, 0, 0, false]);
  });

  it('covers the flagged field of a second read and of a learned correction, by scope and field', () => {
    const fixes = suggestedFixes(input({ lines: [{ line: line({ learnedCorrections: JSON.stringify([learnedCorrection()]) }), flags: ['learned_product_needs_confirmation', 'independent_read_disagrees_batchNumber=B12A46'] }], headerFlags: [`independent_read_disagrees_invoiceNumber=APX-002`] }));
    const coverage = fixCoverage(fixes);
    expect([...coverage.fields].sort()).toEqual(['header:invoiceNumber', 'line-a:batchNumber', 'line-a:productName']);
    expect([...coverage.learned]).toEqual(['line-a:product']);
    expect(coverage.supplier).toBe(false);
  });

  it('covers an expiry year read through the expiry check it resolves', () => {
    const fixes = suggestedFixes(input({ lines: [{ line: line(), flags: ['independent_read_disagrees_expiryYear=2028'] }] }));
    expect(fixCoverage(fixes).fields.has('line-a:expiryMonth')).toBe(true);
  });

  it('covers a line with a saved-product row, and only that line', () => {
    const fixes = suggestedFixes(input({ catalogue: [missing(1, 'line-b')], masterMatches: [matchOf(1)], lines: [{ line: line(), flags: [] }, { line: line({ localId: 'line-b' }), flags: [] }] }));
    expect([...fixCoverage(fixes).productLines]).toEqual([1]);
  });

  it('covers the supplier for a saved-supplier row and for a new-supplier row, but not for a learned supplier name', () => {
    expect(fixCoverage(suggestedFixes(input({ suppliers: saved }))).supplier).toBe(true);
    expect(fixCoverage(suggestedFixes(input({ suppliers: [{ id: 'z', name: 'Zenith Pharma', gstNumber: '36ZZZZZ9999Z1Z1' }] }))).supplier).toBe(true);
    const learnedSupplier = suggestedFixes(input({
      headerFlags: ['learned_distributor_needs_confirmation'],
      headerLearned: [learnedCorrection({ field: 'distributorName', from: 'APEX DIST', to: 'Apex Distributors', restore: { distributorName: 'APEX DIST' }, applied: { distributorName: 'Apex Distributors' } })],
    }));
    expect(fixCoverage(learnedSupplier).supplier).toBe(false);
  });

  it('covers the goods received date, which a row fixes without confirming a flag', () => {
    const fixes = suggestedFixes(input({ header: header({ invoiceDate: '2026-05-10', goodsReceivedDate: '2026-05-02' }) }));
    expect(fixCoverage(fixes).fields.has('header:goodsReceivedDate')).toBe(true);
  });

  it('does not cover a field whose flag has no second value to offer', () => {
    const fixes = suggestedFixes(input({ lines: [{ line: line(), flags: ['independent_read_disagrees_batchNumber', 'uncertain_hsnCode'] }] }));
    expect(fixCoverage(fixes).fields.size).toBe(0);
  });
});

describe('picks and the plan to apply them', () => {
  const batch = () => only(suggestedFixes(input({ lines: [{ line: line(), flags: ['independent_read_disagrees_batchNumber=B12A46'] }] })));
  const rounding = () => only(suggestedFixes(input({ printedAmounts: { netPayable: 1120.4 } })));

  it('starts from the preselect and lets a pick override it, including picking nothing', () => {
    const fix = rounding();
    expect(pickedIndex(fix, {})).toBe(0);
    expect(pickedIndex(fix, { [fixKey(fix)]: null })).toBeNull();
    expect(pickedIndex(batch(), {})).toBeNull();
    expect(pickedIndex(batch(), { [fixKey(batch())]: 1 })).toBe(1);
  });

  it('forgets a pick once the values it was made against change', () => {
    const picks = { [fixKey(batch())]: 1 };
    const edited = only(suggestedFixes(input({ lines: [{ line: line({ batchNumber: 'B99' }), flags: ['independent_read_disagrees_batchNumber=B12A46'] }] })));
    expect(pickedIndex(edited, picks)).toBeNull();
    const reread = only(suggestedFixes(input({ lines: [{ line: line(), flags: ['independent_read_disagrees_batchNumber=B12A47'] }] })));
    expect(pickedIndex(reread, picks)).toBeNull();
  });

  it('ignores a pick that points at no choice', () => {
    expect(pickedIndex(batch(), { [fixKey(batch())]: 5 })).toBeNull();
  });

  it('counts a confirmed bill value as applied, but not a pick that changes and confirms nothing', () => {
    const bill = { [fixKey(batch())]: 0 };
    expect(appliedFixes([batch()], bill)).toHaveLength(1);
    const supplier = only(suggestedFixes(input({ suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: OTHER_GSTIN }] })));
    expect(appliedFixes([supplier], { [fixKey(supplier)]: 0 })).toEqual([]);
    expect(appliedFixes([supplier], { [fixKey(supplier)]: 1 })).toHaveLength(1);
  });

  it('merges every picked patch by where it lands', () => {
    const second = batch();
    const fixes = [
      ...suggestedFixes(input({ printedAmounts: { netPayable: 1120.4 }, headerFlags: ['independent_read_disagrees_invoiceNumber=APX-009', 'learned_distributor_needs_confirmation'],
        headerLearned: [learnedCorrection({ field: 'distributorName', from: 'APEX', to: 'Apex Distributors', restore: { distributorName: 'APEX' }, applied: { distributorName: 'Apex Distributors' } })] })),
      second,
    ];
    const picks = Object.fromEntries(fixes.map(fix => [fixKey(fix), fix.choices.length - 1]));
    const plan = planFixes(appliedFixes(fixes, picks));
    expect(plan.count).toBe(4);
    expect(plan.header).toEqual({ rounding: '0.4', invoiceNumber: 'APX-009' });
    expect(plan.lines).toEqual({ 'line-a': { batchNumber: 'B12A46' } });
    expect(plan.undos).toEqual([{ scope: 'header', correction: expect.objectContaining({ field: 'distributorName' }) }]);
    expect(plan.confirms).toEqual([{ scope: 'header', field: 'invoiceNumber' }, { scope: 'line-a', field: 'batchNumber' }]);
    expect(plan.products).toEqual([]);
    expect(plan.newSupplier).toBeNull();
  });

  it('plans a net payable second read as a reported amount and a new supplier as a save', () => {
    const fixes = suggestedFixes(input({ printedAmounts: { netPayable: 1120 }, headerFlags: ['independent_read_disagrees_netPayable=1150'], suppliers: [] }));
    expect(fixes.map(fix => fix.id)).toEqual(['header:netPayable', 'header:new-supplier']);
    const plan = planFixes(appliedFixes(fixes, Object.fromEntries(fixes.map(fix => [fixKey(fix), fix.choices.length - 1]))));
    expect(plan.amounts).toEqual({ netPayable: '1150' });
    expect(plan.newSupplier).toEqual({ name: 'Apex Distributors', gstNumber: GSTIN });
    expect(plan.header).toEqual({});
  });
});

describe('suggested fixes: GSTIN check digit', () => {
  const VALID = '36AERFS5763B1ZO';
  const MISREAD = '36AERFS5763B1Z0';
  const gstinRead = (billValue: string, secondRead: string) => suggestedFixes(input({
    header: header({ distributorName: 'Sidac Pharma', distributorGstin: billValue }),
    headerFlags: [`independent_read_disagrees_distributorGstin=${secondRead}`], suppliers: [],
  }));

  it('keeps the bill GSTIN picked when only it passes the check digit, and still offers to save the supplier', () => {
    const fixes = gstinRead(VALID, MISREAD);
    const gstin = fixes.find(fix => fix.id === 'header:distributorGstin')!;
    expect(gstin).toMatchObject({ preselect: 0, notes: [`Second read ${MISREAD} fails the GSTIN check`], check: { scope: 'header', field: 'distributorGstin' } });
    expect(gstin.choices).toEqual([{ source: 'bill', text: VALID, patch: null }]);
    expect(fixes.find(fix => fix.id === 'header:new-supplier')?.choices[0].patch).toEqual({ target: 'new-supplier', name: 'Sidac Pharma', gstNumber: VALID });
    expect(planFixes(appliedFixes([gstin], {})).confirms).toEqual([{ scope: 'header', field: 'distributorGstin' }]);
  });

  it('picks the second read when only it passes the check digit', () => {
    const fixes = gstinRead(MISREAD, VALID);
    const gstin = only(fixes);
    expect(gstin).toMatchObject({ preselect: 1, notes: ['Bill value fails the GSTIN check'] });
    expect(patchOf(gstin, 1)).toEqual({ target: 'header', values: { distributorGstin: VALID } });
  });

  it('picks neither when both or neither pass', () => {
    expect(only(gstinRead(GSTIN, OTHER_GSTIN)).preselect).toBeNull();
    expect(gstinRead(FAILS_CHECK, ALSO_FAILS_CHECK).find(fix => fix.id === 'header:distributorGstin')?.preselect).toBeNull();
  });

  it('saves a new supplier under the one look-alike GSTIN that passes, when both reads fail the check', () => {
    const fixes = suggestedFixes(input({ header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), suppliers: [] }));
    const fix = fixes.find(entry => entry.id === 'header:new-supplier')!;
    expect(fix).toMatchObject({ preselect: null, notes: ['Not in saved suppliers', `Bill reads ${MISREAD}, which fails the GSTIN check`] });
    expect(fix.choices[0].text).toBe(`Save Sidac Pharma · ${VALID} as a new supplier`);
    const plan = planFixes(appliedFixes([fix], { [fixKey(fix)]: 0 }));
    expect(plan.newSupplier).toEqual({ name: 'Sidac Pharma', gstNumber: VALID });
  });

  it('keeps the look-alike GSTIN repair as its own picked row when the supplier is not saved', () => {
    const fixes = suggestedFixes(input({ header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), suppliers: [] }));
    expect(fixes.map(fix => fix.id).sort()).toEqual(['header:distributorGstin', 'header:new-supplier']);
    const repair = fixes.find(fix => fix.id === 'header:distributorGstin')!;
    expect(repair).toMatchObject({ preselect: 0, covers: ['header:distributorGstin'], notes: [`Bill reads ${MISREAD}, which fails the GSTIN check`] });
    expect(repair.choices).toEqual([{ source: 'check digit', text: VALID, patch: { target: 'header', values: { distributorGstin: VALID } } }]);
    expect(planFixes(appliedFixes([repair], {})).header).toEqual({ distributorGstin: VALID });
    expect(fixCoverage(fixes).supplier).toBe(true);
  });

  it('repairs the GSTIN without saving the supplier, which stays an unpicked choice', () => {
    const fixes = suggestedFixes(input({ header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), suppliers: [] }));
    const plan = planFixes(appliedFixes(fixes, {}));
    expect(plan.header).toEqual({ distributorGstin: VALID });
    expect(plan.newSupplier).toBeNull();
  });

  it('picks the saved supplier whose GSTIN the look-alike swap matches', () => {
    const fix = only(suggestedFixes(input({ header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), suppliers: [{ id: 's1', name: 'Sidac Pharma Pvt Ltd', gstNumber: VALID }] })));
    expect(fix).toMatchObject({ id: 'header:supplier', preselect: 1, notes: [`Bill reads ${MISREAD}, which fails the GSTIN check`] });
    expect(fix.choices.map(choice => choice.text)).toEqual([`Sidac Pharma · ${MISREAD}`, `Sidac Pharma Pvt Ltd · ${VALID}`]);
  });

  it('corrects the GSTIN on its own when no supplier row carries it', () => {
    const fix = only(suggestedFixes(input({ header: header({ distributorName: 'Sidac Pharma', distributorGstin: MISREAD }), suppliers: null })));
    expect(fix).toMatchObject({ id: 'header:distributorGstin', preselect: 0, covers: ['header:distributorGstin'] });
    expect(fix.choices).toEqual([{ source: 'check digit', text: VALID, patch: { target: 'header', values: { distributorGstin: VALID } } }]);
  });

  describe('a supplier whose GSTIN fails the check digit', () => {
    const billed = (gstin: string, overrides: Partial<SuggestedFixInput> = {}) =>
      suggestedFixes(input({ header: header({ distributorName: 'Apex Medical Agencies', distributorGstin: gstin }), suppliers: [], ...overrides }));

    it('is not offered as a new supplier, and the review says the GSTIN fails the check', () => {
      const fix = only(billed(FAILS_CHECK));
      expect(fix).toMatchObject({
        id: 'header:gstin-check', where: 'Bill', what: 'Supplier GSTIN', preselect: null, choices: [], target: 'distributor-gstin',
        notes: [`Bill reads ${FAILS_CHECK}, which fails the GSTIN check`, 'Correct it against the bill to save this supplier'],
      });
      expect(planFixes(appliedFixes([fix], Object.fromEntries([[fixKey(fix), 0]]))).newSupplier).toBeNull();
      expect(fixCoverage([fix]).supplier).toBe(false);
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
      const fixes = billed('36ABOAA7391K1Z0');
      expect(fixes.map(fix => fix.id).sort()).toEqual(['header:distributorGstin', 'header:new-supplier']);
      const fix = fixes.find(entry => entry.id === 'header:new-supplier')!;
      expect(fix).toMatchObject({ notes: ['Not in saved suppliers', 'Bill reads 36ABOAA7391K1Z0, which fails the GSTIN check'] });
      expect(fix.choices[0]).toMatchObject({ text: 'Save Apex Medical Agencies · 36ABQAA7391K1Z0 as a new supplier', patch: { target: 'new-supplier', name: 'Apex Medical Agencies', gstNumber: '36ABQAA7391K1Z0' } });
      expect(fixes.find(entry => entry.id === 'header:distributorGstin')!.choices[0].text).toBe('36ABQAA7391K1Z0');
    });

    it('offers nothing to save when two look-alike swaps both pass the check', () => {
      const fixes = billed('36BBQQN7788D8ZQ');
      expect(fixes.map(fix => fix.id)).toEqual(['header:gstin-check']);
    });

    it('never plans a new supplier whose GSTIN fails the check, whatever is picked', () => {
      for (const gstin of [FAILS_CHECK, '36ABOAA7391K1Z0', '36BBQQN7788D8ZQ', GSTIN]) {
        const fixes = billed(gstin);
        const plan = planFixes(appliedFixes(fixes, Object.fromEntries(fixes.map(fix => [fixKey(fix), fix.choices.length - 1]))));
        if (plan.newSupplier) expect(gstinValid(plan.newSupplier.gstNumber)).toBe(true);
      }
    });
  });

  it('suggests nothing for a GSTIN no single look-alike swap fixes', () => {
    expect(suggestedFixes(input({ header: header({ distributorGstin: FAILS_CHECK }), suppliers: null }))).toEqual([]);
  });
});

describe('suggested fixes: stock unit', () => {
  const unitFixes = (...lines: Partial<LineForm>[]) => suggestedFixes(input({
    lines: lines.map((overrides, index) => ({ line: line({ localId: `line-${index}`, packUnitType: '', ...overrides }), flags: [] })),
  })).filter(fix => fix.what === 'Stock unit');

  it('offers one unpicked unit for every line it fits, read from the product and pack', () => {
    const cream = { productName: 'MAXRICH YU CREAM', packSize: '100 G' };
    const fix = only(unitFixes(cream, cream, cream, cream));
    expect(fix).toMatchObject({ where: 'Lines 1–4', preselect: null, target: 'line-0-unit', covers: ['line-0:packUnitType', 'line-1:packUnitType', 'line-2:packUnitType', 'line-3:packUnitType'] });
    expect(fix.choices.map(choice => choice.text)).toEqual(['Tube']);
    expect(planFixes(appliedFixes([fix], pickFix({}, fix, 0))).lines).toEqual({
      'line-0': { packUnitType: 'Tube' }, 'line-1': { packUnitType: 'Tube' }, 'line-2': { packUnitType: 'Tube' }, 'line-3': { packUnitType: 'Tube' },
    });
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

  it('picks the unit the scan judged most likely, which staff can untick or change', () => {
    const fixes = unitFixes(
      { productName: 'Moisturising Cream', packSize: '100 ML', likelyPackUnitType: 'Bottle' },
      { productName: 'Ceftriaxone Injection', packSize: '1 G', likelyPackUnitType: 'Vial' },
      { productName: 'Lacto Calamine', packSize: '120 ML', likelyPackUnitType: 'Bottle' },
      { productName: 'Hydrocortisone Cream', packSize: '15 G' },
    );
    expect(fixes.map(fix => [fix.where, fix.choices[0].source, fix.choices[0].text, fix.preselect])).toEqual([
      ['Lines 1, 3', 'scan', 'Bottle', 0], ['Line 2', 'scan', 'Vial', 0], ['Line 4', 'pack', 'Tube', null],
    ]);
    expect(planFixes(appliedFixes([fixes[0]], pickFix({}, fixes[0], 0))).lines).toEqual({ 'line-0': { packUnitType: 'Bottle' }, 'line-2': { packUnitType: 'Bottle' } });
  });

  it.each([
    ['Ceftriaxone Injection', '1 VIAL', '', 'Ampoule', 'Vial'], ['Minoxidil 5%', 'BOTTLE 60 ML', '', 'Tube', 'Bottle'],
    ['Dolo 650 Tablet', '15', 'TAB', 'Strip', 'Strip'],
  ])('lets %s %s %s on the bill outrank the scan judgement', (productName, packSize, packUnitType, likelyPackUnitType, unit) => {
    expect(unitFixes({ productName, packSize, packUnitType, likelyPackUnitType }).map(fix => [fix.choices[0].source, fix.choices[0].text, fix.preselect]))
      .toEqual([['pack', unit, null]]);
  });

  it('ticks the scan judgement when the printed package word agrees', () => {
    expect(only(unitFixes({ productName: 'Ceftriaxone Injection', packSize: '1 VIAL', likelyPackUnitType: 'Vial' })).preselect).toBe(0);
  });

  it.each([['BOX OF 10 VIALS', 'Box'], ['KIT OF 1 VIAL AND 1 SYRINGE', 'Vial']])('offers the scan judgement unticked when %s names more than one package', (packSize, likelyPackUnitType) => {
    expect(unitFixes({ productName: 'Ceftriaxone Injection', packSize, likelyPackUnitType }).map(fix => [fix.choices[0].source, fix.choices[0].text, fix.preselect]))
      .toEqual([['scan', likelyPackUnitType, null]]);
  });

  it('infers no unit from a pack size that names an outer and an inner package', () => {
    expect(unitFixes({ productName: 'Ceftriaxone Injection', packSize: 'BOX OF 10 VIALS' })).toEqual([]);
  });

  it('keeps an untick on scanned units after a line leaves the group', () => {
    const lotion = { productName: 'Lacto Calamine', packSize: '120 ML', likelyPackUnitType: 'Bottle' };
    const [group] = unitFixes(lotion, lotion, lotion);
    const picks = pickFix({}, group, null);
    const [rest] = unitFixes({ ...lotion, packUnitType: 'Tube' }, lotion, lotion);
    expect(rest.where).toBe('Lines 2–3');
    expect(pickedIndex(rest, picks)).toBeNull();
  });

  it('keeps a tick on grouped units from reaching a line that joins later', () => {
    const serum = { productName: 'REGA-NP SERUM', packSize: '30ML' };
    const [alone] = unitFixes(serum, { productName: 'Folitrax 5MG', packSize: '10' });
    const picks = pickFix({}, alone, 0);
    const [grown] = unitFixes(serum, serum);
    expect(grown.where).toBe('Lines 1–2');
    expect(pickedIndex(grown, picks)).toBeNull();
    expect(pickedIndex(alone, picks)).toBe(0);
  });

  it.each(['productName', 'packSize'])('holds the unit while the %s second read is open', field => {
    const fixes = suggestedFixes(input({ lines: [{ line: line({ localId: 'line-0', packUnitType: '', productName: 'Lacto Calamine', packSize: '120 ML', likelyPackUnitType: 'Bottle' }), flags: [`independent_read_disagrees_${field}=X`] }] }));
    expect(fixes.filter(fix => fix.what === 'Stock unit')).toEqual([]);
  });

  it('ignores a scan judgement that is not a stock unit, and any line whose bill prints a unit', () => {
    expect(unitFixes({ productName: 'Dolo 650 Tablet', packSize: '15', likelyPackUnitType: 'Tablet' })
      .map(fix => [fix.choices[0].source, fix.choices[0].text, fix.preselect])).toEqual([['pack', 'Strip', null]]);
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
  })).find(fix => fix.id === 'header:payment');

  it('picks the due date from the credit days of the saved supplier on the bill', () => {
    const fix = credit({ creditDays: 45 })!;
    expect(fix).toMatchObject({ what: 'Payment', preselect: 0, notes: ['Apex Distributors: 45 days credit'], covers: ['header:billType', 'header:dueDate'], target: 'due-date' });
    expect(fix.choices.map(choice => [choice.source, choice.text, choice.patch])).toEqual([
      ['credit', 'Credit, due 17 Jan 2027', { target: 'header', values: { billType: 'CREDIT', dueDate: '2027-01-17' } }],
      ['cash', 'Cash', { target: 'header', values: { billType: 'CASH', dueDate: '' } }],
    ]);
  });

  it('uses the invoice date for a supplier with no credit', () => {
    expect(credit({ creditDays: 0 })!.choices[0].patch).toEqual({ target: 'header', values: { billType: 'CREDIT', dueDate: '2026-12-03' } });
  });

  it('suggests the credit days of a saved supplier matched by name alone, unpicked', () => {
    const fix = credit({ creditDays: 30, gstNumber: OTHER_GSTIN })!;
    expect(fix).toMatchObject({ preselect: null, notes: ['Apex Distributors: 30 days credit'] });
    expect(fix.choices[0].text).toBe('Credit, due 2 Jan 2027');
  });

  it('suggests 30 days, unpicked, for a supplier not saved yet', () => {
    const fix = credit(null)!;
    expect(fix).toMatchObject({ preselect: null, notes: ['30 days credit by default'] });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['credit', 'Credit, due 2 Jan 2027'], ['cash', 'Cash']]);
  });

  it('uses 30 days for a saved supplier whose list entry has no credit days', () => {
    expect(credit({})!).toMatchObject({ preselect: 0, notes: ['Apex Distributors: 30 days credit'] });
  });

  it.each<[string, Partial<HeaderForm>]>([
    ['a cash bill', { billType: 'CASH' }], ['a credit bill with a due date', { dueDate: '2027-01-02' }], ['a credit bill with no invoice date', { invoiceDate: '' }],
  ])('offers nothing for %s', (_, overrides) => {
    expect(credit({ creditDays: 30 }, overrides)).toBeUndefined();
  });

  describe('when the bill type is not clear on the bill', () => {
    const unclear = (overrides: Partial<SuggestedFixInput> = {}) => input({
      header: header({ billType: '', invoiceDate: '2026-11-21', goodsReceivedDate: '2026-12-11' }), headerFlags: ['uncertain_bill_type'], suppliers: [], canSaveSupplier: false, ...overrides,
    });

    it('gives one Payment row with Credit and Cash, neither picked, and picking Credit sets bill type and due date together, leaving no Payment row behind', () => {
      const fixes = suggestedFixes(unclear());
      const payment = only(fixes);
      expect(payment).toMatchObject({ id: 'header:payment', where: 'Bill', what: 'Payment', preselect: null, covers: ['header:billType', 'header:dueDate'], check: { scope: 'header', field: 'billType' }, target: 'bill-type' });
      expect(payment.choices.map(choice => choice.text)).toEqual(['Credit, due 21 Dec 2026', 'Cash']);
      expect(planFixes(appliedFixes(fixes, {})).header).toEqual({});
      const plan = planFixes(appliedFixes(fixes, pickFix({}, payment, 0)));
      expect(plan.header).toEqual({ billType: 'CREDIT', dueDate: '2026-12-21' });
      expect(plan.confirms).toEqual([{ scope: 'header', field: 'billType' }]);
      const next = suggestedFixes(unclear({ header: header({ billType: 'CREDIT', dueDate: '2026-12-21', invoiceDate: '2026-11-21', goodsReceivedDate: '2026-12-11' }) }));
      expect(next).toEqual([]);
    });

    describe('and the bill prints a due date', () => {
      const printed = (dueDate: string, invoiceDate = '2026-11-21') => unclear({ header: header({ billType: '', invoiceDate, dueDate, goodsReceivedDate: '2026-12-11' }) });

      it('keeps the printed due date when Credit is picked, instead of one worked out from credit days', () => {
        const fixes = suggestedFixes(printed('2026-12-05'));
        const payment = only(fixes);
        expect(payment.choices.map(choice => choice.text)).toEqual(['Credit, due 5 Dec 2026', 'Cash']);
        expect(payment.notes).toEqual(['Due date as printed on the bill']);
        expect(payment).toMatchObject({ preselect: null, covers: ['header:billType', 'header:dueDate'] });
        expect(planFixes(appliedFixes(fixes, pickFix({}, payment, 0))).header).toEqual({ billType: 'CREDIT', dueDate: '2026-12-05' });
      });

      it('keeps a real leap day', () => {
        const payment = only(suggestedFixes(printed('2028-02-29', '2028-02-01')));
        expect(payment.choices[0].text).toBe('Credit, due 29 Feb 2028');
        expect(planFixes(appliedFixes([payment], pickFix({}, payment, 0))).header).toEqual({ billType: 'CREDIT', dueDate: '2028-02-29' });
      });

      it('keeps a printed due date that falls on the invoice date', () => {
        expect(only(suggestedFixes(printed('2026-11-21'))).choices[0].text).toBe('Credit, due 21 Nov 2026');
      });

      it('keeps it for a saved supplier too, whatever its credit days', () => {
        const payment = only(suggestedFixes({ ...printed('2026-12-05'), suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: GSTIN, creditDays: 45 }] }));
        expect(payment.choices[0].text).toBe('Credit, due 5 Dec 2026');
        expect(payment.notes).toEqual(['Due date as printed on the bill']);
      });

      it.each([
        ['before the invoice date', '2026-11-01'], ['not a date', '2026-13-45'], ['not in year-month-day order', '05/12/2026'],
        ['a day its month does not have', '2026-11-31'], ['a leap day in a year that has none', '2027-02-29'],
      ])(
        'works the due date out from the credit days when the printed one is %s', (_, dueDate) => {
          const payment = only(suggestedFixes(printed(dueDate)));
          expect(payment.choices[0].text).toBe('Credit, due 21 Dec 2026');
          expect(payment.notes).toEqual(['30 days credit by default']);
        });

      it('clears the printed due date when Cash is picked', () => {
        const fixes = suggestedFixes(printed('2026-12-05'));
        expect(planFixes(appliedFixes(fixes, pickFix({}, fixes[0], 1))).header).toEqual({ billType: 'CASH', dueDate: '' });
      });
    });

    it('sets Cash with no due date when Cash is picked', () => {
      const fixes = suggestedFixes(unclear());
      expect(planFixes(appliedFixes(fixes, pickFix({}, fixes[0], 1))).header).toEqual({ billType: 'CASH', dueDate: '' });
    });

    it('never picks a bill type, even for a saved supplier whose GSTIN matches the bill', () => {
      const payment = only(suggestedFixes(unclear({ suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: GSTIN, creditDays: 45 }] })));
      expect(payment).toMatchObject({ preselect: null, notes: ['Apex Distributors: 45 days credit'] });
      expect(payment.choices[0].text).toBe('Credit, due 5 Jan 2027');
    });

    it('offers no Payment row while the invoice date is unknown, since the due date needs it', () => {
      expect(suggestedFixes(unclear({ header: header({ billType: '', invoiceDate: '' }) }))).toEqual([]);
    });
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
      expect(fixes.map(fix => fix.id)).not.toContain('header:payment');
      expect(fixes.map(fix => fix.id)).not.toContain('header:goodsReceivedDate');
    });
});

describe('suggested fixes: evidence that keeps a row unpicked', () => {
  it('leaves a product match unpicked, with a note, when the saved maker differs from the bill', () => {
    const fix = only(suggestedFixes(input({
      catalogue: [{ localId: 'line-a', lineIndex: 0, name: 'REGA NP SERUM', resolution: { state: 'missing' } }],
      masterMatches: [{ lineIndex: 0, ocr: {}, recommendedAction: 'REVIEW_MATCHES', candidates: [{ drug: { id: 'rega', name: 'REGA-NP SERUM', price: 559, manufacturerName: 'Zenith Labs', packSizeLabel: '60 ml' }, score: 40, confidence: 'LOW', sameName: false, differences: [], mismatches: ['Product names differ'] }] } as unknown as MasterMatch],
    })));
    expect(fix).toMatchObject({ preselect: null, notes: ['Product names differ', 'Maker differs: Alembic on the bill, Zenith Labs saved'] });
  });

  it('leaves a saved supplier found through a look-alike GSTIN unpicked when its name differs from the bill', () => {
    const fixes = suggestedFixes(input({ header: header({ billType: 'CREDIT', distributorName: 'Northside Medical', distributorGstin: '36AERFS5763B1Z0', goodsReceivedDate: '2026-05-01' }), suppliers: [{ id: 's1', name: 'Sidac Pharma', gstNumber: '36AERFS5763B1ZO', creditDays: 21 }] }));
    expect(fixes.find(fix => fix.id === 'header:supplier')).toMatchObject({ preselect: null, notes: ['Bill reads 36AERFS5763B1Z0, which fails the GSTIN check', 'Supplier names differ'] });
    expect(fixes.find(fix => fix.id === 'header:payment')).toMatchObject({ preselect: null });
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
  const form = (lines: LineForm[], amounts: Record<string, unknown>): FixedForm => ({ header: header(), headerFlags: '', headerLearned: [], lines, amounts, checked: {} });

  it('offers the two GST splits for every line, neither picked', () => {
    const fix = only(combined());
    expect(fix).toMatchObject({ where: 'Lines 1–3', what: 'GST rate', preselect: null });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['same state', 'CGST 9% + SGST 9%'], ['other state', 'IGST 18%']]);
    expect(fix.notes).toEqual([
      'Bill reads 0% on every line; printed GST total Rs 630.00 is 18% of taxable Rs 3500.00',
      'Supplier GSTIN state 36',
      'Line GST and CGST/SGST amounts the bill does not print are left blank',
    ]);
    expect(pickedIndex(fix, {})).toBeNull();
    expect(appliedFixes([fix], {})).toEqual([]);
  });

  it('sets the halves on every line and leaves the unprinted GST amounts blank, not 0', () => {
    const fix = only(combined());
    const amounts = printed();
    const applied = applyFixPlan(form(threeLines(), amounts), planFixes(appliedFixes([fix], pickFix({}, fix, 0))), [], entry => entry);
    expect(applied.lines.map(({ cgstPercent, sgstPercent, igstPercent }) => [cgstPercent, sgstPercent, igstPercent])).toEqual([['9', '9', '0'], ['9', '9', '0'], ['9', '9', '0']]);
    expect(applied.amounts).toMatchObject({ totalCgst: null, totalSgst: null, totalIgst: null, totalGst: 630, taxableAmount: 3500 });
    expect((applied.amounts!.items as Record<string, unknown>[]).map(({ gstAmount, lineTotal, taxableAmount }) => [gstAmount, lineTotal, taxableAmount]))
      .toEqual([[null, 1180, 1000], [null, 2360, 2000], [null, 590, 500]]);
    expect(amounts.items[0].gstAmount).toBe(0);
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

  describe('and the supplier and clinic GSTINs say which tax applies', () => {
    const OTHER_STATE_CLINIC = '29ABCDE1234F1ZW';
    const gstFix = (overrides: Partial<SuggestedFixInput> = {}) => only(combined(overrides).filter(fix => fix.id === 'lines:gst-rate'));
    const picked = (fix: SuggestedFix) => { const index = pickedIndex(fix, {}); return index === null ? null : fix.choices[index].source; };

    it('picks CGST and SGST when both GSTINs name the same state, and says which states it compared', () => {
      const fix = gstFix({ clinicGstin: GSTIN });
      expect(picked(fix)).toBe('same state');
      expect(fix.notes).toContain('Supplier GSTIN state 36, clinic GSTIN state 36');
    });

    it('picks IGST when the states differ', () => {
      const fix = gstFix({ clinicGstin: OTHER_STATE_CLINIC });
      expect(picked(fix)).toBe('other state');
      expect(fix.notes).toContain('Supplier GSTIN state 36, clinic GSTIN state 29');
    });

    it('reads the clinic GSTIN without regard to case or spaces', () => {
      expect(picked(gstFix({ clinicGstin: ` ${OTHER_STATE_CLINIC.toLowerCase()} ` }))).toBe('other state');
    });

    it.each([
      ['the clinic has no GSTIN', { clinicGstin: undefined }],
      ['the clinic GSTIN is blank', { clinicGstin: '  ' }],
      ['the clinic GSTIN is not in the GSTIN format', { clinicGstin: '36ABC' }],
      ['the clinic GSTIN fails its check digit', { clinicGstin: FAILS_CHECK }],
      ['the supplier GSTIN is missing', { clinicGstin: GSTIN, header: header({ distributorGstin: '' }) }],
      ['the supplier GSTIN fails its check digit', { clinicGstin: GSTIN, header: header({ distributorGstin: FAILS_CHECK }) }],
      ['a second read of the supplier GSTIN is still open', { clinicGstin: GSTIN, headerFlags: [`independent_read_disagrees_distributorGstin=${OTHER_GSTIN}`] }],
    ])('picks neither tax when %s', (_label, overrides) => {
      const fix = gstFix(overrides);
      expect(fix.choices.map(choice => choice.source)).toEqual(['same state', 'other state']);
      expect(fix.preselect).toBeNull();
      expect(pickedIndex(fix, {})).toBeNull();
    });

    const savedSupplier = (gstNumber: string | null, name = 'Apex Distributors') => [{ id: 's1', name, gstNumber }];
    const supplierRow = (overrides: Partial<SuggestedFixInput>) => combined(overrides).find(fix => fix.id === 'header:supplier');

    it.each([
      ['a saved supplier of the same name is in another state', savedSupplier(OTHER_STATE_CLINIC)],
      ['a saved supplier of the same name has another GSTIN in the same state', savedSupplier(OTHER_GSTIN)],
    ])('picks neither tax while the supplier row can replace the scanned GSTIN: %s', (_label, suppliers) => {
      const fixes = combined({ clinicGstin: GSTIN, suppliers });
      expect(fixes.find(fix => fix.id === 'header:supplier')?.choices.map(choice => choice.source)).toEqual(['bill', 'saved supplier']);
      const fix = fixes.find(entry => entry.id === 'lines:gst-rate')!;
      expect(fix.choices.map(choice => choice.source)).toEqual(['same state', 'other state']);
      expect(fix.preselect).toBeNull();
      expect(pickedIndex(fix, {})).toBeNull();
      expect(fix.notes).toContain('Supplier GSTIN state 36');
      expect(fix.notes.join(' ')).not.toMatch(/clinic/i);
    });

    it('picks the tax from the state of the saved supplier once the bill carries that GSTIN', () => {
      const suppliers = savedSupplier(OTHER_STATE_CLINIC);
      const resolved = { clinicGstin: GSTIN, suppliers, header: header({ distributorGstin: OTHER_STATE_CLINIC }) };
      expect(supplierRow(resolved)).toBeUndefined();
      expect(picked(gstFix(resolved))).toBe('other state');
    });

    it.each([
      ['the saved supplier has the bill\'s GSTIN', { suppliers: savedSupplier(GSTIN) }],
      ['the bill\'s supplier is not saved yet and can be saved', { suppliers: savedSupplier(OTHER_STATE_CLINIC, 'Zenith Pharma') }],
      ['the saved suppliers have not loaded', { suppliers: null }],
    ])('keeps the pick when no supplier row can replace the GSTIN: %s', (_label, overrides) => {
      expect(picked(gstFix({ clinicGstin: GSTIN, ...overrides }))).toBe('same state');
    });

    it('does not name the clinic state when it picks nothing', () => {
      expect(gstFix({ clinicGstin: FAILS_CHECK }).notes).toContain('Supplier GSTIN state 36');
      expect(gstFix({ clinicGstin: FAILS_CHECK }).notes.join(' ')).not.toMatch(/clinic/i);
    });

    it('lets staff switch the pick, and switch back', () => {
      const fix = gstFix({ clinicGstin: GSTIN });
      expect(pickedIndex(fix, pickFix({}, fix, 1))).toBe(1);
      expect(pickedIndex(fix, pickFix(pickFix({}, fix, 1), fix, 0))).toBe(0);
    });

    it('sets the picked tax on every line once applied, and leaves the unprinted amounts blank', () => {
      const fix = gstFix({ clinicGstin: GSTIN });
      const applied = applyFixPlan(form(threeLines(), printed()), planFixes(appliedFixes([fix], {})), [], entry => entry);
      expect(applied.lines.map(({ cgstPercent, sgstPercent, igstPercent }) => [cgstPercent, sgstPercent, igstPercent])).toEqual([['9', '9', '0'], ['9', '9', '0'], ['9', '9', '0']]);
      expect(applied.amounts).toMatchObject({ totalCgst: null, totalSgst: null, totalIgst: null });
    });

    const roundedLines = (count: number) => Array.from({ length: count }, (_, index) =>
      line({ localId: `line-${index}`, quantityPurchased: '1', purchaseRate: '100.5', cgstPercent: '0', sgstPercent: '0', igstPercent: '0' }));
    const onlyIgstFits = (overrides: Partial<SuggestedFixInput>) => only(suggestedFixes(input({
      lines: roundedLines(61).map(entry => ({ line: entry, flags: [] })),
      printedAmounts: { taxableAmount: 6130.5, totalGst: 1103, totalCgst: 0, totalSgst: 0, totalIgst: 0, items: [] },
      totals: { taxableAmount: 6130.5, totalGst: 0, tcsAmount: 0, rounding: 0 }, ...overrides,
    })));

    it('picks nothing when the GSTINs name a tax whose total no longer matches the printed GST', () => {
      const fix = onlyIgstFits({ clinicGstin: GSTIN });
      expect(fix.choices.map(choice => choice.source)).toEqual(['other state']);
      expect(fix.preselect).toBeNull();
    });

    it('picks the one tax that fits when the GSTINs name it', () => {
      const fix = onlyIgstFits({ clinicGstin: OTHER_STATE_CLINIC });
      expect(picked(fix)).toBe('other state');
    });
  });

  it('sets IGST on every line for a supplier in another state', () => {
    const fix = only(combined());
    const applied = applyFixPlan(form(threeLines(), printed()), planFixes(appliedFixes([fix], pickFix({}, fix, 1))), [], entry => entry);
    expect(applied.lines.map(({ cgstPercent, sgstPercent, igstPercent }) => [cgstPercent, sgstPercent, igstPercent])).toEqual([['0', '0', '18'], ['0', '0', '18'], ['0', '0', '18']]);
  });

  it('keeps a GST amount the bill does print as read', () => {
    const amounts = printed({ items: [{ taxableAmount: 1000, gstAmount: 180, lineTotal: 1180 }, { taxableAmount: 2000, gstAmount: 0, lineTotal: 2360 }, { taxableAmount: 500, lineTotal: 590 }] });
    const fix = only(combined({ printedAmounts: amounts }));
    const applied = applyFixPlan(form(threeLines(), amounts), planFixes(appliedFixes([fix], pickFix({}, fix, 0))), [], entry => entry);
    expect((applied.amounts!.items as Record<string, unknown>[]).map(item => item.gstAmount)).toEqual([180, null, undefined]);
  });

  it('forgets a pick once the amounts it would blank change', () => {
    const fix = only(combined());
    const reread = only(combined({ printedAmounts: printed({ totalIgst: null }) }));
    expect(pickedIndex(reread, pickFix({}, fix, 0))).toBeNull();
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

  it('offers the bill value and the calculated total as not printed, neither picked', () => {
    const fix = only(productValue(discounted(), 1000));
    expect(fix).toMatchObject({ where: 'Line 1', what: 'Line total', preselect: null, target: 'line-a-reported-lineTotal' });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['bill', '1000.00'], ['calculated', 'not printed, 1008.00']]);
    expect(fix.notes).toEqual(['1000.00 = 4 × 250, the value before discount and GST']);
    expect(patchOf(fix, 0)).toBeNull();
  });

  it('marks only that line total not printed', () => {
    const fix = only(productValue(discounted(), 1000));
    const amounts = { netPayable: 1008, items: [{ taxableAmount: 900, gstAmount: 108, lineTotal: 1000 }] };
    const entry = discounted();
    const applied = applyFixPlan({ header: header(), headerFlags: '', headerLearned: [], lines: [entry], amounts, checked: {} },
      planFixes(appliedFixes([fix], pickFix({}, fix, 1))), [], current => current);
    expect(applied.amounts).toEqual({ netPayable: 1008, items: [{ taxableAmount: 900, gstAmount: 108, lineTotal: null }] });
    expect(applied.lines).toEqual([entry]);
    expect(applied.header).toEqual(header());
  });

  it.each([
    ['the line has no discount and no GST', discounted({ discountPercent: '0', cgstPercent: '0', sgstPercent: '0' }), 1000],
    ['the bill total matches taxable plus GST', discounted(), 1008],
  ])('offers no line total fix when %s', (_, entry, lineTotal) => {
    expect(productValue(entry, lineTotal)).toEqual([]);
  });
});

describe('suggested fixes: a tax split that the supplier and clinic GSTINs contradict', () => {
  const OTHER_STATE_CLINIC = '29ABCDE1234F1ZW';
  const rated = (localId: string, cgst: string, sgst: string, igst: string) => line({ localId, cgstPercent: cgst, sgstPercent: sgst, igstPercent: igst });
  const entries = (...rows: LineForm[]) => rows.map(row => ({ line: row, flags: [] as string[] }));
  const stateFix = (overrides: Partial<SuggestedFixInput> = {}) =>
    suggestedFixes(input({ clinicGstin: OTHER_STATE_CLINIC, lines: entries(rated('line-a', '6', '6', '0'), rated('line-b', '6', '6', '0')), ...overrides })).find(fix => fix.id === 'lines:gst-state');
  const found = (overrides: Partial<SuggestedFixInput> = {}) => { const fix = stateFix(overrides); expect(fix).toBeDefined(); return fix!; };
  const values = (fix: SuggestedFix) => (patchOf(fix, 1) as { values: Record<string, unknown> }).values;

  it('reopens the GST rate as an open check when the lines carry CGST and SGST but the GSTINs name two states', () => {
    const fix = found();
    expect(fix).toMatchObject({ where: 'Lines 1–2', what: 'GST rate', blocking: true, target: 'line-a-cgst' });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['bill', 'CGST 6% + SGST 6%'], ['other state', 'IGST 12%'], ['keep', 'Keep as printed on the bill']]);
    expect(fix.notes).toContain('Supplier GSTIN state 36, clinic GSTIN state 29');
    expect(values(fix)).toEqual({ 'line-a': { cgstPercent: '0', sgstPercent: '0', igstPercent: '12' }, 'line-b': { cgstPercent: '0', sgstPercent: '0', igstPercent: '12' } });
  });

  it('starts with the tax the GSTINs name picked, and changes no rate until staff apply it', () => {
    const fix = found();
    expect(fix.preselect).toBe(1);
    expect(pickedIndex(fix, {})).toBe(1);
    const lines = entries(rated('line-a', '6', '6', '0'), rated('line-b', '6', '6', '0'));
    expect(lines.map(({ line: row }) => [row.cgstPercent, row.sgstPercent, row.igstPercent])).toEqual([['6', '6', '0'], ['6', '6', '0']]);
    const applied = applyFixPlan({ header: header(), headerFlags: '', headerLearned: [], lines: lines.map(entry => entry.line), amounts: {}, checked: {} }, planFixes(appliedFixes([fix], {})), [], entry => entry);
    expect(applied.lines.map(row => [row.cgstPercent, row.sgstPercent, row.igstPercent])).toEqual([['0', '0', '12'], ['0', '0', '12']]);
  });

  describe('keeping the split as printed on the bill', () => {
    const KEEP = 2;
    const bothLines = () => entries(rated('line-a', '6', '6', '0'), rated('line-b', '6', '6', '0'));
    const keep = (fix: SuggestedFix) => planFixes(appliedFixes([fix], pickFix({}, fix, KEEP)));

    it('is a second choice that starts unpicked, beside the tax the GSTINs name, which stays the default', () => {
      const fix = found();
      expect(fix.choices[KEEP].source).toBe('keep');
      expect(fix.preselect).toBe(1);
      expect(pickedIndex(fix, {})).toBe(1);
    });

    it('is never taken by Accept suggested, which applies the tax the GSTINs name', () => {
      const plan = planFixes(appliedFixes([found()], {}));
      expect(plan.keeps).toEqual([]);
      expect(plan.lines['line-a']).toEqual({ cgstPercent: '0', sgstPercent: '0', igstPercent: '12' });
    });

    it('settles the check without changing a rate', () => {
      const fix = found();
      const plan = keep(fix);
      expect(plan.count).toBe(1);
      expect(plan.lines).toEqual({});
      expect(plan.keeps).toHaveLength(1);
      expect(stateFix({ keptGstSplits: plan.keeps })).toBeUndefined();
    });

    it('is remembered only for the same GSTINs and the same rates on the lines that disagree', () => {
      const { keeps } = keep(found());
      expect(stateFix({ keptGstSplits: keeps })).toBeUndefined();
      expect(stateFix({ keptGstSplits: keeps, header: header({ distributorGstin: OTHER_GSTIN }) })).toBeDefined();
      expect(stateFix({ keptGstSplits: keeps, clinicGstin: '27ABCDE1234F1Z0' })).toBeDefined();
      expect(stateFix({ keptGstSplits: keeps, clinicGstin: '29ABCDE1234F2ZV' })).toBeDefined();
      expect(stateFix({ keptGstSplits: keeps, lines: entries(rated('line-a', '6', '6', '0'), rated('line-b', '5', '5', '0')) })).toBeDefined();
      expect(stateFix({ keptGstSplits: keeps, lines: [...bothLines(), ...entries(rated('line-c', '9', '9', '0'))] })).toBeDefined();
    });

    it('is not remembered for another draft whose lines are different rows', () => {
      const { keeps } = keep(found());
      expect(stateFix({ keptGstSplits: keeps, lines: entries(rated('other-a', '6', '6', '0'), rated('other-b', '6', '6', '0')) })).toBeDefined();
    });

    it('lets a changed GSTIN reopen it', () => {
      const { keeps } = keep(found());
      expect(stateFix({ keptGstSplits: keeps, clinicGstin: '27ABCDE1234F1Z0' })).toMatchObject({ preselect: 1, blocking: true });
    });
  });

  it('is gone once the lines carry the tax the GSTINs name', () => {
    expect(stateFix({ lines: entries(rated('line-a', '0', '0', '12'), rated('line-b', '0', '0', '12')) })).toBeUndefined();
  });

  it('offers CGST and SGST when the lines carry IGST but both GSTINs name one state', () => {
    const fix = found({ clinicGstin: GSTIN, lines: entries(rated('line-a', '0', '0', '18')) });
    expect(fix).toMatchObject({ where: 'Line 1', blocking: true, preselect: 1 });
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['bill', 'IGST 18%'], ['same state', 'CGST 9% + SGST 9%'], ['keep', 'Keep as printed on the bill']]);
    expect(values(fix)).toEqual({ 'line-a': { cgstPercent: '9', sgstPercent: '9', igstPercent: '0' } });
  });

  it('keeps each line\'s own total rate, and changes only the lines that disagree with the GSTINs', () => {
    const fix = found({ lines: entries(rated('line-a', '2.5', '2.5', '0'), rated('line-b', '0', '0', '18'), rated('line-c', '9', '9', '0'), rated('line-d', '0', '0', '0')) });
    expect(fix.where).toBe('Lines 1, 3');
    expect(fix.choices.map(choice => [choice.source, choice.text])).toEqual([['bill', 'CGST and SGST'], ['other state', 'IGST at each line\'s GST rate'], ['keep', 'Keep as printed on the bill']]);
    expect(values(fix)).toEqual({ 'line-a': { cgstPercent: '0', sgstPercent: '0', igstPercent: '5' }, 'line-c': { cgstPercent: '0', sgstPercent: '0', igstPercent: '18' } });
  });

  it('treats a line that carries IGST beside CGST and SGST as disagreeing with a same-state pair, and keeps the sum of its rates', () => {
    const fix = found({ clinicGstin: GSTIN, lines: entries(rated('line-a', '6', '6', '12')) });
    expect(values(fix)).toEqual({ 'line-a': { cgstPercent: '12', sgstPercent: '12', igstPercent: '0' } });
  });

  it('raises nothing for lines that read 0% GST, and leaves the 0% bill\'s own GST rate row alone', () => {
    expect(stateFix({ lines: entries(rated('line-a', '0', '0', '0')) })).toBeUndefined();
  });

  it.each([
    ['the clinic has no GSTIN', { clinicGstin: undefined }],
    ['the clinic GSTIN is blank', { clinicGstin: ' ' }],
    ['the clinic GSTIN fails its check digit', { clinicGstin: FAILS_CHECK }],
    ['the supplier GSTIN is missing', { header: header({ distributorGstin: '' }) }],
    ['the supplier GSTIN fails its check digit', { header: header({ distributorGstin: FAILS_CHECK }) }],
    ['a second read of the supplier GSTIN is still open', { headerFlags: [`independent_read_disagrees_distributorGstin=${OTHER_GSTIN}`] }],
    ['a saved supplier with another GSTIN is still offered', { suppliers: [{ id: 's1', name: 'Apex Distributors', gstNumber: GSTIN.replace('36', '29').replace(/.$/, 'W') }] }],
    ['a second read of a rate on a line that disagrees is still open', { lines: [{ line: rated('line-a', '6', '6', '0'), flags: ['independent_read_disagrees_cgstPercent=9'] }] }],
  ])('raises nothing when %s', (_label, overrides) => {
    expect(stateFix(overrides)).toBeUndefined();
  });

  it('raises nothing while the bill reads 0% GST on every line, where the GST rate row asks instead', () => {
    const zero = suggestedFixes(input({
      clinicGstin: GSTIN, header: header(), lines: entries(rated('line-a', '0', '0', '0')),
      printedAmounts: { taxableAmount: 1000, totalGst: 180, totalCgst: 0, totalSgst: 0, totalIgst: 0, items: [{ taxableAmount: 1000, gstAmount: 0, lineTotal: 1180 }] },
      totals: { taxableAmount: 1000, totalGst: 0, tcsAmount: 0, rounding: 0 },
    }));
    expect(zero.map(fix => fix.id)).toContain('lines:gst-rate');
    expect(zero.map(fix => fix.id)).not.toContain('lines:gst-state');
  });

  describe('the round-off beside it', () => {
    const smallBill = (printedNet: number, overrides: Partial<SuggestedFixInput> = {}) => input({
      clinicGstin: OTHER_STATE_CLINIC, lines: entries(rated('line-a', '2.5', '2.5', '0')).map(entry => ({ ...entry, line: { ...entry.line, quantityPurchased: '1', purchaseRate: '25' } })),
      printedAmounts: { netPayable: printedNet }, totals: { taxableAmount: 25, totalGst: 1.26, tcsAmount: 0, rounding: 0 }, ...overrides,
    });
    const ids = (fixes: SuggestedFix[]) => fixes.map(fix => fix.id);

    it('is worked out from the lines the picked tax produces, and one Accept saves both', () => {
      const fixes = suggestedFixes(smallBill(26.5));
      const rounding = fixes.find(fix => fix.id === 'header:rounding')!;
      expect(rounding).toMatchObject({ preselect: 0 });
      expect(rounding.choices[0].text).toBe('Rounding 0.25 with the GST change');
      expect(patchOf(rounding, 0)).toEqual({ target: 'header', values: { rounding: '0.25' } });
      const plan = planFixes(appliedFixes(fixes, {}));
      expect(plan.lines['line-a']).toEqual({ cgstPercent: '0', sgstPercent: '0', igstPercent: '5' });
      expect(plan.header).toEqual({ rounding: '0.25' });
    });

    it('offers no round-off the picked tax already settles, not one from the split it replaces', () => {
      expect(ids(suggestedFixes(smallBill(26.25)))).not.toContain('header:rounding');
    });

    it('brings the picked tax with it when applied on its own', () => {
      const rounding = suggestedFixes(smallBill(26.5)).find(fix => fix.id === 'header:rounding')!;
      const plan = planFixes(appliedFixes([rounding], pickFix({}, rounding, 0)));
      expect(plan.lines['line-a']).toEqual({ cgstPercent: '0', sgstPercent: '0', igstPercent: '5' });
      expect(plan.header).toEqual({ rounding: '0.25' });
    });

    it('does not apply beside another choice on the GST rate row', () => {
      const fixes = suggestedFixes(smallBill(26.5));
      const state = fixes.find(fix => fix.id === 'lines:gst-state')!;
      const plan = planFixes(appliedFixes(fixes, pickFix({}, state, 2)));
      expect(plan.header).toEqual({});
      expect(plan.keeps).toHaveLength(1);
    });

    it('is offered again when staff keep the bill as printed, from the totals that stay', () => {
      const fix = suggestedFixes(smallBill(26.25)).find(entry => entry.id === 'lines:gst-state')!;
      const { keeps } = planFixes(appliedFixes([fix], pickFix({}, fix, 2)));
      const rounding = suggestedFixes(smallBill(26.25, { keptGstSplits: keeps })).find(entry => entry.id === 'header:rounding')!;
      expect(patchOf(rounding, 0)).toEqual({ target: 'header', values: { rounding: '-0.01' } });
    });

    it('is still offered beside a tax that the GSTINs leave as printed', () => {
      expect(ids(suggestedFixes(smallBill(26.25, { clinicGstin: GSTIN })))).toContain('header:rounding');
    });
  });
});
