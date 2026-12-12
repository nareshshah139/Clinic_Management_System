import { calculateLine, calculateTotals, missingStockFieldErrors } from '@/lib/purchase-commit-preflight';
import { assessCatalogue, type CatalogueRow } from '@/lib/purchase-invoice-catalogue';
import type { HeaderForm, LineForm, MasterMatch } from '@/lib/purchase-invoice-types';
import { purchaseReviewRows, readOnlyReviewRows, reviewInputError, ROW_COPY, type ReviewRow, type ReviewRowsInput, type RowInput } from '@/lib/purchase-review-rows';
import { appliedFixes, pickFix, planFixes, type SavedSupplier } from '@/lib/purchase-suggested-fixes';
import tenLineExtract from '../fixtures/purchase-ten-line-extract.json';
import oneLineExtract from '../fixtures/purchase-one-line-extract.json';

type Draft = Record<string, any>;
type Extract = { draft: Draft; masterMatches: { matches: unknown[] }; extraction: { flags: string[] } };

const text = (value: unknown, fallback = '') => (value === null || value === undefined ? fallback : String(value));

function headerFromDraft(draft: Draft): HeaderForm {
  const unclear = (draft.ocrFlags || []).some((flag: string) => /uncertain.*bill.?type/i.test(flag));
  return {
    distributorName: text(draft.distributorName), distributorAddress: text(draft.distributorAddress), distributorGstin: text(draft.distributorGstin).toUpperCase(),
    distributorDlNo: text(draft.distributorDlNo), distributorFoodLicense: text(draft.distributorFoodLicense), invoiceNumber: text(draft.invoiceNumber),
    invoiceDate: text(draft.invoiceDate), goodsReceivedDate: text(draft.goodsReceivedDate, '2026-12-11'),
    billType: unclear ? '' : draft.billType === 'CREDIT' ? 'CREDIT' : draft.billType === 'CASH' ? 'CASH' : '', dueDate: text(draft.dueDate),
    eWayBillNo: '', casesTransport: '', lrNo: '', salesmanName: text(draft.salesmanName), salesmanContact: '', buyerCode: text(draft.buyerCode),
    doctorNameOrRegNo: '', urcCode: '', handwrittenNotes: '', source: 'OCR',
    tradeDiscount: text(draft.tradeDiscount, '0'), specialDiscount: text(draft.specialDiscount, '0'), cashDiscount: text(draft.cashDiscount, '0'),
    damageAdjustment: text(draft.damageAdjustment, '0'), visibilityAmount: text(draft.visibilityAmount, '0'), creditDebitAdjustment: text(draft.creditDebitAdjustment, '0'),
    tcsAmount: text(draft.tcsAmount, '0'), rounding: text(draft.rounding, '0'),
  };
}

const lineFromItem = (item: Draft, index: number): LineForm => ({
  localId: `line-${index + 1}`, serialNumber: text(item.serialNumber, String(index + 1)), productName: text(item.productName), manufacturer: text(item.manufacturer),
  packSize: text(item.packSize), packUnitType: text(item.packUnitType), likelyPackUnitType: item.likelyPackUnitType || undefined, hsnCode: text(item.hsnCode),
  batchNumber: text(item.batchNumber), expiryMonth: text(item.expiryMonth), expiryYear: text(item.expiryYear), quantityPurchased: text(item.quantityPurchased, '1'),
  freeQuantity: text(item.freeQuantity, '0'), mrp: text(item.mrp, '0'), oldMrp: text(item.oldMrp), discountPercent: text(item.discountPercent, '0'),
  specialDiscountPercent: text(item.specialDiscountPercent, '0'), schemeAmount: text(item.schemeAmount, '0'), purchaseRate: text(item.purchaseRate, '0'),
  cgstPercent: text(item.cgstPercent, '6'), sgstPercent: text(item.sgstPercent, '6'), igstPercent: text(item.igstPercent, '0'),
  ocrConfidence: text(item.ocrConfidence), ocrFlags: (item.ocrFlags || []).join(', '),
});

function buildInput(header: HeaderForm, lines: LineForm[], flags: { header: string[]; lines: string[][] }, printed: Draft | null, matches: unknown, overrides: Partial<ReviewRowsInput> = {}): ReviewRowsInput {
  const catalogue: CatalogueRow[] = assessCatalogue(lines, matches);
  return {
    header, headerFlags: flags.header, headerLearned: [], lines: lines.map((line, index) => ({ line, flags: flags.lines[index] ?? [] })), printedAmounts: printed,
    totals: calculateTotals(header, lines), catalogue, masterMatches: ((matches as { matches?: MasterMatch[] })?.matches ?? []), matchedLines: new Set(), suppliers: [], canSaveSupplier: true,
    today: '2026-12-11', missingStockFields: missingStockFieldErrors(header, lines), serverIssues: [],
    catalogueStatus: 'assessed', canCreateProducts: true, canEditProduct: true, ...overrides,
  };
}

function scanned(extract: Extract, overrides: Partial<ReviewRowsInput> = {}) {
  const { draft } = extract;
  const lines = draft.items.map(lineFromItem);
  return buildInput(headerFromDraft(draft), lines, {
    header: draft.ocrFlags || extract.extraction.flags || [], lines: draft.items.map((item: Draft) => item.ocrFlags || []),
  }, draft, extract.masterMatches, overrides);
}

const oneLine = (overrides: Partial<ReviewRowsInput> = {}) => scanned(oneLineExtract as unknown as Extract, overrides);
const tenLineOld = (overrides: Partial<ReviewRowsInput> = {}) => scanned(tenLineExtract as unknown as Extract, overrides);

function tenLineFresh(overrides: Partial<ReviewRowsInput> = {}) {
  const base = tenLineExtract as unknown as Extract;
  const { totalCgst: _c, totalSgst: _s, totalIgst: _i, ...footer } = base.draft;
  const draft = { ...footer, items: base.draft.items.map((item: Draft) => ({ ...item, cgstPercent: 9, sgstPercent: 9 })) };
  return scanned({ ...base, draft }, overrides);
}

const shape = (rows: readonly ReviewRow[]) => rows.map(row => [row.kind, row.where, row.what, row.blocking]);
const only = <T,>(rows: readonly T[]) => { expect(rows).toHaveLength(1); return rows[0]; };
const rowOf = (rows: readonly ReviewRow[], kind: ReviewRow['kind']) => only(rows.filter(row => row.kind === kind));

describe('the review rows of a one-line scan (unclear bill type, no drug licence, one new product)', () => {
  const result = purchaseReviewRows(oneLine());

  it('are the supplier, the payment, the drug licence, the stock unit and the new product, in that order', () => {
    expect(shape(result.rows)).toEqual([
      ['supplier', 'Bill', 'Supplier', false],
      ['payment', 'Bill', 'Payment', true],
      ['header-field', 'Bill', 'Drug licence no.', true],
      ['stock-unit', 'Line 1', 'Stock unit', true],
      ['new-products', '', 'New products', true],
    ]);
    expect(result.blockingCount).toBe(4);
  });

  it('offers to save the supplier as an optional row that is not picked', () => {
    const row = rowOf(result.rows, 'supplier');
    expect(row.billValue).toBe('SAMPLE MEDICAL SUPPLIES PRIVATE LIMITED · 36AABCT7314K1Z7 · not saved yet');
    expect(row).toMatchObject({ preselect: null, blocking: false });
    expect(row.choices.map(choice => choice.label)).toEqual(['Save SAMPLE MEDICAL SUPPLIES PRIVATE LIMITED · 36AABCT7314K1Z7 as a new supplier']);
  });

  it('asks Credit or Cash on one Payment row and picks neither', () => {
    const row = rowOf(result.rows, 'payment');
    expect(row).toMatchObject({ billValue: 'Not clear on the bill', preselect: null, blocking: true, covers: ['header:billType', 'header:dueDate'] });
    expect(row.choices.map(choice => choice.label)).toEqual(['Credit, due 21 Dec 2026', 'Cash']);
    expect(row.notes).toEqual(['30 days credit by default']);
  });

  it('asks for the drug licence number with an input, since the scan did not read it', () => {
    const row = rowOf(result.rows, 'header-field');
    expect(row).toMatchObject({ billValue: 'Not read', choices: [], target: 'distributor-dl', covers: ['header:distributorDlNo'] });
    expect(row.input).toEqual({ field: 'distributorDlNo', label: 'Drug licence no.', value: '', type: 'text' });
  });

  it('suggests the scan\'s stock unit, picked, for the line whose bill prints none', () => {
    const row = rowOf(result.rows, 'stock-unit');
    expect(row).toMatchObject({ billValue: 'Not printed', preselect: 0, lines: [0], covers: ['line-1:packUnitType'], cropField: 'line-1-unit' });
    expect(row.choices.map(choice => choice.label)).toEqual(['Bottle']);
  });

  it('groups the line that is not in inventory into one New products row that carries its line index and nothing about creating it', () => {
    const row = rowOf(result.rows, 'new-products');
    expect(row.lines).toEqual([0]);
    expect(row).toMatchObject({ canAct: true, choices: [], blocking: true });
  });

  it('accepts only the stock unit in Accept suggested', () => {
    expect(result.acceptable).toEqual([rowOf(result.rows, 'stock-unit').fixKey]);
  });

  it('shows DL, bill type and stock unit each in one row only', () => {
    for (const key of ['header:distributorDlNo', 'header:billType', 'header:dueDate', 'line-1:packUnitType']) {
      expect(result.rows.filter(row => row.covers.includes(key))).toHaveLength(1);
    }
  });

  it('shows a row once the payment is chosen, and no new row appears for the same fields', () => {
    const payment = rowOf(result.rows, 'payment');
    const plan = planFixes(appliedFixes([payment.fix!], { [payment.fixKey!]: 0 }));
    const next = purchaseReviewRows(oneLine({ header: { ...oneLine().header, ...plan.header } as HeaderForm, headerFlags: ['missing_distributorDlNo'] }));
    expect(shape(next.rows)).toEqual([
      ['supplier', 'Bill', 'Supplier', false], ['header-field', 'Bill', 'Drug licence no.', true], ['stock-unit', 'Line 1', 'Stock unit', true], ['new-products', '', 'New products', true],
    ]);
    expect(next.blockingCount).toBe(3);
  });
});

describe('the review rows of a fresh ten-line scan (O read for Q in the GSTIN, credit with no due date, rows read 9% + 9%)', () => {
  const result = purchaseReviewRows(tenLineFresh());

  it('are the GSTIN repair, the supplier, the payment, the HSN second read, two stock-unit groups and the new products, in that order', () => {
    expect(shape(result.rows)).toEqual([
      ['supplier-gstin', 'Bill', 'Supplier GSTIN', false],
      ['supplier', 'Bill', 'Supplier', false],
      ['payment', 'Bill', 'Payment', true],
      ['second-read', 'Line 9', 'HSN', false],
      ['stock-unit', 'Lines 1, 2, 3, 5, 6, 7, 8, 10', 'Stock unit', true],
      ['stock-unit', 'Lines 4, 9', 'Stock unit', true],
      ['new-products', '', 'New products', true],
    ]);
    expect(result.blockingCount).toBe(4);
    expect(new Set(result.rows.map(row => row.key)).size).toBe(result.rows.length);
  });

  it('shows the misread GSTIN as failing the check and picks the one repair that passes', () => {
    const row = rowOf(result.rows, 'supplier-gstin');
    expect(row).toMatchObject({ billValue: `36AAOFS4821K1ZP · ${ROW_COPY.failsGstinCheck}`, preselect: 0, blocking: false });
    expect(row.choices.map(choice => choice.label)).toEqual(['36AAQFS4821K1ZP']);
  });

  it('shows the credit bill with no due date, and offers 30 days because the supplier is not saved', () => {
    const row = rowOf(result.rows, 'payment');
    expect(row).toMatchObject({ billValue: 'Credit, no due date', preselect: null, blocking: true });
    expect(row.choices.map(choice => choice.label)).toEqual(['Credit, due 30 Dec 2026', 'Cash']);
    expect(row.notes).toEqual(['30 days credit by default']);
  });

  it('offers the HSN second read of line 9 against the bill value, unpicked and not blocking', () => {
    const row = rowOf(result.rows, 'second-read');
    expect(row).toMatchObject({ billValue: '33049990', preselect: null, blocking: false, cropField: 'line-9-hsn', lines: [8] });
    expect(row.choices.map(choice => choice.label)).toEqual(['33049990', 'Read again as 330499']);
  });

  it('groups the stock units by the unit the scan judged, one row each, and shows no crop for a row that changes several lines', () => {
    const [bottles, tubes] = result.rows.filter(row => row.kind === 'stock-unit');
    expect(bottles).toMatchObject({ lines: [0, 1, 2, 4, 5, 6, 7, 9], preselect: 0, cropField: undefined });
    expect(bottles.choices.map(choice => choice.label)).toEqual(['Bottle']);
    expect(tubes).toMatchObject({ lines: [3, 8], preselect: 0 });
    expect(tubes.choices.map(choice => choice.label)).toEqual(['Tube']);
  });

  it('carries all ten lines in one New products row', () => {
    expect(rowOf(result.rows, 'new-products').lines).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('accepts the GSTIN repair and both stock units, and leaves the supplier, payment and HSN to staff', () => {
    expect(result.acceptable).toEqual(result.rows.filter(row => ['supplier-gstin', 'stock-unit'].includes(row.kind)).map(row => row.fixKey));
    expect(result.acceptable).toHaveLength(3);
  });

  it('has no Bill total row, because the rows read the rate', () => {
    expect(result.rows.some(row => row.kind === 'bill-total')).toBe(false);
  });

  it('does not make the GSTIN row block, so repairing it is a click saved rather than a click owed', () => {
    expect(rowOf(result.rows, 'supplier-gstin').blocking).toBe(false);
  });
});

describe('the ten-line bill as the old scan read it (every GST rate at 0%, split printed as 0)', () => {
  it('adds one GST rate row, between the payment and the line rows, that offers both tax types unpicked and says what the bill reads', () => {
    const result = purchaseReviewRows(tenLineOld());
    expect(shape(result.rows).map(entry => entry.slice(0, 3))).toEqual([
      ['supplier-gstin', 'Bill', 'Supplier GSTIN'], ['supplier', 'Bill', 'Supplier'], ['payment', 'Bill', 'Payment'], ['bill-total', 'Lines 1–10', 'GST rate'],
      ['second-read', 'Line 9', 'HSN'], ['stock-unit', 'Lines 1, 2, 3, 5, 6, 7, 8, 10', 'Stock unit'], ['stock-unit', 'Lines 4, 9', 'Stock unit'], ['new-products', '', 'New products'],
    ]);
    const row = rowOf(result.rows, 'bill-total');
    expect(row).toMatchObject({ blocking: true, billValue: '0% GST on every line', preselect: null });
    expect(row.choices.map(choice => choice.label)).toEqual(['Same state: CGST 9% + SGST 9%', 'Other state: IGST 18%']);
    expect(row.notes).toEqual([
      'Bill reads 0% on every line; printed GST total Rs 12439.74 is 18% of taxable Rs 69109.66',
      'Supplier GSTIN state 36',
      'Line GST and CGST/SGST amounts the bill does not print are left blank',
    ]);
    expect(result.blockingCount).toBe(5);
  });

  it('collapses the printed GST total, the net payable and every line difference into that one row', () => {
    const rows = purchaseReviewRows(tenLineOld()).rows;
    expect(rows.filter(row => row.covers.includes('header:bill-total'))).toHaveLength(1);
    expect(rows.some(row => row.kind === 'check')).toBe(false);
  });

  it('leaves the GST rate out of Accept suggested when no clinic GSTIN is known to compare with', () => {
    const result = purchaseReviewRows(tenLineOld());
    const row = rowOf(result.rows, 'bill-total');
    expect(row.preselect).toBeNull();
    expect(result.acceptable).not.toContain(row.fixKey);
    expect(result.blockingCount).toBe(5);
  });

  describe('once the supplier GSTIN and the clinic GSTIN say which tax applies', () => {
    const SUPPLIER = '36ABCDE1234F1Z1';
    const CLINIC_SAME_STATE = '36AAAAA0000A1Z3';
    const CLINIC_OTHER_STATE = '29AAAAA0000A1ZY';
    const CLINIC_FAILS_CHECK = '36AAAAA0000A1Z4';
    const readable = (overrides: Partial<ReviewRowsInput> = {}) => {
      const base = tenLineOld();
      return tenLineOld({ header: { ...base.header, distributorGstin: SUPPLIER }, ...overrides });
    };
    const gstRate = (result: ReturnType<typeof purchaseReviewRows>) => rowOf(result.rows, 'bill-total');

    it('picks Same state when both GSTINs name one state, and counts it in Accept suggested', () => {
      const result = purchaseReviewRows(readable({ clinicGstin: CLINIC_SAME_STATE }));
      const row = gstRate(result);
      expect(row.preselect).toBe(0);
      expect(row.choices[0].label).toBe('Same state: CGST 9% + SGST 9%');
      expect(row.notes).toContain('Supplier GSTIN state 36, clinic GSTIN state 36');
      expect(result.acceptable).toContain(row.fixKey);
      expect(result.rows.filter(entry => result.acceptable.includes(entry.fixKey!)).map(entry => entry.kind).sort()).toEqual(['bill-total', 'stock-unit', 'stock-unit']);
      expect(row.blocking).toBe(true);
    });

    it('picks Other state when the clinic is in another state', () => {
      const result = purchaseReviewRows(readable({ clinicGstin: CLINIC_OTHER_STATE }));
      const row = gstRate(result);
      expect(row.preselect).toBe(1);
      expect(row.choices[1].label).toBe('Other state: IGST 18%');
      expect(result.acceptable).toContain(row.fixKey);
    });

    it('plans the picked tax for every line when Accept suggested takes it, and changes nothing else on the lines', () => {
      const result = purchaseReviewRows(readable({ clinicGstin: CLINIC_SAME_STATE }));
      const row = gstRate(result);
      const plan = planFixes(appliedFixes([row.fix!], {}));
      expect(Object.keys(plan.lines)).toHaveLength(10);
      expect(Object.values(plan.lines).every(values => values.cgstPercent === '9' && values.sgstPercent === '9' && values.igstPercent === '0')).toBe(true);
      expect(plan.amounts).toEqual({ totalCgst: null, totalSgst: null, totalIgst: null });
    });

    it('lets staff pick the other tax instead', () => {
      const row = gstRate(purchaseReviewRows(readable({ clinicGstin: CLINIC_SAME_STATE })));
      const plan = planFixes(appliedFixes([row.fix!], pickFix({}, row.fix!, 1)));
      expect(Object.values(plan.lines).every(values => values.cgstPercent === '0' && values.igstPercent === '18')).toBe(true);
    });

    it.each([
      ['has none', undefined],
      ['is blank', '  '],
      ['is not in the GSTIN format', '36ABC'],
      ['fails its check digit', CLINIC_FAILS_CHECK],
    ])('picks neither tax, and keeps the row out of Accept suggested, when the clinic GSTIN %s', (_label, clinicGstin) => {
      const result = purchaseReviewRows(readable({ clinicGstin }));
      const row = gstRate(result);
      expect(row.preselect).toBeNull();
      expect(result.acceptable).not.toContain(row.fixKey);
    });

    it('picks neither tax while the supplier GSTIN as read fails its check digit, even when a repair is offered', () => {
      const result = purchaseReviewRows(tenLineOld({ clinicGstin: CLINIC_SAME_STATE }));
      const row = gstRate(result);
      expect(rowOf(result.rows, 'supplier-gstin').preselect).toBe(0);
      expect(row.preselect).toBeNull();
      expect(result.acceptable).not.toContain(row.fixKey);
    });

    it('picks neither tax when the bill has no supplier GSTIN', () => {
      const base = tenLineOld();
      const result = purchaseReviewRows(tenLineOld({ header: { ...base.header, distributorGstin: '' }, clinicGstin: CLINIC_SAME_STATE }));
      expect(gstRate(result).preselect).toBeNull();
    });
  });

  it('plans the rate for every line and marks only the unprinted splits and line GST as not printed, when a chip is chosen', () => {
    const row = rowOf(purchaseReviewRows(tenLineOld()).rows, 'bill-total');
    const plan = planFixes(appliedFixes([row.fix!], pickFix({}, row.fix!, 1)));
    expect(Object.keys(plan.lines)).toHaveLength(10);
    expect(Object.values(plan.lines).every(values => values.cgstPercent === '0' && values.sgstPercent === '0' && values.igstPercent === '18')).toBe(true);
    expect(plan.amounts).toEqual({ totalCgst: null, totalSgst: null, totalIgst: null });
    expect(plan.reportedLines).toEqual({ 'line-8': { gstAmount: null } });
    expect(plan.header).toEqual({});
    expect(plan.products).toEqual([]);
    expect(plan.newSupplier).toBeNull();
  });

  it('shows the Bill total row without choices, and points at the amounts, when no slab fits the printed GST', () => {
    const base = tenLineOld();
    const result = purchaseReviewRows({ ...base, printedAmounts: { ...base.printedAmounts, totalGst: 5000, netPayable: 74109.26 } });
    const row = rowOf(result.rows, 'bill-total');
    expect(row).toMatchObject({ blocking: true, choices: [], target: 'purchase-totals', preselect: null });
    expect(row.fix).toBeUndefined();
    expect(result.acceptable).not.toContain(row.fixKey);
    expect(row.notes).toEqual(['Lines add up to ₹69,109.26, ₹5,000.00 short of the bill.']);
  });

  it('says the lines run over the bill when the bill prints less than the lines add up to', () => {
    const base = tenLineOld();
    const row = rowOf(purchaseReviewRows({ ...base, printedAmounts: { ...base.printedAmounts, totalGst: 5000, netPayable: 60000 } }).rows, 'bill-total');
    expect(row.notes).toEqual(['Lines add up to ₹69,109.26, ₹9,109.26 over the bill.']);
  });

  it('raises no printed-amount row for a split the footer reads as 0 once the rows carry the 18%', () => {
    const taxed = tenLineOld();
    const lines = taxed.lines.map(({ line, flags }) => ({ line: { ...line, cgstPercent: '9', sgstPercent: '9' }, flags }));
    const result = purchaseReviewRows({ ...taxed, lines, totals: calculateTotals(taxed.header, lines.map(entry => entry.line)) });
    expect(result.rows.map(row => row.kind)).not.toContain('bill-total');
    expect(result.rows.map(row => row.kind)).not.toContain('check');
  });
});

describe('a printed line amount that does not match its line', () => {
  type Amount = 'taxableAmount' | 'gstAmount' | 'lineTotal';
  const misread = (changes: Partial<Record<Amount, number>>, header: Draft = {}) => {
    const base = oneLine();
    const printed = base.printedAmounts as Draft;
    return purchaseReviewRows({ ...base, printedAmounts: { ...printed, ...header, items: [{ ...printed.items[0], ...changes }] } });
  };
  const lineRows = (result: ReturnType<typeof purchaseReviewRows>) => result.rows.filter(row => row.covers.some(key => key.startsWith('line-1:reported:')));

  it('is one row on that line, with its own message, and no Bill total row', () => {
    const result = misread({ gstAmount: 4622.98 });
    const row = only(lineRows(result));
    expect(row).toMatchObject({
      kind: 'check', where: 'Line 1', what: ROW_COPY.printedAmounts, blocking: true, lines: [0],
      billValue: 'Printed GST differs from the calculated amount. Correct the printed value or line entries against the original.',
      covers: ['line-1:reported:gstAmount'],
    });
    expect(result.rows.some(entry => entry.kind === 'bill-total')).toBe(false);
  });

  it('points Edit at that line\'s own reported amount, not at the footer', () => {
    expect(only(lineRows(misread({ gstAmount: 4622.98 }))).target).toBe('line-1-reported-gstAmount');
    expect(only(lineRows(misread({ lineTotal: 30000 }))).target).toBe('line-1-reported-lineTotal');
    expect(only(lineRows(misread({ taxableAmount: 25000 }))).target).toBe('line-1-reported-taxableAmount');
  });

  it('keeps every difference on the line in the one row, first difference first', () => {
    const row = only(lineRows(misread({ taxableAmount: 25000, lineTotal: 30000 })));
    expect(row.covers).toEqual(['line-1:reported:taxableAmount', 'line-1:reported:lineTotal']);
    expect(row.target).toBe('line-1-reported-taxableAmount');
    expect(row.billValue).toMatch(/^Printed Taxable differs/);
    expect(row.notes).toEqual(['Printed Line total differs from the calculated amount. Correct the printed value or line entries against the original.']);
  });

  it('says what is wrong when the printed amount is negative', () => {
    const row = only(lineRows(misread({ gstAmount: -5 })));
    expect(row.billValue).toBe('Reported GST: enter a non-negative amount from the invoice.');
    expect(row.target).toBe('line-1-reported-gstAmount');
  });

  it('leaves a printed footer difference in the Bill total row, beside the line row', () => {
    const result = misread({ gstAmount: 4622.98 }, { netPayable: 30341 });
    expect(rowOf(result.rows, 'bill-total')).toMatchObject({ covers: ['header:bill-total'], target: 'purchase-totals' });
    expect(only(lineRows(result)).kind).toBe('check');
  });

  it('is counted as one thing left to fix on its own', () => {
    const clean = purchaseReviewRows(oneLine());
    expect(misread({ gstAmount: 4622.98 }).blockingCount).toBe(clean.blockingCount + 1);
  });
});

describe('printed line amounts that do not match on several lines', () => {
  type Amount = 'taxableAmount' | 'gstAmount' | 'lineTotal';
  type Changes = Record<number, Partial<Record<Amount, number>>>;
  const misread = (changes: Changes, base: ReviewRowsInput = tenLineFresh()) => {
    const printed = base.printedAmounts as Draft;
    const items = (printed.items as Draft[]).map((item, index) => ({ ...item, ...changes[index] }));
    return purchaseReviewRows({ ...base, printedAmounts: { ...printed, items } });
  };
  const amountRows = (result: ReturnType<typeof purchaseReviewRows>) => result.rows.filter(row => row.what === ROW_COPY.printedAmounts);
  const clean = () => purchaseReviewRows(tenLineFresh());
  const wrongGst: Changes = { 1: { gstAmount: 9000 }, 4: { gstAmount: 9000 }, 6: { gstAmount: 9000 } };

  it('shows nothing for a bill whose printed line amounts all match', () => {
    expect(amountRows(clean())).toEqual([]);
  });

  it('groups two or more lines into one row that names the lines', () => {
    const row = only(amountRows(misread(wrongGst)));
    expect(row).toMatchObject({ kind: 'check', where: 'Lines 2, 5, 7', what: 'Printed amounts', blocking: true, lines: [1, 4, 6] });
    expect(row.covers).toEqual(['line-2:reported:gstAmount', 'line-5:reported:gstAmount', 'line-7:reported:gstAmount']);
  });

  it('counts the group as one thing left to fix', () => {
    expect(misread(wrongGst).blockingCount).toBe(clean().blockingCount + 1);
  });

  it('names how many printed amounts differ from the calculated ones', () => {
    expect(only(amountRows(misread(wrongGst))).billValue).toBe('3 printed amounts differ from the calculated amounts');
  });

  it('counts every printed amount of a line, not one per line', () => {
    const base = tenLineFresh();
    const calculated = (index: number) => calculateLine(base.lines[index].line);
    const changes: Changes = { 1: { gstAmount: calculated(1).gst + 10, lineTotal: calculated(1).total + 10 }, 4: { taxableAmount: calculated(4).taxable + 5 } };
    expect(only(amountRows(misread(changes, base))).billValue).toBe('3 printed amounts differ from the calculated amounts');
  });

  it('gives each line its own jump to that line\'s reported amount, and no choice that changes anything', () => {
    const row = only(amountRows(misread({ ...wrongGst, 4: { taxableAmount: 99999, gstAmount: 9000 } })));
    expect(row.jumps).toEqual([
      { lineIndex: 1, label: 'Line 2', target: 'line-2-reported-gstAmount' },
      { lineIndex: 4, label: 'Line 5', target: 'line-5-reported-taxableAmount' },
      { lineIndex: 6, label: 'Line 7', target: 'line-7-reported-gstAmount' },
    ]);
    expect(row.choices).toEqual([]);
    expect(row.fix).toBeUndefined();
    expect(row.preselect).toBeNull();
    expect(row.target).toBe('line-2-reported-gstAmount');
    expect(misread(wrongGst).acceptable).toEqual(clean().acceptable);
  });

  it('drops a line from the group once its printed amount is right, and goes back to one row for the last line', () => {
    const two = only(amountRows(misread({ 1: wrongGst[1], 6: wrongGst[6] })));
    expect(two).toMatchObject({ where: 'Lines 2, 7', lines: [1, 6], key: only(amountRows(misread(wrongGst))).key });
    expect(two.jumps?.map(jump => jump.label)).toEqual(['Line 2', 'Line 7']);
    const one = only(amountRows(misread({ 6: wrongGst[6] })));
    expect(one).toMatchObject({ where: 'Line 7', lines: [6], key: two.key, covers: ['line-7:reported:gstAmount'], target: 'line-7-reported-gstAmount' });
    expect(one.billValue).toBe('Printed GST differs from the calculated amount. Correct the printed value or line entries against the original.');
    expect(one.jumps).toBeUndefined();
  });

  it('writes contiguous lines as a span and keeps every line in the group', () => {
    const row = only(amountRows(misread({ 2: wrongGst[1], 3: wrongGst[1], 4: wrongGst[1] })));
    expect(row.where).toBe('Lines 3–5');
    expect(row.jumps?.map(jump => jump.label)).toEqual(['Line 3', 'Line 4', 'Line 5']);
  });

  it('keeps one line as its own row', () => {
    const result = misread({ 1: wrongGst[1] });
    expect(only(amountRows(result))).toMatchObject({ where: 'Line 2', lines: [1] });
  });

  describe('beside the rows that already carry some printed amounts', () => {
    it('keeps the lines whose GST and line total the GST rate row carries out of the group', () => {
      const base = tenLineOld();
      const result = misread({ 2: { taxableAmount: 70000 }, 5: { taxableAmount: 70000 } }, base);
      expect(rowOf(result.rows, 'bill-total').what).toBe('GST rate');
      const row = only(amountRows(result));
      expect(row.where).toBe('Lines 3, 6');
      expect(row.covers).toEqual(['line-3:reported:taxableAmount', 'line-6:reported:taxableAmount']);
    });

    it('raises no printed-amounts row for lines the GST rate row alone explains', () => {
      expect(amountRows(purchaseReviewRows(tenLineOld()))).toEqual([]);
    });

    it('keeps the lines whose printed total is the product value in their own Line total rows, outside the group', () => {
      const base = tenLineFresh();
      const gross = (index: number) => calculateLine(base.lines[index].line).gross;
      const changes: Changes = { 1: { lineTotal: gross(1) }, 4: { lineTotal: gross(4) }, 2: wrongGst[1], 6: wrongGst[1] };
      const result = misread(changes, base);
      expect(result.rows.filter(row => row.what === 'Line total').map(row => row.where)).toEqual(['Line 2', 'Line 5']);
      expect(only(amountRows(result)).where).toBe('Lines 3, 7');
    });
  });
});

describe('what Accept suggested may take', () => {
  const savedTenLine: SavedSupplier = { id: 's1', name: 'SAMPLE PHARMA DISTRIBUTORS', gstNumber: '36AAQFS4821K1ZP', creditDays: 45 };

  it('never takes a new supplier, a payment for an unsaved supplier, a second read, a product create or a tax change that no GSTIN settles', () => {
    const result = purchaseReviewRows(tenLineOld());
    const taken = result.rows.filter(row => result.acceptable.includes(row.fixKey!));
    expect(taken.map(row => row.kind).sort()).toEqual(['stock-unit', 'stock-unit', 'supplier-gstin']);
    expect(result.rows.filter(row => ['supplier', 'payment', 'second-read', 'new-products', 'bill-total'].includes(row.kind)).every(row => !result.acceptable.includes(row.fixKey!))).toBe(true);
  });

  it('is exactly the rows whose suggested fix starts picked', () => {
    for (const input of [oneLine(), tenLineFresh(), tenLineOld(), tenLineOld({ suppliers: [savedTenLine] })]) {
      const result = purchaseReviewRows(input);
      expect(result.acceptable).toEqual(result.rows.filter(row => row.fix && row.preselect !== null).map(row => row.fixKey));
    }
  });

  it('takes the due date of a saved supplier whose GSTIN matches the bill, and the saved supplier itself', () => {
    const result = purchaseReviewRows(tenLineFresh({ suppliers: [savedTenLine] }));
    const kinds = result.rows.filter(row => result.acceptable.includes(row.fixKey!)).map(row => row.kind);
    expect(kinds).toEqual(expect.arrayContaining(['payment', 'stock-unit']));
    expect(rowOf(result.rows, 'payment').choices[0].label).toBe('Credit, due 14 Jan 2027');
    expect(result.rows.some(row => row.kind === 'supplier')).toBe(false);
  });

  it('never takes the payment of a bill whose type is unclear, even for a saved supplier', () => {
    const result = purchaseReviewRows(oneLine({ suppliers: [{ id: 's9', name: 'SAMPLE MEDICAL SUPPLIES PRIVATE LIMITED', gstNumber: '36AABCT7314K1Z7', creditDays: 30 }] }));
    expect(rowOf(result.rows, 'payment').preselect).toBeNull();
    expect(result.acceptable).toHaveLength(1);
  });
});

describe('what the scan was unsure of, once it is valid', () => {
  it('becomes one non-blocking Compare row for valid uncertain values and for lines read under 98%', () => {
    const base = oneLine();
    const result = purchaseReviewRows({
      ...base, headerFlags: [...base.headerFlags, 'uncertain_invoiceNumber'],
      lines: [{ line: { ...base.lines[0].line, ocrConfidence: '0.91' }, flags: base.lines[0].flags }],
      serverIssues: ['Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.'],
    });
    const row = rowOf(result.rows, 'compare');
    expect(result.rows[result.rows.length - 1]).toBe(row);
    expect(row).toMatchObject({ where: '', what: 'Compare with the bill', blocking: false, choices: [] });
    expect(row.notes).toEqual(['The scan was unsure of 2 values. They are kept as read when you add stock.']);
    expect(row.items).toEqual([
      expect.objectContaining({ where: 'Bill', what: 'Invoice number', billValue: 'SB-26-100001' }),
      expect.objectContaining({ where: 'Line 1', what: 'Reading confidence', billValue: '91%', note: 'Line 1 read at 91% confidence; automatic import needs 98%' }),
    ]);
    expect(result.blockingCount).toBe(4);
    expect(result.rows.filter(entry => entry.what === 'Invoice number')).toHaveLength(0);
  });

  it('says one value in the singular', () => {
    const base = oneLine();
    const result = purchaseReviewRows({ ...base, headerFlags: [...base.headerFlags, 'uncertain_invoiceNumber'] });
    expect(rowOf(result.rows, 'compare').notes).toEqual(['The scan was unsure of 1 value. It is kept as read when you add stock.']);
  });

  describe('and the copy of it the server saved with the draft', () => {
    const FLAG = 'independent_read_disagrees_distributorGstin';
    const saved = (flag: string) => [`OCR: ${flag}`, `AUTO: OCR: ${flag}`];

    it('adds nothing to a flag the table already holds, so a valid value stays in Compare and Confirm stays reachable', () => {
      const base = oneLine();
      const headerFlags = [...base.headerFlags, FLAG];
      const live = purchaseReviewRows({ ...base, headerFlags });
      const reopened = purchaseReviewRows({ ...base, headerFlags, serverIssues: saved(FLAG) });
      expect(reopened.blockingCount).toBe(live.blockingCount);
      expect(reopened.rows.map(row => row.key)).toEqual(live.rows.map(row => row.key));
      expect(rowOf(reopened.rows, 'compare').items).toEqual(expect.arrayContaining([expect.objectContaining({ where: 'Bill', what: 'Supplier GSTIN' })]));
      expect(reopened.rows.some(row => row.covers.includes('header:distributorGstin'))).toBe(false);
    });

    it('settles a saved copy whose flag is no longer pending the way the flag would be, in Compare when the value is valid', () => {
      const base = oneLine();
      const reopened = purchaseReviewRows({ ...base, serverIssues: saved('uncertain_invoiceNumber') });
      expect(reopened.blockingCount).toBe(purchaseReviewRows(base).blockingCount);
      expect(rowOf(reopened.rows, 'compare').items).toEqual([expect.objectContaining({ where: 'Bill', what: 'Invoice number', billValue: 'SB-26-100001' })]);
      expect(reopened.rows.filter(row => row.covers.includes('header:invoiceNumber'))).toHaveLength(0);
    });

    it('keeps a saved copy whose value is invalid as one blocking row for that value', () => {
      const base = oneLine();
      const header = { ...base.header, distributorGstin: 'UNREADABLE' };
      const reopened = purchaseReviewRows({ ...base, header, headerFlags: [...base.headerFlags, FLAG], serverIssues: saved(FLAG) });
      expect(reopened.rows.filter(row => row.covers.includes('header:distributorGstin'))).toHaveLength(1);
      expect(reopened.rows.find(row => row.covers.includes('header:distributorGstin'))).toMatchObject({ kind: 'header-field', blocking: true });
    });

    it('keeps a saved copy no value can settle as its own blocking row', () => {
      const result = purchaseReviewRows({ ...oneLine(), serverIssues: saved('missing_pages') });
      expect(rowOf(result.rows, 'upload')).toMatchObject({ where: 'Bill', blocking: true, target: 'purchase-invoice-upload' });
    });

    it('still keeps a server blocker that is not a copy of a flag', () => {
      const base = oneLine();
      const result = purchaseReviewRows({ ...base, headerFlags: [...base.headerFlags, FLAG], serverIssues: [...saved(FLAG), 'AUTO: This is a historical invoice already in the inventory backfill'] });
      expect(rowOf(result.rows, 'check')).toMatchObject({ blocking: true, billValue: 'This invoice may already be included in opening stock.' });
    });
  });

  it('keeps an uncertain value that is empty or invalid as its own blocking row', () => {
    const base = oneLine();
    const result = purchaseReviewRows({ ...base, header: { ...base.header, invoiceNumber: '' }, headerFlags: [...base.headerFlags, 'uncertain_invoiceNumber'] });
    expect(result.rows.some(row => row.kind === 'compare')).toBe(false);
    expect(result.rows.filter(row => row.covers.includes('header:invoiceNumber'))).toHaveLength(1);
    expect(result.rows.find(row => row.covers.includes('header:invoiceNumber'))).toMatchObject({ kind: 'header-field', blocking: true });
  });
});

describe('a bill with nothing left to fix', () => {
  it('has no rows and no blocking count, so the table can say there is nothing to fix', () => {
    const base = tenLineFresh();
    const lines = base.lines.map(({ line, flags }) => ({ line: { ...line, packUnitType: line.likelyPackUnitType! }, flags: flags.filter(flag => !flag.startsWith('missing_') && !flag.startsWith('independent_')) }));
    const header = { ...base.header, dueDate: '2026-12-30', distributorGstin: '36AAQFS4821K1ZP' };
    const catalogue = assessCatalogue(lines.map(entry => entry.line), { matches: lines.map((_, lineIndex) => ({ lineIndex, catalogueResolution: { state: 'ready', product: { id: `d${lineIndex}`, name: 'X' } } })) });
    const result = purchaseReviewRows({
      ...base, header, lines, catalogue, missingStockFields: missingStockFieldErrors(header, lines.map(entry => entry.line)),
      headerFlags: [], suppliers: [{ id: 's1', name: 'SAMPLE PHARMA DISTRIBUTORS', gstNumber: '36AAQFS4821K1ZP' }],
    });
    expect(result).toEqual({ rows: [], blockingCount: 0, acceptable: [] });
    expect(ROW_COPY.nothingToFix).toBe('Nothing to fix. Compare with the bill, then add stock.');
  });
});

describe('a typed bill', () => {
  const typedLine = (index: number, overrides: Partial<LineForm> = {}): LineForm => ({
    localId: `line-${index + 1}`, serialNumber: String(index + 1), productName: `Product ${index + 1}`, manufacturer: '', packSize: '10', packUnitType: 'Strip', hsnCode: '3004',
    batchNumber: 'B1', expiryMonth: '12', expiryYear: '2099', quantityPurchased: '1', freeQuantity: '0', mrp: '10', oldMrp: '', discountPercent: '0', specialDiscountPercent: '0',
    schemeAmount: '0', purchaseRate: '5', cgstPercent: '6', sgstPercent: '6', igstPercent: '0', ocrConfidence: '', ocrFlags: '', ...overrides,
  });
  const typed = (lines: LineForm[]) => {
    const header = { ...headerFromDraft({ distributorName: 'Typed Supplier', distributorGstin: '36ABCDE1234F1Z1', distributorDlNo: 'DL-9', invoiceNumber: 'T-1', invoiceDate: '2026-12-01', billType: 'CASH' }), source: 'MANUAL' as const };
    const ready = { matches: lines.map((_, lineIndex) => ({ lineIndex, catalogueResolution: { state: 'ready', product: { id: `d${lineIndex}`, name: 'Saved' } } })) };
    return buildInput(header, lines, { header: [], lines: [] }, null, ready, { suppliers: null });
  };

  it('groups the empty required fields of a line into one row for that line, and skips a line that is complete', () => {
    const result = purchaseReviewRows(typed([typedLine(0, { packSize: '', packUnitType: '', hsnCode: '', batchNumber: '' }), typedLine(1), typedLine(2, { batchNumber: '' })]));
    expect(shape(result.rows)).toEqual([['line-fields', 'Line 1', '4 fields empty: batch, HSN, pack size, stock unit', true], ['line-fields', 'Line 3', '1 field empty: batch', true]]);
    const [first] = result.rows;
    expect(first).toMatchObject({ target: 'line-1-review', lines: [0], fields: ['batch', 'HSN', 'pack size', 'stock unit'], choices: [] });
    expect(first.covers).toEqual(['line-1:batchNumber', 'line-1:hsnCode', 'line-1:packSize', 'line-1:packUnitType']);
    expect(result.blockingCount).toBe(2);
  });

  it('adds no row for a complete typed bill', () => {
    expect(purchaseReviewRows(typed([typedLine(0), typedLine(1)]))).toEqual({ rows: [], blockingCount: 0, acceptable: [] });
  });

  it('asks for a missing required header field, in a row of its own with an input', () => {
    const input = typed([typedLine(0)]);
    const result = purchaseReviewRows({ ...input, header: { ...input.header, invoiceNumber: '', invoiceDate: '' } });
    expect(shape(result.rows)).toEqual([['header-field', 'Bill', 'Invoice number', true], ['header-field', 'Bill', 'Invoice date', true]]);
    expect(result.rows.map(row => row.input)).toEqual([
      { field: 'invoiceNumber', label: 'Invoice number', value: '', type: 'text' }, { field: 'invoiceDate', label: 'Invoice date', value: '', type: 'date' },
    ]);
  });
});

describe('the product checks', () => {
  const savedProduct = (extra: Record<string, unknown> = {}) => ({ id: 'd1', name: 'Atoderm Creme', price: 500, manufacturerName: 'Bioderma', packSizeLabel: '200 ML', ...extra });
  const withCatalogue = (resolutions: Record<number, unknown>, candidates: Record<number, unknown[]> = {}) => {
    const base = tenLineFresh();
    const matches = base.lines.map((_, lineIndex) => ({ lineIndex, ocr: {}, candidates: candidates[lineIndex] ?? [], recommendedAction: 'CREATE_NEW', catalogueResolution: resolutions[lineIndex] ?? { state: 'missing' } }));
    return { ...base, catalogue: assessCatalogue(base.lines.map(entry => entry.line), { matches }), masterMatches: matches as unknown as MasterMatch[] };
  };

  it('keeps a line with a saved-product candidate, an incomplete product or an ambiguous match out of the New products row, each in a row of its own', () => {
    const candidate = { drug: savedProduct(), score: 90, confidence: 'HIGH', sameName: true, differences: ['Pack differs'], mismatches: [] };
    const input = withCatalogue(
      { 1: { state: 'incomplete', product: savedProduct({ id: 'd2' }), missingFields: ['composition1', 'dosageForm'] }, 2: { state: 'ambiguous' } }, { 0: [candidate] },
    );
    const result = purchaseReviewRows(input);
    expect(rowOf(result.rows, 'new-products').lines).toEqual([3, 4, 5, 6, 7, 8, 9]);
    const catalogueRows = result.rows.filter(row => row.kind === 'catalogue');
    expect(catalogueRows).toHaveLength(2);
    const [details, ambiguous] = catalogueRows;
    expect(details).toMatchObject({ reason: 'incomplete', where: 'Line 2', what: 'Saved product details', billValue: 'Missing composition, dosage form', blocking: true, canAct: true });
    expect(ambiguous).toMatchObject({ reason: 'ambiguous', where: 'Line 3', blocking: true, billValue: 'More than one saved product matches. Ask a catalogue editor.' });
    const product = result.rows.find(row => row.kind === 'saved-product')!;
    expect(product).toMatchObject({ where: 'Line 1', blocking: true, preselect: null });
    expect(result.acceptable).not.toContain(product.fixKey);
  });

  it('tells a reviewer without product permission that a colleague must complete the saved product or add the new ones', () => {
    const input = withCatalogue({ 1: { state: 'incomplete', product: savedProduct({ id: 'd2' }), missingFields: ['strength'] } });
    const result = purchaseReviewRows({ ...input, canEditProduct: false, canCreateProducts: false });
    expect(rowOf(result.rows, 'catalogue')).toMatchObject({ canAct: false, notes: [ROW_COPY.needsProductEditor] });
    expect(rowOf(result.rows, 'new-products')).toMatchObject({ canAct: false, notes: [ROW_COPY.needsProductCreator] });
  });

  it('leaves a line already matched in this session out of every product row', () => {
    const result = purchaseReviewRows({ ...withCatalogue({}), matchedLines: new Set([0, 1]) });
    expect(rowOf(result.rows, 'new-products').lines).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it.each([
    ['pending', ROW_COPY.checkingProducts], ['failed', ROW_COPY.productsNotChecked], ['unchecked', ROW_COPY.productsNotChecked],
  ] as const)('shows one blocking row while the products are %s, and no New products row', (status, copy) => {
    const input = { ...tenLineFresh(), catalogue: [], catalogueStatus: status } as ReviewRowsInput;
    const row = rowOf(purchaseReviewRows(input).rows, 'catalogue');
    expect(row).toMatchObject({ reason: status, billValue: copy, blocking: true, where: '' });
    expect(purchaseReviewRows(input).rows.some(entry => entry.kind === 'new-products')).toBe(false);
  });
});

describe('checks that need more than a click', () => {
  it('asks for a page upload when the scan could not see the whole bill', () => {
    const base = oneLine();
    const result = purchaseReviewRows({ ...base, headerFlags: [...base.headerFlags, 'pdf_truncated'] });
    expect(rowOf(result.rows, 'upload')).toMatchObject({ where: 'Bill', blocking: true, target: 'purchase-invoice-upload', choices: [] });
    expect(result.blockingCount).toBe(5);
  });

  it('keeps a historical-stock hold from the server as a blocking row with nothing to click', () => {
    const result = purchaseReviewRows({ ...oneLine(), serverIssues: ['AUTO: This is a historical invoice already in the inventory backfill'] });
    expect(rowOf(result.rows, 'check')).toMatchObject({ blocking: true, choices: [], billValue: 'This invoice may already be included in opening stock.' });
  });

  const SUPPLIER_REFUSAL = 'Automatic intake requires one active saved supplier with matching name and GSTIN. Select a saved supplier or review manually.';

  it('keeps an automatic-import supplier refusal as an optional row when no supplier row can say it', () => {
    const result = purchaseReviewRows({ ...oneLine({ canSaveSupplier: false }), serverIssues: [SUPPLIER_REFUSAL] });
    expect(rowOf(result.rows, 'check')).toMatchObject({ blocking: false, what: 'Saved supplier' });
    expect(result.blockingCount).toBe(4);
  });

  it('leaves the supplier refusal to the supplier row when there is one', () => {
    const result = purchaseReviewRows({ ...oneLine(), serverIssues: [SUPPLIER_REFUSAL] });
    expect(result.rows.some(row => row.kind === 'check')).toBe(false);
  });

  it('shows an expired batch as its own blocking row pointing at the expiry', () => {
    const base = oneLine();
    const result = purchaseReviewRows({ ...base, lines: [{ line: { ...base.lines[0].line, expiryMonth: '1', expiryYear: '2021' }, flags: base.lines[0].flags }] });
    expect(rowOf(result.rows, 'check')).toMatchObject({ where: 'Line 1', blocking: true, target: 'line-1-expiry-month' });
  });

  it('shows a value that cannot be saved, such as a negative rate, once, against its line', () => {
    const base = oneLine();
    const result = purchaseReviewRows({ ...base, lines: [{ line: { ...base.lines[0].line, purchaseRate: '-4' }, flags: base.lines[0].flags }] });
    const checks = result.rows.filter(row => row.kind === 'check' && row.what !== ROW_COPY.printedAmounts);
    expect(checks).toHaveLength(1);
    expect(checks[0]).toMatchObject({ where: 'Line 1', blocking: true });
  });
});

describe('what a reviewer needs to read in every row', () => {
  it('has a unique key, a place, a label and a blocking flag on every row of both bills', () => {
    for (const input of [oneLine(), tenLineOld(), tenLineFresh()]) {
      const { rows } = purchaseReviewRows(input);
      expect(new Set(rows.map(row => row.key)).size).toBe(rows.length);
      for (const row of rows) expect(typeof row.what === 'string' && row.what.length > 0 && typeof row.blocking === 'boolean').toBe(true);
    }
  });

  it('never shows a raw field key or the word flag or OCR in a row of the two real bills', () => {
    const copy = [oneLine(), tenLineOld(), tenLineFresh()].flatMap(input => purchaseReviewRows(input).rows.flatMap(row => [row.where, row.what, row.billValue, ...row.notes, ...row.choices.map(choice => choice.label)]));
    expect(copy.filter(value => /\b(?:OCR|flags?|distributorDlNo|packUnitType|hsnCode)\b/.test(value))).toEqual([]);
  });
});

describe('the value typed into a row', () => {
  const input = (field: RowInput['field'], label: string, type: RowInput['type'] = 'text'): RowInput => ({ field, label, value: '', type });

  it('keeps the row open with a message when the value is empty or only spaces', () => {
    expect(reviewInputError(input('distributorDlNo', 'Drug licence no.'), '')).toBe('Enter the drug licence no. as printed on the bill.');
    expect(reviewInputError(input('invoiceNumber', 'Invoice number'), '   ')).toBe('Enter the invoice number as printed on the bill.');
  });

  it('takes any non-empty text for a plain field, whatever its punctuation', () => {
    expect(reviewInputError(input('distributorDlNo', 'Drug licence no.'), '20B&21B:TS/MDL/2023-100648')).toBeNull();
  });

  it('refuses a GSTIN that is not 15 letters and digits, and takes one that is', () => {
    const gstin = input('distributorGstin', 'Supplier GSTIN');
    expect(reviewInputError(gstin, '36AAQFS4821K1Z')).toBe('That is not a GSTIN. It has 15 letters and digits.');
    expect(reviewInputError(gstin, ' 36aaqfs4821k1zp ')).toBeNull();
  });

  it('refuses a date that is not year-month-day', () => {
    const date = input('invoiceDate', 'Invoice date', 'date');
    expect(reviewInputError(date, '12/10/2026')).toBe('Enter the invoice date as a date.');
    expect(reviewInputError(date, '2026-10-12')).toBeNull();
  });
});

describe('the rows of a bill that can only be read', () => {
  const SUPPLIER_ISSUE = 'Automatic intake requires one active saved supplier with matching name and GSTIN. Select a saved supplier or review manually.';
  const CONFIDENCE_ISSUE = 'AUTO: Line 2: OCR confidence must be at least 98% for automatic stock intake; review this line manually.';

  it('lists the supplier match first, then the 98% rule, and none of them can be acted on', () => {
    const rows = readOnlyReviewRows([CONFIDENCE_ISSUE, SUPPLIER_ISSUE], [0.99, 0.973]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ where: 'Bill', what: 'Saved supplier' });
    expect(rows[1]).toMatchObject({ where: 'Line 2', what: ROW_COPY.readingConfidence });
    expect(rows[1].billValue).toBe(ROW_COPY.confidence(2, 97.3));
    for (const row of rows) expect(row).toMatchObject({ kind: 'check', blocking: false, choices: [], preselect: null, covers: [] });
  });

  it('shows a line that was read below 98% without a percent when the reading is missing', () => {
    const [row] = readOnlyReviewRows([CONFIDENCE_ISSUE], [0.99, undefined]);
    expect(row.billValue).toBe(ROW_COPY.confidence(2, undefined));
  });

  it('shows one row for a message that repeats', () => {
    expect(readOnlyReviewRows([SUPPLIER_ISSUE, SUPPLIER_ISSUE], [])).toHaveLength(1);
  });

  it('has no rows when the server reported nothing', () => {
    expect(readOnlyReviewRows([], [0.99])).toEqual([]);
  });
});

describe('a line whose GST rate the scan could not settle', () => {
  const withFlag = (flag: string, rates: Partial<Pick<LineForm, 'cgstPercent' | 'sgstPercent' | 'igstPercent' | 'gstZeroConfirmed'>> = {}) => {
    const base = tenLineFresh();
    const lines = base.lines.map((entry, index) => index === 1
      ? { line: { ...entry.line, ...rates }, flags: [`Line 2: ${flag}`] }
      : entry);
    return purchaseReviewRows({ ...base, lines });
  };
  const gstRow = (rows: readonly ReviewRow[]) => only(rows.filter(row => row.where === 'Line 2' && row.what === 'GST rate'));

  it.each(['gst_rate_not_standard_slab', 'gst_rate_missing'])('puts %s in the table as a blocking row on its line', flag => {
    const row = gstRow(withFlag(flag, { cgstPercent: '0', sgstPercent: '0' }).rows);
    expect(row).toMatchObject({ kind: 'check', blocking: true, lines: [1], target: 'line-2-review' });
    expect(row.billValue).toMatch(/GST rate|GST amount/);
  });

  it.each(['gst_rate_not_standard_slab', 'gst_rate_missing'])('offers one explicit 0% choice for %s that is never picked or accepted for the person', flag => {
    const result = withFlag(flag, { cgstPercent: '0', sgstPercent: '0' });
    const row = gstRow(result.rows);
    expect(row.choices.map(choice => choice.label)).toEqual(['This product is 0% GST']);
    expect(row.preselect).toBeNull();
    expect(result.acceptable).not.toContain(row.fixKey);
    const plan = planFixes(appliedFixes([row.fix!], { [row.fixKey!]: 0 }));
    expect(plan.lines['line-2']).toEqual({ cgstPercent: '0', sgstPercent: '0', igstPercent: '0', gstZeroConfirmed: 'yes' });
  });

  it('stops blocking once the 0% tick is set, and moves the row to the Compare row', () => {
    const rows = withFlag('gst_rate_not_standard_slab', { cgstPercent: '0', sgstPercent: '0', igstPercent: '0', gstZeroConfirmed: 'yes' }).rows;
    expect(rows.some(row => row.where === 'Line 2' && row.what === 'GST rate')).toBe(false);
    const compare = rowOf(rows, 'compare');
    expect(compare.blocking).toBe(false);
    expect(compare.items?.some(item => item.where === 'Line 2' && item.what === 'GST rate')).toBe(true);
  });

  it('stops blocking once the rate is a standard slab', () => {
    const rows = withFlag('gst_rate_missing', { cgstPercent: '9', sgstPercent: '9' }).rows;
    expect(rows.some(row => row.where === 'Line 2' && row.what === 'GST rate' && row.blocking)).toBe(false);
  });

  it('keeps blocking a non-standard rate that the 0% tick does not cover', () => {
    const rows = withFlag('gst_rate_not_standard_slab', { cgstPercent: '3.5', sgstPercent: '3.5', gstZeroConfirmed: 'yes' }).rows;
    expect(gstRow(rows).blocking).toBe(true);
  });

  it('lists gst_amount_disagrees_with_rate in the Compare row as a GST amount to check, with no 0% choice', () => {
    const rows = withFlag('gst_amount_disagrees_with_rate', { cgstPercent: '9', sgstPercent: '9' }).rows;
    expect(rows.some(entry => entry.where === 'Line 2' && entry.what === 'GST rate')).toBe(false);
    const compare = rowOf(rows, 'compare');
    expect(compare.blocking).toBe(false);
    expect(compare.items?.some(item => item.where === 'Line 2' && item.what === 'GST amount')).toBe(true);
  });
});

describe('a tax split that the supplier and clinic GSTINs contradict', () => {
  const OTHER_STATE_CLINIC = '29ABCDE1234F1ZW';
  const VALID_SUPPLIER = '36AAQFS4821K1ZP';
  const bill = (clinicGstin: string | undefined) => {
    const base = tenLineFresh();
    return { ...base, header: { ...base.header, distributorGstin: VALID_SUPPLIER }, clinicGstin };
  };
  const stateRow = (result: ReturnType<typeof purchaseReviewRows>) => result.rows.find(row => row.key === 'lines:gst-state');

  it('is an open row that keeps the bill from being confirmed, beside the rows the bill already had', () => {
    const agreed = purchaseReviewRows(bill('36ABCDE1234F1Z1'));
    const contradicted = purchaseReviewRows(bill(OTHER_STATE_CLINIC));
    expect(stateRow(agreed)).toBeUndefined();
    const row = stateRow(contradicted)!;
    expect(row).toMatchObject({ kind: 'fix', where: 'Lines 1–10', what: 'GST rate', blocking: true, billValue: 'CGST 9% + SGST 9%' });
    expect(contradicted.blockingCount).toBe(agreed.blockingCount + 1);
    expect(row.choices.map(choice => choice.label)).toEqual(['CGST 9% + SGST 9%', 'Other state: IGST 18%', 'Keep as printed on the bill']);
  });

  it('starts with the tax the GSTINs name picked, counts it in Accept suggested, and writes no rate itself', () => {
    const input = bill(OTHER_STATE_CLINIC);
    const result = purchaseReviewRows(input);
    const row = stateRow(result)!;
    expect(row.preselect).toBe(1);
    expect(result.acceptable).toContain(row.fixKey);
    expect(input.lines.map(({ line }) => [line.cgstPercent, line.sgstPercent, line.igstPercent])).toEqual(Array(10).fill(['9', '9', '0']));
  });

  it('closes once staff apply the tax, and the bill is then no more blocked than it was before the GSTINs disagreed', () => {
    const input = bill(OTHER_STATE_CLINIC);
    const result = purchaseReviewRows(input);
    const plan = planFixes(appliedFixes([stateRow(result)!.fix!], {}));
    const lines = input.lines.map(({ line, flags }) => ({ line: { ...line, ...plan.lines[line.localId] }, flags }));
    const after = purchaseReviewRows({ ...input, lines });
    expect(stateRow(after)).toBeUndefined();
    expect(after.blockingCount).toBe(result.blockingCount - 1);
    expect(lines.every(({ line }) => line.cgstPercent === '0' && line.sgstPercent === '0' && line.igstPercent === '18')).toBe(true);
  });

  it('closes without a rate change when staff keep the bill as printed, and the bill is then no more blocked than it was before the GSTINs disagreed', () => {
    const input = bill(OTHER_STATE_CLINIC);
    const result = purchaseReviewRows(input);
    const fix = stateRow(result)!.fix!;
    const plan = planFixes(appliedFixes([fix], pickFix({}, fix, 2)));
    const after = purchaseReviewRows({ ...input, keptGstSplits: plan.keeps });
    expect(stateRow(after)).toBeUndefined();
    expect(after.blockingCount).toBe(result.blockingCount - 1);
    expect(plan.lines).toEqual({});
    expect(input.lines.map(({ line }) => [line.cgstPercent, line.sgstPercent, line.igstPercent])).toEqual(Array(10).fill(['9', '9', '0']));
  });

  it('opens again once a rate on the lines that disagree changes after staff kept the bill as printed', () => {
    const input = bill(OTHER_STATE_CLINIC);
    const fix = stateRow(purchaseReviewRows(input))!.fix!;
    const { keeps } = planFixes(appliedFixes([fix], pickFix({}, fix, 2)));
    const edited = input.lines.map((entry, index) => index === 0 ? { ...entry, line: { ...entry.line, cgstPercent: '6', sgstPercent: '6' } } : entry);
    expect(stateRow(purchaseReviewRows({ ...input, keptGstSplits: keeps, lines: edited }))).toMatchObject({ blocking: true, where: 'Lines 1–10' });
  });

  it('leaves the keep choice out of Accept suggested, which counts the row for the tax the GSTINs name', () => {
    const result = purchaseReviewRows(bill(OTHER_STATE_CLINIC));
    const row = stateRow(result)!;
    expect(result.acceptable).toContain(row.fixKey);
    expect(planFixes(appliedFixes([row.fix!], {})).keeps).toEqual([]);
    expect(row.choices[row.preselect!].label).toBe('Other state: IGST 18%');
  });

  it('is not raised without a clinic GSTIN', () => {
    expect(stateRow(purchaseReviewRows(bill(undefined)))).toBeUndefined();
  });
});
