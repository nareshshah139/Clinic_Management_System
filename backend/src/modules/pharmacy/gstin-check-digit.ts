const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * @cc [owner:nareshshah139,label:product] gstin-check-digit-holds
 * A 15-character uppercase GSTIN MUST hold only when its last character is the GSTN check digit of
 * the first fourteen. Any other length, or any character outside 0-9 and A-Z, MUST NOT hold.
 */
export function gstinCheckDigitHolds(gstin: string) {
  if (!/^[0-9A-Z]{15}$/.test(gstin)) return false;
  let sum = 0;
  for (let index = 0; index < 14; index++) {
    const product = CHARS.indexOf(gstin[index]) * (index % 2 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36] === gstin[14];
}
