import { NotFoundException } from '@nestjs/common';
import { matchProductSearch } from './product-search';
import { rankRecentFirst, recordRecentView, RECENTLY_UPDATED_MS } from './recent-views';

const now = Date.parse('2026-12-09T10:00:00Z');
const daysAgo = (n: number) => new Date(now - n * 24 * 60 * 60 * 1000);
const hit = (name: string, query: string, extra: { ids?: string[]; updatedAt?: Date } = {}) => ({
  row: name,
  name,
  match: matchProductSearch(query, { names: [name], codes: [name === 'Scanned' ? '890123' : null] })!,
  ids: extra.ids ?? [name],
  updatedAt: extra.updatedAt ?? daysAgo(60),
});

describe('rankRecentFirst', () => {
  it('lists exact matches, then my recent picks latest first, then recently changed, then the rest', () => {
    const hits = [
      hit('Adapalene Gel 0.1%', 'adapalene'),
      hit('Adapalene', 'adapalene'),
      hit('Adapalene Cream', 'adapalene', { updatedAt: daysAgo(2) }),
      hit('Adapalene Clindamycin Gel', 'adapalene'),
      hit('Adapalene Benzoyl Gel', 'adapalene'),
    ];
    const views = new Map([
      ['Adapalene Clindamycin Gel', daysAgo(5)],
      ['Adapalene Benzoyl Gel', daysAgo(1)],
    ]);
    expect(rankRecentFirst(hits, views, now)).toEqual([
      'Adapalene',
      'Adapalene Benzoyl Gel',
      'Adapalene Clindamycin Gel',
      'Adapalene Cream',
      'Adapalene Gel 0.1%',
    ]);
  });

  it('keeps a scanned code on top of every recent pick', () => {
    const ranked = rankRecentFirst(
      [hit('Recent', '890'), hit('Scanned', '890123')].map((h, i) =>
        i === 0 ? { ...h, match: { ...h.match, score: 7000, kind: 'phrase' as const } } : h,
      ),
      new Map([['Recent', daysAgo(0)]]),
      now,
    );
    expect(ranked[0]).toBe('Scanned');
  });

  it('counts a view of any batch or linked drug of a grouped stock row', () => {
    const ranked = rankRecentFirst(
      [hit('Azithral 500', 'az'), hit('Azee 500', 'az', { ids: ['batch-1', 'batch-2', 'drug-9'] })],
      new Map([['drug-9', daysAgo(3)]]),
      now,
    );
    expect(ranked).toEqual(['Azee 500', 'Azithral 500']);
  });

  it('does not treat a query equal to an ingredient as an exact product name', () => {
    const differin = {
      row: 'Differin Cream',
      name: 'Differin Cream',
      match: matchProductSearch('adapalene', { names: ['Differin Cream'], ingredients: ['Adapalene'] })!,
      ids: ['Differin Cream'],
      updatedAt: daysAgo(60),
    };
    expect(differin.match.kind).toBe('exact');
    expect(rankRecentFirst([differin, hit('Adapalene Gel', 'adapalene')], new Map(), now)).toEqual([
      'Adapalene Gel',
      'Differin Cream',
    ]);
  });

  it('puts the picked pack above a sibling pack that shares its drug', () => {
    const pickedAt = daysAgo(1);
    const ranked = rankRecentFirst(
      [
        { ...hit('Adapalene Gel 15 g', 'adap', { ids: ['pack-15'] }), sharedIds: ['drug-a'] },
        { ...hit('Adapalene Gel 30 g', 'adap', { ids: ['pack-30'] }), sharedIds: ['drug-a'] },
      ],
      new Map([
        ['pack-30', pickedAt],
        ['drug-a', pickedAt],
      ]),
      now,
    );
    expect(ranked).toEqual(['Adapalene Gel 30 g', 'Adapalene Gel 15 g']);
  });

  it('treats a change older than seven days as not recent', () => {
    const stale = new Date(now - RECENTLY_UPDATED_MS - 1);
    expect(
      rankRecentFirst([hit('Bbb Zinc', 'zinc', { updatedAt: stale }), hit('Zinc Oxide', 'zinc')], new Map(), now),
    ).toEqual(['Zinc Oxide', 'Bbb Zinc']);
  });
});

describe('recordRecentView', () => {
  const prisma = (drugs: number, items: number) => ({
    drug: { count: jest.fn().mockResolvedValue(drugs) },
    inventoryItem: { findFirst: jest.fn().mockResolvedValue(items ? { drugs: [] } : null) },
    recentProductView: { upsert: jest.fn().mockResolvedValue({}) },
  });

  it('records a product of the viewer branch, once per user and product', async () => {
    const db = prisma(0, 1);
    const at = daysAgo(0);
    await recordRecentView(db as any, { userId: 'u1', branchId: 'b1' }, ' item-1 ', at);
    expect(db.inventoryItem.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'item-1', branchId: 'b1' } }));
    expect(db.recentProductView.upsert).toHaveBeenCalledWith({
      where: { userId_branchId_productId: { userId: 'u1', branchId: 'b1', productId: 'item-1' } },
      create: { userId: 'u1', branchId: 'b1', productId: 'item-1', viewedAt: at },
      update: { viewedAt: at },
    });
  });

  it('refuses a product from another branch or one that does not exist', async () => {
    const db = prisma(0, 0);
    await expect(recordRecentView(db as any, { userId: 'u1', branchId: 'b1' }, 'other')).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(db.recentProductView.upsert).not.toHaveBeenCalled();
  });
});
