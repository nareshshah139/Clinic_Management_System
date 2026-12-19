import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';
import fixture from './purchase-name-veto.fixture.json';

// The acceptance test for the partial-name veto in rankMasterMatchCandidates. Every pair in the fixture is one bill line against one saved
// product, labelled by what a clinic reviewer wants to see:
//   MUST_DROP    clearly another product: the suggestion must not be offered.
//   MUST_KEEP    the same product, however the scan garbled, split, joined or inflected it: the suggestion must be offered.
//   MAIN_PARITY  not the veto's call (an extension, a form word, a number, a strict-tier hit, or a pair main never offered):
//                offered exactly when main offered it. `main` records what main (ef50faa0) did: partial, strict or none.
// The veto may only remove a candidate, so nothing is ever offered that main did not offer.
type Label = 'MUST_DROP' | 'MUST_KEEP' | 'MAIN_PARITY';
type Saved = { name: string; pack?: string; maker?: string; form?: string; type?: string; strength?: string; aliases?: string[] };
type Row = { id: string; label: Label; bill: string; pack?: string; maker?: string; saved: Saved; main: 'partial' | 'strict' | 'none'; why: string };

const rows = fixture.pairs as Row[];
const service: any = new PharmacyPurchaseInvoiceService({} as any);
const line = (productName: string, pack = '', manufacturer = ''): any => ({
  productName, manufacturer, packSize: pack, packUnitType: '', hsnCode: '3304', batchNumber: 'B1', expiryMonth: 12, expiryYear: 2028,
  quantityPurchased: 1, freeQuantity: 0, mrp: 100, discountPercent: 0, purchaseRate: 70, cgstPercent: 9, sgstPercent: 9, igstPercent: 0,
});
const product = (saved: Saved, index = 0): any => ({
  id: `d${index}`, name: saved.name, price: 100, manufacturerName: saved.maker || '', type: saved.type || 'allopathy', requiresPrescription: false,
  packSizeLabel: saved.pack || '', composition1: '', composition2: '', category: '', dosageForm: saved.form ?? null, strength: saved.strength ?? null,
  barcode: null, sku: null, updatedAt: new Date(), aliases: saved.aliases || [],
});
const offeredNames = (bill: string, saved: Saved[], pack = '', maker = ''): string[] =>
  service.rankMasterMatchCandidates(line(bill, pack, maker), saved.map(product)).map((candidate: any) => candidate.drug.name);
const offered = (row: Row) => offeredNames(row.bill, [row.saved], row.pack, row.maker).includes(row.saved.name);

const ofLabel = (label: Label) => rows.filter(row => row.label === label).map(row => [row.id, `${row.bill} -> ${row.saved.name}${row.saved.aliases ? ` (alias ${row.saved.aliases.join(' / ')})` : ''}`, row] as const);

const words = (name: string) => name.toLowerCase().split(/\s+/).filter(word => /[a-z]/.test(word) && !genericWords.has(word));
const genericWords = new Set('tablet capsule cream ointment gel lotion solution syrup suspension injection drops powder pack strip tube bottle box kit vial ampoule piece ml g mg mcg iu w v'.split(' '));
// Clean names of one brand: two products differ when each has a distinguishing word, spelled exactly, that the other lacks.
const catalogueRows = Object.entries(fixture.catalogue).flatMap(([brand, names]) => names.flatMap(a => names.map(b => [a, b] as const))
  .filter(([a, b]) => a !== b && words(a).some(word => !words(b).includes(word)) && words(b).some(word => !words(a).includes(word)))
  .map(([a, b]) => [`${brand} ${a}`, `${brand} ${b}`] as const));

describe('partial-name veto fixture', () => {
  it('labels every pair once, and keeps only pairs that main offered', () => {
    expect(new Set(rows.map(row => row.id)).size).toBe(rows.length);
    expect(rows.filter(row => row.label === 'MUST_KEEP' && row.main === 'none')).toEqual([]);
    expect(rows.filter(row => !row.why)).toEqual([]);
  });

  it.each(ofLabel('MUST_DROP'))('drops %s: %s', (_id, _pair, row) => {
    expect(offered(row)).toBe(false);
  });

  it.each(ofLabel('MUST_KEEP'))('keeps %s: %s', (_id, _pair, row) => {
    expect(offered(row)).toBe(true);
  });

  it.each(ofLabel('MAIN_PARITY'))('matches main for %s: %s', (_id, _pair, row) => {
    expect(offered(row)).toBe(row.main !== 'none');
  });

  it('never offers a product that main did not offer', () => {
    expect(rows.filter(row => row.main === 'none' && offered(row)).map(row => row.id)).toEqual([]);
  });

  it.each(catalogueRows)('drops one product of a brand for another: %s -> %s', (bill, savedName) => {
    expect(offeredNames(bill, [{ name: savedName }])).toEqual([]);
  });
});

describe('partial-name veto across several saved products', () => {
  it('lets a strict match stand alone as on main, whatever the partial candidates are', () => {
    expect(offeredNames('SEBIUM GEL MOUSSANT', [
      { name: 'BIODERMA SEBIUM HYDRA CLEANSER', pack: '200 Ml', type: 'cosmetic' },
      { name: 'BIODERMA SEBIUM GEL MOUSSANT 200ML', pack: '200 Ml', type: 'cosmetic' },
    ], '200 Ml')).toEqual(['BIODERMA SEBIUM GEL MOUSSANT 200ML']);
  });

  it('keeps the one saved product among several of a brand that a garbled line names', () => {
    expect(offeredNames('CETAPHIL GENTLE SKN CLNSER', [
      { name: 'CETAPHIL OILY SKIN CLEANSER' }, { name: 'CETAPHIL BABY WASH' }, { name: 'CETAPHIL GENTLE SKIN CLEANSER' },
      { name: 'CETAPHIL MOISTURISING LOTION' }, { name: 'CETAPHIL GENTLE CLEANSING BAR' },
    ])).toEqual(['CETAPHIL GENTLE SKIN CLEANSER']);
  });
});
