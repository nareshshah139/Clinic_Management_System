import { searchPrescriptionDrugs } from '../prescription-drug-search';
import { PrescriptionsController } from '../prescriptions.controller';

const drug = { id: 'drug', isActive: true, isDiscontinued: false, name: 'Tyrodin Cream', branchId: 'clinic', manufacturerName: 'Manufacturer', dosageForm: 'CREAM', packSizeLabel: '20g', composition1: 'Ingredient A', composition2: 'Ingredient B' };
const item = { id: 'inventory', name: 'Tyrodin Cream', branchId: 'clinic', currentStock: 12, heldStock: 2, status: 'ACTIVE', unit: 'TUBES', packSize: 20, packUnit: 'g', sellingPrice: 100, drugs: [drug] };
function database(rows: any[] = [item]) { return { inventoryItem: { findMany: jest.fn().mockResolvedValue(rows) }, drug: { findMany: jest.fn() }, $queryRaw: jest.fn().mockResolvedValue(rows) }; }

it('uses clinic inventory, carries its stable ID, and excludes held stock', async () => {
  const db = database();
  expect((await searchPrescriptionDrugs(db as any, 'Tyrodin', 30, 'clinic'))[0]).toMatchObject({ id: 'drug', inventoryItemId: 'inventory', totalStock: 10, genericName: 'Ingredient A + Ingredient B', form: 'CREAM', manufacturer: 'Manufacturer' });
  expect(db.$queryRaw.mock.calls[0].slice(1)).toEqual(['clinic']);
  expect(db.drug.findMany).not.toHaveBeenCalled();
});
it('ranks before limiting and keeps duplicate products separate for review', async () => {
  const db = database([{ ...item, id: 'fuzzy', name: 'Tyrobin Cream', drugs: [{ ...drug, id: 'fuzzy', name: 'Tyrobin Cream' }] }, item]);
  expect((await searchPrescriptionDrugs(db as any, 'tyrodin cream', 1, 'clinic')).map(r => r.inventoryItemId)).toEqual(['inventory']);
});
it('sums sibling batches once but does not combine packs or units', async () => {
  const db = database([item, { ...item, id: 'batch-2' }, { ...item, id: 'large', packSize: 40 }]);
  const rows = await searchPrescriptionDrugs(db as any, 'tyrodin', 30, 'clinic');
  expect(rows.map(r => r.totalStock).sort()).toEqual([10, 20]);
});
it('never falls back to the full catalog for a missing medicine', async () => {
  const db = database([]);
  expect(await searchPrescriptionDrugs(db as any, 'Tyrodin', 30, 'clinic')).toEqual([]);
  expect(db.drug.findMany).not.toHaveBeenCalled();
});
it('handles blank queries and rejects invalid scope/input', async () => {
  const db = database();
  expect(await searchPrescriptionDrugs(db as any, ' ', 30, 'clinic')).toEqual([]);
  await expect(searchPrescriptionDrugs(db as any, 'tyrodin', 30, '')).rejects.toThrow('Branch context');
  await expect(searchPrescriptionDrugs(db as any, 'x'.repeat(201), 30, 'clinic')).rejects.toThrow('200 characters');
  expect(db.$queryRaw).not.toHaveBeenCalled();
});
it('passes the authenticated branch and user to the prescription service', async () => {
  const service = { autocompleteDrugs: jest.fn().mockResolvedValue([]) };
  await new PrescriptionsController(service as any).autocompleteDrugs('tyrodin', { user: { id: 'doctor', branchId: 'clinic', role: 'DOCTOR' } }, 30);
  expect(service.autocompleteDrugs).toHaveBeenCalledWith('tyrodin', 30, 'clinic', 'doctor');
});
describe('recently picked medicines in the picker', () => {
  const viewer = { userId: 'doctor', branchId: 'clinic' };
  const tyrobin = { ...item, id: 'inv-tyrobin', name: 'Tyrobin Cream', drugs: [{ ...drug, id: 'drug-tyrobin', name: 'Tyrobin Cream' }] };
  const tyrodin = { ...item, id: 'inv-tyrodin', name: 'Tyrodin Cream', drugs: [{ ...drug, id: 'drug-tyrodin' }] };
  const withViews = (rows: any[], viewed: string[]) => ({
    ...database(rows),
    recentProductView: { findMany: jest.fn().mockResolvedValue(viewed.map((productId, i) => ({ productId, viewedAt: new Date(2026, 11, 9 - i) }))) },
  });
  const order = async (db: any, who?: typeof viewer) => (await searchPrescriptionDrugs(db, 'tyro', 30, 'clinic', who)).map((r: any) => r.inventoryItemId);

  it('lists the medicine the doctor picked before better-named matches', async () => {
    expect(await order(withViews([tyrobin, tyrodin], []), viewer)).toEqual(['inv-tyrobin', 'inv-tyrodin']);
    expect(await order(withViews([tyrobin, tyrodin], ['inv-tyrodin']), viewer)).toEqual(['inv-tyrodin', 'inv-tyrobin']);
  });
  it('counts a view recorded on the linked drug, as the pharmacy catalogue records it', async () => {
    expect(await order(withViews([tyrobin, tyrodin], ['drug-tyrodin']), viewer)).toEqual(['inv-tyrodin', 'inv-tyrobin']);
  });
  it('counts a view of any batch in a product group once', async () => {
    const sibling = { ...tyrodin, id: 'inv-tyrodin-2' };
    const rows = await searchPrescriptionDrugs(withViews([tyrobin, tyrodin, sibling], ['inv-tyrodin-2']) as any, 'tyro', 30, 'clinic', viewer);
    expect(rows.map((r: any) => r.inventoryItemId)).toEqual(['inv-tyrodin', 'inv-tyrobin']);
  });
  it('ranks recent picks before limiting and reads only this user and branch', async () => {
    const db = withViews([tyrobin, tyrodin], ['inv-tyrodin']);
    expect((await searchPrescriptionDrugs(db as any, 'tyro', 1, 'clinic', viewer)).map((r: any) => r.inventoryItemId)).toEqual(['inv-tyrodin']);
    expect(db.recentProductView.findMany.mock.calls[0][0].where).toEqual(viewer);
  });
  it('keeps an exact name first and ignores views without a user', async () => {
    const exact = await searchPrescriptionDrugs(withViews([tyrobin, tyrodin], ['inv-tyrobin']) as any, 'tyrodin cream', 30, 'clinic', viewer);
    expect(exact[0].inventoryItemId).toBe('inv-tyrodin');
    const db = withViews([tyrobin, tyrodin], ['inv-tyrodin']);
    expect(await order(db)).toEqual(['inv-tyrobin', 'inv-tyrodin']);
    expect(db.recentProductView.findMany).not.toHaveBeenCalled();
  });
});
describe('standard medicine names in the picker', () => {
  const flutas = {
    ...item, id: 'flutas', name: 'Tab. Flutas 150 mg', brandName: 'Flutas', form: 'TABLET', strength: '150 mg', isCombination: false, itemCode: '13 74',
    unit: 'STRIPS', packSize: 1, packUnit: 'tablet', drugs: [],
    metadata: JSON.stringify({ nameNormalization: { version: 1, aliases: ['13 74 | Flutas 150Mg(Pc)'], recordedName: '13 74 | Flutas 150Mg(Pc)' } }),
  };
  const acnosis = { ...flutas, id: 'acnosis', name: 'Tab. Acnosis', brandName: 'Acnosis', strength: null, itemCode: '199', metadata: null };
  it('shows the standard name whether the doctor types the new or the recorded name', async () => {
    for (const query of ['flutas 150', '13 74 | Flutas 150Mg(Pc)', 'Tab. Flutas'])
      expect((await searchPrescriptionDrugs(database([flutas, acnosis]) as any, query, 30, 'clinic')).map((r: any) => [r.name, r.knownNames, r.strengthMissing]))
        .toEqual([['Tab. Flutas 150 mg', ['13 74 | Flutas 150Mg(Pc)'], false]]);
  });
  it('flags a tablet whose strength is not known yet without hiding it', async () => {
    expect((await searchPrescriptionDrugs(database([flutas, acnosis]) as any, 'acnosis', 30, 'clinic')).map((r: any) => [r.name, r.strengthMissing]))
      .toEqual([['Tab. Acnosis', true]]);
  });
});
