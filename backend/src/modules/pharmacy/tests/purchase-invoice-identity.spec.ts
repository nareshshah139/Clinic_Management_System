import { canonicalPurchasePack, purchasePackMeasure, verifyPurchaseRead } from '../purchase-invoice-identity';
import { PharmacyPurchaseInvoiceService } from '../pharmacy-purchase-invoice.service';

describe('Purchase identity and access', () => {
  const twentyRows = () => Array.from({ length: 20 }, (_, index) => ({
    productName: `Cream ${index % 16}`, packSize: '50GM', hsnCode: '33049990',
    batchNumber: `B00${index}`, expiryMonth: 12, expiryYear: 2028,
    quantityPurchased: index + 1, freeQuantity: index % 3, mrp: 150, purchaseRate: 100,
  }));
  const invoice = (items: ReturnType<typeof twentyRows>) => ({
    distributorGstin: '36ABCDE1234F1Z5', invoiceNumber: 'SYN-20', invoiceDate: '2026-09-13', netPayable: 11111.75, items,
  });

  it('preserves all 20 batch rows, including repeated products, when independent reads agree', () => {
    const first = invoice(twentyRows());
    const checked = verifyPurchaseRead(first, { ...first, complete: true,
      items: first.items.map(row => ({ ...row, packSize: '50 g' })) });
    expect(checked.ocrFlags).toEqual([]);
    expect(checked.items).toHaveLength(20);
    expect(checked.items.map((row: any) => row.batchNumber)).toEqual(first.items.map(row => row.batchNumber));
    expect(checked.items.every((row: any) => row.ocrFlags.length === 0)).toBe(true);
  });

  it('blocks a dropped final row without truncating the first 20-row read', () => {
    const first = invoice(twentyRows());
    const checked = verifyPurchaseRead(first, { ...first, complete: true, items: first.items.slice(0, 19) });
    expect(checked.items).toHaveLength(20);
    expect(checked.ocrFlags).toContain('independent_read_disagrees_row_count');
    expect(checked.items[19].ocrFlags).toContain('independent_read_disagrees_batchNumber');
  });

  it.each(['productName', 'packSize', 'hsnCode'])('blocks a changed %s even when batch and all numbers agree', field => {
    const first = invoice(twentyRows());
    const second = first.items.map(row => ({ ...row }));
    (second[19] as any)[field] = field === 'packSize' ? '50ML' : 'DIFFERENT';
    const checked = verifyPurchaseRead(first, { ...first, complete: true, items: second });
    expect(checked.items[19].ocrFlags).toContain(`independent_read_disagrees_${field}`);
    expect(checked.items[19][field]).toBe((first.items[19] as any)[field]);
  });

  describe('bill type of a scanned bill', () => {
    const scan = (extra: Record<string, unknown>, flags: string[] = []) =>
      (new PharmacyPurchaseInvoiceService({} as any) as any).normalizeExtractedPurchaseDraft({ ...invoice(twentyRows()), ...extra }, flags);

    it.each([[null], [undefined], ['']])('defaults an unprinted bill type %j to Credit without a check', billType => {
      const checked = scan({ billType });
      expect(checked.billType).toBe('CREDIT');
      expect(checked.ocrFlags).not.toContain('uncertain_bill_type');
      expect(checked.items).toHaveLength(20);
    });

    it('keeps the model\'s own uncertain_bill_type flag when it returns no bill type', () => {
      const checked = scan({ billType: null, ocrFlags: ['uncertain_bill_type', 'uncertain_distributorName'] });
      expect(checked.ocrFlags).toEqual(expect.arrayContaining(['uncertain_bill_type', 'uncertain_distributorName']));
    });

    it.each([['CASH', 'CASH'], ['cash', 'CASH'], ['CREDIT', 'CREDIT']])('keeps a printed bill type %s as %s without a check', (billType, expected) => {
      const checked = scan({ billType });
      expect(checked.billType).toBe(expected);
      expect(checked.ocrFlags).not.toContain('uncertain_bill_type');
    });

    it.each([['APPROVAL'], ['UNCERTAIN'], ['N/A']])('flags a %s bill type for review, because its payment terms are not established', billType => {
      expect(scan({ billType }).ocrFlags).toContain('uncertain_bill_type');
    });

    it('keeps Credit for an unprinted bill type that carries a due date', () => {
      expect(scan({ billType: null, dueDate: '2026-12-24' })).toMatchObject({ billType: 'CREDIT', dueDate: '2026-12-24' });
    });
  });

  it('does not erase a strength decimal point when comparing product names', () => {
    const rows = twentyRows();
    rows[0].productName = 'Sample Cream 1.0%';
    const first = invoice(rows);
    const second = rows.map(row => ({ ...row }));
    second[0].productName = 'Sample Cream 10%';
    const checked = verifyPurchaseRead(first, { ...first, complete: true, items: second });
    expect(checked.items[0].ocrFlags).toContain('independent_read_disagrees_productName');
  });

  it('blocks a second read that disagrees on GSTIN or batch without silently selecting a value', () => {
    const item = { batchNumber: 'AT-240424', expiryMonth: 3, expiryYear: 2029, quantityPurchased: 10, freeQuantity: 0, mrp: 101.33, purchaseRate: 77.21 };
    const first = { distributorGstin:'36AAICV6118K1ZV', invoiceNumber:'SB-26-110614', invoiceDate:'2026-08-12', netPayable:1698, items:[item] };
    const checked = verifyPurchaseRead(first, { ...first, distributorGstin:'36AAICV6118K1ZY', complete:true, items:[{ ...item, batchNumber:'AT-240426' }] });
    expect(checked.distributorGstin).toBe(first.distributorGstin);
    expect(checked.ocrFlags).toContain('independent_read_disagrees_distributorGstin');
    expect(checked.items[0].ocrFlags).toContain('independent_read_disagrees_batchNumber');
  });

  it('requires a complete page set and explicit quantities in the independent read', () => {
    const checked = verifyPurchaseRead({ items:[{freeQuantity:0}], ocrFlags:[] }, { items:[{}], complete:false });
    expect(checked.ocrFlags).toContain('document_completeness_unconfirmed');
    expect(checked.items[0].ocrFlags).toContain('independent_read_disagrees_freeQuantity');
  });

  it('normalizes equivalent pack labels while preserving volume versus weight', () => {
    expect(canonicalPurchasePack('30','ML')).toBe(canonicalPurchasePack('30 ml'));
    expect(canonicalPurchasePack('50GM')).toBe(canonicalPurchasePack('50g'));
    expect(canonicalPurchasePack("10'S")).toBe(canonicalPurchasePack('10 TABLETS'));
    expect(canonicalPurchasePack('30ML')).not.toBe(canonicalPurchasePack('30G'));
    expect(canonicalPurchasePack('10X10')).not.toBe(canonicalPurchasePack("10'S"));
  });

  it('keeps the exact rule on the old pack spelling, so everything it matched still matches', () => {
    expect(canonicalPurchasePack('Tube of 100 g')).toBe('TUBEOF100G');
    expect(canonicalPurchasePack('.5 mL')).toBe('.5ML');
    expect(canonicalPurchasePack('2.50 mL')).toBe('2.50ML');
    expect(canonicalPurchasePack('100 G')).toBe('100G');
  });

  describe('single weight or volume, read only as a fallback', () => {
    it.each(['Tube of 100 g', 'tube of 100 gm Cream', 'Pack of 100 GMS', 'Jar of 100 grams', '100.0 g', '100 G', ' 100 g '])('reads %p as 100 G', saved => {
      expect(purchasePackMeasure(saved)).toBe('100G');
    });

    it.each(['Tube of 100\u00a0g', '100\tg', 'Tube\u00a0of 100 g', '100\u2009g', '100\u202fg', '100\u3000g', '100\u2003g', '100\u205fg', 'Tube of\u00a0100\u00a0gm\u00a0Cream'])('reads %p as 100 G, because only a listed space character is read as a space', saved => {
      expect(purchasePackMeasure(saved)).toBe('100G');
    });

    it.each([['5 mL vial', '5ML'], ['5 ML Vials', '5ML'], ['2 mL ampoule', '2ML'], ['2 mL ampoules', '2ML'], ['10 g sachet', '10G'], ['10 g sachets', '10G'], ['0.5 mL vial', '0.5ML']])('reads %p as %p', (saved, measure) => {
      expect(purchasePackMeasure(saved)).toBe(measure);
    });

    it.each(['.5 mL', '0.5 mL', '0.50 ml', '.5 millilitres', 'Tube of 0.5 milliliter'])('reads %p as half a millilitre', saved => {
      expect(purchasePackMeasure(saved)).toBe('0.5ML');
    });

    it.each([['.5 mL', '5 mL'], ['.5 g', '5 g'], ['0.5 mL', '5 mL']])('keeps %p distinct from %p', (half, whole) => {
      expect(purchasePackMeasure(half)).not.toBe(purchasePackMeasure(whole));
    });

    it.each([['2.50 millilitres', '2.50 mL'], ['2.5 mL', '2.50 millilitres'], ['2.50 milliliters', '2.5 ml'], ['10.0 grams', '10 g'], ['10 gm', '10 GRAMS'], ['10 gms', '10g']])('reads %p and %p as the same pack', (a, b) => {
      expect(purchasePackMeasure(a)).toBe(purchasePackMeasure(b));
      expect(purchasePackMeasure(a)).not.toBeNull();
    });

    it('reads a bare amount with a unit column the same as the spelled-out pack', () => {
      expect(purchasePackMeasure('.5', 'ML')).toBe(purchasePackMeasure('0.5 mL'));
      expect(purchasePackMeasure('2.50', 'GM')).toBe(purchasePackMeasure('2.5 g'));
      expect(purchasePackMeasure('10', 'Strip')).toBeNull();
    });

    it.each(['2 x 50 ml', '2x50ml', '2X50ML', '2*50 ml', '10 x 10', '1 Tube (100 g)', '50 ml x 2'])('does not read the multi-pack %p', saved => {
      expect(purchasePackMeasure(saved)).toBeNull();
    });

    it.each(['Source pack 50 mL', 'Source-pack 50 mL', 'source_pack 50 ml', 'SOURCE  -  PACK 50 mL', 'Source/pack 50 mL', 'Loose 50 mL', 'loose-50 mL', 'Loose_50 mL'])('does not read the source or loose pack %p', saved => {
      expect(purchasePackMeasure(saved)).toBeNull();
    });

    it.each(['Tube of １50 g', '２ × 50 mL', '٢ × 50 mL', 'Ｔube of ５０ ｍＬ', '０.５ mL', '２×５０ｍＬ', '50 mL × ②', '² × 50 mL', '50 mL × ²', '⑩ x 50 mL', '50 mL ×  ③', 'Tube of 100 g ¹', '½ mL', '50 mL\u2062× 2', '100\u200bg', '100\u00adg', '100\u2028g', 'Ｓｏｕｒｃｅ-ｐａｃｋ 50 mL'])('does not read %p, because it has a character outside printable ASCII', saved => {
      expect(purchasePackMeasure(saved)).toBeNull();
    });

    it.each(['100 g tube', 'Tube 100 GMS', '2 Tube of 50 mL', 'Tube of 50 mL x 2', 'Tube of 2 x 50 mL', 'Tube of 100 g (Pack of 2)', 'Free 50 mL', 'Tube of 100 g free', 'Tube of 50 mL x', '50 mL / 100 g', 'Tube of 50-100 g', 'Tube of 50 mL, 5 pcs', 'Box of 10 x 50 mL', 'Tube of ml', 'Tube of 100', 'of 100 g', 'Tube of Tube of 100 g', 'Source pack of 50 mL', 'Loose pack of 50 mL'])('does not read %p, because it is not one amount and unit', saved => {
      expect(purchasePackMeasure(saved)).toBeNull();
    });

    it.each(['Tube of 50 g', '100 ml', 'Bottle of 100 ml', '1 tube', '10 tablets'])('keeps %p distinct from the invoice pack 100 G', saved => {
      expect(purchasePackMeasure(saved)).not.toBe('100G');
    });
  });

  it('uses role defaults and user permissions together for UI capabilities', async () => {
    const prisma = { user:{findUnique:async()=>({role:'RECEPTION',permissions:'["inventory:transaction:create"]'})}, role:{findFirst:async()=>({permissions:'["inventory:po:create","inventory:po:read","inventory:po:update"]'})} };
    const service = new PharmacyPurchaseInvoiceService(prisma as any);
    expect(await service.capabilities({id:'test',role:'RECEPTION'})).toEqual({read:true,create:true,review:true,commit:true,automate:true,saveSupplier:false,catalogDetails:true,sourceHighlights:true,reopenReview:true,editProduct:false,editSupplier:false});
    prisma.user.findUnique = async()=>({role:'RECEPTION',permissions:'[]'});
    expect(await service.capabilities({id:'test',role:'RECEPTION'})).toMatchObject({create:true,commit:false,automate:false});
  });
});
