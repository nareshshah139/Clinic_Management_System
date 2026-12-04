import { purchaseNameKey } from '../purchase-invoice-identity';

describe('purchase product name key', () => {
  it.each([
    ['MAX RICH YU CREAM', 'MAXRICH YU CREAM'],
    ['  maxrich  yu  cream ', 'MAXRICH YU CREAM'],
    ['Thyronorm 125 mcg', 'THYRONORM  125MCG'],
    ['Vitamin B 12', 'VITAMIN B12'],
    ['Syringe 1/2 mL', 'syringe 1/2ml'],
  ])('reads %p and %p as one name', (a, b) => {
    expect(purchaseNameKey(a)).toBe(purchaseNameKey(b));
  });

  it.each([
    ['Thyronorm 12 5 mcg', 'Thyronorm 125 mcg'],
    ['Syringe 1/2 mL', 'Syringe 12 mL'],
    ['Thyronorm 12.5 mcg', 'Thyronorm 125 mcg'],
    ['Thyronorm 12.5 mcg', 'Thyronorm 12 5 mcg'],
    ['Maxich Yu Cream', 'Max Rich Yu Cream'],
    ['Max Rich Yu Lotion', 'Max Rich Yu Cream'],
    ['Dolo 650', 'Dolo 65 0'],
    ['Syringe 1 / 2 mL', 'Syringe 12 mL'],
  ])('keeps %p apart from %p', (a, b) => {
    expect(purchaseNameKey(a)).not.toBe(purchaseNameKey(b));
  });
});
