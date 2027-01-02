import { permissionGrants } from '../../../shared/access/permission-grants';
import { InventoryReplenishmentService } from '../inventory-replenishment.service';
import { InventoryWorkflowService } from '../inventory-workflow.service';

// #403: a stock unit is a strip or one single unit, whatever its container is called.
const actor = { id: 'operator', branchId: 'branch', role: 'OWNER' };
const batch = (id: string, unit: string) => ({ id, unit, name: 'Synthetic Lotion', batchNumber: id, expiryDate: null, costPrice: 10, sellingPrice: 20, mrp: 20, gstRate: 0 });

describe('one single unit across inventory documents', () => {
  const draft = async (lineUnit: string) => {
    const tx: any = {
      inventoryItem: { findMany: async () => [batch('b1', 'PACKS')] },
      stockTransaction: { findMany: async () => [] },
    };
    const service = new InventoryWorkflowService(tx);
    const payload = await service.normalizePayload(tx, actor as any, 'COUNTER_SALE' as any,
      { lines: [{ id: 'line-1', inventoryId: 'b1', unit: lineUnit, quantity: 1 }] });
    return payload.lines[0].unit;
  };

  it.each(['PACKS', 'BOTTLES', 'Bottle', 'Tube', 'Piece'])('accepts a %s line against a batch saved as Pack and keeps the batch unit', async (unit) => {
    await expect(draft(unit)).resolves.toBe('PACKS');
  });

  it.each(['STRIPS', 'Strip'])('refuses a %s line against a batch saved as Pack', async (unit) => {
    await expect(draft(unit)).rejects.toThrow('quantity must use the batch stock unit PACKS');
  });

  const receive = async (ordered: string, received: string) => {
    const line = (id: string, unit: string) => ({ id, sourceLineId: 'po-line', inventoryId: id, name: 'Synthetic Lotion', unit, quantity: 5 });
    const tx: any = {
      inventoryWorkflowDocument: {
        findFirst: async () => ({ id: 'po', version: 1, status: 'APPROVED', supplierId: 's1', payload: { lines: [line('po-line', ordered)] } }),
        findMany: async () => [{ supplierId: 's1', payload: { lines: [line('receipt-line', received)] } }],
        update: async ({ data }: any) => ({ id: 'po', ...data, version: 2 }),
      },
      inventoryWorkflowEvent: { create: async () => ({}) },
    };
    const service = new InventoryWorkflowService(tx);
    jest.spyOn(service, 'permissions').mockResolvedValue(permissionGrants(['*']));
    await (service as any).updateOrderReceipt(tx, actor, 'po');
  };

  it('receives a Bottle batch against a purchase order line raised for a Pack batch', async () => {
    await expect(receive('PACKS', 'BOTTLES')).resolves.toBeUndefined();
  });

  it('does not receive a Strip batch against a purchase order line raised for a single unit', async () => {
    await expect(receive('PACKS', 'STRIPS')).rejects.toThrow('Select the matching purchase-order line and stock unit');
  });

  it('ranks supplier prices for a single-unit batch against any single-unit purchase, not against strips', async () => {
    const history = ['Pack', 'Bottle', 'Strip'].map((packUnitType, index) => ({ purchaseInvoiceId: `p${index}`, packUnitType,
      purchaseInvoice: { supplierId: 's1', invoiceNumber: `N${index}`, invoiceDate: new Date('2026-01-01') } }));
    const prisma: any = {
      inventoryItem: { findFirst: async () => batch('b1', 'BOTTLES') },
      supplier: { findMany: async () => [{ id: 's1', name: 'Synthetic Supplier', gstNumber: null }] },
      pharmacyPurchaseInvoiceItem: { findMany: async () => history },
    };
    const service = new InventoryReplenishmentService(prisma, { authorize: async () => undefined } as any);
    const { suggestions } = await service.supplierSuggestions(actor as any, 'b1');
    expect(suggestions[0].history.map((row: any) => [row.unit, row.comparable])).toEqual([['Pack', true], ['Bottle', true], ['Strip', false]]);
  });
});
