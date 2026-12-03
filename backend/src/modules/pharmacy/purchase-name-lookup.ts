import { Prisma } from '@prisma/client';
import { normalizedProductName } from './purchase-invoice-identity';

export async function drugIdsNamedLike(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, branchId: string, productName: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT id FROM drugs
    WHERE "branchId" = ${branchId} AND lower(regexp_replace(name, '[[:space:]]+', '', 'g')) = lower(${normalizedProductName(productName)})`);
  return rows.map((row) => row.id);
}
