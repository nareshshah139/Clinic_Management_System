import { PharmacyPrescriptionQueueController } from '../pharmacy-prescription-queue.controller';
import { PharmacyPrescriptionQueueService } from '../pharmacy-prescription-queue.service';

const batch = (id: string, name: string, drugId: string) => ({
  id, name, branchId: 'clinic', currentStock: 5, heldStock: 0, status: 'ACTIVE', unit: 'TUBES', packSize: 1, packUnit: 'tube',
  drugs: [{ id: drugId, name, branchId: 'clinic', isActive: true, isDiscontinued: false }],
});
const rows = [batch('inv-a', 'Tyrobin Cream', 'drug-a'), batch('inv-b', 'Tyrodin Cream', 'drug-b')];

function controller(viewed: string[]) {
  const db = {
    $queryRaw: jest.fn().mockResolvedValue(rows),
    inventoryItem: { findMany: jest.fn().mockResolvedValue(rows) },
    recentProductView: { findMany: jest.fn().mockResolvedValue(viewed.map((productId) => ({ productId, viewedAt: new Date() }))) },
  };
  return { db, controller: new PharmacyPrescriptionQueueController(new PharmacyPrescriptionQueueService(db as any, {} as any)) };
}
const names = async (c: PharmacyPrescriptionQueueController, id = 'pharmacist') =>
  (await c.suggestions('tyro', { user: { id, branchId: 'clinic' } })).map((row: any) => row.name);

describe('pharmacy inventory suggestions', () => {
  it('list what the pharmacist recently picked first', async () => {
    expect(await names(controller([]).controller)).toEqual(['Tyrobin Cream', 'Tyrodin Cream']);
    expect(await names(controller(['drug-b']).controller)).toEqual(['Tyrodin Cream', 'Tyrobin Cream']);
  });
  it('read only the signed-in pharmacist and branch', async () => {
    const { db, controller: c } = controller(['inv-b']);
    await names(c, 'pharmacist-2');
    expect(db.recentProductView.findMany.mock.calls[0][0].where).toEqual({ userId: 'pharmacist-2', branchId: 'clinic' });
  });
});
