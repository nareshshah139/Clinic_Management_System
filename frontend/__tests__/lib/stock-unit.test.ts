import { STOCK_UNITS, STOCK_UNIT_CHOICES, sameStockUnit, stockUnitChoice, stockUnitFor, stockUnitLabel } from '@/lib/stock-unit';
import { purchaseReviewIssue } from '@/lib/purchase-invoice-review';

describe('stock units', () => {
  it('keeps the ten inventory units that saved stock can be counted in', () => {
    expect(STOCK_UNITS.map(unit => unit.label)).toEqual(['Strip', 'Bottle', 'Tube', 'Vial', 'Ampoule', 'Syringe', 'Box', 'Pack', 'Kit', 'Piece']);
    expect(STOCK_UNITS.map(unit => unit.stored).sort()).toEqual(['AMPOULES', 'BOTTLES', 'BOXES', 'KITS', 'PACKS', 'PIECES', 'STRIPS', 'SYRINGES', 'TUBES', 'VIALS']);
  });

  it('gives staff two choices: Strip, and Bottle/Tube for anything dispensed as one unit', () => {
    expect(STOCK_UNIT_CHOICES.map(choice => choice.label)).toEqual(['Strip', 'Bottle/Tube']);
    expect(STOCK_UNIT_CHOICES.map(choice => stockUnitFor(choice.value))).toEqual(['STRIPS', 'BOTTLES']);
    expect(stockUnitFor('Bottle/Tube')).toBe('BOTTLES');
  });

  it.each(['Bottle', 'TUBES', 'Vial', 'amp', 'Syringe', 'Box', 'Pack', 'Kit', 'Piece', 'syrup'])('counts %p as one single unit', text => {
    expect(stockUnitChoice(text)?.label).toBe('Bottle/Tube');
    expect(sameStockUnit(text, 'PACKS')).toBe(true);
    expect(sameStockUnit(text, 'STRIPS')).toBe(false);
  });

  it('keeps strips apart and compares text that is not a unit only with itself', () => {
    expect(sameStockUnit('Strip', 'STRIPS')).toBe(true);
    expect(stockUnitChoice('Jar')).toBeUndefined();
    expect(sameStockUnit('Jar', 'Jar')).toBe(true);
    expect(sameStockUnit('Jar', 'PACKS')).toBe(false);
  });

  it.each([
    ['Strip', 'STRIPS'], ['strips', 'STRIPS'], [' BOTTLE ', 'BOTTLES'], ['Bottles', 'BOTTLES'], ['tube', 'TUBES'], ['Vial', 'VIALS'],
    ['amp', 'AMPOULES'], ['Ampule', 'AMPOULES'], ['Syringes', 'SYRINGES'], ['Box', 'BOXES'], ['boxes', 'BOXES'], ['Pack', 'PACKS'],
    ['Kit', 'KITS'], ['Piece', 'PIECES'], ['Tablet', 'PIECES'], ['capsules', 'PIECES'], ['Unit', 'PIECES'],
    ['syrup', 'BOTTLES'], ['Syrups', 'BOTTLES'], ['SYP', 'BOTTLES'], ['btl', 'BOTTLES'], ['Btls', 'BOTTLES'], ['Bottle(s)', 'BOTTLES'],
  ])('reads %p as %p', (text, stored) => {
    expect(stockUnitFor(text)).toBe(stored);
  });

  it.each(['', '  ', 'b', 'bot', 'ML', 'GM', 'Jar', 'strip of 10', 'constructor', '__proto__', undefined, null])('does not read %p as a stock unit', text => {
    expect(stockUnitFor(text)).toBeUndefined();
    expect(stockUnitLabel(text)).toBeUndefined();
  });

  it('shows the singular word for the unit an invoice spelled any accepted way', () => {
    expect(stockUnitLabel('STRIPS')).toBe('Strip');
    expect(stockUnitLabel('tablets')).toBe('Piece');
  });

  it.each(['Strip, Bottle, Tube', 'Strip or Bottle/Tube'])('routes the server message for an unknown unit (%s) to the stock unit field', list => {
    const issue = purchaseReviewIssue(`Line 2: packUnitType must be a stock unit: ${list}`, 1);
    expect(issue).toMatchObject({ field: 'packUnitType', target: 'unit', lineIndex: 1, message: 'Line 2: Check stock unit.' });
    expect(issue.help).toContain('Choose Strip, or Bottle/Tube');
  });
});
