import { confirmPurchaseChecks, pendingPurchaseOcrFlags, purchaseCheckInvalid } from '@/lib/purchase-field-review';
import { uniquePurchaseReviewIssues, groupPurchaseOcrFlags, purchaseBlockingIssues, purchaseReviewIssue } from '@/lib/purchase-invoice-review';

const listed = (flags: string[], values: Record<string, string>, lineIndex?: number, lineId?: string) =>
  groupPurchaseOcrFlags(purchaseBlockingIssues(flags), lineIndex).map(group => {
    const issue = purchaseReviewIssue(group[0], lineIndex);
    return { issue, state: purchaseCheckInvalid(issue, values) ? 'error' : 'warning', target: issue.target && (lineId && issue.field ? `${lineId}-${issue.target}` : issue.target) };
  });

describe('Purchase OCR review controls', () => {
  it('combines old AUTO/OCR duplicates and missing-field variants into one issue per line', () => {
    const issues = uniquePurchaseReviewIssues([
      'OCR: independent_read_disagrees_distributorGstin', 'AUTO: OCR: independent_read_disagrees_distributorGstin',
      'AUTO: Line 2: packUnitType is required before review', 'AUTO: Line 2: missing_packUnitType',
      'AUTO: Line 1: missing_manufacturer',
    ]);
    expect(issues).toHaveLength(2);
    expect(issues.map(issue => issue.message)).toEqual(['Check supplier GSTIN.', 'Line 2: Stock unit is missing.']);
  });

  it('never groups checks belonging to different invoice rows',()=>{
    expect(groupPurchaseOcrFlags(['Line 1: missing_packUnitType','Line 2: missing_packUnitType'])).toHaveLength(2);
  });

  it('groups duplicate uncertainties without a separate acknowledgement button', () => {
    expect(listed(['missing_packUnitType', 'uncertain_packUnitType'], { packUnitType: 'Tube' }, 0)).toHaveLength(1);
    expect(confirmPurchaseChecks(['missing_packUnitType', 'uncertain_packUnitType'], { packUnitType: 'Tube' }).flags).toEqual([]);
  });

  it('keeps missing values unresolved and provides a keyboard correction target', () => {
    const values = { packUnitType: '' };
    const [check] = listed(['missing_packUnitType'], values, 1, 'line-2');
    expect(check.state).toBe('error');
    expect(check.target).toBe('line-2-unit');
    expect(check.issue.label).toBe('stock unit');
    expect(confirmPurchaseChecks(['missing_packUnitType'], values).flags).toEqual(['missing_packUnitType']);
  });

  it.each(['b', 'ML', 'x1'])('does not confirm a stock unit check for %p, which is not a stock unit', value => {
    const confirm = (packUnitType: string) => confirmPurchaseChecks(['missing_packUnitType'], { packUnitType }, {}, 0, 'packUnitType');
    expect(confirm(value).flags).toEqual(['missing_packUnitType']);
    expect(confirm(value).checked).toEqual({});
    for (const unit of ['Bottle', 'STRIPS', 'tube', 'Tablet']) expect(confirm(unit).flags).toEqual([]);
  });

  it('retires missing manufacturer checks while preserving a disagreement for final review', () => {
    const checks = listed(['missing_manufacturer', 'manufacturer is required before review', 'independent_read_disagrees_manufacturer'], { manufacturer: '' });
    expect(checks.map(check => check.issue.message)).not.toContain('Manufacturer is missing.');
    expect(checks).toHaveLength(1);
    expect(confirmPurchaseChecks(['independent_read_disagrees_manufacturer'], { manufacturer: '' }).flags).toEqual([]);
  });

  it('treats a second-read flag with a value as the same check for listing, grouping and confirming', () => {
    const flags = ['independent_read_disagrees_batchNumber=B12A46', 'uncertain_batchNumber'];
    const checks = listed(flags, { batchNumber: 'B12A45' }, 0, 'line-1');
    expect(checks).toHaveLength(1);
    expect(checks[0].issue.message).toBe('Line 1: Check batch.');
    expect(checks[0].issue.message).not.toMatch(/B12A46/);
    const confirmed = confirmPurchaseChecks(flags, { batchNumber: 'B12A45' }, {}, 0, 'batchNumber');
    expect(confirmed.flags).toEqual([]);
    expect(pendingPurchaseOcrFlags([], { batchNumber: 'B12A99' }, confirmed.checked, 0)).toEqual(flags);
  });

  it('confirms a net payable disagreement against the reported amount and only while it is a valid amount', () => {
    const flag = 'independent_read_disagrees_netPayable=1698.5';
    const confirmed = confirmPurchaseChecks([flag], { netPayable: '1698.50' }, {}, undefined, 'netPayable');
    expect(confirmed.flags).toEqual([]);
    expect(pendingPurchaseOcrFlags([], { netPayable: '1700' }, confirmed.checked)).toEqual([flag]);
    for (const netPayable of ['', 'abc', '-5']) expect(confirmPurchaseChecks([flag], { netPayable }, {}, undefined, 'netPayable').flags).toEqual([flag]);
  });

  it('retains invalid GSTIN and credit terms without a due date', () => {
    const flags = ['independent_read_disagrees_distributorGstin', 'uncertain_bill_type'];
    const values = { distributorGstin: 'UNREADABLE', billType: 'CREDIT', dueDate: '' };
    expect(listed(flags, values).map(check => check.state)).toEqual(['error', 'error']);
    expect(confirmPurchaseChecks(flags, values).flags).toEqual(flags);
  });

  it.each(['missing_pages', 'pdf_truncated_to_5_pages'])('retains upload-only %s checks', flag => {
    const [check] = listed([flag], {});
    expect(check.issue.requiresUpload).toBe(true);
    expect(check.target).toBe('purchase-invoice-upload');
    expect(confirmPurchaseChecks([flag], {}).flags).toEqual([flag]);
  });

  it('never silently accepts an unknown check or a catalogue mismatch', () => {
    expect(confirmPurchaseChecks(['new_unknown_server_obligation', 'Confirm the product master record'], {}).flags).toEqual(['new_unknown_server_obligation', 'Confirm the product master record']);
  });
});

it('an explicit correction verifies only its field and invalidates changed dependencies', () => {
  const values = { batchNumber: 'B1', expiryMonth: '12', expiryYear: '2028' };
  const result = confirmPurchaseChecks(['uncertain_batchNumber', 'uncertain_expiry'], values, {}, 0, 'batchNumber');
  expect(result.flags).toEqual(['uncertain_expiry']);
  expect(pendingPurchaseOcrFlags(result.flags, { ...values, batchNumber: 'B2' }, result.checked, 0)).toEqual(['uncertain_expiry', 'uncertain_batchNumber']);
  const expiry = confirmPurchaseChecks(['uncertain_expiry'], values);
  expect(pendingPurchaseOcrFlags([], { ...values, expiryYear: '2029' }, expiry.checked)).toEqual(['uncertain_expiry']);
});

it.each([
  ['13', '2028'], ['0', '2028'], ['1.5', '2028'], ['', '2028'],
  ['12', ''], ['12', '2019'], ['12', '2101'], ['12', '2028.5'], ['NaN', '2028'],
])('rejects invalid expiry %s/%s before confirmation', (expiryMonth, expiryYear) => {
  const values = { expiryMonth, expiryYear };
  expect(listed(['uncertain_expiry'], values).map(check => check.state)).toEqual(['error']);
  expect(confirmPurchaseChecks(['uncertain_expiry'], values).flags).toEqual(['uncertain_expiry']);
});

it.each([['1', '2020'], ['12', '2100']])('allows valid expiry boundary %s/%s to be checked', (expiryMonth, expiryYear) => {
  expect(confirmPurchaseChecks(['uncertain_expiry'], { expiryMonth, expiryYear }).flags).toEqual([]);
});

it('marks a valid uncertain value as a warning and an invalid one as an error, each with its correction route', () => {
  const [invoice, gstin] = listed(['independent_read_disagrees_invoiceNumber', 'independent_read_disagrees_distributorGstin'], { invoiceNumber: 'LSS7809', distributorGstin: 'UNREADABLE' });
  expect(invoice.state).toBe('warning');
  expect(gstin.state).toBe('error');
  expect(invoice.target).toBeTruthy();
  expect(gstin.target).toBeTruthy();
});

it('directs the wrong document to the correct invoice upload without confirming it', () => {
  const [check] = listed(['not_a_purchase_invoice'], {});
  expect(check.issue.uploadLabel?.accessibleName).toBe('Upload correct supplier invoice');
  expect(check.target).toBe('purchase-invoice-upload');
  expect(confirmPurchaseChecks(['not_a_purchase_invoice'], {}).flags).toEqual(['not_a_purchase_invoice']);
});

describe('GST rate taken from the bill total', () => {
  const flag = 'gst_rate_inferred_from_bill_total';
  const values = { distributorName: 'Apex Pharma', invoiceNumber: 'INV-1' };

  it('asks staff to compare the rates with the original and confirm them', () => {
    const [check] = listed([flag], values);
    expect(check.issue.message).toContain('The GST rate was taken from the bill total, not read from each product.');
    expect(check.state).toBe('warning');
    expect(check.target).toBe('purchase-line-items');
  });

  it('stays pending until the invoice is confirmed, and returns if the invoice values change', () => {
    expect(pendingPurchaseOcrFlags([flag], values)).toEqual([flag]);
    expect(confirmPurchaseChecks([flag], values, {}, undefined, 'distributorName').flags).toEqual([flag]);
    const review = confirmPurchaseChecks([flag], values);
    expect(review.flags).toEqual([]);
    expect(pendingPurchaseOcrFlags([], values, review.checked)).toEqual([]);
    expect(pendingPurchaseOcrFlags([], { ...values, invoiceNumber: 'INV-2' }, review.checked)).toEqual([flag]);
  });
});

describe('GST rate read from a combined GST% column', () => {
  it.each([
    ['gst_rate_not_standard_slab', 'Line 2: The GST rate read from this product is not a standard GST rate, so it was left at 0%.'],
    ['gst_amount_disagrees_with_rate', 'Line 2: The GST amount printed for this product does not match its GST rate.'],
    ['gst_rate_missing', 'Line 2: This product shows a GST amount but no GST rate was read.'],
  ])('explains %s in plain words and points to the product rows', (flag, message) => {
    const issue = purchaseReviewIssue(`Line 2: ${flag}`);
    expect(issue.message).toBe(message);
    expect(issue.target).toBe('purchase-line-items');
    expect(issue.category).toBe('manual');
  });
});
