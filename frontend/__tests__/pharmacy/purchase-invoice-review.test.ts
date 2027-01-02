import { purchaseInvoiceReviewTone } from '@/lib/purchase-invoice-review';
import { focusPurchaseField, purchaseCheckStops, purchaseInvoiceStatusLabel, purchaseIssueText, purchaseReviewIssue } from '@/lib/purchase-invoice-review';

const confidence = 'AUTO: Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.';

describe('invoice check navigation', () => {
  it('deduplicates product validation wording against the current required product field', () => {
    const stops = purchaseCheckStops([], [{ localId: 'first', flags: [] }], [
      purchaseReviewIssue('Line 1: productName is required before review'),
      purchaseReviewIssue('Line 1: product is required'),
    ]);
    expect(stops.map(stop => [stop.id, stop.issue.target])).toEqual([['first:productName', 'product']]);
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
  ])('keeps combined or unmapped amount validation at the amounts section: %s', body => {
    const issue = purchaseReviewIssue(`Line 1: ${body}`);
    expect(issue).toMatchObject({ target: 'purchase-line-items', category: 'totals', message: `Line 1: ${body}` });
    expect(issue.field).toBeUndefined();
  });

  it('orders current header and row checks and merges repeated field flags without approving them', () => {
    const rows = [
      { localId: 'first', flags: ['uncertain_batchNumber', 'missing_batchNumber', 'uncertain_hsnCode'] },
      { localId: 'second', flags: ['uncertain_expiry'] },
    ];
    const stops = purchaseCheckStops(['uncertain_distributorGstin'], rows, [purchaseReviewIssue('Line 1: batchNumber is required')]);
    expect(stops.map(stop => [stop.id, stop.issue.target])).toEqual([
      ['header:distributorGstin', 'distributor-gstin'], ['first:batchNumber', 'batch'],
      ['first:hsnCode', 'hsn'], ['second:expiryMonth', 'expiry-month'],
    ]);
    expect(rows[0].flags).toEqual(['uncertain_batchNumber', 'missing_batchNumber', 'uncertain_hsnCode']);
  });

  it('keeps a row identity after removal or reorder, including old ordinal text in a row flag', () => {
    const first = { localId: 'first', flags: ['uncertain_batchNumber'] };
    const second = { localId: 'second', flags: ['Line 2: uncertain_batchNumber'] };
    expect(purchaseCheckStops([], [first, second], []).map(stop => stop.id)).toEqual(['first:batchNumber', 'second:batchNumber']);
    expect(purchaseCheckStops([], [second], []).map(stop => [stop.id, stop.issue.lineIndex])).toEqual([['second:batchNumber', 0]]);
    expect(purchaseCheckStops([], [second, first], []).map(stop => [stop.id, stop.issue.lineIndex])).toEqual([['second:batchNumber', 0], ['first:batchNumber', 1]]);
    expect(purchaseCheckStops([], [], [purchaseReviewIssue('Line 3: missing_batchNumber')])).toEqual([]);
  });

  it('retains upload and explanation stops while an empty invoice has no navigation', () => {
    expect(purchaseCheckStops(['missing_pages', 'unexpected_document_note'], [], []).map(stop => [stop.id, stop.issue.target])).toEqual([
      ['header:pages', 'purchase-invoice-upload'], ['header:unexpected_document_note', undefined],
    ]);
    expect(purchaseCheckStops([], [{ localId: 'clear', flags: [] }], [])).toEqual([]);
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

describe('a scanned file with a repeated copy of the bill', () => {
  it('says in plain words that only one copy was entered, and can be confirmed after comparing', () => {
    const issue = purchaseReviewIssue('duplicate_invoice_copy_ignored');
    expect(issue).toMatchObject({ category: 'manual', label: 'repeated bill copy', target: 'purchase-line-items',
      message: 'This file shows the same bill more than once. Only one copy was entered.' });
    expect(issue.help).toMatch(/add the line/);
  });
});

describe('a pack mentioned in a check', () => {
  const routeOf = (flag: string) => { const issue = purchaseReviewIssue(flag, 2); return issue.field ?? issue.category ?? 'unknown'; };

  it.each([
    'printed pack 30GM conflicts with product 100ML', 'Line 3: printed pack 30GM conflicts with product 100ML', 'uncertain_pack', 'pack',
    'LINE 3 PRINTED PACK 30GRAMS CONFLICTS WITH PRODUCT 100ML', 'Line 3 printed pack 30GM conflicts with product 100ML',
  ])('sends %p to the pack size', flag => {
    expect(purchaseReviewIssue(flag, 2)).toMatchObject({ field: 'packSize', target: 'pack-size', lineIndex: 2, message: 'Line 3: Check pack size.' });
  });

  const ROUTES: [string, string[]][] = [
    ['packSize', ['uncertain_packSize', 'uncertain_pack_size', 'pack-size', 'Pack Size unreadable', "pack size 10'S conflicts with product name", 'pack/size', 'pack size missing', 'independent_read_disagrees_packSize']],
    ['packUnitType', ['uncertain_packUnitType', 'stock unit uncertain']],
    ['quantityPurchased', ['quantity purchased in packs is uncertain', 'pack count differs from quantity purchased', 'independent_read_disagrees_quantityPurchased', 'uncertain_quantityPurchased']],
    ['batchNumber', ['pack, batch unreadable', 'pack uncertain; batch unclear', 'uncertain_batchNumber']],
    ['mrp', ['pack mrp differs', 'mrp for pack uncertain', 'uncertain_mrp']],
    ['purchaseRate', ['purchase rate per pack', 'uncertain_purchaseRate']],
    ['hsnCode', ['hsn uncertain for pack']],
    ['freeQuantity', ['free quantity packs']],
    ['productName', ['independent_read_disagrees_productName']],
    ['product', ['product pack mismatch with master record', 'Confirm the product master record; pack differs', 'pack differs from saved product master']],
    ['totals', ['pack quantity uncertain', 'paid quantity in packs uncertain', 'rate per pack uncertain', 'total packs', 'packs received exceed quantity']],
    ['unknown', [
      'pack unit uncertain', 'pack unit is Bottle but product is a strip', 'free packs uncertain', 'number of packs unclear', 'packing', 'packing slip', 'package damaged',
      'packaging', 'pack of 10 strips vs 15', 'unpacked', 'backpack', 'repack', 'repacked', 'pack30', '30 pack', 'packs', 'Packs', 'pack.', 'pack:', '(pack)',
      'pack_conflict', 'uncertain_pack_count', 'pack count uncertain', 'cold pack required', 'missing_pack', 'pack is missing',
    ]],
  ];

  it.each(ROUTES.flatMap(([route, flags]) => flags.map(flag => [flag, route])))('keeps routing %p to %s', (flag, route) => {
    expect(routeOf(flag)).toBe(route);
  });
});
