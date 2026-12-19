import { matchProductSearch, normalizeProductSearch, ocrProductSearchQuery, ocrWordMatches, productStrengthConflict, productVariantConflict, searchPackKey } from '../../shared/search/product-search';
import { purchaseNameKey } from './purchase-invoice-identity';
import { purchaseProductKind } from './purchase-product-catalog';

type PurchaseLineIdentity = { productName: string; packSize?: string; packUnitType?: string; productKind?: string };
type SavedProductIdentity = { name: string; packSizeLabel?: string | null; type?: string | null; strength?: string | null; aliases?: string[] };
const genericNameWords = new Set('tablet capsule cream ointment gel lotion solution syrup suspension injection drops powder soap wash oil spray foam shampoo serum moisturizer moisturiser of pack strip tube bottle box kit vial ampoule piece ml g mg mcg iu w v'.split(' '));
export const identityWords = (value: string) => normalizeProductSearch(value).split(' ').filter(token => /\p{L}/u.test(token) && !genericNameWords.has(token)).join(' ');
// What a product is, unlike a form, a unit or a pack: "AKOSMA SOAP" is not "AKOSMA ECO-SCREEN SUNSCREEN".
const productTypeWords = new Set('soap wash oil spray foam shampoo serum moisturizer moisturiser powder kit'.split(' '));
const noiseWords = [...genericNameWords].filter(word => !productTypeWords.has(word));
// How bills write a form, a unit or a count when they do not spell it out ("SYP", "OINT", "15 PCS"). Listed, not guessed:
// "CASE" looks like "capsule" to a fuzzy match, and it is not. A presentation the form check cannot compare ("SACHET" against
// "Liquid") is not listed: the saved name has to carry it.
const noiseAbbreviations = new Set('syp syr susp oint ointm crm soln drp drps lot lotn inj injn tabl tbl btl pc pcs nos pkt strp gm gms ltr amp ampl'.split(' '));
const isNoiseWord = (word: string) => [word, word.replace(/s$/, '')].some(form =>
  noiseAbbreviations.has(form) || (form.length >= 3 && noiseWords.some(noise => noise.startsWith(form))));

// searchPackKey drops a leading decimal point (".5" reads as "5"). Fold compatibility characters first, then give a point that follows no digit its zero.
const withZero = (value: string) => value.normalize('NFKC').replace(/(?<!\p{Nd})\.(?=\p{Nd})/gu, '0.');
const standaloneMeasure = /(?<![\p{L}\p{N}.]|[/+]\s*)(\d+(?:\.\d+)?|\.\d+)(?:\s*-\s*|\s*)(\p{L}+)(?![\p{L}\p{N}]|\s*[/+])/gu;

// A weight or volume pack that a name carries ("COSGLO NEW 30GM CREAM" on a 30 Gm line) is the pack, not part of the name, when it stands alone: "10 MG/5 ML", ".5 ML", "2.5 ML" and "OMEGA3 ML" are not a 5 ml pack. A count is left in: it may be a strength.
function withoutLinePack(name: string, packSize?: string): string {
  const [amount, unit, ...rest] = normalizeProductSearch(withZero(packSize || '')).split(' ');
  if (!amount || !['g', 'ml'].includes(unit) || rest.length) return name;
  const text = name.normalize('NFKC');
  const pack = [...text.matchAll(standaloneMeasure)].find(([, number, word]) => Number(number) === Number(amount) && normalizeProductSearch(word) === unit);
  return pack ? `${text.slice(0, pack.index)} ${text.slice(pack.index + pack[0].length)}` : name;
}

function unplacedBillWords(billName: string, savedName: string): string[] {
  const saved = normalizeProductSearch(savedName).split(' ');
  return [...new Set(normalizeProductSearch(billName).split(' '))].filter(word => /\p{L}/u.test(word) && word.length >= 3
    && !isNoiseWord(word) && !saved.some(target => ocrWordMatches(word, target)));
}

const formSpellings = new Map([['baume', 'balm']]);
const formRoot = (word: string) => (formSpellings.get(word) ?? word).replace(/z/g, 's').replace(/(?:ing|ers?|s)$/, '');
const sameWord = (billWord: string, savedWord: string) => ocrWordMatches(billWord, savedWord) || (formRoot(billWord).length >= 4 && formRoot(billWord) === formRoot(savedWord));
const isGenericWord = (word: string) => isNoiseWord(word) || (word.length >= 5 && noiseWords.some(noise => noise.length >= 5 && ocrWordMatches(word, noise)));
const joinedPairs = (words: string[]) => words.slice(1).map((word, index) => words[index] + word);

function wordsWithoutCounterpart(words: string[], others: string[], same: (word: string, other: string) => boolean): string[] {
  const joined = new Set([...others, ...joinedPairs(others)]);
  return words.filter((word, index) => /\p{L}/u.test(word) && word.length >= 3 && !isGenericWord(word)
    && !others.some(other => same(word, other))
    && ![word, `${words[index - 1] ?? ''}${word}`, `${word}${words[index + 1] ?? ''}`].some(form => joined.has(form)));
}

export function namesCross(billName: string, product: { name: string; aliases?: string[] }): boolean {
  const words = (name: string) => normalizeProductSearch(name).split(' ');
  const bill = words(billName), saved = words(product.name);
  return wordsWithoutCounterpart(bill, saved, sameWord).length > 0
    && wordsWithoutCounterpart(saved, bill, (savedWord, billWord) => sameWord(billWord, savedWord)).length > 0
    && (product.aliases || []).every(alias => wordsWithoutCounterpart(bill, words(alias), sameWord).length > 0);
}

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
 * Different normalized names, strengths or pack dimensions MUST require acknowledgement, and a known
 * product kind adds a reason only when the names differ. When the names differ, each word of the bill
 * line that names the product and has no counterpart in the saved name, however the product was found
 * (name, reviewed alias or learned alias), MUST be listed as a reason. Unknown kind/pack data MUST NOT
 * be asserted equal or inferred from price.
 */
export function purchaseMatchMismatches(line: PurchaseLineIdentity, product: SavedProductIdentity): string[] {
  const reasons: string[] = [];
  const query = ocrProductSearchQuery(line.productName).query;
  // The same name, or the same words once case, punctuation and tab/tablet-style synonyms are ignored.
  const differ = (billName: string, savedName: string) => {
    const [bill, saved] = [withZero(billName), withZero(savedName)];
    return purchaseNameKey(bill) !== purchaseNameKey(saved) && normalizeProductSearch(bill) !== normalizeProductSearch(saved);
  };
  const namesDiffer = differ(query, product.name) && differ(withoutLinePack(query, line.packSize), withoutLinePack(product.name, line.packSize));
  if (namesDiffer) reasons.push('Product names differ');
  if (namesDiffer && productVariantConflict(query, [product.name])) reasons.push('Product variants differ');
  if (namesDiffer && line.productKind && line.productKind !== purchaseProductKind(product.type)) reasons.push('Product kinds differ');
  const unplaced = namesDiffer ? unplacedBillWords(query, product.name) : [];
  if (unplaced.length) reasons.push(`Not on the saved product: ${unplaced.join(', ')}`);
  const pack = searchPackKey(withZero(line.packSize || '')), savedPack = searchPackKey(withZero(product.packSizeLabel || ''));
  // searchPackKey reads only ASCII digits. When both packs are written and one has a digit from another script left after folding, they are the same pack only as the same text, ignoring case and spacing.
  const packText = (value: string | null | undefined) => (value || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const wantedText = packText(line.packSize), savedText = packText(product.packSizeLabel);
  const otherDigits = !!wantedText && !!savedText && [wantedText, savedText].some(text => /(?![0-9])\p{Nd}/u.test(text));
  const numbers = (value: string | null | undefined) => withZero(value || '').match(/\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  const wantedNumbers = numbers(line.packSize), savedNumbers = numbers(product.packSizeLabel);
  const multipackDiffers = (!pack || !savedPack) && !otherDigits && wantedNumbers.length > 0 && savedNumbers.length > 0 && Math.max(wantedNumbers.length, savedNumbers.length) > 1
    && !/\b(mg|mcg|iu)\b|%/i.test(`${line.packSize} ${product.packSizeLabel}`) && wantedNumbers.join() !== savedNumbers.join();
  const packsDiffer = otherDigits ? wantedText !== savedText : multipackDiffers || pack && savedPack && pack !== savedPack;
  const units = (value: string) => normalizeProductSearch(value).split(' ').filter(t => ['ml', 'g'].includes(t));
  const wantedUnits = units(`${line.packSize || ''} ${line.packUnitType || ''}`), savedUnits = units(product.packSizeLabel || '');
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
