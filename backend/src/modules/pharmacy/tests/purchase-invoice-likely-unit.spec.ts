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
