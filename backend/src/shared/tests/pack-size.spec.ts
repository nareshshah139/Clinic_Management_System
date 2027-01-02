import { holdsOneItem, namesOnePiece, readPackSize, recordedPackSize } from '../pack-size';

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
    ['60ML', 'PACKS', 60], ['1X60ML', 'PACKS', 60], ['1X60ML', 'BOTTLES', 60], ['500MG 10TAB', 'STRIPS', 10],
    ['10x2ml', 'BOXES', undefined], ['2X60ML', 'PACKS', undefined], ['1x10', 'BOTTLES', 1], ['40 mg', 'VIALS', 40],
  ])('a batch from %s counted as %s records %s', (label, unit, recorded) => {
    expect(recordedPackSize(label, unit)).toBe(recorded);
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
