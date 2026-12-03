import { Prisma } from '@prisma/client';
import { canonicalPurchasePack, normalizedIdentity, purchaseNameKey, purchasePackMeasure } from './purchase-invoice-identity';

/**
 * Narrows the catalogue to names that equal the invoice name once all spaces are ignored. That is wider than
 * purchaseNameKey, so purchaseLineCandidates does the actual comparison on the rows this returns.
 */
export async function drugIdsNamedLike(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, branchId: string, productName: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM drugs
    WHERE "branchId" = ${branchId} AND lower(regexp_replace(name, '[[:space:]]+', '', 'g')) = lower(${productName.toUpperCase().replace(/\s+/g, '')})`);
  return rows.map((row) => row.id);
}

type SavedProduct = { name: string; packSizeLabel?: string | null; manufacturerName?: string | null };
type InvoiceLine = { productName: string; packSize: string; packUnitType?: string; manufacturer?: string | null };

/**
 * The saved products an invoice line can be, from products already limited to the active, same-branch and same-maker ones.
 * What the earlier rule matched is matched exactly as before and wins whenever it finds anything: the same name ignoring
 * case, with the same canonical pack. Only when it finds nothing do the looser rules apply: the same name once spacing is
 * ignored, and the same single weight or volume. Among those, a product spelled like the invoice (leading and trailing
 * spaces aside) is preferred, except that an invoice with no maker whose looser candidates span several makers is left
 * for review.
 */
export function purchaseLineCandidates<T extends SavedProduct>(drugs: T[], line: InvoiceLine): T[] {
  const wantedPack = canonicalPurchasePack(line.packSize, line.packUnitType);
  const spelledLikeInvoice = (drug: T) => drug.name.toLowerCase() === line.productName.trim().toLowerCase();
  const samePack = (drug: T) => canonicalPurchasePack(drug.packSizeLabel || '') === wantedPack;
  const unchanged = drugs.filter((drug) => spelledLikeInvoice(drug) && samePack(drug));
  if (unchanged.length) return unchanged;

  const wantedMeasure = purchasePackMeasure(line.packSize, line.packUnitType);
  const sameMeasure = (drug: T) => !!wantedMeasure && purchasePackMeasure(drug.packSizeLabel || '') === wantedMeasure;
  const looser = drugs.filter((drug) => purchaseNameKey(drug.name) === purchaseNameKey(line.productName) && (samePack(drug) || sameMeasure(drug)));
  if (!line.manufacturer?.trim() && new Set(looser.map((drug) => normalizedIdentity(drug.manufacturerName))).size > 1) return looser;
  const spelled = looser.filter((drug) => drug.name.trim().toLowerCase() === line.productName.trim().toLowerCase());
  return spelled.length ? spelled : looser;
}
