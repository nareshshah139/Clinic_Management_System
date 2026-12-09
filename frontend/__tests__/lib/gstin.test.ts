import { gstinLookAlike, gstinValid } from '@/lib/gstin';

const MISREAD_BILL = '36ABOAA7391K1Z0';
const PRINTED_BILL = '36ABQAA7391K1Z0';

describe('gstinValid', () => {
  it('accepts a GSTIN whose check digit holds and rejects one that fails it', () => {
    expect(gstinValid(PRINTED_BILL)).toBe(true);
    expect(gstinValid(MISREAD_BILL)).toBe(false);
  });

  it('rejects a GSTIN that is not in the 15-character format, whatever its check digit', () => {
    expect(gstinValid('36ABQAA7391K1Z')).toBe(false);
    expect(gstinValid('36ABQAA7391K1Z0T')).toBe(false);
    expect(gstinValid('')).toBe(false);
  });
});

describe('gstinLookAlike', () => {
  it('finds the printed GSTIN when one letter was read as the one it is mistaken for', () => {
    expect(gstinLookAlike(MISREAD_BILL)).toBe(PRINTED_BILL);
    expect(gstinLookAlike(PRINTED_BILL)).toBeUndefined();
  });

  it.each([
    ['0', 'O', '36OAPCK4321M1ZR', '360APCK4321M1ZR'],
    ['0', 'Q', '36QAPCK4321M1ZP', '360APCK4321M1ZP'],
    ['1', 'I', '36IAPCK4321M1ZX', '361APCK4321M1ZX'],
    ['2', 'Z', '36ZAPCK4321M1ZG', '362APCK4321M1ZG'],
    ['5', 'S', '36SAPCK4321M1ZN', '365APCK4321M1ZN'],
    ['6', 'G', '36GAPCK4321M1ZZ', '366APCK4321M1ZZ'],
    ['8', 'B', '36BAPCK4321M1Z4', '368APCK4321M1Z4'],
    ['O', '0', '36AAPCK0321M1ZD', '36AAPCKO321M1ZD'],
    ['O', 'Q', '36QAPCK4321M1ZP', '36OAPCK4321M1ZP'],
    ['Q', 'O', '36OAPCK4321M1ZR', '36QAPCK4321M1ZR'],
    ['Q', '0', '36AAPCK0321M1ZD', '36AAPCKQ321M1ZD'],
    ['D', '0', '36AAPCK0321M1ZD', '36AAPCKD321M1ZD'],
    ['I', '1', '36AAPCK1321M1ZB', '36AAPCKI321M1ZB'],
    ['L', '1', '36AAPCK1321M1ZB', '36AAPCKL321M1ZB'],
    ['Z', '2', '36AAPCK2321M1Z9', '36AAPCKZ321M1Z9'],
    ['S', '5', '36AAPCK5321M1Z3', '36AAPCKS321M1Z3'],
    ['G', '6', '36AAPCK6321M1Z1', '36AAPCKG321M1Z1'],
    ['B', '8', '36AAPCK8321M1ZX', '36AAPCKB321M1ZX'],
  ])('restores %s read for %s when that is the only swap that passes the check digit', (_read, _printed, printed, read) => {
    expect(gstinValid(printed)).toBe(true);
    expect(gstinValid(read)).toBe(false);
    expect(gstinLookAlike(read)).toBe(printed);
  });

  it('restores a check digit read as 0 for Q and as Q for 0', () => {
    expect(gstinLookAlike('36CDEFG5678H6Z0')).toBe('36CDEFG5678H6ZQ');
    expect(gstinLookAlike('29AAQPK4321M9ZQ')).toBe('29AAQPK4321M9Z0');
  });

  it('offers nothing when two different single swaps both pass the check digit', () => {
    const read = '36BBQQN7788D8ZQ';
    expect(gstinValid(read)).toBe(false);
    expect(gstinValid('36BBOQN7788D8ZQ')).toBe(true);
    expect(gstinValid('36BBQQN7788D8ZO')).toBe(true);
    expect(gstinLookAlike(read)).toBeUndefined();
  });

  it('offers nothing when no single swap passes, or when more than one character was misread', () => {
    expect(gstinLookAlike('36AAXFM1085K1ZT')).toBeUndefined();
    expect(gstinLookAlike('360AOFM1085K1ZT')).toBeUndefined();
  });

  it('offers nothing for a read that is not 15 characters', () => {
    expect(gstinLookAlike('36ABOAA7391K1Z')).toBeUndefined();
    expect(gstinLookAlike('')).toBeUndefined();
  });
});
