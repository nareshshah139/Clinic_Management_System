import { purchaseInvoiceReviewTone } from '@/lib/purchase-invoice-review';
import { purchaseRecoveryTarget } from '@/lib/purchase-invoice-recovery';
import { focusPurchaseField, plainIssueText, purchaseInvoiceStatusLabel, purchaseIssueText, purchaseReviewIssue } from '@/lib/purchase-invoice-review';

const confidence = 'AUTO: Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.';

describe('invoice check routing', () => {
  it.each([
    ['gst_rate_not_standard_slab', 'Line 2: The GST rate read from this product is not a standard GST rate, so it was left at 0%.'],
    ['gst_amount_disagrees_with_rate', 'Line 2: The GST amount printed for this product does not match its GST rate.'],
    ['gst_rate_missing', 'Line 2: This product shows a GST amount but no GST rate was read.'],
  ])('explains %s in plain words and points to the row\'s GST cell', (flag, message) => {
    const issue = purchaseReviewIssue(`Line 2: ${flag}`);
    expect(issue).toMatchObject({ message, target: 'cgst', rowTarget: true, category: 'manual', lineIndex: 1 });
    expect(purchaseRecoveryTarget(issue, ['line-a', 'line-b'])).toBe('line-b-cgst');
  });

  it('routes an expired batch to expiry while retaining the restriction on review and stock', () => {
    const message = 'Line 1: expired batches can be saved for correction but cannot be reviewed or committed';
    expect(purchaseReviewIssue(message)).toMatchObject({ field: 'expiryMonth', target: 'expiry-month', lineIndex: 0, message });
  });

  it('routes a due date relative to the invoice to the due date', () => {
    expect(purchaseReviewIssue('Due date cannot be before invoice date')).toMatchObject({ field: 'dueDate', target: 'due-date' });
  });

  it.each([
    'purchase and free quantities must be whole numbers',
    'quantities cannot be negative',
    'purchased plus free quantity must be greater than zero',
    'purchase rate and MRP cannot be negative',
    'schemeAmount must be a finite number',
  ])('sends combined or unmapped amount validation to the row\'s quantity cell, blaming no one field: %s', body => {
    const issue = purchaseReviewIssue(`Line 1: ${body}`);
    expect(issue).toMatchObject({ target: 'qty', rowTarget: true, category: 'totals', message: `Line 1: ${body.replace('schemeAmount', 'scheme amount')}` });
    expect(issue.field).toBeUndefined();
    expect(purchaseRecoveryTarget(issue, ['row-a'])).toBe('row-a-qty');
    expect(purchaseRecoveryTarget(issue, [])).toBeUndefined();
  });

  it('sends a bill-level totals issue to the totals row', () => {
    const issue = purchaseReviewIssue('Line total sum 100.00 does not match taxable+GST total');
    expect(issue).toMatchObject({ target: 'review-row-totals', category: 'totals' });
    expect(purchaseRecoveryTarget(issue, ['row-a'])).toBe('review-row-totals');
  });

  it('opens nested details to focus a field and leaves current focus when its target is absent', () => {
    const container = document.createElement('div');
    container.innerHTML = '<details><summary>Commercial</summary><details><summary>Tax</summary><input id="nested-check" value="3004"></details></details>';
    document.body.append(container);
    focusPurchaseField('nested-check');
    expect(document.activeElement).toBe(container.querySelector('input'));
    expect([...container.querySelectorAll('details')].map(details => details.open)).toEqual([true, true]);
    focusPurchaseField('removed-check');
    expect(document.activeElement).toBe(container.querySelector('input'));
    expect(container.querySelector('input')?.value).toBe('3004');
    container.remove();
  });
});

describe('flag keys a person reads', () => {
  it.each([
    ['missing_netPayable', 'Net payable is missing.'],
    ['missing_taxableAmount', 'Taxable amount is missing.'],
    ['missing_items', 'Line items are missing.'],
    ['missing_owner', 'Owner is missing.'],
    ['independent_read_disagrees_taxableAmount', 'Check taxable amount.'],
    ['independent_read_disagrees_somethingNew=abc%20def', 'Check something new.'],
    ['uncertain_lineTotal', 'Check line total.'],
    ['some_new_flag', 'Some new flag.'],
  ])('reads %s as "%s"', (flag, message) => {
    expect(purchaseReviewIssue(flag).message).toBe(message);
  });

  it('names a line flag in words after its line', () => {
    expect(purchaseReviewIssue('independent_read_disagrees_lineTotal', 1).message).toBe('Line 2: Check line total.');
  });

  it('keeps every flag the scanner raises free of snake_case and camelCase words', () => {
    const flags = ['missing_items', 'uncertain_bill_type', 'missing_distributorName', 'missing_distributorGstin', 'missing_distributorDlNo', 'missing_invoiceNumber',
      'missing_invoiceDate', 'missing_netPayable', 'missing_taxableAmount', 'invalid_distributorGstin', 'missing_packSize', 'missing_packUnitType', 'missing_manufacturer',
      'independent_read_disagrees_row_count', 'independent_read_unavailable_review_critical_fields', 'document_completeness_unconfirmed', 'gst_rate_inferred_from_bill_total',
      ...['distributorGstin', 'invoiceNumber', 'invoiceDate', 'netPayable', 'productName', 'hsnCode', 'packSize', 'batchNumber', 'expiryMonth', 'quantityPurchased', 'freeQuantity',
        'mrp', 'purchaseRate', 'taxableAmount', 'gstAmount', 'lineTotal', 'cgstPercent'].map(field => `independent_read_disagrees_${field}`),
      'Line 1: schemeAmount must be a finite number', 'dueDate is required before review'];
    for (const flag of flags) expect([flag, purchaseReviewIssue(flag, 0).message]).not.toEqual([flag, expect.stringMatching(/\b[A-Za-z]+_\w+\b|\b[a-z]+[A-Z][a-z]+\b/)]);
  });

  it('passes ordinary sentences through unchanged', () => {
    expect(plainIssueText('Line total sum 100.00 does not match taxable+GST total')).toBe('Line total sum 100.00 does not match taxable+GST total');
    expect(plainIssueText('Something new the server says')).toBe('Something new the server says');
  });
});

describe('purchase failure explanations', () => {
  it.each([
    [[confidence], 0, 'Needs manual review'],
    [[confidence], 1, 'Needs corrections'],
    [[confidence, 'AUTO: Line 1: product master is incomplete for Moisturex; missing composition1, strength'], 0, 'Needs corrections'],
    [['AUTO: Header net payable mismatch: taxable+GST+TCS+rounding is 120, supplied net payable is 112'], 0, 'Check invoice totals'],
    [['This historical invoice predates the stock snapshot.'], 1, 'Historical stock check'],
    [[], 0, 'Needs review'],
    [['Unexpected validation issue'], 0, 'Needs corrections'],
  ])('labels saved blockers without asserting success: %j', (reconciliationIssues, unresolvedOcrFlags, expected) => {
    expect(purchaseInvoiceStatusLabel({ status: 'RECONCILIATION_FAILED', reconciliationIssues: reconciliationIssues as string[], unresolvedOcrFlags: unresolvedOcrFlags as number })).toBe(expected);
  });

  it('keeps a supplier identity mismatch distinct from a missing directory match', () => {
    const issue = purchaseReviewIssue('AUTO: Supplier GSTIN does not match the saved supplier (36AAYCV6140M1ZW). Check the original and select the correct saved supplier.');
    expect(issue).toMatchObject({ category: 'supplier', target: 'distributor-gstin', key: 'header:supplier-gstin-mismatch' });
    expect(issue.help).toContain('36AAYCV6140M1ZW');
    expect(issue.help).not.toContain('Manual review is also available');
  });

  it('never lets old blockers override a posted outcome or imply another stock receipt', () => {
    expect(purchaseInvoiceStatusLabel({ status: 'STOCK_COMMITTED', reconciliationIssues: [confidence] })).toBe('Stock added');
    expect(purchaseInvoiceStatusLabel({ status: 'STOCK_COMMITTED', workflowReceiptId: 'receipt' })).toBe('Invoice posted');
  });
});

describe('a second-read flag that carries the other value', () => {
  const fields = ['distributorGstin', 'invoiceNumber', 'invoiceDate', 'productName', 'hsnCode', 'packSize', 'batchNumber', 'expiryMonth', 'expiryYear', 'quantityPurchased', 'freeQuantity', 'mrp', 'purchaseRate', 'netPayable'];

  it.each(fields)('is the same check for %s with or without the value, whatever the value contains', field => {
    const plain = purchaseReviewIssue(`independent_read_disagrees_${field}`, 0);
    for (const value of ['B12A46', 'HSN%2012', 'MRP%20EXPIRY%20GST', 'Cream%20Plus%2010%25']) {
      expect(purchaseReviewIssue(`independent_read_disagrees_${field}=${value}`, 0)).toEqual(plain);
      expect(purchaseReviewIssue(`Line 1: OCR: independent_read_disagrees_${field}=${value}`)).toEqual(plain);
    }
  });

  it('never puts the encoded value in a message, key or help text', () => {
    const issue = purchaseReviewIssue('independent_read_disagrees_batchNumber=B12A%2C46', 2);
    expect(JSON.stringify(issue)).not.toMatch(/B12A|%2C|=/);
    expect(purchaseReviewIssue('independent_read_disagrees_netPayable=1698.5').message).toBe('Check net payable.');
  });

  it('keeps unknown flags with a value from becoming readable text that includes the value', () => {
    expect(purchaseReviewIssue('independent_read_disagrees_somethingNew=abc%20def').message).not.toContain('abc');
  });

  it('routes a net payable disagreement to the reported net payable', () => {
    expect(purchaseReviewIssue('independent_read_disagrees_netPayable=1698.5')).toMatchObject({ field: 'netPayable', target: 'invoice-reported-netPayable', message: 'Check net payable.' });
    expect(purchaseReviewIssue('Header net payable mismatch: taxable+GST+TCS+rounding is 1000, supplied net payable is 1100')).toMatchObject({ category: 'totals' });
  });

  it('strips the value from issue text shown to a person', () => {
    expect(purchaseIssueText('Line 2: independent_read_disagrees_batchNumber=B12A46 and OCR: independent_read_disagrees_hsnCode=3304; done'))
      .toBe('Line 2: independent_read_disagrees_batchNumber and OCR: independent_read_disagrees_hsnCode; done');
    expect(purchaseIssueText('missing_pages')).toBe('missing_pages');
  });
});

it('distinguishes verified invoices from failed, unchecked and cancelled states', () => {
  expect(purchaseInvoiceReviewTone({ status: 'DRAFT' })).toBe('warning');
  expect(purchaseInvoiceReviewTone({ status: 'RECONCILIATION_FAILED', reconciliationIssues: ['Net payable total mismatch'] })).toBe('error');
  expect(purchaseInvoiceReviewTone({ status: 'RECONCILIATION_FAILED', reconciliationIssues: ['OCR confidence requires manual review'] })).toBe('warning');
  expect(purchaseInvoiceReviewTone({ status: 'REVIEWED' })).toBe('success');
  expect(purchaseInvoiceReviewTone({ status: 'STOCK_COMMITTED' })).toBe('success');
  expect(purchaseInvoiceReviewTone({ status: 'CANCELLED' })).toBe('neutral');
});

it('keeps a wrong document distinct from missing pages and names the correct replacement', () => {
  expect(purchaseReviewIssue('OCR: not_a_purchase_invoice')).toMatchObject({
    key: 'header:wrong-document', label: 'supplier invoice', requiresUpload: true,
    message: 'This document was not recognized as a supplier purchase invoice.',
    target: 'purchase-invoice-upload',
  });
  expect(purchaseReviewIssue('OCR: not_a_purchase_invoice').help).toContain('correct supplier invoice');
  expect(purchaseReviewIssue('OCR: not_a_purchase_invoice').help).toContain('Enter complete invoice manually');
  expect(purchaseReviewIssue('OCR: missing_pages').message).toBe('The complete invoice could not be verified.');
  expect(purchaseReviewIssue('OCR: missing_pages').help).toContain('every invoice page');
});
