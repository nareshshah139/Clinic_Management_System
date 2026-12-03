export const normalizedIdentity = (value: unknown) => String(value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Decimal points and + signs can change a product's strength or formulation.
const normalizedProductName = (value: string) => value.toUpperCase().replace(/\s+/g, '');

/**
 * The key a purchase line's product name is compared on. Case and runs of spaces do not matter, and a
 * space is dropped only beside a letter, so "MAX RICH" and "MAXRICH" are one name. A space between two
 * digits stays and punctuation stays: "12 5" is not "125" and "1/2" is not "12".
 */
export const purchaseNameKey = (value: string) => value.trim().toUpperCase().replace(/\s+/g, ' ').replace(/(?<=\p{L}) | (?=\p{L})/gu, '');

const PACK_CONTAINERS = 'TUBE|TUB|JAR|BOTTLE|PACK|PACKET|BOX|SACHET|VIAL|POUCH|CAN|CANISTER|BAG|CARTON|AMPOULE|TIN|PUMP';
const PACK_FORMS = 'VIALS?|AMPOULES?|SACHETS?|CREAM|GEL|OINTMENT|LOTION|SYRUP|SUSPENSION|SOLUTION|DROPS|POWDER|SHAMPOO|SOAP|OIL|SPRAY|FOAM|PASTE|SERUM|LIQUID|WASH|EMULSION|GRANULES';
// [container "of"] amount unit [dosage form, vial, ampoule or sachet], and nothing else.
const SINGLE_MEASURE_PACK = new RegExp(`^ *(?:(?:${PACK_CONTAINERS}) +OF +)?(\\d*\\.?\\d+) *(ML|MILLILIT(?:RE|ER)S?|GRAMS?|GMS?|G)(?: +(?:${PACK_FORMS}))? *$`);

/**
 * A pack that is exactly one weight or volume ("100 g", "Tube of 100 g", "tube of 100 gm Cream", ".5 millilitres"), as a
 * normalised amount and unit. It is only a fallback after canonicalPurchasePack finds nothing. It is a whitelist: the text must
 * be printable ASCII, after a listed set of space characters (tab, no-break and the other Unicode spaces) is read as a space,
 * and have the shape [container "of"] amount unit [dosage form or vial, ampoule, sachet]. Anything else, such as a multiplier
 * in any script ("2 x 50 mL", "50 mL x ②"), source or loose wording, or full-width digits, reads no measure and keeps the old rules.
 */
export function purchasePackMeasure(size: string, unit = ''): string | null {
  const text = (/^\s*\d*\.?\d+\s*$/.test(size) && /^(ML|G|GM|GMS)$/i.test(unit) ? `${size} ${unit}` : size).replace(/[\t\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, ' ');
  const measure = /^[\x20-\x7E]*$/.test(text) ? text.toUpperCase().match(SINGLE_MEASURE_PACK) : null;
  const amount = Number(measure?.[1]);
  return measure && amount > 0 ? `${amount}${measure[2].startsWith('M') ? 'ML' : 'G'}` : null;
}

// Preserve pack dimensions: 30 ML is distinct from 30 tablets or 30 G.
export function canonicalPurchasePack(size: string, unit = ''): string {
  let value = size.toUpperCase().replace(/\s+/g, '').replace(/GRAMS?|GMS?/g, 'G').replace(/MILLILIT(?:RE|ER)S?/g, 'ML');
  if (/^\d+(\.\d+)?$/.test(value) && /^(ML|G|GM|GMS)$/i.test(unit)) value += unit.toUpperCase().replace(/GMS?/, 'G');
  return value.replace(/^(STRIPOF|PACKOF)/, '').replace(/^1X/, '').replace(/('S|S|TABLETS?|CAPSULES?)$/, '');
}

export function verifyPurchaseRead(draft: any, verification: any) {
  const flags: string[] = [];
  for (const field of ['distributorGstin', 'invoiceNumber', 'invoiceDate']) {
    if (!verification?.[field] || normalizedIdentity(draft[field]) !== normalizedIdentity(verification[field])) {
      flags.push(`independent_read_disagrees_${field}`);
    }
  }
  if (verification?.complete !== true) flags.push('document_completeness_unconfirmed');
  if (verification?.netPayable == null || Number(verification.netPayable) !== Number(draft.netPayable)) flags.push('independent_read_disagrees_netPayable');
  if (!Array.isArray(verification?.items) || verification.items.length !== draft.items.length) flags.push('independent_read_disagrees_row_count');
  const items = draft.items.map((item: any, index: number) => {
    const other = verification?.items?.[index];
    const itemFlags = [...(item.ocrFlags || [])];
    for (const key of ['productName', 'hsnCode', 'packSize']) {
      const normalize = key === 'packSize' ? canonicalPurchasePack
        : key === 'productName' ? normalizedProductName : normalizedIdentity;
      if (!other?.[key] || normalize(String(item[key] ?? '')) !== normalize(String(other[key]))) {
        itemFlags.push(`independent_read_disagrees_${key}`);
      }
    }
    for (const key of ['batchNumber', 'expiryMonth', 'expiryYear', 'quantityPurchased', 'freeQuantity', 'mrp', 'purchaseRate']) {
      const equal = key === 'batchNumber'
        ? normalizedIdentity(item[key]) === normalizedIdentity(other?.[key])
        : Number(item[key] ?? 0) === Number(other?.[key]);
      if (other?.[key] == null || !equal) itemFlags.push(`independent_read_disagrees_${key}`);
    }
    return { ...item, ocrFlags: [...new Set(itemFlags)] };
  });
  return { ...draft, items, ocrFlags: [...new Set([...(draft.ocrFlags || []), ...flags])] };
}
