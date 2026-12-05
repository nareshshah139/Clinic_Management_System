import { Prisma } from '@prisma/client';
import { canonicalPurchasePack, normalizedIdentity, purchaseNameKey } from './purchase-invoice-identity';

// Every character JavaScript counts as white space. [[:space:]] alone misses some of them in PostgreSQL, the no-break space among them.
const SPACE_RUN = '[[:space:]   -     　﻿]+';

/**
 * Narrows the catalogue to names that equal the invoice name once all spaces are ignored. Both sides are folded in PostgreSQL,
 * so no character is case-mapped by JavaScript. That is wider than purchaseNameKey, so compactNameCandidates does the actual
 * comparison on the rows this returns.
 */
export async function drugIdsNamedLike(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, branchId: string, productName: string): Promise<string[]> {
  if (!productName.trim()) return [];
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM drugs
    WHERE "branchId" = ${branchId}
      AND lower(regexp_replace(name, ${SPACE_RUN}, '', 'g')) = lower(regexp_replace(${productName}, ${SPACE_RUN}, '', 'g'))`);
  return rows.map((row) => row.id);
}

type SavedProduct = { name: string; packSizeLabel?: string | null; manufacturerName?: string | null };
type InvoiceLine = { productName: string; packSize: string; packUnitType?: string; manufacturer?: string | null };

/**
 * The saved products an invoice line can be by its compact name, from products already limited to the active, same-branch and
 * same-maker ones: the same name once spaces beside letters are ignored, with the same pack (canonicalPurchasePack, as always).
 * Among those, a product spelled like the invoice (leading and trailing spaces aside) is preferred, except that an invoice with
 * no maker whose candidates span several makers is left for review.
 */
export function compactNameCandidates<T extends SavedProduct>(drugs: T[], line: InvoiceLine): T[] {
  const wantedPack = canonicalPurchasePack(line.packSize, line.packUnitType);
  const compact = drugs.filter((drug) => canonicalPurchasePack(drug.packSizeLabel || '') === wantedPack
    && purchaseNameKey(drug.name) === purchaseNameKey(line.productName));
  if (!line.manufacturer?.trim() && new Set(compact.map((drug) => normalizedIdentity(drug.manufacturerName))).size > 1) return compact;
  const spelled = compact.filter((drug) => drug.name.trim().toLowerCase() === line.productName.trim().toLowerCase());
  return spelled.length ? spelled : compact;
}

/**
 * The compact-name match, for a line the original name match (a case-insensitive name equal to the invoice's, with the same pack)
 * found nothing for. The caller loads the narrowed rows with its own filters.
 */
export async function compactNameMatches<T extends SavedProduct>(
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>, branchId: string, line: InvoiceLine, load: (ids: string[]) => Promise<T[]>,
): Promise<T[]> {
  const ids = await drugIdsNamedLike(tx, branchId, line.productName);
  return ids.length ? compactNameCandidates(await load(ids), line) : [];
}

const shown = (value?: string | null) => value?.trim() || 'none recorded';

/**
 * What keeps a saved product with the invoice line's name from being the exact product for it, in words for staff: its pack
 * (compared as canonicalPurchasePack does) and, when the invoice names a maker, its maker (compared as the exact lookup does).
 */
export function sameNameDifferences(line: InvoiceLine, drug: SavedProduct): string[] {
  const differences: string[] = [];
  if (canonicalPurchasePack(drug.packSizeLabel || '') !== canonicalPurchasePack(line.packSize, line.packUnitType)) {
    differences.push(drug.packSizeLabel?.trim() ? `Pack: bill ${shown(line.packSize)}, saved ${drug.packSizeLabel.trim()}` : `Pack: saved product has none recorded, bill says ${shown(line.packSize)}`);
  }
  const maker = line.manufacturer?.trim();
  if (maker && maker.toLowerCase() !== (drug.manufacturerName || '').trim().toLowerCase()) differences.push(`Maker: bill ${maker}, saved ${shown(drug.manufacturerName)}`);
  return differences;
}
