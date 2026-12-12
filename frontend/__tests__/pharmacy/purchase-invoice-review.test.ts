import { purchaseInvoiceReviewTone } from '@/lib/purchase-invoice-review';
import { focusPurchaseField, purchaseInvoiceStatusLabel, purchaseIssueText, purchaseReviewIssue, rowControl, scrollUnlessVisible } from '@/lib/purchase-invoice-review';

const confidence = 'AUTO: Line 1: OCR confidence must be at least 98% for automatic stock intake; review this line manually.';

describe('invoice check navigation', () => {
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

describe('scrolling to a field', () => {
  const place = (target: HTMLElement, rect: Partial<DOMRect>) => {
    target.getBoundingClientRect = () => ({ x: 0, y: 0, left: 0, right: 100, width: 100, height: 20, top: 0, bottom: 20, toJSON: () => ({}), ...rect }) as DOMRect;
    target.scrollIntoView = jest.fn();
    return target;
  };
  const setup = (rect: Partial<DOMRect>) => {
    const input = document.createElement('input');
    document.body.append(input);
    return place(input, rect);
  };
  const innerHeight = window.innerHeight;
  afterEach(() => { document.body.innerHTML = ''; Object.defineProperty(window, 'innerHeight', { value: innerHeight, configurable: true }); });

  it('leaves the page still when the field is fully on screen above the action bar', () => {
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    const input = setup({ top: 300, bottom: 330 });
    scrollUnlessVisible(input, { block: 'center' });
    expect(input.scrollIntoView).not.toHaveBeenCalled();
  });

  it.each([
    ['above the screen', { top: -40, bottom: -10 }],
    ['below the screen', { top: 950, bottom: 980 }],
    ['under the sticky action bar', { top: 800, bottom: 840 }],
    ['not laid out', { width: 0, height: 0, top: 0, bottom: 0 }],
  ])('scrolls when the field is %s', (_label, rect) => {
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    const input = setup(rect);
    scrollUnlessVisible(input, { block: 'center' });
    expect(input.scrollIntoView).toHaveBeenCalledWith({ block: 'center' });
  });

  it('measures against the scrolling panel that holds the field, not only the window', () => {
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true });
    const panel = document.createElement('main');
    panel.style.overflowY = 'auto';
    Object.defineProperty(panel, 'scrollHeight', { value: 3000, configurable: true });
    Object.defineProperty(panel, 'clientHeight', { value: 500, configurable: true });
    panel.getBoundingClientRect = () => ({ top: 100, bottom: 600, left: 0, right: 800, width: 800, height: 500, x: 0, y: 100, toJSON: () => ({}) }) as DOMRect;
    const input = document.createElement('input');
    panel.append(input);
    document.body.append(panel);
    place(input, { top: 560, bottom: 590 });
    scrollUnlessVisible(input, { block: 'center' });
    expect(input.scrollIntoView).toHaveBeenCalledTimes(1);
    place(input, { top: 200, bottom: 230 });
    scrollUnlessVisible(input, { block: 'center' });
    expect(input.scrollIntoView).not.toHaveBeenCalled();
  });
});

describe('the control a review row hands focus to', () => {
  const row = (html: string) => {
    const item = document.createElement('li');
    item.innerHTML = html;
    return item;
  };

  it('is the input of the row when it has one', () => {
    const item = row('<button aria-expanded="false">See on the bill</button><button>Accept</button><input aria-label="Licence" />');
    expect(rowControl(item)).toBe(item.querySelector('input'));
  });

  it('is the action, not the See on the bill toggle, when the row has no input', () => {
    const item = row('<button aria-expanded="false">See on the bill</button><button>Edit</button>');
    expect(rowControl(item)?.textContent).toBe('Edit');
  });

  it('is a link when the row has one and no input', () => {
    const item = row('<button aria-expanded="false">See on the bill</button><a href="#x">Open</a>');
    expect(rowControl(item)?.textContent).toBe('Open');
  });

  it('falls back to the toggle when nothing else can be used, and skips disabled controls', () => {
    expect(rowControl(row('<button aria-expanded="false">See on the bill</button><button disabled>Edit</button><input disabled />'))?.textContent).toBe('See on the bill');
    expect(rowControl(row('<p>Nothing to press</p>'))).toBeUndefined();
    expect(rowControl(null)).toBeUndefined();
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
