import { PrismaClient } from '@prisma/client';
import { searchClinicInventory } from '../pharmacy/pharmacy-stock-identity';
import { RecentViewer } from '../../shared/search/recent-views';

/**
 * @cc [owner:nareshshah139,label:product] prescription-picker-inventory-identity
 * The prescription picker MUST return clinic inventory IDs and available quantities; the full
 * catalog is reserved for adding inventory products and MUST NOT fill prescription suggestions.
 */
export async function searchPrescriptionDrugs(
  prisma: Pick<PrismaClient, '$queryRaw' | 'drug' | 'inventoryItem' | 'recentProductView'>,
  rawQuery: string,
  limit: number,
  branchId: string,
  viewer?: RecentViewer,
) {
  return searchClinicInventory(prisma, rawQuery, branchId, limit, viewer);
}
