import { STOCK_UNITS, stockUnitFor, stockUnitLabel } from '@/lib/stock-unit';
import { purchaseReviewIssue } from '@/lib/purchase-invoice-review';

describe('stock units', () => {
  it('offers the ten inventory units in staff words, most used first', () => {
    expect(STOCK_UNITS.map(unit => unit.label)).toEqual(['Strip', 'Bottle', 'Tube', 'Vial', 'Ampoule', 'Syringe', 'Box', 'Pack', 'Kit', 'Piece']);
    expect(STOCK_UNITS.map(unit => unit.stored).sort()).toEqual(['AMPOULES', 'BOTTLES', 'BOXES', 'KITS', 'PACKS', 'PIECES', 'STRIPS', 'SYRINGES', 'TUBES', 'VIALS']);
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

  it('routes the server message for an unknown unit to the stock unit field', () => {
    const issue = purchaseReviewIssue('Line 2: packUnitType must be a stock unit: Strip, Bottle, Tube', 1);
    expect(issue).toMatchObject({ field: 'packUnitType', target: 'unit', lineIndex: 1, message: 'Line 2: Check stock unit.' });
  });
});
