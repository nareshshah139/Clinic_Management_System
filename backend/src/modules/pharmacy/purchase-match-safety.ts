import { matchProductSearch, normalizeProductSearch, ocrProductSearchQuery, ocrWordMatches, productEditDistance, productStrengthConflict, productVariantConflict, searchPackKey } from '../../shared/search/product-search';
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

// What a bill prints beside a name about how the pack is sold, never about which product it is. Listed, not guessed: a
// brand or a variant can be any word, so one not listed here may be either, and so may one a saved product starts with.
const saleMarks = new Set('new free offer special original imported imp promo mrp india pump jar'.split(' '));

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

const formSpellings = new Map([['baume', 'balm'], ['creme', 'cream']]);
const formRoot = (word: string) => (formSpellings.get(word) ?? word).replace(/z/g, 's').replace(/(?:ation|ing|ers?|s)$/, '');
const sharedPrefix = (a: string, b: string) => {
  let length = 0;
  while (length < Math.min(a.length, b.length) && a[length] === b[length]) length++;
  return length;
};
const similarity = (a: string, b: string) => 1 - productEditDistance(a, b) / Math.max(a.length, b.length);
const stemGap = 2;
const joinedFit = 0.8;
const mostEdits = 3;
const spelledAlike = (a: string, b: string, joined = false) => Math.min(a.length, b.length) >= 4 && Math.abs(a.length - b.length) <= stemGap
  && productEditDistance(a, b) <= mostEdits && similarity(a, b) >= (joined ? joinedFit : sharedPrefix(a, b) >= 3 ? 0.5 : 0.6);
const sameWord = (billWord: string, savedWord: string) => (ocrWordMatches(billWord, savedWord) && billWord.length - savedWord.length <= stemGap)
  || (!billWord.startsWith(savedWord) && ocrWordMatches(savedWord, billWord))
  || (formRoot(billWord).length >= 4 && formRoot(billWord) === formRoot(savedWord));
const isGenericWord = (word: string) => isNoiseWord(word) || noiseWords.includes(formSpellings.get(word) ?? '') || (word.length >= 5 && noiseWords.some(noise => noise.length >= 5 && ocrWordMatches(word, noise)));
const namingWords = (name: string) => normalizeProductSearch(name).split(' ').filter(word => /\p{L}/u.test(word) && word.length >= 3);

type Claim = { bill: number[]; saved: number[]; weight: number };

const joinsWithForm = (joined: string, run: string[]) => {
  const head = run.length > 1 && isGenericWord(run[run.length - 1]) ? run.slice(0, -1) : run;
  return Array.from({ length: Math.max(0, joined.length - 5) }, (_, k) => k + 3).some(at => isGenericWord(joined.slice(at))
    && (head.length === 1 ? sameWord(joined.slice(0, at), head[0]) || spelledAlike(joined.slice(0, at), head[0]) : spelledAlike(joined.slice(0, at), head.join(''), true)));
};

function wordsWithoutCounterpart(bill: string[], saved: string[]): { bill: string[]; saved: string[]; unmatched: string[] } {
  const open = { bill: new Set(bill.keys()), saved: new Set(saved.keys()) };
  bill.forEach((word, index) => {
    const same = [...open.saved].find(at => saved[at] === word);
    if (same !== undefined) open.saved.delete(same);
    if (saved.includes(word)) open.bill.delete(index);
  });
  const runs = (words: string[], side: Set<number>) => words.flatMap((_, start) => words.slice(start).map((__, length) => Array.from({ length: length + 1 }, (___, k) => start + k)))
    .filter(run => run.every(index => side.has(index)));
  const text = (words: string[], run: number[]) => run.map(index => words[index]).join('');
  const claimOf = (billRun: number[], savedRun: number[]): Claim | null => {
    const [x, y] = [text(bill, billRun), text(saved, savedRun)];
    const single = billRun.length === 1 && savedRun.length === 1;
    if (!single && billRun.length > 1 && savedRun.length > 1 && x !== y) return null;
    const withForm = (billRun.length === 1 && joinsWithForm(x, savedRun.map(index => saved[index]))) || (savedRun.length === 1 && joinsWithForm(y, billRun.map(index => bill[index])));
    const toForm = single && isGenericWord(x) !== isGenericWord(y) && sharedPrefix(x, y) < (x.length === y.length ? 2 : 3);
    const fit = single && sameWord(x, y) ? 1 : !toForm && spelledAlike(x, y, !single) ? similarity(x, y) : withForm ? 1 : 0;
    return fit ? { bill: billRun, saved: savedRun, weight: fit * (x.length + y.length) } : null;
  };
  for (let claims: Claim[] = []; (claims = runs(bill, open.bill).flatMap(billRun => runs(saved, open.saved).map(savedRun => claimOf(billRun, savedRun)).filter((claim): claim is Claim => !!claim))).length;) {
    const best = claims.reduce((a, b) => (b.weight > a.weight ? b : a));
    best.bill.forEach(index => open.bill.delete(index));
    best.saved.forEach(index => open.saved.delete(index));
  }
  const left = (words: string[], side: Set<number>) => [...side].map(index => words[index]);
  const naming = (words: string[]) => words.filter(word => !isGenericWord(word));
  const unmatched = left(saved, open.saved);
  return { bill: naming(left(bill, open.bill)), saved: naming(unmatched), unmatched };
}

const letters = (words: string[]) => words.join('').length;
// A number that is not a pack or a count tells one product from another: AVST 3 is not AVST 4.
const variantNumbers = (name: string) => normalizeProductSearch(withZero(name)).split(' ')
  .filter((token, index, all) => /^\d+(\.\d+)?$/.test(token) && !['ml', 'g', 's'].includes(all[index + 1])).join();

export function namesCross(billName: string, product: { name: string; aliases?: string[] }, savedProducts: { name: string }[]): boolean {
  const bill = namingWords(billName);
  const against = (name: string) => wordsWithoutCounterpart(bill, namingWords(name));
  const own = against(product.name);
  // A saved name leads with its brand, and a bill may leave that off. The line then lacks that word alone, form words
  // counting (a serum is not the cream), keeps its numbers, and adds nothing but sale marks, so no other brand or variant.
  // The saved name keeps two words or more without it, since a range name alone does not say which product.
  const [brand, ...afterBrand] = namingWords(product.name);
  const savedBrands = new Set(savedProducts.map(saved => normalizeProductSearch(saved.name).split(' ')[0]));
  const brandLeftOff = afterBrand.length >= 2 && own.unmatched.length === 1 && own.unmatched[0] === brand
    && own.bill.every(word => saleMarks.has(word) && !savedBrands.has(word)) && variantNumbers(billName) === variantNumbers(product.name);
  return !brandLeftOff && own.bill.length > 0 && own.saved.length > 0 && (product.aliases || []).every(alias => {
    const left = against(alias);
    return left.bill.length > 0 && (left.saved.length > 0 || letters(left.bill) * 3 > letters(bill.filter(word => !isGenericWord(word))));
  });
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
