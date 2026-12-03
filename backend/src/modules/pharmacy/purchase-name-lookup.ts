import { Prisma } from '@prisma/client';
import { normalizedIdentity, purchaseNameKey } from './purchase-invoice-identity';

/**
 * Narrows the catalogue to names that equal the invoice name once all spaces are ignored. That is wider than
 * purchaseNameKey, so every caller must keep only the rows for which sameProductName is true.
 */
export async function drugIdsNamedLike(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, branchId: string, productName: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM drugs
    WHERE "branchId" = ${branchId} AND lower(regexp_replace(name, '[[:space:]]+', '', 'g')) = lower(${productName.toUpperCase().replace(/\s+/g, '')})`);
  return rows.map((row) => row.id);
}

export const sameProductName = (savedName: string, invoiceName: string) => purchaseNameKey(savedName) === purchaseNameKey(invoiceName);

/**
 * Among products that already pass every other exact check, one spelled like the invoice (ignoring case) wins over spacing variants.
 * When the invoice prints no manufacturer, spelling cannot choose between makers: every candidate stays, so the line is ambiguous.
 */
export function preferLiteralName<T extends { name: string; manufacturerName?: string | null }>(drugs: T[], invoiceName: string, invoiceManufacturer?: string | null): T[] {
  if (!invoiceManufacturer?.trim() && new Set(drugs.map((drug) => normalizedIdentity(drug.manufacturerName))).size > 1) return drugs;
  const literal = drugs.filter((drug) => drug.name.trim().toLowerCase() === invoiceName.trim().toLowerCase());
  return literal.length ? literal : drugs;
}
