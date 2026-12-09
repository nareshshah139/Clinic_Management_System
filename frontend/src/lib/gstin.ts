const FORMAT = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const LOOK_ALIKE: Record<string, string> = { O: '0', '0': 'O', D: '0', I: '1', L: '1', '1': 'I', Z: '2', '2': 'Z', S: '5', '5': 'S', G: '6', '6': 'G', B: '8', '8': 'B' };

export const gstinOf = (value: string | null | undefined) => (value || '').replace(/\s+/g, '').toUpperCase();

export const gstinFormatOk = (gstin: string) => FORMAT.test(gstin);

export function gstinValid(gstin: string) {
  if (!FORMAT.test(gstin)) return false;
  let sum = 0;
  for (let index = 0; index < 14; index++) {
    const product = CHARS.indexOf(gstin[index]) * (index % 2 ? 2 : 1);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36] === gstin[14];
}

export function gstinLookAlike(read: string) {
  if (read.length !== 15 || gstinValid(read)) return undefined;
  const found = new Set<string>();
  for (let index = 0; index < read.length; index++) {
    const swap = LOOK_ALIKE[read[index]];
    const next = swap && `${read.slice(0, index)}${swap}${read.slice(index + 1)}`;
    if (next && gstinValid(next)) found.add(next);
  }
  return found.size === 1 ? [...found][0] : undefined;
}
