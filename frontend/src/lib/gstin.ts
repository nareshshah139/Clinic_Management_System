const FORMAT = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOOK_ALIKE: Record<string, readonly string[]> = {
  O: ['0', 'Q'], '0': ['O', 'Q'], Q: ['O', '0'], D: ['0'], I: ['1'], L: ['1'], '1': ['I'], Z: ['2'], '2': ['Z'], S: ['5'], '5': ['S'], G: ['6'], '6': ['G'], B: ['8'], '8': ['B'],
};

export const gstinOf = (value: string | null | undefined) => (value || '').replace(/\s+/g, '').toUpperCase();

export const gstinFormatOk = (gstin: string) => FORMAT.test(gstin);

/**
 * @cc [owner:nareshshah139,label:product] gstin-check-digit
 * A GSTIN MUST count as valid only when it has the 15-character GSTIN format and its last character is the
 * check digit of the first fourteen. A well-formed GSTIN whose check digit fails MUST NOT count as valid.
 */
export function gstinValid(gstin: string) {
  if (!FORMAT.test(gstin)) return false;
  let sum = 0;
  for (let index = 0; index < 14; index++) {
    const product = CHARS.indexOf(gstin[index]) * (index % 2 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36] === gstin[14];
}

/**
 * @cc [owner:nareshshah139,label:product] gstin-look-alike-repair
 * A repair MUST be returned only for a 15-character read that fails the check digit, and only when exactly one
 * single-character swap to a character the scan confuses with it (O with Q and 0, Q with 0, and the digit and
 * letter pairs 1/I, 2/Z, 5/S, 6/G, 8/B, plus D or L read for 0 or 1) makes it pass. No passing swap, or more
 * than one, MUST return nothing.
 */
export function gstinLookAlike(read: string) {
  if (read.length !== 15 || gstinValid(read)) return undefined;
  const found = new Set<string>();
  for (let index = 0; index < read.length; index++) {
    for (const swap of LOOK_ALIKE[read[index]] ?? []) {
      const next = `${read.slice(0, index)}${swap}${read.slice(index + 1)}`;
      if (gstinValid(next)) found.add(next);
    }
  }
  return found.size === 1 ? [...found][0] : undefined;
}
