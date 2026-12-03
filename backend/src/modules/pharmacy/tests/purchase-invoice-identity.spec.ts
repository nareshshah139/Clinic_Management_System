import { canonicalPurchasePack, verifyPurchaseRead } from '../purchase-invoice-identity';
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

  it.each(['Tube of 100 g', 'tube of 100 gm Cream', '100 g tube', 'Tube 100 GMS', '100.0 g'])('reads a saved weight pack %p as the invoice pack 100 G', saved => {
    expect(canonicalPurchasePack(saved)).toBe(canonicalPurchasePack('100 G'));
  });

  it.each(['.5 mL', '0.5 mL', '0.50 ml', '.5 millilitres', 'Tube of 0.5 milliliter'])('reads %p as half a millilitre', saved => {
    expect(canonicalPurchasePack(saved)).toBe(canonicalPurchasePack('0.5 ML'));
  });

  it.each([['.5 mL', '5 mL'], ['.5 g', '5 g'], ['0.5 mL', '5 mL']])('keeps %p distinct from %p', (half, whole) => {
    expect(canonicalPurchasePack(half)).not.toBe(canonicalPurchasePack(whole));
  });

  it.each([['2.50 millilitres', '2.50 mL'], ['2.5 mL', '2.50 millilitres'], ['2.50 milliliters', '2.5 ml'], ['10.0 grams', '10 g'], ['10 gm', '10 GRAMS'], ['10 gms', '10g']])('reads %p and %p as the same pack', (a, b) => {
    expect(canonicalPurchasePack(a)).toBe(canonicalPurchasePack(b));
  });

  it('reads a bare decimal with a unit column the same as the spelled-out pack', () => {
    expect(canonicalPurchasePack('.5', 'ML')).toBe(canonicalPurchasePack('0.5 mL'));
    expect(canonicalPurchasePack('2.50', 'GM')).toBe(canonicalPurchasePack('2.5 g'));
  });

  it.each([['2 x 50 ml', '50 ml'], ['2 x 50 ml', '100 ml'], ['10 x 10', '10'], ['10 x 10', "10'S"], ['Loose 10 g', '10 g'], ['Source pack 10 g', '10 g']])('keeps %p on the old rules, distinct from %p', (a, b) => {
    expect(canonicalPurchasePack(a)).not.toBe(canonicalPurchasePack(b));
  });

  it.each(['2 x 50 mL', '2x50ml', '2X50ML', '2 × 50 mL', '２ × 50 mL', '２×５０ｍＬ', '2*50 ml', '٢ × 50 mL'])('does not read the multi-pack %p as one 50 mL pack', saved => {
    expect(canonicalPurchasePack(saved)).not.toBe(canonicalPurchasePack('50 mL'));
  });

  it.each(['Source pack 50 mL', 'Source-pack 50 mL', 'source_pack 50 ml', 'SOURCE  -  PACK 50 mL', 'Source/pack 50 mL', 'ＳＯＵＲＣＥ－ＰＡＣＫ 50 mL', 'Loose 50 mL', 'loose-50 mL', 'Loose_50 mL'])('does not read the source or loose pack %p as the plain 50 mL pack', saved => {
    expect(canonicalPurchasePack(saved)).not.toBe(canonicalPurchasePack('50 mL'));
  });

  it.each(['Ｔube of ５０ ｍＬ', '０.５ mL'])('still reads the full-width single pack %p as one measure', saved => {
    expect(canonicalPurchasePack(saved)).toBe(canonicalPurchasePack(saved.includes('０') ? '0.5 mL' : '50 mL'));
  });

  it.each(['Tube of 50 g', '100 ml', 'Bottle of 100 ml', '1 tube', '1 Tube (100 g)', '10 tablets'])('keeps %p distinct from the invoice pack 100 G', saved => {
    expect(canonicalPurchasePack(saved)).not.toBe(canonicalPurchasePack('100 G'));
  });

  it('uses role defaults and user permissions together for UI capabilities', async () => {
    const prisma = { user:{findUnique:async()=>({role:'RECEPTION',permissions:'["inventory:transaction:create"]'})}, role:{findFirst:async()=>({permissions:'["inventory:po:create","inventory:po:read","inventory:po:update"]'})} };
    const service = new PharmacyPurchaseInvoiceService(prisma as any);
    expect(await service.capabilities({id:'test',role:'RECEPTION'})).toEqual({read:true,create:true,review:true,commit:true,automate:true,saveSupplier:false,catalogDetails:true,sourceHighlights:true,reopenReview:true,editProduct:false,editSupplier:false});
    prisma.user.findUnique = async()=>({role:'RECEPTION',permissions:'[]'});
    expect(await service.capabilities({id:'test',role:'RECEPTION'})).toMatchObject({create:true,commit:false,automate:false});
  });
});
