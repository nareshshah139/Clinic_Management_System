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
  const batch = (unit: string, batchNumber = 'OLD-1', expiryDate = new Date('2027-06-30'), mrp = 150) => ({ unit, batchNumber, expiryDate, mrp });
  const enriched = async (batches: ReturnType<typeof batch>[], packUnitType = '') => {
    const prisma = { drug: { findMany: jest.fn(async () => [lotion]) }, inventoryItem: { findMany: jest.fn(async () => batches) } };
    const service = new PharmacyPurchaseInvoiceService(prisma as any) as any;
    const draft = { items: [{ productName: 'Calamine Lotion', manufacturer: '', packSize: '120 ML', packUnitType, likelyPackUnitType: 'Bottle',
      batchNumber: 'LC-42', expiryMonth: 6, expiryYear: 2028, mrp: 160, ocrFlags: ['missing_manufacturer', 'missing_packUnitType'] }] };
    await service.enrichKnownProducts(draft, 'branch-1');
    return { item: draft.items[0], prisma };
  };

  it('takes the unit every batch of it was stocked in', async () => {
    const { item, prisma } = await enriched([batch('BOTTLES'), batch('BOTTLES', 'OLD-2')]);
    expect(item).toMatchObject({ packUnitType: 'Bottle', manufacturer: 'Example Pharma', ocrFlags: [] });
    expect(prisma.inventoryItem.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { branchId: 'branch-1', drugs: { some: { id: 'drug-lotion' } } } }));
  });

  it('takes the unit of the batch the bill receives when batches differ', async () => {
    const { item } = await enriched([batch('PACKS'), batch('PIECES', 'LC-42', new Date('2028-06-30'), 160)]);
    expect(item.packUnitType).toBe('Piece');
  });

  it('takes Bottle/Tube when its batches are counted under different single-unit names', async () => {
    const { item } = await enriched([batch('PACKS'), batch('PIECES', 'OLD-2')]);
    expect(item).toMatchObject({ packUnitType: 'Bottle', ocrFlags: [] });
  });

  it.each([
    ['no stock yet', []],
    ['batches stocked both as strips and as single units, none of them this one', [batch('STRIPS'), batch('PIECES', 'OLD-2')]],
    ['the same batch number at another expiry or MRP, beside a differing batch', [batch('STRIPS', 'LC-42'), batch('PIECES', 'OLD-2')]],
  ])('leaves the unit for review, never Pack or the scan judgement, with %s', async (_case, batches) => {
    const { item } = await enriched(batches);
    expect(item).toMatchObject({ packUnitType: '', manufacturer: 'Example Pharma', ocrFlags: ['missing_packUnitType'] });
  });

  it('keeps a unit the bill prints', async () => {
    const { item, prisma } = await enriched([batch('BOXES')], 'Bottle');
    expect(item.packUnitType).toBe('Bottle');
    expect(prisma.inventoryItem.findMany).not.toHaveBeenCalled();
  });
});
