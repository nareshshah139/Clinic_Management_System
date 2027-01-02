import { stockUnitFor, stockUnitLabel } from '../../common/stock-unit';

export const normalizedIdentity = (value: unknown) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Decimal points and + signs can change a product's strength or formulation.
const normalizedProductName = (value: string) => value.toUpperCase().replace(/\s+/g, '');

/**
 * The key a purchase line's product name is compared on. Case and runs of spaces do not matter, and a
 * space is dropped only beside a letter, so "MAX RICH" and "MAXRICH" are one name. A space between two
 * digits stays and punctuation stays: "12 5" is not "125" and "1/2" is not "12".
 */
export const purchaseNameKey = (value: string) => value.trim().toUpperCase().replace(/\s+/g, ' ').replace(/(?<=\p{L}) | (?=\p{L})/gu, '');

export const isPackContentUnit = (unit: string) => /^(ML|G|GM|GMS)$/i.test(unit);

/**
 * The stock-unit label a purchase line stores as its batch's packUnit. Prescriptions find a product's batches by this label, so every
 * spelling of one stock unit (SYP, syrup, Bottles) is stored as the table's label (Bottle). A batch that already
 * carries an equivalent label keeps it, and a new batch takes the label of a sibling (siblingUnitLabel); text outside
 * the table (ML, G) is stored as typed.
 */
export function batchUnitLabel(declared: string, existing?: string | null): string {
  const label = stockUnitLabel(declared);
  if (!label) return declared.trim();
  return existing && stockUnitFor(existing) === stockUnitFor(declared) ? existing : label;
}

export type UnitLabelSource = { id: string; packUnit: string | null; status: string; createdAt: Date };

export function siblingUnitLabel(declared: string, batches: UnitLabelSource[]): string | undefined {
  const stored = stockUnitFor(declared);
  const active = (batch: UnitLabelSource) => Number(batch.status === 'ACTIVE');
  const [newest] = batches
    .filter((batch) => stored && batch.packUnit && stockUnitFor(batch.packUnit) === stored)
    .sort((a, b) => active(b) - active(a) || b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
  return newest?.packUnit ?? undefined;
}

// Preserve pack dimensions: 30 ML is distinct from 30 tablets or 30 G.
export function canonicalPurchasePack(size: string, unit = ''): string {
  let value = size.toUpperCase().replace(/\s+/g, '').replace(/GRAMS?|GMS?/g, 'G').replace(/MILLILIT(?:RE|ER)S?/g, 'ML');
  if (/^\d+(\.\d+)?$/.test(value) && isPackContentUnit(unit)) value += unit.toUpperCase().replace(/GMS?/, 'G');
  return value.replace(/^(STRIPOF|PACKOF)/, '').replace(/^1[X×*]/, '').replace(/('S|S|TABLETS?|CAPSULES?)$/, '');
}

export function purchasePackLabel(size: string, unit = ''): string {
  const label = size.trim();
  return canonicalPurchasePack(label) === canonicalPurchasePack(size, unit) ? label : `${label} ${unit.trim()}`;
}

const MAX_SECOND_READ_LENGTH = 120;

// The second read's value rides on the flag as `=<encoded value>`. Every consumer matches the flag name and ignores the suffix.
export function secondReadFlag(field: string, value: unknown): string {
  const text = typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)) ? String(value).trim() : '';
  const flag = `independent_read_disagrees_${field}`;
  return text && text.length <= MAX_SECOND_READ_LENGTH ? `${flag}=${encodeURIComponent(text)}` : flag;
}

export function verifyPurchaseRead(draft: any, verification: any) {
  const flags: string[] = [];
  for (const field of ['distributorGstin', 'invoiceNumber', 'invoiceDate']) {
    if (!verification?.[field] || normalizedIdentity(draft[field]) !== normalizedIdentity(verification[field])) {
      flags.push(secondReadFlag(field, verification?.[field]));
    }
  }
  if (verification?.complete !== true) flags.push('document_completeness_unconfirmed');
  if (verification?.netPayable == null || Number(verification.netPayable) !== Number(draft.netPayable)) flags.push(secondReadFlag('netPayable', verification?.netPayable));
  const aligned = Array.isArray(verification?.items) && verification.items.length === draft.items.length;
  if (!aligned) flags.push('independent_read_disagrees_row_count');
  const rowFlag = (key: string, value: unknown) => aligned ? secondReadFlag(key, value) : `independent_read_disagrees_${key}`;
  const items = draft.items.map((item: any, index: number) => {
    const other = verification?.items?.[index];
    const itemFlags = [...(item.ocrFlags || [])];
    for (const key of ['productName', 'hsnCode', 'packSize']) {
      const normalize = key === 'packSize' ? canonicalPurchasePack
        : key === 'productName' ? normalizedProductName : normalizedIdentity;
      const read = key === 'packSize' ? canonicalPurchasePack(String(item.packSize ?? ''), String(item.packUnitType ?? '')) : normalize(String(item[key] ?? ''));
      if (!other?.[key] || read !== normalize(String(other[key]))) itemFlags.push(rowFlag(key, other?.[key]));
    }
    for (const key of ['batchNumber', 'expiryMonth', 'expiryYear', 'quantityPurchased', 'freeQuantity', 'mrp', 'purchaseRate']) {
      const equal = key === 'batchNumber'
        ? normalizedIdentity(item[key]) === normalizedIdentity(other?.[key])
        : Number(item[key] ?? 0) === Number(other?.[key]);
      if (other?.[key] == null || String(other[key]).trim() === '' || !equal) itemFlags.push(rowFlag(key, other?.[key]));
    }
    return { ...item, ocrFlags: [...new Set(itemFlags)] };
  });
  return { ...draft, items, ocrFlags: [...new Set([...(draft.ocrFlags || []), ...flags])] };
}
