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
});
