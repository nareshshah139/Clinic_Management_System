import { ValidationPipe } from '@nestjs/common';
import { CreatePharmacyPurchaseInvoiceItemDto } from '../dto/pharmacy-purchase-invoice.dto';
import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';

describe('stock unit the scan judges most likely', () => {
  const service = new PharmacyPurchaseInvoiceService({} as any) as any;
  const scanned = (likelyPackUnitType: unknown, packUnitType: unknown = null) =>
    service.normalizeExtractedPurchaseDraft({
      distributorName: 'Example Supplies', distributorGstin: '36ABCDE1234F1Z5', invoiceNumber: 'SYN-UNIT', invoiceDate: '2026-12-01',
      items: [{ productName: 'Kojic Cream', packSize: '30 GM', packUnitType, likelyPackUnitType, hsnCode: '3304', batchNumber: 'K1',
        expiryMonth: 12, expiryYear: 2028, quantityPurchased: 5, mrp: 300, purchaseRate: 200, taxableAmount: 1000 }],
    }, []).items[0];

  it('keeps one of the stock units, apart from the printed unit, which stays missing', () => {
    const line = scanned('tube');
    expect(line.likelyPackUnitType).toBe('Tube');
    expect(line.packUnitType).toBe('');
    expect(line.ocrFlags).toContain('missing_packUnitType');
  });

  it.each([['Tablet'], ['Tubes of 30'], [''], [null], [7]])('drops %p, which is not one stock unit', (value) => {
    expect(scanned(value).likelyPackUnitType).toBeUndefined();
  });

  it('saves the judgement on the line and accepts only stock unit labels', async () => {
    expect(service.toPurchaseInvoiceItemCreate({ ...scanned('Tube'), productName: 'Kojic Cream', packSize: '30 GM', packUnitType: '', hsnCode: '3304', batchNumber: 'K1' }, 1))
      .toMatchObject({ packUnitType: '', likelyPackUnitType: 'Tube' });
    const pipe = new ValidationPipe({ transform: true });
    const body = (likelyPackUnitType: unknown) => pipe.transform({ ...scanned('Tube'), likelyPackUnitType }, { type: 'body', metatype: CreatePharmacyPurchaseInvoiceItemDto });
    await expect(body('Bottle')).resolves.toMatchObject({ likelyPackUnitType: 'Bottle' });
    await expect(body('Tablet')).rejects.toThrow();
  });
});

describe('stock unit of a saved product the bill names without one', () => {
  const lotion = { id: 'drug-lotion', name: 'Calamine Lotion', packSizeLabel: '120 ML', manufacturerName: 'Example Pharma' };
  const enriched = async (batches: { unit: string }[], packUnitType = '') => {
    const prisma = { drug: { findMany: jest.fn(async () => [lotion]) }, inventoryItem: { findMany: jest.fn(async () => batches) } };
    const service = new PharmacyPurchaseInvoiceService(prisma as any) as any;
    const draft = { items: [{ productName: 'Calamine Lotion', manufacturer: '', packSize: '120 ML', packUnitType, likelyPackUnitType: 'Bottle',
      ocrFlags: ['missing_manufacturer', 'missing_packUnitType'] }] };
    await service.enrichKnownProducts(draft, 'branch-1');
    return { item: draft.items[0], prisma };
  };

  it('takes the unit its stock was last received in', async () => {
    const { item, prisma } = await enriched([{ unit: 'BOTTLES' }]);
    expect(item).toMatchObject({ packUnitType: 'Bottle', manufacturer: 'Example Pharma', ocrFlags: [] });
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { branchId: 'branch-1', drugs: { some: { id: 'drug-lotion' } } }, orderBy: { createdAt: 'desc' }, take: 1 }));
  });

  it('leaves the unit for review, never Pack or the scan judgement, when the product has no stock yet', async () => {
    const { item } = await enriched([]);
    expect(item).toMatchObject({ packUnitType: '', manufacturer: 'Example Pharma', ocrFlags: ['missing_packUnitType'] });
  });

  it('keeps a unit the bill prints', async () => {
    const { item, prisma } = await enriched([{ unit: 'BOXES' }], 'Bottle');
    expect(item.packUnitType).toBe('Bottle');
    expect(prisma.inventoryItem.findMany).not.toHaveBeenCalled();
  });
});
