import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { PurchaseOcrChecklist } from '@/components/pharmacy/PurchaseOcrChecklist';
import { confirmPurchaseChecks, pendingPurchaseOcrFlags } from '@/components/pharmacy/PurchaseFieldReview';
import { uniquePurchaseReviewIssues, groupPurchaseOcrFlags, purchaseReviewIssue } from '@/lib/purchase-invoice-review';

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
    render(<PurchaseOcrChecklist flags={['missing_packUnitType', 'uncertain_packUnitType']} lineIndex={0} values={{ packUnitType: 'Tube' }} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /^Confirm / })).not.toBeInTheDocument();
    expect(confirmPurchaseChecks(['missing_packUnitType', 'uncertain_packUnitType'], { packUnitType: 'Tube' }).flags).toEqual([]);
  });

  it('keeps missing values unresolved and provides a keyboard correction target', () => {
    const values = { packUnitType: '' };
    render(<PurchaseOcrChecklist flags={['missing_packUnitType']} lineIndex={1} lineId="line-2" values={values} />);
    expect(screen.getByRole('listitem')).toHaveAttribute('data-review-state', 'error');
    expect(screen.getByRole('link', { name: 'Edit line 2 stock unit' })).toHaveAttribute('href', '#line-2-unit');
    expect(confirmPurchaseChecks(['missing_packUnitType'], values).flags).toEqual(['missing_packUnitType']);
  });

  it.each(['b', 'ML', 'x1'])('does not confirm a stock unit check for %p, which is not a stock unit', value => {
    const confirm = (packUnitType: string) => confirmPurchaseChecks(['missing_packUnitType'], { packUnitType }, {}, 0, 'packUnitType');
    expect(confirm(value).flags).toEqual(['missing_packUnitType']);
    expect(confirm(value).checked).toEqual({});
    for (const unit of ['Bottle', 'STRIPS', 'tube', 'Tablet']) expect(confirm(unit).flags).toEqual([]);
  });

  it('retires missing manufacturer checks while preserving a disagreement for final review', () => {
    render(<PurchaseOcrChecklist flags={['missing_manufacturer', 'manufacturer is required before review', 'independent_read_disagrees_manufacturer']} values={{ manufacturer: '' }} />);
    expect(screen.queryByText('Manufacturer is missing.')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(confirmPurchaseChecks(['independent_read_disagrees_manufacturer'], { manufacturer: '' }).flags).toEqual([]);
  });

  it('treats a second-read flag with a value as the same check for listing, grouping and confirming', () => {
    const flags = ['independent_read_disagrees_batchNumber=B12A46', 'uncertain_batchNumber'];
    render(<PurchaseOcrChecklist flags={flags} lineIndex={0} lineId="line-1" values={{ batchNumber: 'B12A45' }} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('Line 1: Check batch.')).toBeVisible();
    expect(screen.queryByText(/B12A46/)).not.toBeInTheDocument();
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
    render(<PurchaseOcrChecklist flags={flags} values={values} />);
    expect(screen.getAllByRole('listitem').map(item => item.dataset.reviewState)).toEqual(['error', 'error']);
    expect(confirmPurchaseChecks(flags, values).flags).toEqual(flags);
  });

  it.each(['missing_pages', 'pdf_truncated_to_5_pages'])('retains upload-only %s checks', flag => {
    render(<PurchaseOcrChecklist flags={[flag]} values={{}} />);
    expect(screen.getByRole('link', { name: 'Upload pages for complete invoice' })).toHaveAttribute('href', '#purchase-invoice-upload');
    expect(confirmPurchaseChecks([flag], {}).flags).toEqual([flag]);
  });

  it.each([
    'printed pack 30GM conflicts with product 100ML',
    'Line 3: printed pack 30GM conflicts with product 100ML',
    'uncertain_pack',
  ])('settles the pack check %p when the pack size is corrected, and not while it is blank or another field is edited', flag => {
    render(<PurchaseOcrChecklist flags={[flag]} lineIndex={2} lineId="line-3" values={{ packSize: '30GM' }} />);
    expect(screen.getByRole('link', { name: 'Edit line 3 pack size' })).toHaveAttribute('href', '#line-3-pack-size');
    expect(confirmPurchaseChecks([flag], { packSize: '' }, {}, 2, 'packSize').flags).toEqual([flag]);
    expect(confirmPurchaseChecks([flag], { packSize: '30GM', batchNumber: 'B2' }, {}, 2, 'batchNumber').flags).toEqual([flag]);
    const corrected = confirmPurchaseChecks([flag], { packSize: '100ML' }, {}, 2, 'packSize');
    expect(corrected.flags).toEqual([]);
    expect(pendingPurchaseOcrFlags([], { packSize: '100ML' }, corrected.checked, 2)).toEqual([]);
    expect(pendingPurchaseOcrFlags([], { packSize: '30GM' }, corrected.checked, 2)).toEqual([flag]);
  });

  it('keeps a stock unit check on the stock unit, which a pack size correction does not settle', () => {
    expect(confirmPurchaseChecks(['uncertain_packUnitType'], { packSize: '100ML', packUnitType: 'Bottle' }, {}, 0, 'packSize').flags).toEqual(['uncertain_packUnitType']);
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
  render(<PurchaseOcrChecklist flags={['uncertain_expiry']} values={values} />);
  expect(screen.getByRole('listitem')).toHaveAttribute('data-review-state', 'error');
  expect(confirmPurchaseChecks(['uncertain_expiry'], values).flags).toEqual(['uncertain_expiry']);
});

it.each([['1', '2020'], ['12', '2100']])('allows valid expiry boundary %s/%s to be checked', (expiryMonth, expiryYear) => {
  expect(confirmPurchaseChecks(['uncertain_expiry'], { expiryMonth, expiryYear }).flags).toEqual([]);
});

it('marks a valid uncertain value as a warning and an invalid one as an error, each with its correction route', () => {
  render(<PurchaseOcrChecklist flags={['independent_read_disagrees_invoiceNumber', 'independent_read_disagrees_distributorGstin']} values={{ invoiceNumber: 'LSS7809', distributorGstin: 'UNREADABLE' }} />);
  const [invoice, gstin] = screen.getAllByRole('listitem');
  expect(invoice).toHaveAttribute('data-review-state', 'warning');
  expect(gstin).toHaveAttribute('data-review-state', 'error');
  expect(within(invoice).getByRole('link', { name: /^Edit/ })).toBeInTheDocument();
  expect(within(gstin).getByRole('link', { name: /^Edit/ })).toBeInTheDocument();
});

it('directs the wrong document to the correct invoice upload without confirming it', () => {
  render(<><PurchaseOcrChecklist flags={['not_a_purchase_invoice']} values={{}} /><input id="purchase-invoice-upload" aria-label="Invoice upload" /></>);
  const upload = screen.getByRole('link', { name: 'Upload correct supplier invoice' });
  fireEvent.click(upload);
  expect(screen.getByRole('textbox', { name: 'Invoice upload' })).toHaveFocus();
  expect(confirmPurchaseChecks(['not_a_purchase_invoice'], {}).flags).toEqual(['not_a_purchase_invoice']);
});

describe('GST rate taken from the bill total', () => {
  const flag = 'gst_rate_inferred_from_bill_total';
  const values = { distributorName: 'Apex Pharma', invoiceNumber: 'INV-1' };

  it('asks staff to compare the rates with the original and confirm them', () => {
    render(<PurchaseOcrChecklist flags={[flag]} values={values} />);
    const check = screen.getByRole('listitem');
    expect(check).toHaveTextContent('The GST rate was taken from the bill total, not read from each product.');
    expect(check).toHaveAttribute('data-review-state', 'warning');
    expect(screen.getByRole('link', { name: 'Edit GST rates' })).toHaveAttribute('href', '#purchase-line-items');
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
