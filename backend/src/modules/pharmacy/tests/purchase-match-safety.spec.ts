import { purchaseMatchMismatches } from '../purchase-match-safety';

describe('purchase match name rule', () => {
  const line = { productName: 'MAXRICH YU CREAM', packSize: '100 G', packUnitType: 'Tube' };
  const saved = (name: string) => ({ name, packSizeLabel: '100 g' });

  it.each(['Max Rich Yu Cream', 'MAXRICH  YU CREAM ', 'maxrich yu cream'])('does not call the saved name %p different from the invoice name', name => {
    expect(purchaseMatchMismatches(line, saved(name))).toEqual([]);
  });

  it.each(['Maxich Yu Cream', 'Max Rich Yu Lotion', 'Max Rich Yu Cream 2'])('still calls the saved name %p different', name => {
    expect(purchaseMatchMismatches(line, saved(name))).toContain('Product names differ');
  });

  it.each([
    ['Thyronorm 12 5 mcg', 'Thyronorm 125 mcg'],
    ['Syringe 1/2 mL', 'Syringe 12 mL'],
  ])('calls %p different from %p, because a space between digits or a slash is part of the name', (invoiceName, savedName) => {
    expect(purchaseMatchMismatches({ productName: invoiceName }, { name: savedName })).toContain('Product names differ');
  });

  it.each([['Dolo 650 Tab', 'Dolo 650 Tablet'], ['Dolo-650 Tablet', 'Dolo 650 Tablet'], ['Thyronorm 12.5 mcg', 'THYRONORM 12.5 MCG']])('keeps treating %p and %p as the same name', (invoiceName, savedName) => {
    expect(purchaseMatchMismatches({ productName: invoiceName }, { name: savedName })).toEqual([]);
  });
});
