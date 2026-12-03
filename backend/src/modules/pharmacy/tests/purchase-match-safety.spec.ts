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

  it.each([['.5 mL', '5 mL'], ['5 mL', '.5 mL'], ['.5 g', '5 g']])('warns that an invoice pack of %p is not the saved pack %p', (invoicePack, savedPack) => {
    expect(purchaseMatchMismatches({ ...line, packSize: invoicePack, packUnitType: '' }, { name: line.productName, packSizeLabel: savedPack })).toContain('Pack sizes or types differ');
  });

  it.each([['.5 mL', '0.5 mL'], ['Tube of 100 g', '100 G'], ['2.50 mL', '2.5 ml']])('does not warn that an invoice pack of %p is not the saved pack %p', (invoicePack, savedPack) => {
    expect(purchaseMatchMismatches({ ...line, packSize: invoicePack, packUnitType: '' }, { name: line.productName, packSizeLabel: savedPack })).toEqual([]);
  });

  it.each([['.5 mL', '5 mL vial'], ['5 mL vial', '.5 mL'], ['.5 mL', '5 mL bottle (sterile)'], ['.5 g', '5 g sachet']])('warns that an invoice pack of %p is not the saved pack %p', (invoicePack, savedPack) => {
    expect(purchaseMatchMismatches({ ...line, packSize: invoicePack, packUnitType: '' }, { name: line.productName, packSizeLabel: savedPack })).toContain('Pack sizes or types differ');
  });

  it.each([['.5 mL', '0.5 mL vial'], ['.5 mL', '0.5 mL bottle (sterile)'], ['0.5 mL', '.5 mL vial']])('does not warn that an invoice pack of %p is not the saved pack %p', (invoicePack, savedPack) => {
    expect(purchaseMatchMismatches({ ...line, packSize: invoicePack, packUnitType: '' }, { name: line.productName, packSizeLabel: savedPack })).not.toContain('Pack sizes or types differ');
  });

  it('warns on Aquapure Gel .5 mL against Aqua Pure Gel 5 mL vial, although the names differ only in spacing', () => {
    expect(purchaseMatchMismatches({ productName: 'Aquapure Gel', packSize: '.5 mL', packUnitType: '' }, { name: 'Aqua Pure Gel', packSizeLabel: '5 mL vial' })).toEqual(['Pack sizes or types differ']);
  });
});
