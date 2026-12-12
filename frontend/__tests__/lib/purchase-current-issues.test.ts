import { resolvedServerIssues } from '@/lib/purchase-current-issues';

const line = (over: Record<string, number> = {}) => ({
  quantityPurchased: 2, purchaseRate: 50, discountPercent: 0, specialDiscountPercent: 0, schemeAmount: 0,
  taxableAmount: 100, cgstPercent: 9, sgstPercent: 9, igstPercent: 0, gstAmount: 18, lineTotal: 118, ...over,
});
const payload = (over: Record<string, unknown> = {}) => ({
  grossAmount: 100, tradeDiscount: 0, specialDiscount: 0, cashDiscount: 0, damageAdjustment: 0, visibilityAmount: 0, creditDebitAdjustment: 0,
  taxableAmount: 100, totalCgst: 9, totalSgst: 9, totalIgst: 0, totalGst: 18, tcsAmount: 0, rounding: 0, netPayable: 118,
  items: [line()], ...over,
});

const headerGst = 'Header GST mismatch: CGST+SGST+IGST is 18, supplied total GST is 0';
const lineGstSum = 'Line GST sum 18 does not match header GST 0';

describe('resolvedServerIssues', () => {
  it('marks saved header GST and line GST sum issues resolved when the current payload satisfies both rules', () => {
    expect(resolvedServerIssues([headerGst, lineGstSum], payload())).toEqual(new Set([headerGst, lineGstSum]));
  });

  it('keeps an issue whose rule the current payload still fails by more than Rs 1', () => {
    const issues = resolvedServerIssues([headerGst, lineGstSum], payload({ totalGst: 21 }));
    expect(issues.has(headerGst)).toBe(false);
    expect(issues.has(lineGstSum)).toBe(false);
  });

  it('treats a Rs 1 difference as satisfied, as the server does', () => {
    expect(resolvedServerIssues([lineGstSum], payload({ totalGst: 19 })).has(lineGstSum)).toBe(true);
  });

  it('keeps an issue text it does not recognise, even when every total agrees', () => {
    const unknown = ['Line 1: batch is already expired', 'Line 1: mrp is required before review', 'OCR: uncertain_batchNumber', 'Something new the server says'];
    expect(resolvedServerIssues(unknown, payload()).size).toBe(0);
  });

  it('keeps a line total mismatch while that line total still disagrees, and drops it once it agrees', () => {
    const issue = 'Line 1: line total mismatch, taxable plus GST is 118';
    expect(resolvedServerIssues([issue], payload({ items: [line({ lineTotal: 150 })] })).has(issue)).toBe(false);
    expect(resolvedServerIssues([issue], payload()).has(issue)).toBe(true);
  });

  it('reads the AUTO prefix and checks each numbered line against its own values', () => {
    const gst = 'AUTO: Line 2: GST mismatch, expected 18 from taxable and GST rate';
    const two = payload({ items: [line(), line({ gstAmount: 40 })] });
    expect(resolvedServerIssues([gst], two).has(gst)).toBe(false);
    expect(resolvedServerIssues([gst], payload({ items: [line(), line()] })).has(gst)).toBe(true);
  });

  it('keeps every saved line issue once a row was removed since the save, because its number no longer names its row', () => {
    const gst = 'Line 2: GST mismatch, expected 18 from taxable and GST rate';
    const afterRemoval = payload({ items: [line(), line()] });
    expect(resolvedServerIssues([gst], afterRemoval, { linesMoved: true }).has(gst)).toBe(false);
    expect(resolvedServerIssues([headerGst], payload({ totalGst: 18 }), { linesMoved: true }).has(headerGst)).toBe(true);
  });

  it('checks the per-line taxable rule from quantity, rate and discounts', () => {
    const issue = 'Line 1: quantity, rate and discounts do not reconcile with the taxable amount.';
    expect(resolvedServerIssues([issue], payload()).has(issue)).toBe(true);
    expect(resolvedServerIssues([issue], payload({ items: [line({ taxableAmount: 130 })] })).has(issue)).toBe(false);
  });

  it('covers header taxable, header net, line taxable sum and line total sum', () => {
    const issues = [
      'Header taxable mismatch: gross minus discounts is 100, supplied taxable is 90',
      'Header net payable mismatch: taxable+GST+TCS+rounding is 118, supplied net payable is 100',
      'Line taxable sum 100 does not match header taxable 90',
      'Line total sum 118 does not match taxable+GST total',
    ];
    expect(resolvedServerIssues(issues, payload())).toEqual(new Set(issues));
    expect(resolvedServerIssues(issues, payload({ netPayable: 140 })).size).toBe(2);
  });

  it('settles a header net issue exactly Rs 1.00 off, compared in whole paise', () => {
    const net = 'Header net payable mismatch: taxable+GST+TCS+rounding is 15.1, supplied net payable is 16.1';
    expect(resolvedServerIssues([net], { taxableAmount: 15.1, totalGst: 0, tcsAmount: 0, rounding: 0, netPayable: 16.1, items: [] }).has(net)).toBe(true);
  });

  it('never hides a line issue whose line is gone', () => {
    const issue = 'Line 5: line total mismatch, taxable plus GST is 118';
    expect(resolvedServerIssues([issue], payload()).has(issue)).toBe(false);
  });

  it('does not change the payload or the issues it reads', () => {
    const p = payload(); const before = JSON.stringify(p); const issues = [headerGst];
    resolvedServerIssues(issues, p);
    expect(JSON.stringify(p)).toBe(before);
    expect(issues).toEqual([headerGst]);
  });
});
