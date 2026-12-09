import { NotFoundException } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { isIdentityMatch, ProductSearchMatch } from './product-search';

type RecentViewDatabase = Pick<PrismaClient, 'recentProductView' | 'drug' | 'inventoryItem'>;

export const RECENT_VIEW_LIMIT = 50;
export const RECENTLY_UPDATED_MS = 7 * 24 * 60 * 60 * 1000;

/** Product id (Drug or InventoryItem) → when this user last picked, opened or edited it. */
export type RecentViews = Map<string, Date>;
export type RecentViewer = { userId: string; branchId: string };

export const recentViewer = (userId: string | undefined, branchId: string): RecentViewer | undefined =>
  userId ? { userId, branchId } : undefined;

export async function loadRecentViews(
  prisma: Pick<PrismaClient, 'recentProductView'>,
  viewer: RecentViewer | undefined,
): Promise<RecentViews> {
  if (!viewer?.userId) return new Map();
  const rows = await prisma.recentProductView.findMany({
    where: { userId: viewer.userId, branchId: viewer.branchId },
    orderBy: { viewedAt: 'desc' },
    take: RECENT_VIEW_LIMIT,
    select: { productId: true, viewedAt: true },
  });
  return new Map(rows.map((row) => [row.productId, row.viewedAt]));
}

/**
* @cc [owner:nareshshah139,label:product] recent-product-views-branch-scoped
 * A recent view MUST name a Drug or InventoryItem of the viewer's branch, and recording one again
 * MUST only move its time forward. A stock item with exactly one linked drug of the branch also
 * records that drug, so catalogue searches see the pick. Views MUST only reorder that user's own searches.
 */
export async function recordRecentView(
  prisma: RecentViewDatabase,
  viewer: RecentViewer,
  productId: string,
  viewedAt = new Date(),
): Promise<void> {
  const id = String(productId ?? '').trim();
  const isDrug = !!id && (await prisma.drug.count({ where: { id, branchId: viewer.branchId } })) > 0;
  const item =
    id && !isDrug
      ? await prisma.inventoryItem.findFirst({
          where: { id, branchId: viewer.branchId },
          select: { drugs: { select: { id: true, branchId: true } } },
        })
      : null;
  if (!isDrug && !item) throw new NotFoundException('Product not found in this branch');
  const linked = item?.drugs.length === 1 && item.drugs[0].branchId === viewer.branchId ? [item.drugs[0].id] : [];
  await Promise.all(
    [id, ...linked].map((productId) =>
      prisma.recentProductView.upsert({
        where: { userId_branchId_productId: { userId: viewer.userId, branchId: viewer.branchId, productId } },
        create: { userId: viewer.userId, branchId: viewer.branchId, productId, viewedAt },
        update: { viewedAt },
      }),
    ),
  );
}

export type RankedHit<T> = {
  row: T;
  name: string;
  match: ProductSearchMatch;
  /** The ids a recent view of this very product names: its own and its batches'. */
  ids: string[];
  /** Ids shared with other hits, such as a linked drug: they lift the hit but lose a tie to its own ids. */
  sharedIds?: string[];
  updatedAt?: Date | null;
};

const Tier = { Identity: 0, Viewed: 1, Updated: 2, Rest: 3 } as const;

/**
 * @cc [owner:nareshshah139,label:product] search-recent-first
 * Drug search MUST list, in order: exact code/name/alias matches; then products the user recently
 * picked, opened or edited, latest first; then products changed in the last seven days; then the
 * rest. Within the last two groups the best match comes first. Recency MUST only reorder matches,
 * never add a product the query did not match.
 */
export function rankRecentFirst<T>(
  hits: RankedHit<T>[],
  views: RecentViews,
  now = Date.now(),
): T[] {
  const keyed = hits.map((hit) => {
    const latest = (ids: string[] = []) => Math.max(0, ...ids.map((id) => views.get(id)?.getTime() ?? 0));
    const ownViewAt = latest(hit.ids);
    const viewedAt = Math.max(ownViewAt, latest(hit.sharedIds));
    const updatedAt = hit.updatedAt?.getTime() ?? 0;
    const tier =
      isIdentityMatch(hit.match)
        ? Tier.Identity
        : viewedAt
          ? Tier.Viewed
          : now - updatedAt <= RECENTLY_UPDATED_MS
            ? Tier.Updated
            : Tier.Rest;
    return { hit, tier, viewedAt, ownViewAt };
  });
  return keyed
    .sort(
      (a, b) =>
        a.tier - b.tier ||
        (a.tier === Tier.Viewed ? b.viewedAt - a.viewedAt || b.ownViewAt - a.ownViewAt : 0) ||
        b.hit.match.score - a.hit.match.score ||
        b.viewedAt - a.viewedAt ||
        a.hit.name.localeCompare(b.hit.name),
    )
    .map(({ hit }) => hit.row);
}
