import { execFileSync } from 'child_process';
import { batchUnitLabel, canonicalPurchasePack, purchasePackLabel, siblingUnitLabel, verifyPurchaseRead } from '../purchase-invoice-identity';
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

  it('agrees when the first read split the pack unit into its own column', () => {
    const first = invoice(twentyRows().map(row => ({ ...row, packSize: '30', packUnitType: 'ML' })));
    const checked = verifyPurchaseRead(first, { ...first, complete: true,
      items: first.items.map(({ packUnitType, ...row }) => ({ ...row, packSize: '30ML' })) });
    expect(checked.items.flatMap((row: any) => row.ocrFlags)).toEqual([]);
  });

  it('treats a blank number in the second read as unread, not as zero', () => {
    const first = invoice(twentyRows().map(row => ({ ...row, freeQuantity: 0 })));
    const checked = verifyPurchaseRead(first, { ...first, complete: true,
      items: first.items.map(row => ({ ...row, freeQuantity: ' ' })) });
    expect(checked.items[0].ocrFlags).toContain('independent_read_disagrees_freeQuantity');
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
    expect(checked.items[19].ocrFlags).toContain(`independent_read_disagrees_${field}=${encodeURIComponent((second[19] as any)[field])}`);
    expect(checked.items[19][field]).toBe((first.items[19] as any)[field]);
  });

  it.each([[undefined], [null], ['']])('flags a scanned line whose MRP %j was not read', mrp => {
    const scanned = (new PharmacyPurchaseInvoiceService({} as any) as any).normalizeExtractedPurchaseDraft(
      invoice(twentyRows().map((row, index) => index === 0 ? { ...row, mrp } : row)), []);
    expect(scanned.items[0].ocrFlags).toContain('missing_mrp');
    expect(scanned.items[1].ocrFlags).not.toContain('missing_mrp');
  });

  it('reads a written-out invoice date as printed on a server east of UTC', () => {
    const script = `const { PharmacyPurchaseInvoiceService } = require(${JSON.stringify(require.resolve('../pharmacy-purchase-invoice.service'))});
      process.stdout.write(new PharmacyPurchaseInvoiceService({}).normalizeExtractedPurchaseDraft({ invoiceDate: '12 Sep 2026', items: [] }, []).invoiceDate);`;
    const read = execFileSync(process.execPath, ['-r', require.resolve('ts-node/register/transpile-only'), '-e', script],
      { env: { ...process.env, TZ: 'Asia/Kolkata' } }).toString();
    expect(read).toBe('2026-09-12');
  }, 30_000);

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
    expect(checked.items[0].ocrFlags).toContain('independent_read_disagrees_productName=Sample%20Cream%2010%25');
  });

  it('blocks a second read that disagrees on GSTIN or batch without silently selecting a value', () => {
    const item = { batchNumber: 'AT-240424', expiryMonth: 3, expiryYear: 2029, quantityPurchased: 10, freeQuantity: 0, mrp: 101.33, purchaseRate: 77.21 };
    const first = { distributorGstin:'36AAICV6118K1ZV', invoiceNumber:'SB-26-110614', invoiceDate:'2026-08-12', netPayable:1698, items:[item] };
    const checked = verifyPurchaseRead(first, { ...first, distributorGstin:'36AAICV6118K1ZY', complete:true, items:[{ ...item, batchNumber:'AT-240426' }] });
    expect(checked.distributorGstin).toBe(first.distributorGstin);
    expect(checked.ocrFlags).toContain('independent_read_disagrees_distributorGstin=36AAICV6118K1ZY');
    expect(checked.items[0].ocrFlags).toContain('independent_read_disagrees_batchNumber=AT-240426');
  });

  describe('the other read\'s value on a disagreement flag', () => {
    const item = { productName: 'Cream', hsnCode: '3304', packSize: '50GM', batchNumber: 'B12A45', expiryMonth: 3, expiryYear: 2029, quantityPurchased: 10, freeQuantity: 0, mrp: 101.33, purchaseRate: 77.21 };
    const first = { distributorGstin: '36AAICV6118K1ZV', invoiceNumber: 'SB-26-1', invoiceDate: '2026-08-12', netPayable: 1698, items: [item] };
    const check = (second: Record<string, unknown>, secondItem: Record<string, unknown> = {}) =>
      verifyPurchaseRead(first, { ...first, ...second, complete: true, items: [{ ...item, ...secondItem }] });

    it.each([
      ['distributorGstin', { distributorGstin: '36AAICV6118K1ZY' }, '36AAICV6118K1ZY'],
      ['invoiceNumber', { invoiceNumber: 'SB-26-2' }, 'SB-26-2'],
      ['invoiceDate', { invoiceDate: '2026-08-13' }, '2026-08-13'],
      ['netPayable', { netPayable: 1698.5 }, '1698.5'],
    ])('carries the second read\'s %s on the header flag', (field, second, value) => {
      expect(check(second).ocrFlags).toEqual([`independent_read_disagrees_${field}=${value}`]);
    });

    it.each([
      ['productName', 'Cream Plus', 'Cream%20Plus'], ['hsnCode', '3305', '3305'], ['packSize', '100GM', '100GM'], ['batchNumber', 'B12A46', 'B12A46'],
      ['expiryMonth', 4, '4'], ['expiryYear', 2030, '2030'], ['quantityPurchased', 12, '12'], ['freeQuantity', 2, '2'], ['mrp', 110.5, '110.5'], ['purchaseRate', 80, '80'],
    ])('carries the second read\'s %s on the line flag', (field, other, value) => {
      expect(check({}, { [field]: other }).items[0].ocrFlags).toEqual([`independent_read_disagrees_${field}=${value}`]);
    });

    it('encodes separators so a flag list survives being joined and split on commas', () => {
      const flags = check({}, { batchNumber: 'B1,2 3=4&5' }).items[0].ocrFlags;
      expect(flags).toEqual(['independent_read_disagrees_batchNumber=B1%2C2%203%3D4%265']);
      expect(flags.join(', ').split(',').map((flag: string) => flag.trim())).toEqual(flags);
    });

    it.each([[undefined], [null], [''], ['  '], ['x'.repeat(121)], [{}], [Number.NaN]])('leaves the flag plain when the second read has no usable value %j', value => {
      expect(check({}, { batchNumber: value }).items[0].ocrFlags).toEqual(['independent_read_disagrees_batchNumber']);
    });

    it('leaves the row count, completeness and unavailable flags without a value', () => {
      const checked = verifyPurchaseRead(first, { ...first, complete: false, items: [] });
      expect(checked.ocrFlags).toEqual(expect.arrayContaining(['document_completeness_unconfirmed', 'independent_read_disagrees_row_count']));
      expect(checked.ocrFlags.filter((flag: string) => flag.includes('='))).toEqual([]);
    });

    it('offers no row value when the reads have different row counts, since rows may not line up', () => {
      const rows = [item, { ...item, batchNumber: 'B2' }, { ...item, batchNumber: 'C3' }];
      const checked = verifyPurchaseRead({ ...first, items: rows }, { ...first, complete: true, items: [rows[0], rows[2]] });
      expect(checked.items[1].ocrFlags).toEqual(['independent_read_disagrees_batchNumber']);
      expect(checked.items.flatMap((row: { ocrFlags: string[] }) => row.ocrFlags).filter((flag: string) => flag.includes('='))).toEqual([]);
    });

    it('does not carry a value when the two reads agree', () => {
      expect(check({}).ocrFlags).toEqual([]);
      expect(check({}).items[0].ocrFlags).toEqual([]);
    });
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
    for (const starred of ['1*60ML', '1 × 60 ml']) expect(canonicalPurchasePack(starred)).toBe(canonicalPurchasePack('60ML'));
    expect(canonicalPurchasePack('2*60ML')).not.toBe(canonicalPurchasePack('60ML'));
  });

  it.each([['20', 'GM', '20 GM'], ['20', 'Gms', '20 Gms'], ['30', 'ML', '30 ML'], ['30ML', 'Bottle', '30ML'], ['20', 'Strip', '20'], ['  10 tablets ', 'Strip', '10 tablets'], ['50 g', 'GM', '50 g']])('writes a saved pack label for bill pack %p and unit %p that reads as the bill does', (size, unit, label) => {
    expect(purchasePackLabel(size, unit)).toBe(label);
    expect(canonicalPurchasePack(label)).toBe(canonicalPurchasePack(size, unit));
  });

  it('keeps container words, the leading decimal point and the spelling in the pack, so a pack is only equal to the same wording', () => {
    expect(canonicalPurchasePack('Tube of 100 g')).toBe('TUBEOF100G');
    expect(canonicalPurchasePack('Tube of 100 g')).not.toBe(canonicalPurchasePack('100 G'));
    expect(canonicalPurchasePack('.5 mL')).not.toBe(canonicalPurchasePack('5 mL'));
    expect(canonicalPurchasePack('5 mL ampoule')).not.toBe(canonicalPurchasePack('5 mL vial'));
    expect(canonicalPurchasePack('Tube of １50 g')).not.toBe(canonicalPurchasePack('150 g'));
    expect(canonicalPurchasePack('100 G')).toBe(canonicalPurchasePack('100 g'));
  });

  it('uses role defaults and user permissions together for UI capabilities', async () => {
    const prisma = { user:{findUnique:async()=>({role:'RECEPTION',permissions:'["inventory:transaction:create"]'})}, role:{findFirst:async()=>({permissions:'["inventory:po:create","inventory:po:read","inventory:po:update"]'})} };
    const service = new PharmacyPurchaseInvoiceService(prisma as any);
    expect(await service.capabilities({id:'test',role:'RECEPTION'})).toEqual({read:true,create:true,review:true,commit:true,automate:true,saveSupplier:false,catalogDetails:true,sourceHighlights:true,reopenReview:true,editProduct:false,editSupplier:false});
    prisma.user.findUnique = async()=>({role:'RECEPTION',permissions:'[]'});
    expect(await service.capabilities({id:'test',role:'RECEPTION'})).toMatchObject({create:true,commit:false,automate:false});
  });
});

describe('the stock-unit label a batch stores', () => {
  it.each([
    ['SYP', undefined, 'Bottle'],
    ['syrup', 'Bottles', 'Bottles'],
    ['Tablet', 'Piece', 'Piece'],
    ['Tablet', 'Bottle', 'Piece'],
    [' ML ', 'Bottle', 'ML'],
  ])('stores bill unit %p over existing %p as %p', (declared, existing, label) => {
    expect(batchUnitLabel(declared, existing)).toBe(label);
  });

  it('is not the catalogue pack-size label, which joins a size and a unit', () => {
    expect(batchUnitLabel('GM')).toBe('GM');
    expect(purchasePackLabel('20', 'GM')).toBe('20 GM');
  });
});

describe('the pack label a new batch copies from its product', () => {
  const batch = (packUnit: string | null, id: string, day: number, status = 'ACTIVE') => ({ id, packUnit, status, createdAt: new Date(2026, 0, day) });

  it('is the label of the newest batch that spells the same stock unit', () => {
    const batches = [batch('Tablet', 'a', 1), batch('Piece', 'b', 3), batch('Tablets', 'c', 2), batch('Bottle', 'd', 9)];
    expect(siblingUnitLabel('Capsule', batches)).toBe('Piece');
  });

  it('prefers an active batch to a newer inactive one, and falls back to the inactive one', () => {
    expect(siblingUnitLabel('Tablet', [batch('Piece', 'a', 1), batch('Tablet', 'b', 5, 'INACTIVE')])).toBe('Piece');
    expect(siblingUnitLabel('Tablet', [batch('Tablet', 'b', 5, 'INACTIVE')])).toBe('Tablet');
  });

  it('breaks a tie on creation time by id so the choice never depends on row order', () => {
    const same = [batch('Tablet', 'a', 1), batch('Piece', 'b', 1)];
    expect(siblingUnitLabel('Tablet', same)).toBe('Piece');
    expect(siblingUnitLabel('Tablet', [...same].reverse())).toBe('Piece');
  });

  it.each([
    ['no batches', 'Tablet', []],
    ['only unlabelled batches', 'Tablet', [batch(null, 'a', 1), batch('', 'b', 2)]],
    ['only another stock unit', 'Tablet', [batch('Bottle', 'a', 1)]],
    ['text outside the stock-unit table', 'ML', [batch('ML', 'a', 1)]],
  ])('is nothing for %s', (_case, declared, batches) => {
    expect(siblingUnitLabel(declared, batches)).toBeUndefined();
  });
});
