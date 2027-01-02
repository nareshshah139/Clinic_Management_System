import { fitsSavedPack, holdsOneItem, namesOnePiece, readPackSize, recordsPackSize } from '../pack-size';

describe('what one stock unit of a pack label holds', () => {
  it.each(['60ML', '60ml', '60 ML', '1X60ML', '1*60ML', '1×60ML', '1 x 60 ml', 'Bottle of 60ml', '0.06 L'])('reads %s as one 60 ml item', (label) => {
    expect(readPackSize(label)).toEqual({ count: 1, amount: 60, measure: 'ml' });
  });

  it.each(['30GM', '30 g', '30 Gms', '1X30GM', '1*30 gram'])('reads %s as one 30 g item', (label) => {
    expect(readPackSize(label)).toEqual({ count: 1, amount: 30, measure: 'g' });
  });

  it.each([
    ['2X60ML', { count: 2, amount: 60, measure: 'ml' }],
    ['10x2ml', { count: 10, amount: 2, measure: 'ml' }],
    ['1X100ML', { count: 1, amount: 100, measure: 'ml' }],
    ['10 tablets', { count: 10 }],
    ["10's", { count: 10 }],
    ['Strip of 10', { count: 10 }],
    ['1x10', { count: 10 }],
    ['500MG 10TAB', { count: 10 }],
    ['10 TAB 500 MG', { count: 10 }],
    ['500MG+125MG 10 TAB', { count: 10 }],
    ['Max 500MG 10TAB', { count: 10 }],
    ['40 mg', { amount: 40, measure: 'mg' }],
  ])('reads %s as %j', (label, size) => {
    expect(readPackSize(label)).toEqual(size);
  });

  it('counts the strips of a multiplier apart from the box that holds them', () => {
    expect(readPackSize('10x15', 'STRIPS')).toEqual({ count: 15 });
    expect(readPackSize('10x15', 'BOXES')).toEqual({ count: 150 });
  });

  it.each(['', 'NOS', 'pack', '1x10x2', '2x1x60ml', '500 10TAB', '60ML 2', '१३ mL'])('gives no size for "%s"', (label) => {
    expect(readPackSize(label)).toBeUndefined();
  });

  it.each([
    ['60ML', 60], ['1X60ML', 60], ['1*60ML', 60], ['1 x 60 ml', 60], ['10x2ml', 10], ['500MG 10TAB', 10], ['500MG 10TAB', 500], ['40 mg', 40],
  ])('a batch saved with %2$s records the pack "%1$s"', (label, saved) => {
    expect([recordsPackSize(label, saved, 'PACKS'), fitsSavedPack(label, saved, 'PACKS')]).toEqual([true, true]);
  });

  it.each([['2X60ML', 60], ['1X100ML', 60], ['10 tablets', 1], ['10x2ml', 1], ['15 tablets', 10]])(
    'a batch saved with %2$s does not agree with "%1$s"', (label, saved) => {
      expect(fitsSavedPack(label, saved, 'PACKS')).toBe(false);
    });

  it.each(['60ML', '1X60ML', '40 mg', 'NOS'])('a batch saved with 1 agrees with "%s" without counting as its record', (label) => {
    expect([fitsSavedPack(label, 1, 'PACKS'), recordsPackSize(label, 1, 'PACKS')]).toEqual([true, false]);
  });

  it.each(['', 'NOS', '1x10x2'])('gives no verdict for "%s" against a saved size', (label) => {
    expect(fitsSavedPack(label, 10, 'PACKS')).toBeUndefined();
  });

  it.each(['60ML', '1X60ML', '1*30GM', '1', '1x1', '1 tube', 'NOS'])('%s is one thing to dispense', (label) => {
    expect([holdsOneItem(label), namesOnePiece(label)]).toEqual([true, true]);
  });

  it.each(['2X60ML', '10x2ml', '10 tablets', '500MG 10TAB', '500 10TAB'])('%s is not one thing to dispense', (label) => {
    expect([holdsOneItem(label), namesOnePiece(label)]).toEqual([false, false]);
  });

  it('names one piece by a bare strength without saying how many the pack holds', () => {
    expect([holdsOneItem('40 mg'), namesOnePiece('40 mg')]).toEqual([false, true]);
  });
});
