import { gstinCheckDigitHolds } from '../gstin-check-digit';

describe('gstinCheckDigitHolds', () => {
  it.each([
    '36AAQFM1085K1ZT',
    '36AAICV6142K1ZY',
    '36ABCDE1234F1Z1',
    '36ABCDE1234F2Z0',
    '29AAQPK4321M9Z0',
    '36CDEFG5678H6ZQ',
  ])('accepts %s, whose last character is the check digit of the first fourteen', gstin => {
    expect(gstinCheckDigitHolds(gstin)).toBe(true);
  });

  it.each([
    '36AAOFM1085K1ZT',
    '36AAQFM1085K1ZV',
    '36ABCDE1234F1Z5',
    '29AAQPK4321M9ZQ',
    '36CDEFG5678H6Z0',
  ])('rejects %s, whose check digit does not match', gstin => {
    expect(gstinCheckDigitHolds(gstin)).toBe(false);
  });

  it.each(['', '36AAQFM1085K1Z', '36AAQFM1085K1ZTT', '36aaqfm1085k1zt', '36AAQFM1085K1Z-'])('rejects %j, which is not 15 letters and digits', gstin => {
    expect(gstinCheckDigitHolds(gstin)).toBe(false);
  });
});
