import {
  fieldsCrop,
  rowCrop,
  type PurchaseSourceMap,
  type SourceBox,
} from '@/lib/purchase-invoice-source';

const page = (overrides: Partial<PurchaseSourceMap['pages'][number]> = {}) => ({ page: 1, width: 1000, height: 2000, rotation: 0, ...overrides });
const mapOf = (rows: Record<string, SourceBox>[], pages = [page()]): PurchaseSourceMap => ({
  version: 1, pages, headers: { invoiceNumber: { value: 'S-1', box: [1, 400, 100, 500, 120] } },
  rows: rows.map((regions, index) => ({ index, values: {}, regions })),
});
describe('rowCrop', () => {
  const line = (index: number) => ({ sourceRef: `doc:${index}`, row: { batchNumber: `B${index}` } as Record<string, string> });
  const at = (rotation: number) => [page({ rotation })];
  // Rows run down the page on a 0 degree page and along x on a 90 or 270 degree page.
  const upright = (gap: number) => [
    { productName: [1, 100, 500, 300, 520] as SourceBox, purchaseRate: [1, 400, 500, 500, 520] as SourceBox },
    { productName: [1, 100, 500 + gap, 300, 520 + gap] as SourceBox, purchaseRate: [1, 400, 500 + gap, 500, 520 + gap] as SourceBox },
  ];
  const sideways = (gap: number) => [
    { productName: [1, 500, 100, 520, 300] as SourceBox, purchaseRate: [1, 500, 400, 520, 500] as SourceBox },
    { productName: [1, 500 + gap, 100, 520 + gap, 300] as SourceBox, purchaseRate: [1, 500 + gap, 400, 520 + gap, 500] as SourceBox },
  ];

  it('frames the row boxes with a margin when no neighbour overlaps (0 degrees)', () => {
    expect(rowCrop(mapOf(upright(40), at(0)), line(0), 'doc')).toEqual({
      kind: 'precise', page: 1, rotation: 0, width: 1000, height: 2000,
      boxes: [{ x: 100, y: 1000, width: 200, height: 40 }, { x: 400, y: 1000, width: 100, height: 40 }],
      view: { x: 0, y: 920, width: 900, height: 200 },
    });
  });

  it('frames the row boxes on a page turned 90 degrees', () => {
    expect(rowCrop(mapOf(sideways(40), at(90)), line(0), 'doc')).toEqual({
      kind: 'precise', page: 1, rotation: 90, width: 1000, height: 2000,
      boxes: [{ x: 500, y: 200, width: 20, height: 400 }, { x: 500, y: 800, width: 20, height: 200 }],
      view: { x: 200, y: 460, width: 1800, height: 100 },
    });
  });

  it('frames the row boxes on a page turned 270 degrees', () => {
    expect(rowCrop(mapOf(sideways(40), at(270)), line(0), 'doc')).toMatchObject({ kind: 'precise', view: { x: 0, y: 440, width: 1800, height: 100 } });
  });

  it('shows the row band across the table, labelled approximate, when a neighbour overlaps (0 degrees)', () => {
    const crop = rowCrop(mapOf(upright(10), at(0)), line(0), 'doc');
    expect(crop).toEqual({
      kind: 'approximate', page: 1, rotation: 0, width: 1000, height: 2000,
      band: { x: 50, y: 900, width: 500, height: 240 },
      headings: { x: 50, y: 840, width: 500, height: 60 },
    });
    expect(crop).not.toHaveProperty('boxes');
    expect(rowCrop(mapOf(upright(10), at(0)), line(1), 'doc')?.kind).toBe('approximate');
  });

  it('shows the band along the displayed rows on a page turned 90 degrees', () => {
    expect(rowCrop(mapOf(sideways(10), at(90)), line(0), 'doc')).toMatchObject({
      kind: 'approximate', rotation: 90,
      band: { x: 900, y: 450, width: 1000, height: 120 },
      headings: { x: 900, y: 420, width: 1000, height: 30 },
    });
  });

  it('shows the band along the displayed rows on a page turned 270 degrees', () => {
    expect(rowCrop(mapOf(sideways(10), at(270)), line(0), 'doc')).toMatchObject({
      kind: 'approximate', rotation: 270,
      band: { x: 100, y: 430, width: 1000, height: 120 },
      headings: { x: 100, y: 390, width: 1000, height: 40 },
    });
  });

  it('leaves the headings out when the band already reaches above them', () => {
    const rows = [{ purchaseRate: [1, 400, 20, 500, 40] as SourceBox }, { purchaseRate: [1, 400, 30, 500, 50] as SourceBox }];
    const crop = rowCrop(mapOf(rows, at(0)), line(0), 'doc');
    expect(crop?.kind).toBe('approximate');
    expect(crop && 'headings' in crop ? crop.headings : undefined).toBeUndefined();
  });

  it.each([0, 90, 270])('returns nothing, never a guessed region, when no region resolves (%i degrees)', (rotation) => {
    const rows = rotation === 0 ? upright(40) : sideways(40);
    const empty = [{ purchaseRate: [1, 400, 500, 400, 520] as SourceBox }];
    expect(rowCrop(mapOf(rows, at(rotation)), line(5), 'doc')).toBeUndefined();
    expect(rowCrop(mapOf(rows, at(rotation)), line(0), 'other-document')).toBeUndefined();
    expect(rowCrop(mapOf(rows, at(rotation)), { row: { batchNumber: 'hand-added' } }, 'doc')).toBeUndefined();
    expect(rowCrop(mapOf(empty, at(rotation)), line(0), 'doc')).toBeUndefined();
    expect(rowCrop(mapOf(rows, []), line(0), 'doc')).toBeUndefined();
    expect(rowCrop(null, line(0), 'doc')).toBeUndefined();
  });

  it('returns nothing when the row boxes sit on different pages', () => {
    const rows = [{ productName: [1, 100, 500, 300, 520] as SourceBox, purchaseRate: [2, 400, 500, 500, 520] as SourceBox }];
    expect(rowCrop(mapOf(rows, [page(), page({ page: 2 })]), line(0), 'doc')).toBeUndefined();
  });
});

describe('fieldsCrop', () => {
  const headers = (entries: Record<string, SourceBox>): PurchaseSourceMap => ({ ...mapOf([]), pages: [page(), page({ page: 2 })], headers: Object.fromEntries(Object.entries(entries).map(([field, box]) => [field, { value: '', box }])) });

  it('frames the named header boxes on the page that holds most of them', () => {
    const crop = fieldsCrop(headers({ invoiceNumber: [1, 400, 100, 500, 110], invoiceDate: [1, 400, 120, 500, 130], netPayable: [2, 400, 900, 500, 910] }), ['invoiceNumber', 'invoiceDate', 'netPayable']);
    expect(crop).toMatchObject({ kind: 'precise', page: 1 });
    expect(crop?.kind === 'precise' && crop.boxes).toEqual([{ x: 400, y: 200, width: 100, height: 20 }, { x: 400, y: 240, width: 100, height: 20 }]);
  });

  it('returns nothing when no named field has a box with area', () => {
    expect(fieldsCrop(headers({ invoiceNumber: [1, 400, 100, 400, 110] }), ['invoiceNumber', 'invoiceDate'])).toBeUndefined();
    expect(fieldsCrop(null, ['invoiceNumber'])).toBeUndefined();
  });
});
