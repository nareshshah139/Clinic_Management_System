import { NotFoundException, ValidationPipe } from '@nestjs/common';
import { RecordDrugViewDto } from '../dto/prescription.dto';
import { PrescriptionsController } from '../prescriptions.controller';
import { PrescriptionsService } from '../prescriptions.service';

const req = { user: { id: 'doctor', branchId: 'clinic', role: 'DOCTOR' } };
function endpoint(known: { drugs?: string[]; items?: string[] } = {}) {
  const db = {
    drug: { count: jest.fn(async ({ where }: any) => (where.branchId === 'clinic' && known.drugs?.includes(where.id) ? 1 : 0)) },
    inventoryItem: { count: jest.fn(async ({ where }: any) => (where.branchId === 'clinic' && known.items?.includes(where.id) ? 1 : 0)) },
    recentProductView: { upsert: jest.fn().mockResolvedValue({}) },
  };
  return { db, controller: new PrescriptionsController(new PrescriptionsService(db as any, {} as any)) };
}
const saved = (db: any) => db.recentProductView.upsert.mock.calls.map(([call]: any) => call.create);

describe('POST /prescriptions/drugs/recent-views', () => {
  it('records a drug of the signed-in user and branch', async () => {
    const { db, controller } = endpoint({ drugs: ['drug-1'] });
    await expect(controller.recordDrugView({ id: 'drug-1' }, req)).resolves.toEqual({ recorded: true });
    expect(saved(db)).toEqual([expect.objectContaining({ userId: 'doctor', branchId: 'clinic', productId: 'drug-1' })]);
  });
  it('records an inventory item, as the prescription picker returns', async () => {
    const { db, controller } = endpoint({ items: ['item-1'] });
    await controller.recordDrugView({ id: 'item-1' }, req);
    expect(saved(db)).toEqual([expect.objectContaining({ productId: 'item-1' })]);
  });
  it('refuses a product that is not in the branch', async () => {
    const { db, controller } = endpoint({ drugs: ['drug-1'] });
    await expect(controller.recordDrugView({ id: 'drug-1' }, { user: { ...req.user, branchId: 'other' } })).rejects.toBeInstanceOf(NotFoundException);
    await expect(controller.recordDrugView({ id: 'nothing' }, req)).rejects.toBeInstanceOf(NotFoundException);
    expect(db.recentProductView.upsert).not.toHaveBeenCalled();
  });
  it('requires a short, non-empty id in the body', async () => {
    const pipe = new ValidationPipe({ transform: true, whitelist: true });
    const body = (value: unknown) => pipe.transform(value, { type: 'body', metatype: RecordDrugViewDto });
    await expect(body({ id: 'drug-1' })).resolves.toMatchObject({ id: 'drug-1' });
    for (const bad of [{}, { id: '' }, { id: 7 }, { id: 'x'.repeat(101) }]) await expect(body(bad)).rejects.toThrow();
  });
});
