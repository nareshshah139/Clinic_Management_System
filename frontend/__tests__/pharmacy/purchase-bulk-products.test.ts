import fixture from '../fixtures/ten-line-new-products.json';
import {
  bulkCatalog,
  bulkProductPlan,
  describeBulkResult,
  runBulkCreate,
  type BulkApi,
} from '@/lib/purchase-bulk-products';
import type { CatalogueRow } from '@/lib/purchase-invoice-catalogue';

type Line = Parameters<typeof bulkProductPlan>[0][number];
const lines = fixture.lines as Line[];
const rows = fixture.catalogueRows as CatalogueRow[];
const matches = fixture.masterMatches as unknown as Parameters<typeof bulkProductPlan>[2];

const plan = (over: { lines?: Line[]; rows?: CatalogueRow[]; matches?: typeof matches; statuses?: Parameters<typeof bulkProductPlan>[3] } = {}) =>
  bulkProductPlan(over.lines ?? lines, over.rows ?? rows, over.matches ?? matches, over.statuses ?? {});

const withState = (index: number, resolution: CatalogueRow['resolution']) =>
  rows.map(row => row.lineIndex === index ? { ...row, resolution } : row);
const saved = { id: 'saved-1', name: 'Saved', price: 1, manufacturerName: 'BIODER', packSizeLabel: '40ML' };

class ServerError extends Error {
  constructor(message: string, readonly status: number, readonly body: Record<string, unknown>) { super(message); }
}
const mismatch = () => new ServerError('These look like different products. Confirm anyway?', 409, {
  code: 'PURCHASE_PRODUCT_MISMATCH', message: 'These look like different products. Confirm anyway?', mismatches: ['Pack sizes or types differ'],
});

function fakeApi(fail: { create?: Record<number, unknown>; match?: Record<number, unknown> } = {}) {
  const calls: string[] = [];
  let running = 0;
  let overlapped = false;
  const guarded = async <T>(call: string, work: () => T) => {
    if (running++) overlapped = true;
    calls.push(call);
    await Promise.resolve();
    try { return work(); } finally { running--; }
  };
  const api: BulkApi = {
    create: (lineIndex, catalog) => guarded(`create:${lineIndex}:${catalog.productKind}`, () => {
      if (fail.create?.[lineIndex]) throw fail.create[lineIndex];
      return { drugId: `drug-${lineIndex}` };
    }),
    match: (lineIndex, drugId) => guarded(`match:${lineIndex}:${drugId}`, () => {
      if (fail.match?.[lineIndex]) throw fail.match[lineIndex];
    }),
  };
  return { api, calls, overlapped: () => overlapped };
}

describe('bulkProductPlan', () => {
  it('groups ten-line bill lines 6, 7 and 8 into one product and plans 8 creates for 10 lines', () => {
    const { groups, excluded } = plan();
    expect(excluded).toEqual([]);
    expect(groups).toHaveLength(8);
    expect(groups.flatMap(group => group.lineIndexes).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const repeated = groups.find(group => group.lineIndexes.length > 1)!;
    expect(repeated).toMatchObject({ lineIndexes: [5, 6, 7], name: 'PHOTODERM XDEF ULTRAFLUID TI', pack: '40ML' });
    expect(groups.filter(group => group.lineIndexes.length === 1)).toHaveLength(7);
    expect(groups.every(group => group.drugId === undefined)).toBe(true);
  });

  it('groups on the trimmed, upper-cased name, pack and manufacturer only', () => {
    const changed = lines.map((line, index) => index === 6 ? { ...line, productName: '  photoderm xdef ultrafluid ti ', manufacturer: 'bioder' } : index === 7 ? { ...line, packSize: '50ML' } : line);
    const { groups } = plan({ lines: changed });
    expect(groups).toHaveLength(9);
    expect(groups.find(group => group.lineIndexes.includes(5))!.lineIndexes).toEqual([5, 6]);
    expect(groups.find(group => group.lineIndexes.includes(7))!.lineIndexes).toEqual([7]);
  });

  it.each([
    ['a saved-product candidate of any kind', matches.map(match => match.lineIndex === 3 ? { ...match, candidates: [{ drug: saved, score: 20, confidence: 'LOW' as const }] } : match), rows, undefined, 'saved-product'],
    ['an incomplete saved product', matches, withState(3, { state: 'incomplete', product: { ...saved, price: 1 }, missingFields: ['strength'] }), undefined, 'incomplete-product'],
    ['an ambiguous saved product', matches, withState(3, { state: 'ambiguous' }), undefined, 'ambiguous-product'],
    ['a medicine kind', matches, rows, lines.map((line, index) => index === 3 ? { ...line, productKind: 'MEDICINE' as const } : line), 'medicine'],
    ['no current product check', matches, rows.map(row => row.lineIndex === 3 ? { ...row, localId: 'someone-else' } : row), undefined, 'unchecked'],
  ])('leaves out a line with %s', (_name, forMatches, forRows, forLines, reason) => {
    const result = plan({ matches: forMatches as typeof matches, rows: forRows, lines: forLines });
    expect(result.excluded).toEqual([{ lineIndex: 3, reason }]);
    expect(result.groups.flatMap(group => group.lineIndexes)).not.toContain(3);
    expect(result.groups).toHaveLength(7);
  });

  it('ignores lines that are already in the inventory, blank, or already linked', () => {
    const { groups, excluded } = plan({
      rows: withState(0, { state: 'ready', product: { ...saved } }),
      lines: lines.map((line, index) => index === 1 ? { ...line, productName: '  ' } : line),
      statuses: { 2: { action: 'CREATE_NEW', drug: { id: 'made-earlier' } } },
    });
    expect(excluded).toEqual([]);
    expect(groups.flatMap(group => group.lineIndexes)).toEqual([3, 4, 5, 6, 7, 8, 9]);
  });

  it('links the rest of a group to the product a line of it already has, and never creates it again', () => {
    const { groups } = plan({ statuses: { 5: { action: 'CREATE_NEW', drug: { id: 'photoderm' } } } });
    expect(groups.find(group => group.lineIndexes.includes(6))).toMatchObject({ lineIndexes: [6, 7], drugId: 'photoderm' });
    expect(groups).toHaveLength(8);
  });
});

describe('bulkCatalog', () => {
  it('sends no invented clinical values', () => {
    expect(bulkCatalog('COSMETIC')).toEqual({ productKind: 'COSMETIC', category: 'Cosmetic', composition1: '', dosageForm: '', strength: '', requiresPrescription: false });
    expect(bulkCatalog('CONSUMABLE')).toEqual({ productKind: 'CONSUMABLE', category: 'Consumable', composition1: '', dosageForm: '', strength: '', requiresPrescription: false });
  });
});

describe('runBulkCreate', () => {
  it('creates once per group, then links repeat lines to the new id, one call at a time', async () => {
    const { api, calls, overlapped } = fakeApi();
    const result = await runBulkCreate(plan(), 'COSMETIC', api, () => true);
    expect(calls.filter(call => call.startsWith('create:'))).toHaveLength(8);
    expect(calls.filter(call => call.startsWith('match:'))).toEqual(['match:6:drug-5', 'match:7:drug-5']);
    expect(calls.every(call => !call.startsWith('create:') || call.endsWith(':COSMETIC'))).toBe(true);
    expect(calls.slice(0, 4)).toEqual(['create:0:COSMETIC', 'create:1:COSMETIC', 'create:2:COSMETIC', 'create:3:COSMETIC']);
    expect(calls.indexOf('match:6:drug-5')).toBe(calls.indexOf('create:5:COSMETIC') + 1);
    expect(overlapped()).toBe(false);
    expect(result).toMatchObject({ failed: [], stopped: false, skipped: [], total: 8, ready: 8 });
    expect(result.created).toHaveLength(8);
    expect(result.linked).toEqual([{ lineIndex: 6, drugId: 'drug-5' }, { lineIndex: 7, drugId: 'drug-5' }]);
  });

  it('does not acknowledge a mismatch: a 409 on a repeat line leaves only that line out, and created products stay', async () => {
    const { api, calls } = fakeApi({ match: { 6: mismatch() } });
    const result = await runBulkCreate(plan(), 'COSMETIC', api, () => true);
    expect(result.failed).toEqual([{ lineIndex: 6, message: 'These look like different products. Confirm anyway?', mismatches: ['Pack sizes or types differ'] }]);
    expect(result.created).toHaveLength(8);
    expect(result.linked).toEqual([{ lineIndex: 7, drugId: 'drug-5' }]);
    expect(calls.filter(call => call.startsWith('create:'))).toHaveLength(8);
    expect(calls.every(call => call.split(':').length === 3)).toBe(true);
  });

  it('keeps going after a failed create, and names the repeat lines that could not be linked', async () => {
    const { api, calls } = fakeApi({ create: { 5: new ServerError('Could not save the product.', 500, {}) } });
    const result = await runBulkCreate(plan(), 'CONSUMABLE', api, () => true);
    expect(result.created.map(item => item.lineIndex)).toEqual([0, 1, 2, 3, 4, 8, 9]);
    expect(result.failed).toEqual([
      { lineIndex: 5, message: 'Could not save the product.' },
      { lineIndex: 6, message: 'Not linked, because line 6 could not be created.' },
      { lineIndex: 7, message: 'Not linked, because line 6 could not be created.' },
    ]);
    expect(calls.some(call => call.startsWith('match:'))).toBe(false);
    expect(result).toMatchObject({ total: 8, ready: 7 });
  });

  it('stops as soon as the invoice changes, after the request in flight', async () => {
    const { api, calls } = fakeApi();
    let allowed = 3;
    const result = await runBulkCreate(plan(), 'COSMETIC', api, () => allowed-- > 0);
    expect(calls).toEqual(['create:0:COSMETIC', 'create:1:COSMETIC', 'create:2:COSMETIC']);
    expect(result.stopped).toBe(true);
    expect(result.created.map(item => item.lineIndex)).toEqual([0, 1, 2]);
  });

  it('makes no call at all when the invoice has already changed', async () => {
    const { api, calls } = fakeApi();
    const result = await runBulkCreate(plan(), 'COSMETIC', api, () => false);
    expect(calls).toEqual([]);
    expect(result).toMatchObject({ stopped: true, created: [], linked: [], failed: [] });
  });

  it('never creates a medicine in bulk, whether the kind is medicine or one line is overridden to it', async () => {
    const first = fakeApi();
    const none = await runBulkCreate(plan(), 'MEDICINE', first.api, () => true);
    expect(first.calls).toEqual([]);
    expect(none.skipped).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    const second = fakeApi();
    const some = await runBulkCreate(plan(), 'COSMETIC', second.api, () => true, { overrides: { 2: 'MEDICINE', 5: 'CONSUMABLE' } });
    expect(second.calls.filter(call => call.startsWith('create:'))).toHaveLength(7);
    expect(second.calls).not.toContain('create:2:MEDICINE');
    expect(second.calls).toContain('create:5:CONSUMABLE');
    expect(some.skipped).toEqual([2]);
    expect(some).toMatchObject({ total: 7, ready: 7 });
  });

  it('reports progress before each product', async () => {
    const { api } = fakeApi();
    const seen: Array<[number, number]> = [];
    await runBulkCreate(plan(), 'COSMETIC', api, () => true, { onProgress: ({ current, total }) => seen.push([current, total]) });
    expect(seen).toEqual([[1, 8], [2, 8], [3, 8], [4, 8], [5, 8], [6, 8], [7, 8], [8, 8]]);
  });

  it('on retry skips lines already linked, and links without creating again', async () => {
    const first = fakeApi({ create: { 1: new ServerError('Offline', 0, {}) }, match: { 6: mismatch() } });
    const firstRun = await runBulkCreate(plan(), 'COSMETIC', first.api, () => true);
    expect(firstRun.failed.map(item => item.lineIndex)).toEqual([1, 6]);

    const statuses = Object.fromEntries([...firstRun.created, ...firstRun.linked].map(item => [item.lineIndex, { action: 'CREATE_NEW' as const, drug: { id: item.drugId } }]));
    const retryPlan = plan({ statuses });
    expect(retryPlan.groups.flatMap(group => group.lineIndexes)).toEqual([1, 6]);
    expect(retryPlan.groups.find(group => group.lineIndexes.includes(6))!.drugId).toBe('drug-5');

    const second = fakeApi();
    const secondRun = await runBulkCreate(retryPlan, 'COSMETIC', second.api, () => true);
    expect(second.calls).toEqual(['create:1:COSMETIC', 'match:6:drug-5']);
    expect(secondRun).toMatchObject({ failed: [], ready: 2, total: 2 });
  });

  it('turns an unknown thrown value into a plain message', async () => {
    const { api } = fakeApi({ create: { 0: 'The network went away.' } });
    const result = await runBulkCreate(plan({ lines: lines.slice(0, 1), rows: rows.slice(0, 1), matches: matches.slice(0, 1) }), 'COSMETIC', api, () => true);
    expect(result.failed).toEqual([{ lineIndex: 0, message: 'The network went away.' }]);
  });
});

describe('describeBulkResult', () => {
  const base = { created: [], linked: [], failed: [], skipped: [], stopped: false, total: 8, ready: 8 };
  it('says what happened and that stock has not changed', () => {
    expect(describeBulkResult(base)).toBe('8 products created. Stock has not changed.');
    expect(describeBulkResult({ ...base, total: 1, ready: 1 })).toBe('1 product created. Stock has not changed.');
    expect(describeBulkResult({ ...base, ready: 6, failed: [{ lineIndex: 1, message: 'a' }, { lineIndex: 2, message: 'b' }] }))
      .toBe('6 of 8 products created. 2 need you below. Stock has not changed.');
    expect(describeBulkResult({ ...base, failed: [{ lineIndex: 6, message: 'a' }] }))
      .toBe('8 of 8 products created. 1 needs you below. Stock has not changed.');
  });
  it('says nothing when the run stopped because the invoice changed', () => {
    expect(describeBulkResult({ ...base, stopped: true })).toBeNull();
  });
});
