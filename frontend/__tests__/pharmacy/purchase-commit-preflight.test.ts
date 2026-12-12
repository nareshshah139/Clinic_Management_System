import { calculateLine, calculateTotals, commitPreflightErrors, draftWarnings, missingStockFieldErrors, validateDraft } from '@/lib/purchase-commit-preflight';
import type { HeaderForm, LineForm } from '@/lib/purchase-invoice-types';
import tenLine from '../fixtures/purchase-ten-line-extract.json';

const header = (overrides: Partial<HeaderForm> = {}): HeaderForm => ({
  distributorName: 'Apex Distributors', distributorAddress: '', distributorGstin: '36ABCDE1234F1Z1', distributorDlNo: 'DL-1', distributorFoodLicense: '',
  invoiceNumber: 'APX-001', invoiceDate: '2026-05-01', goodsReceivedDate: '2026-05-02', billType: 'CASH', dueDate: '', eWayBillNo: '', casesTransport: '',
  lrNo: '', salesmanName: '', salesmanContact: '', buyerCode: '', doctorNameOrRegNo: '', urcCode: '', handwrittenNotes: '', source: 'OCR',
  tradeDiscount: '0', specialDiscount: '0', cashDiscount: '0', damageAdjustment: '0', visibilityAmount: '0', creditDebitAdjustment: '0', tcsAmount: '0', rounding: '0',
  ...overrides,
});

const line = (overrides: Partial<LineForm> = {}): LineForm => ({
  localId: 'line-a', serialNumber: '1', productName: 'Azithral 500 Tablet', manufacturer: 'Alembic', packSize: 'Strip of 3', packUnitType: 'Strip',
  hsnCode: '3004', batchNumber: 'B12A45', expiryMonth: '12', expiryYear: '2099', quantityPurchased: '10', freeQuantity: '0', mrp: '120', oldMrp: '',
  discountPercent: '0', specialDiscountPercent: '0', schemeAmount: '0', purchaseRate: '100', cgstPercent: '9', sgstPercent: '9', igstPercent: '0',
  ocrConfidence: '', ocrFlags: '', ...overrides,
});

describe('the amounts a bill adds up to', () => {
  it('prices a line from quantity, rate, discounts, scheme and tax, rounded to paise', () => {
    expect(calculateLine(line({ discountPercent: '10', specialDiscountPercent: '5', schemeAmount: '20' }))).toEqual({
      gross: 1000, taxable: 830, cgst: 74.7, sgst: 74.7, igst: 0, gst: 149.4, total: 979.4,
    });
  });

  it('adds the lines, the header discounts, tax collected at source and the round-off into the net payable', () => {
    const totals = calculateTotals(header({ tradeDiscount: '50', tcsAmount: '2.5', rounding: '-0.4' }), [line(), line({ localId: 'line-b', cgstPercent: '0', sgstPercent: '0', igstPercent: '12' })]);
    expect(totals).toEqual({
      grossAmount: 2050, taxableAmount: 2000, totalCgst: 90, totalSgst: 90, totalIgst: 120, totalGst: 300, tcsAmount: 2.5, rounding: -0.4, netPayable: 2302.1,
    });
  });
});

describe('what a bill still needs before stock can be added', () => {
  it('names each empty required stock field, by line, and the due date a credit bill lacks', () => {
    const errors = missingStockFieldErrors(
      header({ distributorDlNo: ' ', billType: 'CREDIT', dueDate: '', goodsReceivedDate: '' }),
      [line({ packUnitType: '', batchNumber: '' }), line({ localId: 'line-b', packUnitType: 'Piece', hsnCode: ' ' })],
    );
    expect(errors).toEqual([
      'distributorDlNo is required before review', 'goodsReceivedDate is required before review', 'dueDate is required before review',
      'Line 1: packUnitType is required before review', 'Line 1: batchNumber is required before review', 'Line 2: hsnCode is required before review',
    ]);
  });

  it('asks for nothing once every field is filled', () => {
    expect(missingStockFieldErrors(header(), [line()])).toEqual([]);
  });
});

describe('validating a draft', () => {
  it('asks for the verified bill type and the supplier identity', () => {
    expect(validateDraft(header({ billType: '', distributorName: '', distributorGstin: '' }), [line()])).toEqual([
      'Distributor name is required', 'Distributor GSTIN is required', 'Select the verified bill type',
    ]);
  });

  it('rejects a malformed GSTIN, a due date before the invoice and a round-off over a rupee', () => {
    expect(validateDraft(header({ billType: 'CREDIT', distributorGstin: 'NOT-A-GSTIN', dueDate: '2026-04-30', rounding: '1.5' }), [line()])).toEqual([
      'Distributor GSTIN must be a valid 15-character GSTIN', 'Due date cannot be before invoice date', 'Rounding adjustment cannot exceed Rs. 1',
    ]);
  });

  it.each([
    ['invoice date', { invoiceDate: '2026-04-31' }, 'Invoice date must be valid'],
    ['goods received date', { goodsReceivedDate: '2026-02-30' }, 'Goods received date must be valid'],
    ['due date', { billType: 'CREDIT', dueDate: '2026-06-31' }, 'Due date must be valid'],
  ] as const)('rejects a %s that names a day its month does not have, and not as a date that merely sorts wrong', (_, overrides, message) => {
    const errors = validateDraft(header({ ...overrides }), [line()]);
    expect(errors).toContain(message);
    expect(errors.filter(error => /cannot be before/.test(error))).toEqual([]);
  });

  it('accepts a leap day in a leap year and rejects it in any other year', () => {
    expect(validateDraft(header({ invoiceDate: '2028-02-29', goodsReceivedDate: '2028-03-01' }), [line()])).toEqual([]);
    expect(validateDraft(header({ invoiceDate: '2027-02-29', goodsReceivedDate: '2027-03-01' }), [line()])).toEqual(['Invoice date must be valid']);
  });

  it('rejects a line with a fractional quantity, a negative rate or an impossible expiry', () => {
    const errors = validateDraft(header(), [line({ quantityPurchased: '1.5', purchaseRate: '-4', expiryMonth: '13' })]);
    expect(errors).toEqual(expect.arrayContaining([
      'Line 1: purchase and free quantities must be whole numbers', 'Line 1: purchase rate and MRP cannot be negative', 'Line 1: expiry month/year is invalid',
    ]));
  });

  it('requires at least one line', () => {
    expect(validateDraft(header(), [])).toEqual(['At least one purchase line is required']);
  });

  it('warns about an expired batch, which can be saved for correction but never reviewed', () => {
    expect(draftWarnings([line(), line({ localId: 'line-b', expiryMonth: '1', expiryYear: '2021' })])).toEqual([
      'Line 2: expired batches can be saved for correction but cannot be reviewed or committed',
    ]);
  });
});

describe('the list that blocks the final click', () => {
  const printed = (overrides: Record<string, unknown>) => ({ netPayable: 1180, totalGst: 180, ...overrides });

  it('is empty for a bill whose printed amounts agree with its lines', () => {
    expect(commitPreflightErrors(header(), [line({ quantityPurchased: '10' })], printed({ netPayable: 1180, totalGst: 180, grossAmount: 1000, taxableAmount: 1000 }), [])).toEqual([]);
  });

  it('puts validation, reported amounts, expiry warnings and missing stock fields first, in that order', () => {
    const errors = commitPreflightErrors(
      header({ billType: '' }), [line({ expiryMonth: '1', expiryYear: '2021' })],
      { netPayable: -5 }, ['distributorDlNo is required before review'],
    );
    expect(errors.slice(0, 4)).toEqual([
      'Select the verified bill type',
      'Reported Net payable: enter a non-negative amount from the invoice.',
      'Line 1: expired batches can be saved for correction but cannot be reviewed or committed',
      'distributorDlNo is required before review',
    ]);
  });

  it('flags a printed CGST of 0 against a calculated split', () => {
    const errors = commitPreflightErrors(header(), [line()], { totalCgst: 0, totalSgst: 90, totalIgst: 0 }, []);
    expect(errors).toEqual(['Printed CGST differs from the calculated amount. Correct the printed value or line entries against the original.']);
  });

  it('raises nothing for a split the bill does not print (absent key)', () => {
    expect(commitPreflightErrors(header(), [line()], { netPayable: 1180 }, [])).toEqual([]);
    expect(commitPreflightErrors(header(), [line()], { totalCgst: null, totalSgst: undefined, netPayable: 1180 }, [])).toEqual([]);
  });

  it('does not compare a split that is read as 0 when the bill prints a positive GST total and no split', () => {
    expect(commitPreflightErrors(header(), [line()], { totalGst: 180, totalCgst: 0, totalSgst: 0, totalIgst: 0, netPayable: 1180 }, [])).toEqual([]);
  });

  it('compares each printed line amount, prefixed by its line', () => {
    const errors = commitPreflightErrors(header(), [line(), line({ localId: 'line-b' })], { items: [{ gstAmount: 180 }, { gstAmount: 100 }] }, []);
    expect(errors).toEqual(['Line 2 printed GST differs from the calculated amount. Correct the printed value or line entries against the original.']);
  });

  it('tolerates a difference of one rupee and refuses more', () => {
    expect(commitPreflightErrors(header(), [line()], { netPayable: 1181 }, [])).toEqual([]);
    expect(commitPreflightErrors(header(), [line()], { netPayable: 1181.01 }, [])).toEqual([
      'Printed Net payable differs from the calculated amount. Correct the printed value or line entries against the original.',
    ]);
  });

  describe('for the ten-line bill as the old scan read it, with every GST rate at 0%', () => {
    const toLine = (item: typeof tenLine.draft.items[number], index: number) => line({
      localId: `line-${index + 1}`, quantityPurchased: String(item.quantityPurchased), freeQuantity: String(item.freeQuantity), purchaseRate: String(item.purchaseRate),
      mrp: String(item.mrp), cgstPercent: '0', sgstPercent: '0', igstPercent: '0', packUnitType: 'Bottle',
    });
    const lines = tenLine.draft.items.map(toLine);
    const FREE_LINE = 7;
    const bill = header({ billType: 'CREDIT', dueDate: '2026-12-30', rounding: '-0.4' });

    it('refuses the printed GST total and net payable, and every priced line whose printed GST and total the lines do not reach', () => {
      const refusal = (what: string) => `${what} differs from the calculated amount. Correct the printed value or line entries against the original.`;
      expect(commitPreflightErrors(bill, lines, tenLine.draft, [])).toEqual([
        refusal('Printed GST total'), refusal('Printed Net payable'),
        ...lines.flatMap((_, index) => index === FREE_LINE ? [] : [refusal(`Line ${index + 1} printed GST`), refusal(`Line ${index + 1} printed Line total`)]),
      ]);
    });

    it('is empty once the lines carry the 18% the bill prints, though the split is read as 0', () => {
      const taxed = lines.map(entry => ({ ...entry, cgstPercent: '9', sgstPercent: '9' }));
      expect(tenLine.draft.totalCgst).toBe(0);
      expect(commitPreflightErrors(bill, taxed, tenLine.draft, [])).toEqual([]);
    });
  });
});
