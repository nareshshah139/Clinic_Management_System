import { ValidationPipe } from '@nestjs/common';
import { QueryDrugDto } from '../dto/drug.dto';
import { DrugService } from '../drug.service';

const day = 24 * 60 * 60 * 1000;
const drug = (id: string, name: string, updatedDaysAgo: number, extra: object = {}) => ({
  id,
  name,
  branchId: 'clinic',
  isActive: true,
  isDiscontinued: false,
  updatedAt: new Date(Date.UTC(2026, 11, 1) - updatedDaysAgo * day),
  inventoryItems: [],
  ...extra,
});
const store = [
  drug('d1', 'Aciclovir', 1),
  drug('d2', 'Benzoyl', 2),
  drug('d3', 'Clobetasol', 30),
  drug('d4', 'Dapsone', 3),
  drug('d5', 'Etoricoxib', 40),
  drug('d6', 'Fusidic', 4),
  drug('off', 'Gone', 0, { isActive: false }),
];

const matches = (row: any, where: any): boolean =>
  (where.AND ?? []).every((part: any) => matches(row, part)) &&
  Object.entries(where).every(([key, value]: [string, any]) => {
    if (key === 'AND') return true;
    if (key === 'OR') return value.some((part: any) => matches(row, part));
    if (value?.contains !== undefined) return String(row[key] ?? '').toLowerCase().includes(value.contains.toLowerCase());
    if (value?.equals !== undefined) return String(row[key]).toLowerCase() === value.equals.toLowerCase();
    if (key === 'id') return (!value.in || value.in.includes(row.id)) && (!value.notIn || !value.notIn.includes(row.id));
    return row[key] === value;
  });

function database(viewed: string[], rowsInStore = store) {
  const recentRows = viewed.map((productId, i) => ({ productId, viewedAt: new Date(Date.UTC(2026, 11, 9) - i * 1000) }));
  return {
    drug: {
      findMany: jest.fn(async ({ where, skip = 0, take, orderBy, select }: any) => {
        let rows = rowsInStore.filter((row) => matches(row, where));
        if (orderBy) rows = [...rows].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime() || a.name.localeCompare(b.name));
        rows = rows.slice(skip, take === undefined ? undefined : skip + take);
        return select ? rows.map((row: any) => Object.fromEntries(Object.keys(select).map((key) => [key, row[key]]))) : rows;
      }),
      count: jest.fn(async ({ where }: any) => rowsInStore.filter((row) => matches(row, where)).length),
    },
    inventoryItem: { findMany: jest.fn().mockResolvedValue([]) },
    recentProductView: { findMany: jest.fn().mockResolvedValue(recentRows) },
  };
}

describe('drug list sorted by recent', () => {
  const page = async (db: any, pageNumber: number, limit: number, userId: string | null = 'pharmacist') =>
    new DrugService(db).findAll({ sortBy: 'recent', page: pageNumber, limit } as any, 'clinic', userId ?? undefined);
  const ids = (result: any) => result.data.map((row: any) => row.id);

  it('lists my recently picked drugs first, latest view first, then the rest by latest change', async () => {
    const result = await page(database(['d5', 'd3']), 1, 10);
    expect(ids(result)).toEqual(['d5', 'd3', 'd1', 'd2', 'd4', 'd6']);
    expect(result.pagination).toEqual({ page: 1, limit: 10, total: 6, pages: 1 });
  });
  it('pages across the point where my picks end and the rest begin', async () => {
    const db = database(['d5', 'd3']);
    expect(ids(await page(db, 1, 3))).toEqual(['d5', 'd3', 'd1']);
    expect(ids(await page(db, 2, 3))).toEqual(['d2', 'd4', 'd6']);
    expect(ids(await page(db, 3, 3))).toEqual([]);
  });
  it('pages one drug at a time without repeating or skipping any', async () => {
    const db = database(['d5', 'd3']);
    const seen: string[] = [];
    for (let n = 1; n <= 6; n++) seen.push(...ids(await page(db, n, 1)));
    expect(seen).toEqual(['d5', 'd3', 'd1', 'd2', 'd4', 'd6']);
    expect((await page(db, 2, 1)).pagination).toMatchObject({ total: 6, pages: 6 });
  });
  it('pages when my picks fill whole pages', async () => {
    const db = database(['d6', 'd4', 'd2', 'd1']);
    expect(ids(await page(db, 1, 2))).toEqual(['d6', 'd4']);
    expect(ids(await page(db, 2, 2))).toEqual(['d2', 'd1']);
    expect(ids(await page(db, 3, 2))).toEqual(['d3', 'd5']);
  });
  it('leaves out picks that are inactive or are not drugs', async () => {
    const result = await page(database(['off', 'inventory-batch', 'd2']), 1, 10);
    expect(ids(result)).toEqual(['d2', 'd1', 'd4', 'd6', 'd3', 'd5']);
    expect(result.pagination.total).toBe(6);
  });
  it('keeps a drug named exactly as the search on top of newer partial matches and my picks', async () => {
    const dolo = [
      drug('exact', 'Dolo 650', 90),
      drug('plus', 'Dolo 650 Plus', 1),
      drug('kids', 'Dolo 650 Kids', 2),
    ];
    const result = await new DrugService(database(['kids'], dolo) as any).findAll(
      { sortBy: 'recent', search: 'dolo 650', page: 1, limit: 2 } as any,
      'clinic',
      'pharmacist',
    );
    expect(ids(result)).toEqual(['exact', 'kids']);
    expect(result.pagination.total).toBe(3);
  });
  it('pins only the literal name when the search ends in a percent sign', async () => {
    const gels = [drug('gel', 'Adapalene Gel 0.1%', 60), drug('gel30', 'Adapalene Gel 0.1% 30 g', 1)];
    const result = await new DrugService(database([], gels) as any).findAll(
      { sortBy: 'recent', search: 'adapalene gel 0.1%', page: 1, limit: 2 } as any,
      'clinic',
      'pharmacist',
    );
    expect(ids(result)).toEqual(['gel', 'gel30']);
  });
  it('orders by latest change when nobody is signed in', async () => {
    const db = database(['d5']);
    expect(ids(await page(db, 1, 10, null))).toEqual(['d1', 'd2', 'd4', 'd6', 'd3', 'd5']);
    expect(db.recentProductView.findMany).not.toHaveBeenCalled();
  });
});

describe('sortBy validation', () => {
  const pipe = new ValidationPipe({ transform: true, whitelist: true });
  const query = (sortBy: string) => pipe.transform({ sortBy }, { type: 'query', metatype: QueryDrugDto });
  it('accepts recent and still rejects unknown fields', async () => {
    await expect(query('recent')).resolves.toMatchObject({ sortBy: 'recent' });
    await expect(query('name')).resolves.toMatchObject({ sortBy: 'name' });
    await expect(query('password')).rejects.toThrow();
  });
});

describe('drugs I create or edit count as recently viewed', () => {
  const product = { name: 'New cream', type: 'cosmetic', price: 10, manufacturerName: 'Maker', packSizeLabel: '1', category: 'Skin' };
  const existing = { id: 'drug-1', name: 'Old', type: 'cosmetic', category: 'Skin', isActive: true, price: 10 };
  const fake = (upsert = jest.fn().mockResolvedValue({})) => ({
    drug: {
      findFirst: jest.fn().mockImplementation(async ({ where }: any) => (where.id === 'drug-1' ? existing : null)),
      create: jest.fn().mockImplementation(async ({ data }: any) => ({ id: 'drug-new', ...data })),
      update: jest.fn().mockImplementation(async ({ where, data }: any) => ({ ...existing, ...data, id: where.id })),
      count: jest.fn().mockResolvedValue(1),
    },
    inventoryItem: { count: jest.fn().mockResolvedValue(0) },
    recentProductView: { upsert },
  });
  const recorded = (db: any) => db.recentProductView.upsert.mock.calls.map(([call]: any) => call.where.userId_branchId_productId);

  it('records a created drug for the user who created it', async () => {
    const db = fake();
    await new DrugService(db as any).create(product as any, 'clinic', 'pharmacist');
    expect(recorded(db)).toEqual([{ userId: 'pharmacist', branchId: 'clinic', productId: 'drug-new' }]);
  });
  it('records an edited drug for the user who edited it', async () => {
    const db = fake();
    await new DrugService(db as any).update('drug-1', { name: 'Renamed' } as any, 'clinic', 'ADMIN', 'admin');
    expect(recorded(db)).toEqual([{ userId: 'admin', branchId: 'clinic', productId: 'drug-1' }]);
  });
  it('records nothing when no user is known', async () => {
    const db = fake();
    await new DrugService(db as any).create(product as any, 'clinic');
    expect(db.recentProductView.upsert).not.toHaveBeenCalled();
  });
  it('still saves the drug when the view cannot be recorded', async () => {
    const db = fake(jest.fn().mockRejectedValue(new Error('database busy')));
    await expect(new DrugService(db as any).create(product as any, 'clinic', 'pharmacist')).resolves.toMatchObject({ id: 'drug-new' });
    await expect(new DrugService(db as any).update('drug-1', { name: 'Renamed' } as any, 'clinic', 'ADMIN', 'admin')).resolves.toMatchObject({ name: 'Renamed' });
  });
  it('does not record a drug that failed to save', async () => {
    const db = fake();
    db.drug.findFirst.mockResolvedValue({ barcode: 'x', sku: null });
    await expect(new DrugService(db as any).create({ ...product, barcode: 'x' } as any, 'clinic', 'pharmacist')).rejects.toThrow('barcode');
    expect(db.recentProductView.upsert).not.toHaveBeenCalled();
  });
});
