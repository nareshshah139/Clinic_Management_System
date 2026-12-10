import { purchaseReviewIssue } from '@/lib/purchase-invoice-review';

describe('learned correction checks', () => {
  it.each([
    ['learned_product_needs_confirmation', 0, { field: 'productName', target: 'product', key: '0:productName:learned', message: 'Line 1: Check the learned product match.' }],
    ['Line 3: learned_manufacturer_needs_confirmation', undefined, { field: 'manufacturer', target: 'manufacturer', key: '2:manufacturer:learned', message: 'Line 3: Check the learned manufacturer match.' }],
    ['learned_distributor_needs_confirmation', undefined, { field: 'distributorName', target: 'distributor-name', key: 'header:distributorName:learned', message: 'Check the learned supplier match.' }],
  ])('words %s plainly and points at the corrected field', (flag, lineIndex, expected) => {
    expect(purchaseReviewIssue(flag, lineIndex)).toMatchObject(expected);
  });
});
