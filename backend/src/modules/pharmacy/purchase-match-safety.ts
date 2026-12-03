import { matchProductSearch, normalizeProductSearch, ocrProductSearchQuery, productStrengthConflict, searchPackKey } from '../../shared/search/product-search';
import { purchaseNameKey, purchasePackMeasure } from './purchase-invoice-identity';
import { purchaseProductKind } from './purchase-product-catalog';

type PurchaseLineIdentity = { productName: string; packSize?: string; packUnitType?: string; productKind?: string };
type SavedProductIdentity = { name: string; packSizeLabel?: string | null; type?: string | null; strength?: string | null; aliases?: string[] };
const genericNameWords = new Set('tablet capsule cream ointment gel lotion solution syrup suspension injection drops powder soap wash oil spray foam shampoo serum moisturizer moisturiser of pack strip tube bottle box kit vial ampoule piece ml g mg mcg iu w v'.split(' '));
const identityWords = (value: string) => normalizeProductSearch(value).split(' ').filter(token => /\p{L}/u.test(token) && !genericNameWords.has(token)).join(' ');

/**
 * @cc [owner:nareshshah139,label:product] purchase-name-evidence-required
 * A suggestion MUST have distinguishing product-name or reviewed-alias evidence. Manufacturer,
 * price, dosage form, strength and pack alone MUST NOT establish a purchase product match.
 */
export function hasPurchaseNameEvidence(line: PurchaseLineIdentity, product: SavedProductIdentity): boolean {
  const query = identityWords(ocrProductSearchQuery(line.productName).query);
  return !!query && !!matchProductSearch(query, {
    names: [identityWords(product.name)], aliases: product.aliases?.map(identityWords),
  }, 'name');
}

/**
 * @cc [owner:nareshshah139,label:product] purchase-mismatch-warning-reasons
 * Different normalized names, known product kinds, strengths or pack dimensions MUST require
 * acknowledgement. Unknown kind/pack data MUST NOT be asserted equal or inferred from price.
 */
export function purchaseMatchMismatches(line: PurchaseLineIdentity, product: SavedProductIdentity): string[] {
  const reasons: string[] = [];
  const query = ocrProductSearchQuery(line.productName).query;
  // The same name, or the same words once case, punctuation and tab/tablet-style synonyms are ignored.
  if (purchaseNameKey(query) !== purchaseNameKey(product.name) && normalizeProductSearch(query) !== normalizeProductSearch(product.name)) reasons.push('Product names differ');
  if (line.productKind && line.productKind !== purchaseProductKind(product.type)) reasons.push('Product kinds differ');
  // searchPackKey drops a leading decimal point (".5" reads as "5"), so give a bare one its zero first.
  const withZero = (value: string) => value.replace(/(^|[^0-9])\.(\d)/g, (_match, before: string, digit: string) => `${before}0.${digit}`);
  const pack = searchPackKey(withZero(line.packSize || '')), savedPack = searchPackKey(withZero(product.packSizeLabel || ''));
  const units = (value: string) => normalizeProductSearch(value).split(' ').filter(t => ['ml', 'g'].includes(t));
  const wantedUnits = units(`${line.packSize || ''} ${line.packUnitType || ''}`), savedUnits = units(product.packSizeLabel || '');
  // A single weight or volume is compared by its amount and unit.
  const wantedMeasure = purchasePackMeasure(line.packSize || ''), savedMeasure = purchasePackMeasure(product.packSizeLabel || '');
  const packsDiffer = wantedMeasure && savedMeasure ? wantedMeasure !== savedMeasure : pack && savedPack && pack !== savedPack;
  if (packsDiffer || (wantedUnits.length && savedUnits.length && wantedUnits.some(unit => !savedUnits.includes(unit)))) reasons.push('Pack sizes or types differ');
  if (productStrengthConflict(query, { names: [product.name], strength: product.strength })) reasons.push('Product strengths differ');
  return reasons;
}

const dosageForms = new Set(['tablet', 'capsule', 'cream', 'ointment', 'gel', 'lotion', 'solution', 'syrup', 'suspension', 'injection', 'drops']);
const formsOf = (value: string) => normalizeProductSearch(value).split(' ').filter(token => dosageForms.has(token));

export function purchaseFormsConflict(lineName: string, product: { name: string; dosageForm?: string | null }): boolean {
  const wanted = formsOf(lineName), actual = formsOf(`${product.name} ${product.dosageForm || ''}`);
  return !!wanted.length && !!actual.length && !wanted.some(form => actual.includes(form));
}

export function purchaseFormsShared(lineName: string, product: { name: string; dosageForm?: string | null }): boolean {
  const actual = formsOf(`${product.name} ${product.dosageForm || ''}`);
  return formsOf(lineName).some(form => actual.includes(form));
}
