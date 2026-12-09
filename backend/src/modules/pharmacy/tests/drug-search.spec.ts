import { DrugService } from '../drug.service';
import { loadReviewedProductAliases } from '../../../shared/search/drug-search';

describe('Drug Search shared ranking', () => {
  const products = [
    {
      id: 'fuzzy',
      name: 'Tyrobin Cream',
      packSizeLabel: '20g',
      manufacturerName: '',
      strength: null,
    },
    {
      id: 'exact',
      name: 'Tyrodin Cream',
      packSizeLabel: '20g',
      manufacturerName: '',
      strength: null,
    },
  ];
  const database = () => ({
    $queryRaw: jest.fn().mockResolvedValue(products.map((p) => ({ id: p.id }))),
    drug: { findMany: jest.fn().mockResolvedValue(products) },
    inventoryItem: { findMany: jest.fn().mockResolvedValue([]) },
  });
  it('uses indexed candidate retrieval and ranks before limiting without writes', async () => {
    const db = database(),
      service = new DrugService(db as any);
    const results = await service.autocomplete(
      { q: 'tyrodin cream', limit: 1 },
      'clinic',
    );
    expect(results.map((r) => r.id)).toEqual(['exact']);
    expect(db.drug.findMany.mock.calls[0][0]).toMatchObject({
      where: { branchId: 'clinic', isActive: true, isDiscontinued: false },
    });
    expect(db.drug.findMany.mock.calls[0][0]).not.toHaveProperty('take');
    const sql = db.$queryRaw.mock.calls[0][0];
    expect(sql.values).toContain('clinic');
    expect(sql.sql).toContain('<->>');
  });
  it('uses only reviewed, unambiguous, same-branch aliases', async () => {
    const db = database();
    db.inventoryItem.findMany.mockResolvedValue([
      {
        name: 'Canonical',
        metadata: JSON.stringify({
          nameNormalization: { version: 1, aliases: ['Old name'] },
        }),
        drugs: [{ id: 'one', branchId: 'clinic' }],
      },
      {
        name: 'Ambiguous',
        metadata: JSON.stringify({ nameNormalization: { version: 1 } }),
        drugs: [
          { id: 'two', branchId: 'clinic' },
          { id: 'three', branchId: 'clinic' },
        ],
      },
      {
        name: 'Foreign',
        metadata: JSON.stringify({ nameNormalization: { version: 1 } }),
        drugs: [{ id: 'foreign', branchId: 'other' }],
      },
      {
        name: 'Unreviewed',
        metadata: '{}',
        drugs: [{ id: 'four', branchId: 'clinic' }],
      },
    ] as any);
    expect([
      ...(await loadReviewedProductAliases(db as any, 'clinic')),
    ]).toEqual([['one', ['Canonical', 'Old name']]]);
  });
  describe('recently picked and changed drugs', () => {
    const viewer = { userId: 'pharmacist', branchId: 'clinic' };
    const day = 24 * 60 * 60 * 1000;
    const drug = (id: string, name: string, updatedDaysAgo = 90) => ({
      id,
      name,
      packSizeLabel: '15g',
      manufacturerName: '',
      strength: null,
      updatedAt: new Date(Date.now() - updatedDaysAgo * day),
    });
    const catalogue = [
      drug('plain', 'Adapalene'),
      drug('gel', 'Adapalene Gel'),
      drug('combo', 'Differin Adapalene Gel'),
      drug('new', 'Adapalene Cream', 1),
    ];
    const search = (query: Record<string, unknown>, viewed: string[] = [], who?: typeof viewer) => {
      const db = {
        $queryRaw: jest.fn().mockResolvedValue(catalogue.map(({ id }) => ({ id }))),
        drug: { findMany: jest.fn().mockResolvedValue(catalogue) },
        inventoryItem: { findMany: jest.fn().mockResolvedValue([]) },
        recentProductView: {
          findMany: jest.fn().mockResolvedValue(viewed.map((productId, i) => ({ productId, viewedAt: new Date(Date.now() - i * 1000) }))),
        },
      };
      return new DrugService(db as any).autocomplete(query, 'clinic', who?.userId).then((rows) => rows.map((row) => row.id));
    };

    it('puts a drug I picked above better matches, but keeps the exact name on top', async () => {
      expect(await search({ q: 'adapalene' })).toEqual(['plain', 'new', 'gel', 'combo']);
      expect(await search({ q: 'adapalene' }, ['combo'], viewer)).toEqual(['plain', 'combo', 'new', 'gel']);
    });
    it('lists my latest pick first and ranks before limiting', async () => {
      expect(await search({ q: 'adapalene' }, ['gel', 'combo'], viewer)).toEqual(['plain', 'gel', 'combo', 'new']);
      expect(await search({ q: 'adapalene', limit: 2 }, ['combo'], viewer)).toEqual(['plain', 'combo']);
    });
    it('puts a drug I picked above one changed this week', async () => {
      expect(await search({ q: 'adapalene' }, ['gel'], viewer)).toEqual(['plain', 'gel', 'new', 'combo']);
    });
    it('does not let a view add a drug the query did not match', async () => {
      expect(await search({ q: 'differin' }, ['plain', 'gel'], viewer)).toEqual(['combo']);
    });
    it('starts an empty search with my picks in view order, then the alphabetical list, without repeats', async () => {
      const store = [...catalogue].sort((a, b) => a.name.localeCompare(b.name));
      const db = {
        drug: {
          findMany: jest.fn(async ({ where, orderBy, take }: any) => {
            const rows = store.filter((d) => !where.id?.in || where.id.in.includes(d.id)).filter((d) => !where.id?.notIn?.includes(d.id));
            return orderBy ? rows.slice(0, take) : rows;
          }),
        },
        inventoryItem: { findMany: jest.fn().mockResolvedValue([]) },
        recentProductView: { findMany: jest.fn().mockResolvedValue([{ productId: 'combo' }, { productId: 'gone' }, { productId: 'gel' }]) },
      };
      const ids = async (limit: number) =>
        (await new DrugService(db as any).autocomplete({ q: '', limit }, 'clinic', viewer.userId)).map((d) => d.id);
      expect(await ids(10)).toEqual(['combo', 'gel', 'plain', 'new']);
      expect(await ids(3)).toEqual(['combo', 'gel', 'plain']);
      expect(await ids(1)).toEqual(['combo']);
    });
  });
});
