import { cosmeticCreateGroups, isCosmeticHsn, type KindLine } from '@/lib/purchase-product-kind';

const saved = { drugId: 'saved-1', namesDiffer: true };
const line = (n: number, over: Partial<KindLine> = {}): KindLine => ({
  localId: `l${n}`, lineNumber: n, productName: 'TESTCREAM', packSize: '50G', packUnitType: 'Tube',
  manufacturer: 'Testco', hsnCode: '33049990', recommendedAction: 'CREATE_NEW', candidates: [], ...over,
});

describe('isCosmeticHsn', () => {
  it.each(['3303', '3304', '33049990', '3305 10', '3306.10', '3307'])('accepts %s', hsn => expect(isCosmeticHsn(hsn)).toBe(true));
  it.each(['30049099', '3003', '3004', '3006', '3302', '3308', '330', '', '  ', 'abcd', undefined, null])('rejects %s', hsn =>
    expect(isCosmeticHsn(hsn as string)).toBe(false));
});

describe('cosmeticCreateGroups', () => {
  it('groups identical lines and names every one', () => {
    const groups = cosmeticCreateGroups([line(2), line(3)]);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ localIds: ['l2', 'l3'], lineNumbers: [2, 3], label: 'Create as cosmetic / skin care for lines 2, 3' });
    expect(groups[0].hint).toBe('HSN 33049990 is skin care. Choose another kind under Create new item.');
  });
  it('labels a single line without a line list', () => {
    expect(cosmeticCreateGroups([line(1)])[0].label).toBe('Create as cosmetic / skin care');
  });
  it('folds case, whitespace and trims when grouping', () => {
    expect(cosmeticCreateGroups([line(1), line(2, { productName: '  testcream ', packSize: '50g', manufacturer: 'TESTCO' })])).toHaveLength(1);
  });
  it('splits on different pack, unit or manufacturer', () => {
    expect(cosmeticCreateGroups([line(1), line(2, { packSize: '100G' })]).map(g => g.lineNumbers)).toEqual([[1], [2]]);
    expect(cosmeticCreateGroups([line(1), line(2, { packUnitType: 'Bottle' })])).toHaveLength(2);
    expect(cosmeticCreateGroups([line(1), line(2, { manufacturer: 'Otherco' })])).toHaveLength(2);
  });
  it('splits on different product name', () => {
    expect(cosmeticCreateGroups([line(1), line(2, { productName: 'OTHER' })])).toHaveLength(2);
  });
  it('offers nothing for HSN outside 3303-3307, missing HSN, or medicines', () => {
    expect(cosmeticCreateGroups([line(1, { hsnCode: '30049099' })])).toEqual([]);
    expect(cosmeticCreateGroups([line(1, { hsnCode: '' })])).toEqual([]);
    expect(cosmeticCreateGroups([line(1, { hsnCode: '3308' })])).toEqual([]);
  });
  it('offers nothing when a candidate is present or the server did not answer CREATE_NEW', () => {
    expect(cosmeticCreateGroups([line(1, { candidates: [saved] })])).toEqual([]);
    expect(cosmeticCreateGroups([line(1, { recommendedAction: 'REVIEW_MATCHES', candidates: [saved] })])).toEqual([]);
    expect(cosmeticCreateGroups([line(1, { recommendedAction: 'REVIEW_MATCHES' })])).toEqual([]);
    expect(cosmeticCreateGroups([line(1, { recommendedAction: 'MATCH_EXISTING' })])).toEqual([]);
    expect(cosmeticCreateGroups([line(1, { recommendedAction: undefined })])).toEqual([]);
  });
  it('keeps an ineligible line out of its look-alike group', () => {
    const groups = cosmeticCreateGroups([line(1), line(2, { candidates: [saved, saved] }), line(3)]);
    expect(groups.map(g => g.lineNumbers)).toEqual([[1, 3]]);
  });
  it('offers nothing for a line with no product name', () => {
    expect(cosmeticCreateGroups([line(1, { productName: '  ' })])).toEqual([]);
  });
  it('keeps groups in first-line order and does not mutate input', () => {
    const input = [line(1, { productName: 'B' }), line(2, { productName: 'A' }), line(3, { productName: 'B' })];
    const copy = JSON.parse(JSON.stringify(input));
    expect(cosmeticCreateGroups(input).map(g => g.lineNumbers)).toEqual([[1, 3], [2]]);
    expect(input).toEqual(copy);
  });
  it('looks past differently named products created on this bill for other lines', () => {
    const created = new Set(['made-1', 'made-2']);
    const review = (candidates: KindLine['candidates']) => line(1, { recommendedAction: 'REVIEW_MATCHES', candidates });
    expect(cosmeticCreateGroups([review([{ drugId: 'made-1', namesDiffer: true }, { drugId: 'made-2', namesDiffer: true }])], created)[0].label)
      .toBe('Create as cosmetic / skin care');
    expect(cosmeticCreateGroups([review([{ drugId: 'made-1', namesDiffer: false }])], created)).toEqual([]);
    expect(cosmeticCreateGroups([review([{ drugId: 'made-1', namesDiffer: true }, saved])], created)).toEqual([]);
    expect(cosmeticCreateGroups([review([{ drugId: 'made-1', namesDiffer: true }])])).toEqual([]);
    expect(cosmeticCreateGroups([line(1, { recommendedAction: 'MATCH_EXISTING', candidates: [{ drugId: 'made-1', namesDiffer: true }] })], created)).toEqual([]);
    expect(cosmeticCreateGroups([line(1, { hsnCode: '30049099', recommendedAction: 'REVIEW_MATCHES', candidates: [{ drugId: 'made-1', namesDiffer: true }] })], created)).toEqual([]);
  });
});
